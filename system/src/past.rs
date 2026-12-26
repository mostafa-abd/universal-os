//! Earlier versions of files. The keeper makes them once an hour (universal-os-keeper/past.rs), and
//! they lie in /home/.versions/<seconds>/<user>, where nobody can change them. Those of the backup
//! come in between while its disk is open (backup/shelf.rs). The page names a version by its time and
//! a file by its path in the home folder, as everywhere else.

use crate::backup::shelf;
use crate::carry;
use crate::files::{self, why};
use crate::owner::KEEPER;
use crate::run::{run, Answer};
use crate::safe;
use crate::socket::ask;
use crate::vault::twin;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

const FOLDER: &str = "/home/.versions";

/// The home folder, and how it was at some times, the newest first.
struct Past {
    versions: Vec<(u64, PathBuf)>,
    home: PathBuf,
}

/// The versions on this computer.
fn here(base: &Path, home: &Path) -> Vec<(u64, PathBuf)> {
    let entries = fs::read_dir(base).into_iter().flatten().flatten();
    let one = |entry: fs::DirEntry| {
        let time = entry.file_name().to_str()?.parse().ok()?;
        Some((time, entry.path().join(home.file_name()?).canonicalize().ok()?))
    };
    entries.filter_map(one).collect()
}

/// `first` counts where both have the same time, because it is quicker.
fn together(first: Vec<(u64, PathBuf)>, second: Vec<(u64, PathBuf)>) -> Vec<(u64, PathBuf)> {
    let mut all: BTreeMap<u64, PathBuf> = second.into_iter().collect();
    all.extend(first);
    all.into_iter().rev().collect()
}

fn past() -> Past {
    let home = files::home();
    Past { versions: together(here(Path::new(FOLDER), &home), shelf::versions()), home }
}

/// The newest version on this computer: its time and its place.
pub fn newest() -> Option<(u64, PathBuf)> {
    here(Path::new(FOLDER), &files::home()).into_iter().max()
}

/// A plain path inside the home folder. Hidden folders are not shown, so they cannot be asked for.
fn plain(path: &str) -> Answer<&Path> {
    let path = Path::new(path);
    let good = |part: Component| matches!(part, Component::Normal(name) if !name.to_string_lossy().starts_with('.'));
    if path.components().all(good) { Ok(path) } else { Err("This place cannot be opened".into()) }
}

/// What tells two versions of a file apart.
fn mark(path: &Path) -> Option<(i64, i64, u64)> {
    path.symlink_metadata().ok().map(|about| (about.mtime(), about.mtime_nsec(), about.len()))
}

impl Past {
    /// The home folder as it was at that time.
    fn home_at(&self, time: u64) -> Answer<PathBuf> {
        let found = self.versions.iter().find(|(one, _)| *one == time);
        found.map(|(_, home)| home.clone()).ok_or("This version no longer exists".into())
    }

    fn times(&self) -> Vec<u64> {
        self.versions.iter().map(|(time, _)| *time).collect()
    }

    /// The full path of something at that time. Links that lead out of the version are refused.
    fn at(&self, time: u64, path: &str) -> Answer<PathBuf> {
        let home = self.home_at(time)?;
        let full = home.join(plain(path)?).canonicalize().map_err(why)?;
        let inside = full.strip_prefix(&home).ok().and_then(Path::to_str).ok_or("This place is outside your files")?;
        // A link could lead to a hidden folder, such as the one with the passwords of Mail.
        plain(inside)?;
        Ok(full)
    }

    fn of(&self, path: &str) -> Answer<Vec<Value>> {
        let now = mark(&self.home.join(plain(path)?));
        let mut last = None;
        let mut found: Vec<Value> = Vec::new();
        // From the oldest on, so each one has the time from which it was like that.
        for time in self.times().into_iter().rev() {
            let Ok(full) = self.at(time, path) else { continue };
            let Some(this) = mark(&full) else { continue };
            if last == Some(this) && !full.is_dir() {
                continue;
            }
            last = Some(this);
            let Some(mut item) = files::describe(&full) else { continue };
            item["time"] = time.into();
            item["now"] = (!full.is_dir() && now == Some(this)).into();
            found.push(item);
        }
        found.reverse();
        Ok(found)
    }

