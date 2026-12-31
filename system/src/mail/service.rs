//! The process that talks to mail servers and reads letters, and to servers with calendars and
//! contacts (online/service.rs). It runs only while there is an account. A letter that breaks a parser ends this process and not the desktop, and the system
//! lets it reach no files but its own.
//!
//! It gets requests as lines of JSON, { id, ask, about }, and answers with { id, answer } or
//! { id, error }. News are { event }.

use super::accounts::{self, folder, line_of, Account};
use super::imap::{Imap, Item, Message, Part, Selected, REFUSED};
use super::{letter, smtp};
use crate::online::{self, service::Online};
use crate::run::Answer;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

/// Letters in one part of the list.
const PAGE: usize = 40;
/// So many letters can be moved with one request.
const MOST_AT_ONCE: usize = 1000;
/// So much of a letter is shown as it came.
const LONGEST_SOURCE: u32 = 1 << 20;
/// Servers take about 25 MB, and in a letter a file grows by a third.
const LARGEST_FILES: u64 = 25 << 20;
const LARGEST_SAVED: u32 = 68 << 20;
const LARGEST_PICTURE: u32 = 4 << 20;
const MINUTE: Duration = Duration::from_secs(60);

type Out = Arc<dyn Fn(Value) + Send + Sync>;

/// A connection that waits for the next request.
type Line = Mutex<Option<Imap>>;

/// One account at work.
struct Post {
    account: Account,
    line: Line,
    /// For a letter that somebody opens while the first one is at work.
    second: Line,
    gone: AtomicBool,
}

impl Post {
    fn new(account: Account) -> Arc<Post> {
        Arc::new(Post { account, line: Mutex::default(), second: Mutex::default(), gone: AtomicBool::new(false) })
    }

    /// Does something on the connection of this account, which is opened again when it was lost.
    fn with<T>(&self, work: impl FnOnce(&mut Imap) -> Answer<T>) -> Answer<T> {
        let mut line = self.line.lock().unwrap();
        let there = line.take().and_then(|mut open| open.answers_soon().then_some(open));
        let open = there.map_or_else(|| Imap::open(&self.account), Ok)?;
        finish(&mut line, open, work)
    }

    /// The same for questions, which change nothing and can be asked again. That saves the time to look
    /// first whether the connection was lost.
    fn asks<T>(&self, work: impl Fn(&mut Imap) -> Answer<T>) -> Answer<T> {
        self.ask_on(&mut self.line.lock().unwrap(), work)
    }

    /// The same for what somebody waits for: it does not queue behind lists and searches.
    fn asks_now<T>(&self, work: impl Fn(&mut Imap) -> Answer<T>) -> Answer<T> {
        if let Ok(mut line) = self.line.try_lock() {
            return self.ask_on(&mut line, work);
        }
        let mut second = self.second.lock().unwrap();
        if second.is_none() {
            // Some servers allow only a few connections.
            let Ok(open) = Imap::open(&self.account) else {
                drop(second);
                return self.asks(work);
            };
            *second = Some(open);
        }
        if let Some(open) = second.as_mut() {
            // What the other connection changed is not known here.
            open.forget_selected();
        }
        self.ask_on(&mut second, work)
    }

    /// A connection can be lost without a word, for example when the computer goes to another network.
    /// So one that was there before has to answer soon, and otherwise a new one is asked the same.
    fn ask_on<T>(&self, line: &mut Option<Imap>, work: impl Fn(&mut Imap) -> Answer<T>) -> Answer<T> {
        if let Some(mut open) = line.take() {
            open.doubt();
            let result = work(&mut open);
            if open.is_alive() {
                *line = Some(open);
                return result;
            }
            if !open.is_doubted() {
                return result;
            }
        }
        finish(line, Imap::open(&self.account)?, work)
    }
}

/// Does the work, and keeps the connection for the next one if it is still good.
fn finish<T>(line: &mut Option<Imap>, mut open: Imap, work: impl FnOnce(&mut Imap) -> Answer<T>) -> Answer<T> {
    let result = work(&mut open);
    if open.is_alive() {
        *line = Some(open);
    }
    result
}

/// Opens a mailbox for a letter that the page knows from a list. `about` has the validity of its number
/// from there: after a server gave new numbers, the same one is another letter.
fn enter(line: &mut Imap, name: &str, about: &Value) -> Answer<Selected> {
    let selected = line.enter(name)?;
    if is_valid(&selected, about) { Ok(selected) } else { Err(RENUMBERED.into()) }
}

const RENUMBERED: &str = "This mailbox was changed on the server. Open it again";

fn is_valid(selected: &Selected, about: &Value) -> bool {
    about["validity"].as_u64().is_none_or(|known| known == u64::from(selected.validity))
}

pub struct Service {
    posts: Mutex<Vec<Arc<Post>>>,
    out: Out,
}

