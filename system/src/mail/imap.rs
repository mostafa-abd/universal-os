//! Reads mailboxes with IMAP (RFC 3501 and 9051). Only what Mail needs, and with a limit for
//! everything a server can send.

use super::accounts::{Account, Server};
use super::net::{Wire, PATIENCE};
use crate::online::oauth;
use crate::run::Answer;
use std::borrow::Cow;
use std::fmt::Display;
use std::time::Duration;

const LONGEST_LINE: usize = 4 << 20;
/// Enough for the largest attachment that Mail saves, as it is sent.
pub const LARGEST_ANSWER: usize = 72 << 20;
const MOST_LINES: usize = 20_000;
/// A connection that worked before is lost when it says nothing for so long.
const SOON: Duration = Duration::from_secs(4);
const DEEPEST: usize = 40;
const MOST_PARTS: usize = 200;
const MOST_BOXES: usize = 500;
/// How such an answer begins, so that others can tell it from a lost connection.
pub const REFUSED: &str = "The mail server did not accept the user name or the password";

/* ---------- What a server says ---------- */

#[derive(Debug, PartialEq)]
pub enum Item<'a> {
    Nil,
    Atom(&'a str),
    Text(Cow<'a, [u8]>),
    List(Vec<Item<'a>>),
}

impl Item<'_> {
    pub fn text(&self) -> String {
        match self {
            Item::Atom(text) => (*text).to_owned(),
            Item::Text(bytes) => String::from_utf8_lossy(bytes).into_owned(),
            _ => String::new(),
        }
    }

    pub fn number(&self) -> Option<u32> {
        if let Item::Atom(text) = self { text.parse().ok() } else { None }
    }

    fn is(&self, word: &str) -> bool {
        matches!(self, Item::Atom(text) if text.eq_ignore_ascii_case(word))
    }

    fn list(&self) -> &[Item<'_>] {
        if let Item::List(items) = self { items } else { &[] }
    }
}

/// Reads the items of one answer. Whatever is not well formed ends it early.
pub fn parse(answer: &[u8]) -> Vec<Item<'_>> {
    items(&mut &*answer, 0)
}

fn items<'a>(rest: &mut &'a [u8], depth: usize) -> Vec<Item<'a>> {
    let mut found = Vec::new();
    while let Some((&first, after)) = rest.split_first() {
        match first {
            b' ' | b'\r' | b'\n' => *rest = after,
            b')' => {
                *rest = after;
                break;
            }
            b'(' if depth < DEEPEST => {
                *rest = after;
                found.push(Item::List(items(rest, depth + 1)));
            }
            b'(' => {
                *rest = &[];
                break;
            }
            b'"' => {
                *rest = after;
                found.push(Item::Text(quoted(rest)));
            }
            b'{' => {
                let Some(end) = after.windows(2).position(|two| two == b"\r\n") else { break };
                let size = literal_size(&rest[..end + 3]).unwrap_or(0).min(after.len() - end - 2);
                let (text, after) = after[end + 2..].split_at(size);
                *rest = after;
                found.push(Item::Text(Cow::Borrowed(text)));
            }
            _ => found.push(atom(rest)),
        }
    }
    found
}

fn quoted<'a>(rest: &mut &'a [u8]) -> Cow<'a, [u8]> {
    let mut end = 0;
    let mut escapes = false;
    while end < rest.len() && rest[end] != b'"' {
        escapes |= rest[end] == b'\\';
        end += if rest[end] == b'\\' { 2 } else { 1 };
    }
    let end = end.min(rest.len());
    let text = &rest[..end];
    *rest = rest.get(end + 1..).unwrap_or_default();
    if !escapes {
        return Cow::Borrowed(text);
    }
    let mut plain = Vec::with_capacity(end);
    let mut letters = text.iter();
    while let Some(letter) = letters.next() {
        plain.extend(if *letter == b'\\' { letters.next() } else { Some(letter) });
    }
    Cow::Owned(plain)
}

/// A word. The brackets in BODY[HEADER.FIELDS (FROM TO)] hold spaces and still belong to it.
fn atom<'a>(rest: &mut &'a [u8]) -> Item<'a> {
    let mut open = false;
    let ends = |letter: &u8| {
        open = (open || *letter == b'[') && *letter != b']';
        matches!(letter, b'\r' | b'\n') || (!open && matches!(letter, b' ' | b'(' | b')' | b'"'))
    };
    let end = rest.iter().position(ends).unwrap_or(rest.len());
    let (word, after) = rest.split_at(end);
    *rest = after;
    match std::str::from_utf8(word) {
        Ok(text) if text.eq_ignore_ascii_case("NIL") => Item::Nil,
        Ok(text) => Item::Atom(text),
        Err(_) => Item::Text(Cow::Borrowed(word)),
    }
}

/// The size in "… {123}\r\n", which announces that many bytes after the line.
fn literal_size(line: &[u8]) -> Option<usize> {
    let line = line.strip_suffix(b"}\r\n").or_else(|| line.strip_suffix(b"}"))?;
    let start = line.iter().rposition(|letter| *letter == b'{')?;
    let digits = std::str::from_utf8(&line[start + 1..]).ok()?;
    digits.strip_suffix('+').unwrap_or(digits).parse().ok()
}

