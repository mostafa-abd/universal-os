//! The second home of everything that the page keeps: settings, notes, reminders, events, the list of
//! apps and the own wallpaper. The page has them in the storage of its browser profile, which a
//! power cut, a broken profile or an older Brave can take away. Here they are plain files:
//!
//! ~/.local/share/universal-os/desktop/<part>.json   { "format", "number", "data" }
//! …/older/<part>.<seconds>.json                     how it was on days before
//! …/older/<part>.format-<n>.json                    before a newer version changed its form
//!
//! The page decides which of the two homes is newer (shell/src/core/saved.js), by the number.

use crate::capture::decode;
use crate::files::{base64, home, why};
use crate::run::Answer;
use crate::safe;
use serde_json::{json, Map, Value};
use std::fs::{self, DirBuilder};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const PARTS: [&str; 7] = ["settings", "notes", "reminders", "calendar", "music", "automations", "apps"];
const LARGEST: usize = 64 << 20;
const LARGEST_PICTURE: usize = 24 << 20;
/// So many older ones of each part stay, and a new one is put aside once a day.
const KEPT: usize = 7;
const DAY: u64 = 24 * 3600;

/// Two writes at once would share their draft.
static ONE: Mutex<()> = Mutex::new(());

pub fn folder() -> PathBuf {
    home().join(".local/share/universal-os/desktop")
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs())
}

/// What the page has written, if it is whole.
fn parse(text: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(text).ok()?;
    let is_whole = value["format"].as_u64().is_some_and(|format| format > 0) && value["number"].is_u64() && value["data"].is_object();
    is_whole.then_some(value)
}

fn place(folder: &Path, part: &str) -> PathBuf {
    folder.join(format!("{part}.json"))
}

/// The older ones of a part by the time when they were put aside, the newest first.
fn older(folder: &Path, part: &str) -> Vec<(u64, PathBuf)> {
    let mut all: Vec<(u64, PathBuf)> = fs::read_dir(folder.join("older"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let time = name.strip_prefix(part)?.strip_prefix('.')?.strip_suffix(".json")?.parse().ok()?;
            Some((time, entry.path()))
        })
        .collect();
    all.sort_by(|one, other| other.0.cmp(&one.0));
    all
}

fn make_folders(folder: &Path) -> std::io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(folder.join("older"))
}

/// Puts a text aside. More of them than `KEPT` are not needed.
fn put_aside(folder: &Path, part: &str, text: &str, time: u64) -> std::io::Result<()> {
    let mut time = time;
    while folder.join(format!("older/{part}.{time}.json")).exists() {
        time += 1;
    }
    safe::write(&folder.join(format!("older/{part}.{time}.json")), text.as_bytes(), 0o600)?;
    // Those from a time that has not come yet are from a day when the clock was wrong, or it is wrong
    // now. Neither may push out the others.
    let (later, before): (Vec<_>, Vec<_>) = older(folder, part).into_iter().partition(|(at, _)| *at > time);
    for (_, path) in later.into_iter().skip(KEPT).chain(before.into_iter().skip(KEPT)) {
        let _ = fs::remove_file(path);
    }
    Ok(())
}

/// Whether the text of now is worth keeping before a new one takes its place: once a day, and when
/// most of it is about to go. `last` is when that was done last, and never a time that is to come.
fn is_worth(last: Option<u64>, old: &str, new: &str, now: u64) -> bool {
    last.is_none_or(|last| now.saturating_sub(last) >= DAY) || (old.len() > 400 && new.len() < old.len() / 2)
}

fn write_in(folder: &Path, part: &str, text: &str, now: u64) -> Answer<()> {
    let new = parse(text).filter(|_| text.len() <= LARGEST).ok_or("This cannot be saved")?;
    make_folders(folder).map_err(why)?;
    let file = place(folder, part);
    let old_text = fs::read_to_string(&file).unwrap_or_default();
    if let Some(old) = parse(&old_text) {
        // Requests can overtake each other. What is on the disk is the newer one then.
        if old["number"].as_u64() > new["number"].as_u64() {
            return Ok(());
        }
        let (was, is) = (old["format"].as_u64().unwrap_or(1), new["format"].as_u64().unwrap_or(1));
        if was != is {
            safe::write(&folder.join(format!("older/{part}.format-{was}.json")), old_text.as_bytes(), 0o600).map_err(why)?;
        }
        let last = older(folder, part).into_iter().map(|(time, _)| time).find(|time| *time <= now);
        if old["data"] != new["data"] && is_worth(last, &old_text, text, now) {
            put_aside(folder, part, &old_text, now).map_err(why)?;
        }
    }
    safe::write(&file, text.as_bytes(), 0o600).map_err(why)
}

