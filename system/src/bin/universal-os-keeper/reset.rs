//! "Reset this computer". The user asks for it with the password, and it is done at the next start,
//! before the desktop: then no program has the files open. After a power cut it goes on. After a
//! mistake it does not, because by the next start there are new files.
//!
//! "settings"    Files stay. Settings, apps from the Store and what apps have saved are put aside, for
//!               a month. Notes, reminders and events are no settings, so they stay too.
//! "undo"        Brings back what the reset has put aside. "forget" deletes it, at once.
//! "everything"  Also the files go, with all their earlier versions, and the networks, paired devices
//!               and printers of this computer. The people and their passwords stay. Only somebody who
//!               manages the computer can ask for it. The others are only about the one who asks.

use crate::folder::Folder;
use crate::run::{run, Answer};
use crate::update::{self, now};
use crate::people::{self, FIRST, GUEST};
use crate::{account, household, past, safe, trial, Facts};
use serde_json::{json, Value};
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{fchown, lchown, DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

const HOME: &str = "/home";
/// In here is what was put aside, for each user. Only root can open it.
const BEFORE: &str = ".before-reset";
const ANDROID: &str = ".universal-os-android";
/// Beside it stands this note, when the new settings began with what somebody made.
const KEPT: &str = "content-kept";
const MONTH: u64 = 30 * 24 * 3600;
/// Whoever does not restart soon after asking may have changed their mind.
const FRESH: u64 = 3600;
const TRIES: u64 = 3;
/// Hidden, but made by the user, so it counts as files. Whoever keeps such things at a new place
/// adds it here.
const MADE: [&str; 28] = [
    ".local/share/Trash",
    ".local/share/universal-os/desktop/notes.json",
    ".local/share/universal-os/desktop/reminders.json",
    ".local/share/universal-os/desktop/calendar.json",
    // Playlists, and the songs with a heart.
    ".local/share/universal-os/desktop/music.json",
    ".local/share/universal-os/desktop/automations.json",
    ".local/share/universal-os/contacts.vcf",
    ".local/share/universal-os/contacts.vcf.before",
    // Changes to calendars and contacts of accounts that were not sent yet.
    ".local/share/universal-os/sync",
    // Pictures in notes, and fonts that somebody added.
    ".local/share/universal-os/notes",
    ".local/share/fonts",
    // What was pinned in the clipboard.
    ".local/share/universal-os/clipboard",
    // The names and colors of tags, and the tags of items on disks that cannot hold them.
    ".config/universal-os/tags.json",
    ".config/universal-os/disk-tags.json",
    // Which folders pictures, films and documents go to.
    ".config/universal-os/places.json",
    ".config/user-dirs.dirs",
    // Drawings and texts that were not saved yet, and the notes about folders that are being locked.
    ".local/share/universal-os/drawing",
    ".local/share/universal-os/text-editor",
    ".local/share/universal-os/locked-folders",
    ".config/universal-os/locked-folders.json",
    // Pictures as they were before the first change, and recordings that a power cut has left.
    ".local/share/universal-os/originals",
    ".local/share/universal-os/takes",
    // Pictures that files, folders and aliases have as their icon.
    ".local/share/universal-os/looks",
    ".local/share/universal-os/alias-icons.json",
    // Servers that were saved in Files, with their passwords.
    ".config/universal-os/servers",
    // What programs with a limit for files have saved in the place of their own.
    ".local/share/universal-os/app-homes",
    // Passwords that apps have saved.
    ".local/share/universal-os/secrets",
    // Words that somebody added to the dictionary of an app.
    ".config/enchant",
];
const DESKTOP: &str = ".local/share/universal-os/desktop";
const SETTINGS: &str = "settings.json";
/// What somebody made and the page keeps between the settings. It is the list CONTENT in
/// shell/src/core/prefs.js, and tests/prefs.test.js compares the two.
const CONTENT: [&str; 22] = [
    "mailLetters", "textDrafts", "photoEdit", "mapPlaces", "weatherPlaces", "appLooks", "diskLooks", "favoritePhotos", "photoAlbums",
    "savedSearches", "alarms", "timers", "worldClocks", "stopwatch", "calcHistory", "signature", "contacts", "replacements",
    "ownWords", "drawingColors", "fontFavourites", "userFace",
];
const OF_THE_COMPUTER: [&str; 10] = [
    "/etc/NetworkManager/system-connections",
    "/var/lib/NetworkManager",
    "/var/lib/bluetooth",
    "/etc/cups/ppd",
    "/etc/cups/printers.conf",
    "/etc/cups/classes.conf",
    // Pictures of the Android apps that were here.
    "/var/lib/universal-os/android/icons",
    // Pictures of the people, and how children have used their time.
    "/var/lib/universal-os/faces",
    "/var/lib/universal-os/family",
    // The files that these keys open are gone.
    "/var/lib/universal-os/secrets.json",
];

fn note() -> PathBuf {
    "/var/lib/universal-os/reset.json".into()
}

fn failed() -> PathBuf {
    "/var/lib/universal-os/reset-failed".into()
}

fn say(error: std::io::Error) -> String {
    error.to_string()
}

/// One line of /etc/passwd.
#[derive(Clone, Debug, PartialEq)]
struct Person {
    name: String,
    user: u32,
    group: u32,
}

/// The people whose home folders are in the usual place. Programs have other numbers.
fn with_homes(passwd: &str) -> Vec<Person> {
    let one = |line: &str| {
        let parts: Vec<&str> = line.split(':').collect();
        let (name, user, group) = (*parts.first()?, parts.get(2)?.parse().ok()?, parts.get(3)?.parse().ok()?);
        let is_person = (1000..60000).contains(&user) && parts.get(5) == Some(&format!("{HOME}/{name}").as_str()) && !name.starts_with('.');
        is_person.then(|| Person { name: name.to_owned(), user, group })
    };
    passwd.lines().filter_map(one).collect()
}

fn person(name: &str) -> Answer<Person> {
    let passwd = fs::read_to_string("/etc/passwd").map_err(say)?;
    with_homes(&passwd).into_iter().find(|person| person.name == name).ok_or("This user is not known".into())
}

/* ---------- Asking ---------- */

/// { "waits": what comes at the next start, "undo": until when a reset can be taken back, in seconds,
///   "failed": why the last one was not finished }
pub fn state(asker: &people::Person) -> Value {
    let time = when_put_aside(&aside_of(&asker.user));
    let undo = time.map(|time| time + MONTH).filter(|end| *end > now());
    json!({ "waits": request().filter(is_fresh).filter(|one| concerns(one, &asker.user)).map(|one| one["what"].clone()), "undo": undo, "failed": fs::read_to_string(failed()).ok() })
}

fn aside_of(user: &str) -> PathBuf {
    Path::new(HOME).join(BEFORE).join(user)
}

/// Whether a reset that waits is about this person. One for the whole computer is about everybody.
fn concerns(request: &Value, user: &str) -> bool {
    request["what"] == "everything" || request["user"] == user
}

/// The account was removed, and somebody else may get the same name.
pub fn forget_person(user: &str) -> Answer<()> {
    remove(&aside_of(user))
}

fn request() -> Option<Value> {
    serde_json::from_slice(&fs::read(note()).ok()?).ok()
}

/// What was begun is always finished.
fn is_fresh(request: &Value) -> bool {
    request["tries"] != 0 || request["asked"].as_u64().is_some_and(|time| now().abs_diff(time) <= FRESH)
}

fn when_put_aside(place: &Path) -> Option<u64> {
    fs::read_to_string(place.join("time")).ok()?.trim().parse().ok()
}

/// With nothing, what was asked for does not happen.
pub fn ask(asker: &people::Person, password: &str, what: &str) -> Answer<()> {
    if asker.uid == GUEST {
        return Err("The data of a guest is deleted when they sign out".into());
    }
    let is_admin = household::is_admin(asker);
    // One reset at a time, because the next start does one.
    let of_others = request().filter(is_fresh).is_some_and(|one| one["user"] != asker.user.as_str());
    if of_others && !(what.is_empty() && is_admin) {
        return Err("Another person has already requested a reset. First restart the computer".into());
    }
    if what.is_empty() {
        return remove(&note());
    }
    if !["settings", "everything", "undo", "forget"].contains(&what) {
        return Err("Unknown request".into());
    }
    if what == "everything" && !is_admin {
        return Err("Only someone who manages this computer can remove everything".into());
    }
    account::verify(asker, password)?;
    if what == "forget" {
        return remove(&aside_of(&asker.user));
    }
    if update::is_running() {
        return Err("An update is being installed. Try again afterwards".into());
    }
    // Until the first start after an update went well, the version from before has to stay.
    if what == "everything" && trial::pending().is_some() {
        return Err("The computer has changed since the last start. First restart, and then reset".into());
    }
    if update::on_old_version() {
        return Err("An older version of the system is running. First restart, and then reset".into());
    }
    if what == "undo" && state(asker)["undo"].is_null() {
        return Err("There is nothing left to restore".into());
    }
    if what == "settings" {
        // One more way back, also for single files. Not every computer has it.
        let _ = past::keep();
    }
    let _ = fs::remove_file(failed());
    safe::write(&note(), json!({ "what": what, "user": asker.user, "asked": now(), "tries": 0 }).to_string().as_bytes(), 0o600).map_err(say)
}

/* ---------- Doing ---------- */

fn remove(path: &Path) -> Answer<()> {
    let gone = match fs::symlink_metadata(path) {
        Ok(about) if about.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) => Err(error),
    };
    match gone {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {error}", path.display())),
        _ => Ok(()),
    }
}

