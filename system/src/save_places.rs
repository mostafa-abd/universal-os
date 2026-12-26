//! Where each kind of thing is kept: pictures of the screen, films of it, what the camera and the
//! microphone took, what a phone sent. Each kind has a folder of its own, which is made when the
//! first thing comes. The user can choose another folder. The page keeps that choice and tells it
//! here; it is written down too, because a phone can send something before the page is there.

use crate::files::{existing, home, kind_of, move_into, why};
use crate::run::Answer;
use crate::safe;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

/// Each kind, the folder of the user that its own folder lies in, and its name there. Without a
/// name it is that folder itself.
const KINDS: [(&str, &str, &str); 10] = [
    ("screenshots", "PICTURES", "Screenshots"),
    ("recordings", "VIDEOS", "Screen Recordings"),
    ("photos", "PICTURES", "Camera"),
    ("films", "VIDEOS", "Camera"),
    ("voice", "MUSIC", "Voice Recordings"),
    ("scans", "DOCUMENTS", "Scans"),
    ("phonePictures", "PICTURES", "Phone"),
    ("phone", "DOWNLOAD", "Phone"),
    ("mail", "DOWNLOAD", ""),
    ("documents", "DOCUMENTS", ""),
];

/// The folders that every desktop gives its user, by their names in "user-dirs.dirs".
const BASES: [(&str, &str); 6] = [
    ("DESKTOP", "Desktop"),
    ("DOCUMENTS", "Documents"),
    ("DOWNLOAD", "Downloads"),
    ("MUSIC", "Music"),
    ("PICTURES", "Pictures"),
    ("VIDEOS", "Videos"),
];

type Choices = BTreeMap<String, String>;

static CHOSEN: Mutex<Option<Choices>> = Mutex::new(None);

fn note() -> PathBuf {
    home().join(".config/universal-os/places.json")
}

/// Real apps read here where Pictures or Downloads are.
fn shared_note() -> PathBuf {
    home().join(".config/user-dirs.dirs")
}

/// Writes the file for real apps when there is none. One that the user changed stays as it is.
pub fn prepare() {
    let file = shared_note();
    if file.symlink_metadata().is_ok() {
        return;
    }
    let lines: String = BASES.iter().map(|(id, name)| format!("XDG_{id}_DIR=\"$HOME/{name}\"\n")).collect();
    let _ = fs::create_dir_all(home().join(".config"));
    let _ = safe::write(&file, format!("# Where apps find the folders of the user.\n{lines}").as_bytes(), 0o644);
}

fn is_plain(path: &str) -> bool {
    let mut parts = Path::new(path).components().peekable();
    parts.peek().is_some() && parts.all(|part| matches!(part, Component::Normal(name) if !name.to_string_lossy().starts_with('.')))
}

/// Where a folder such as Pictures is, from the home folder on.
fn base(id: &str, shared: &str) -> String {
    let start = format!("XDG_{id}_DIR=");
    let line = shared.lines().rev().find_map(|line| line.trim().strip_prefix(&start));
    let path = line.and_then(|line| line.trim_matches('"').strip_prefix("$HOME/")).map(|path| path.trim_end_matches('/'));
    let usual = BASES.iter().find(|(base, _)| *base == id).map_or("Documents", |(_, name)| name);
    path.filter(|path| is_plain(path)).unwrap_or(usual).to_owned()
}

/// Where Pictures, Downloads and the others are, by their names in "user-dirs.dirs".
pub fn of_person(id: &str) -> String {
    base(id, &fs::read_to_string(shared_note()).unwrap_or_default())
}

/// The folder that a kind has when the user chose nothing.
fn usual(kind: &str) -> Option<String> {
    let (_, id, name) = KINDS.iter().find(|(known, ..)| *known == kind)?;
    let base = of_person(id);
    Some(if name.is_empty() { base } else { format!("{base}/{name}") })
}

/// Only kinds that exist, and only folders inside the home folder.
fn read_choices(choices: &Value) -> Choices {
    let list = choices.as_object().into_iter().flatten();
    let good = list.filter_map(|(kind, path)| Some((kind, path.as_str().filter(|path| path.len() < 4000 && is_plain(path))?)));
    good.filter(|(kind, _)| KINDS.iter().any(|(known, ..)| known == kind)).map(|(kind, path)| (kind.clone(), path.to_owned())).collect()
}

fn chosen(kind: &str) -> Option<String> {
    let mut chosen = CHOSEN.lock().unwrap();
    let load = || read_choices(&fs::read_to_string(note()).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default());
    chosen.get_or_insert_with(load).get(kind).cloned()
}

/// Where a kind is kept, from the home folder on. A chosen folder that is gone does not count.
pub fn path(kind: &str) -> Answer<String> {
    let usual = usual(kind).ok_or("Unknown kind")?;
    let is_there = |path: &String| existing(path).is_ok_and(|full| full.is_dir());
    Ok(chosen(kind).filter(is_there).unwrap_or(usual))
}

/// The same as a full path. The folder is made when it is missing.
pub fn folder(kind: &str) -> Answer<PathBuf> {
    let path = path(kind)?;
    fs::create_dir_all(home().join(&path)).map_err(why)?;
    existing(&path)
}