fn uid_of(about: &Value) -> Answer<u32> {
    about["uid"].as_u64().and_then(|uid| u32::try_from(uid).ok()).filter(|uid| *uid > 0).ok_or("Unknown message".into())
}

/// The letters that something is done with: { uid } or { uids }, as the server wants to read them.
fn uids_of(about: &Value) -> Answer<String> {
    let Some(list) = about["uids"].as_array() else { return uid_of(about).map(|uid| uid.to_string()) };
    let uids = list.iter().map(|uid| uid_of(&json!({ "uid": uid })).map(|uid| uid.to_string())).collect::<Answer<Vec<_>>>()?;
    if uids.is_empty() || uids.len() > MOST_AT_ONCE { Err("Choose fewer messages".into()) } else { Ok(uids.join(",")) }
}

impl Service {
    pub fn start(accounts: Vec<Account>, out: Out) -> Arc<Service> {
        let service = Arc::new(Service { posts: Mutex::default(), out });
        for account in accounts {
            service.begin(account);
        }
        service
    }

    fn begin(&self, account: Account) {
        let post = Post::new(account);
        self.posts.lock().unwrap().push(Arc::clone(&post));
        let out = Arc::clone(&self.out);
        std::thread::spawn(move || watch(&post, &out));
    }

    pub fn is_empty(&self) -> bool {
        self.posts.lock().unwrap().is_empty()
    }

    fn end(&self, address: &str) {
        self.posts.lock().unwrap().retain(|post| {
            let ends = post.account.address == address;
            post.gone.fetch_or(ends, Ordering::Relaxed);
            !ends
        });
    }

    fn save(&self) -> Answer<()> {
        let list: Vec<Account> = self.posts.lock().unwrap().iter().map(|post| post.account.clone()).collect();
        accounts::save(&list)
    }

    pub fn answer(&self, ask: &str, about: &Value) -> Answer<Value> {
        match ask {
            "mail.add" => return self.add(about),
            "mail.remove" => return self.remove(about["account"].as_str().unwrap_or_default()).map(|()| Value::Null),
            _ => {}
        }
        let id = about["account"].as_str().unwrap_or_default();
        let post = self.posts.lock().unwrap().iter().find(|post| post.account.address == id).cloned().ok_or("Unknown account")?;
        let place = about["box"].as_str().unwrap_or_default();
        match ask {
            "mail.boxes" => post.asks(boxes),
            "mail.list" => list(&post, place, about),
            "mail.read" => read(&post, place, about),
            "mail.mark" => {
                let mark = match about["mark"].as_str() {
                    Some("read") => "\\Seen",
                    Some("flagged") => "\\Flagged",
                    _ => return Err("Unknown mark".into()),
                };
                let all = about["all"] == true;
                let uids = if all { "1:*".into() } else { uids_of(about)? };
                post.with(|line| {
                    let selected = enter(line, place, about)?;
                    if all && line.select(&selected.name)?.count == 0 {
                        return Ok(());
                    }
                    line.mark(uids, mark, about["on"].as_bool().unwrap_or(false))
                })?;
                Ok(Value::Null)
            }
            "mail.move" => {
                let uids = uids_of(about)?;
                post.with(|line| {
                    // One with a meaning, or one of the person by its name.
                    let target = match about["into"].as_str() {
                        Some(name) => name.to_owned(),
                        None => line.place_for(about["to"].as_str().unwrap_or_default())?,
                    };
                    enter(line, place, about)?;
                    if target == place { Ok(()) } else { line.move_to(uids, &target) }
                })?;
                Ok(Value::Null)
            }
            "mail.label" => {
                let uids = uids_of(about)?;
                post.with(|line| {
                    enter(line, place, about)?;
                    line.label(&uids, about["label"].as_str().unwrap_or_default(), about["on"] == true)
                })?;
                Ok(Value::Null)
            }
            "mail.folder" => {
                let title = line_of(&about["title"], 200)?;
                post.with(|line| match about["do"].as_str() {
                    Some("make") => line.make(&title).map(Value::from),
                    Some("rename") => line.rename(place, &title).map(Value::from),
                    Some("remove") => line.remove(place).map(|()| Value::Null),
                    _ => Err("Unknown request".into()),
                })
            }
            // Only where letters are thrown away.
            "mail.empty" => {
                post.with(|line| {
                    if !line.boxes()?.iter().any(|own| own.name == place && matches!(own.role, Some("trash" | "junk"))) {
                        return Err("Only Trash and Junk can be emptied".into());
                    }
                    line.select(place)?;
                    line.empty()
                })?;
                Ok(Value::Null)
            }
            "mail.source" => source(&post, place, about),
            "mail.thread" => thread(&post, about),
            "mail.back" => back(&post, about),
            "mail.erase" => {
                let uids = uids_of(about)?;
                post.with(|line| {
                    enter(line, place, about)?;
                    line.erase(uids)
                })?;
                Ok(Value::Null)
            }
            "mail.save" => {
                let (part, bytes) = attached(&post, about, LARGEST_SAVED)?;
                let file = new_file();
                std::fs::write(folder().join(&file), bytes).map_err(|error| format!("The file was not saved: {error}"))?;
                Ok(json!({ "file": file, "name": letter::name_of(&part) }))
            }
            "mail.picture" => {
                let (part, bytes) = attached(&post, about, LARGEST_PICTURE)?;
                match part.kind.as_str() {
                    "image/png" | "image/jpeg" | "image/gif" | "image/webp" => Ok(format!("data:{};base64,{}", part.kind, super::imap::base64(&bytes)).into()),
                    _ => Err("This is not a picture".into()),
                }
            }
            "mail.send" => send(&post, about),
            "mail.draft" => {
                let written = write(&post, about, true)?;
                post.with(|line| {
                    let place = line.place_for("drafts")?;
                    line.add(&place, "\\Draft \\Seen", &written.bytes)?;
                    drop_old_draft(line, about);
                    // Where it is now, so that the next one can take its place.
                    let selected = line.enter(&place)?;
                    let found = line.search(&format!("UID SEARCH HEADER Message-ID \"{}\"", written.id), &[])?;
                    Ok(json!({ "box": place, "uid": found.last(), "validity": selected.validity }))
                })
            }
            _ => Err("Unknown request".into()),
        }
    }