/// A name for the server. Line ends would begin a command of their own.
fn quote(text: &str) -> Answer<String> {
    if text.len() > 1000 || text.bytes().any(|letter| letter < b' ' || letter == 127) {
        return Err("This name cannot be used".into());
    }
    Ok(format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\"")))
}

/// What a server says to people, short and without control characters.
pub fn said(text: &[u8]) -> String {
    let text = String::from_utf8_lossy(text);
    // The code in brackets is for programs.
    let text = text.trim();
    let text = text.strip_prefix('[').and_then(|text| text.split_once(']')).map_or(text, |(_, rest)| rest);
    text.trim().chars().filter(|letter| !letter.is_control()).take(200).collect()
}

/* ---------- The connection ---------- */

pub struct Imap {
    wire: Wire,
    can: Vec<String>,
    last: u32,
    selected: Option<Selected>,
    /// It was used before, and nothing says yet that it still works.
    doubted: bool,
}

#[derive(Clone, Default)]
pub struct Selected {
    pub name: String,
    pub count: u32,
    /// Changes when the numbers of the messages mean something else than before.
    pub validity: u32,
}

impl Imap {
    pub fn open(account: &Account) -> Answer<Imap> {
        let Server { user, .. } = &account.imap;
        let mut line = Imap { wire: Wire::open(&account.imap)?, can: Vec::new(), last: 0, selected: None, doubted: false };
        let mut hello = Vec::new();
        line.wire.line(&mut hello, LONGEST_LINE)?;
        if !hello.starts_with(b"* OK") && !hello.starts_with(b"* PREAUTH") {
            return Err(format!("The mail server is not ready: {}", said(hello.get(2..).unwrap_or_default())));
        }
        if account.imap.starttls {
            line.run("STARTTLS")?;
            line.wire = line.wire.secure()?;
        }
        if !line.wire.is_secure() {
            return Err("The mail server offers no encryption".into());
        }
        line.ask_abilities()?;
        let result = if let Some(website) = &account.website {
            let token = oauth::token(website).map_err(|reason| if reason == oauth::ENDED { format!("{REFUSED}: {reason}") } else { reason })?;
            line.run_with("AUTHENTICATE XOAUTH2", &[oauth::for_mail(user, &token).as_bytes()]).inspect_err(|_| oauth::forget(website))
        } else if line.can("AUTH=PLAIN") {
            line.run_with("AUTHENTICATE PLAIN", &[plain_login(user, &account.password).as_bytes()])
        } else if user.is_ascii() && account.password.is_ascii() {
            line.run(&format!("LOGIN {} {}", quote(user)?, quote(&account.password)?))
        } else {
            return Err("This mail server cannot read characters like those in the password".into());
        };
        result.map_err(|reason| if line.wire.alive { format!("{REFUSED}: {reason}") } else { reason })?;
        line.ask_abilities()?;
        Ok(line)
    }

    pub fn is_alive(&self) -> bool {
        self.wire.alive
    }

    /// Whether a connection that was not used for a while still works. A lost one is often silent,
    /// so this does not wait as long as other commands.
    pub fn answers_soon(&mut self) -> bool {
        self.wire.set_patience(SOON);
        let answers = self.run("NOOP").is_ok();
        self.wire.set_patience(PATIENCE);
        answers
    }

    /// The next answer has to come as soon as that too. After it, the server has its usual time again.
    pub fn doubt(&mut self) {
        self.doubted = true;
        self.wire.set_patience(SOON);
    }

    /// Whether no answer came since then.
    pub fn is_doubted(&self) -> bool {
        self.doubted
    }

    /// The next `enter` asks the server again.
    pub fn forget_selected(&mut self) {
        self.selected = None;
    }

    fn ask_abilities(&mut self) -> Answer<()> {
        let answers = self.run("CAPABILITY")?;
        let words = answers.iter().filter(|answer| answer.starts_with(b"* CAPABILITY"));
        self.can = words.flat_map(|answer| parse(answer).iter().skip(2).map(|word| word.text().to_ascii_uppercase()).collect::<Vec<_>>()).collect();
        Ok(())
    }

    pub fn can(&self, what: &str) -> bool {
        self.can.iter().any(|word| word == what)
    }

    /// One answer: a line, together with the texts it announces.
    fn answer(&mut self) -> Answer<Vec<u8>> {
        let mut all = Vec::new();
        loop {
            let start = all.len();
            self.wire.line(&mut all, LONGEST_LINE)?;
            let Some(size) = literal_size(&all[start..]) else { return Ok(all) };
            if size > LARGEST_ANSWER || all.len() + size > LARGEST_ANSWER {
                self.wire.alive = false;
                return Err("The mail server sent more data than umails can process".into());
            }
            self.wire.exact(&mut all, size)?;
        }
    }

