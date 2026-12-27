//! Takes everything back from a backup: on this computer, or on a new one. Files come at once.
//! Settings, accounts and what apps have written lie beside the present ones until the next start,
//! because open programs would write over them.

use super::store::{self, Store};
use super::{room, show, store_on, BUSY, NOW, ONE};
use crate::apps;
use crate::files::{home, why};
use crate::run::Answer;
use crate::{files, notices, past, safe, vault};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// In here is "new", what has come, "ready" once all of it is there, and "old", what it has replaced.
const BRINGING: &str = ".local/share/universal-os/bringing";
/// A list of the apps from the Store. The apps themselves are not in the backup.
const APPS: &str = ".local/share/universal-os/backup-apps.json";
/// The ones that are not here yet, after everything was taken back.
const WANTED: &str = ".local/share/universal-os/wanted-apps.json";
/// So much stays free on this computer, in bytes.
const LEAST_LEFT: u64 = 500_000_000;
const WEEK: Duration = Duration::from_secs(7 * 24 * 3600);

/// These folders belong to many programs. In all others the files belong together, as in the profile
/// of a browser, so they are replaced as a whole.
const SHARED: [&str; 10] = [
    "", ".config", ".config/universal-os", ".config/BraveSoftware", ".local", ".local/share", ".local/share/universal-os",
    ".local/state", ".var", ".var/app",
];
/// These stay as they are on this computer.
const STAYS: [&str; 3] = [".config/universal-os/backup", ".local/state/universal-os", BRINGING];

fn ids(path: &Path) -> Vec<String> {
    let list: Option<Vec<String>> = fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    list.unwrap_or_default().into_iter().filter(|id| apps::good_id(id).is_ok()).collect()
}

fn installed() -> Vec<String> {
    let list = apps::list().unwrap_or_default();
    list.as_array().into_iter().flatten().filter_map(|app| app["id"].as_str().map(str::to_owned)).collect()
}

/// Before each backup.
pub fn list_apps() {
    let _ = safe::write(&home().join(APPS), json!(installed()).to_string().as_bytes(), 0o600);
}

/// What was on the old computer and is not here.
pub fn missing_apps() -> Vec<String> {
    let mut wanted = ids(&home().join(WANTED));
    if !wanted.is_empty() {
        let here = installed();
        wanted.retain(|id| !here.contains(id));
    }
    wanted
}

pub fn forget_apps() -> Answer<Value> {
    let _ = fs::remove_file(home().join(WANTED));
    Ok(Value::Null)
}

/// Whether settings come at the next start.
pub fn is_waiting() -> bool {
    home().join(BRINGING).join("ready").exists()
}

/// Files that are there already and are different get the content from the backup. Nothing is deleted,
/// and a version of now is kept before. Without one, only older files are replaced.
pub fn bring(disk: &str, name: &str, password: &str, time: u64, with_files: bool, with_settings: bool) -> Answer<Value> {
    let _one = ONE.try_lock().map_err(|_| BUSY)?;
    let store = store_on(disk, name, password)?;
    store::begin();
    show("look", None);
    let result = bring_now(&store, time, with_files, with_settings);
    *NOW.lock().unwrap() = None;
    super::tell();
    result.map(|()| Value::Null)
}

/// Folders that have a password in only one of the two places, or were locked anew since. The files of
/// both do not fit into one folder: plain ones would lie unseen beside encrypted ones, or two
/// encryptions would mix. `there` has the locked folders of the backup with their numbers.
fn unlike(home: &Path, folders: &[String], there: &HashMap<String, Option<String>>) -> Vec<String> {
    let has_files = |folder: &Path| fs::read_dir(folder).is_ok_and(|mut entries| entries.next().is_some());
    let is_unlike = |path: &str| {
        let here = home.join(path);
        match there.get(path) {
            Some(id) if vault::is_locked(&here) => id.is_none() || *id != vault::id_of(&here),
            Some(_) => has_files(&here),
            None => vault::is_locked(&here),
        }
    };
    let mut found: Vec<String> = Vec::new();
    for path in folders.iter().filter(|path| is_unlike(path)) {
        if !found.iter().any(|around| Path::new(path).starts_with(around)) {
            found.push(path.clone());
        }
    }
    found
}