    /// An account is saved only after both servers took the password.
    fn add(&self, about: &Value) -> Answer<Value> {
        let account = Account::read(about)?;
        Service::check(&account)?;
        self.keep(account)?;
        Ok(Value::Null)
    }

    pub fn check(account: &Account) -> Answer<()> {
        Imap::open(account)?;
        smtp::check(account)
    }

    /// Takes an account whose password is known to work.
    pub fn keep(&self, account: Account) -> Answer<()> {
        self.end(&account.address);
        self.begin(account);
        self.save()
    }

    pub fn remove(&self, address: &str) -> Answer<()> {
        self.end(address);
        self.save()
    }
}

/* ---------- Reading ---------- */

fn boxes(line: &mut Imap) -> Answer<Value> {
    let found = line.boxes()?;
    let mut list = Vec::new();
    for place in found {
        // Counting all of them would take a request each. These are the ones people look at.
        let unread = if place.role == Some("inbox") { line.unread(&place.name).unwrap_or(0) } else { 0 };
        list.push(json!({ "name": place.name, "title": place.title, "role": place.role, "unread": unread }));
        if line.has_labels() {
            list.last_mut().unwrap()["labels"] = true.into();
        }
    }
    Ok(list.into())
}

const HEADERS: &str = "BODY[HEADER.FIELDS (DATE FROM TO CC REPLY-TO SUBJECT MESSAGE-ID REFERENCES IN-REPLY-TO LIST-ID LIST-UNSUBSCRIBE PRECEDENCE AUTO-SUBMITTED)]";

/// The text that the user reads in a letter, and not a file that happens to be a text.
fn is_shown(part: &Part) -> bool {
    let named = part.details.iter().any(|(name, _)| name.starts_with("filename") || name.starts_with("name"));
    matches!(part.kind.as_str(), "text/plain" | "text/html") && !part.attached && !named
}

/// Lines for the list. `read` asks for the letters, and then the beginnings of their texts come,
/// with one request for all letters that are built alike.
fn rows(line: &mut Imap, read: impl FnOnce(&mut Imap, &str, &mut dyn FnMut(&Message)) -> Answer<()>) -> Answer<Vec<Value>> {
    let mut rows = Vec::new();
    let mut texts: HashMap<(String, String), HashMap<u32, Part>> = HashMap::new();
    let own = if line.has_labels() { "X-GM-THRID X-GM-LABELS " } else { "" };
    let what = format!("UID FLAGS {own}BODYSTRUCTURE {}<0.16384>", HEADERS.replacen("BODY", "BODY.PEEK", 1));
    read(line, &what, &mut |message| {
        // Erased letters can still be there.
        let Some(uid) = message.uid().filter(|_| !message.has("\\Deleted") && rows.len() < PAGE) else { return };
        let parts = message.parts();
        let mut row = letter::head(message.bytes(HEADERS));
        row["uid"] = uid.into();
        row["read"] = message.has("\\Seen").into();
        row["flagged"] = message.has("\\Flagged").into();
        row["answered"] = message.has("\\Answered").into();
        if let Some(thread) = message.field("X-GM-THRID") {
            row["thread"] = thread.text().into();
            row["labels"] = message.labels().into();
        }
        row["files"] = parts.iter().any(|part| !is_shown(part) && (part.attached || part.id.is_empty())).into();
        rows.push(row);
        let mut shown = parts.into_iter().filter(is_shown).collect::<Vec<_>>();
        shown.sort_by_key(|part| part.kind != "text/plain");
        if let Some(part) = shown.into_iter().next() {
            texts.entry((part.path.clone(), part.kind.clone())).or_default().insert(uid, part);
        }
    })?;
    for ((path, kind), parts) in texts {
        let uids = parts.keys().map(u32::to_string).collect::<Vec<_>>().join(",");
        // The beginning of a page is often only about its looks.
        let size = if kind == "text/html" { 6000 } else { 800 };
        line.read(&uids, &format!("UID BODY.PEEK[{path}]<0.{size}>"), &mut |message: &Message| {
            let part = message.uid().and_then(|uid| parts.get(&uid));
            let row = rows.iter_mut().find(|row| row["uid"].as_u64() == message.uid().map(u64::from));
            if let (Some(part), Some(row)) = (part, row) {
                row["preview"] = letter::preview(part, message.bytes(&format!("BODY[{path}]"))).into();
            }
        })?;
    }
    rows.sort_by_key(|row| std::cmp::Reverse(row["uid"].as_u64()));
    Ok(rows)
}

