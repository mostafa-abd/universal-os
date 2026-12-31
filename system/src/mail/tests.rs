//! Mail against a small mail server of its own, over real encrypted connections.

use super::accounts::{self, folder};
use super::service::Service;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::{ServerConfig, ServerConnection, StreamOwned};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/* ---------- The server ---------- */

struct Papers {
    authority: CertificateDer<'static>,
    settings: Arc<ServerConfig>,
}

fn papers() -> &'static Papers {
    static PAPERS: OnceLock<Papers> = OnceLock::new();
    PAPERS.get_or_init(|| {
        let made = rcgen::generate_simple_self_signed(vec!["localhost".to_owned()]).unwrap();
        let key = PrivateKeyDer::try_from(made.signing_key.serialize_der()).unwrap();
        let authority = made.cert.der().clone();
        let settings = ServerConfig::builder_with_provider(super::net::provider())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![authority.clone()], key)
            .unwrap();
        Papers { authority, settings: Arc::new(settings) }
    })
}

/// The only authority that the tests trust besides those of the computer.
pub fn authority() -> CertificateDer<'static> {
    papers().authority.clone()
}

pub trait Talk: Read + Write + Send {}
impl<T: Read + Write + Send> Talk for T {}

#[derive(Clone)]
struct Kept {
    uid: u32,
    marks: Vec<String>,
    structure: String,
    /// The parts by their names in IMAP, such as "HEADER" and "1.2".
    parts: Vec<(&'static str, Vec<u8>)>,
}

#[derive(Default)]
pub struct State {
    boxes: Vec<(String, Vec<Kept>)>,
    letters: Vec<(Vec<String>, String)>,
    /// All that arrived before the encryption.
    in_the_open: String,
    abilities: &'static str,
    /// No number is given twice, also after a message is gone.
    highest: u32,
    /// How often all messages got new numbers.
    renumbered: u32,
    /// So long takes every search.
    slow_search: Duration,
    /// How many connections were made, and up to which one they say nothing any more.
    connections: usize,
    lost: usize,
}

impl State {
    fn place(&mut self, name: &str) -> &mut Vec<Kept> {
        let name = name.trim_matches('"');
        if !self.boxes.iter().any(|(own, _)| own == name) {
            self.boxes.push((name.to_owned(), Vec::new()));
        }
        &mut self.boxes.iter_mut().find(|(own, _)| own == name).unwrap().1
    }

    /// Somebody else puts a message there.
    pub fn leave(&mut self, name: &str, letter: &str) {
        let last = self.place(name).last().map_or(0, |kept| kept.uid);
        self.highest = self.highest.max(last) + 1;
        let uid = self.highest;
        self.place(name).push(simple(uid, letter));
    }

    /// Somebody else takes all messages away that have this text in them.
    pub fn take(&mut self, name: &str, text: &str) {
        self.place(name).retain(|kept| !kept.whole().contains(text));
    }

