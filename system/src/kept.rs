//! Which files of Windows a person wants to keep, and whether all of them have arrived. The installer
//! counts them, and the keeper looks at them once more before Windows is erased.
//!
//! The part that moves the files is moving/kept.rs. It writes to the home folder what it has done:
//!
//! .local/share/universal-os/move/kept.json
//!   { "version": 1, "partition": { "drive", "serial" }, "list": "kept.sha256",
//!     "paths": [{ "from": "C:\\Users\\Mona\\Videos", "to": "~/Videos", "moved": true }],
//!     "given": ["C:\\Old"], "complete": true }
//! kept.sha256: "<sha256>  <path below the home folder>"
//!
//! Only a note about this very partition counts, and only with "complete". Even then nothing of it is
//! simply believed: every file that is kept is looked for at its new place.
//!
//! An error is never taken for "there is nothing". What cannot be read, or leads to an unknown place,
//! keeps Windows as well as a file that is missing.

use crate::junction;
use crate::long_name::fit_path;
use crate::undo::UNDO;
use ring::digest::{Context, SHA256};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata, OpenOptions};
use std::io::{self, ErrorKind, Read};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};
use std::time::Instant;

/// The folder of the program that ran in Windows, on whatever partition it is.
pub const PACKAGE: &str = "Universal OS Move";
/// In the home folder.
const NOTES: &str = ".local/share/universal-os/move";
const LONGEST: u64 = 8 << 20;
const LONGEST_LIST: u64 = 1 << 30;
/// So many files are named when something is missing.
const NAMED: usize = 5;
/// So many items on the list of what is still open.
const NAMED_OPEN: usize = 100;
/// The clocks of the two systems can differ by so many seconds.
const CLOCKS: i64 = 24 * 60 * 60;

/// All reading of Windows goes through these two, so that a test can let it fail.
fn list(folder: &Path) -> io::Result<fs::ReadDir> {
    #[cfg(test)]
    tests::fail_at(folder)?;
    fs::read_dir(folder)
}

fn about(place: &Path) -> io::Result<Metadata> {
    #[cfg(test)]
    tests::fail_at(place)?;
    place.symlink_metadata()
}

/// What is at a path of Windows.
#[derive(Debug, PartialEq)]
pub enum At {
    Nothing,
    Is(PathBuf),
    /// A link, here or on the way. It is never followed.
    Link(PathBuf),
    /// Something is there, or can be there.
    Unreadable(PathBuf),
}

/// Windows does not tell small and large letters apart, and ntfs-3g does.
pub fn at(folder: &Path, path: &[&str]) -> At {
    let mut place = folder.to_owned();
    for name in path {
        let exact = place.join(name);
        let (found, about) = match about(&exact) {
            Err(error) if error.kind() == ErrorKind::NotFound => match with_other_letters(&place, name) {
                Ok(Some(found)) => (found.clone(), about(&found)),
                Ok(None) => return At::Nothing,
                Err(error) => (exact, Err(error)),
            },
            about => (exact, about),
        };
        match about {
            Ok(about) if about.is_symlink() => return At::Link(found),
            Ok(_) => place = found,
            // Nothing lies in a file.
            Err(error) if error.kind() == ErrorKind::NotADirectory => return At::Nothing,
            Err(_) => return At::Unreadable(found),
        }
    }
    At::Is(place)
}

fn with_other_letters(folder: &Path, name: &str) -> io::Result<Option<PathBuf>> {
    let wanted = name.to_lowercase();
    for entry in list(folder)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().to_lowercase() == wanted {
            return Ok(Some(entry.path()));
        }
    }
    Ok(None)
}

/// For whoever needs no reason when it cannot be used.
pub fn find(folder: &Path, path: &[&str]) -> Option<PathBuf> {
    if let At::Is(place) = at(folder, path) { Some(place) } else { None }
}

/// The names in "C:\Users\Mona", for the drive "C". A path that could lead out of it is none.
pub fn names_in<'a>(path: &'a str, drive: &str) -> Option<Vec<&'a str>> {
    let (letter, rest) = path.split_once(":\\")?;
    let names: Vec<&str> = rest.split('\\').collect();
    let good = letter.eq_ignore_ascii_case(drive) && names.iter().all(|name| !["", ".", ".."].contains(name) && !name.contains(['/', '\0']));
    good.then_some(names)
}

fn small(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| name.to_lowercase()).collect()
}

/// What was found at a path that is kept.
pub enum Found<'a> {
    File(&'a Path, &'a Metadata),
    /// Only Windows can open it, such as a file of OneDrive.
    Closed(&'a Path),
    /// A link of Windows to another place.
    Link(&'a Path),
    Unreadable(&'a Path),
}

/// How ntfs-3g shows what it does not know: as a link that leads to these words.
const UNKNOWN_KIND: &str = "unsupported reparse";
/// A program of the Microsoft Store that can be started by its name. There is nothing in it.
const START_NAME: &str = "unsupported reparse tag 0x8000001b";

fn is_start_name(place: &Path) -> bool {
    fs::read_link(place).is_ok_and(|to| to.to_string_lossy().to_lowercase().starts_with(START_NAME))
}

/// Windows has ways to keep a file or folder that are unknown here. It looks like a link that leads
/// nowhere, or like a file with a size and no content.
fn is_closed(place: &Path, about: &Metadata) -> bool {
    if about.is_symlink() {
        return fs::read_link(place).map_or(true, |to| to.to_string_lossy().starts_with(UNKNOWN_KIND));
    }
    about.is_file() && about.len() > 4096 && about.blocks() == 0
}

/// What is written down about a path, or about the nearest folder above it.
fn nearest<'a, T>(map: &'a HashMap<Vec<String>, T>, path: &[String]) -> Option<&'a T> {
    (1..=path.len()).rev().find_map(|end| map.get(&path[..end]))
}

/// The choices of a person by path, in small letters. The longest path that fits decides.
pub struct Choices {
    entries: HashMap<Vec<String>, bool>,
    /// Every folder with an entry somewhere inside of it, and whether one of them is kept. A list can
    /// have thousands of entries, and this is asked for every folder of Windows.
    above: HashMap<Vec<String>, bool>,
    /// What is left out, with its letters as the entry has them.
    out: HashMap<Vec<String>, Vec<PathBuf>>,
}

impl Choices {
    /// `files` are the entries of move.json.
    pub fn read(files: &Value, drive: &str) -> Self {
        let entries = files.as_array().into_iter().flatten().filter_map(|file| {
            let names = names_in(file["from"].as_str()?, drive)?;
            Some((names, file["keep"] != false))
        });
        let mut choices = Choices { entries: HashMap::new(), above: HashMap::new(), out: HashMap::new() };
        for (names, keep) in entries {
            // Two answers about the same path: it is kept.
            *choices.entries.entry(small(&names)).or_insert(false) |= keep;
            if !keep {
                choices.out.entry(small(&names)).or_default().push(names.iter().collect());
            }
        }
        for (path, keep) in &choices.entries {
            for end in 0..path.len() {
                *choices.above.entry(path[..end].to_vec()).or_insert(false) |= keep;
            }
        }
        choices
    }

    /// The answer for a path. The nearest entry above it counts.
    pub fn answer(&self, path: &[String]) -> Option<bool> {
        nearest(&self.entries, path).copied()
    }

    /// True when an entry speaks of this path, or of a folder that it lies in.
    pub fn knows(&self, path: &[String]) -> bool {
        self.answer(path).is_some()
    }

    /// Something else has exactly the name that was left out, so nobody has decided about this one.
    fn is_twin(&self, root: &Path, place: &Path, path: &[String]) -> bool {
        let is_there = |out: &PathBuf| about(&root.join(out)).map_or_else(|error| error.kind() != ErrorKind::NotFound, |_| true);
        self.out.get(path).is_some_and(|all| !all.iter().any(|out| root.join(out) == place) && all.iter().any(is_there))
    }

    /// Tells about everything that is kept, with its path in small letters. It goes down from the drive
    /// itself, so nothing on the way can fail without a word.
    pub fn each(&self, root: &Path, tell: &mut dyn FnMut(&[String], Found)) {
        self.each_in(root, root, &[], false, tell);
    }