/// What a person looks for: how the server is asked, and the texts that go with it. `about.search` is
/// { from, to, subject, text, since, before, unread, flagged, files, larger }.
fn wanted(line: &Imap, about: &Value) -> Answer<(String, Vec<(&'static str, String)>)> {
    let (mut marks, mut texts) = (String::new(), Vec::new());
    let find = line_of(&about["find"], 200)?;
    let search = &about["search"];
    if about["flagged"] == true || search["flagged"] == true {
        marks += " FLAGGED";
    }
    if about["unread"] == true || search["unread"] == true {
        marks += " UNSEEN";
    }
    // Gmail looks for all of this by itself, and faster.
    if line.has_labels() && !find.is_empty() {
        texts.push(("X-GM-RAW", find));
        return Ok((marks, texts));
    }
    if !search.is_object() && !find.is_empty() {
        texts.push(("TEXT", find));
        return Ok((marks, texts));
    }
    for (key, word) in [("since", "SINCE"), ("before", "BEFORE")] {
        if let Some(day) = search[key].as_str() {
            marks += &format!(" {word} {}", day_of(day).ok_or("This date is not valid")?);
        }
    }
    if let Some(size) = search["larger"].as_u64() {
        marks += &format!(" LARGER {}", size.min(u64::from(u32::MAX)));
    }
    if search["files"] == true {
        // The usual way to build a letter with files. A server knows no better question.
        marks += " HEADER Content-Type multipart/mixed";
    }
    for (key, word) in [("from", "FROM"), ("to", "TO"), ("subject", "SUBJECT"), ("text", "TEXT")] {
        for text in search[key].as_array().into_iter().flatten().take(10) {
            let text = line_of(text, 200)?;
            if !text.is_empty() {
                texts.push((word, text));
            }
        }
    }
    Ok((marks, texts))
}

/// "2026-12-05" as servers write it: 5-Dec-2026.
fn day_of(day: &str) -> Option<String> {
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let mut parts = day.split('-').map(|part| part.parse::<usize>().ok());
    let (year, month, day) = (parts.next()??, parts.next()??, parts.next()??);
    let fits = parts.next().is_none() && (1970..=9999).contains(&year) && (1..=31).contains(&day);
    MONTHS.get(month.checked_sub(1)?).filter(|_| fits).map(|month| format!("{day}-{month}-{year}"))
}

/// A part of a mailbox, newest first: the newest letters, or those `before` a uid. With `find` or
/// `flagged` only the letters that the server finds.
fn list(post: &Post, place: &str, about: &Value) -> Answer<Value> {
    let before = about["before"].as_u64().and_then(|uid| u32::try_from(uid).ok());
    post.asks(|line| {
        let selected = line.select(place)?;
        if before.is_some() && !is_valid(&selected, about) {
            return Err(RENUMBERED.into());
        }
        let more;
        let items;
        let (marks, texts) = wanted(line, about)?;
        if marks.is_empty() && texts.is_empty() {
            let end = match before {
                Some(uid) => line.place_of(uid)?.map_or(selected.count, |place| place - 1),
                None => selected.count,
            };
            let start = end.saturating_sub(PAGE as u32) + 1;
            items = if end > 0 { rows(line, |line, what, add| line.read_places(start, end, what, add))? } else { Vec::new() };
            more = start > 1 && end > 0;
        } else {
            let older = before.map_or(String::new(), |uid| format!(" UID 1:{}", uid.saturating_sub(1).max(1)));
            let all = if older.is_empty() && marks.is_empty() { " ALL" } else { "" };
            let texts: Vec<(&str, &str)> = texts.iter().map(|(place, text)| (*place, text.as_str())).collect();
            let mut found = line.search(&format!("UID SEARCH{older}{marks}{all}"), &texts)?;
            found.retain(|uid| before.is_none_or(|before| *uid < before));
            found.sort_unstable_by(|a, b| b.cmp(a));
            more = found.len() > PAGE;
            let uids: Vec<String> = found.iter().take(PAGE).map(u32::to_string).collect();
            items = if uids.is_empty() { Vec::new() } else { rows(line, |line, what, add| line.read(&uids.join(","), what, add))? };
        }
        // The page asks for the next part with the last uid, so it has to get one.
        Ok(json!({ "more": more && !items.is_empty(), "items": items, "count": selected.count, "validity": selected.validity }))
    })
}

/// The name that a letter has everywhere, as it stands in a search.
fn quoted_id(id: &Value) -> Answer<String> {
    let id = id.as_str().unwrap_or_default();
    let good = !id.is_empty() && id.len() < 300 && id.bytes().all(|letter| letter.is_ascii_graphic() && !b"\"\\<>".contains(&letter));
    if good { Ok(format!("\"{id}\"")) } else { Err("This message has no name of its own".into()) }
}

/// All letters of one conversation, oldest first, from every mailbox where such letters lie. `about` is
/// { root, thread, box }: the name of the first letter, or the number that Gmail gave to all of them.
fn thread(post: &Post, about: &Value) -> Answer<Value> {
    post.asks(|line| {
        let boxes = line.boxes()?;
        let named = |role: &str| boxes.iter().find(|place| place.role == Some(role)).map(|place| place.name.clone());
        let number = about["thread"].as_str().filter(|number| !number.is_empty() && number.bytes().all(|letter| letter.is_ascii_digit()));
        let (places, question) = match (number, named("archive").filter(|_| line.has_labels())) {
            (Some(number), Some(all)) => (vec![all], format!("UID SEARCH X-GM-THRID {number}")),
            _ => {
                let root = quoted_id(&about["root"])?;
                let mut places: Vec<String> = [about["box"].as_str().map(str::to_owned), named("inbox"), named("sent"), named("archive")].into_iter().flatten().collect();
                let mut seen = std::collections::HashSet::new();
                places.retain(|place| seen.insert(place.clone()));
                (places, format!("UID SEARCH OR OR HEADER Message-ID {root} HEADER References {root} HEADER In-Reply-To {root}"))
            }
        };
        let mut all: Vec<Value> = Vec::new();
        for place in places {
            let selected = line.select(&place)?;
            if selected.count == 0 {
                continue;
            }
            let mut found = line.search(&question, &[])?;
            found.sort_unstable_by(|a, b| b.cmp(a));
            found.truncate(PAGE);
            if found.is_empty() {
                continue;
            }
            let uids: Vec<String> = found.iter().map(u32::to_string).collect();
            for mut row in rows(line, |line, what, add| line.read(&uids.join(","), what, add))? {
                // The same letter can lie in two of them.
                if row["id"] != "" && all.iter().any(|own| own["id"] == row["id"]) {
                    continue;
                }
                row["box"] = place.clone().into();
                row["validity"] = selected.validity.into();
                all.push(row);
            }
        }
        all.sort_by_key(|row| row["time"].as_i64());
        Ok(all.into())
    })
}

/// Brings letters back from where they were put, by their names in `ids`: from the mailbox `from` into
/// `into`. Without these from "Later" into the inbox, as new ones.
fn back(post: &Post, about: &Value) -> Answer<Value> {
    let ids = about["ids"].as_array().into_iter().flatten().take(200).map(quoted_id).collect::<Answer<Vec<_>>>()?;
    post.with(|line| {
        let boxes = line.boxes()?;
        let named = |role: &str| boxes.iter().find(|place| place.role == Some(role)).map(|place| place.name.clone());
        // `from` can be the meaning of a mailbox or its name.
        let from = about["from"].as_str().unwrap_or("later");
        let there = named(from).or_else(|| boxes.iter().find(|place| place.name == from).map(|place| place.name.clone()));
        let into = about["into"].as_str().map(str::to_owned).or_else(|| named("inbox"));
        let (Some(there), Some(into)) = (there, into) else { return Ok(0.into()) };
        line.select(&there)?;
        let mut found = Vec::new();
        for id in ids {
            found.extend(line.search(&format!("UID SEARCH HEADER Message-ID {id}"), &[])?);
        }
        if !found.is_empty() {
            let uids = found.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
            if about["into"].is_null() {
                line.mark(&uids, "\\Seen", false)?;
            }
            if there != into {
                line.move_to(uids, &into)?;
            }
        }
        Ok(found.len().into())
    })
}

/// A letter as it came, for people who want to know where it is from.
fn source(post: &Post, place: &str, about: &Value) -> Answer<Value> {
    let uid = uid_of(about)?;
    post.asks(|line| {
        enter(line, place, about)?;
        let mut found = None;
        line.read(&uid.to_string(), &format!("UID BODY.PEEK[]<0.{LONGEST_SOURCE}>"), &mut |message| {
            if message.uid() == Some(uid) {
                found = Some(letter::clean_text(&String::from_utf8_lossy(message.bytes("BODY[]"))));
            }
        })?;
        found.map(Value::from).ok_or("This message no longer exists".into())
    })
}

fn read(post: &Post, place: &str, about: &Value) -> Answer<Value> {
    let uid = uid_of(about)?;
    post.asks_now(|line| {
        enter(line, place, about)?;
        let mut found = None;
        line.read(&uid.to_string(), "UID FLAGS BODYSTRUCTURE BODY.PEEK[HEADER]<0.65536>", &mut |message| {
            if message.uid() == Some(uid) {
                let mut head = letter::head(message.bytes("BODY[HEADER]"));
                head["answered"] = message.has("\\Answered").into();
                found = Some((head, message.parts()));
            }
        })?;
        let (mut head, parts) = found.ok_or("This message no longer exists")?;
        // Four parts are enough for every honest letter.
        let shown: Vec<&Part> = parts.iter().filter(|part| is_shown(part)).take(4).collect();
        let (mut text, mut html) = (String::new(), String::new());
        if !shown.is_empty() {
            let what = shown.iter().map(|part| format!("BODY.PEEK[{}]<0.{}>", part.path, letter::LONGEST_HTML)).collect::<Vec<_>>();
            line.read(&uid.to_string(), &format!("UID {}", what.join(" ")), &mut |message| {
                for part in &shown {
                    let data = message.bytes(&format!("BODY[{}]", part.path));
                    let (whole, more) = if part.kind == "text/html" { (&mut html, letter::html_of(part, data)) } else { (&mut text, letter::text_of(part, data)) };
                    if whole.len() + more.len() <= letter::LONGEST_HTML * 2 {
                        whole.push_str(if whole.is_empty() { "" } else { "\n" });
                        whole.push_str(&more);
                    }
                }
            })?;
        }
        if text.trim().is_empty() && !html.is_empty() {
            text = letter::html_as_text(&html);
        }
        // An invitation says in a part of its own what Calendar has to know.
        if let Some(part) = parts.iter().find(|part| part.kind == "text/calendar") {
            line.read(&uid.to_string(), &format!("UID BODY.PEEK[{}]<0.{}>", part.path, letter::LONGEST_EVENTS), &mut |message| {
                head["calendar"] = letter::events_of(part, message.bytes(&format!("BODY[{}]", part.path))).into();
            })?;
        }
        let files = parts.iter().filter(|part| !shown.contains(part)).map(|part| {
            json!({ "part": part.path, "name": letter::name_of(part), "kind": letter::clean(&part.kind, 80), "size": file_size(part), "id": letter::clean(&part.id, 300) })
        });
        head["uid"] = uid.into();
        head["files"] = files.collect();
        head["text"] = text.into();
        head["html"] = html.into();
        Ok(head)
    })
}

/// About how large a file is after its encoding is taken off.
fn file_size(part: &Part) -> u64 {
    let size = u64::from(part.size);
    if part.encoding == "base64" { size * 73 / 100 } else { size }
}

/// `about` is { box, uid, validity, part }.
fn attached(post: &Post, about: &Value, largest: u32) -> Answer<(Part, Vec<u8>)> {
    let (uid, path) = (uid_of(about)?, about["part"].as_str().unwrap_or_default());
    post.asks(|line| {
        enter(line, about["box"].as_str().unwrap_or_default(), about)?;
        let mut parts = Vec::new();
        line.read(&uid.to_string(), "UID BODYSTRUCTURE", &mut |message| parts = message.parts())?;
        // Only a part that the letter really has, so the path cannot be anything else.
        let part = parts.into_iter().find(|part| part.path == path).ok_or("This file no longer exists")?;
        if part.size > largest {
            return Err(format!("{} is too large for umails", letter::name_of(&part)));
        }
        let mut bytes = None;
        line.read(&uid.to_string(), &format!("UID BODY.PEEK[{path}]"), &mut |message| {
            if let Some(Item::Text(data)) = message.field(&format!("BODY[{path}]")) {
                bytes = Some(letter::decode(&part, data));
            }
        })?;
        Ok((part, bytes.ok_or("This file no longer exists")?))
    })
}

/// A new name in the folder of Mail. The bridge takes the file away from there.
fn new_file() -> String {
    static LAST: AtomicU32 = AtomicU32::new(0);
    format!("in-{}", LAST.fetch_add(1, Ordering::Relaxed))
}

/* ---------- Sending ---------- */

fn write(post: &Post, about: &Value, is_draft: bool) -> Answer<letter::Letter> {
    let mut files = Vec::new();
    let mut left = LARGEST_FILES;
    let too_large = || format!("The files are too large. A message can contain up to {} MB", LARGEST_FILES >> 20);
    for file in about["files"].as_array().into_iter().flatten() {
        let bytes = if let Some(name) = file["file"].as_str() {
            // The bridge put it here, under a name that it made itself.
            let path = folder().join(name);
            if !name.starts_with("out-") || name.contains('/') || path.metadata().map_or(0, |about| about.len()) > left {
                return Err(too_large());
            }
            std::fs::read(path).map_err(|error| format!("A file cannot be read: {error}"))?
        } else {
            attached(post, file, LARGEST_SAVED)?.1
        };
        left = left.checked_sub(bytes.len() as u64).ok_or_else(too_large)?;
        let name = Some(letter::clean_name(file["name"].as_str().unwrap_or_default())).filter(|name| !name.is_empty());
        files.push(letter::File { name: name.unwrap_or_else(|| "Attachment".into()), bytes });
    }
    letter::write(&post.account.name, &post.account.address, about, files, is_draft)
}

/// A draft that was sent or saved again is not needed any more.
fn drop_old_draft(line: &mut Imap, about: &Value) {
    let old = &about["draft"];
    if let (Some(place), Ok(uid)) = (old["box"].as_str(), uid_of(old)) {
        let _ = enter(line, place, old).and_then(|_| line.erase(uid));
    }
}

/// Answers with { saved }: false when the letter went out, but Sent has no copy of it.
fn send(post: &Post, about: &Value) -> Answer<Value> {
    let written = write(post, about, false)?;
    smtp::send(&post.account, &written.people, &written.bytes)?;
    let saved = post.with(|line| {
        drop_old_draft(line, about);
        let answered = &about["answered"];
        if let (Some(place), Ok(uid)) = (answered["box"].as_str(), uid_of(answered)) {
            let _ = enter(line, place, answered).and_then(|_| line.mark(uid, "\\Answered", true));
        }
        // Gmail puts a copy there by itself.
        if post.account.imap.host == "imap.gmail.com" {
            return Ok(());
        }
        let place = line.place_for("sent")?;
        line.add(&place, "\\Seen", &written.bytes)
    });
    Ok(json!({ "saved": saved.is_ok() }))
}

/* ---------- New letters ---------- */

/// The last letter that was seen, together with what its number belongs to.
type Seen = Option<(u32, u32)>;

/// Tells about new letters for as long as the account exists.
fn watch(post: &Post, out: &Out) {
    let tell = |mut event: Value| {
        if !post.gone.load(Ordering::Relaxed) {
            event["account"] = post.account.address.clone().into();
            out(event);
        }
    };
    let mut seen = None;
    let mut pause = Duration::from_secs(5);
    while !post.gone.load(Ordering::Relaxed) {
        let start = Instant::now();
        if let Err(reason) = stay(post, &mut seen, &tell) {
            // A server that says no again and again would lock the account.
            let refused = reason.starts_with(REFUSED);
            if start.elapsed() > MINUTE {
                pause = Duration::from_secs(5);
            } else {
                tell(json!({ "problem": reason }));
            }
            rest(post, if refused { MINUTE * 30 } else { pause });
            pause = (pause * 2).min(MINUTE * 2);
        }
    }
}

/// Sleeps, but not longer than the account exists.
fn rest(post: &Post, time: Duration) {
    let end = Instant::now() + time;
    while Instant::now() < end && !post.gone.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_secs(5).min(time));
    }
}