fn items(folder: &Path) -> Vec<(String, PathBuf)> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries.filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.path()))).collect()
}

/// What each new user begins with.
fn begin_anew(home: &Path, person: &Person, start: &Path) -> Answer<()> {
    for (name, path) in items(start) {
        let to = home.join(&name);
        if to.symlink_metadata().is_err() {
            // A program of the owner can run already, and put a link there at this moment. With the
            // rights of the owner, it leads to nothing that the owner could not change anyway.
            let (from, to) = (path.to_string_lossy(), to.to_string_lossy());
            let (user, group) = (person.user.to_string(), person.group.to_string());
            let copy = ["cp", "--archive", "--no-target-directory", "--", &from, &to];
            if unsafe { libc::geteuid() } == 0 {
                run("setpriv", &[&["--reuid", &user, "--regid", &group, "--clear-groups", "--"][..], &copy].concat(), 60)?;
            } else {
                run(copy[0], &copy[1..], 60)?;
            }
        }
    }
    Ok(())
}

/// Makes the folder with those above it, and gives the new ones to the user. The user can have put a
/// link in the place of one of them, and root would be led to the files of somebody else by it.
fn folders(top: &Path, inside: &Path, person: &Person) -> Answer<Folder> {
    let mut folder = Folder::open(top, ".").ok_or_else(|| format!("{} is not a folder", top.display()))?;
    for name in inside.iter().map(|name| name.to_string_lossy()) {
        let path = folder.path(&name);
        match DirBuilder::new().mode(0o700).create(&path) {
            Ok(()) => lchown(&path, Some(person.user), Some(person.group)).map_err(say)?,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(say(error)),
        }
        folder = folder.below(&name).ok_or_else(|| format!("\"{name}\" in {} is a link and no folder", inside.display()))?;
    }
    Ok(folder)
}