/// A part of what the page keeps, as the text of its file.
pub fn write(part: &str, text: &str) -> Answer<Value> {
    let part = PARTS.into_iter().find(|known| *known == part).ok_or("Unknown request")?;
    let _one = ONE.lock().unwrap();
    write_in(&folder(), part, text, now()).map(|()| Value::Null)
}

/// What lost against the other home is put aside too, so nothing is gone when the choice was wrong.
pub fn aside(part: &str, text: &str) -> Answer<Value> {
    let part = PARTS.into_iter().find(|known| *known == part).ok_or("Unknown request")?;
    parse(text).filter(|_| text.len() <= LARGEST).ok_or("This cannot be saved")?;
    let _one = ONE.lock().unwrap();
    make_folders(&folder()).and_then(|()| put_aside(&folder(), part, text, now())).map_err(why).map(|()| Value::Null)
}

/// Every part that is there. In the place of a broken file comes the newest older one that is whole.
fn read_in(folder: &Path, now: u64) -> Map<String, Value> {
    let mut all = Map::new();
    for part in PARTS {
        let file = place(folder, part);
        let text = match fs::read(&file) {
            Ok(bytes) => String::from_utf8(bytes).unwrap_or_default(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                eprintln!("{}: {error}", file.display());
                String::new()
            }
        };
        if let Some(value) = parse(&text) {
            all.insert(part.into(), value);
            continue;
        }
        eprintln!("{} is broken. An older one takes its place", file.display());
        let _ = fs::rename(&file, folder.join(format!("older/{part}.broken-{now}.json")));
        // The number says which one is the newest. The time can come from a wrong clock.
        let all_older = older(folder, part).into_iter().rev().filter_map(|(_, path)| parse(&fs::read_to_string(path).ok()?));
        let whole = all_older.max_by_key(|value| value["number"].as_u64());
        if let Some(value) = whole {
            all.insert(part.into(), value);
        }
    }
    all
}

/// Whether the page has written here already.
pub fn is_there() -> bool {
    fs::read_to_string(place(&folder(), "settings")).is_ok_and(|text| parse(&text).is_some())
}

/// For the page, before it starts.
pub fn read() -> Value {
    let _one = ONE.lock().unwrap();
    read_in(&folder(), now()).into()
}

/// The older ones that System Settings can bring back: [{ part, time }].
pub fn list() -> Answer<Value> {
    let folder = folder();
    let all = PARTS.into_iter().flat_map(|part| older(&folder, part).into_iter().map(move |(time, _)| json!({ "part": part, "time": time })));
    Ok(all.collect())
}

/// Puts a note that was just locked into the older ones too. Else they would still have its text.
fn seal_in(folder: &Path, note: &Value) -> std::io::Result<()> {
    for entry in fs::read_dir(folder.join("older"))?.flatten() {
        let path = entry.path();
        let is_notes = entry.file_name().to_str().is_some_and(|name| name.starts_with("notes."));
        let Some(text) = is_notes.then(|| fs::read_to_string(&path).ok()).flatten() else { continue };
        let Some(mut file) = parse(&text) else {
            // Nobody can take a single note out of a broken file.
            fs::remove_file(&path)?;
            continue;
        };
        let mut is_new = false;
        for old in file["data"]["notes"].as_array_mut().into_iter().flatten() {
            if old["id"] == note["id"] && !old["locked"].is_object() {
                old.clone_from(note);
                is_new = true;
            }
        }
        if is_new {
            safe::write(&path, file.to_string().as_bytes(), 0o600)?;
        }
    }
    Ok(())
}