fn stay(post: &Post, seen: &mut Seen, tell: &impl Fn(Value)) -> Answer<()> {
    const INBOX: &str = "INBOX";
    let mut line = Imap::open(&post.account)?;
    let mut selected = line.select(INBOX)?;
    let mut changed = true;
    loop {
        if changed {
            let newest = line.newest()?;
            let news = match *seen {
                Some((validity, last)) if validity == selected.validity && newest > last => new_since(&mut line, last)?,
                _ => Vec::new(),
            };
            *seen = Some((selected.validity, newest));
            tell(json!({ "unread": line.unread(INBOX)?, "news": news, "box": INBOX, "validity": selected.validity, "problem": null }));
        }
        let (clock, start) = (SystemTime::now(), Instant::now());
        // The clock goes on while the computer sleeps, and the connection is dead after that.
        let slept = || clock.elapsed().unwrap_or_default() > start.elapsed() + MINUTE;
        changed = if line.can("IDLE") {
            // Some routers forget a silent connection after ten minutes.
            line.idle(|| start.elapsed() < MINUTE * 9 && !slept() && !post.gone.load(Ordering::Relaxed))?
        } else {
            rest(post, MINUTE * 5);
            true
        };
        if slept() || post.gone.load(Ordering::Relaxed) {
            return Ok(());
        }
        if changed {
            // Several letters often come together.
            std::thread::sleep(Duration::from_secs(1));
            selected = line.select(INBOX)?;
        }
    }
}