/// Moves what somebody made in the hidden folder `top` from one of the two places to the other, unless
/// there is one already. What lies behind a link is somewhere else, so it stays where it is.
fn move_made(from: &Path, to: &Path, person: &Person, top: &str) -> Answer<()> {
    for path in MADE.into_iter().filter(|path| Path::new(path).starts_with(top)) {
        let (inside, name) = path.rsplit_once('/').unwrap_or((".", path));
        let Some(source) = Folder::open(from, inside).filter(|folder| folder.path(name).symlink_metadata().is_ok()) else { continue };
        let target = folders(to, Path::new(inside), person)?;
        if target.path(name).symlink_metadata().is_err() {
            fs::rename(source.path(name), target.path(name)).map_err(|error| format!("{path}: {error}"))?;
        }
    }
    Ok(())
}

/// The settings of the page in a home folder, if they are whole.
fn settings_in(home: &Path) -> Option<Value> {
    let mut text = String::new();
    Folder::open(home, DESKTOP)?.file(SETTINGS)?.take(64 << 20).read_to_string(&mut text).ok()?;
    serde_json::from_str(&text).ok().filter(|settings: &Value| settings["data"].is_object())
}

fn write_settings(home: &Path, person: &Person, settings: &Value) -> Answer<()> {
    let folder = folders(home, Path::new(DESKTOP), person)?;
    let new = folder.path("settings.json.reset");
    remove(&new)?;
    let made = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&new);
    made.and_then(|mut file| {
        fchown(&file, Some(person.user), Some(person.group))?;
        file.write_all(settings.to_string().as_bytes())?;
        file.sync_all()
    })
    .and_then(|()| fs::rename(&new, folder.path(SETTINGS)))
    .map_err(|error| format!("{SETTINGS}: {error}"))
}

/// The new settings begin with what somebody made, and with nothing else of the old ones.
fn keep_content(place: &Path, home: &Path, person: &Person) -> Answer<()> {
    // After a power cut they can be there already.
    let is_there = Folder::open(home, DESKTOP).is_some_and(|folder| folder.path(SETTINGS).symlink_metadata().is_ok());
    if let Some(mut settings) = settings_in(&place.join("home")).filter(|_| !is_there) {
        for part in ["data", "unread"] {
            if let Some(all) = settings[part].as_object_mut() {
                all.retain(|key, _| CONTENT.contains(&key.as_str()));
            }
        }
        write_settings(home, person, &settings)?;
    }
    safe::write(&place.join(KEPT), b"", 0o600).map_err(say)
}

/// Two lists of what somebody made, when nobody knows whether the later one began with the first.
fn join(first: &Value, later: &Value) -> Value {
    match (first, later) {
        (Value::Array(first), Value::Array(later)) => first.iter().chain(later.iter().filter(|one| !first.contains(one))).cloned().collect(),
        (Value::Object(first), Value::Object(later)) => Value::Object(first.clone().into_iter().chain(later.clone()).collect()),
        (Value::Null, _) => later.clone(),
        (Value::String(text), _) if text.is_empty() => later.clone(),
        _ => first.clone(),
    }
}

/// The old settings come back, but with what somebody made as it is now.
fn bring_content(home: &Path, place: &Path, person: &Person) -> Answer<()> {
    let Some(now) = settings_in(home) else { return Ok(()) };
    let old = place.join("home");
    let mut settings = settings_in(&old).unwrap_or_else(|| json!({ "format": now["format"], "number": 0, "data": {} }));
    // A version before this one kept nothing here, so what is there now does not have the old things.
    let is_kept = place.join(KEPT).exists();
    for key in CONTENT {
        if let Some(value) = now["data"].get(key) {
            settings["data"][key] = if is_kept { value.clone() } else { join(&settings["data"][key], value) };
        }
    }
    // The browser has the old ones too, and the higher number counts.
    settings["number"] = (settings["number"].as_u64().max(now["number"].as_u64()).unwrap_or_default() + 1).into();
    write_settings(&old, person, &settings)
}

/// An earlier reset that never came to its end, and could not be taken back, left what was made only in
/// what it had put aside. It goes back to the home folder before that is deleted.
fn rescue(place: &Path, home: &Path, person: &Person) -> Answer<()> {
    let old = place.join("home");
    if !old.exists() || place.join(KEPT).exists() {
        return Ok(());
    }
    move_made(&old, home, person, ".local")?;
    move_made(&old, home, person, ".config")?;
    if let (Some(then), Some(mut now)) = (settings_in(&old), settings_in(home)) {
        for key in CONTENT {
            if let Some(value) = then["data"].get(key) {
                now["data"][key] = join(value, &now["data"][key]);
            }
        }
        now["number"] = (now["number"].as_u64().max(then["number"].as_u64()).unwrap_or_default() + 1).into();
        write_settings(home, person, &now)?;
    }
    keep_content(place, home, person)
}

