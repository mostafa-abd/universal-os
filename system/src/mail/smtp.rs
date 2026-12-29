//! Sends a letter with SMTP (RFC 5321 and 6409), only on an encrypted connection.

use super::accounts::Account;
use super::imap::{base64, plain_login, said, REFUSED};
use super::net::Wire;
use crate::online::oauth;
use crate::run::Answer;

const LONGEST_LINE: usize = 4096;
const MOST_LINES: usize = 100;

struct Smtp {
    wire: Wire,
}

impl Smtp {
    /// The code of an answer and its lines, without the codes in front of them.
    fn answer(&mut self) -> Answer<(u16, Vec<String>)> {
        let mut lines = Vec::new();
        while lines.len() < MOST_LINES {
            let mut line = Vec::new();
            self.wire.line(&mut line, LONGEST_LINE)?;
            let code = line.get(..3).and_then(|code| std::str::from_utf8(code).ok()?.parse().ok()).ok_or("The answer of the mail server for sending was not understood")?;
            lines.push(said(line.get(4..).unwrap_or_default()));
            if line.get(3) != Some(&b'-') {
                return Ok((code, lines));
            }
        }
        Err("The answer of the mail server for sending was not understood".into())
    }

    /// Sends a line and expects an answer of a kind, such as 2 for "done".
    fn ask(&mut self, line: &str, kind: u16) -> Answer<Vec<String>> {
        self.wire.send(format!("{line}\r\n").as_bytes())?;
        self.expect(kind)
    }

    fn expect(&mut self, kind: u16) -> Answer<Vec<String>> {
        let (code, lines) = self.answer()?;
        if code / 100 == kind { Ok(lines) } else { Err(format!("{} ({code})", lines.join(" "))) }
    }

    /// Connects and signs in.
    fn open(account: &Account) -> Answer<Smtp> {
        let server = &account.smtp;
        let mut line = Smtp { wire: Wire::open(server)? };
        line.expect(2)?;
        // Not the name of this computer: it is nobody's business.
        let hello = "EHLO [127.0.0.1]";
        let mut can = line.ask(hello, 2)?;
        if server.starttls {
            line.ask("STARTTLS", 2)?;
            line.wire = line.wire.secure()?;
            can = line.ask(hello, 2)?;
        }
        if !line.wire.is_secure() {
            return Err("The mail server for sending offers no encryption".into());
        }
        let ways = can.iter().map(|line| line.to_ascii_uppercase()).find(|line| line.starts_with("AUTH")).unwrap_or_default();
        let refused = |reason: String| format!("{REFUSED} for sending: {reason}");
        if let Some(website) = &account.website {
            line.wire.send(format!("AUTH XOAUTH2 {}\r\n", oauth::for_mail(&server.user, &oauth::token(website)?)).as_bytes())?;
            let (mut code, mut lines) = line.answer()?;
            if code == 334 {
                // What went wrong stands in there, and the server waits until it was read.
                line.wire.send(b"\r\n")?;
                (code, lines) = line.answer()?;
            }
            if code / 100 != 2 {
                oauth::forget(website);
                return Err(refused(format!("{} ({code})", lines.join(" "))));
            }
        } else if ways.split([' ', '=']).any(|way| way == "PLAIN") {
            line.ask(&format!("AUTH PLAIN {}", plain_login(&server.user, &account.password)), 2).map_err(refused)?;
        } else if ways.split([' ', '=']).any(|way| way == "LOGIN") {
            line.ask("AUTH LOGIN", 3)?;
            line.ask(&base64(server.user.as_bytes()), 3).map_err(refused)?;
            line.ask(&base64(account.password.as_bytes()), 2).map_err(refused)?;
        } else {
            return Err("The mail server for sending does not offer a sign-in method that umails supports".into());
        }
        Ok(line)
    }
}

/// Signs in and leaves again.
pub fn check(account: &Account) -> Answer<()> {
    Smtp::open(account)?.ask("QUIT", 2).map(drop)
}

pub fn send(account: &Account, people: &[String], letter: &[u8]) -> Answer<()> {
    if people.is_empty() {
        return Err("The field To is empty".into());
    }
    let mut line = Smtp::open(account)?;
    line.ask(&format!("MAIL FROM:<{}>", account.address), 2)?;
    // One wrong address stops the letter. Otherwise some would have it and the user would not know who.
    for person in people {
        line.ask(&format!("RCPT TO:<{person}>"), 2).map_err(|reason| format!("Not sent. The mail server does not accept {person}: {reason}"))?;
    }
    line.ask("DATA", 3)?;
    line.wire.send(&with_end(letter))?;
    line.expect(2).map_err(|reason| {
        if line.wire.alive { format!("Not sent. {reason}") } else { "The connection was interrupted at the last moment. Check Sent before you send it again".into() }
    })?;
    let _ = line.ask("QUIT", 2);
    Ok(())
}

/// A line with only a dot ends the letter, so lines that begin with one get a second.
fn with_end(letter: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(letter.len() + letter.len() / 50 + 5);
    for line in letter.split_inclusive(|byte| *byte == b'\n') {
        if line.starts_with(b".") {
            bytes.push(b'.');
        }
        bytes.extend_from_slice(line);
    }
    if !bytes.ends_with(b"\r\n") {
        bytes.extend_from_slice(b"\r\n");
    }
    bytes.extend_from_slice(b".\r\n");
    bytes
}

#[cfg(test)]
mod tests {
    use super::with_end;

    #[test]
    fn a_dot_does_not_end_a_letter() {
        assert_eq!(with_end(b"a\r\n.\r\n..b\r\nc"), b"a\r\n..\r\n...b\r\nc\r\n.\r\n");
        assert_eq!(with_end(b"a\r\n"), b"a\r\n.\r\n");
    }
}