fn new_since(line: &mut Imap, last: u32) -> Answer<Vec<Value>> {
    // "*" is the last letter, also when it is an old one.
    let found = rows(line, |line, what, add| line.read(&format!("{}:*", last + 1), what, add))?;
    Ok(found.into_iter().filter(|row| row["uid"].as_u64() > Some(last.into()) && row["read"] == false).collect())
}

/* ---------- The process ---------- */

/// Folders this process may read: they say which certificates are good, and how the names of
/// servers are found. The file for the names is often a link to another folder.
fn readable() -> Vec<PathBuf> {
    let names = std::fs::canonicalize("/etc/resolv.conf").ok().and_then(|file| file.parent().map(Path::to_owned));
    [Some("/etc".into()), Some("/run/systemd/resolve".into()), names.filter(|folder| folder != Path::new("/"))].into_iter().flatten().collect()
}

/// Takes away what a process does not need, before it hears from anybody. It keeps its own folders.
pub fn confine(own: &[PathBuf], readable: Vec<PathBuf>) -> Answer<()> {
    #[repr(C, packed)]
    struct Below {
        allowed: u64,
        folder: i32,
    }
    const READ: u64 = 1 << 2 | 1 << 3;
    /// Everything that the first version of Landlock knows about files.
    const ALL: u64 = (1 << 13) - 1;
    const PATH_BENEATH: i32 = 1;
    let limit = |what, most| unsafe {
        let limit = libc::rlimit { rlim_cur: most, rlim_max: most };
        libc::setrlimit(what, &limit);
    };
    limit(libc::RLIMIT_CORE, 0);
    // A letter that needs more memory than this ends the process, not the desktop.
    limit(libc::RLIMIT_DATA, 512 << 20);
    unsafe {
        // Other programs of the user cannot look into its memory, where the passwords are.
        libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
        libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
        let rules = libc::syscall(libc::SYS_landlock_create_ruleset, &ALL, 8usize, 0) as i32;
        if rules < 0 {
            return Err("this kernel has no Landlock".into());
        }
        for (path, allowed) in readable.into_iter().map(|path| (path, READ)).chain(own.iter().map(|path| (path.clone(), ALL & !1))) {
            if let Ok(folder) = std::fs::File::open(path) {
                let below = Below { allowed, folder: std::os::fd::AsRawFd::as_raw_fd(&folder) };
                libc::syscall(libc::SYS_landlock_add_rule, rules, PATH_BENEATH, &below, 0);
            }
        }
        let done = libc::syscall(libc::SYS_landlock_restrict_self, rules, 0);
        libc::close(rules);
        if done == 0 { Ok(()) } else { Err("Landlock did not accept the rules".into()) }
    }
}