    fn list(&self, time: u64, path: &str) -> Answer<Vec<Value>> {
        let folder = self.at(time, path)?;
        let now = self.home.join(plain(path)?);
        let mut items = Vec::new();
        for entry in fs::read_dir(folder).map_err(why)?.flatten() {
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            let Some(mut item) = files::describe(&entry.path()) else { continue };
            let state = match (mark(&entry.path()), mark(&now.join(&name))) {
                (_, None) => "gone",
                // What is in a folder is shown when it is opened.
                _ if item["kind"] == "folder" => "same",
                (then, today) if then == today => "same",
                _ => "changed",
            };
            item["state"] = state.into();
            items.push(item);
        }
        items.sort_by_key(|item| item["name"].as_str().unwrap_or_default().to_lowercase());
        Ok(items)
    }
}

/// Whether the keeper makes versions by itself.
pub fn is_on() -> bool {
    ask(KEEPER, &json!({ "ask": "files" }), |_| ()).is_ok_and(|state| state["possible"] == true && state["on"] == true)
}

pub fn state() -> Answer<Value> {
    let mut state = ask(KEEPER, &json!({ "ask": "files" }), |_| ())?;
    state["times"] = past().times().into();
    Ok(state)
}

pub fn set(on: bool) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "files-set", "on": on }), |_| ())
}

pub fn keep() -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "files-keep" }), |_| ())
}

/// Also the copies that somebody has looked at.
pub fn forget(password: &str) -> Answer<Value> {
    let done = ask(KEEPER, &json!({ "ask": "files-forget", "password": password }), |_| ())?;
    let _ = fs::remove_dir_all(copies());
    Ok(done)
}

/// Where a copy of an earlier version is while somebody looks at it.
fn copies() -> PathBuf {
    files::home().join(".cache/universal-os/earlier")
}

/// The versions of one file that are different, the newest first. The first one can be like now.
pub fn of(path: &str) -> Answer<Value> {
    past().of(path).map(Value::from)
}

/// What was in a folder at that time. "state" says what has become of each item: "same", "changed"
/// or "gone".
pub fn list(time: u64, path: &str) -> Answer<Value> {
    past().list(time, path).map(Value::from)
}

/// "Plan (Dec 24, 10.00).txt": the page has the words for the time.
fn named(name: &str, note: &str) -> String {
    match name.rfind('.') {
        Some(dot) if dot > 0 => format!("{} ({note}){}", &name[..dot], &name[dot..]),
        _ => format!("{name} ({note})"),
    }
}

/// Brings an item back to its place. What is there now goes to the Trash, or stays when `note` is
/// not empty: then the earlier one lies next to it, with the note in its name.
pub fn restore(time: u64, path: &str, note: &str) -> Answer<Value> {
    let from = past().at(time, path)?;
    let home = files::home().canonicalize().map_err(why)?;
    let relative = plain(path)?;
    let name = relative.file_name().and_then(|name| name.to_str()).ok_or("This item cannot be restored")?;
    let folder = relative.parent().unwrap_or(Path::new(""));
    // The folder can be gone as well.
    fs::create_dir_all(home.join(folder)).map_err(why)?;
    let folder = files::existing(folder.to_str().ok_or("This name cannot be used")?)?;
    let to = if note.is_empty() { folder.join(name) } else { files::free(&folder, files::good_name(&named(name, note))?) };
    // First the copy, then the exchange, so nothing is lost when the disk is full.
    let new = safe::beside(&to);
    let copied = run("cp", &["--archive", "--reflink=auto", "-T", "--", &from.to_string_lossy(), &new.to_string_lossy()], 3600);
    let done = copied.and_then(|_| carry::settle(&new)).and_then(|()| {
        let place = || fs::rename(&new, &to).map_err(why);
        if to.symlink_metadata().is_ok() { files::exchange(path, place) } else { place() }
    });
    safe::settle(&folder);
    if let Err(reason) = done {
        // A locked folder cannot be written, and is deleted all the same.
        let _ = twin::remove(&new);
        return Err(if reason.ends_with("No space left on device") { "The disk is full".into() } else { reason });
    }
    Ok(files::name_of(&to))
}