    pub fn run(&mut self, command: &str) -> Answer<Vec<Vec<u8>>> {
        self.run_with(command, &[])
    }

    /// Runs a command to its end and returns what came before that. Each piece of `data` follows when
    /// the server asks for it.
    fn run_with(&mut self, command: &str, data: &[&[u8]]) -> Answer<Vec<Vec<u8>>> {
        self.last += 1;
        let mut data = data.iter();
        let tag = format!("u{} ", self.last);
        self.wire.send(format!("{tag}{command}\r\n").as_bytes())?;
        let (mut answers, mut size) = (Vec::new(), 0);
        loop {
            let answer = self.answer()?;
            if answer.get(..5).is_some_and(|word| word.eq_ignore_ascii_case(b"* BYE")) {
                self.wire.alive = false;
                return Err(format!("The mail server closed the connection: {}", said(&answer[5..])));
            }
            if std::mem::take(&mut self.doubted) {
                self.wire.set_patience(PATIENCE);
            }
            if let Some(result) = answer.strip_prefix(tag.as_bytes()) {
                if result.get(..2).is_some_and(|word| word.eq_ignore_ascii_case(b"OK")) {
                    return Ok(answers);
                }
                let reason = said(result.get(3..).unwrap_or_default());
                return Err(if reason.is_empty() { "The mail server refused this".into() } else { reason });
            }
            if answer.starts_with(b"+") {
                self.wire.send(data.next().copied().unwrap_or_default())?;
                self.wire.send(b"\r\n")?;
                continue;
            }
            size += answer.len();
            if size > LARGEST_ANSWER || answers.len() >= MOST_LINES {
                self.wire.alive = false;
                return Err("The mail server sent more data than umails can process".into());
            }
            answers.push(answer);
        }
    }

    /* ---------- Mailboxes ---------- */

    pub fn boxes(&mut self) -> Answer<Vec<Mailbox>> {
        let answers = self.run("LIST \"\" \"*\"")?;
        let mut boxes: Vec<_> = answers.iter().filter_map(|answer| Mailbox::read(&parse(answer))).take(MOST_BOXES).collect();
        name_roles(&mut boxes);
        Ok(boxes)
    }

    /// The mailbox for sent messages, drafts and so on. It is made when there is none.
    pub fn place_for(&mut self, role: &str) -> Answer<String> {
        let (id, title) = role_of(role).ok_or("Unknown mailbox")?;
        let boxes = self.boxes()?;
        if let Some(found) = boxes.iter().find(|place| place.role == Some(id)) {
            return Ok(found.name.clone());
        }
        let name = name_for(&boxes, title);
        self.create(name)
    }

    fn create(&mut self, name: String) -> Answer<String> {
        self.run(&format!("CREATE {}", quote(&name)?))?;
        let _ = self.run(&format!("SUBSCRIBE {}", quote(&name)?));
        Ok(name)
    }

    /// Makes a mailbox at the top, or below the inbox where everything is there.
    pub fn make(&mut self, title: &str) -> Answer<String> {
        let name = path_for(&self.boxes()?, title)?;
        self.create(name)
    }

    /// A mailbox without a meaning of its own, which people may rename or delete.
    fn own_place(&mut self, name: &str) -> Answer<Vec<Mailbox>> {
        let boxes = self.boxes()?;
        match boxes.iter().find(|place| place.name == name) {
            Some(place) if place.role.is_none() => Ok(boxes),
            Some(_) => Err("This mailbox is needed for Mail and cannot be changed".into()),
            None => Err("This mailbox no longer exists".into()),
        }
    }

    pub fn rename(&mut self, name: &str, title: &str) -> Answer<String> {
        let new = path_for(&self.own_place(name)?, title)?;
        self.selected = None;
        self.run(&format!("RENAME {} {}", quote(name)?, quote(&new)?))?;
        let _ = self.run(&format!("UNSUBSCRIBE {}", quote(name)?));
        let _ = self.run(&format!("SUBSCRIBE {}", quote(&new)?));
        Ok(new)
    }

    /// Its messages go to the Trash before that, so that nothing is lost with it.
    pub fn remove(&mut self, name: &str) -> Answer<()> {
        self.own_place(name)?;
        // With Gmail a mailbox is a label, and its messages stay in All Mail.
        if !self.has_labels() && self.select(name)?.count > 0 {
            let trash = self.place_for("trash")?;
            self.move_to("1:*", &trash)?;
            if self.select(name)?.count > 0 && !self.can("UIDPLUS") && !self.can("MOVE") {
                return Err("Move the messages out of this mailbox first".into());
            }
        }
        if self.selected.take().is_some() {
            // The mailbox that is open cannot be deleted on every server.
            let _ = self.run("SELECT INBOX");
        }
        let _ = self.run(&format!("UNSUBSCRIBE {}", quote(name)?));
        self.run(&format!("DELETE {}", quote(name)?)).map(drop)
    }

    /// Gmail: a message can be in several mailboxes at once.
    pub fn has_labels(&self) -> bool {
        self.can("X-GM-EXT-1")
    }