    fn each_in(&self, root: &Path, place: &Path, path: &[String], above: bool, tell: &mut dyn FnMut(&[String], Found)) {
        let keep = self.entries.get(path).map_or(above, |keep| *keep || self.is_twin(root, place, path));
        // Without a choice inside of it, nothing in there can count.
        if !keep && self.above.get(path) != Some(&true) {
            return;
        }
        let Ok(about) = about(place) else { return tell(path, Found::Unreadable(place)) };
        if about.is_dir() {
            let Ok(inside) = list(place) else { return tell(path, Found::Unreadable(place)) };
            for entry in inside {
                let Ok(entry) = entry else {
                    tell(path, Found::Unreadable(place));
                    continue;
                };
                let mut path = path.to_vec();
                path.push(entry.file_name().to_string_lossy().to_lowercase());
                self.each_in(root, &entry.path(), &path, keep, tell);
            }
        } else if is_closed(place, &about) {
            if !is_start_name(place) {
                tell(path, Found::Closed(place));
            }
        } else if about.is_symlink() {
            tell(path, Found::Link(place));
        } else if about.is_file() {
            // Without `keep`, a file has taken the place of the folder that the choices speak of.
            if keep {
                tell(path, Found::File(place, &about));
            }
        } else {
            tell(path, Found::Unreadable(place));
        }
    }
}

/// Where a link of Windows leads, as ntfs-3g shows it.
#[derive(Debug, PartialEq)]
enum Target {
    /// To this path of the same drive, in small letters.
    Here(Vec<String>),
    /// To another drive, which stays.
    Away,
    Unknown,
}

/// `path` is where the link itself lies.
fn target(root: &Path, link: &Path, path: &[String], drive: &str) -> Target {
    let Some(to) = fs::read_link(link).ok().filter(|to| !to.to_string_lossy().starts_with(UNKNOWN_KIND)) else { return Target::Unknown };
    let (mut names, rest) = match to.strip_prefix(root) {
        Ok(rest) => (Vec::new(), rest),
        Err(_) if to.is_absolute() => {
            return match junction::target(link) {
                Some((letter, names)) if drive.eq_ignore_ascii_case(&letter.to_string()) => Target::Here(names),
                Some(_) => Target::Away,
                None => Target::Unknown,
            };
        }
        Err(_) => (path[..path.len().saturating_sub(1)].to_vec(), to.as_path()),
    };
    for name in rest.components() {
        match name {
            Component::Normal(name) => match name.to_str() {
                Some(name) => names.push(name.to_lowercase()),
                None => return Target::Unknown,
            },
            Component::ParentDir if names.pop().is_some() => {}
            Component::CurDir => {}
            _ => return Target::Unknown,
        }
    }
    // What is not found on this drive has a name like ".NTFS-3G/d:/Folder".
    if names.first().is_some_and(|name| name == ".ntfs-3g") {
        return match names.get(1).and_then(|name| name.strip_suffix(':')) {
            Some(letter) if letter.eq_ignore_ascii_case(drive) => Target::Here(names.split_off(2)),
            Some(letter) if letter.len() == 1 => Target::Away,
            _ => Target::Unknown,
        };
    }
    Target::Here(names)
}

/// Whether nothing is lost when this link goes: what it leads to has its own place on the list, is on
/// another drive, or is not there.
fn is_known_link(root: &Path, link: &Path, path: &[String], drive: &str, choices: &Choices) -> bool {
    let mut names = match target(root, link, path, drive) {
        Target::Here(names) => names,
        Target::Away => return true,
        Target::Unknown => return false,
    };
    // A link can lead to a place behind another one.
    for _ in 0..8 {
        if names.is_empty() || choices.knows(&names) || choices.above.contains_key(&names) {
            return true;
        }
        match at(root, &names.iter().map(String::as_str).collect::<Vec<_>>()) {
            At::Nothing => return true,
            At::Is(place) => return is_empty(&place),
            At::Unreadable(_) => return false,
            At::Link(next) => {
                let before = small_path(root, &next);
                let rest = names.split_off(before.len().min(names.len()));
                names = match target(root, &next, &before, drive) {
                    Target::Here(names) => names,
                    Target::Away => return true,
                    Target::Unknown => return false,
                };
                names.extend(rest);
            }
        }
    }
    false
}

fn is_empty(folder: &Path) -> bool {
    list(folder).is_ok_and(|mut inside| inside.next().is_none())
}

/// The path of something below `root`, in small letters.
fn small_path(root: &Path, place: &Path) -> Vec<String> {
    place.strip_prefix(root).unwrap_or(place).components().map(|name| name.as_os_str().to_string_lossy().to_lowercase()).collect()
}

/* ---------- What can hold something of a person ---------- */

pub fn is_one_of(name: &str, list: &[&str]) -> bool {
    list.contains(&name.to_lowercase().as_str())
}

/// What a listing had to leave out.
#[derive(Debug, Default)]
pub struct Unclear {
    /// There can be something, but it cannot be read or named.
    pub unreadable: Vec<PathBuf>,
    /// Links to other places.
    pub links: Vec<PathBuf>,
}

impl Unclear {
    fn add_without(&mut self, other: Unclear, names: &[&str]) {
        let is_wanted = |place: &PathBuf| !place.file_name().is_some_and(|name| is_one_of(&name.to_string_lossy(), names));
        self.unreadable.extend(other.unreadable.into_iter().filter(is_wanted));
        self.links.extend(other.links.into_iter().filter(is_wanted));
    }
}

/// Items of a folder in the order of their names, and whether they are folders.
pub fn items(folder: &Path, unclear: &mut Unclear) -> Vec<(String, bool)> {
    let mut all = Vec::new();
    let Ok(entries) = list(folder) else {
        unclear.unreadable.push(folder.to_owned());
        return all;
    };
    for entry in entries {
        let Ok(place) = entry.map(|entry| entry.path()) else {
            unclear.unreadable.push(folder.to_owned());
            continue;
        };
        // A path of Windows cannot hold a name with such a letter.
        let name = place.file_name().and_then(|name| name.to_str()).filter(|name| !name.contains('\\'));
        match (name, about(&place)) {
            (_, Ok(about)) if about.is_symlink() && !is_closed(&place, &about) => unclear.links.push(place),
            (Some(name), Ok(about)) if about.is_dir() || about.is_file() || about.is_symlink() => all.push((name.to_owned(), about.is_dir())),
            _ => unclear.unreadable.push(place),
        }
    }
    all.sort_by_key(|(name, is_folder)| (!is_folder, name.to_lowercase()));
    all
}

/// Belongs to Windows itself, or to its programs, which are asked about one by one.
const OF_WINDOWS: [&str; 24] = [
    "windows", "program files", "program files (x86)", "perflogs", "recovery", "system volume information", "documents and settings",
    "$recycle.bin", "$winreagent", "$windows.~bt", "$windows.~ws", "$getcurrent", "$sysreset", "config.msi", "msocache", "boot", "bootmgr",
    "bootnxt", "bootsect.bak", "pagefile.sys", "swapfile.sys", "hiberfil.sys", "dumpstack.log", "dumpstack.log.tmp",
];
/// Where each folder that Windows makes for a person belongs here.
const KNOWN: [&str; 6] = ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Videos"];
const NO_PEOPLE: [&str; 4] = ["all users", "default", "default user", "defaultuser0"];

/// A folder in "Users" belongs to a person when Windows keeps settings for them in it. A desktop alone is
/// no sign: it can be moved to OneDrive or to another drive, and then this folder has none.
fn is_of_person(users: &Path, name: &str) -> bool {
    find(users, &[name, "NTUSER.DAT"]).is_some() || find(users, &[name, "Desktop"]).is_some()
}

/// Whose Windows this is: whoever was signed in last. The folders of others stay together, and the
/// programs are those of this person.
pub fn main_person(root: &Path) -> Option<String> {
    let users = find(root, &["Users"])?;
    let people = items(&users, &mut Unclear::default()).into_iter().filter(|(name, is_folder)| *is_folder && !is_one_of(name, &NO_PEOPLE) && !name.eq_ignore_ascii_case("public"));
    let mut people: Vec<_> = people.filter(|(name, _)| is_of_person(&users, name)).map(|(name, _)| {
        let last = find(&users, &[&name, "NTUSER.DAT"]).and_then(|file| about(&file).ok()).map_or(0, |about| about.mtime());
        (std::cmp::Reverse(last), name)
    }).collect();
    people.sort();
    people.into_iter().next().map(|(_, name)| name)
}