/// Makes a copy to look at, and returns its path. Most apps cannot see the place of the versions, and
/// nobody should think that changes there are kept.
pub fn look(time: u64, path: &str) -> Answer<Value> {
    let from = past().at(time, path)?;
    if !from.is_file() {
        return Err("This is not a file".into());
    }
    let name = from.file_name().ok_or("This is not a file")?;
    let folder = copies().join(time.to_string());
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).map_err(why)?;
    let copy = folder.join(name);
    run("cp", &["--reflink=auto", "--preserve=timestamps", "--", &from.to_string_lossy(), &copy.to_string_lossy()], 600)?;
    let _ = fs::set_permissions(&copy, std::os::unix::fs::PermissionsExt::from_mode(0o400));
    files::page_path(&copy).map(Value::from).ok_or("This place cannot be opened".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::time::{Duration, UNIX_EPOCH};

    fn write(path: PathBuf, text: &str, time: u64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        fs::File::options().write(true).open(&path).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(time)).unwrap();
    }

    #[test]
    fn a_file_is_found_in_every_version() {
        let top = std::env::temp_dir().join(format!("uos-past-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        let top = { fs::create_dir_all(&top).unwrap(); top.canonicalize().unwrap() };
        let (base, home) = (top.join("versions"), top.join("mona"));
        let then = |time: u64, path: &str| base.join(time.to_string()).join("mona").join(path);
        write(then(100, "Documents/Plan.txt"), "one", 50);
        write(then(200, "Documents/Plan.txt"), "one", 50);
        write(then(300, "Documents/Plan.txt"), "two", 250);
        write(then(300, "Documents/Old.txt"), "old", 20);
        write(then(300, "Documents/Same.txt"), "same", 30);
        write(then(300, "Documents/.hidden"), "x", 30);
        write(home.join("Documents/Plan.txt"), "three", 350);
        write(home.join("Documents/Same.txt"), "same", 30);
        // Somebody else was there before.
        fs::create_dir_all(base.join("50/ali")).unwrap();
        fs::write(base.join("settings.json"), "{}").unwrap();
        let past = Past { versions: together(here(&base, &home), Vec::new()), home };
        assert_eq!(past.times(), [300, 200, 100]);

        let times = |path: &str| past.of(path).unwrap().iter().map(|item| item["time"].as_u64().unwrap()).collect::<Vec<_>>();
        assert_eq!(times("Documents/Plan.txt"), [300, 100]);
        assert_eq!(times("Documents/Old.txt"), [300]);
        assert_eq!(past.of("Documents/Same.txt").unwrap()[0]["now"], true);
        assert!(times("Documents/Never.txt").is_empty());

        let items = past.list(300, "Documents").unwrap();
        let states: Vec<_> = items.iter().map(|item| (item["name"].as_str().unwrap(), item["state"].as_str().unwrap())).collect();
        assert_eq!(states, [("Old.txt", "gone"), ("Plan.txt", "changed"), ("Same.txt", "same")]);

        symlink("/etc", then(300, "Documents/out")).unwrap();
        write(then(300, ".config/secret"), "x", 1);
        symlink("../.config", then(300, "Documents/in")).unwrap();
        for path in ["../mona/Documents", "/etc", "Documents/out", "Documents/out/passwd", "Documents/in", ".config", "Documents/.hidden"] {
            assert!(past.list(300, path).is_err() && past.at(300, path).is_err(), "{path} was opened");
        }
        assert!(past.list(400, "").is_err());
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn the_backup_fills_the_gaps() {
        let list = |list: &[(u64, &str)]| list.iter().map(|(time, place)| (*time, PathBuf::from(place))).collect::<Vec<_>>();
        let all = together(list(&[(7, "here"), (5, "here")]), list(&[(5, "disk"), (6, "disk"), (1, "disk")]));
        assert_eq!(all, list(&[(7, "here"), (6, "disk"), (5, "here"), (1, "disk")]));
    }

    #[test]
    fn the_note_stands_before_the_end_of_the_name() {
        assert_eq!(named("Plan.txt", "Dec 24"), "Plan (Dec 24).txt");
        assert_eq!(named("Photos", "Dec 24"), "Photos (Dec 24)");
    }
}