/// Takes away what an earlier reset has put aside, and notes when that is done. It can be a lot, and
/// after a power cut in it the rest must not be taken for the settings of now: they would stay, and
/// "undo" would put the old ones in their place.
fn forget_earlier(place: &Path, home: &Path, person: &Person, note: &Path, request: &mut Value) -> Answer<()> {
    if request["cleared"] != false {
        return Ok(());
    }
    rescue(place, home, person)?;
    // The mark that says "nothing to rescue" goes last.
    remove(&place.join("home"))?;
    remove(place)?;
    // First on the disk, then noted.
    unsafe { libc::sync() };
    request["cleared"] = true.into();
    safe::write(note, request.to_string().as_bytes(), 0o600).map_err(say)
}

/// Puts everything aside whose name begins with a point. `top` is the place of all home folders. There
/// is one Android on the computer. It belongs to the first account, so only that one takes it along.
fn put_aside(top: &Path, person: &Person, start: &Path, with_android: bool) -> Answer<()> {
    let (home, place) = (top.join(&person.name), top.join(BEFORE).join(&person.name));
    DirBuilder::new().recursive(true).mode(0o700).create(place.join("home")).map_err(say)?;
    if when_put_aside(&place).is_none() {
        safe::write(&place.join("time"), now().to_string().as_bytes(), 0o600).map_err(say)?;
    }
    for (name, path) in items(&home).into_iter().filter(|(name, _)| name.starts_with('.')) {
        let to = place.join("home").join(&name);
        // After a power cut, what is there already is the one from before.
        if to.symlink_metadata().is_err() {
            fs::rename(&path, &to).map_err(|error| format!("{name}: {error}"))?;
        }
    }
    let (android, aside) = (top.join(ANDROID), place.join("android"));
    if with_android && android.exists() && !aside.exists() {
        fs::rename(android, aside).map_err(say)?;
    }
    begin_anew(&home, person, start)?;
    move_made(&place.join("home"), &home, person, ".local")?;
    move_made(&place.join("home"), &home, person, ".config")?;
    keep_content(&place, &home, person)
}

/// When this stops at a mistake, all is as it was before. Otherwise notes and all else that was made
/// could lie only in what was put aside, and that is deleted by the next reset.
fn reset_settings(top: &Path, person: &Person, start: &Path, with_android: bool) -> Answer<()> {
    put_aside(top, person, start, with_android).inspect_err(|_| {
        if let Err(problem) = take_back(top, person) {
            eprintln!("What was put aside stays there: {problem}");
        }
    })
}

/// A name that is free in this folder, for something that cannot go to where it belongs.
fn free_name(folder: &Path, name: &str) -> PathBuf {
    let names = (1..).map(|number| if number == 1 { format!("{name}.since-reset") } else { format!("{name}.since-reset-{number}") });
    names.map(|name| folder.join(name)).find(|path| path.symlink_metadata().is_err()).unwrap_or_default()
}

/// What was put aside takes its place again. What has come since then goes, but not what was made.
fn take_back(top: &Path, person: &Person) -> Answer<()> {
    let (home, place) = (top.join(&person.name), top.join(BEFORE).join(&person.name));
    // After a power cut, some have their place already, and with it what was made in them.
    for (name, path) in items(&place.join("home")) {
        // When the old folder is a link to somewhere else, nothing is put through it. What was made
        // stays beside it then, and everything else comes back all the same.
        let made = move_made(&home, &place.join("home"), person, &name);
        let made = made.and_then(|()| if name == ".local" { bring_content(&home, &place, person) } else { Ok(()) });
        if let Err(reason) = made {
            let aside = free_name(&home, &name);
            eprintln!("What was made since the reset stays in {}: {reason}", aside.display());
            fs::rename(home.join(&name), aside).map_err(|error| format!("{name}: {error}"))?;
        }
        remove(&home.join(&name))?;
        fs::rename(path, home.join(&name)).map_err(|error| format!("{name}: {error}"))?;
    }
    if place.join("android").exists() {
        remove(&top.join(ANDROID))?;
        fs::rename(place.join("android"), top.join(ANDROID)).map_err(say)?;
    }
    remove(&place)
}

/// Goes on after a mistake, and tells the first one. Everybody has a home folder in the end,
/// because nobody can sign in without one.
fn erase(top: &Path, people: &[Person], start: &Path) -> Answer<()> {
    let mut result = Ok(());
    for (name, path) in items(top) {
        if name != "lost+found" {
            result = result.and(remove(&path));
        }
    }
    for person in people {
        folders(top, Path::new(&person.name), person)?;
        begin_anew(&top.join(&person.name), person, start)?;
    }
    result
}

fn erase_computer() -> Answer<()> {
    // Older versions of the system have the networks too.
    let mut result = update::forget_versions();
    for place in OF_THE_COMPUTER.map(Path::new) {
        if place.is_dir() {
            for (_, path) in items(place) {
                result = result.and(remove(&path));
            }
        } else {
            result = result.and(remove(place));
        }
    }
    let _ = run("journalctl", &["--rotate", "--vacuum-time=1s"], 60);
    // So a disk without moving parts forgets the content as well.
    let _ = run("fstrim", &[HOME], 600);
    result
}