    pub fn messages(&mut self, name: &str) -> Vec<String> {
        self.place(name).iter().map(Kept::whole).collect()
    }
}

impl Kept {
    fn whole(&self) -> String {
        self.parts.iter().filter(|(name, _)| ["HEADER", "TEXT"].contains(name)).map(|(_, part)| String::from_utf8_lossy(part)).collect()
    }
}

/// A server for mail without any letter. Sam has the password of these tests.
pub fn empty_server() -> (Shared, u16) {
    let state = Shared::new(Mutex::new(State { abilities: "UIDPLUS MOVE", ..State::default() }));
    state.lock().unwrap().place("INBOX");
    state.lock().unwrap().place("Bin");
    let shared = Arc::clone(&state);
    (state, listen(move |stream| imap(Arc::clone(&shared), stream)))
}

pub type Shared = Arc<Mutex<State>>;

pub fn listen(serve: impl Fn(TcpStream) + Send + Sync + 'static) -> u16 {
    let door = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = door.local_addr().unwrap().port();
    let serve = Arc::new(serve);
    std::thread::spawn(move || {
        for stream in door.incoming().flatten() {
            let serve = Arc::clone(&serve);
            std::thread::spawn(move || serve(stream));
        }
    });
    port
}

pub fn encrypt(stream: TcpStream) -> impl Talk {
    StreamOwned::new(ServerConnection::new(Arc::clone(&papers().settings)).unwrap(), stream)
}

pub fn say(stream: &mut BufReader<Box<dyn Talk>>, text: &str) -> bool {
    stream.get_mut().write_all(text.as_bytes()).and_then(|()| stream.get_mut().flush()).is_ok()
}

pub fn hear(stream: &mut BufReader<Box<dyn Talk>>) -> Option<String> {
    let mut line = String::new();
    (stream.read_line(&mut line).ok()? > 0).then(|| line.trim_end().to_owned())
}

/// Reads the text that a command announces with {size}.
fn literal(stream: &mut BufReader<Box<dyn Talk>>, line: &str) -> Vec<u8> {
    let bytes = piece(stream, line);
    hear(stream);
    bytes
}

fn piece(stream: &mut BufReader<Box<dyn Talk>>, line: &str) -> Vec<u8> {
    let size = line.rsplit_once('{').unwrap().1.trim_end_matches('}').parse().unwrap();
    say(stream, "+ go on\r\n");
    let mut bytes = vec![0; size];
    stream.read_exact(&mut bytes).unwrap();
    bytes
}

/// sam's password is "p\u{e4}ss\"word".
pub const PASSWORD: &str = "p\u{e4}ss\"word";

fn imap(state: Shared, stream: TcpStream) {
    let mut stream = BufReader::new(Box::new(encrypt(stream)) as Box<dyn Talk>);
    say(&mut stream, "* OK hello\r\n");
    let mut open = String::new();
    let number = {
        let mut state = state.lock().unwrap();
        state.connections += 1;
        state.connections
    };
    while let Some(line) = hear(&mut stream) {
        if number <= state.lock().unwrap().lost {
            return std::thread::sleep(Duration::from_secs(30));
        }
        let (tag, command) = line.split_once(' ').unwrap_or((&line, ""));
        let words: Vec<&str> = command.split(' ').collect();
        let mut answer = String::new();
        let mut result = "OK done".to_owned();
        match words[0] {
            "CAPABILITY" => answer = format!("* CAPABILITY IMAP4rev1 AUTH=PLAIN {}\r\n", state.lock().unwrap().abilities),
            "AUTHENTICATE" => {
                say(&mut stream, "+ \r\n");
                let secret = hear(&mut stream).unwrap();
                if secret != super::imap::plain_login("sam", PASSWORD) {
                    result = "NO [AUTHENTICATIONFAILED] Wrong".into();
                }
            }
            "LIST" => {
                for (name, _) in &state.lock().unwrap().boxes {
                    let mark = if name == "Bin" { "\\Trash" } else { "\\HasNoChildren" };
                    answer += &format!("* LIST ({mark}) \"/\" \"{name}\"\r\n");
                }
            }
            "CREATE" => drop(state.lock().unwrap().place(words[1])),
            "SELECT" => {
                open = words[1].trim_matches('"').to_owned();
                let mut state = state.lock().unwrap();
                answer = format!("* {} EXISTS\r\n* OK [UIDVALIDITY {}] fine\r\n", state.place(&open).len(), 7 + state.renumbered);
            }
            "STATUS" => {
                let count = state.lock().unwrap().place(words[1]).iter().filter(|kept| !kept.marks.contains(&"\\Seen".into())).count();
                answer = format!("* STATUS {} (UNSEEN {count})\r\n", words[1]);
            }
            "APPEND" => {
                let bytes = literal(&mut stream, command);
                let mut state = state.lock().unwrap();
                state.leave(words[1], &String::from_utf8(bytes).unwrap());
            }
            "IDLE" => {
                say(&mut stream, "+ idling\r\n");
                let before = state.lock().unwrap().place(&open).len();
                let end = Instant::now() + Duration::from_secs(5);
                while state.lock().unwrap().place(&open).len() == before && Instant::now() < end {
                    std::thread::sleep(Duration::from_millis(20));
                }
                say(&mut stream, &format!("* {} EXISTS\r\n", before + 1));
                hear(&mut stream);
            }
            "SEARCH" | "UID" if command.contains("SEARCH") => {
                let (mut texts, mut rest) = (Vec::new(), command.to_owned());
                while rest.ends_with('}') {
                    texts.push(String::from_utf8(piece(&mut stream, &rest)).unwrap());
                    rest = hear(&mut stream).unwrap();
                }
                let slow = state.lock().unwrap().slow_search;
                std::thread::sleep(slow);
                let mut state = state.lock().unwrap();
                let from = command.split(" UID ").nth(1).and_then(|range| range.split(':').next()?.parse::<u32>().ok()).unwrap_or(0);
                answer = "* SEARCH".into();
                for (at, kept) in state.place(&open).iter().enumerate() {
                    let id = command.split_once("Message-ID \"").map(|(_, id)| id.split('"').next().unwrap().to_owned());
                    let found = texts.iter().chain(id.as_ref()).all(|text| kept.parts.iter().any(|(_, part)| String::from_utf8_lossy(part).contains(text)));
                    let unread = !command.contains("UNSEEN") || !kept.marks.contains(&"\\Seen".into());
                    if found && unread && kept.uid >= from && (!command.contains("FLAGGED") || kept.marks.contains(&"\\Flagged".into())) {
                        answer += &format!(" {}", if words[0] == "UID" { kept.uid } else { at as u32 + 1 });
                    }
                }
                answer += "\r\n";
            }
            "FETCH" => answer = fetch(&mut state.lock().unwrap(), &open, words[1], command, false),
            "UID" => {
                let mut state = state.lock().unwrap();
                let last = state.place(&open).last().map_or(0, |kept| kept.uid);
                let inside = |uid: u32| words[2].split(',').any(|range| match range.split_once(':') {
                    Some((from, _)) => (from.parse().unwrap()..=last).contains(&uid),
                    None => range.parse() == Ok(uid),
                });
                match words[1] {
                    "FETCH" => answer = fetch(&mut state, &open, words[2], command, true),
                    "STORE" => {
                        let mark = words[4].trim_matches(['(', ')']).to_owned();
                        for kept in state.place(&open).iter_mut().filter(|kept| inside(kept.uid)) {
                            kept.marks.retain(|own| *own != mark);
                            if words[3].starts_with('+') {
                                kept.marks.push(mark.clone());
                            }
                        }
                    }
                    "COPY" | "MOVE" => {
                        let copies: Vec<Kept> = state.place(&open).iter().filter(|kept| inside(kept.uid)).cloned().collect();
                        for mut copy in copies {
                            copy.uid = state.place(words[3]).last().map_or(1, |kept| kept.uid + 1);
                            state.place(words[3]).push(copy);
                        }
                        if words[1] == "MOVE" {
                            state.place(&open).retain(|kept| !inside(kept.uid));
                        }
                    }
                    "EXPUNGE" => state.place(&open).retain(|kept| !inside(kept.uid) || !kept.marks.contains(&"\\Deleted".into())),
                    _ => result = "BAD what".into(),
                }
            }
            "EXPUNGE" => state.lock().unwrap().place(&open).retain(|kept| !kept.marks.contains(&"\\Deleted".into())),
            "DELETE" => state.lock().unwrap().boxes.retain(|(name, _)| name != words[1].trim_matches('"')),
            "RENAME" => {
                let mut state = state.lock().unwrap();
                let place = state.boxes.iter_mut().find(|(name, _)| name == words[1].trim_matches('"')).unwrap();
                place.0 = words[2].trim_matches('"').to_owned();
            }
            "NOOP" | "SUBSCRIBE" | "UNSUBSCRIBE" => {}
            _ => result = "BAD what".into(),
        }
        if !say(&mut stream, &format!("{answer}{tag} {result}\r\n")) {
            return;
        }
    }
}

fn fetch(state: &mut State, open: &str, range: &str, command: &str, by_uid: bool) -> String {
    let place = state.place(open).clone();
    let last = if by_uid { place.last().map_or(0, |kept| kept.uid) } else { place.len() as u32 };
    let number = |text: &str| if text == "*" { last } else { text.parse().unwrap() };
    let inside = |value: u32| {
        range.split(',').any(|range| {
            let (start, end) = range.split_once(':').unwrap_or((range, range));
            let (start, end) = (number(start), number(end));
            (start.min(end)..=start.max(end)).contains(&value)
        })
    };
    let mut answer = String::new();
    for (at, kept) in place.iter().enumerate().filter(|(at, kept)| inside(if by_uid { kept.uid } else { *at as u32 + 1 })) {
        answer += &format!("* {} FETCH (UID {} FLAGS ({})", at + 1, kept.uid, kept.marks.join(" "));
        if command.contains("BODYSTRUCTURE") {
            answer += &format!(" BODYSTRUCTURE {}", kept.structure);
        }
        for asked in command.split("BODY.PEEK[").skip(1) {
            let asked = asked.split(']').next().unwrap();
            let name = if asked.starts_with("HEADER") { "HEADER" } else { asked };
            let part = kept.parts.iter().find(|(own, _)| *own == name).map(|(_, part)| part.as_slice()).unwrap_or_default();
            answer += &format!(" BODY[{asked}]<0> {{{}}}\r\n{}", part.len(), std::str::from_utf8(part).unwrap());
        }
        answer += ")\r\n";
    }
    answer
}

fn smtp(state: Shared, stream: TcpStream) {
    let mut plain = BufReader::new(Box::new(stream.try_clone().unwrap()) as Box<dyn Talk>);
    say(&mut plain, "220 hello\r\n");
    hear(&mut plain);
    say(&mut plain, "250-me\r\n250 STARTTLS\r\n");
    let asked = hear(&mut plain).unwrap_or_default();
    state.lock().unwrap().in_the_open += &asked;
    say(&mut plain, "220 go\r\n");
    let mut stream = BufReader::new(Box::new(encrypt(stream)) as Box<dyn Talk>);
    let mut people = Vec::new();
    while let Some(line) = hear(&mut stream) {
        let answer = match line.split([' ', ':']).next().unwrap() {
            "EHLO" => "250-me\r\n250 AUTH LOGIN PLAIN".to_owned(),
            "AUTH" if line.ends_with(&super::imap::plain_login("sam@example.com", PASSWORD)) => "235 fine".into(),
            "AUTH" => "535 wrong".into(),
            "RCPT" if line.contains("nobody") => "550 no such person".into(),
            "RCPT" => {
                people.push(line);
                "250 fine".into()
            }
            "DATA" => {
                say(&mut stream, "354 go on\r\n");
                let mut letter = String::new();
                while let Some(line) = hear(&mut stream).filter(|line| line != ".") {
                    letter += &format!("{line}\r\n");
                }
                state.lock().unwrap().letters.push((std::mem::take(&mut people), letter));
                "250 fine".into()
            }
            _ => "250 fine".into(),
        };
        say(&mut stream, &format!("{answer}\r\n"));
    }
}

/* ---------- Letters ---------- */

fn simple(uid: u32, letter: &str) -> Kept {
    let (header, text) = letter.split_once("\r\n\r\n").unwrap();
    let field = |name: &str| header.lines().find_map(|line| line.strip_prefix(name)).map(|value| value.split(';').next().unwrap().trim().to_uppercase());
    let kind = if field("Content-Type:").as_deref() == Some("TEXT/HTML") { "HTML" } else { "PLAIN" };
    let encoding = field("Content-Transfer-Encoding:").unwrap_or("8BIT".into());
    Kept {
        uid,
        marks: Vec::new(),
        structure: format!("(\"TEXT\" \"{kind}\" (\"CHARSET\" \"utf-8\") NIL NIL \"{encoding}\" {} 1 NIL NIL NIL)", text.len()),
        parts: vec![("HEADER", format!("{header}\r\n\r\n").into_bytes()), ("TEXT", text.into()), ("1", text.into())],
    }
}

fn rich(uid: u32) -> Kept {
    let header = "From: =?utf-8?B?2LPYp9mF?= <sam@example.org>\r\nTo: \"A, B\" <a@example.com>, c@example.com\r\nSubject: Two\r\n =?utf-8?Q?_lines?=\r\nDate: Wed, 23 Dec 2026 10:00:00 +0200\r\nMessage-ID: <1@example.org>\r\nReferences: <a@x> <b@x>\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n";
    let html = "<p>Hello <b>you</b></p><script>bad()</script>";
    Kept {
        uid,
        marks: Vec::new(),
        structure: concat!(
            r#"(("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "BASE64" 64 1 NIL NIL NIL)"#,
            r#"("APPLICATION" "PDF" ("NAME" "x") NIL NIL "BASE64" 8 NIL ("ATTACHMENT" ("FILENAME*" "utf-8''..%2F..%2F%D9%85%E2%80%AEfdp.exe")) NIL) "MIXED" ("BOUNDARY" "b") NIL NIL)"#
        ).to_owned(),
        parts: vec![
            ("HEADER", header.into()),
            ("TEXT", format!("--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{html}\r\n").into_bytes()),
            ("1", super::imap::base64(html.as_bytes()).into_bytes()),
            ("2", b"aGVsbG8=".to_vec()),
        ],
    }
}

/* ---------- The tests ---------- */

struct Lab {
    state: Shared,
    service: Arc<Service>,
    news: Receiver<Value>,
    imap: u16,
    smtp: u16,
    _alone: MutexGuard<'static, ()>,
}

/// The tests share the folder of Mail, so they go one after the other.
fn lab(abilities: &'static str) -> Lab {
    static ALONE: Mutex<()> = Mutex::new(());
    let alone = ALONE.lock().unwrap_or_else(|broken| broken.into_inner());
    let _ = std::fs::remove_dir_all(folder());
    accounts::prepare_folder().unwrap();
    let state = Shared::new(Mutex::new(State { abilities, ..State::default() }));
    for uid in 1..=100 {
        let letter = format!("From: Noor <noor@example.org>\r\nSubject: Letter {uid}\r\n\r\nText of letter {uid}");
        state.lock().unwrap().place("INBOX").push(simple(uid * 2, &letter));
    }
    state.lock().unwrap().place("INBOX").push(rich(300));
    state.lock().unwrap().place("Bin");
    let (one, two) = (Arc::clone(&state), Arc::clone(&state));
    let (sender, news) = channel();
    let sender = Mutex::new(sender);
    Lab {
        imap: listen(move |stream| imap(Arc::clone(&one), stream)),
        smtp: listen(move |stream| smtp(Arc::clone(&two), stream)),
        service: Service::start(Vec::new(), Arc::new(move |event| drop(sender.lock().unwrap().send(event)))),
        state,
        news,
        _alone: alone,
    }
}

impl Lab {
    fn account(&self, password: &str) -> Value {
        json!({ "name": "Sam", "address": "sam@example.com", "password": password,
            "imap": { "host": "localhost", "port": self.imap, "starttls": false, "user": "sam" },
            "smtp": { "host": "localhost", "port": self.smtp, "starttls": true, "user": "sam@example.com" } })
    }