pub fn seal_note(note: &str) -> Answer<Value> {
    let note: Value = serde_json::from_str(note).ok().filter(|note: &Value| !note["id"].is_null() && note["locked"].is_object()).ok_or("Unknown request")?;
    let _one = ONE.lock().unwrap();
    make_folders(&folder()).and_then(|()| seal_in(&folder(), &note)).map_err(why).map(|()| Value::Null)
}

/// One of them, for the page to take over.
pub fn open(part: &str, time: u64) -> Answer<Value> {
    let part = PARTS.into_iter().find(|known| *known == part).ok_or("Unknown request")?;
    let text = fs::read_to_string(folder().join(format!("older/{part}.{time}.json"))).map_err(why)?;
    parse(&text).ok_or_else(|| "This file is damaged".into())
}

/* ---------- The own pictures ---------- */

fn is_picture(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xff, 0xd8, 0xff]) || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

pub fn keep_wallpaper(picture: &str) -> Answer<Value> {
    keep_picture("wallpaper.jpg", picture)
}

pub fn wallpaper() -> Answer<Value> {
    read_picture("wallpaper.jpg")
}

/// The one that was chosen for the locked screen. What the lock shows is made of it.
pub fn keep_lock_picture(picture: &str) -> Answer<Value> {
    keep_picture("lock.jpg", picture)
}

pub fn lock_picture() -> Answer<Value> {
    read_picture("lock.jpg")
}

fn keep_picture(name: &str, picture: &str) -> Answer<Value> {
    let bytes = decode(picture).filter(|bytes| is_picture(bytes) && bytes.len() <= LARGEST_PICTURE).ok_or("This is not a picture")?;
    let _one = ONE.lock().unwrap();
    make_folders(&folder()).and_then(|()| safe::write(&folder().join(name), &bytes, 0o600)).map_err(why)?;
    Ok(Value::Null)
}