/// The work of the reset service, at the start of the computer.
pub fn run_reset(facts: &Facts) -> bool {
    let request = request().unwrap_or(Value::Null);
    let (what, tries) = (request["what"].as_str().unwrap_or_default(), request["tries"].as_u64().unwrap_or(TRIES));
    if !is_fresh(&request) || tries >= TRIES {
        let _ = fs::remove_file(note());
        return true;
    }
    let mut next = request.clone();
    next["tries"] = (tries + 1).into();
    if tries == 0 {
        next["cleared"] = false.into();
    }
    if safe::write(&note(), next.to_string().as_bytes(), 0o600).is_err() {
        return false;
    }
    let (top, start) = (Path::new(HOME), Path::new("/etc/skel"));
    // Without a name it is from a version that knew only one person.
    let user = request["user"].as_str().unwrap_or(&facts.user);
    let done = match what {
        "settings" => person(user).and_then(|person| {
            forget_earlier(&aside_of(&person.name), &top.join(&person.name), &person, &note(), &mut next)?;
            reset_settings(top, &person, start, person.user == FIRST)
        }),
        "undo" => person(user).and_then(|person| take_back(top, &person)),
        "everything" => fs::read_to_string("/etc/passwd").map_err(say).and_then(|passwd| {
            let earlier = past::forget_all_now();
            let files = erase(top, &with_homes(&passwd), start);
            let computer = erase_computer();
            earlier.and(files).and(computer)
        }),
        _ => Err("Unknown request".into()),
    };
    if let Err(reason) = &done {
        eprintln!("The reset is not finished: {reason}");
        let _ = safe::write(&failed(), reason.as_bytes(), 0o600);
    }
    let _ = fs::remove_file(note());
    done.is_ok()
}