/// Every place that can hold something of a person, all of them kept until somebody says otherwise.
/// `group` is "people", "drive" or "programs", for the page.
pub fn files(root: &Path, drive: &str, unclear: &mut Unclear) -> Vec<Value> {
    let mut all = Vec::new();
    let on_drive = format!("Drive {drive}");
    let mut add = |names: &[&str], mut to: String, group: &str, of: &str| {
        // On this disk, two names can differ only in their letters.
        while all.iter().any(|other: &Value| other["to"] == to.as_str()) {
            to += " (2)";
        }
        all.push(json!({ "from": format!("{drive}:\\{}", names.join("\\")), "keep": true, "to": to, "place": "stays", "group": group, "of": of }));
    };
    // "Documents and Settings" is a link of Windows to the people.
    let mut at_top = Unclear::default();
    let top = items(root, &mut at_top);
    let mut all_users = Vec::new();
    match at(root, &["Users"]) {
        At::Is(users) => all_users.push(("Users", users)),
        At::Nothing => {}
        At::Link(users) | At::Unreadable(users) => unclear.unreadable.push(users),
    }
    // The disk of Windows can hold a second one, whose name differs only in its capital letters.
    for (name, _) in top.iter().filter(|(name, is_folder)| *is_folder && name.eq_ignore_ascii_case("Users")) {
        if !all_users.iter().any(|(_, users)| *users == root.join(name)) {
            all_users.push((name, root.join(name)));
        }
    }
    let main = main_person(root);
    for (called, users) in &all_users {
        // The names that Windows makes itself hold nothing of a person, and some of them are links.
        let mut in_users = Unclear::default();
        let entries = items(users, &mut in_users);
        unclear.add_without(in_users, &NO_PEOPLE);
        let (people, loose): (Vec<_>, Vec<_>) = entries.into_iter().filter(|(name, _)| !is_one_of(name, &NO_PEOPLE)).partition(|(_, is_folder)| *is_folder);
        let mut people: Vec<String> = people.into_iter().map(|(name, _)| name).collect();
        // Whoever sits in front of the page comes first, and what belongs to nobody last.
        people.sort_by_key(|name| (main.as_ref() != Some(name), name.eq_ignore_ascii_case("public")));
        for (name, _) in loose.iter().filter(|(name, _)| !name.eq_ignore_ascii_case("desktop.ini")) {
            add(&[called, name], format!("~/From Windows/{on_drive}/{called}/{name}"), "drive", "");
        }
        // Only in the folder where the person is, if there are two with nearly the same name.
        let first = people.iter().find(|name| main.as_ref() == Some(name) && is_of_person(users, name));
        for person in &people {
            let home = users.join(person);
            // What lies on the drive itself has a folder beside those of the people.
            let folder = if person.eq_ignore_ascii_case(&on_drive) { format!("{person} (2)") } else { person.clone() };
            for (name, is_folder) in items(&home, unclear) {
                if name.eq_ignore_ascii_case("AppData") {
                    let to = format!("~/.local/share/universal-os/from-windows/{folder}/AppData");
                    add(&[called, person, &name], to, "programs", person);
                    continue;
                }
                let lower = name.to_lowercase();
                if !is_folder && (lower.starts_with("ntuser.") || lower == "desktop.ini") || is_folder && is_empty(&home.join(&name)) {
                    continue;
                }
                let known = KNOWN.iter().find(|known| known.eq_ignore_ascii_case(&name));
                let to = match known {
                    Some(known) if Some(person) == first => format!("~/{known}"),
                    _ => format!("~/From Windows/{folder}/{name}"),
                };
                add(&[called, person, &name], to, "people", person);
            }
        }
    }
    unclear.add_without(at_top, &OF_WINDOWS);
    for (name, _) in &top {
        if name.eq_ignore_ascii_case("ProgramData") {
            add(&[name], format!("~/.local/share/universal-os/from-windows/{on_drive}/ProgramData"), "programs", "");
        } else if (!is_one_of(name, &OF_WINDOWS) || junction::is_shown(name, &root.join(name))) && !name.eq_ignore_ascii_case("Users") && name != PACKAGE && name != UNDO {
            add(&[name], format!("~/From Windows/{on_drive}/{name}"), "drive", "");
        }
    }
    all
}

/// The list of the package, and everything on the drive that it says nothing about. Windows can have
/// got new files since the package was made. They are kept.
pub fn with_rest(package: &Value, root: &Path, unclear: &mut Unclear) -> Value {
    let mut list = package.clone();
    let drive = list["from"]["drive"].as_str().unwrap_or("C").to_owned();
    let known = Choices::read(&list["files"], &drive);
    let is_new = |file: &Value| {
        let names = file["from"].as_str().and_then(|from| names_in(from, &drive)).unwrap_or_default();
        !known.knows(&names.iter().map(|name| name.to_lowercase()).collect::<Vec<_>>())
    };
    let rest = files(root, &drive, unclear).into_iter().filter(is_new);
    if let Some(all) = list["files"].as_array_mut() {
        all.extend(rest);
    }
    list
}

/* ---------- Whether they have arrived ---------- */

/// What the keeper has seen itself, and what is missing.
#[derive(Debug, Default, PartialEq)]
pub struct Look {
    /// Files on the old partition that are kept.
    pub files: u64,
    /// Their content was compared here, on both sides.
    pub compared: u64,
    /// The person has changed them since. The old content was right when it was moved.
    pub changed: u64,
    /// Everything that keeps Windows, in words for people. Empty when it can go.
    pub problems: Vec<String>,
    /// The names, sizes and times of the files in Windows, as one number. Any change there gives another
    /// one, also when a clock was wrong.
    pub seen: String,
}

/// Opens a file, and nothing that a link leads to.
fn open(path: &Path) -> Option<fs::File> {
    let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK).open(path).ok()?;
    file.metadata().is_ok_and(|about| about.is_file()).then_some(file)
}

fn text_of(path: &Path, owner: u32, most: u64) -> Option<String> {
    let file = open(path)?;
    let about = file.metadata().ok()?;
    let mut text = String::new();
    (about.uid() == owner && about.len() <= most).then_some(())?;
    file.take(most).read_to_string(&mut text).ok()?;
    Some(text)
}

fn sum_of(path: &Path) -> Option<String> {
    let mut file = open(path)?;
    let mut sum = Context::new(&SHA256);
    let mut bytes = vec![0; 1 << 20];
    loop {
        match file.read(&mut bytes).ok()? {
            0 => return Some(sum.finish().as_ref().iter().map(|byte| format!("{byte:02x}")).collect()),
            length => sum.update(&bytes[..length]),
        }
    }
}

/// The time of the last change. NTFS counts in steps of 100 nanoseconds.
fn time(about: &Metadata) -> (i64, i64) {
    (about.mtime(), about.mtime_nsec() / 100)
}

/// One file for the number of all of them, in whatever order they are found.
fn add_seen(seen: &mut [u8; 32], path: &Path, about: &Metadata) {
    let mut sum = Context::new(&SHA256);
    sum.update(path.as_os_str().as_bytes());
    for number in [about.len() as i64, about.mtime(), about.mtime_nsec(), about.ctime(), about.ctime_nsec()] {
        sum.update(&number.to_le_bytes());
    }
    seen.iter_mut().zip(sum.finish().as_ref()).for_each(|(all, one)| *all ^= one);
}

/// Where a kept folder went: its old path in small letters, and its new one below the home folder.
struct Went {
    /// So many names of the old path are the kept folder.
    depth: usize,
    to: PathBuf,
}

impl Went {
    /// The new place of a file, below the home folder. `old` is its path below the old partition, with
    /// the names as they are written on the disk. One that is too long here was shortened.
    fn place(&self, old: &Path) -> PathBuf {
        let below = fit_path(&old.components().skip(self.depth).collect::<PathBuf>());
        // For a single file nothing is left, and joining that would add a "/".
        self.to.components().chain(below.components()).collect()
    }
}

struct Pair {
    old: PathBuf,
    new: PathBuf,
    sum: String,
    /// Whether the new one is compared too. One that the person has changed here is not.
    is_same: bool,
    /// Nothing shows a change since the comparison before, so that one still counts.
    is_proven: bool,
}

/// What the moving part has written about this very partition, finished or not.
fn note_of(folder: &Path, serial: &str, drive: &str, owner: u32) -> Option<Value> {
    let note: Value = serde_json::from_str(&text_of(&folder.join("kept.json"), owner, LONGEST)?).ok()?;
    let end = serial.get(serial.len().checked_sub(8)?..)?;
    let same = |value: &Value, text: &str| value.as_str().is_some_and(|value| value.replace('-', "").eq_ignore_ascii_case(text));
    let good = note["version"] == 1 && serial.len() == 16 && same(&note["partition"]["serial"], end) && same(&note["partition"]["drive"], drive);
    good.then_some(note)
}