    pub fn label(&mut self, uids: &str, label: &str, on: bool) -> Answer<()> {
        if !self.has_labels() {
            return Err("This provider has no labels".into());
        }
        let sign = if on { '+' } else { '-' };
        self.run(&format!("UID STORE {uids} {sign}X-GM-LABELS.SILENT ({})", quote(label)?)).map(drop)
    }

    /// Erases every message of the mailbox that is open.
    pub fn empty(&mut self) -> Answer<()> {
        if self.selected.as_ref().is_some_and(|selected| selected.count > 0) {
            self.mark("1:*", "\\Deleted", true)?;
            self.run("EXPUNGE")?;
        }
        self.selected = None;
        Ok(())
    }

    pub fn select(&mut self, name: &str) -> Answer<Selected> {
        self.selected = None;
        let mut selected = Selected { name: name.to_owned(), ..Selected::default() };
        for answer in self.run(&format!("SELECT {}", quote(name)?))? {
            let items = parse(&answer);
            if items.get(2).is_some_and(|item| item.is("EXISTS")) {
                selected.count = items[1].number().unwrap_or(0);
            } else if let Some(Item::Atom(text)) = items.get(2) {
                let number = text.strip_prefix("[UIDVALIDITY ").and_then(|text| text.strip_suffix(']'));
                selected.validity = number.and_then(|number| number.parse().ok()).unwrap_or(selected.validity);
            }
        }
        self.selected = Some(selected.clone());
        Ok(selected)
    }

    /// Selects a mailbox if it is not the one that is open already.
    pub fn enter(&mut self, name: &str) -> Answer<Selected> {
        match &self.selected {
            Some(selected) if selected.name == name => Ok(selected.clone()),
            _ => self.select(name),
        }
    }

    pub fn unread(&mut self, name: &str) -> Answer<u32> {
        let answers = self.run(&format!("STATUS {} (UNSEEN)", quote(name)?))?;
        let count = answers.iter().find_map(|answer| {
            let items = parse(answer);
            if items.get(1)?.is("STATUS") { items.last()?.list().get(1)?.number() } else { None }
        });
        Ok(count.unwrap_or(0))
    }

    /* ---------- Messages ---------- */

    fn fetch(&mut self, command: &str, on_message: &mut dyn FnMut(&Message)) -> Answer<()> {
        for answer in self.run(command)? {
            let mut items = parse(&answer).into_iter();
            let (Some(true), Some(Item::List(fields))) = (items.nth(2).map(|item| item.is("FETCH")), items.next()) else { continue };
            on_message(&Message { fields });
        }
        Ok(())
    }

    /// Reads messages by their uid. Names such as "UID FLAGS" say what of them.
    pub fn read(&mut self, uids: &str, what: &str, on_message: &mut dyn FnMut(&Message)) -> Answer<()> {
        self.fetch(&format!("UID FETCH {uids} ({what})"), on_message)
    }

    /// The same by their place in the mailbox, where the newest one is the last.
    pub fn read_places(&mut self, first: u32, last: u32, what: &str, on_message: &mut dyn FnMut(&Message)) -> Answer<()> {
        self.fetch(&format!("FETCH {first}:{last} ({what})"), on_message)
    }

    /// The place of the oldest message with this uid or a higher one.
    pub fn place_of(&mut self, uid: u32) -> Answer<Option<u32>> {
        Ok(self.search(&format!("SEARCH UID {uid}:*"), &[])?.into_iter().min())
    }

    /// The highest uid in the mailbox that is open, or 0.
    pub fn newest(&mut self) -> Answer<u32> {
        let mut newest = 0;
        if self.selected.as_ref().is_some_and(|selected| selected.count > 0) {
            self.fetch("FETCH * (UID)", &mut |message| newest = message.uid().unwrap_or(0))?;
        }
        Ok(newest)
    }

    /// `texts` are what a person wrote, each with what the server has to look for it in, such as FROM.
    pub fn search(&mut self, command: &str, texts: &[(&str, &str)]) -> Answer<Vec<u32>> {
        let set = if texts.iter().all(|(_, text)| text.is_ascii()) { "" } else { "CHARSET UTF-8 " };
        let mut lines = vec![command.replacen("SEARCH ", &format!("SEARCH {set}"), 1)];
        for (place, text) in texts {
            // The server gets the text itself after it has read how long it is.
            *lines.last_mut().unwrap() += &format!(" {place} {{{}}}", text.len());
            lines.push((*text).to_owned());
        }
        let data: Vec<&[u8]> = lines[1..].iter().map(String::as_bytes).collect();
        let answers = self.run_with(&lines[0], &data)?;
        let found = answers.iter().flat_map(|answer| {
            let items = parse(answer);
            let ours = items.get(1).is_some_and(|item| item.is("SEARCH"));
            items.into_iter().skip(2).filter_map(|item| item.number()).filter(|_| ours).collect::<Vec<_>>()
        });
        Ok(found.collect())
    }