/// Runs until the bridge closes the door, or until there is no account any more.
pub fn main() {
    let own = [folder(), online::accounts::folder(), online::store::folder()];
    let _ = accounts::prepare_folder();
    for folder in &own[1..] {
        let _ = online::store::prepare(folder);
    }
    let accounts = online::accounts::load();
    if let Err(reason) = confine(&own, readable()) {
        eprintln!("Mail runs without its limits for files: {reason}");
    }
    let door = Mutex::new(std::io::stdout());
    let out: Out = Arc::new(move |message: Value| {
        let mut door = door.lock().unwrap();
        let _ = door.write_all(format!("{message}\n").as_bytes()).and_then(|()| door.flush());
    });
    let tell = Arc::clone(&out);
    let news: Out = Arc::new(move |event| tell(json!({ "event": event })));
    let letters = accounts.iter().filter(|account| account.is_on("mail")).filter_map(online::accounts::Account::for_mail).collect();
    // The accounts are there before Mail asks for their tokens.
    let online = Online::start(accounts, Arc::clone(&news));
    let service = Service::start(letters, news);
    online.join(&service);
    let busy = Arc::new(AtomicUsize::new(0));
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(mut request) = serde_json::from_str::<Value>(&line) else { continue };
        busy.fetch_add(1, Ordering::SeqCst);
        let (service, online, out, busy) = (Arc::clone(&service), Arc::clone(&online), Arc::clone(&out), Arc::clone(&busy));
        std::thread::spawn(move || {
            let ask = request["ask"].as_str().unwrap_or_default();
            let result = if ask.starts_with("online.") { online.answer(ask, &request["about"]) } else { service.answer(ask, &request["about"]) };
            out(match result {
                Ok(value) => json!({ "id": request["id"].take(), "answer": value }),
                Err(reason) => json!({ "id": request["id"].take(), "error": reason }),
            });
            if busy.fetch_sub(1, Ordering::SeqCst) == 1 && service.is_empty() && online.is_empty() {
                std::process::exit(0);
            }
        });
    }
}