/// The notes about this partition. While the things of another Windows come, they lie beside those.
fn notes_folder(home: &Path, serial: &str, drive: &str, owner: u32) -> PathBuf {
    let own = home.join(NOTES);
    let end = serial.len().checked_sub(8).and_then(|start| serial.get(start..)).unwrap_or_default();
    if note_of(&own, serial, drive, owner).is_some() { own } else { home.join(format!("{NOTES}-{}", end.to_ascii_uppercase())) }
}

/// The same, when it says that everything is there.
fn notes(folder: &Path, serial: &str, drive: &str, owner: u32) -> Option<(Value, HashMap<String, String>)> {
    let note = note_of(folder, serial, drive, owner).filter(|note| note["complete"] == true)?;
    if note["list"] != "kept.sha256" || !note["paths"].is_array() {
        return None;
    }
    let list = text_of(&folder.join("kept.sha256"), owner, LONGEST_LIST)?;
    let line = |line: &str| {
        let (sum, name) = (line.get(..64)?, line.get(66..)?);
        sum.bytes().all(|byte| byte.is_ascii_hexdigit()).then(|| (name.to_owned(), sum.to_lowercase()))
    };
    Some((note, list.lines().filter_map(line).collect()))
}

/// Whether the moving part says that everything is there. It is only for the page.
pub fn is_moved(home: &Path, owner: u32, serial: &str, drive: &str) -> bool {
    notes(&notes_folder(home, serial, drive, owner), serial, drive, owner).is_some()
}

/// The programs, sign-ins and files that are not in place yet, with the reason, for the page. The
/// first ones are named, and the number says how many there are.
pub fn open_items(home: &Path, owner: u32, serial: &str, drive: &str) -> (Vec<Value>, usize) {
    let note = note_of(&notes_folder(home, serial, drive, owner), serial, drive, owner).unwrap_or_default();
    let left = note["left"].as_array().cloned().unwrap_or_default();
    let named = left.iter().take(NAMED_OPEN).map(|item| json!({ "from": item["from"], "why": item["why"] })).collect();
    (named, left.len())
}

/// What the person said may go with Windows, by its path below the old partition. Two names there can
/// differ only in their capital letters, or have a "\" in them, and only the one that was meant may go.
struct Given<'a> {
    root: &'a Path,
    names: HashSet<String>,
    /// What the person chose by its own name. A yes for the folder around it says nothing about that.
    chosen: Choices,
}

impl<'a> Given<'a> {
    fn read(list: &Value, root: &'a Path, drive: &str, chosen: Choices) -> Self {
        let mut given = Given { root, names: HashSet::new(), chosen };
        for names in list.as_array().into_iter().flatten().filter_map(|from| names_in(from.as_str()?, drive)) {
            let name = match at(root, &names) {
                At::Is(place) | At::Link(place) | At::Unreadable(place) => Some(given.name(&place)).filter(|_| place.strip_prefix(root).is_ok_and(|below| below.components().count() == names.len())),
                At::Nothing => None,
            };
            given.names.insert(name.unwrap_or_else(|| names.join("\\")));
        }
        given
    }

    fn name(&self, place: &Path) -> String {
        place.strip_prefix(self.root).unwrap_or(place).components().map(|name| name.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("\\")
    }

    /// Also when a folder around it was meant, and nothing in between has an answer of its own.
    fn has(&self, place: &Path) -> bool {
        let mut around = place.ancestors().take_while(|above| !self.names.is_empty() && *above != self.root);
        around.find_map(|above| {
            let is_given = self.names.contains(&self.name(above));
            let is_chosen = || self.chosen.entries.get(&small_path(self.root, above)) == Some(&true);
            (is_given || is_chosen()).then_some(is_given)
        }) == Some(true)
    }
}

/// Why something keeps Windows.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Why {
    Missing,
    Unreadable,
    UnknownLink,
}

impl Why {
    fn say(self, place: &str) -> String {
        match self {
            Why::Missing => format!("{place} is missing at its new location, or is different there"),
            Why::Unreadable => format!("{place} could not be read, so it is not known whether anything would be lost"),
            Why::UnknownLink => format!("{place} is a link, and it is not known whether its contents were transferred"),
        }
    }
}

/// The list of the installer with what was really moved. A package that was made later can keep more, and
/// the installer knows nothing about that. Then its "leave out" only counts when the moving part had it too.
fn with_paths(list: &Value, note: &Value, drive: &str) -> Value {
    let path = |file: &Value| Some(small(&names_in(file["from"].as_str()?, drive)?));
    let taken = Choices::read(&note["paths"], drive);
    let out: HashSet<_> = note["known"].as_array().into_iter().flatten().filter_map(path).collect();
    let mut list = list.clone();
    if let Some(files) = list["files"].as_array_mut() {
        files.retain(|file| file["keep"] != false || path(file).is_none_or(|path| !taken.knows(&path) || out.contains(&path)));
        files.extend(note["paths"].as_array().into_iter().flatten().map(|path| json!({ "from": path["from"], "keep": true })));
    }
    list
}