    /// Adds or removes a mark such as \Seen.
    pub fn mark(&mut self, uids: impl Display, mark: &str, on: bool) -> Answer<()> {
        let sign = if on { '+' } else { '-' };
        self.run(&format!("UID STORE {uids} {sign}FLAGS.SILENT ({mark})")).map(drop)
    }

    pub fn move_to(&mut self, uids: impl Display, place: &str) -> Answer<()> {
        let place = quote(place)?;
        if self.can("MOVE") {
            return self.run(&format!("UID MOVE {uids} {place}")).map(drop);
        }
        self.run(&format!("UID COPY {uids} {place}"))?;
        self.erase(uids)
    }

    /// Without UIDPLUS a server can only erase all marked messages at once. Then this one keeps
    /// its mark, and Mail does not show it any more.
    pub fn erase(&mut self, uids: impl Display) -> Answer<()> {
        self.mark(&uids, "\\Deleted", true)?;
        if self.can("UIDPLUS") {
            self.run(&format!("UID EXPUNGE {uids}"))?;
        }
        Ok(())
    }

    pub fn add(&mut self, place: &str, marks: &str, message: &[u8]) -> Answer<()> {
        self.run_with(&format!("APPEND {} ({marks}) {{{}}}", quote(place)?, message.len()), &[message]).map(drop)
    }

    /// Waits until the server tells about a change in the open mailbox. False when there was none
    /// for as long as `goes_on`, which is asked every minute.
    pub fn idle(&mut self, mut goes_on: impl FnMut() -> bool) -> Answer<bool> {
        self.last += 1;
        let tag = format!("u{} ", self.last);
        self.wire.send(format!("{tag}IDLE\r\n").as_bytes())?;
        let mut changed = false;
        loop {
            let answer = self.answer()?;
            if answer.starts_with(b"+") {
                break;
            }
            if let Some(result) = answer.strip_prefix(tag.as_bytes()) {
                return Err(said(result));
            }
            changed = true;
        }
        while !changed && goes_on() {
            // "* OK Still here" is no news.
            changed = self.wire.wait(Duration::from_secs(60))? && !self.answer()?.starts_with(b"* OK");
        }
        self.wire.send(b"DONE\r\n")?;
        while !self.answer()?.starts_with(tag.as_bytes()) {
            changed = true;
        }
        Ok(changed)
    }
}

/// "\0name\0password" in Base64, as SASL PLAIN asks for it.
pub fn plain_login(user: &str, password: &str) -> String {
    base64(format!("\0{user}\0{password}").as_bytes())
}

pub fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for three in bytes.chunks(3) {
        let bits = three.iter().fold(0u32, |bits, byte| bits << 8 | u32::from(*byte)) << (8 * (3 - three.len()));
        for place in 0..4 {
            let letter = LETTERS[(bits >> (18 - 6 * place) & 63) as usize] as char;
            text.push(if place <= three.len() { letter } else { '=' });
        }
    }
    text
}

/* ---------- One message ---------- */

pub struct Message<'a> {
    fields: Vec<Item<'a>>,
}

impl Message<'_> {
    /// The value after a name. BODY[TEXT]<0> is found as "BODY[TEXT]".
    pub fn field(&self, name: &str) -> Option<&Item<'_>> {
        let is_it = |item: &Item| {
            let text = item.text();
            text.split('<').next().unwrap_or_default().eq_ignore_ascii_case(name)
        };
        self.fields.chunks(2).find(|pair| is_it(&pair[0])).and_then(|pair| pair.get(1))
    }

    pub fn bytes(&self, name: &str) -> &[u8] {
        if let Some(Item::Text(bytes)) = self.field(name) { bytes } else { &[] }
    }

    /// The lines of the header that were asked for. Servers write their names back as they like.
    pub fn header(&self) -> &[u8] {
        let is_it = |item: &Item| item.text().to_ascii_uppercase().starts_with("BODY[HEADER");
        match self.fields.chunks(2).find(|pair| is_it(&pair[0])).and_then(|pair| pair.get(1)) {
            Some(Item::Text(bytes)) => bytes,
            _ => &[],
        }
    }

    pub fn uid(&self) -> Option<u32> {
        self.field("UID")?.number()
    }

    pub fn has(&self, mark: &str) -> bool {
        self.field("FLAGS").is_some_and(|marks| marks.list().iter().any(|item| item.is(mark)))
    }

    /// The parts of the message that hold something, in order.
    /// Names that a person gave to the message with Gmail. Those with a meaning come as marks.
    pub fn labels(&self) -> Vec<String> {
        let list = self.field("X-GM-LABELS").map(Item::list).unwrap_or_default();
        list.iter().map(Item::text).filter(|name| !name.starts_with('\\')).take(50).map(|name| decode_name(&name)).collect()
    }

    pub fn parts(&self) -> Vec<Part> {
        let mut parts = Vec::new();
        if let Some(body) = self.field("BODYSTRUCTURE") {
            collect_parts(body.list(), "", &mut parts);
        }
        parts
    }
}