    fn ask(&self, name: &str, about: Value) -> Result<Value, String> {
        let mut about = about;
        about["account"] = "sam@example.com".into();
        self.service.answer(name, &about)
    }
}

#[test]
fn an_account_is_kept_only_when_its_password_works() {
    let lab = lab("");
    let error = lab.service.answer("mail.add", &lab.account("guess")).unwrap_err();
    assert!(error.starts_with(super::imap::REFUSED) && !error.contains("guess"), "{error}");
    assert!(accounts::load().is_empty() && lab.service.is_empty());

    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    assert_eq!(accounts::load().len(), 1);
    let file = folder().join("accounts.json");
    let mode = std::os::unix::fs::PermissionsExt::mode(&file.metadata().unwrap().permissions());
    assert_eq!(mode & 0o777, 0o600);
    assert_eq!(lab.state.lock().unwrap().in_the_open, "STARTTLS");

    lab.ask("mail.remove", json!({})).unwrap();
    assert!(!file.exists() && lab.service.is_empty());
}

#[test]
fn letters_are_listed_read_and_moved() {
    let lab = lab("UIDPLUS IDLE");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    let boxes = lab.ask("mail.boxes", json!({})).unwrap();
    assert_eq!(boxes[0], json!({ "name": "INBOX", "title": "INBOX", "role": "inbox", "unread": 101 }));
    assert_eq!(boxes[1]["role"], "trash");

    let list = lab.ask("mail.list", json!({ "box": "INBOX" })).unwrap();
    let uids = |list: &Value| list["items"].as_array().unwrap().iter().map(|row| row["uid"].as_u64().unwrap()).collect::<Vec<_>>();
    assert_eq!((uids(&list).len(), uids(&list)[..3].to_vec(), &list["more"]), (40, vec![300, 200, 198], &json!(true)));
    assert_eq!(list["items"][0]["from"], json!({ "name": "سام", "address": "sam@example.org" }));
    assert_eq!((&list["items"][0]["subject"], &list["items"][0]["preview"], &list["items"][0]["files"]), (&json!("Two lines"), &json!("Hello you"), &json!(true)));
    assert_eq!((&list["items"][1]["preview"], &list["items"][1]["read"]), (&json!("Text of letter 100"), &json!(false)));
    let next = lab.ask("mail.list", json!({ "box": "INBOX", "before": uids(&list)[39] })).unwrap();
    assert_eq!((uids(&next)[0], uids(&next).len()), (uids(&list)[39] - 2, 40));
    let last = lab.ask("mail.list", json!({ "box": "INBOX", "before": uids(&next)[39] })).unwrap();
    assert_eq!((uids(&last).len(), *uids(&last).last().unwrap(), &last["more"]), (21, 2, &json!(false)));
    let found = lab.ask("mail.list", json!({ "box": "INBOX", "find": "letter 77" })).unwrap();
    assert_eq!((uids(&found), &found["more"]), (vec![154], &json!(false)));

    let letter = lab.ask("mail.read", json!({ "box": "INBOX", "uid": 300 })).unwrap();
    assert_eq!((&letter["text"], &letter["html"]), (&json!("Hello you"), &json!("<p>Hello <b>you</b></p><script>bad()</script>")));
    assert_eq!(letter["to"][0], json!({ "name": "A, B", "address": "a@example.com" }));
    assert_eq!((&letter["id"], &letter["references"], &letter["time"]), (&json!("1@example.org"), &json!(["a@x", "b@x"]), &json!(1_798_012_800_000_u64)));
    // No way out of the folder, and no turned text that hides the real end.
    assert_eq!(letter["files"], json!([{ "part": "2", "name": "_.._مfdp.exe", "kind": "application/pdf", "size": 5, "id": "" }]));

    let saved = lab.ask("mail.save", json!({ "box": "INBOX", "uid": 300, "part": "2" })).unwrap();
    assert_eq!(std::fs::read(folder().join(saved["file"].as_str().unwrap())).unwrap(), b"hello");
    assert!(lab.ask("mail.save", json!({ "box": "INBOX", "uid": 300, "part": "2] BODY[1" })).is_err());
    assert!(lab.ask("mail.picture", json!({ "box": "INBOX", "uid": 300, "part": "2" })).is_err());
    assert!(lab.ask("mail.read", json!({ "box": "INBOX\r\nu1 DELETE INBOX", "uid": 1 })).is_err());

    lab.ask("mail.mark", json!({ "box": "INBOX", "uid": 300, "mark": "flagged", "on": true })).unwrap();
    assert_eq!(uids(&lab.ask("mail.list", json!({ "box": "INBOX", "flagged": true })).unwrap()), [300]);
    // Without MOVE the letter is copied and then erased.
    lab.ask("mail.move", json!({ "box": "INBOX", "uid": 300, "to": "trash" })).unwrap();
    lab.ask("mail.move", json!({ "box": "INBOX", "uid": 200, "to": "archive" })).unwrap();
    let mut state = lab.state.lock().unwrap();
    assert_eq!((state.place("INBOX").len(), state.place("Bin").len(), state.place("Archive").len()), (99, 1, 1));
}

#[test]
fn an_old_number_never_means_another_letter() {
    let lab = lab("MOVE UIDPLUS");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    let list = |about: Value| lab.ask("mail.list", about);
    let old = list(json!({ "box": "INBOX" })).unwrap()["validity"].clone();
    {
        let mut state = lab.state.lock().unwrap();
        state.renumbered = 1;
        for kept in state.place("INBOX") {
            kept.uid += 2;
        }
    }
    // Another tab reads the list again, so the bridge has seen the new numbers.
    let new = list(json!({ "box": "INBOX" })).unwrap()["validity"].clone();
    assert_eq!((&old, &new), (&json!(7), &json!(8)));
    let letter = json!({ "box": "INBOX", "uid": 200, "validity": old, "to": "trash", "mark": "read", "on": true, "part": "1" });
    for ask in ["mail.move", "mail.erase", "mail.read", "mail.mark", "mail.save"] {
        assert!(lab.ask(ask, letter.clone()).unwrap_err().contains("changed on the server"), "{ask}");
    }
    assert!(list(json!({ "box": "INBOX", "before": 200, "validity": old })).is_err());
    // A draft that is saved again does not take the place of another one either.
    lab.ask("mail.draft", json!({ "subject": "Mine", "text": "x" })).unwrap();
    lab.ask("mail.draft", json!({ "subject": "Next", "text": "y", "draft": { "box": "Drafts", "uid": 1, "validity": 7 } })).unwrap();
    let mut state = lab.state.lock().unwrap();
    assert_eq!((state.place("INBOX").len(), state.place("Bin").len(), state.place("Drafts").len()), (101, 0, 2));
}

#[test]
fn many_letters_are_moved_marked_and_brought_back() {
    let lab = lab("MOVE UIDPLUS");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    let count = |name: &str| lab.state.lock().unwrap().place(name).len();
    let named = "From: a@example.org\r\nMessage-ID: <later@example.org>\r\nSubject: Later\r\n\r\nSee you";
    lab.state.lock().unwrap().place("INBOX").push(simple(302, named));

    lab.ask("mail.mark", json!({ "box": "INBOX", "uids": [2, 4, 6], "mark": "read", "on": true })).unwrap();
    assert_eq!(lab.ask("mail.boxes", json!({})).unwrap()[0]["unread"], 99);
    lab.ask("mail.move", json!({ "box": "INBOX", "uids": [2, 4], "to": "trash" })).unwrap();
    assert_eq!((count("INBOX"), count("Bin")), (100, 2));
    for wrong in [json!([]), json!([0]), json!(["1:*"]), json!([1, -1])] {
        assert!(lab.ask("mail.erase", json!({ "box": "INBOX", "uids": wrong })).is_err());
    }

    // Away until a time comes, and then back as a new one.
    lab.ask("mail.move", json!({ "box": "INBOX", "uid": 302, "to": "later" })).unwrap();
    assert_eq!(count("Later"), 1);
    assert_eq!(lab.ask("mail.back", json!({ "ids": ["later@example.org"] })).unwrap(), 1);
    assert_eq!((count("Later"), count("INBOX")), (0, 100));
    assert!(lab.ask("mail.back", json!({ "ids": ["x\" ALL"] })).is_err());
    // An undo: from where it was moved to, into where it lay.
    let uid = lab.state.lock().unwrap().place("INBOX").last().unwrap().uid;
    lab.ask("mail.move", json!({ "box": "INBOX", "uid": uid, "to": "trash" })).unwrap();
    assert_eq!(lab.ask("mail.back", json!({ "ids": ["later@example.org"], "from": "trash", "into": "INBOX" })).unwrap(), 1);
    assert_eq!((count("Bin"), count("INBOX")), (2, 100));

    lab.ask("mail.mark", json!({ "box": "INBOX", "all": true, "mark": "read", "on": true })).unwrap();
    assert_eq!(lab.ask("mail.boxes", json!({})).unwrap()[0]["unread"], 0);
    assert!(lab.ask("mail.empty", json!({ "box": "INBOX" })).is_err());
    lab.ask("mail.empty", json!({ "box": "Bin" })).unwrap();
    assert_eq!((count("Bin"), count("INBOX")), (0, 100));
}

#[test]
fn people_have_mailboxes_of_their_own() {
    let lab = lab("MOVE UIDPLUS");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    let folder = |about: Value| lab.ask("mail.folder", about);
    assert_eq!(folder(json!({ "do": "make", "title": "فواتير" })).unwrap(), "&BkEGSAYnBioGSgYx-");
    assert!(folder(json!({ "do": "make", "title": "فواتير" })).is_err());
    let made = |boxes: Value| boxes.as_array().unwrap().iter().map(|place| place["title"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert!(made(lab.ask("mail.boxes", json!({})).unwrap()).contains(&"فواتير".to_owned()));
    lab.ask("mail.move", json!({ "box": "INBOX", "uid": 2, "into": "&BkEGSAYnBioGSgYx-" })).unwrap();
    assert_eq!(folder(json!({ "do": "rename", "box": "&BkEGSAYnBioGSgYx-", "title": "Work/Bills" })).unwrap(), "Work/Bills");
    for place in ["INBOX", "Bin", "Nowhere"] {
        assert!(folder(json!({ "do": "remove", "box": place })).is_err(), "{place}");
    }
    folder(json!({ "do": "remove", "box": "Work/Bills" })).unwrap();
    let mut state = lab.state.lock().unwrap();
    assert!(!state.boxes.iter().any(|(name, _)| name == "Work/Bills"));
    assert_eq!(state.place("Bin").len(), 1);
}

#[test]
fn a_search_has_several_parts() {
    let lab = lab("MOVE UIDPLUS");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    let uids = |search: Value| {
        let list = lab.ask("mail.list", json!({ "box": "INBOX", "find": "typed", "search": search })).unwrap();
        list["items"].as_array().unwrap().iter().map(|row| row["uid"].as_u64().unwrap()).collect::<Vec<_>>()
    };
    assert_eq!(uids(json!({ "from": ["noor"], "subject": ["Letter 77"], "text": ["Text"] })), [154]);
    assert_eq!(uids(json!({ "from": ["nobody"], "subject": ["Letter 77"] })), [0_u64; 0]);
    lab.ask("mail.mark", json!({ "box": "INBOX", "uid": 154, "mark": "read", "on": true })).unwrap();
    assert_eq!(uids(json!({ "subject": ["Letter 77"], "unread": true })), [0_u64; 0]);
    assert!(lab.ask("mail.list", json!({ "box": "INBOX", "search": { "since": "1 ALL" } })).is_err());

    let source = lab.ask("mail.source", json!({ "box": "INBOX", "uid": 154 }));
    assert!(source.is_ok());
}

#[test]
fn a_conversation_is_found_in_all_its_mailboxes() {
    let lab = lab("MOVE UIDPLUS");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    {
        let mut state = lab.state.lock().unwrap();
        let answer = |id: u32, day: u32| format!("From: me@example.com\r\nDate: Thu, {day} Dec 2026 10:00:00 +0200\r\nMessage-ID: <s{id}@x>\r\nReferences: <root@x>\r\nSubject: Re: Plan\r\n\r\nYes");
        state.place("INBOX").push(simple(400, "From: a@x\r\nDate: Tue, 1 Dec 2026 10:00:00 +0200\r\nMessage-ID: <root@x>\r\nSubject: Plan\r\n\r\nHow?"));
        state.leave("Sent", &answer(1, 3));
        state.place("INBOX").push(simple(402, &answer(2, 5)));
        state.place("Archive").push(simple(9, &answer(2, 5)));
    }
    let all = lab.ask("mail.thread", json!({ "box": "INBOX", "root": "root@x" })).unwrap();
    let short: Vec<_> = all.as_array().unwrap().iter().map(|row| (row["id"].as_str().unwrap(), row["box"].as_str().unwrap())).collect();
    assert_eq!(short, [("root@x", "INBOX"), ("s1@x", "Sent"), ("s2@x", "INBOX")]);
    assert!(lab.ask("mail.thread", json!({ "box": "INBOX", "root": "a\"b" })).is_err());
}

#[test]
fn a_letter_is_sent_and_kept() {
    let lab = lab("MOVE UIDPLUS");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    std::fs::write(folder().join("out-1"), "a file").unwrap();
    let mut draft = json!({ "to": "Noor <noor@example.org>, a@example.org", "bcc": "hidden@example.org", "subject": "Über\u{202e} x", "text": "One\n.\nسلام",
        "answers": "1@example.org", "references": ["a@x", "1@example.org"], "files": [{ "file": "out-1", "name": "plan.txt" }, { "box": "INBOX", "uid": 300, "part": "2", "name": "b.pdf" }] });
    let first = lab.ask("mail.draft", draft.clone()).unwrap();
    draft["draft"] = first.clone();
    let second = lab.ask("mail.draft", draft.clone()).unwrap();
    assert_eq!((&first, &second), (&json!({ "box": "Drafts", "uid": 1, "validity": 7 }), &json!({ "box": "Drafts", "uid": 2, "validity": 7 })));
    assert_eq!(lab.state.lock().unwrap().place("Drafts").len(), 1);
    let kept = lab.state.lock().unwrap().place("Drafts")[0].clone();
    assert!(String::from_utf8_lossy(&kept.parts[0].1).contains("Bcc: <hidden@example.org>"));

    draft["draft"] = json!({ "box": "Drafts", "uid": kept.uid });
    draft["answered"] = json!({ "box": "INBOX", "uid": 300 });
    assert_eq!(lab.ask("mail.send", draft.clone()).unwrap(), json!({ "saved": true }));
    {
        let mut state = lab.state.lock().unwrap();
        let (people, letter) = state.letters.pop().unwrap();
        assert_eq!(people, ["RCPT TO:<noor@example.org>", "RCPT TO:<a@example.org>", "RCPT TO:<hidden@example.org>"]);
        assert!(!letter.contains("hidden"));
        let read = mail_parser::MessageParser::default().parse(&letter).unwrap();
        assert_eq!(read.body_text(0).unwrap().replace('\r', ""), "One\n.\nسلام");
        assert_eq!((read.attachment(0).unwrap().contents(), read.attachment(1).unwrap().contents()), (&b"a file"[..], &b"hello"[..]));
        assert_eq!(read.in_reply_to().as_text(), Some("1@example.org"));
        assert!(read.message_id().unwrap().ends_with("@example.com"));
        assert_eq!((state.place("Sent").len(), state.place("Drafts").len()), (1, 0));
        assert!(state.place("INBOX").last().unwrap().marks.contains(&"\\Answered".into()));
    }

    draft["to"] = "nobody@example.org".into();
    assert!(lab.ask("mail.send", draft.clone()).unwrap_err().contains("nobody@example.org"));
    draft["to"] = "a@example.org\r\nBcc: x@example.org".into();
    assert!(lab.ask("mail.send", draft.clone()).is_err());
    draft["to"] = "a@example.org".into();
    draft["files"] = json!([{ "file": "../../../etc/passwd" }]);
    assert!(lab.ask("mail.send", draft).is_err());
    assert!(lab.state.lock().unwrap().letters.is_empty());
}

#[test]
fn a_letter_opens_while_a_search_goes_on() {
    let lab = lab("MOVE UIDPLUS");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    lab.state.lock().unwrap().slow_search = Duration::from_secs(3);
    let service = Arc::clone(&lab.service);
    let search = std::thread::spawn(move || service.answer("mail.list", &json!({ "account": "sam@example.com", "box": "INBOX", "find": "letter 7" })).unwrap());
    std::thread::sleep(Duration::from_millis(700));
    let start = Instant::now();
    let letter = lab.ask("mail.read", json!({ "box": "INBOX", "uid": 14, "validity": 7 })).unwrap();
    assert_eq!(letter["text"], "Text of letter 7");
    assert_eq!((&letter["to"], &letter["cc"]), (&json!([]), &json!([])));
    assert!(start.elapsed() < Duration::from_millis(1500) && !search.is_finished(), "{:?}", start.elapsed());
    search.join().unwrap();
}

#[test]
fn a_connection_that_was_lost_in_silence_costs_a_moment() {
    let lab = lab("MOVE UIDPLUS");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    let read = |uid: u32| lab.ask("mail.read", json!({ "box": "INBOX", "uid": uid, "validity": 7 })).unwrap();
    assert_eq!(read(14)["text"], "Text of letter 7");
    let lose = || {
        let mut state = lab.state.lock().unwrap();
        state.lost = state.connections;
    };
    lose();
    let start = Instant::now();
    assert_eq!(read(16)["text"], "Text of letter 8");
    lose();
    lab.ask("mail.mark", json!({ "box": "INBOX", "uid": 16, "validity": 7, "mark": "flagged", "on": true })).unwrap();
    assert!(start.elapsed() < Duration::from_secs(15), "{:?}", start.elapsed());
    let mut state = lab.state.lock().unwrap();
    assert!(state.place("INBOX").iter().any(|kept| kept.uid == 16 && kept.marks.contains(&"\\Flagged".into())));
}

#[test]
fn new_letters_are_told() {
    let lab = lab("IDLE");
    lab.service.answer("mail.add", &lab.account(PASSWORD)).unwrap();
    let next = || lab.news.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(next(), json!({ "account": "sam@example.com", "unread": 101, "news": [], "box": "INBOX", "validity": 7, "problem": null }));
    std::thread::sleep(Duration::from_millis(300));
    lab.state.lock().unwrap().place("INBOX").push(simple(301, "From: Noor <noor@example.org>\r\nSubject: New\r\n\r\nHi"));
    let news = next();
    assert_eq!((&news["unread"], news["news"].as_array().unwrap().len(), &news["news"][0]["subject"]), (&json!(102), 1, &json!("New")));
}

#[test]
fn a_wrong_server_gets_nothing() {
    let lab = lab("");
    // The certificate is for another name.
    let mut account = lab.account(PASSWORD);
    account["imap"]["host"] = "127.0.0.1".into();
    let error = lab.service.answer("mail.add", &account).unwrap_err();
    assert!(error.contains("could not prove"), "{error}");

    // Somebody adds an answer before the encryption begins.
    let port = listen(|mut stream| {
        let _ = stream.write_all(b"* OK hello\r\n");
        let mut bytes = [0; 100];
        let _ = stream.read(&mut bytes);
        let _ = stream.write_all(b"u1 OK go\r\n* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n");
        std::thread::sleep(Duration::from_secs(1));
    });
    account["imap"] = json!({ "host": "localhost", "port": port, "starttls": true, "user": "sam" });
    let error = lab.service.answer("mail.add", &account).unwrap_err();
    assert!(error.contains("before the encryption"), "{error}");
}

#[test]
fn a_file_that_cannot_be_attached_is_named() {
    let home = std::env::temp_dir().join(format!("uos-attach-{}", std::process::id()));
    std::fs::create_dir_all(home.join("Documents")).unwrap();
    crate::files::HOME.set(Some(home.clone()));
    let mut about = json!({ "files": [{ "path": "Documents/Plan.pdf", "name": "Plan.pdf" }] });
    let error = super::bring_files(&mut about).unwrap_err();
    crate::files::HOME.set(None);
    assert_eq!(error, "“Plan.pdf” could not be attached: This item no longer exists");
    std::fs::remove_dir_all(home).unwrap();
}