fn plain_name(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// Looks through a version for such folders.
fn find_unlike(store: &Store, version: &str, home: &Path) -> Answer<Vec<String>> {
    let (mut folders, mut locked) = (Vec::new(), Vec::new());
    store.items(version, |path, is_folder| {
        if path.starts_with('.') {
            return;
        }
        if let Some(folder) = path.strip_suffix(vault::ABOUT_INSIDE).and_then(|folder| folder.strip_suffix('/')) {
            locked.push(folder.to_owned());
        } else if is_folder && !path.contains("/.locked") {
            folders.push(path.to_owned());
        }
    })?;
    // The ones around others come first.
    folders.sort();
    let mut there = HashMap::new();
    for folder in locked {
        let id = store.value_in(version, &format!("{folder}/{}", vault::ABOUT_INSIDE))?["id"].as_str().map(str::to_owned);
        there.insert(folder, id);
    }
    Ok(unlike(home, &folders, &there))
}

pub(super) fn bring_now(store: &Store, time: u64, with_files: bool, with_settings: bool) -> Answer<()> {
    let version = store.name_of(time)?;
    let home = home();
    let kept = past::is_on() && past::keep().is_ok();
    let overwrite = if kept { "if-changed" } else { "if-newer" };
    let restore = |step: &str, version: &str, to: &Path, more: &[&str]| -> Answer<()> {
        let to = to.to_string_lossy();
        let args = [&["restore", version, "--no-lock", "--target", &to][..], more].concat();
        // First a rehearsal, because half of the files would help nobody. What is the same is not counted.
        let mut needed = LEAST_LEFT;
        store.run(&[&args[..], &["--dry-run"]].concat(), None, |line| {
            if line["message_type"] == "summary" {
                needed += line["total_bytes"].as_u64().unwrap_or(0);
            }
        })?;
        let missing = needed.saturating_sub(room(&home).0);
        if missing > 0 {
            return Err(format!("There is not enough space on this computer. {} GB are missing", missing.div_ceil(1_000_000_000)));
        }
        store.run(&args, None, |line| {
            if line["message_type"] == "status" {
                show(step, line["percent_done"].as_f64().map(|done| (done * 100.0) as u64));
            }
        })?;
        Ok(())
    };
    if with_files {
        // The files of an open folder are only a view, and what is encrypted lies under it.
        if let Some(open) = vault::open_here().into_iter().find(|open| !open.starts_with(home.join(".var"))) {
            return Err(format!("“{}” is open. Lock it, then restore it again", plain_name(&open)));
        }
        let unlike = find_unlike(store, &version, &home)?;
        show("files", None);
        // In an argument a dollar has no meaning.
        let without: Vec<String> = unlike.iter().map(|path| format!("/{}", store::pattern(path).replace("$$", "$"))).collect();
        let mut more = vec!["--exclude", "/.*", "--overwrite", overwrite];
        more.extend(without.iter().flat_map(|path| ["--exclude", path.as_str()]));
        restore("files", &version, &home, &more)?;
        for path in unlike {
            let here = home.join(&path);
            let name = plain_name(&here);
            let to = files::free(here.parent().unwrap_or(&home), &format!("{name} (from the backup)"));
            restore("files", &format!("{version}:/{path}"), &to, &[])?;
            if vault::is_locked(&to) {
                vault::set_mode(&to, 0o500)?;
            }
            notices::say(&format!("There are now two folders named “{name}”"), &format!("Only one of them is locked, or each has its own password. The one from the backup is called “{}”.", plain_name(&to)));
        }
    }
    if with_settings {
        show("settings", None);
        let place = home.join(BRINGING);
        make_place(&place).map_err(why)?;
        restore("settings", &version, &place.join("new"), &["--include", "/.*"]).inspect_err(|_| drop(vault::twin::remove(&place.join("new"))))?;
        safe::write(&place.join("ready"), b"", 0o600).map_err(why)?;
    }
    Ok(())
}

/// The folder for what comes. What an earlier time has replaced stays for its week, because only that
/// is of the person: when the first version was the wrong one, a second one follows soon.
fn make_place(place: &Path) -> std::io::Result<()> {
    match fs::remove_file(place.join("ready")) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let _ = vault::twin::remove(&place.join("new"));
    if place.join("old").exists() {
        fs::rename(place.join("old"), files::free(place, "old"))?;
    }
    fs::create_dir_all(place.join("new"))
}

/// Puts what has come in its place, before the browser and the apps start. It can be stopped at any
/// moment and goes on with the rest at the next start.
pub fn settle() {
    let (home, place) = (home(), home().join(BRINGING));
    if place.join("ready").exists() {
        // Without "new" a power cut came at the very end, and everything has its place already.
        let done = if place.join("new").exists() { settle_in(&home, &place, Path::new("")) } else { Ok(()) };
        if let Err(reason) = done {
            eprintln!("Not everything from the backup is in its place: {reason}");
            return;
        }
        let _ = safe::copy(&home.join(APPS), &home.join(WANTED));
        let _ = fs::remove_file(place.join("ready"));
        let _ = vault::twin::remove(&place.join("new"));
    }
    // For the case that something is missing afterwards.
    let is_old = |folder: PathBuf| folder.metadata().and_then(|about| about.modified()).is_ok_and(|time| time.elapsed().is_ok_and(|age| age > WEEK));
    if place.exists() && !place.join("ready").exists() && is_old(place.clone()) {
        let _ = vault::twin::remove(&place);
    }
}

/// Files of an app with a password lie in a closed folder, which may not be written. It could not go
/// to another folder like that.
fn change_place(from: &Path, to: &Path) -> std::io::Result<()> {
    let is_closed = vault::is_locked(from);
    if is_closed {
        fs::set_permissions(from, fs::Permissions::from_mode(0o700))?;
    }
    let done = fs::rename(from, to);
    if is_closed {
        let _ = fs::set_permissions(if done.is_ok() { to } else { from }, fs::Permissions::from_mode(0o500));
    }
    done
}

fn settle_in(home: &Path, place: &Path, folder: &Path) -> std::io::Result<()> {
    for entry in fs::read_dir(place.join("new").join(folder))? {
        let entry = entry?;
        let path = folder.join(entry.file_name());
        let (now, old) = (home.join(&path), place.join("old").join(&path));
        if STAYS.iter().any(|stays| path == Path::new(stays)) {
            continue;
        }
        let is_shared = SHARED.iter().any(|shared| path == Path::new(shared));
        if is_shared && entry.file_type()?.is_dir() && now.is_dir() {
            settle_in(home, place, &path)?;
            continue;
        }
        if now.symlink_metadata().is_ok() {
            fs::create_dir_all(old.parent().unwrap_or(place))?;
            // Only when this was done before, with another backup.
            let _ = vault::twin::remove(&old);
            change_place(&now, &old)?;
        }
        change_place(&entry.path(), &now)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_power_cut_at_the_very_end_leaves_nothing_waiting() {
        let made = std::env::temp_dir().join(format!("uos-settle-{}", std::process::id()));
        let _ = fs::remove_dir_all(&made);
        let place = made.join(BRINGING);
        fs::create_dir_all(place.join("new/.config")).unwrap();
        fs::write(place.join("new/.config/app"), "then").unwrap();
        files::HOME.set(Some(made.clone()));
        fs::write(place.join("ready"), "").unwrap();
        settle();
        let first = !place.join("ready").exists();
        fs::write(place.join("ready"), "").unwrap();
        settle();
        files::HOME.set(None);
        assert!(first && !place.join("ready").exists() && !place.join("new").exists());
        assert_eq!(fs::read_to_string(made.join(".config/app")).unwrap(), "then");
        fs::remove_dir_all(made).unwrap();
    }

    #[test]
    fn a_folder_that_is_locked_on_one_side_gets_its_own_place() {
        let home = std::env::temp_dir().join(format!("uos-unlike-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let write = |path: &str, text: &str| {
            fs::create_dir_all(home.join(path).parent().unwrap()).unwrap();
            fs::write(home.join(path), text).unwrap();
        };
        for (folder, id) in [("Same", "1"), ("Anew", "2"), ("Locked now", "3"), ("Damaged", "4")] {
            write(&format!("{folder}/.locked/about.json"), &json!({ "id": id }).to_string());
        }
        write("Plain now/a", "a");
        write("Plain/a", "a");
        fs::create_dir_all(home.join("Empty")).unwrap();
        let folders = ["Anew", "Damaged", "Empty", "Gone", "Locked now", "Locked now/deep", "Plain", "Plain now", "Same"].map(str::to_owned);
        let there = [("Same", Some("1")), ("Anew", Some("9")), ("Plain now", Some("5")), ("Empty", Some("6")), ("Gone", Some("7")), ("Damaged", None)];
        let there = there.map(|(folder, id)| (folder.to_owned(), id.map(str::to_owned))).into();
        assert_eq!(unlike(&home, &folders, &there), ["Anew", "Damaged", "Locked now", "Plain now"]);
        // The files of an app that is locked now make room for the ones from the backup.
        write(&format!("{BRINGING}/new/.var/app/org.example.Diary/data"), "then");
        write(".var/app/org.example.Diary/.locked/about.json", "{}");
        let app = home.join(".var/app/org.example.Diary");
        fs::set_permissions(&app, fs::Permissions::from_mode(0o500)).unwrap();
        settle_in(&home, &home.join(BRINGING), Path::new("")).unwrap();
        assert_eq!(fs::read_to_string(app.join("data")).unwrap(), "then");
        let old = home.join(BRINGING).join("old/.var/app/org.example.Diary");
        assert!(vault::is_locked(&old) && old.metadata().unwrap().permissions().mode() & 0o777 == 0o500);
        vault::twin::remove(&home).unwrap();
    }

    #[test]
    fn bringing_back_twice_does_not_lose_what_was_there_first() {
        let home = std::env::temp_dir().join(format!("uos-bring-twice-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let place = home.join(BRINGING);
        fs::create_dir_all(home.join(".config")).unwrap();
        fs::write(home.join(".config/app"), "mine").unwrap();
        for version in ["wrong one", "right one"] {
            make_place(&place).unwrap();
            fs::create_dir_all(place.join("new/.config")).unwrap();
            fs::write(place.join("new/.config/app"), version).unwrap();
            settle_in(&home, &place, Path::new("")).unwrap();
            assert_eq!(fs::read_to_string(home.join(".config/app")).unwrap(), version);
        }
        let read = |path: &str| fs::read_to_string(place.join(path).join(".config/app")).unwrap();
        assert_eq!((&*read("old 2"), &*read("old")), ("mine", "wrong one"));
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn settings_take_their_places() {
        let home = std::env::temp_dir().join(format!("uos-bring-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let place = home.join(BRINGING);
        let write = |path: PathBuf, text: &str| {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        let read = |path: &str| fs::read_to_string(home.join(path)).ok();
        write(home.join(".config/app/a"), "now");
        write(home.join(".config/app/only-now"), "now");
        write(home.join(".config/other"), "now");
        write(home.join(".config/universal-os/backup/choices.json"), "now");
        write(home.join(".local/share/flatpak/app"), "now");
        write(place.join("new/.config/app/a"), "then");
        write(place.join("new/.config/universal-os/backup/choices.json"), "then");
        write(place.join("new/.config/universal-os/input.json"), "then");
        write(place.join("new/.var/app/org.x/data/b"), "then");
        write(place.join("new/.bashrc"), "then");
        settle_in(&home, &place, Path::new("")).unwrap();
        assert_eq!(read(".config/app/a").as_deref(), Some("then"));
        assert_eq!(read(".config/app/only-now"), None, "files of two times are not mixed");
        assert_eq!(read(".config/other").as_deref(), Some("now"));
        assert_eq!(read(".config/universal-os/backup/choices.json").as_deref(), Some("now"));
        assert_eq!(read(".config/universal-os/input.json").as_deref(), Some("then"));
        assert_eq!(read(".local/share/flatpak/app").as_deref(), Some("now"));
        assert_eq!(read(".var/app/org.x/data/b").as_deref(), Some("then"));
        assert_eq!(read(".bashrc").as_deref(), Some("then"));
        assert_eq!(fs::read_to_string(place.join("old/.config/app/only-now")).unwrap(), "now");
        // After a power cut it goes on: what was moved already is not there a second time.
        settle_in(&home, &place, Path::new("")).unwrap();
        assert_eq!(read(".config/app/a").as_deref(), Some("then"));
        fs::remove_dir_all(home).unwrap();
    }
}
