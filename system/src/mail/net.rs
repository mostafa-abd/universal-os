//! Encrypted connections to mail servers. A server whose certificate cannot be checked gets
//! nothing, and there is no way to turn that off.

use super::accounts::Server;
use crate::run::Answer;
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{pem::PemObject, CertificateDer, ServerName};
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

/// Debian keeps the list of trusted authorities up to date in this file.
const AUTHORITIES: &str = "/etc/ssl/certs/ca-certificates.crt";
pub const PATIENCE: Duration = Duration::from_secs(60);
const CLOSED: &str = "The mail server closed the connection";

fn authorities() -> Answer<RootCertStore> {
    let mut trusted = RootCertStore::empty();
    let file = CertificateDer::pem_file_iter(AUTHORITIES).map_err(|_| "This computer has no list of trusted certificates")?;
    trusted.add_parsable_certificates(file.flatten());
    #[cfg(test)]
    {
        trusted.add(super::tests::authority()).unwrap();
        if let Some(file) = std::env::var_os("UOS_DAV_CA") {
            trusted.add_parsable_certificates(CertificateDer::pem_file_iter(file).unwrap().flatten());
        }
    }
    Ok(trusted)
}

/// rustls calls ring outdated only because it has no keys that a quantum computer could not break.
/// The other choice, aws-lc-rs, has them and is much larger.
#[allow(deprecated)]
pub fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn settings() -> Answer<Arc<ClientConfig>> {
    static SETTINGS: OnceLock<Arc<ClientConfig>> = OnceLock::new();
    if let Some(settings) = SETTINGS.get() {
        return Ok(Arc::clone(settings));
    }
    let settings = ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .map_err(|error| error.to_string())?
        .with_root_certificates(authorities()?)
        .with_no_client_auth();
    Ok(Arc::clone(SETTINGS.get_or_init(|| Arc::new(settings))))
}

enum Stream {
    Plain(TcpStream),
    Secure(Box<StreamOwned<ClientConnection, TcpStream>>),
}

impl Stream {
    fn socket(&self) -> &TcpStream {
        match self {
            Stream::Plain(socket) => socket,
            Stream::Secure(stream) => &stream.sock,
        }
    }
}

impl Read for Stream {
    fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Stream::Plain(socket) => socket.read(bytes),
            Stream::Secure(stream) => stream.read(bytes),
        }
    }
}

/// A connection that reads whole lines, with a limit for everything.
pub struct Wire {
    stream: BufReader<Stream>,
    host: String,
    /// False after any trouble. The connection is not used again then.
    pub alive: bool,
}

fn connect(server: &Server) -> Answer<TcpStream> {
    let lost = |reason: String| format!("{} cannot be reached: {reason}", server.host);
    let places = (server.host.as_str(), server.port).to_socket_addrs();
    let places = places.map_err(|_| lost("its address was not found. Is the internet connected?".into()))?;
    let mut reason = "no address".to_owned();
    for place in places.take(6) {
        match TcpStream::connect_timeout(&place, Duration::from_secs(12)) {
            Ok(socket) => {
                let _ = socket.set_nodelay(true);
                let ready = socket.set_read_timeout(Some(PATIENCE)).and_then(|()| socket.set_write_timeout(Some(PATIENCE)));
                return ready.map(|()| socket).map_err(|error| lost(error.to_string()));
            }
            Err(error) if error.kind() == ErrorKind::TimedOut => reason = "it did not respond".into(),
            Err(error) => reason = error.to_string(),
        }
    }
    Err(lost(reason))
}

impl Wire {
    /// Encrypted from the first byte, or after `secure` when the server begins without it.
    pub fn open(server: &Server) -> Answer<Wire> {
        let stream = BufReader::new(Stream::Plain(connect(server)?));
        let wire = Wire { stream, host: server.host.clone(), alive: true };
        if server.starttls { Ok(wire) } else { wire.secure() }
    }

    pub fn is_secure(&self) -> bool {
        matches!(self.stream.get_ref(), Stream::Secure(_))
    }