/// Compares the old partition, open at `root`, with the home folder. `list` is move.json, `serial` the
/// number of the partition. Every file is looked at, and the content of every file is compared.
/// `last` is for a short look: the time of a comparison of every file, in seconds since 1970, and when
/// to end. Then what can have changed since is compared first and always, and the rest until the end,
/// in an order that nobody knows before. `tell` hears how many are done, of how many, and can stop it.
pub fn look(list: &Value, root: &Path, home: &Path, owner: u32, serial: &str, last: Option<(u64, Instant)>, tell: &mut dyn FnMut(u64, u64) -> bool) -> Look {
    let mut result = Look::default();
    let drive = list["from"]["drive"].as_str().unwrap_or("C");
    let Some((note, sums)) = notes(&notes_folder(home, serial, drive, owner), serial, drive, owner) else {
        result.problems.push("The files and programs that you keep have not all been transferred yet".into());
        return result;
    };
    let list = &with_paths(list, &note, drive);
    let given = Given::read(&note["given"], root, drive, Choices::read(&list["files"], drive));
    let paths = note["paths"].as_array().into_iter().flatten().filter(|path| path["moved"] == true);
    let went: HashMap<Vec<String>, Went> = paths
        .filter_map(|path| {
            let to = path["to"].as_str()?.strip_prefix("~/")?;
            let good = to.split('/').all(|name| !["", ".", ".."].contains(&name));
            let from = small(&names_in(path["from"].as_str()?, drive)?);
            good.then(|| (from.clone(), Went { depth: from.len(), to: to.into() }))
        })
        .collect();

    // Windows notes every change of a file, also when a program puts an old time back.
    let since = last.map_or(i64::MIN, |(at, _)| i64::try_from(at).unwrap_or(i64::MAX).saturating_sub(CLOCKS));

    // A link in the home folder can lead back to the old partition. What is found there goes with it.
    let real = fs::canonicalize(root).unwrap_or_else(|_| root.to_owned());
    let goes_too = |new: &Path| fs::canonicalize(new).map_or(true, |place| place.starts_with(&real));

    let (mut pairs, mut missing, mut unclear) = (Vec::new(), Vec::new(), Unclear::default());
    let mut seen = [0; 32];
    // Also what came to the drive after the list was made.
    let choices = Choices::read(&with_rest(list, root, &mut unclear)["files"], drive);
    // What the person has left out does not matter.
    let matters = |place: &Path| choices.answer(&small_path(root, place)) != Some(false) && !given.has(place);
    for place in unclear.unreadable.iter().filter(|place| matters(place)) {
        missing.push((small_path(root, place).join("\\"), Why::Unreadable));
    }
    for place in &unclear.links {
        let path = small_path(root, place);
        if matters(place) && !is_known_link(root, place, &path, drive, &choices) {
            missing.push((path.join("\\"), Why::UnknownLink));
        }
    }
    choices.each(root, &mut |path, found| {
        let (Found::File(place, _) | Found::Closed(place) | Found::Link(place) | Found::Unreadable(place)) = found;
        if given.has(place) {
            return;
        }
        match found {
            Found::Link(place) if is_known_link(root, place, path, drive, &choices) => return,
            Found::Link(_) => return missing.push((path.join("\\"), Why::UnknownLink)),
            Found::Unreadable(_) => return missing.push((path.join("\\"), Why::Unreadable)),
            Found::File(_, about) => {
                add_seen(&mut seen, place.strip_prefix(root).unwrap_or(place), about);
                result.files += 1;
            }
            Found::Closed(_) => result.files += 1,
        }
        let mut pair = || {
            let Found::File(old, about) = found else { return None };
            let went = nearest(&went, path)?;
            let below = went.place(old.strip_prefix(root).ok()?);
            let (new, sum) = (home.join(&below), sums.get(below.to_str()?)?.clone());
            let now = open(&new).filter(|_| !goes_too(&new))?.metadata().ok()?;
            let is_same = now.len() == about.len() && time(&now) == time(about);
            let is_newer = now.len() > 0 && time(&now) > time(about);
            (is_same || is_newer || now.len() == about.len()).then(|| {
                result.changed += u64::from(!is_same && is_newer);
                let is_proven = (is_same || is_newer) && about.ctime() < since;
                Pair { old: old.to_owned(), new, sum, is_same: is_same || !is_newer, is_proven }
            })
        };
        match pair() {
            Some(pair) => pairs.push(pair),
            None => missing.push((path.join("\\"), Why::Missing)),
        }
    });

    result.seen = seen.iter().map(|byte| format!("{byte:02x}")).collect();
    // Nobody can tell which files a short look will compare.
    let mut order = std::hash::RandomState::new();
    let by = &mut order;
    pairs.sort_by_cached_key(|pair| (pair.is_proven, std::hash::BuildHasher::hash_one(by, &pair.new)));
    let all = pairs.len() as u64;
    for (done, pair) in pairs.iter().enumerate() {
        if pair.is_proven && last.is_some_and(|(_, end)| Instant::now() > end) || !tell(done as u64, all) {
            break;
        }
        let is_right = sum_of(&pair.old).as_ref() == Some(&pair.sum) && (!pair.is_same || sum_of(&pair.new).as_ref() == Some(&pair.sum));
        if is_right {
            result.compared += 1;
        } else {
            missing.push((pair.old.strip_prefix(root).unwrap_or(&pair.old).to_string_lossy().replace('/', "\\"), Why::Missing));
        }
    }
    missing.sort_unstable();
    missing.dedup();
    result.problems = missing.iter().take(NAMED).map(|(path, why)| why.say(&format!("{drive}:\\{path}"))).collect();
    if missing.len() > NAMED {
        result.problems.push(format!("The same or a similar problem applies to {} more files or folders", missing.len() - NAMED));
    }
    result
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use serde_json::json;

    thread_local! {
        /// These cannot be read, as on a damaged disk. Rights would not stop a test that runs as root.
        pub static BROKEN: std::cell::RefCell<Vec<PathBuf>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    pub fn fail_at(place: &Path) -> io::Result<()> {
        if BROKEN.with_borrow(|broken| broken.iter().any(|one| one == place)) { Err(io::Error::from_raw_os_error(libc::EIO)) } else { Ok(()) }
    }

    pub struct Sample(pub PathBuf);

    impl Sample {
        pub fn new(name: &str, files: &[(&str, usize)]) -> Self {
            let root = std::env::temp_dir().join(format!("uos-kept-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).unwrap();
            for (path, size) in files {
                let path = root.join(path);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, vec![7; *size]).unwrap();
            }
            Sample(root)
        }
    }

    impl Drop for Sample {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_path_never_leads_out_of_the_drive() {
        for bad in [r"C:\..\etc", r"C:\Users\..\..\etc", "C:/etc", "/etc", r"C:\", r"C:\a\\b", r"C:\a/../b", "", "C:", r"D:\x"] {
            assert_eq!(names_in(bad, "C"), None, "{bad}");
        }
        assert_eq!(names_in(r"c:\Users\A B", "C"), Some(vec!["Users", "A B"]));
        let sample = Sample::new("links", &[("Users/Mona/a", 1)]);
        std::os::unix::fs::symlink("/etc", sample.0.join("Users/Mona/out")).unwrap();
        assert_eq!(find(&sample.0, &["Users", "Mona", "out", "passwd"]), None);
    }

    const SERIAL: &str = "01D7AAAAAABBCCDD";

    fn numbers(look: Look) -> (u64, u64, u64, Vec<String>) {
        (look.files, look.compared, look.changed, look.problems)
    }

    struct Moved {
        windows: Sample,
        home: Sample,
        list: Value,
    }

    impl Moved {
        fn new(test: &str) -> Self {
            let windows = Sample::new(&format!("{test}-windows"), &[("users/Mona/Videos/a.mp4", 10), ("users/Mona/Videos/Trip/B.mp4", 20), ("film.mkv", 5), ("Work/no.txt", 1), ("Old/x", 1)]);
            let list = json!({ "from": { "drive": "C" }, "files": [
                { "from": r"C:\Users\Mona\Videos", "keep": true }, { "from": r"C:\film.mkv", "keep": true }, { "from": r"C:\Work", "keep": false },
                { "from": r"D:\Music", "keep": true }, { "from": r"C:\Gone", "keep": true }, { "from": r"C:\Old", "keep": true },
            ] });
            let home = Sample::new(&format!("{test}-home"), &[]);
            let mut lines = String::new();
            for (from, to) in [("users/Mona/Videos/a.mp4", "Videos/a.mp4"), ("users/Mona/Videos/Trip/B.mp4", "Videos/Trip/B.mp4"), ("film.mkv", "From Windows/film.mkv")] {
                let (from, new) = (windows.0.join(from), home.0.join(to));
                fs::create_dir_all(new.parent().unwrap()).unwrap();
                fs::copy(&from, &new).unwrap();
                fs::File::options().write(true).open(&new).unwrap().set_modified(from.metadata().unwrap().modified().unwrap()).unwrap();
                lines += &format!("{}  {to}\n", sum_of(&from).unwrap());
            }
            let moved = Moved { windows, home, list };
            fs::create_dir_all(moved.notes()).unwrap();
            fs::write(moved.notes().join("kept.sha256"), lines).unwrap();
            moved.note(|_| ());
            moved
        }

        fn notes(&self) -> PathBuf {
            self.home.0.join(".local/share/universal-os/move")
        }

        fn note(&self, change: impl Fn(&mut Value)) {
            let mut note = json!({ "version": 1, "partition": { "drive": "C", "serial": "AABB-CCDD" }, "list": "kept.sha256", "paths": [
                { "from": r"C:\Users\Mona\Videos", "to": "~/Videos", "moved": true }, { "from": r"C:\film.mkv", "to": "~/From Windows/film.mkv", "moved": true },
            ], "given": [r"C:\old"], "complete": true });
            change(&mut note);
            fs::write(self.notes().join("kept.json"), note.to_string()).unwrap();
        }

        fn look(&self) -> Look {
            look(&self.list, &self.windows.0, &self.home.0, unsafe { libc::geteuid() }, SERIAL, None, &mut |_, _| true)
        }
    }

    #[test]
    fn windows_goes_only_when_every_file_has_arrived() {
        let moved = Moved::new("goes");
        assert_eq!(numbers(moved.look()), (3, 3, 0, vec![]));
        let (old, new) = (moved.windows.0.join("users/Mona/Videos"), moved.home.0.join("Videos"));
        let bad = |what: &str| assert_eq!(moved.look().problems.len(), 1, "{what}");

        fs::write(old.join("new.mp4"), "x").unwrap();
        assert_eq!(moved.look().problems, [r"C:\users\mona\videos\new.mp4 is missing at its new location, or is different there"]);
        fs::remove_file(old.join("new.mp4")).unwrap();
        std::os::unix::fs::symlink("unsupported reparse tag 0x9000601a", old.join("cloud.mp4")).unwrap();
        bad("only Windows can read it");
        fs::remove_file(old.join("cloud.mp4")).unwrap();

        // The same size and time, and another content.
        let time = |path: &Path| path.metadata().unwrap().modified().unwrap();
        let set = |path: &Path, time| fs::File::options().write(true).open(path).unwrap().set_modified(time).unwrap();
        let (file, was) = (new.join("a.mp4"), time(&new.join("a.mp4")));
        fs::write(&file, "0123456789").unwrap();
        set(&file, was);
        bad("damaged");
        // Changed later by the person, but not emptied, and not with an old time.
        set(&file, was + std::time::Duration::from_secs(60));
        let look = moved.look();
        assert_eq!((look.changed, look.compared, look.problems.len()), (1, 3, 0));
        fs::write(&file, "012").unwrap();
        set(&file, was - std::time::Duration::from_secs(60));
        bad("shorter and older");
        fs::write(&file, "").unwrap();
        bad("empty");
        fs::remove_file(&file).unwrap();
        bad("gone");
        std::os::unix::fs::symlink(old.join("a.mp4"), &file).unwrap();
        bad("only a link to the old one");
        for number in 0..9 {
            fs::write(old.join(format!("{number}")), "x").unwrap();
        }
        assert_eq!(moved.look().problems.last().unwrap(), "The same or a similar problem applies to 5 more files or folders");
    }

    #[test]
    fn what_a_later_package_kept_is_compared_too() {
        let mut moved = Moved::new("later");
        moved.list["files"] = json!([
            { "from": r"C:\Users\Mona\Videos", "keep": true }, { "from": r"C:\Users\Mona\Videos\Trip", "keep": false }, { "from": r"C:\film.mkv", "keep": false }, { "from": r"C:\Work", "keep": false },
        ]);
        assert_eq!(numbers(moved.look()), (3, 3, 0, vec![]), "all that was moved is compared");
        fs::write(moved.windows.0.join("film.mkv"), "other").unwrap();
        fs::write(moved.windows.0.join("users/Mona/Videos/Trip/new.mp4"), "x").unwrap();
        assert_eq!(moved.look().problems.len(), 2);
        // The moving part has left it out as well.
        moved.note(|note| note["known"] = json!([{ "from": r"c:\users\Mona\Videos\trip", "why": "" }]));
        assert_eq!(moved.look().problems, [r"C:\film.mkv is missing at its new location, or is different there"]);
    }

    #[test]
    fn the_notes_are_found_while_another_windows_has_its_turn() {
        let moved = Moved::new("aside");
        fs::rename(moved.notes(), moved.notes().with_file_name("move-AABBCCDD")).unwrap();
        assert_eq!(numbers(moved.look()), (3, 3, 0, vec![]));
        fs::create_dir_all(moved.notes()).unwrap();
        moved.note(|note| note["partition"]["serial"] = "11112222".into());
        assert_eq!(numbers(moved.look()), (3, 3, 0, vec![]));
        assert!(is_moved(&moved.home.0, unsafe { libc::geteuid() }, SERIAL, "C"));
    }

    #[test]
    fn a_short_look_compares_all_that_changed_since_the_last_one() {
        let moved = Moved::new("since");
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
        let short = |at: u64| look(&moved.list, &moved.windows.0, &moved.home.0, unsafe { libc::geteuid() }, SERIAL, Some((at, Instant::now())), &mut |_, _| true);
        let later = now + 2 * CLOCKS as u64;
        assert_eq!(numbers(short(later)), (3, 0, 0, vec![]), "nothing has changed, and there is no time");
        for at in [0, now] {
            assert_eq!(short(at).compared, 3, "these can have changed since");
        }
        // Changed in Windows, with the same length.
        let old = moved.windows.0.join("users/Mona/Videos/a.mp4");
        let was = old.metadata().unwrap().modified().unwrap();
        let set = |time| fs::File::options().write(true).open(&old).unwrap().set_modified(time).unwrap();
        fs::write(&old, "0123456789").unwrap();
        set(was + std::time::Duration::from_secs(60));
        assert_eq!(short(later).problems.len(), 1, "with its new time");
        set(was);
        assert_eq!(short(now).problems.len(), 1, "with the old time again");
    }

    #[test]
    fn any_change_in_windows_is_seen_also_with_a_wrong_clock() {
        let moved = Moved::new("clock");
        let file = moved.windows.0.join("users/Mona/Videos/a.mp4");
        let was = file.metadata().unwrap().modified().unwrap();
        let seen = moved.look().seen;
        assert_eq!((seen.len(), &seen), (64, &moved.look().seen));
        // The same size, the time that the copy has too, and a clock that says it is long ago.
        fs::write(&file, "0123456789").unwrap();
        fs::File::options().write(true).open(&file).unwrap().set_modified(was).unwrap();
        let far = u64::MAX;
        let short = look(&moved.list, &moved.windows.0, &moved.home.0, unsafe { libc::geteuid() }, SERIAL, Some((far, Instant::now() - std::time::Duration::from_secs(1))), &mut |_, _| true);
        assert_eq!((short.files, short.compared, short.problems.len()), (3, 0, 0), "the times alone say nothing");
        assert_ne!(short.seen, seen);
        // What nobody keeps can change.
        let seen = moved.look().seen;
        fs::write(moved.windows.0.join("Work/no.txt"), "more").unwrap();
        assert_eq!(moved.look().seen, seen);
    }

    const CLOUD: &str = "unsupported reparse tag 0x9000601a";

    fn link(to: impl AsRef<Path>, at: PathBuf) {
        std::os::unix::fs::symlink(to, at).unwrap();
    }

    #[test]
    fn what_only_windows_can_open_is_named_wherever_it_lies() {
        for place in ["users/Mona/OneDrive", "users/Mona/plan.docx", "Cloud", "cloud.txt", "users/Shared"] {
            for is_named in [false, true] {
                let mut moved = Moved::new("cloud");
                link(CLOUD, moved.windows.0.join(place));
                let path = place.replace('/', "\\");
                if is_named {
                    moved.list["files"].as_array_mut().unwrap().push(json!({ "from": format!("C:\\{path}"), "keep": true }));
                }
                assert_eq!(moved.look().problems, [format!("C:\\{} is missing at its new location, or is different there", path.to_lowercase())], "{is_named}");
                if is_named {
                    moved.list["files"].as_array_mut().unwrap().last_mut().unwrap()["keep"] = false.into();
                    assert!(moved.look().problems.is_empty(), "the person left it out: {place}");
                }
            }
        }
        // A folder that was kept, and that Windows has given to OneDrive since.
        let moved = Moved::new("cloud-later");
        fs::remove_dir_all(moved.windows.0.join("users/Mona/Videos")).unwrap();
        link(CLOUD, moved.windows.0.join("users/Mona/Videos"));
        assert_eq!(moved.look().problems.len(), 1);
    }

    #[test]
    fn a_reading_error_is_never_nothing() {
        for place in ["", "users", "users/Mona", "users/Mona/Pictures", "users/Mona/Videos", "users/Mona/Videos/Trip", "users/Mona/Videos/a.mp4", "film.mkv", "Photos"] {
            let moved = Moved::new("broken");
            for folder in ["users/Mona/Pictures", "Photos"] {
                fs::create_dir_all(moved.windows.0.join(folder)).unwrap();
            }
            assert_eq!(moved.look().problems, [""; 0]);
            BROKEN.set(vec![if place.is_empty() { moved.windows.0.clone() } else { moved.windows.0.join(place) }]);
            let look = moved.look();
            BROKEN.set(Vec::new());
            assert!(look.problems.iter().any(|problem| problem.contains("could not be read")), "{place}: {:?}", look.problems);
        }
        let moved = Moved::new("broken-left-out");
        BROKEN.set(vec![moved.windows.0.join("Work"), moved.windows.0.join("Old")]);
        let look = moved.look();
        BROKEN.set(Vec::new());
        assert_eq!(look.problems, [""; 0], "nobody wants these");
    }

    #[test]
    fn a_name_that_cannot_be_written_down_keeps_windows() {
        use std::os::unix::ffi::OsStrExt;
        for (folder, name) in [("", &b"bad\xff"[..]), ("users", b"\xfe"), ("users/Mona", b"x\xff.txt"), ("users/Mona/Videos", b"\xff.mp4"), ("", b"a\\b"), ("users/Mona", b"a\\b")] {
            let moved = Moved::new("name");
            fs::write(moved.windows.0.join(folder).join(std::ffi::OsStr::from_bytes(name)), "x").unwrap();
            assert_eq!(moved.look().problems.len(), 1, "{folder} {name:?}");
        }
    }

    #[test]
    fn a_link_is_fine_only_when_its_target_is_known() {
        // Where the link lies, where it leads, and whether nothing is lost with it.
        let cases = [
            ("users/Mona/My Videos", "{}/users/Mona/Videos", true),
            ("users/Mona/Trip", "Videos/Trip", true),
            ("users/Mona/Left", "../../Work", true),
            ("People", "{}/users", true),
            ("users/Mona/Games", "{}/.NTFS-3G/D:/Games", true),
            ("users/Mona/Nothing", "{}/.NTFS-3G/C:/Nothing", true),
            ("users/Mona/Behind", "{}/users/Mona/Second/Trip", true),
            ("users/Mona/Cloudy", "{}/Program Files/Cloud/x", false),
            ("users/Mona/Programs", "{}/Program Files/Mine", false),
            ("Mine", "{}/.NTFS-3G/c:/Program Files/Mine", false),
            ("Volume", "{}/.NTFS-3G/Volume{1234}/x", false),
            ("Out", "../x", false),
            ("Root", "/etc", false),
            ("Round", "Round", false),
            ("users/Mona/Videos/Inside", "{}/Program Files/Mine", false),
            ("users/Mona/Videos/Up", "../Videos", true),
        ];
        for (place, to, is_fine) in cases {
            let moved = Moved::new("link");
            let root = &moved.windows.0;
            fs::create_dir_all(root.join("Program Files/Mine")).unwrap();
            fs::write(root.join("Program Files/Mine/x"), "x").unwrap();
            link(root.join("users/Mona/Videos"), root.join("users/Mona/Second"));
            link(CLOUD, root.join("Program Files/Cloud"));
            assert_eq!(moved.look().problems, [""; 0]);
            link(to.replacen("{}", &root.to_string_lossy(), 1), root.join(place));
            assert_eq!(moved.look().problems.is_empty(), is_fine, "{place}: {:?}", moved.look().problems);
        }
        // Those that Windows makes itself, and the start names of its shop.
        let moved = Moved::new("link-own");
        let root = &moved.windows.0;
        for (place, to) in [("Documents and Settings", "users"), ("users/All Users", "ProgramData"), ("users/Default User", "users/Default")] {
            link(root.join(to), root.join(place));
        }
        link("unsupported reparse tag 0x8000001b", root.join("users/Mona/Videos/python.exe"));
        assert_eq!(moved.look().problems, [""; 0]);
    }

    #[test]
    fn a_name_in_two_ways_of_writing_is_two_files() {
        let moved = Moved::new("twice");
        fs::write(moved.windows.0.join("FILM.mkv"), "other").unwrap();
        assert_eq!(moved.look().problems.len(), 1);
    }

    #[test]
    fn what_lies_on_the_old_partition_has_not_arrived() {
        let moved = Moved::new("leads-back");
        let new = moved.home.0.join("Videos");
        fs::remove_dir_all(&new).unwrap();
        link(moved.windows.0.join("users/Mona/Videos"), new.clone());
        assert_eq!(moved.look().problems.len(), 2, "both files are only in Windows");
        // Another disk of the person stays.
        let disk = Sample::new("leads-away-disk", &[]);
        fs::remove_file(&new).unwrap();
        assert!(std::process::Command::new("cp").arg("-a").arg(moved.windows.0.join("users/Mona/Videos")).arg(disk.0.join("Films")).status().unwrap().success());
        link(disk.0.join("Films"), new);
        assert_eq!(moved.look().problems, [""; 0]);
    }

    #[test]
    fn a_folder_with_a_name_of_windows_can_be_one_of_the_person() {
        for name in ["Recovery", "Boot"] {
            let moved = Moved::new("own-name");
            fs::create_dir_all(moved.windows.0.join(name)).unwrap();
            assert_eq!(moved.look().problems, [""; 0], "nothing is in it");
            fs::write(moved.windows.0.join(name).join("photo.jpg"), "x").unwrap();
            assert_eq!(moved.look().problems.len(), 1, "{name}");
        }
    }

    #[test]
    fn a_second_folder_of_people_is_seen_too() {
        let moved = Moved::new("two-users");
        for folder in ["users", "Users"] {
            fs::create_dir_all(moved.windows.0.join(folder).join("Mona/Notes")).unwrap();
        }
        assert_eq!(moved.look().problems, [""; 0]);
        for folder in ["users", "Users"] {
            let file = moved.windows.0.join(folder).join("Mona/Notes/a.txt");
            fs::write(&file, "x").unwrap();
            assert_eq!(moved.look().problems.len(), 1, "{folder}");
            fs::remove_file(file).unwrap();
        }
    }

    #[test]
    fn an_answer_about_one_name_is_none_about_its_twin() {
        // The person left out "Work", and gave up "Old". Both twins came later.
        for twin in ["WORK", "OLD"] {
            let moved = Moved::new("twin");
            moved.note(|note| note["given"] = json!([r"C:\Old"]));
            fs::create_dir_all(moved.windows.0.join(twin)).unwrap();
            assert_eq!(moved.look().problems, [""; 0], "nothing is in it");
            fs::write(moved.windows.0.join(twin).join("a.txt"), "x").unwrap();
            assert_eq!(moved.look().problems.len(), 1, "{twin}");
            moved.note(|note| note["given"] = json!([r"C:\Old", format!(r"C:\{twin}")]));
            assert_eq!(moved.look().problems, [""; 0], "{twin} is given up too");
        }
    }

    #[test]
    fn a_yes_for_a_folder_is_none_for_what_was_chosen_inside_of_it() {
        // The rest of a folder with programs always needs a yes, and a folder in it can be kept.
        let mut moved = Moved::new("inside");
        let (old, new) = (moved.windows.0.join("users/Mona/AppData/Local/Notes"), moved.home.0.join("Notes"));
        for (folder, name) in [(&old, "a.txt"), (&new, "a.txt")] {
            fs::create_dir_all(folder).unwrap();
            fs::write(folder.join(name), "mine").unwrap();
        }
        fs::write(old.join("../rest"), "x").unwrap();
        let time = old.join("a.txt").metadata().unwrap().modified().unwrap();
        fs::File::options().write(true).open(new.join("a.txt")).unwrap().set_modified(time).unwrap();
        let sums = moved.notes().join("kept.sha256");
        fs::write(&sums, fs::read_to_string(&sums).unwrap() + &format!("{}  Notes/a.txt\n", sum_of(&new.join("a.txt")).unwrap())).unwrap();
        moved.list["files"].as_array_mut().unwrap().push(json!({ "from": r"C:\Users\Mona\AppData\Local\Notes", "keep": true }));
        let given = |all: Value| {
            moved.note(|note| {
                note["given"] = all.clone();
                note["paths"].as_array_mut().unwrap().push(json!({ "from": r"C:\Users\Mona\AppData\Local\Notes", "to": "~/Notes", "moved": true }));
            });
        };
        given(json!([r"C:\old", r"C:\users\Mona\AppData"]));
        assert_eq!(numbers(moved.look()), (4, 4, 0, vec![]));
        // New in Windows, and then damaged here.
        fs::write(old.join("b.txt"), "x").unwrap();
        assert_eq!(moved.look().problems.len(), 1);
        fs::remove_file(old.join("b.txt")).unwrap();
        fs::remove_file(new.join("a.txt")).unwrap();
        assert_eq!(moved.look().problems.len(), 1);
        given(json!([r"C:\old", r"C:\users\Mona\AppData", r"C:\users\Mona\AppData\Local\Notes"]));
        assert_eq!(moved.look().problems, [""; 0], "this one was meant");
    }

    #[test]
    fn a_name_with_a_backslash_can_be_given_up() {
        for folder in ["", "users/Mona", "users/Mona/Videos"] {
            let moved = Moved::new("backslash");
            fs::write(moved.windows.0.join(folder).join(r"a\b"), "x").unwrap();
            assert_eq!(moved.look().problems.len(), 1, "{folder}");
            let from = Path::new(r"C:").join(folder).join(r"a\b").to_string_lossy().replace('/', "\\");
            moved.note(|note| note["given"] = json!([r"C:\Old", r"C:\a", from]));
            assert_eq!(moved.look().problems, [""; 0], "{folder}");
            moved.note(|note| note["given"] = json!([r"C:\Old", r"C:\a", r"C:\users\Mona\a", r"C:\users\Mona\Videos\a"]));
            assert_eq!(moved.look().problems.len(), 1, "another name: {folder}");
        }
    }

    #[test]
    fn a_name_that_is_too_long_here_is_looked_for_in_its_short_form() {
        // Only the disk of Windows can hold it: 180 letters, 330 bytes.
        let long = "محاضرات الفصل الأول كاملة مع ".repeat(6) + "الشرح.mp4";
        assert!(long.len() > 255 && long.chars().count() < 256);
        let went = Went { depth: 3, to: "Videos".into() };
        let place = went.place(&Path::new("Users/Mona/Videos").join(&long).join("a.mp4"));
        assert_eq!(place, Path::new("Videos").join(crate::long_name::fit(&long).as_ref()).join("a.mp4"));
        assert!(place.components().all(|name| name.as_os_str().len() <= 255));
        // The notes name the short form of what was kept by itself, so nothing is left to add.
        let file = Went { depth: 1, to: "From Windows/film~1a2b3c4d.mkv".into() };
        assert_eq!(file.place(Path::new("film")), file.to);
    }

    #[test]
    fn no_two_things_go_to_one_place() {
        let sample = Sample::new("places", &[
            ("Users/Sam/Desktop/x", 1), ("Users/Sam/Videos/x", 1), ("Users/Sam/videos/x", 1), ("Users/Sam/Notes/x", 1), ("Users/Sam/AppData/x", 1),
            ("Users/Drive C/Work/x", 1), ("Users/Drive C/AppData/x", 1), ("Users/ProgramData/AppData/x", 1), ("Users/Users/note.txt", 1), ("Users/note.txt", 1),
            ("Users/Public/Documents/x", 1), ("Sam/Notes/x", 1), ("Public/x", 1), ("Work/x", 1), ("work/x", 1), ("ProgramData/x", 1), ("Drive C/x", 1), ("note.txt", 1),
        ]);
        let all = files(&sample.0, "C", &mut Unclear::default());
        let places: Vec<&str> = all.iter().map(|file| file["to"].as_str().unwrap()).collect();
        assert_eq!(places.len(), 18, "{places:?}");
        for (at, place) in places.iter().enumerate() {
            let inside = places.iter().enumerate().filter(|(other, path)| *other != at && Path::new(path).starts_with(place)).count();
            assert_eq!(inside, 0, "{place} in {places:?}");
        }
    }

    #[test]
    fn the_person_of_this_windows_comes_first() {
        let sample = Sample::new("order", &[("Users/Public/Documents/x", 1), ("Users/Adam/Notes/x", 1), ("Users/sam/Desktop/x", 1)]);
        let all = files(&sample.0, "C", &mut Unclear::default());
        assert_eq!(all.iter().map(|file| file["of"].as_str().unwrap()).collect::<Vec<_>>(), ["sam", "Adam", "Public"]);
    }

    #[test]
    fn a_person_without_a_desktop_in_the_folder_is_known_too() {
        let sample = Sample::new("moved-desktop", &[("Users/Mona/NTUSER.DAT", 1), ("Users/Mona/Documents/x", 1), ("Users/Public/Desktop/x", 1), ("Users/Tools/x", 1), ("Users/Default/NTUSER.DAT", 1)]);
        assert_eq!(main_person(&sample.0).as_deref(), Some("Mona"));
        let all = files(&sample.0, "C", &mut Unclear::default());
        assert!(all.iter().any(|file| file["from"] == r"C:\Users\Mona\Documents" && file["to"] == "~/Documents"));
        let nobody = Sample::new("no-person", &[("Users/Tools/x", 1)]);
        assert_eq!(main_person(&nobody.0), None);
    }

    #[test]
    fn two_answers_about_one_path_keep_it() {
        for list in [json!([{ "from": r"C:\A", "keep": true }, { "from": r"c:\a", "keep": false }]), json!([{ "from": r"C:\A", "keep": false }, { "from": r"c:\a", "keep": true }])] {
            assert_eq!(Choices::read(&list, "C").answer(&["a".into(), "b".into()]), Some(true));
        }
    }

    #[test]
    fn nothing_there_and_nothing_readable_are_two_answers() {
        let sample = Sample::new("at", &[("Users/Mona/a", 1)]);
        link("/etc", sample.0.join("Users/out"));
        assert_eq!(at(&sample.0, &["users", "MONA", "A"]), At::Is(sample.0.join("Users/Mona/a")));
        assert_eq!(at(&sample.0, &["Users", "x"]), At::Nothing);
        assert_eq!(at(&sample.0, &["Users", "Mona", "a", "b"]), At::Nothing);
        assert_eq!(at(&sample.0, &["Users", "OUT", "passwd"]), At::Link(sample.0.join("Users/out")));
        for broken in ["Users", "Users/Mona", "Users/Mona/a"] {
            BROKEN.set(vec![sample.0.join(broken)]);
            assert!(matches!(at(&sample.0, &["Users", "Mona", "a"]), At::Unreadable(_)), "{broken}");
        }
        BROKEN.set(Vec::new());
    }

    #[test]
    fn notes_that_do_not_count_keep_windows() {
        let moved = Moved::new("notes");
        type Change = fn(&mut Value);
        let changes: [Change; 9] = [
            |note| note["version"] = 2.into(),
            |note| note["complete"] = false.into(),
            |note| note["complete"] = "true".into(),
            |note| note["partition"]["serial"] = "11223344".into(),
            |note| note["partition"]["serial"] = Value::Null,
            |note| note["partition"]["drive"] = "D".into(),
            |note| note["partition"] = Value::Null,
            |note| note["list"] = "../other".into(),
            |note| note["paths"] = Value::Null,
        ];
        for change in changes {
            moved.note(change);
            assert_eq!(moved.look().problems, ["The files and programs that you keep have not all been transferred yet"]);
        }
        moved.note(|note| note["given"] = json!([]));
        assert_eq!(moved.look().problems.len(), 1, "nobody has said that C:\\Old may go");
        moved.note(|note| note["paths"][0]["moved"] = false.into());
        assert_eq!(moved.look().problems.len(), 2);
        moved.note(|note| note["paths"][0]["to"] = "~/../Videos".into());
        assert_eq!(moved.look().problems.len(), 2);
        moved.note(|_| ());
        let me = unsafe { libc::geteuid() };
        let with = |owner, serial| look(&moved.list, &moved.windows.0, &moved.home.0, owner, serial, None, &mut |_, _| true).problems.len();
        assert_eq!((with(me, SERIAL), with(me + 1, SERIAL), with(me, "AABBCCDD"), with(me, "")), (0, 1, 1, 1));
        let list = fs::read_to_string(moved.notes().join("kept.sha256")).unwrap();
        fs::write(moved.notes().join("kept.sha256"), list.lines().skip(1).map(|line| format!("{line}\n")).collect::<String>()).unwrap();
        assert_eq!(moved.look().problems.len(), 1);
        fs::remove_file(moved.notes().join("kept.json")).unwrap();
        assert_eq!(moved.look().problems.len(), 1);
    }

    #[test]
    fn what_is_still_open_has_a_name() {
        let moved = Moved::new("open");
        let me = unsafe { libc::geteuid() };
        let open = |owner, serial| open_items(&moved.home.0, owner, serial, "C");
        assert_eq!(open(me, SERIAL), (vec![], 0));
        moved.note(|note| {
            note["complete"] = false.into();
            note["left"] = json!([{ "from": "Telegram", "why": "Sign in once" }, { "from": r"C:\a.txt", "why": "x", "more": 1 }]);
        });
        assert_eq!(open(me, SERIAL), (vec![json!({ "from": "Telegram", "why": "Sign in once" }), json!({ "from": r"C:\a.txt", "why": "x" })], 2));
        assert_eq!(open(me, "01D7AAAA11223344").1, 0, "another partition");
        assert_eq!(open(me + 1, SERIAL).1, 0);
        moved.note(|note| note["left"] = (0..300).map(|_| json!({ "from": "x" })).collect());
        let (named, all) = open(me, SERIAL);
        assert_eq!((named.len(), all), (NAMED_OPEN, 300));
    }

    /// With a partition that a script has made: UOS_WINDOWS is where it is open, UOS_HOME the home folder.
    /// Without a home folder it only says what is there.
    #[test]
    #[ignore = "needs a partition with the format of Windows"]
    fn trial() {
        let root = PathBuf::from(std::env::var("UOS_WINDOWS").unwrap());
        let mut unclear = Unclear::default();
        let list = json!({ "from": { "drive": "C" }, "files": files(&root, "C", &mut unclear) });
        for file in list["files"].as_array().unwrap() {
            println!("{} -> {}", file["from"], file["to"]);
        }
        println!("{unclear:?}");
        Choices::read(&list["files"], "C").each(&root, &mut |path, found| {
            println!("{} {}", match found { Found::File(..) => "file", Found::Closed(_) => "closed", Found::Link(_) => "link", Found::Unreadable(_) => "unreadable" }, path.join("\\"));
        });
        if let Ok(home) = std::env::var("UOS_HOME") {
            println!("{:?}", look(&list, &root, Path::new(&home), unsafe { libc::geteuid() }, &std::env::var("UOS_SERIAL").unwrap(), None, &mut |_, _| true));
        }
    }

    #[test]
    fn a_short_look_says_what_it_did_not_compare() {
        let moved = Moved::new("short");
        let me = unsafe { libc::geteuid() };
        let now = look(&moved.list, &moved.windows.0, &moved.home.0, me, SERIAL, Some((u64::MAX, Instant::now() - std::time::Duration::from_secs(1))), &mut |_, _| true);
        assert_eq!((now.files, now.compared, now.problems.len()), (3, 0, 0));
        let stopped = look(&moved.list, &moved.windows.0, &moved.home.0, me, SERIAL, None, &mut |done, all| {
            assert_eq!(all, 3);
            done < 2
        });
        assert_eq!((stopped.files, stopped.compared), (3, 2));
    }
}