/// Everything that Settings shows: where each kind goes, where it would go without a choice, and
/// whether that folder is there already.
pub fn state() -> Value {
    let of = |kind: &str| {
        let path = path(kind).unwrap_or_default();
        let is_there = home().join(&path).is_dir();
        json!({ "path": path, "usual": usual(kind), "there": is_there })
    };
    KINDS.iter().map(|(kind, ..)| ((*kind).to_owned(), of(kind))).collect::<serde_json::Map<_, _>>().into()
}

/// Takes the choices of the user, all of them at once.
pub fn set(choices: &Value) -> Answer<Value> {
    let choices = read_choices(choices);
    let text = json!(choices).to_string();
    if fs::read_to_string(note()).ok().as_deref() != Some(&text) {
        fs::create_dir_all(home().join(".config/universal-os")).map_err(why)?;
        safe::write(&note(), text.as_bytes(), 0o644).map_err(why)?;
    }
    *CHOSEN.lock().unwrap() = Some(choices);
    Ok(state())
}

/// For what a phone sent: pictures have a place of their own.
pub fn kind_from_phone(name: &str) -> &'static str {
    if kind_of(Path::new(name), false) == "picture" { "phonePictures" } else { "phone" }
}

/* ---------- What older versions put on the desktop ---------- */

/// "Screenshot 2026-12-24 at 9.41.07.png" is ours. A file that only begins like that is not.
fn kind_of_old(name: &str) -> Option<&'static str> {
    let kinds = [("Screenshot ", ".png", "screenshots"), ("Screen Recording ", ".mp4", "recordings")];
    kinds.into_iter().find_map(|(start, end, kind)| {
        let time = name.strip_prefix(start)?.strip_suffix(end)?;
        let (day, time) = time.split_once(" at ")?;
        let numbers = |text: &str, sign: char| text.split(sign).all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()));
        // The second of two with the same name has a number at its end.
        let (time, count) = time.split_once(' ').unwrap_or((time, "2"));
        (day.len() == 10 && numbers(day, '-') && numbers(time, '.') && numbers(count, '.')).then_some(kind)
    })
}

fn desktop() -> String {
    base("DESKTOP", &fs::read_to_string(shared_note()).unwrap_or_default())
}

/// Where browsers put what they download.
pub fn downloads() -> String {
    base("DOWNLOAD", &fs::read_to_string(shared_note()).unwrap_or_default())
}

/// Pictures and films of the screen on the desktop, when their place is another one.
fn old_ones() -> Vec<(String, &'static str)> {
    let desktop = desktop();
    let names = fs::read_dir(home().join(&desktop)).into_iter().flatten().flatten();
    let names = names.filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file())).filter_map(|entry| entry.file_name().into_string().ok());
    let found = names.filter_map(|name| kind_of_old(&name).map(|kind| (format!("{desktop}/{name}"), kind)));
    found.filter(|(_, kind)| path(kind).is_ok_and(|path| path != desktop)).collect()
}

/// How many there are. They are moved only when the user wants it.
pub fn count_old() -> Value {
    old_ones().len().into()
}

/// Moves them to their folders, and answers how many moved.
pub fn move_old() -> Answer<Value> {
    let mut count = 0;
    for (file, kind) in old_ones() {
        folder(kind)?;
        move_into(&file, &path(kind)?, "")?;
        count += 1;
    }
    Ok(count.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_of_other_desktops_are_understood() {
        let shared = "# comment\nXDG_PICTURES_DIR=\"$HOME/Bilder\"\nXDG_MUSIC_DIR=\"$HOME/\"\nXDG_VIDEOS_DIR=\"/mnt/films\"\nXDG_DOWNLOAD_DIR=\"$HOME/../x\"\n";
        assert_eq!(base("PICTURES", shared), "Bilder");
        assert_eq!(base("MUSIC", shared), "Music", "switched off");
        assert_eq!(base("VIDEOS", shared), "Videos", "outside the files of the user");
        assert_eq!(base("DOWNLOAD", shared), "Downloads");
        assert_eq!(base("DOCUMENTS", ""), "Documents");
    }

    #[test]
    fn only_folders_of_the_user_can_be_chosen() {
        let choices = json!({
            "screenshots": "Desktop", "voice": "Music/My voice", "photos": "../etc", "films": "/etc", "scans": ".ssh", "phone": "", "mail": 5,
            "recordings": "Videos/.hidden", "unknown": "Desktop",
        });
        let kept = read_choices(&choices);
        assert_eq!((kept.len(), kept["screenshots"].as_str(), kept["voice"].as_str()), (2, "Desktop", "Music/My voice"));
        assert!(read_choices(&Value::Null).is_empty());
        assert!(path("unknown").is_err());
    }

    #[test]
    fn only_our_own_old_pictures_are_found() {
        assert_eq!(kind_of_old("Screenshot 2026-12-24 at 9.41.07.png"), Some("screenshots"));
        assert_eq!(kind_of_old("Screenshot 2026-12-24 at 09.41.07 2.png"), Some("screenshots"));
        assert_eq!(kind_of_old("Screen Recording 2026-12-24 at 09.41.07.mp4"), Some("recordings"));
        for other in ["Screenshot.png", "Screenshot of my cat.png", "Screenshot 2026-12-24 at home.png", "Screenshot 2026-12-24 at 9.41.07.jpg", "Plan.png"] {
            assert_eq!(kind_of_old(other), None, "{other}");
        }
    }

    #[test]
    fn pictures_of_a_phone_have_their_own_place() {
        assert_eq!(kind_from_phone("IMG_1.JPG"), "phonePictures");
        assert_eq!(kind_from_phone("contract.pdf"), "phone");
    }
}