    pub fn secure(self) -> Answer<Wire> {
        let host = self.host;
        // Somebody in between could have added lines that would look encrypted afterwards.
        if !self.stream.buffer().is_empty() {
            return Err(format!("{host} sent unexpected data before the encryption began"));
        }
        let Stream::Plain(mut socket) = self.stream.into_inner() else { return Err("Already encrypted".into()) };
        let name = ServerName::try_from(host.clone()).map_err(|_| "This name of a server cannot be used")?;
        let mut session = ClientConnection::new(settings()?, name).map_err(|error| error.to_string())?;
        while session.is_handshaking() {
            session.complete_io(&mut socket).map_err(|error| {
                let inner = error.get_ref().and_then(|inner| inner.downcast_ref::<rustls::Error>());
                match inner {
                    Some(rustls::Error::InvalidCertificate(reason)) => {
                        use rustls::CertificateError as Bad;
                        let detail = match reason {
                            Bad::Expired | Bad::ExpiredContext { .. } | Bad::NotValidYet | Bad::NotValidYetContext { .. } => {
                                "Its certificate is not valid today. Is the date of this computer correct?"
                            }
                            Bad::NotValidForName | Bad::NotValidForNameContext { .. } => "Its certificate is for another name.",
                            _ => "Its certificate comes from an unknown issuer.",
                        };
                        format!("{host} could not prove that it is the right server, so nothing was sent to it. {detail}")
                    }
                    _ => format!("{host} did not start an encrypted connection: {error}"),
                }
            })?;
        }
        let stream = Stream::Secure(Box::new(StreamOwned::new(session, socket)));
        Ok(Wire { stream: BufReader::new(stream), host, alive: true })
    }

    fn lost<T>(&mut self, error: std::io::Error) -> Answer<T> {
        self.alive = false;
        Err(match error.kind() {
            ErrorKind::WouldBlock | ErrorKind::TimedOut => "The mail server did not respond in time".into(),
            ErrorKind::UnexpectedEof | ErrorKind::ConnectionReset | ErrorKind::BrokenPipe => CLOSED.into(),
            _ => format!("The connection to the mail server was interrupted: {error}"),
        })
    }

    /// Adds the next line, with its end, to `text`.
    pub fn line(&mut self, text: &mut Vec<u8>, longest: usize) -> Answer<()> {
        let start = text.len();
        if let Err(error) = (&mut self.stream).take(longest as u64).read_until(b'\n', text) {
            return self.lost(error);
        }
        if text.last() == Some(&b'\n') && text.len() > start {
            return Ok(());
        }
        self.alive = false;
        Err(if text.len() - start >= longest { "The mail server sent a line without an end".into() } else { CLOSED.into() })
    }

    /// Adds exactly `size` bytes to `text`. Memory is only taken for what really arrives.
    pub fn exact(&mut self, text: &mut Vec<u8>, size: usize) -> Answer<()> {
        match (&mut self.stream).take(size as u64).read_to_end(text) {
            Ok(count) if count == size => Ok(()),
            Ok(_) => self.lost(ErrorKind::UnexpectedEof.into()),
            Err(error) => self.lost(error),
        }
    }

    pub fn send(&mut self, bytes: &[u8]) -> Answer<()> {
        let sent = match self.stream.get_mut() {
            // Nothing private is ever sent here: the callers sign in only on a secure connection.
            Stream::Plain(socket) => socket.write_all(bytes),
            Stream::Secure(stream) => stream.write_all(bytes).and_then(|()| stream.flush()),
        };
        sent.or_else(|error| self.lost(error))
    }

    /// How long the server may be silent.
    pub fn set_patience(&self, time: Duration) {
        let _ = self.stream.get_ref().socket().set_read_timeout(Some(time));
    }

    /// Waits for news without asking. False when there were none.
    pub fn wait(&mut self, time: Duration) -> Answer<bool> {
        self.set_patience(time);
        let result = self.stream.fill_buf().map(|bytes| !bytes.is_empty());
        self.set_patience(PATIENCE);
        match result {
            Ok(true) => Ok(true),
            Ok(false) => self.lost(ErrorKind::UnexpectedEof.into()),
            Err(error) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => Ok(false),
            Err(error) => self.lost(error),
        }
    }
}