/// A part as the server describes it. All of it was written by the sender.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Part {
    /// Its place in the message, such as "1.2".
    pub path: String,
    /// Such as "text/plain", in small letters.
    pub kind: String,
    pub details: Vec<(String, String)>,
    pub encoding: String,
    pub size: u32,
    pub id: String,
    pub attached: bool,
}

fn collect_parts(body: &[Item], path: &str, parts: &mut Vec<Part>) {
    if parts.len() >= MOST_PARTS {
        return;
    }
    if matches!(body.first(), Some(Item::List(_))) {
        for (at, child) in body.iter().take_while(|item| matches!(item, Item::List(_))).enumerate() {
            let path = if path.is_empty() { (at + 1).to_string() } else { format!("{path}.{}", at + 1) };
            collect_parts(child.list(), &path, parts);
        }
        return;
    }
    let text = |at: usize| body.get(at).map(Item::text).unwrap_or_default();
    let kind = format!("{}/{}", text(0), text(1)).to_ascii_lowercase();
    // Behind the fields that every part has, some kinds have more. Then come a checksum and the
    // disposition.
    let own = if kind.starts_with("text/") { 1 } else if kind == "message/rfc822" { 3 } else { 0 };
    let disposition = body.get(8 + own).map(Item::list).unwrap_or_default();
    let pairs = |item: Option<&Item>| -> Vec<(String, String)> {
        item.map(Item::list).unwrap_or_default().chunks_exact(2).map(|pair| (pair[0].text().to_ascii_lowercase(), pair[1].text())).collect()
    };
    let mut details = pairs(disposition.get(1));
    details.extend(pairs(body.get(2)));
    parts.push(Part {
        path: if path.is_empty() { "1".into() } else { path.to_owned() },
        attached: disposition.first().is_some_and(|word| word.text().eq_ignore_ascii_case("attachment")),
        kind,
        details,
        encoding: text(5).to_ascii_lowercase(),
        size: body.get(6).and_then(Item::number).unwrap_or(0),
        id: text(3).trim_matches(['<', '>']).to_owned(),
    });
}

/* ---------- One mailbox ---------- */

#[derive(Clone, Debug, PartialEq)]
pub struct Mailbox {
    /// As the server writes it, for later requests.
    pub name: String,
    pub title: String,
    pub role: Option<&'static str>,
    /// What stands between the name of a mailbox and the one it is in.
    pub mark: String,
}

/// The mailboxes with a meaning: how the shell calls it, the name of a new one, the mark of the
/// server, and names that servers without marks use.
const ROLES: &[(&str, &str, &str, &[&str])] = &[
    ("inbox", "INBOX", "\\Inbox", &["inbox"]),
    ("drafts", "Drafts", "\\Drafts", &["drafts", "draft", "entwürfe", "brouillons", "borradores"]),
    ("sent", "Sent", "\\Sent", &["sent", "sent items", "sent messages", "sent mail", "gesendet", "gesendete objekte", "envoyés", "enviados"]),
    ("archive", "Archive", "\\Archive", &["archive", "archives", "archiv"]),
    ("junk", "Junk", "\\Junk", &["junk", "spam", "junk e-mail", "junk email", "bulk mail", "bulk"]),
    ("later", "Later", "\\Snoozed", &["later"]),
    ("starred", "Starred", "\\Flagged", &[]),
    ("important", "Important", "\\Important", &[]),
    ("trash", "Trash", "\\Trash", &["trash", "deleted items", "deleted messages", "deleted", "papierkorb", "corbeille", "papelera"]),
];

fn role_of(role: &str) -> Option<(&'static str, &'static str)> {
    ROLES.iter().find(|(id, ..)| *id == role).map(|(id, title, ..)| (*id, *title))
}

impl Mailbox {
    fn read(items: &[Item]) -> Option<Mailbox> {
        let [_, list, marks, mark, name, ..] = items else { return None };
        if !list.is("LIST") || marks.list().iter().any(|item| item.is("\\Noselect") || item.is("\\NonExistent")) {
            return None;
        }
        let (name, mark) = (name.text(), mark.text());
        let has = |word: &str| marks.list().iter().any(|item| item.is(word));
        let mut role = ROLES.iter().find(|(.., mark, _)| has(mark)).map(|(id, ..)| *id);
        if name.eq_ignore_ascii_case("INBOX") {
            role = Some("inbox");
        } else if has("\\All") {
            // Gmail has no archive: a message without a label is only in "All Mail".
            role = Some("archive");
        }
        let names = decode_name(&name);
        let mut names: Vec<&str> = if mark.is_empty() { vec![&names] } else { names.split(&mark).collect() };
        if names.len() > 1 && (names[0].eq_ignore_ascii_case("INBOX") || names[0] == "[Gmail]") {
            names.remove(0);
        }
        let title = names.join(" / ").chars().filter(|letter| !letter.is_control()).take(100).collect();
        Some(Mailbox { name, title, role, mark })
    }
}