/// Once an hour, together with the versions of the files.
pub fn clean() {
    for (_, place) in items(&Path::new(HOME).join(BEFORE)) {
        if when_put_aside(&place).is_none_or(|time| now().saturating_sub(time) > MONTH) {
            let _ = remove(&place);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    #[test]
    fn a_reset_is_about_one_person_or_all() {
        let one = |what: &str| json!({ "what": what, "user": "lina" });
        assert!(concerns(&one("settings"), "lina") && !concerns(&one("settings"), "mona"));
        assert!(concerns(&one("everything"), "mona"));
        let person = |uid: u32| people::Person { user: "lina".into(), name: "Lina".into(), uid, gid: uid, home: "/home/lina".into() };
        assert!(ask(&person(GUEST), "password", "settings").is_err());
    }

    #[test]
    fn only_people_have_a_home() {
        let passwd = "root:x:0:0:root:/root:/bin/bash\nmona:x:1000:1000:Mona:/home/mona:/bin/bash\n\
            odd:x:1001:1001::/var/odd:/bin/sh\nnobody:x:65534:65534::/:/x\nali:x:1002:1003:Ali:/home/ali:/bin/bash\n";
        let names: Vec<_> = with_homes(passwd).into_iter().map(|one| (one.name, one.user, one.group)).collect();
        assert_eq!(names, [("mona".into(), 1000, 1000), ("ali".into(), 1002, 1003)]);
    }

    #[test]
    fn who_does_not_restart_changed_their_mind() {
        assert!(is_fresh(&json!({ "asked": now(), "tries": 0 })));
        assert!(!is_fresh(&json!({ "asked": now() - 2 * FRESH, "tries": 0 })));
        assert!(!is_fresh(&json!({ "tries": 0 })));
        // It has begun, and the power went.
        assert!(is_fresh(&json!({ "asked": now() - 2 * FRESH, "tries": 1 })));
    }

    #[test]
    fn a_reset_keeps_files_and_can_be_taken_back() {
        const NOTES: &str = "mona/.local/share/universal-os/desktop/notes.json";
        let top = std::env::temp_dir().join(format!("uos-reset-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        let write = |path: &str, text: &str| {
            fs::create_dir_all(top.join(path).parent().unwrap()).unwrap();
            fs::write(top.join(path), text).unwrap();
        };
        let read = |path: &str| fs::read_to_string(top.join(path)).ok();
        write("mona/Documents/Plan.txt", "plan");
        write("mona/.config/app", "then");
        write("mona/.bashrc", "mine");
        write("mona/.local/share/universal-os/desktop/settings.json", "dark");
        write(NOTES, "note");
        write("mona/.local/share/Trash/files/Old.txt", "old");
        write("mona/.config/universal-os/locked-folders.json", "locked");
        write("mona/.config/universal-os/servers/servers.json", "servers");
        write("mona/.local/share/universal-os/opened.json", "opened");
        write(".universal-os-android/data", "android");
        write("skel/.bashrc", "new");
        let about = top.metadata().unwrap();
        let mona = Person { name: "mona".into(), user: about.uid(), group: about.gid() };
        let start = top.join("skel");

        put_aside(&top, &mona, &start, true).unwrap();
        // The power went before the note was gone, so it is done once more.
        write("mona/.config/half", "half");
        put_aside(&top, &mona, &start, true).unwrap();
        assert_eq!(read("mona/Documents/Plan.txt").as_deref(), Some("plan"));
        assert_eq!(read("mona/.bashrc").as_deref(), Some("new"));
        assert_eq!(read("mona/.config/app"), None);
        assert_eq!(read("mona/.local/share/universal-os/desktop/settings.json"), None);
        assert_eq!(read(NOTES).as_deref(), Some("note"));
        assert_eq!(read("mona/.config/universal-os/locked-folders.json").as_deref(), Some("locked"));
        assert_eq!(read("mona/.config/universal-os/servers/servers.json").as_deref(), Some("servers"));
        assert_eq!(read("mona/.local/share/universal-os/opened.json"), None);
        assert_eq!(read("mona/.local/share/Trash/files/Old.txt").as_deref(), Some("old"));
        assert!(!top.join(ANDROID).exists());
        assert!(when_put_aside(&top.join(BEFORE).join("mona")).is_some());

        write(NOTES, "a later note");
        take_back(&top, &mona).unwrap();
        assert_eq!(read("mona/.config/app").as_deref(), Some("then"));
        assert_eq!(read("mona/.bashrc").as_deref(), Some("mine"));
        assert_eq!(read("mona/.local/share/universal-os/desktop/settings.json").as_deref(), Some("dark"));
        assert_eq!(read(NOTES).as_deref(), Some("a later note"));
        assert_eq!(read("mona/.config/universal-os/servers/servers.json").as_deref(), Some("servers"));
        assert_eq!(read("mona/.local/share/Trash/files/Old.txt").as_deref(), Some("old"));
        assert_eq!(read(".universal-os-android/data").as_deref(), Some("android"));
        assert!(!top.join(BEFORE).join("mona").exists());
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_reset_that_fails_changes_nothing() {
        let (top, omar) = neighbours("fails");
        let home = top.join("omar");
        fs::write(home.join(".config/app"), "mine").unwrap();
        // The first files are there, and then notes have no folder to go to.
        fs::write(top.join("skel/.local"), "").unwrap();
        for _ in 0..2 {
            assert!(reset_settings(&top, &omar, &top.join("skel"), false).is_err());
            assert_eq!(fs::read_to_string(home.join(DESKTOP).join("notes.json")).unwrap(), "omar");
            assert_eq!(fs::read_to_string(home.join(".config/app")).unwrap(), "mine");
            assert!(!top.join(BEFORE).join("omar").exists());
        }
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn what_somebody_made_between_the_settings_stays() {
        let (top, omar) = neighbours("content");
        let (home, place) = (top.join("omar"), top.join(BEFORE).join("omar"));
        let file = home.join(DESKTOP).join(SETTINGS);
        let write = |number: u64, data: Value| fs::write(&file, json!({ "format": 1, "number": number, "data": data }).to_string()).unwrap();
        write(7, json!({ "theme": "dark", "photoAlbums": ["Sea"], "alarms": [], "mailLetters": [{ "draft": "Dear" }] }));
        let begin = || put_aside(&top, &omar, &top.join("skel"), false).unwrap();
        begin();
        begin();
        let kept = settings_in(&home).unwrap();
        assert_eq!(kept["data"], json!({ "photoAlbums": ["Sea"], "alarms": [], "mailLetters": [{ "draft": "Dear" }] }));
        assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o600);
        // An album more, and the letter was sent.
        write(9, json!({ "theme": "light", "photoAlbums": ["Sea", "Hills"], "alarms": [], "mailLetters": [] }));
        take_back(&top, &omar).unwrap();
        let back = settings_in(&home).unwrap();
        assert_eq!(back["data"], json!({ "theme": "dark", "photoAlbums": ["Sea", "Hills"], "alarms": [], "mailLetters": [] }));
        assert_eq!(back["number"], 10);

        // A version before this one has done the reset, and the new settings began with nothing.
        begin();
        fs::remove_file(place.join(KEPT)).unwrap();
        write(1, json!({ "theme": "light", "photoAlbums": ["Lake"], "alarms": ["7:00"], "mailLetters": [] }));
        take_back(&top, &omar).unwrap();
        assert_eq!(settings_in(&home).unwrap()["data"], json!({ "theme": "dark", "photoAlbums": ["Sea", "Hills", "Lake"], "alarms": ["7:00"], "mailLetters": [] }));
        fs::remove_dir_all(top).unwrap();
    }

    /// Two homes in a folder of their own, and in both the same file with the name of its owner.
    fn neighbours(name: &str) -> (PathBuf, Person) {
        let top = std::env::temp_dir().join(format!("uos-reset-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        for who in ["mona", "omar"] {
            let folder = top.join(who).join(".local/share/universal-os/desktop");
            fs::create_dir_all(&folder).unwrap();
            fs::create_dir_all(top.join(who).join(".config")).unwrap();
            fs::write(folder.join("notes.json"), who).unwrap();
        }
        fs::create_dir_all(top.join("skel")).unwrap();
        let about = top.metadata().unwrap();
        (top, Person { name: "omar".into(), user: about.uid(), group: about.gid() })
    }

    #[test]
    fn a_link_in_a_home_leads_to_nobody_else() {
        const NOTES: &str = ".local/share/universal-os/desktop/notes.json";
        for link in [".local", ".local/share", ".local/share/universal-os", ".local/share/universal-os/desktop"] {
            let (top, omar) = neighbours("link");
            fs::remove_dir_all(top.join("omar").join(link)).unwrap();
            std::os::unix::fs::symlink(top.join("mona").join(link), top.join("omar").join(link)).unwrap();
            put_aside(&top, &omar, &top.join("skel"), false).unwrap();
            assert_eq!(fs::read_to_string(top.join("mona").join(NOTES)).unwrap(), "mona", "{link}");
            assert!(!top.join("omar").join(NOTES).exists(), "{link}");
            // The link is only a file of omar, so it is put aside and comes back.
            take_back(&top, &omar).unwrap();
            assert_eq!(fs::read_link(top.join("omar").join(link)).unwrap(), top.join("mona").join(link));
            assert_eq!(fs::read_to_string(top.join("mona").join(NOTES)).unwrap(), "mona", "{link}");
            fs::remove_dir_all(top).unwrap();
        }
    }

    #[test]
    fn taking_back_puts_nothing_into_the_home_of_somebody_else() {
        let (top, omar) = neighbours("plant");
        fs::remove_dir_all(top.join("omar/.config")).unwrap();
        std::os::unix::fs::symlink(top.join("mona/.config"), top.join("omar/.config")).unwrap();
        put_aside(&top, &omar, &top.join("skel"), false).unwrap();
        fs::create_dir_all(top.join("omar/.config/enchant")).unwrap();
        fs::write(top.join("omar/.config/enchant/en.dic"), "omar").unwrap();
        take_back(&top, &omar).unwrap();
        assert_eq!(fs::read_dir(top.join("mona/.config")).unwrap().count(), 0);
        assert!(top.join("omar/.config.since-reset/enchant/en.dic").exists(), "and nothing is lost");
        assert_eq!(fs::read_link(top.join("omar/.config")).unwrap(), top.join("mona/.config"));
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn everything_goes_and_the_home_folder_is_there() {
        let top = std::env::temp_dir().join(format!("uos-reset-all-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        for path in ["home/mona/Documents", "home/mona/.config", "home/ali", "home/.before-reset/mona/home", "skel"] {
            fs::create_dir_all(top.join(path)).unwrap();
        }
        fs::write(top.join("home/mona/Documents/Plan.txt"), "plan").unwrap();
        fs::write(top.join("skel/.bashrc"), "new").unwrap();
        let about = top.metadata().unwrap();
        let mona = Person { name: "mona".into(), user: about.uid(), group: about.gid() };
        erase(&top.join("home"), &[mona], &top.join("skel")).unwrap();
        let names = |folder: &str| items(&top.join(folder)).into_iter().map(|(name, _)| name).collect::<Vec<_>>();
        assert_eq!((names("home"), names("home/mona")), (vec!["mona".to_owned()], vec![".bashrc".to_owned()]));
        assert_eq!(top.join("home/mona").metadata().unwrap().mode() & 0o777, 0o700);
        fs::remove_dir_all(top).unwrap();
    }

    /// The power went while the old folders of an earlier reset were being deleted.
    #[test]
    fn the_rest_of_an_earlier_reset_is_not_taken_for_the_settings_of_now() {
        let (top, omar) = neighbours("twice");
        let (home, place, note) = (top.join("omar"), top.join(BEFORE).join("omar"), top.join("reset.json"));
        fs::create_dir_all(place.join("home/.config")).unwrap();
        fs::write(place.join("home/.config/app"), "a month ago").unwrap();
        fs::write(home.join(".config/app"), "now").unwrap();
        let mut request = json!({ "what": "settings", "user": "omar", "tries": 2, "cleared": false });
        forget_earlier(&place, &home, &omar, &note, &mut request).unwrap();
        put_aside(&top, &omar, &top.join("skel"), false).unwrap();
        assert_eq!(fs::read_to_string(place.join("home/.config/app")).unwrap(), "now");
        // Another power cut: from now on, what is there is the only copy.
        let mut request: Value = serde_json::from_slice(&fs::read(&note).unwrap()).unwrap();
        forget_earlier(&place, &home, &omar, &note, &mut request).unwrap();
        put_aside(&top, &omar, &top.join("skel"), false).unwrap();
        take_back(&top, &omar).unwrap();
        assert_eq!(fs::read_to_string(home.join(".config/app")).unwrap(), "now");
        // A version before this one has begun, and did not note it.
        let mut request = json!({ "what": "settings", "user": "omar", "tries": 1 });
        fs::create_dir_all(&place).unwrap();
        forget_earlier(&place, &home, &omar, &note, &mut request).unwrap();
        assert!(place.exists());
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn what_only_an_unfinished_reset_has_is_not_deleted() {
        let (top, omar) = neighbours("rescue");
        let (home, place, note) = (top.join("omar"), top.join(BEFORE).join("omar"), top.join("reset.json"));
        let write = |data: Value| fs::write(home.join(DESKTOP).join(SETTINGS), json!({ "format": 1, "number": 5, "data": data }).to_string()).unwrap();
        write(json!({ "theme": "dark", "photoAlbums": ["Sea"] }));
        // It stopped after everything was put aside, and the desktop was used since then.
        fs::create_dir_all(place.join("home")).unwrap();
        for name in [".local", ".config"] {
            fs::rename(home.join(name), place.join("home").join(name)).unwrap();
        }
        fs::create_dir_all(home.join(DESKTOP)).unwrap();
        write(json!({ "theme": "light", "photoAlbums": ["Lake"] }));
        let mut request = json!({ "what": "settings", "user": "omar", "tries": 1, "cleared": false });
        forget_earlier(&place, &home, &omar, &note, &mut request).unwrap();
        assert!(!place.exists());
        assert_eq!(fs::read_to_string(home.join(DESKTOP).join("notes.json")).unwrap(), "omar");
        assert_eq!(settings_in(&home).unwrap()["data"], json!({ "theme": "light", "photoAlbums": ["Sea", "Lake"] }));

        // One that came to its end has nothing more to give: what was deleted since then stays deleted.
        put_aside(&top, &omar, &top.join("skel"), false).unwrap();
        write(json!({ "photoAlbums": [] }));
        request["cleared"] = false.into();
        forget_earlier(&place, &home, &omar, &note, &mut request).unwrap();
        assert_eq!(settings_in(&home).unwrap()["data"], json!({ "photoAlbums": [] }));
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_power_cut_while_taking_back_loses_nothing() {
        const NOTES: &str = ".local/share/universal-os/desktop/notes.json";
        let top = std::env::temp_dir().join(format!("uos-reset-cut-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        let (home, aside) = (top.join("mona"), top.join(BEFORE).join("mona/home"));
        let write = |path: PathBuf, text: &str| {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        // ".local" has its place again, ".var" not yet.
        write(home.join(NOTES), "a later note");
        write(home.join(".local/share/flatpak/app"), "app");
        write(home.join(".config/universal-os/locked-folders.json"), "locked");
        write(home.join(".config/app"), "app");
        write(home.join(".var/new"), "new");
        write(aside.join(".var/old"), "old");
        let about = top.metadata().unwrap();
        take_back(&top, &Person { name: "mona".into(), user: about.uid(), group: about.gid() }).unwrap();
        assert_eq!(fs::read_to_string(home.join(NOTES)).unwrap(), "a later note");
        assert!(home.join(".local/share/flatpak/app").exists());
        assert!(home.join(".config/app").exists() && home.join(".config/universal-os/locked-folders.json").exists());
        assert!(home.join(".var/old").exists() && !home.join(".var/new").exists());
        fs::remove_dir_all(top).unwrap();
    }

    /// The settings lie somewhere else by the wish of their owner, and the desktop has made new ones.
    #[test]
    fn everything_comes_back_beside_an_own_link() {
        let (top, omar) = neighbours("own-link");
        let home = top.join("omar");
        fs::remove_dir_all(home.join(".config")).unwrap();
        fs::create_dir_all(home.join("Sync/config")).unwrap();
        fs::write(home.join("Sync/config/app.conf"), "mine").unwrap();
        std::os::unix::fs::symlink(home.join("Sync/config"), home.join(".config")).unwrap();
        for name in [".ssh", ".mozilla", ".a", ".z"] {
            fs::create_dir_all(home.join(name)).unwrap();
            fs::write(home.join(name).join("x"), "before").unwrap();
        }
        put_aside(&top, &omar, &top.join("skel"), false).unwrap();
        fs::create_dir_all(home.join(".config")).unwrap();
        fs::write(home.join(".config/user-dirs.dirs"), "new").unwrap();
        take_back(&top, &omar).unwrap();
        for name in [".ssh", ".mozilla", ".a", ".z"] {
            assert_eq!(fs::read_to_string(home.join(name).join("x")).unwrap(), "before", "{name}");
        }
        assert_eq!(fs::read_to_string(home.join(".config/app.conf")).unwrap(), "mine");
        assert_eq!(fs::read_to_string(home.join(".config.since-reset/user-dirs.dirs")).unwrap(), "new");
        assert!(!top.join(BEFORE).join("omar").exists());
        fs::remove_dir_all(top).unwrap();
    }

    /// A program of omar still runs, and puts a link where a first file is about to be copied. Only
    /// root can try it, because the files have to belong to two people.
    #[test]
    fn the_first_files_are_not_written_through_a_link() {
        use std::sync::atomic::{AtomicBool, Ordering};
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let (top, _) = neighbours("skel-link");
        let omar = Person { name: "omar".into(), user: 2061, group: 2061 };
        let (home, start, victim) = (top.join("omar"), top.join("skel"), top.join("mona/diary"));
        lchown(&home, Some(2061), Some(2061)).unwrap();
        fs::write(start.join(".bashrc"), "from skel").unwrap();
        fs::write(&victim, "mona").unwrap();
        let stop = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !stop.load(Ordering::Relaxed) {
                    let _ = std::os::unix::fs::symlink(&victim, home.join(".bashrc"));
                    std::thread::sleep(std::time::Duration::from_micros(300));
                    let _ = fs::remove_file(home.join(".bashrc"));
                    std::thread::sleep(std::time::Duration::from_micros(300));
                }
            });
            for _ in 0..60 {
                let _ = begin_anew(&home, &omar, &start);
                let _ = fs::remove_file(home.join(".bashrc"));
            }
            stop.store(true, Ordering::Relaxed);
        });
        assert_eq!(fs::read_to_string(&victim).unwrap(), "mona");
        let _ = fs::remove_file(home.join(".bashrc"));
        begin_anew(&home, &omar, &start).unwrap();
        assert_eq!(home.join(".bashrc").metadata().unwrap().uid(), 2061);
        fs::remove_dir_all(top).unwrap();
    }
}