/// The picture, or null when there is none.
fn read_picture(name: &str) -> Answer<Value> {
    match fs::read(folder().join(name)) {
        Ok(bytes) if is_picture(&bytes) => Ok(base64(&bytes).into()),
        Ok(_) => Ok(Value::Null),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(error) => Err(why(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(format: u64, number: u64, data: Value) -> String {
        json!({ "format": format, "number": number, "data": data }).to_string()
    }

    fn room(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("uos-saved-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        folder
    }

    #[test]
    fn the_newest_stays_and_older_ones_are_kept() {
        let folder = room("order");
        let read = |part: &str| read_in(&folder, 0).get(part).cloned().unwrap_or_default();
        assert!(read_in(&folder, 0).is_empty());
        write_in(&folder, "notes", &text(1, 1, json!({ "notes": [1] })), 100).unwrap();
        write_in(&folder, "notes", &text(1, 3, json!({ "notes": [1, 2, 3] })), 101).unwrap();
        // This one was overtaken.
        write_in(&folder, "notes", &text(1, 2, json!({ "notes": [1, 2] })), 102).unwrap();
        assert_eq!(read("notes")["data"]["notes"], json!([1, 2, 3]));
        assert_eq!(older(&folder, "notes").len(), 1, "once a day");
        for day in 1..20 {
            write_in(&folder, "notes", &text(1, 3 + day, json!({ "notes": [day] })), 200 + day * DAY).unwrap();
        }
        assert_eq!(older(&folder, "notes").len(), KEPT);
        assert_eq!(parse(&fs::read_to_string(&older(&folder, "notes")[0].1).unwrap()).unwrap()["data"]["notes"], json!([18]));
        assert!(write_in(&folder, "notes", "{}", 1).is_err() && write_in(&folder, "notes", "[]", 1).is_err());
        assert_eq!(read("notes")["number"], 22);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_clock_that_was_wrong_for_a_day_does_not_cost_the_older_ones() {
        let folder = room("clock");
        let write = |number: u64, now: u64| write_in(&folder, "notes", &text(1, number, json!({ "notes": [number] })), now).unwrap();
        for day in 1..=6 {
            write(day, day * DAY);
        }
        // The battery of the clock is empty, and it says a time that is years ahead. Then it is right again.
        write(7, 9000 * DAY);
        write(8, 9000 * DAY + 5);
        for minute in 1..=20 {
            write(8 + minute, 7 * DAY + minute * 60);
        }
        let times: Vec<u64> = older(&folder, "notes").into_iter().map(|(time, _)| time / DAY).collect();
        assert_eq!(times, [9000, 7, 6, 5, 4, 3, 2]);
        write(40, 8 * DAY + 3600);
        let times: Vec<u64> = older(&folder, "notes").into_iter().map(|(time, _)| time / DAY).collect();
        assert_eq!(times, [9000, 8, 7, 6, 5, 4, 3, 2]);
        // The newest of them takes the place of a broken file, and not the one with the highest time.
        fs::write(folder.join("notes.json"), "{").unwrap();
        assert_eq!(read_in(&folder, 0)["notes"]["number"], 28);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_large_loss_and_a_new_format_leave_a_copy() {
        let folder = room("loss");
        let long = json!({ "notes": vec!["a long note"; 100] });
        write_in(&folder, "notes", &text(1, 1, long.clone()), 100).unwrap();
        write_in(&folder, "notes", &text(1, 2, json!({ "notes": ["x"] })), 101).unwrap();
        write_in(&folder, "notes", &text(1, 3, long.clone()), 102).unwrap();
        assert_eq!(older(&folder, "notes").len(), 1);
        write_in(&folder, "notes", &text(1, 4, json!({ "notes": [] })), 103).unwrap();
        assert_eq!(older(&folder, "notes").len(), 2);
        write_in(&folder, "notes", &text(2, 5, json!({ "notes": [] })), 104).unwrap();
        assert!(folder.join("older/notes.format-1.json").exists());
        // It is not one of those that days take away.
        assert_eq!(older(&folder, "notes").len(), 2);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_broken_file_gives_way_to_an_older_one() {
        let folder = room("broken");
        write_in(&folder, "calendar", &text(1, 1, json!({ "events": [1] })), 100).unwrap();
        write_in(&folder, "calendar", &text(1, 2, json!({ "events": [1, 2] })), 101).unwrap();
        write_in(&folder, "settings", &text(1, 1, json!({ "theme": "dark" })), 101).unwrap();
        fs::write(folder.join("calendar.json"), r#"{"format":1,"num"#).unwrap();
        let all = read_in(&folder, 7);
        assert_eq!(all["calendar"]["data"]["events"], json!([1]));
        assert_eq!(all["settings"]["data"]["theme"], "dark");
        assert!(folder.join("older/calendar.broken-7.json").exists() && !folder.join("calendar.json").exists());
        // The next change is written again.
        write_in(&folder, "calendar", &text(1, 1, json!({ "events": [] })), 102).unwrap();
        assert_eq!(read_in(&folder, 8)["calendar"]["data"]["events"], json!([]));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_locked_note_is_locked_in_the_older_ones_too() {
        let folder = room("seal");
        let notes = |text: &str| json!({ "notes": [{ "id": 1, "text": text }, { "id": 2, "text": "open" }] });
        write_in(&folder, "notes", &text(1, 1, notes("a secret")), 100).unwrap();
        write_in(&folder, "notes", &text(1, 2, notes("a secret, longer")), 101).unwrap();
        fs::write(folder.join("older/notes.broken-7.json"), "{ a secret").unwrap();
        let sealed = json!({ "id": 1, "text": "a", "locked": { "box": "x" } });
        seal_in(&folder, &sealed).unwrap();
        let all = older(&folder, "notes");
        assert_eq!(all.len(), 1);
        let kept = parse(&fs::read_to_string(&all[0].1).unwrap()).unwrap();
        assert_eq!(kept["data"]["notes"], json!([sealed, { "id": 2, "text": "open" }]));
        assert!(!folder.join("older/notes.broken-7.json").exists());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_known_parts_and_pictures_are_kept() {
        assert!(write("../notes", &text(1, 1, json!({}))).is_err());
        assert!(aside("wallpaper", &text(1, 1, json!({}))).is_err());
        assert!(open("notes/..", 1).is_err());
        assert!(keep_wallpaper("aGVsbG8=").is_err() && keep_lock_picture("aGVsbG8=").is_err());
        assert!(is_picture(&[0xff, 0xd8, 0xff, 0xe0]) && !is_picture(b"GIF89a"));
    }
}