/// On some servers everything lies below the inbox.
fn name_for(boxes: &[Mailbox], title: &str) -> String {
    let below = boxes.iter().find(|place| place.name.to_ascii_uppercase().starts_with("INBOX") && place.name.len() > 6);
    let only_below = boxes.iter().all(|place| place.name.to_ascii_uppercase().starts_with("INBOX"));
    match below.and_then(|place| place.name.chars().nth(5)) {
        Some(mark) if only_below => format!("INBOX{mark}{title}"),
        _ => title.to_owned(),
    }
}

/// The name on the server for a title that a person typed. "Work / Bills" lies in "Work".
fn path_for(boxes: &[Mailbox], title: &str) -> Answer<String> {
    let mark = boxes.iter().map(|place| place.mark.as_str()).find(|mark| !mark.is_empty()).unwrap_or("/");
    let words: Vec<&str> = title.split('/').map(str::trim).filter(|word| !word.is_empty()).collect();
    if words.is_empty() || title.len() > 200 || title.chars().any(char::is_control) {
        return Err("This name cannot be used".into());
    }
    if words.iter().any(|word| word.contains(mark) || word.contains(['*', '%'])) {
        return Err(format!("The name cannot contain {mark}, * or %"));
    }
    let name = name_for(boxes, &words.iter().map(|word| encode_name(word)).collect::<Vec<_>>().join(mark));
    if boxes.iter().any(|place| place.name.eq_ignore_ascii_case(&name)) { Err("A mailbox with this name already exists".into()) } else { Ok(name) }
}

/// Only one mailbox has each role. A mark of the server counts more than a name.
fn name_roles(boxes: &mut [Mailbox]) {
    for (id, _, _, names) in ROLES {
        let mut found = false;
        for place in boxes.iter_mut().filter(|place| place.role == Some(id)) {
            place.role = if found { None } else { Some(id) };
            found = true;
        }
        let by_name = boxes.iter_mut().find(|place| place.role.is_none() && names.contains(&place.title.to_lowercase().as_str()));
        if let (false, Some(place)) = (found, by_name) {
            place.role = Some(id);
        }
    }
}

/// The other way round of `decode_name`.
fn encode_name(name: &str) -> String {
    let mut made = String::new();
    let mut foreign: Vec<u8> = Vec::new();
    let close = |foreign: &mut Vec<u8>, made: &mut String| {
        if !foreign.is_empty() {
            *made += &format!("&{}-", base64(foreign).trim_end_matches('=').replace('/', ","));
            foreign.clear();
        }
    };
    for letter in name.chars() {
        if (' '..='~').contains(&letter) {
            close(&mut foreign, &mut made);
            made.push(letter);
            if letter == '&' {
                made.push('-');
            }
        } else {
            let mut units = [0; 2];
            foreign.extend(letter.encode_utf16(&mut units).iter().flat_map(|unit| unit.to_be_bytes()));
        }
    }
    close(&mut foreign, &mut made);
    made
}

