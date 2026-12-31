//! What other programs give to the apps of the shell: a file that the browser downloaded, or a
//! link to a mail address. Our entries in /usr/share/applications start "bridge --open", and that
//! passes it on to the running bridge. Every program of the user can write to this socket, so
//! everything is checked here, and nothing is ever run because of it.
//!
//! Web apps give links to pages in the same way. The extension in /usr/share/universal-os/links asks
//! Brave to start the bridge for each one:
//! https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging

use crate::apps;
use crate::defaults::own_app;
use crate::entries::good_app;
use crate::family;
use crate::files::page_path;
use crate::owner;
use crate::run::Answer;
use crate::session::folder;
use serde_json::{json, Value};
use std::fs;
use std::io::{self, Read, Write};
use std::os::unix::net::UnixDatagram;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The links that apps of the shell take. Pages of the web go to the browser.
const LINKS: [&str; 6] = ["mailto:", "tel:", "sms:", "geo:", "webcal:", "webcals:"];
const LONGEST_LINK: usize = 8000;
/// Each one opens a window of its own.
const MOST: usize = 20;
const LARGEST: usize = 64 * 1024;
/// More pixels than any display has.
const LARGEST_WINDOW: u64 = 16_000;
/// Brave starts the bridge with the address of the extension that asks. The name comes from the
/// place of its folder, and Brave itself lets no other one through.
pub const EXTENSION: &str = "chrome-extension://agjjpdpelhcbaeiolnnpdafipfpogbbf/";

fn socket() -> PathBuf {
    folder().join("open")
}

/// Web apps have a way of their own. After an update the desktop from before runs until the restart.
/// It does not have this one, so Brave hears that nobody took the link, and opens it.
fn links() -> PathBuf {
    folder().join("links")
}

/* ---------- The program that another one started ---------- */

/// "file:///home/a/My%20plan.txt" is what some programs give instead of a path.
pub fn path_of(link: &str) -> Option<PathBuf> {
    let rest = link.strip_prefix("file://")?;
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    let mut bytes = Vec::new();
    let mut letters = rest.bytes();
    while let Some(letter) = letters.next() {
        if letter != b'%' {
            bytes.push(letter);
            continue;
        }
        let two = [letters.next()?, letters.next()?];
        bytes.push(u8::from_str_radix(std::str::from_utf8(&two).ok()?, 16).ok()?);
    }
    Some(PathBuf::from(String::from_utf8(bytes).ok()?))
}

/// What is sent for one argument: a link as it is, and a file with its full path.
fn item(argument: &str) -> String {
    if is_link(argument) {
        return argument.to_owned();
    }
    let path = path_of(argument).unwrap_or_else(|| argument.into());
    let full = std::path::absolute(&path).unwrap_or(path);
    full.to_string_lossy().into_owned()
}

fn is_link(text: &str) -> bool {
    let start = text.get(..text.find(':').map_or(0, |at| at + 1)).unwrap_or_default().to_ascii_lowercase();
    LINKS.contains(&start.as_str())
}

/// Sends what it was started with to the running bridge.
pub fn send(args: &[String]) -> Answer<()> {
    let (way, rest) = args.split_first().ok_or("There is nothing to open")?;
    let (app, items) = match way.as_str() {
        "--open" => (None, rest),
        "--open-with" | "--open-app" => rest.split_first().map(|(app, items)| (Some(app), items)).ok_or("No app was specified")?,
        _ => return Err("Unknown option".into()),
    };
    // A program of Office that goes back to the page of Office says how large its window is.
    let at: Vec<u64> = items.iter().take(4).map_while(|argument| argument.parse().ok()).collect();
    let more = items.len() > MOST;
    let items: Vec<String> = items.iter().take(MOST).map(|argument| item(argument)).collect();
    let text = json!({ "app": app, "start": way == "--open-app", "at": at, "items": items, "more": more }).to_string();
    hand_over(&text, &socket()).map_err(|error| error.to_string())
}