/// Old servers write "Entwürfe" as "Entw&APw-rfe": UTF-16 in a Base64 of its own.
pub fn decode_name(name: &str) -> String {
    let mut text = String::new();
    let mut rest = name;
    while let Some((before, after)) = rest.split_once('&') {
        text.push_str(before);
        let Some((code, end)) = after.split_once('-') else { return name.to_owned() };
        rest = end;
        if code.is_empty() {
            text.push('&');
            continue;
        }
        let (mut bits, mut count, mut units) = (0u32, 0, Vec::new());
        for letter in code.bytes() {
            let value = match letter {
                b'A'..=b'Z' => letter - b'A',
                b'a'..=b'z' => letter - b'a' + 26,
                b'0'..=b'9' => letter - b'0' + 52,
                b'+' => 62,
                b',' => 63,
                _ => return name.to_owned(),
            };
            bits = bits << 6 | u32::from(value);
            count += 6;
            if count >= 16 {
                count -= 16;
                units.push((bits >> count) as u16);
                bits &= (1 << count) - 1;
            }
        }
        text.push_str(&String::from_utf16_lossy(&units));
    }
    text + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(path: &str, kind: &str, attached: bool) -> (String, String, bool) {
        (path.into(), kind.into(), attached)
    }

    #[test]
    fn answers_are_read() {
        let answer = b"* 12 FETCH (UID 7 FLAGS (\\Seen custom) BODY[HEADER.FIELDS (FROM TO)] {5}\r\na)\"b\x01 BODY[TEXT]<0> \"x\\\"y\" X NIL)\r\n";
        let items = parse(answer);
        assert_eq!(items[1].number(), Some(12));
        let Item::List(fields) = items.into_iter().nth(3).unwrap() else { panic!() };
        let message = Message { fields };
        assert_eq!(message.uid(), Some(7));
        assert!(message.has("\\seen") && !message.has("\\Flagged"));
        assert_eq!(message.bytes("BODY[HEADER.FIELDS (FROM TO)]"), b"a)\"b\x01");
        assert_eq!(message.bytes("BODY[TEXT]"), b"x\"y");
    }

    #[test]
    fn broken_answers_do_no_harm() {
        let deep = "(".repeat(100_000);
        for answer in [deep.as_str(), "* 1 FETCH (UID", "\"open", "\"end\\", "{99999999999999999999}\r\nx", "{5}\r\nab", "{", "{5}", ")))", "a[b (", ""] {
            parse(answer.as_bytes());
        }
        assert_eq!(literal_size(b"* x {12}\r\n"), Some(12));
        for line in ["* x", "{}\r\n", "{-1}\r\n", "{99999999999999999999999}\r\n", "}\r\n"] {
            assert_eq!(literal_size(line.as_bytes()), None, "{line}");
        }
    }

    #[test]
    fn parts_of_a_message_are_found() {
        let answer = br#"* 1 FETCH (BODYSTRUCTURE (((("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 9 1 NIL NIL NIL)("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "BASE64" 90 2 NIL NIL NIL) "ALTERNATIVE" ("BOUNDARY" "b") NIL NIL)("IMAGE" "PNG" ("NAME" "a.png") "<pic@x>" NIL "BASE64" 100 NIL ("INLINE" ("FILENAME" "a.png")) NIL) "RELATED" NIL)("APPLICATION" "PDF" NIL NIL NIL "BASE64" 4000 NIL ("ATTACHMENT" ("FILENAME" "b.pdf")) NIL)("MESSAGE" "RFC822" NIL NIL NIL "7BIT" 50 ("d" "s" NIL NIL NIL NIL NIL NIL NIL NIL) ("TEXT" "PLAIN" NIL NIL NIL "7BIT" 5 1) 3 NIL ("attachment" NIL)) "MIXED" ("BOUNDARY" "a") NIL NIL))"#;
        let items = parse(answer);
        let Some(Item::List(fields)) = items.into_iter().nth(3) else { panic!() };
        let parts = Message { fields }.parts();
        let short: Vec<_> = parts.iter().map(|part| (part.path.clone(), part.kind.clone(), part.attached)).collect();
        assert_eq!(short, [
            part("1.1.1", "text/plain", false),
            part("1.1.2", "text/html", false),
            part("1.2", "image/png", false),
            part("2", "application/pdf", true),
            part("3", "message/rfc822", true),
        ]);
        assert_eq!((parts[2].id.as_str(), parts[1].encoding.as_str(), parts[3].size), ("pic@x", "base64", 4000));
        assert_eq!(parts[3].details, [("filename".to_owned(), "b.pdf".to_owned())]);
    }

    #[test]
    fn mailboxes_get_their_roles() {
        let read = |line: &str| Mailbox::read(&parse(line.as_bytes()));
        let mut boxes: Vec<_> = [
            r#"* LIST (\HasNoChildren) "/" INBOX"#,
            r#"* LIST (\HasChildren \Noselect) "/" "[Gmail]""#,
            r#"* LIST (\All) "/" "[Gmail]/All Mail""#,
            r#"* LIST () "/" "Sent""#,
            r#"* LIST (\Sent) "/" "Entw&APw-rfe &- mehr/A \"b\"""#,
            r#"* LIST () "." INBOX.Papierkorb"#,
        ].iter().filter_map(|line| read(line)).collect();
        name_roles(&mut boxes);
        let short: Vec<_> = boxes.iter().map(|place| (place.title.as_str(), place.role)).collect();
        assert_eq!(short, [
            ("INBOX", Some("inbox")),
            ("All Mail", Some("archive")),
            ("Sent", None),
            ("Entwürfe & mehr / A \"b\"", Some("sent")),
            ("Papierkorb", Some("trash")),
        ]);
    }

    #[test]
    fn names_of_new_mailboxes_are_understood() {
        for name in ["Bills", "Entwürfe & mehr", "فواتير", "😀 a"] {
            assert!(encode_name(name).is_ascii());
            assert_eq!(decode_name(&encode_name(name)), name);
        }
        assert_eq!(encode_name("Entwürfe"), "Entw&APw-rfe");
        let read = |line: &str| Mailbox::read(&parse(line.as_bytes())).unwrap();
        let below = [read(r#"* LIST () "." INBOX"#), read(r#"* LIST () "." INBOX.Work"#)];
        assert_eq!(path_for(&below, "Work / Bills").unwrap(), "INBOX.Work.Bills");
        assert!(path_for(&below, "work").is_err() && path_for(&below, "a.b").is_err() && path_for(&below, " / ").is_err() && path_for(&below, "a\r\nb").is_err());
        assert_eq!(path_for(&[read(r#"* LIST () "/" INBOX"#)], "New").unwrap(), "New");
    }

    #[test]
    fn nobody_can_add_a_command() {
        assert_eq!(quote(r#"a"b\"#).unwrap(), r#""a\"b\\""#);
        assert!(quote("a\r\nu1 DELETE INBOX").is_err());
        assert_eq!(plain_login("a", "bc"), "AGEAYmM=");
        assert_eq!([base64(b"f"), base64(b"fo"), base64(b"foo"), base64(b"")], ["Zg==", "Zm8=", "Zm9v", ""]);
        assert_eq!(said(b"[AUTH] No\x1b[2J way\r\n"), "No[2J way");
    }
}