fn hand_over(text: &str, to: &Path) -> io::Result<()> {
    UnixDatagram::unbound()?.send_to(text.as_bytes(), to).map(drop)
}

/// One message of an extension: its size in four bytes, and then JSON.
fn message(mut from: impl Read) -> Option<Value> {
    let mut size = [0; 4];
    from.read_exact(&mut size).ok()?;
    let size = u32::from_ne_bytes(size) as usize;
    let mut bytes = vec![0; Some(size).filter(|size| *size <= LARGEST)?];
    from.read_exact(&mut bytes).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Takes a link from a web app, and says whether the desktop has it. If not, Brave opens it.
pub fn pass_link() -> io::Result<()> {
    let link = message(io::stdin().lock()).and_then(|said| said["link"].as_str().map(str::to_owned));
    let opened = link.is_some_and(|link| hand_over(&link, &links()).is_ok());
    let answer = json!({ "opened": opened }).to_string();
    let mut out = io::stdout().lock();
    out.write_all(&(answer.len() as u32).to_ne_bytes())?;
    out.write_all(answer.as_bytes())?;
    out.flush()
}

/* ---------- The running bridge ---------- */

pub fn check_link(link: &str) -> bool {
    link.len() <= LONGEST_LINK && is_link(link) && link.bytes().all(|letter| letter > b' ' && letter != 127)
}

/// What the page is told: the app, and the files and links for it.
fn read(text: &str, page_path: impl Fn(&Path) -> Option<String>, own_app: impl Fn(&Path) -> Option<String>) -> Answer<Value> {
    let asked: Value = serde_json::from_str(text).map_err(|error| error.to_string())?;
    let mut app = asked["app"].as_str().map(str::to_owned);
    if app.as_deref().is_some_and(|app| !good_app(app)) {
        return Err("This is not the name of an app".into());
    }
    if asked["start"] == true {
        let mut answer = json!({ "start": app.ok_or("No app was specified")? });
        let at: Vec<u64> = asked["at"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
        if at.len() == 4 && at.iter().all(|number| *number <= LARGEST_WINDOW) {
            answer["at"] = json!(at);
        }
        return Ok(answer);
    }
    let mut items = Vec::new();
    for item in asked["items"].as_array().into_iter().flatten().filter_map(Value::as_str).take(MOST) {
        if check_link(item) {
            items.push(json!({ "link": item }));
            continue;
        }
        let full = Path::new(item);
        if !full.is_absolute() || !full.exists() {
            return Err("This file no longer exists".into());
        }
        let path = page_path(full).ok_or("The apps of Universal OS only open files in your home folder and on your disks")?;
        app = app.or_else(|| own_app(full));
        items.push(json!({ "path": path, "folder": full.is_dir() }));
    }
    if items.is_empty() && app.is_none() {
        return Err("There is nothing to open".into());
    }
    let mut answer = json!({ "app": app, "items": items });
    if asked["more"] == true {
        answer["most"] = MOST.into();
    }
    Ok(answer)
}

/// The address is checked there, and the rules of a family count as for every other page.
fn open_page(url: &str) -> Answer<()> {
    family::pass("web.open", &[url.into()])?;
    apps::open_page(url).map(drop)
}

/// Tells about everything that other programs hand over. While the screen is locked it waits.
pub fn listen(tell: impl Fn(Value)) -> std::io::Result<()> {
    let _ = fs::remove_file(socket());
    let door = UnixDatagram::bind(socket())?;
    let mut bytes = vec![0; LARGEST];
    loop {
        let size = door.recv(&mut bytes)?;
        let Ok(text) = std::str::from_utf8(&bytes[..size]) else { continue };
        owner::wait_until_open();
        match read(text, page_path, own_app) {
            Ok(value) => tell(value),
            Err(reason) => tell(json!({ "problem": reason })),
        }
        // A program that asks without an end does not keep the page busy.
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Opens the links of web apps, and tells only about one that did not open.
pub fn listen_for_links(tell: impl Fn(Value)) -> io::Result<()> {
    let _ = fs::remove_file(links());
    let door = UnixDatagram::bind(links())?;
    let mut bytes = vec![0; LARGEST];
    loop {
        let size = door.recv(&mut bytes)?;
        let Ok(url) = std::str::from_utf8(&bytes[..size]) else { continue };
        owner::wait_until_open();
        if let Err(reason) = open_page(url) {
            tell(json!({ "problem": reason }));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(value: Value) -> Answer<Value> {
        let path = |full: &Path| full.strip_prefix("/usr").ok()?.to_str().map(str::to_owned);
        read(&value.to_string(), path, |_| Some("editor".into()))
    }

    #[test]
    fn files_and_links_are_checked() {
        let good = asked(json!({ "app": "mail", "items": ["mailto:a@b.example?subject=x"] })).unwrap();
        assert_eq!(good, json!({ "app": "mail", "items": [{ "link": "mailto:a@b.example?subject=x" }] }));
        let file = asked(json!({ "items": ["/usr/bin/env"] })).unwrap();
        assert_eq!(file, json!({ "app": "editor", "items": [{ "path": "bin/env", "folder": false }] }));
        assert_eq!(asked(json!({ "app": "linux-org.x.Y", "start": true })).unwrap(), json!({ "start": "linux-org.x.Y" }));
        assert_eq!(asked(json!({ "app": "mail", "items": ["tel:1"], "more": true })).unwrap()["most"], MOST);
        let home = |at: Value| asked(json!({ "app": "office", "start": true, "at": at })).unwrap();
        assert_eq!(home(json!([900, 600, 20, 8])), json!({ "start": "office", "at": [900, 600, 20, 8] }));
        for odd in [json!([]), json!([900, 600]), json!([900, 600, -1, 8]), json!([900, 600, 20, 99999]), json!("900")] {
            assert_eq!(home(odd), json!({ "start": "office" }));
        }
        for bad in [
            json!({ "items": ["/etc/passwd"] }), json!({ "items": ["/usr/not-there"] }), json!({ "items": ["bin/env"] }),
            json!({ "items": ["javascript:alert(1)"] }), json!({ "items": ["https://example.com"] }), json!({ "items": ["tel:1 2\n3"] }),
            json!({ "app": "--key", "start": true }), json!({ "start": true }), json!({ "app": "../x", "items": [] }), json!({}), json!([1]),
        ] {
            assert!(asked(bad.clone()).is_err(), "{bad}");
        }
        assert!(read("no json", |_| None, |_| None).is_err());
    }

    #[test]
    fn a_web_app_gives_a_link() {
        let sent = |text: &str| [&(text.len() as u32).to_ne_bytes()[..], text.as_bytes()].concat();
        assert_eq!(message(&sent(r#"{"link":"https://a.example/?b=1"}"#)[..]).unwrap()["link"], "https://a.example/?b=1");
        assert_eq!(message(&sent("no json")[..]), None);
        assert_eq!(message(&sent(r#"{"link":"https://a.example/"}"#)[..12]), None, "it ends too early");
        assert_eq!(message(&(LARGEST as u32 + 1).to_ne_bytes()[..]), None);
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "https://a.example/ --b", "--help", ""] {
            assert!(open_page(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn other_programs_name_files_in_many_ways() {
        assert_eq!(item("file:///home/a/My%20plan%20%D9%85.txt"), "/home/a/My plan م.txt");
        assert_eq!(item("file://localhost/a.txt"), "/a.txt");
        assert_eq!(item("/a/b.txt"), "/a/b.txt");
        assert!(item("b.txt").starts_with('/') && item("b.txt").ends_with("/b.txt"));
        assert_eq!(item("MAILTO:a@b.example"), "MAILTO:a@b.example");
        // The name of a file can look like a link.
        assert!(item("notes: today.txt").ends_with("/notes: today.txt"));
        assert!(send(&["--open-all".into()]).is_err() && send(&["--open-app".into()]).is_err());
    }
}
