//! The files that the person kept and that are still on the old partition of Windows. They are copied
//! to the home folder, compared, and written down. Nothing is ever erased here: the helper that
//! erases the partition after the last yes reads what this module writes, and that is all they share.
//!
//! ~/.local/share/universal-os/move/kept.json
//!   { "version": 1, "made", "package", "partition": { "drive": "C", "serial": "AABBCCDD" }, "list": "kept.sha256",
//!     "paths": [{ "from", "to", "files", "bytes", "moved" }],   each folder that was kept
//!     "left": [{ "from", "why" }],                              what nobody decided about, or could not be read
//!     "given": ["C:\\..."],                                     what the person said may go with Windows
//!     "known": [{ "from", "why" }],                             what does not come along and needs no answer, such as what the
//!                                                               person left out or what Windows locked for one computer
//!     "programs": [{ "id", "name", "state", "why", "signins" }],  "ready", "ask" or "no", and "waiting" when it is not here yet;
//!                                                               "signins" is "none", "waiting" or "ready"
//!     "shortened": 0,                                           names that were too long, see long_name.rs. "to" and
//!                                                               the list have them as they are here
//!     "complete": false }                                       true only when nothing is missing
//! kept.sha256 beside it: "<sha256>  <path below the home folder>", as sha256sum writes it.

use super::package::{is_in, open_plain, windows_parts, Kept, Package};
use super::place::{self, Windows};
use super::shared::Copies;
use crate::files::{home, why};
use crate::{junction, long_name};
use crate::run::Answer;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};

/// Where the helper with more rights opens the old partition, only for reading.
pub fn old_place() -> PathBuf {
    "/run/universal-os/old-windows".into()
}

/// Asks the keeper to open the partition of Windows there, if the installer has kept one, and the other
/// drives inside this computer. Whether it did is seen afterwards, and the page says so.
pub fn open_old() {
    static LAST: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
    let has_windows = super::package::has_choices();
    let mut last = LAST.lock().unwrap();
    if last.is_none_or(|last| last.elapsed().as_secs() >= 10) {
        if has_windows && !is_open(&old_place()) {
            if let Err(reason) = crate::socket::ask(crate::owner::KEEPER, &json!({ "ask": "windows-open" }), |_| ()) {
                eprintln!("The drive of Windows was not opened: {reason}");
            }
        }
        crate::disks::look_inside();
        *last = Some(std::time::Instant::now());
    }
}

/// Without a folder from Windows, everything has to come from the drive itself.
pub fn is_reachable(package: &Package) -> bool {
    !package.is_alone || package.is_rest || is_open(&old_place())
}

fn is_open(place: &PathBuf) -> bool {
    super::package::places(&fs::read_to_string("/proc/self/mountinfo").unwrap_or_default()).contains(place)
}

/// The notes about the Windows whose things come right now.
pub fn folder() -> PathBuf {
    home().join(".local/share/universal-os/move")
}

/// Where those about another Windows wait meanwhile. The keeper looks there too.
fn folder_of(serial: &str) -> PathBuf {
    folder().with_file_name(format!("move-{}", if serial.is_empty() { "none" } else { serial }))
}

fn read_in(folder: &Path, name: &str) -> Value {
    fs::read_to_string(folder.join(name)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

/// Which Windows the notes in this folder are about, if there are any.
fn serial_in(folder: &Path) -> Option<String> {
    let state = read_in(folder, "state.json");
    let own = read_in(folder, "kept.json")["partition"]["serial"].as_str().map(str::to_owned);
    let own = own.or_else(|| state["of"].as_str().map(|of| of.split(' ').next().unwrap_or_default().to_owned()));
    own.filter(|serial| serial.bytes().all(|letter| letter.is_ascii_hexdigit())).or_else(|| (!state["mark"].is_null()).then(String::new))
}

pub fn is_about(package: &Package) -> bool {
    serial_in(&folder()).is_none_or(|serial| serial == package.serial)
}

/// Takes the notes about the Windows of this package, and sets those about another one aside. They say
/// what is here already and what is still to come, so they are never written over.
pub fn take_up(package: &Package) -> Answer<()> {
    let (own, next) = (folder(), folder_of(&package.serial));
    let before = serial_in(&own);
    if before.as_ref() == Some(&package.serial) || before.is_none() && !next.exists() {
        return Ok(());
    }
    // What was seen and deleted is known by the name of each package, so it goes along.
    let (known, mut new) = (read_in(&own, "state.json"), read_in(&next, "state.json"));
    if new["version"] != 1 {
        new = json!({ "version": 1, "items": {}, "sites": {}, "running": false });
    }
    new["seen"] = known["seen"].clone();
    for (mark, files) in known["forgotten"].as_object().into_iter().flatten() {
        new["forgotten"][mark] = files.clone();
    }
    fs::create_dir_all(&next).map_err(why)?;
    crate::safe::write(&next.join("state.json"), new.to_string().as_bytes(), 0o600).map_err(why)?;
    match before {
        Some(serial) => fs::rename(&own, folder_of(&serial)).map_err(why)?,
        // The power went between the two steps, and nothing is known here yet.
        None if own.exists() => {
            let _ = fs::remove_file(own.join("state.json"));
            fs::remove_dir(&own).map_err(why)?;
        }
        None => {}
    }
    fs::rename(&next, &own).map_err(why)
}

/// Whether everything from this Windows is here.
pub fn is_done(serial: &str) -> bool {
    [folder(), folder_of(serial)].iter().map(|folder| read_in(folder, "kept.json")).any(|note| note["partition"]["serial"] == serial && note["complete"] == true)
}

/// This folder, and those that wait.
pub fn folders() -> Vec<PathBuf> {
    let all = fs::read_dir(folder().parent().unwrap_or(Path::new("/"))).into_iter().flatten().flatten();
    let mut others: Vec<PathBuf> = all.filter(|entry| entry.file_name().to_string_lossy().starts_with("move-")).map(|entry| entry.path()).collect();
    others.sort();
    std::iter::once(folder()).chain(others).collect()
}

/// Windows itself, not files of a person. Everything else is asked about. The keeper has the same list,
/// and asks about nothing that is not asked about here.
const SYSTEM: [&str; 21] = [
    "windows", "$recycle.bin", "$winreagent", "$windows.~bt", "$windows.~ws", "$getcurrent", "$sysreset", "system volume information", "recovery",
    "perflogs", "config.msi", "msocache", "boot", "bootmgr", "bootnxt", "bootsect.bak", "pagefile.sys", "hiberfil.sys", "swapfile.sys",
    "dumpstack.log", "dumpstack.log.tmp",
];
/// The folder of the installer that makes the whole move undoable.
const UNDO: &str = "Universal OS Undo";
const NO_PEOPLE: [&str; 4] = ["all users", "default", "default user", "defaultuser0"];

/// Folders of programs. One line for each is enough, but nothing in them goes unsaid.
const PROGRAMS: [&str; 3] = ["program files", "program files (x86)", "programdata"];

const UNDECIDED: &str = "No decision has been made about this item yet";
const REST: &str = "It contains programs and their data. What you chose is transferred, and the rest is erased together with Windows";
const ONLINE: &str = "Only Windows can open it. It may be stored only on the internet. In Windows, please right-click it and select “Always keep on this device”. Then start the transfer here again";
const LINK: &str = "It is only a link to another place, and links are not followed. Please copy what you need to your home folder";
const LINKED: &str = "It is only a link to another place. Links are not transferred";
const SPECIAL: &str = "Windows stores it in a special format that cannot be read here. Please copy it to another folder in Windows. Then start the transfer here again";
const UNKNOWN_LINK: &str = "It is a link, and it is not known whether the contents behind it are transferred. Please copy what you need to your home folder";
const TWIN: &str = "Another item in the same location has the same name with different capital letters, and only one of them was transferred. Please rename this one in Windows. Then start the transfer here again";
const NAME: &str = "Its name contains characters that cannot be used here. Please rename it in Windows. Then start the transfer here again";
const KIND: &str = "This type of item cannot be transferred";
const BOTH: &str = "It was changed in Windows as well as in this system. The version of this system was kept";
const AWAY: &str = "The old Windows drive is not available";
const GONE: &str = "It is no longer on the Windows drive";
const NO_PLACE: &str = "It does not have a place in the new system yet";

fn is_of_system(parts: &[String], path: &Path) -> bool {
    let small = small(parts);
    match small.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [name] => SYSTEM.contains(&name) && !junction::is_shown(name, path) || parts[0] == super::package::FOLDER || parts[0] == UNDO,
        ["users", name] => NO_PEOPLE.contains(&name),
        _ => false,
    }
}

/// Windows writes these files into the folders of people.
fn is_file_of_system(parts: &[String]) -> bool {
    let small = small(parts);
    match small.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["users", name] => name == "desktop.ini",
        ["users", _, name] => name == "desktop.ini" || name.starts_with("ntuser."),
        _ => false,
    }
}

fn is_of_programs(parts: &[String]) -> bool {
    let small: Vec<String> = parts.iter().map(|part| part.to_lowercase()).collect();
    match small.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [name] => PROGRAMS.contains(&name),
        ["users", _, name] => name == "appdata",
        _ => false,
    }
}

/// How ntfs-3g shows what it does not know: as a link that leads to these words.
const UNKNOWN_KIND: &str = "unsupported reparse";

/// The Store of Windows makes such names, so that a program starts by its name. There is nothing in them.
fn is_start_name(path: &Path) -> bool {
    fs::read_link(path).is_ok_and(|to| to.to_string_lossy().to_lowercase().starts_with("unsupported reparse tag 0x8000001b"))
}

/// The files of OneDrive and others like it have tags of one kind.
fn why_unknown(path: &Path) -> &'static str {
    let to = fs::read_link(path).map(|to| to.to_string_lossy().to_lowercase()).unwrap_or_default();
    let is_special = to.strip_prefix("unsupported reparse tag 0x").is_some_and(|tag| !(tag.starts_with("9000") && tag.ends_with("01a")));
    if is_special { SPECIAL } else { ONLINE }
}

/// Windows has ways to keep a file that are unknown here: only on the internet, or packed by itself.
/// Such a file looks like a link that leads nowhere, or like one that has a size and no content.
fn is_unknown(path: &Path, about: &fs::Metadata) -> bool {
    if about.is_symlink() {
        fs::read_link(path).map_or(true, |to| to.to_string_lossy().starts_with(UNKNOWN_KIND))
    } else {
        about.is_file() && about.len() > 4096 && about.blocks() == 0
    }
}

/// What is in a folder.
fn list(folder: &Path) -> std::io::Result<Vec<fs::DirEntry>> {
    #[cfg(test)]
    tests::broken(folder)?;
    fs::read_dir(folder)?.collect()
}

/// What is at a place, without following a link.
fn look_at(path: &Path) -> std::io::Result<fs::Metadata> {
    #[cfg(test)]
    tests::broken(path)?;
    path.symlink_metadata()
}

fn is_gone(error: &std::io::Error) -> bool {
    matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory)
}

/// Why something that is there does not come along.
fn unread(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::PermissionDenied { "It cannot be read. Access to it was refused".into() } else { why(error) }
}

/// Whether there is a file in a folder, or something else that would be lost with it. Empty folders are
/// no loss.
fn has_something(path: &Path, links: &Links) -> bool {
    let mut open = vec![path.to_owned()];
    while let Some(path) = open.pop() {
        let Ok(entries) = list(&path) else { return true };
        for path in entries.iter().map(fs::DirEntry::path) {
            match look_at(&path) {
                Ok(about) if about.is_dir() => open.push(path),
                Ok(about) if about.is_symlink() && (is_start_name(&path) || links.is_fine(&path)) => {}
                _ => return true,
            }
        }
    }
    false
}

/// What is at a path of Windows.
#[derive(Default)]
struct There {
    /// The one with exactly this name comes first. Another one only differs in capital letters.
    found: Vec<PathBuf>,
    /// At the path or on the way to it, and leading somewhere else.
    links: Vec<PathBuf>,
    /// At the path or on the way to it, and why it cannot be opened.
    closed: Vec<(PathBuf, String)>,
}

/// Windows does not care about capital letters, but its disk can hold names that differ only in them.
fn find_all(root: &Path, parts: &[String]) -> There {
    let mut there = There { found: vec![root.to_owned()], ..There::default() };
    for part in parts {
        let wanted = part.to_lowercase();
        for folder in std::mem::take(&mut there.found) {
            let entries = match list(&folder) {
                Ok(entries) => entries,
                Err(error) if is_gone(&error) => continue,
                Err(error) => { there.closed.push((folder, unread(error))); continue }
            };
            let mut same: Vec<_> = entries.iter().filter(|entry| entry.file_name().to_string_lossy().to_lowercase() == wanted).collect();
            same.sort_by_key(|entry| (entry.file_name().to_str() != Some(part), entry.file_name()));
            for path in same.into_iter().map(fs::DirEntry::path) {
                match look_at(&path) {
                    Ok(about) if is_unknown(&path, &about) && !is_start_name(&path) => {
                        let why = why_unknown(&path);
                        there.closed.push((path, why.into()));
                    }
                    Ok(about) if about.is_symlink() => there.links.push(path),
                    Ok(_) => there.found.push(path),
                    Err(error) => there.closed.push((path, unread(error))),
                }
            }
        }
    }
    there
}

/// Finds "Users\Name\Videos" below a folder. Links are not followed. Nothing is only found when it is
/// really not there. What is there and cannot be opened is an error, with the reason for the person.
pub fn find_in(root: &Path, parts: &[String]) -> Answer<Option<PathBuf>> {
    let there = find_all(root, parts);
    match (there.found.into_iter().next(), there.closed.into_iter().next(), there.links.is_empty()) {
        (Some(found), ..) => Ok(Some(found)),
        (_, Some((_, reason)), _) => Err(reason),
        (_, _, false) => Err(LINK.into()),
        _ => Ok(None),
    }
}

/// Tells which links of Windows are no loss: they lead to something that has an answer or a line of
/// its own, to another drive, or to nothing. The keeper has the same rule before Windows goes.
struct Links<'a> {
    root: &'a Path,
    drive: char,
    /// The places with an answer or a line of their own, in small letters.
    places: Vec<Vec<String>>,
}

impl<'a> Links<'a> {
    fn new(root: &'a Path, package: &Package) -> Self {
        let named = package.files.iter().filter_map(|kept| windows_parts(&kept.from)).filter(|(drive, _)| *drive == package.drive);
        let mut places: Vec<Vec<String>> = named.map(|(_, parts)| small(&parts)).collect();
        // What nobody has decided about gets a line in the list of what is left.
        let inside = |folder: &Path| {
            let all = list(folder).unwrap_or_default().into_iter().map(|entry| (entry.path(), entry.file_name().to_string_lossy().to_lowercase()));
            all.filter(|(path, _)| look_at(path).is_ok_and(|about| !about.is_symlink() || is_unknown(path, &about))).collect::<Vec<_>>()
        };
        for (path, top) in inside(root) {
            if top != "users" {
                let is_asked = !PROGRAMS[..2].contains(&top.as_str()) && top != "documents and settings";
                places.extend((is_asked && !is_of_system(&[path.file_name().unwrap_or_default().to_string_lossy().into_owned()], &path)).then(|| vec![top]));
                continue;
            }
            for (home, person) in inside(&path).into_iter().filter(|(_, person)| !NO_PEOPLE.contains(&person.as_str())) {
                if !home.is_dir() {
                    places.extend((person != "desktop.ini").then(|| vec![top.clone(), person]));
                    continue;
                }
                let items = inside(&home).into_iter().map(|(path, name)| (path, vec![top.clone(), person.clone(), name]));
                places.extend(items.filter(|(path, parts)| if path.is_dir() { !is_empty(path) } else { !is_file_of_system(parts) }).map(|(_, parts)| parts));
            }
        }
        Links { root, drive: package.drive, places }
    }

    /// The path below the drive, as the keeper writes it.
    fn below(&self, place: &Path) -> Vec<String> {
        place.strip_prefix(self.root).unwrap_or(place).components().map(|name| name.as_os_str().to_string_lossy().to_lowercase()).collect()
    }

    fn is_fine(&self, link: &Path) -> bool {
        let mut names = match self.target(link) {
            Target::Here(names) => names,
            Target::Away => return true,
            Target::Unknown => return false,
        };
        // A link can lead to a place behind another one.
        for _ in 0..8 {
            if names.is_empty() || self.places.iter().any(|place| names.starts_with(place) || place.starts_with(&names)) {
                return true;
            }
            let there = find_all(self.root, &names);
            match (&there.found[..], &there.links[..], &there.closed[..]) {
                ([], [], []) => return true,
                ([place], [], []) => return is_empty(place),
                ([], [next], []) => {
                    let rest = names.split_off(self.below(next).len().min(names.len()));
                    names = match self.target(next) {
                        Target::Here(names) => names,
                        Target::Away => return true,
                        Target::Unknown => return false,
                    };
                    names.extend(rest);
                }
                _ => return false,
            }
        }
        false
    }

    /// Where a link leads, as ntfs-3g shows it.
    fn target(&self, link: &Path) -> Target {
        let Some(to) = fs::read_link(link).ok().filter(|to| !to.to_string_lossy().starts_with(UNKNOWN_KIND)) else { return Target::Unknown };
        let (mut names, rest) = match to.strip_prefix(self.root) {
            Ok(rest) => (Vec::new(), rest),
            Err(_) if to.is_absolute() => {
                return match junction::target(link) {
                    Some((letter, names)) if self.drive.eq_ignore_ascii_case(&letter) => Target::Here(names),
                    Some(_) => Target::Away,
                    None => Target::Unknown,
                };
            }
            Err(_) => (link.parent().map(|folder| self.below(folder)).unwrap_or_default(), to.as_path()),
        };
        for part in rest.components() {
            match part {
                Component::Normal(name) => match name.to_str() {
                    Some(name) => names.push(name.to_lowercase()),
                    None => return Target::Unknown,
                },
                Component::ParentDir if names.pop().is_some() => {}
                Component::CurDir => {}
                _ => return Target::Unknown,
            }
        }
        // What is not on this drive has a name like ".NTFS-3G/d:/Folder".
        if names.first().is_some_and(|name| name == ".ntfs-3g") {
            return match names.get(1).and_then(|name| name.strip_suffix(':')) {
                Some(letter) if letter.eq_ignore_ascii_case(&self.drive.to_string()) => Target::Here(names.split_off(2)),
                Some(letter) if letter.len() == 1 => Target::Away,
                _ => Target::Unknown,
            };
        }
        Target::Here(names)
    }
}

/// Where a link leads.
enum Target {
    /// To this path of the same drive, in small letters.
    Here(Vec<String>),
    /// To another drive, which stays.
    Away,
    Unknown,
}

fn is_empty(folder: &Path) -> bool {
    list(folder).is_ok_and(|inside| inside.is_empty())
}

/// The place where the partition with this number is open. Windows shows the last 8 letters of it.
fn place_of(serial: &str, names: &[(String, PathBuf)], mounts: &str) -> Option<PathBuf> {
    // NTFS writes 16 digits, and exFAT 8 with a line between them.
    let is_it = |name: &str| {
        let digits = name.replace('-', "").to_ascii_uppercase();
        serial.len() == 8 && [8, 16].contains(&digits.len()) && digits.ends_with(serial)
    };
    let device = names.iter().find(|(name, _)| is_it(name)).map(|(_, device)| device)?;
    mounts.lines().find_map(|line| {
        let (before, after) = line.split_once(" - ")?;
        let is_it = after.split(' ').nth(1).map(Path::new) == Some(device);
        is_it.then(|| super::package::places(&format!("{before} - {after}")).pop())?
    })
}

#[cfg(test)]
thread_local! {
    /// The old partition of one test.
    pub static OLD: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    /// Its other drives.
    pub static OTHERS: std::cell::RefCell<Vec<PathBuf>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// The number of each partition, and its device.
fn numbers() -> Vec<(String, PathBuf)> {
    let all = fs::read_dir("/dev/disk/by-uuid").into_iter().flatten().flatten();
    all.filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.path().canonicalize().ok()?))).collect()
}

/// The old partition, if it is open right now.
pub fn old_partition(package: &Package) -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(old) = OLD.take() {
        OLD.set(Some(old.clone()));
        return Some(old);
    }
    let mounts = fs::read_to_string("/proc/self/mountinfo").unwrap_or_default();
    let open = super::package::places(&mounts);
    place_of(&package.serial, &numbers(), &mounts).or_else(|| Some(old_place()).filter(|place| open.contains(place)))
}

/// Something of the old computer that is not in the package, on whatever drive it still is. The error
/// is for the person.
pub fn on_old_drives(package: &Package, from: &str) -> Answer<PathBuf> {
    let (drive, parts) = windows_parts(from).filter(|(_, parts)| !parts.is_empty()).ok_or("This part of the package cannot be used")?;
    let old = old_partition(package);
    if drive == package.drive {
        return find_in(&old.ok_or(AWAY)?, &parts)?.ok_or_else(|| GONE.into());
    }
    let mounts = fs::read_to_string("/proc/self/mountinfo").unwrap_or_default();
    let others = super::package::places(&mounts).into_iter().filter(|place| place != Path::new("/") && Some(place) != old.as_ref());
    // The system has places too that only root can look into.
    let others = others.filter(|place| fs::read_dir(place).is_ok());
    #[cfg(test)]
    let others = others.chain(OTHERS.with_borrow(Clone::clone));
    let others: Vec<PathBuf> = match package.letters.iter().find(|(_, letter)| letter.starts_with(drive)) {
        // Two drives can have the same folder, and the number says which of them is meant.
        Some((serial, _)) => place_of(serial, &numbers(), &mounts).into_iter().collect(),
        None => others.collect(),
    };
    let mut reason = format!("It is on drive {drive} of the old computer, and no connected drive contains it. Please connect this drive. Then select “Start” or “Check for Files Again”");
    for place in others {
        match find_in(&place, &parts) {
            Ok(Some(found)) => return Ok(found),
            Ok(None) => {}
            Err(why) => reason = why,
        }
    }
    Err(reason)
}

/// Files and empty folders below a folder, and what cannot come along.
#[derive(Default)]
pub struct Found {
    pub files: Vec<PathBuf>,
    pub empty: Vec<PathBuf>,
    pub not: Vec<(PathBuf, String)>,
    /// They lead to other places, and nobody follows them.
    pub links: Vec<PathBuf>,
}

/// Windows itself puts these links into the folders of a person, for old programs. One that is no loss
/// is not worth a word.
const OLD_NAMES: [&str; 17] = [
    "documents and settings",
    "application data", "cookies", "history", "local settings", "my documents", "my music", "my pictures", "my videos", "nethood", "printhood",
    "recent", "sendto", "start menu", "templates", "temporary internet files", "content.ie5",
];

pub fn is_old_name(path: &Path) -> bool {
    path.file_name().is_some_and(|name| OLD_NAMES.contains(&name.to_string_lossy().to_lowercase().as_str()))
}

/// Paths below a folder, each in small letters. What has an entry of its own is not part of the
/// folder around it: the longest path that has an entry decides.
pub type Inner = HashSet<Vec<String>>;

fn small(parts: &[String]) -> Vec<String> {
    parts.iter().map(|part| part.to_lowercase()).collect()
}

fn inner_of(package: &Package, drive: char, outer: &[String]) -> Inner {
    let below = package.files.iter().filter_map(|kept| windows_parts(&kept.from)).filter(|(other, parts)| *other == drive && parts.len() > outer.len() && is_in(parts, outer));
    below.map(|(_, parts)| small(&parts[outer.len()..])).collect()
}

pub fn gather(start: &Path, inner: &Inner) -> Found {
    gather_without(start, inner, &|_| false)
}

/// The same without some folders and files, about which nothing is said.
pub fn gather_without(start: &Path, inner: &Inner, is_out: &dyn Fn(&Path) -> bool) -> Found {
    let is_own = |path: &Path| {
        let rest = path.strip_prefix(start).unwrap_or(Path::new(""));
        !inner.is_empty() && inner.contains(&rest.components().map(|part| part.as_os_str().to_string_lossy().to_lowercase()).collect::<Vec<_>>())
    };
    let mut found = Found::default();
    let mut open = vec![start.to_owned()];
    while let Some(path) = open.pop() {
        let about = match look_at(&path) {
            Ok(about) => about,
            Err(error) => { found.not.push((path, unread(error))); continue }
        };
        if is_unknown(&path, &about) {
            if !is_start_name(&path) {
                let why = why_unknown(&path);
                found.not.push((path, why.into()));
            }
        } else if about.is_file() {
            found.files.push(path);
        } else if about.is_dir() {
            match list(&path) {
                Ok(entries) if entries.is_empty() => found.empty.push(path),
                Ok(entries) => open.extend(entries.iter().map(fs::DirEntry::path).filter(|path| !is_own(path) && !is_out(path))),
                Err(error) => found.not.push((path, unread(error))),
            }
        } else if about.is_symlink() {
            found.links.push(path);
        } else {
            found.not.push((path, KIND.into()));
        }
    }
    found.files.sort();
    found
}

fn windows_name(drive: char, parts: &[String]) -> String {
    format!("{drive}:\\{}", parts.join("\\"))
}

/// What is on the old partition and nobody decided about: a film in a folder that no list knew.
/// `others` are paths that have a reason of their own. Links that are no loss are only named.
fn undecided(links: &Links, decided: &[Vec<String>], others: &[(Vec<String>, String)], fine: &mut Vec<String>) -> Vec<(String, String)> {
    let mut found = Vec::new();
    let mut open: Vec<(PathBuf, Vec<String>)> = vec![(links.root.to_owned(), Vec::new())];
    while let Some((folder, parts)) = open.pop() {
        let entries = match list(&folder) {
            Ok(entries) => entries,
            Err(error) => {
                found.push((windows_name(links.drive, &parts), unread(error)));
                continue;
            }
        };
        for entry in entries {
            let (path, name) = (entry.path(), entry.file_name());
            let inner: Vec<String> = parts.iter().cloned().chain([name.to_string_lossy().into_owned()]).collect();
            if is_of_system(&inner, &path) || decided.iter().any(|one| is_in(&inner, one)) {
                continue;
            }
            let mut say = |reason: &str| found.push((windows_name(links.drive, &inner), reason.to_owned()));
            let about = match look_at(&path) {
                Ok(about) => about,
                Err(error) => { say(&unread(error)); continue }
            };
            if is_unknown(&path, &about) {
                if !is_start_name(&path) {
                    say(why_unknown(&path));
                }
            } else if about.is_symlink() {
                if !links.is_fine(&path) {
                    say(UNKNOWN_LINK);
                } else if !is_old_name(&path) {
                    fine.push(windows_name(links.drive, &inner));
                }
            } else if name.to_str().is_none_or(|name| name.contains('\\')) {
                say(NAME);
            } else if !about.is_dir() {
                if !is_file_of_system(&inner) {
                    say(others.iter().find(|(other, _)| is_in(&inner, other)).map_or(UNDECIDED, |(_, reason)| reason));
                }
            } else if is_of_programs(&inner) {
                if has_something(&path, links) {
                    say(REST);
                }
            } else if let Some((_, reason)) = others.iter().find(|(other, _)| is_in(&inner, other)) {
                if has_something(&path, links) {
                    say(reason);
                }
            } else if parts.is_empty() && inner[0].eq_ignore_ascii_case("users") || parts.len() == 1 && parts[0].eq_ignore_ascii_case("users")
                || decided.iter().chain(others.iter().map(|(other, _)| other)).any(|one| is_in(one, &inner)) {
                open.push((path, inner));
            } else if has_something(&path, links) {
                say(UNDECIDED);
            }
        }
    }
    found.sort();
    found
}

/// What differs from something that was left out only in its capital letters. The answer was not about
/// that one. The keeper has the same rule.
fn twins(links: &Links, parts: &[String]) -> Vec<(String, String)> {
    let exact = links.root.join(parts.iter().collect::<PathBuf>());
    if look_at(&exact).is_err_and(|error| is_gone(&error)) {
        return Vec::new();
    }
    let There { found, links: leading, closed } = find_all(links.root, parts);
    let found = found.into_iter().filter(|path| *path != exact && has_something(path, links)).chain(leading.into_iter().filter(|link| !links.is_fine(link)));
    let all = found.map(|path| (path, UNDECIDED.to_owned())).chain(closed).filter(|(path, _)| !exact.starts_with(path));
    all.map(|(path, reason)| (windows_name(links.drive, &full(&[], path.strip_prefix(links.root).unwrap_or(&path))), reason)).collect()
}

/// What was written down before. An unfinished last line is left out.
fn read_list(text: &str) -> HashMap<String, String> {
    let whole = text.rfind('\n').map_or("", |end| &text[..end]);
    whole.lines().filter_map(|line| Some((line.get(66..)?.to_owned(), line.get(..64)?.to_owned()))).collect()
}

struct Move<'a> {
    home: &'a Path,
    folder: &'a Path,
    old: Option<PathBuf>,
    /// Programs, or parts of them, that are not in place yet, and why. Their data may be nowhere else.
    waiting: Vec<(String, String)>,
    /// The state of each program, for the last question before Windows goes.
    programs: Value,
    /// Links in the data of programs, which stayed behind.
    links: Vec<String>,
    /// Where the programs have the same files.
    copies: Copies,
}

/// The checksums of what came, by the place below the home folder.
pub fn listed(folder: &Path) -> super::package::Sums {
    let text = fs::read_to_string(folder.join("kept.sha256")).unwrap_or_default();
    read_list(&text).into_iter().map(|(name, sum)| (name.into(), sum)).collect()
}

/// The time of the last change. NTFS counts in steps of 100 nanoseconds.
fn time(about: &fs::Metadata) -> (i64, i64) {
    (about.mtime(), about.mtime_nsec() / 100)
}

/// Where an entry is in the package: at a place of its own, or in the folder around it.
fn in_package(package: &Package, kept: &Kept, parts: &[String]) -> Option<PathBuf> {
    let there = |path: PathBuf| path.symlink_metadata().is_ok().then_some(path);
    if let Some(inside) = &kept.inside {
        return there(package.root.join(inside));
    }
    let around = package.files.iter().filter_map(|outer| Some((outer.inside.as_ref()?, windows_parts(&outer.from)?))).filter(|(_, (drive, outer))| *drive == package.drive && outer.len() < parts.len() && is_in(parts, outer));
    let (inside, (_, outer)) = around.max_by_key(|(_, (_, outer))| outer.len())?;
    find_in(&package.root.join(inside), &parts[outer.len()..]).ok()?
}

/// The path in Windows of something below an entry.
fn full(parts: &[String], rest: &Path) -> Vec<String> {
    parts.iter().cloned().chain(rest.components().map(|part| part.as_os_str().to_string_lossy().into_owned())).collect()
}

struct Brought {
    size: u64,
    /// Its checksum, when it came just now.
    sum: Option<String>,
    /// Why it is not certain that this is all.
    open: Option<String>,
}

/// Where a kept file can come from.
#[derive(Default)]
struct Origin {
    packed: Option<PathBuf>,
    old: Option<PathBuf>,
}

impl Origin {
    /// Brings the file to its place, if it is not there yet.
    fn bring(&self, package: &Package, sums: &super::package::Sums, target: &Path, known: Option<&String>, windows: Windows, on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<Brought> {
        let about = |path: &Option<PathBuf>| path.as_ref().map(|path| look_at(path).map_err(unread)).transpose();
        let (packed, old) = (about(&self.packed)?, about(&self.old)?);
        let sum_in_package = self.packed.as_ref().and_then(|path| sums.get(path.strip_prefix(&package.root).unwrap_or(path)));
        let sum_of = |path: &Path| open_plain(path).and_then(|file| super::package::sum_of(file, |_| ())).map_err(unread);
        // Windows can have changed the file after the package was made. Then the drive has the right one.
        let (newer, open) = match (&packed, &old, &self.old) {
            (Some(packed), Some(old), Some(path)) if packed.len() != old.len() || time(packed) != time(old) => match sum_of(path) {
                Ok(sum) => (Some(sum).filter(|sum| Some(sum) != sum_in_package), None),
                // The one from the package is better than none, but nobody knows whether it is the same.
                Err(reason) => (None, Some(reason)),
            },
            _ => (None, None),
        };
        let there = target.symlink_metadata().ok().filter(|there| there.is_file());
        let from = old.or(packed).ok_or(GONE)?;
        if let (Some(known), Some(there)) = (known, &there) {
            // One that is newer was changed by the person after it came, and stays as it is. The keeper
            // has the same rule.
            let is_newer = there.len() > 0 && time(there) > time(&from);
            // Without a package, only the file on the drive can say whether Windows changed it as well.
            let in_windows = match (&self.packed, &self.old) {
                (None, Some(path)) if is_newer => Some(sum_of(path)?),
                _ => newer.clone(),
            };
            if is_newer && in_windows.is_some_and(|sum| sum != *known) {
                return Err(BOTH.into());
            }
            if is_newer || there.len() == from.len() && (time(there) == time(&from) || newer.is_none() && sum_in_package == Some(known)) {
                return Ok(Brought { size: from.len(), sum: None, open });
            }
        }
        // What came with the package has a checksum from Windows.
        let mut result = Err(GONE.to_owned());
        if let Some(path) = self.packed.as_ref().filter(|_| newer.is_none()) {
            let wanted = sum_in_package.ok_or_else(|| format!("This file does not belong to the package: {}", path.strip_prefix(&package.root).unwrap_or(path).display()));
            result = wanted.and_then(|sum| place::put_file(path, target, Some(sum), windows, on_bytes));
        }
        let is_final = |reason: &String| reason == place::STOPPED || place::is_full(reason);
        // The one in the package is damaged, or there is none.
        if let Some(path) = self.old.as_ref().filter(|_| result.as_ref().is_err_and(|reason| !is_final(reason))) {
            result = place::put_file(path, target, None, windows, on_bytes);
        }
        result.map(|(sum, _)| Brought { size: from.len(), sum: Some(sum), open })
    }
}

/// Copies all that was kept, and writes down how far it is. Called again, it goes on.
fn run(package: &Package, places: &Move, now: &str, tell: &mut dyn FnMut(&Value) -> bool) -> Answer<Value> {
    fs::create_dir_all(places.folder).map_err(why)?;
    let (note, list) = (places.folder.join("kept.json"), places.folder.join("kept.sha256"));
    let before: Value = fs::read_to_string(&note).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    let same = before["partition"]["serial"] == package.serial.as_str();
    let mut given: Vec<Value> = before["given"].as_array().filter(|_| same).cloned().unwrap_or_default();
    // Another package can keep what the person has given up before it was made.
    let mark = package.mark();
    if before["package"] != mark.as_str() {
        let small = |from: &str| windows_parts(from).map(|(drive, parts)| (drive, small(&parts)));
        let kept: HashSet<_> = package.files.iter().filter(|kept| kept.keep).filter_map(|kept| small(&kept.from)).collect();
        given.retain(|from| !from.as_str().and_then(small).is_some_and(|from| kept.contains(&from)));
    }
    let is_given = |from: &str| given.iter().any(|one| one.as_str() == Some(from));
    let text = if same { fs::read_to_string(&list).unwrap_or_default() } else { String::new() };
    let known = read_list(&text);
    // The rest of a line that a power cut has left would spoil the next one.
    let clean = text.rfind('\n').map_or("", |end| &text[..=end]);
    crate::safe::write(&list, clean.as_bytes(), 0o600).map_err(why)?;
    let mut out = OpenOptions::new().append(true).mode(0o600).open(&list).map_err(why)?;

    // Until the end of this round, the last one counts for nothing.
    close(places.folder)?;
    let sums = if package.files.iter().any(|kept| kept.inside.is_some()) { package.sums()? } else { Default::default() };

    let (mut paths, mut left): (Vec<Value>, Vec<(String, String)>) = (Vec::new(), Vec::new());
    let mut decided: Vec<Vec<String>> = Vec::new();
    let (mut is_stopped, mut is_all) = (false, true);
    let mut long = HashSet::new();
    let mut fine = places.links.clone();
    let links = places.old.as_ref().map(|old| Links::new(old, package));
    for kept in &package.files {
        let Some((drive, parts)) = windows_parts(&kept.from).filter(|(drive, _)| *drive == package.drive) else { continue };
        decided.push(parts.clone());
        if !kept.keep {
            let others = links.iter().flat_map(|links| twins(links, &parts));
            left.extend(others.filter(|(from, _)| !is_given(from) && !package.files.iter().any(|one| one.from == *from)));
            continue;
        }
        if is_given(&kept.from) {
            continue;
        }
        let Some(to) = &kept.to else {
            left.push((kept.from.clone(), NO_PLACE.into()));
            continue;
        };
        let inner = inner_of(package, drive, &parts);
        let packed = in_package(package, kept, &parts);
        let mut entry = json!({ "from": windows_name(drive, &parts), "to": format!("~/{}", long_name::fit_path(to).display()), "files": 0, "bytes": 0, "moved": false });

        // What the old drive has at this path. Each thing that keeps it from being seen is named by its
        // own path, which can be a folder around the entry.
        let there = links.as_ref().map(|links| find_all(links.root, &parts)).unwrap_or_default();
        let on_drive = |path: &Path| {
            let below = path.strip_prefix(places.old.as_deref().unwrap_or(Path::new(""))).unwrap_or(path);
            windows_name(drive, &below.components().map(|part| part.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>())
        };
        let mut open: Vec<(String, String)> = there.closed.iter().map(|(path, reason)| (on_drive(path), reason.clone())).collect();
        open.extend(there.found.iter().skip(1).map(|path| (on_drive(path), TWIN.to_owned())));
        for link in &there.links {
            if links.as_ref().is_some_and(|links| links.is_fine(link)) { fine.push(on_drive(link)) } else { open.push((on_drive(link), UNKNOWN_LINK.to_owned())) }
        }
        let is_seen = !there.links.is_empty() || !there.closed.is_empty();
        open.retain(|(name, _)| !is_given(name));
        let is_open = !open.is_empty();
        left.append(&mut open);
        let old = there.found.into_iter().next();

        if packed.is_none() && old.is_none() {
            // Windows had nothing to pack when all that is in this folder has an entry of its own.
            let is_hollow = kept.inside.is_some() && !inner.is_empty();
            if !is_hollow && !is_seen {
                left.push((kept.from.clone(), if places.old.is_some() { GONE } else { AWAY }.into()));
            }
            let is_moved = is_hollow || is_seen && !is_open;
            entry["moved"] = is_moved.into();
            is_all &= is_moved;
            paths.push(entry);
            continue;
        }

        // The package can be older than the drive, and leave out what can be downloaded again. All that
        // is on the drive comes along, because the keeper looks for all of it.
        let rest_of = |start: &Path, path: &Path| path.strip_prefix(start).unwrap_or(Path::new("")).to_owned();
        let mut missing: Vec<(PathBuf, String)> = Vec::new();
        let mut empty: Vec<PathBuf> = Vec::new();
        let mut files: BTreeMap<PathBuf, Origin> = BTreeMap::new();
        if let Some(start) = &packed {
            let found = gather(start, &inner);
            files.extend(found.files.into_iter().map(|path| (rest_of(start, &path), Origin { packed: Some(path), old: None })));
            empty.extend(found.empty.iter().map(|path| rest_of(start, path)));
            missing.extend(found.not.into_iter().map(|(path, reason)| (rest_of(start, &path), reason)));
        }
        if let Some(start) = &old {
            let found = gather(start, &inner);
            for path in found.files {
                let rest = rest_of(start, &path);
                files.entry(rest).or_default().old = Some(path);
            }
            empty.extend(found.empty.iter().map(|path| rest_of(start, path)));
            missing.extend(found.not.into_iter().map(|(path, reason)| (rest_of(start, &path), reason)));
            for link in &found.links {
                if !links.as_ref().is_some_and(|links| links.is_fine(link)) {
                    missing.push((rest_of(start, link), UNKNOWN_LINK.into()));
                } else if !is_old_name(link) {
                    fine.push(windows_name(drive, &full(&parts, &rest_of(start, link))));
                }
            }
        }
        let (mut count, mut bytes) = (0u64, 0u64);
        let base = place::below(places.home, to);
        for (rest, from) in files {
            if is_stopped {
                break;
            }
            if rest.to_str().is_none_or(|rest| rest.contains(['\\', '\n'])) {
                missing.push((rest, NAME.into()));
                continue;
            }
            let relative = if rest.as_os_str().is_empty() { to.clone() } else { to.join(&rest) };
            let target = base.clone().and_then(|_| place::below(places.home, &relative));
            let done = target.and_then(|target| {
                long.extend(place::long_names([relative.as_path()]));
                let short = long_name::fit_path(&relative);
                let name = short.to_str().ok_or(NAME)?;
                let mut on_bytes = |size: u64| tell(&json!({ "file": name, "bytes": size }));
                let brought = from.bring(package, &sums, &target, known.get(name), Windows { path: &windows_name(drive, &full(&parts, &rest)), copies: &places.copies }, &mut on_bytes)?;
                // The line comes last, when the copy is on the disk and right.
                if let Some(sum) = &brought.sum {
                    writeln!(out, "{sum}  {name}").and_then(|()| out.sync_data()).map_err(why)?;
                }
                Ok(brought)
            });
            match done {
                Ok(brought) => {
                    count += 1;
                    bytes += brought.size;
                    missing.extend(brought.open.map(|reason| (rest, reason)));
                }
                Err(reason) if reason == place::STOPPED => is_stopped = true,
                Err(reason) => missing.push((rest, reason)),
            }
        }
        for rest in empty {
            let relative = to.join(&rest);
            if let Err(reason) = base.clone().and_then(|_| place::below(places.home, &relative)).and_then(|target| place::make_folder(&target)) {
                missing.push((rest, reason));
            }
        }
        missing.retain(|(rest, _)| !is_given(&windows_name(drive, &full(&parts, rest))));
        // One line for the whole folder says enough when the disk is full.
        if let Some((_, reason)) = missing.iter().find(|(_, reason)| place::is_full(reason)).cloned() {
            missing.retain(|(_, reason)| !place::is_full(reason));
            missing.push((PathBuf::new(), reason));
        }
        let is_moved = missing.is_empty() && !is_stopped && !is_open;
        is_all &= is_moved;
        entry["files"] = count.into();
        entry["bytes"] = bytes.into();
        entry["moved"] = is_moved.into();
        paths.push(entry);
        left.extend(missing.into_iter().map(|(rest, reason)| (windows_name(drive, &full(&parts, &rest)), reason)));
    }
    if let Some(links) = &links {
        let here = |from: &str| windows_parts(from).filter(|(drive, parts)| *drive == package.drive && !parts.is_empty()).map(|(_, parts)| parts);
        let of_program = |program: &super::package::Program| format!("It belongs to {}, which is transferred separately. The original is erased together with Windows", program.name);
        let mut others: Vec<(Vec<String>, String)> = package.known.iter().filter_map(|(from, reason)| Some((here(from)?, (*reason).to_owned()))).collect();
        for program in &package.programs {
            others.extend(program.parts.iter().filter_map(|part| Some((here(&part.from)?, of_program(program)))));
        }
        left.extend(undecided(links, &decided, &others, &mut fine).into_iter().filter(|(from, _)| !is_given(from)));
        for from in package.lost.iter().filter(|from| !is_given(from)) {
            // With an entry, it was looked for on the drive already.
            let Some(parts) = here(from).filter(|parts| package.decides(package.drive, parts).is_none()) else { continue };
            match find_in(links.root, &parts) {
                Ok(None) => {}
                Ok(Some(_)) => left.push((from.clone(), "This item could not be copied in Windows".into())),
                Err(reason) => left.push((from.clone(), reason)),
            }
        }
    }
    left.extend(places.waiting.iter().filter(|(name, _)| !is_given(name)).cloned());
    let is_full = left.iter().any(|(_, reason)| place::is_full(reason));
    // The same folder can be in the way of many entries.
    let mut seen = HashSet::new();
    left.retain(|(from, _)| seen.insert(from.clone()));
    // Without the old partition nobody knows what else is on it.
    let complete = !is_stopped && places.old.is_some() && left.is_empty() && is_all;
    let mut named: Vec<(&str, &str)> = package.known.iter().map(|(from, why)| (from.as_str(), *why)).chain(fine.iter().map(|from| (from.as_str(), LINKED))).collect();
    let mut seen: HashSet<&str> = left.iter().map(|(from, _)| from.as_str()).collect();
    named.retain(|(from, _)| seen.insert(from));
    let known: Vec<Value> = named.into_iter().map(|(from, why)| json!({ "from": from, "why": why })).collect();
    let result = json!({
        "version": 1, "made": now, "package": mark, "partition": { "drive": package.drive.to_string(), "serial": package.serial }, "list": "kept.sha256",
        "paths": paths, "left": left.iter().map(|(from, why)| json!({ "from": from, "why": why })).collect::<Vec<_>>(), "given": given, "known": known, "programs": places.programs, "full": is_full, "shortened": long.len(), "complete": complete,
    });
    crate::safe::write(&note, result.to_string().as_bytes(), 0o600).map_err(why)?;
    Ok(result)
}

/// Takes back that all is there, until somebody has looked again.
fn close(folder: &Path) -> Answer<()> {
    let note = folder.join("kept.json");
    let mut all: Value = fs::read_to_string(&note).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    if all["complete"] != true {
        return Ok(());
    }
    all["complete"] = false.into();
    crate::safe::write(&note, all.to_string().as_bytes(), 0o600).map_err(why)
}

pub fn reopen() -> Answer<()> {
    close(&folder())
}

pub fn move_all(package: &Package, waiting: Vec<(String, String)>, programs: Value, links: Vec<String>, copies: Copies, tell: &mut dyn FnMut(&Value) -> bool) -> Answer<Value> {
    let now = crate::run::run("date", &["--utc", "+%Y-%m-%dT%H:%M:%SZ"], 5)?;
    let (home, folder) = (home(), folder());
    run(package, &Move { home: &home, folder: &folder, old: old_partition(package), waiting, programs, links, copies }, now.trim(), tell)
}

/// How large a part on an old drive is, as far as it can be read.
pub fn size_of(path: &Path) -> u64 {
    gather(path, &Inner::new()).files.iter().filter_map(|path| path.metadata().ok()).map(|about| about.len()).sum()
}

/// The programs are further now. This changes nothing about the files.
pub fn note_programs(programs: Value) -> Answer<()> {
    let mut all = state();
    if all["version"].is_null() || all["programs"] == programs {
        return Ok(());
    }
    all["programs"] = programs;
    crate::safe::write(&folder().join("kept.json"), all.to_string().as_bytes(), 0o600).map_err(why)
}

pub fn state() -> Value {
    let text = fs::read_to_string(folder().join("kept.json")).unwrap_or_default();
    serde_json::from_str(&text).unwrap_or_default()
}

/// The person has looked at something that is left and says that it may go together with Windows.
pub fn give(from: &str) -> Answer<Value> {
    give_in(&folder(), from)
}

fn give_in(folder: &Path, from: &str) -> Answer<Value> {
    // Nobody can say yes to a whole drive that nobody has seen, and the keeper would not accept it.
    if windows_parts(from).is_some_and(|(_, parts)| parts.is_empty()) {
        return Err("The Windows drive cannot be read, so it is not known what would be lost. Windows remains until it can be read".into());
    }
    let text = fs::read_to_string(folder.join("kept.json")).unwrap_or_default();
    let mut all: Value = serde_json::from_str(&text).unwrap_or_default();
    let is_left = all["left"].as_array().is_some_and(|left| left.iter().any(|one| one["from"] == from));
    let Some(given) = all["given"].as_array_mut().filter(|_| is_left) else { return Err("This item is no longer in the list".into()) };
    given.push(from.into());
    if let Some(left) = all["left"].as_array_mut() {
        left.retain(|one| one["from"] != from);
    }
    // The next round looks at everything again, and only it may say that all is there.
    all["complete"] = false.into();
    crate::safe::write(&folder.join("kept.json"), all.to_string().as_bytes(), 0o600).map_err(why)?;
    Ok(all)
}

/// Something is missing after all, so an earlier yes to leave it behind does not count any more.
pub fn take_back(from: &str) -> Answer<()> {
    let mut all = state();
    let Some(given) = all["given"].as_array_mut() else { return Ok(()) };
    given.retain(|one| one != from);
    all["complete"] = false.into();
    crate::safe::write(&folder().join("kept.json"), all.to_string().as_bytes(), 0o600).map_err(why)
}

/// Reads every copy once more, just before the last yes. Files that the person changed or moved
/// since then are named, so that nothing goes away because of an old note.
pub fn look_again(home: &Path, list: &str) -> Vec<String> {
    let is_right = |name: &str, sum: &str| {
        open_plain(&home.join(name)).ok().and_then(|file| super::package::sum_of(file, |_| ()).ok()).as_deref() == Some(sum)
    };
    let mut changed: Vec<String> = read_list(list).into_iter().filter(|(name, sum)| !is_right(name, sum)).map(|(name, _)| name).collect();
    changed.sort();
    changed
}

pub fn changed() -> Vec<String> {
    look_again(&home(), &fs::read_to_string(folder().join("kept.sha256")).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::super::package::tests::Made;
    use super::super::place::tests::long;
    use super::*;
    use std::os::unix::fs::symlink;

    fn go(_: &Value) -> bool {
        true
    }

    thread_local! {
        static BROKEN: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    }

    /// A place that the disk cannot read any more, for one test.
    pub(super) fn broken(path: &Path) -> std::io::Result<()> {
        if BROKEN.with_borrow(|one| one.as_deref() == Some(path)) { Err(std::io::Error::from_raw_os_error(libc::EIO)) } else { Ok(()) }
    }

    /// An old drive with some files, a package with these entries, and what is known after a round.
    struct Round {
        made: Made,
        old: PathBuf,
        list: Value,
    }

    impl Round {
        fn new(name: &str, entries: Value, packed: &[(&str, &str)], files: &[&str]) -> Self {
            let list = json!({ "version": 1, "from": { "drive": "C", "serial": "AABB-CCDD", "user": "C:\\Users\\Sam" }, "files": entries, "programs": [] });
            let made = Made::new(name, &list, packed);
            let old = made.0.join("old");
            fs::create_dir_all(&old).unwrap();
            for path in files {
                fs::create_dir_all(old.join(path).parent().unwrap()).unwrap();
                fs::write(old.join(path), path).unwrap();
            }
            Round { made, old, list }
        }

        fn package(&self) -> Package {
            Package::open(&self.made.package()).unwrap()
        }

        fn run(&self) -> Value {
            let (home, folder) = (self.made.home(), self.made.0.join("note"));
            run(&self.package(), &Move { home: &home, folder: &folder, old: Some(self.old.clone()), waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() }, "now", &mut go).unwrap()
        }

        /// Every file in the home folder, and every empty folder with "/" at its end.
        fn home(&self) -> Vec<String> {
            let home = self.made.home();
            let (mut all, mut open) = (Vec::new(), vec![home.clone()]);
            while let Some(folder) = open.pop() {
                let inside: Vec<PathBuf> = fs::read_dir(&folder).unwrap().map(|entry| entry.unwrap().path()).collect();
                if inside.is_empty() && folder != home {
                    all.push(format!("{}/", folder.strip_prefix(&home).unwrap().display()));
                }
                for path in inside {
                    if path.is_dir() { open.push(path) } else { all.push(path.strip_prefix(&home).unwrap().display().to_string()) }
                }
            }
            all.sort();
            all
        }
    }

    fn names(list: &Value) -> Vec<(&str, &str)> {
        list.as_array().unwrap().iter().map(|one| (one["from"].as_str().unwrap(), one["why"].as_str().unwrap())).collect()
    }

    fn entry(from: &str, keep: bool, to: Option<&str>) -> Value {
        json!({ "from": format!("C:\\{from}"), "keep": keep, "to": to.map(|to| format!("~/{to}")), "place": "stays", "in": null })
    }

    #[test]
    fn the_longest_path_with_an_entry_decides() {
        let entries = json!([
            entry("Users\\Sam\\Videos", true, Some("Videos")), entry("users\\sam\\VIDEOS\\trip", false, None),
            entry("Users\\Sam\\Videos\\Trip\\Best", true, Some("Best")), entry("Users\\Sam\\Videos\\Trip\\Best\\raw.mov", false, None),
            entry("Users\\Sam\\Videos\\Work", true, Some("Work")), entry("Users\\Sam\\Videos\\long.mp4", false, None)
        ]);
        let files = [
            "Users/Sam/Videos/a.mp4", "Users/Sam/Videos/long.mp4", "Users/Sam/Videos/Trip/b.mp4", "Users/Sam/Videos/Trip/Best/c.mp4",
            "Users/Sam/Videos/Trip/Best/raw.mov", "Users/Sam/Videos/Trip 2/d.mp4", "Users/Sam/Videos/Work/e.mp4", "Users/Sam/Videos/In/Trip/f.mp4",
        ];
        let round = Round::new("longest", entries, &[], &files);
        let result = round.run();
        assert_eq!(round.home(), ["Best/c.mp4", "Videos/In/Trip/f.mp4", "Videos/Trip 2/d.mp4", "Videos/a.mp4", "Work/e.mp4"]);
        assert_eq!(names(&result["left"]), []);
        assert_eq!(result["complete"], true);
        let counts: Vec<u64> = result["paths"].as_array().unwrap().iter().filter_map(|path| path["files"].as_u64()).collect();
        assert_eq!(counts, [3, 1, 1]);
        // The list that is compared before the last yes has the same files.
        assert_eq!(fs::read_to_string(round.made.0.join("note/kept.sha256")).unwrap().lines().count(), 5);
        let known = names(&result["known"]);
        for from in ["C:\\users\\sam\\VIDEOS\\trip", "C:\\Users\\Sam\\Videos\\Trip\\Best\\raw.mov", "C:\\Users\\Sam\\Videos\\long.mp4"] {
            assert!(known.contains(&(from, "You chose to leave it out")), "{from}: {known:?}");
        }
    }

    #[test]
    fn the_longest_path_also_decides_in_the_package() {
        let mut outer = entry("Films", true, Some("Films"));
        outer["place"] = "package".into();
        outer["in"] = "files/C/Films".into();
        let packed = [("files/C/Films/a", "a"), ("files/C/Films/Trip/b", "b"), ("files/C/Films/Trip/Best/c", "c"), ("files/C/Films/Trip 2/d", "d")];
        let entries = json!([outer, entry("films\\TRIP", false, None), entry("Films\\Trip\\Best", true, Some("Best"))]);
        let round = Round::new("longest-packed", entries, &packed, &["Films/a", "Films/Trip/b"]);
        let result = round.run();
        assert_eq!(round.home(), ["Best/c", "Films/Trip 2/d", "Films/a"]);
        assert_eq!((names(&result["left"]), &result["complete"]), (vec![], &json!(true)));
    }

    #[test]
    fn a_yes_to_lose_something_ends_when_another_package_keeps_it() {
        let mut round = Round::new("given-before", json!([entry("Work", true, Some("Work"))]), &[], &["Work/a", "Photos/b", "Other/c"]);
        let left = |result: &Value| names(&result["left"]).into_iter().map(|(from, _)| from.to_owned()).collect::<Vec<_>>();
        assert_eq!(left(&round.run()), ["C:\\Other", "C:\\Photos"]);
        for from in ["C:\\Other", "C:\\Photos"] {
            give_in(&round.made.0.join("note"), from).unwrap();
        }
        let result = round.run();
        assert_eq!((left(&result).len(), &result["complete"]), (0, &json!(true)));
        round.list["made"] = "2026-02-02T00:00:00Z".into();
        round.list["files"] = json!([entry("Work", true, Some("Work")), entry("photos", true, Some("Photos"))]);
        fs::write(round.made.package().join("move.json"), round.list.to_string()).unwrap();
        let result = round.run();
        assert_eq!((&result["given"], &result["complete"]), (&json!(["C:\\Other"]), &json!(true)));
        assert_eq!(round.home(), ["Photos/b", "Work/a"]);
    }

    #[test]
    fn a_folder_with_nothing_of_its_own_is_neither_missing_nor_empty() {
        let mut packed = entry("Packed", true, Some("Packed"));
        packed["place"] = "package".into();
        packed["in"] = "files/C/Packed".into();
        let entries = json!([
            entry("Outer", true, Some("Outer")), entry("Outer\\One", false, None), entry("Outer\\In\\Two", true, Some("Two")),
            packed, entry("Packed\\Big", false, None)
        ]);
        let round = Round::new("hollow", entries, &[], &["Outer/One/a", "Outer/In/Two/b", "Packed/Big/c"]);
        let result = round.run();
        assert_eq!(round.home(), ["Two/b"]);
        assert_eq!((names(&result["left"]), &result["complete"]), (vec![], &json!(true)));
    }

    #[test]
    fn an_inner_entry_without_a_place_is_said() {
        let round = Round::new("no-place", json!([entry("Outer", true, Some("Outer")), entry("Outer\\In", true, None)]), &[], &["Outer/a", "Outer/In/b"]);
        let result = round.run();
        assert_eq!(round.home(), ["Outer/a"]);
        assert_eq!(names(&result["left"]), [("C:\\Outer\\In", "It does not have a place in the new system yet")]);
        assert_eq!(result["complete"], false);
    }

    #[test]
    fn what_was_left_out_by_choice_is_not_called_lost() {
        let mut round = Round::new("choice", json!([]), &[], &["Outer/a", "Outer/Out/b", "Outer/c"]);
        round.list["files"] = json!([entry("Outer", true, Some("Outer")), entry("Outer\\Out", false, None)]);
        round.list["left"] = json!([{ "from": "C:\\outer\\out\\b", "why": "could not be read" }, { "from": "C:\\Outer\\c", "why": "can be downloaded again" }]);
        fs::write(round.made.package().join("move.json"), round.list.to_string()).unwrap();
        let result = round.run();
        assert_eq!((names(&result["left"]), &result["complete"]), (vec![], &json!(true)));
        // The folder around it was copied, and this file with it.
        assert_eq!(round.home(), ["Outer/a", "Outer/c"]);
        assert_eq!(names(&result["known"]), [("C:\\Outer\\Out", "You chose to leave it out")]);
    }

    #[test]
    fn the_size_of_a_folder_does_not_count_what_was_left_out() {
        let sized = |mut one: Value, bytes: u64| { one["bytes"] = bytes.into(); one["count"] = 1.into(); one };
        let entries = json!([sized(entry("Outer", true, Some("Outer")), 900), entry("Outer\\Big", false, None), sized(entry("Other", true, Some("Other")), 5)]);
        let round = Round::new("size", entries, &[], &["Outer/a", "Outer/Big/b"]);
        let view = round.package().view();
        // It is only known after the files were counted.
        assert_eq!((&view["files"][0]["bytes"], &view["files"][1]["bytes"]), (&json!(0), &json!(5)));
        assert_eq!(round.run()["paths"][0]["bytes"], "Outer/a".len());
    }

    /// Windows allows names that no disk of a test takes, so here only the new place has one.
    #[test]
    fn a_name_that_is_too_long_is_shortened_and_counted() {
        let long = long();
        let entries = json!([entry("Short", true, Some(&format!("Videos/{long}"))), entry("file.mp4", true, Some(&format!("{long}.mp4")))]);
        let round = Round::new("long-place", entries, &[], &["Short/a", "Short/b", "file.mp4"]);
        let result = round.run();
        assert_eq!((names(&result["left"]), &result["complete"], &result["shortened"]), (vec![], &json!(true), &json!(2)));
        // The keeper looks at the places that the note and the list name.
        let list = fs::read_to_string(round.made.0.join("note/kept.sha256")).unwrap();
        assert!(list.lines().count() == 3 && look_again(&round.made.home(), &list).is_empty());
        let to = result["paths"][1]["to"].as_str().unwrap();
        assert!(to.ends_with(".mp4") && round.made.home().join(&to[2..]).is_file());
        run(&round.package(), &Move { home: &round.made.home(), folder: &round.made.0.join("note"), old: Some(round.old.clone()), waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() }, "now", &mut |_| panic!("nothing is copied twice")).unwrap();
    }

    #[test]
    fn what_the_person_changed_here_stays() {
        let round = Round::new("edited", json!([entry("Docs", true, Some("Docs"))]), &[], &["Docs/plan.txt", "Docs/gone.txt", "Docs/same.txt"]);
        assert_eq!(round.run()["complete"], true);
        let docs = round.made.home().join("Docs");
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        fs::write(docs.join("plan.txt"), "a newer plan").unwrap();
        for name in ["plan.txt", "same.txt"] {
            fs::File::options().write(true).open(docs.join(name)).unwrap().set_modified(later).unwrap();
        }
        fs::remove_file(docs.join("gone.txt")).unwrap();
        for _ in 0..2 {
            let result = round.run();
            assert_eq!(fs::read_to_string(docs.join("plan.txt")).unwrap(), "a newer plan");
            assert_eq!(round.home(), ["Docs/gone.txt", "Docs/plan.txt", "Docs/same.txt"]);
            assert_eq!((&result["complete"], &result["paths"][0]["files"]), (&json!(true), &json!(3)));
        }
    }

    fn made(name: &str) -> (Made, Package) {
        let list = json!({
            "version": 1, "from": { "drive": "C", "serial": "AABB-CCDD", "user": "C:\\Users\\Sam" },
            "files": [
                { "from": "C:\\Users\\Sam\\Downloads", "keep": true, "to": "~/Downloads", "place": "stays" },
                { "from": "C:\\Users\\Sam\\Old", "keep": false, "to": null, "place": "stays" },
                { "from": "D:\\Films", "keep": true, "to": null, "place": "stays" }
            ],
            "programs": []
        });
        let made = Made::new(name, &list, &[]);
        for (path, text) in [
            ("users/Sam/Downloads/a.txt", "a"), ("users/Sam/Downloads/in/b.txt", "bb"), ("users/Sam/Old/x", "x"), ("Windows/system.ini", "s"),
            ("users/Sam/ntuser.dat.LOG1", "n"), ("pagefile.sys", "p"),
        ] {
            let full = made.0.join("old").join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, text).unwrap();
        }
        let package = Package::open(&made.package()).unwrap();
        (made, package)
    }

    #[test]
    fn two_folders_with_the_same_new_place_stay_apart() {
        let entries = json!([
            entry("Sam", true, Some("From Windows/Sam")), entry("Sam\\Trip", true, Some("From Windows/Sam/Trip")), entry("Sam\\Other", true, Some("Other")),
            entry("Users\\Sam\\Contacts", true, Some("From Windows/Sam/Contacts")), entry("Users\\Sam\\Trip", true, Some("From Windows/Sam/Trip")),
            entry("a\\plan.doc", true, Some("plan.doc")), entry("b\\plan.doc", true, Some("plan.doc"))
        ]);
        let files = ["Sam/Contacts/x", "Sam/Trip/a", "Sam/Other/b", "Users/Sam/Contacts/x", "Users/Sam/Trip/a", "a/plan.doc", "b/plan.doc"];
        let round = Round::new("same-place", entries, &[], &files);
        let first = round.run();
        assert_eq!((names(&first["left"]), &first["complete"]), (vec![], &json!(true)));
        let home = round.home();
        assert_eq!(home.len(), files.len(), "{home:?}");
        let text = |path: &str| fs::read_to_string(round.made.home().join(path)).unwrap();
        assert_eq!((text("From Windows/Sam (2)/Contacts/x"), text("From Windows/Sam (2)/Trip/a")), ("Sam/Contacts/x".into(), "Sam/Trip/a".into()));
        assert_eq!((text("From Windows/Sam/Contacts/x"), text("plan.doc"), text("plan (2).doc")), ("Users/Sam/Contacts/x".into(), "a/plan.doc".into(), "b/plan.doc".into()));
        // Each path in the note leads to its files, and every round says the same.
        for path in first["paths"].as_array().unwrap() {
            assert!(round.made.home().join(&path["to"].as_str().unwrap()[2..]).exists(), "{path}");
        }
        assert_eq!(round.run()["paths"], first["paths"]);
        assert_eq!(round.home(), home);
        assert_eq!(fs::read_to_string(round.made.0.join("note/kept.sha256")).unwrap().lines().count(), files.len());
    }

    #[test]
    fn a_full_disk_is_said_and_the_next_round_goes_on() {
        let round = Round::new("no-room", json!([entry("Films", true, Some("Films")), entry("Notes", true, Some("Notes"))]), &[], &["Films/a.mp4", "Films/b.mp4", "Notes/c"]);
        place::take_needed();
        place::tests::ROOM.set(Some(place::RESERVE + 8));
        let result = round.run();
        assert_eq!(names(&result["left"]), [("C:\\Films", place::FULL)]);
        assert_eq!((&result["full"], &result["complete"], &result["paths"][0]["moved"]), (&json!(true), &json!(false), &json!(false)));
        assert_eq!(round.home(), ["Notes/c"]);
        assert_eq!(place::take_needed(), Some(22));
        assert!(round.old.join("Films/a.mp4").is_file());
        place::tests::ROOM.set(Some(place::RESERVE + 100));
        assert_eq!(round.run()["complete"], true);
        assert_eq!(round.home(), ["Films/a.mp4", "Films/b.mp4", "Notes/c"]);
    }

    const CLOUD: &str = "unsupported reparse tag 0x9000601a";

    #[test]
    fn what_only_windows_can_open_is_not_called_gone() {
        let entries = json!([entry("Users\\Sam\\OneDrive", true, Some("OneDrive")), entry("Users\\Sam\\OneDrive\\Work", true, Some("Work")), entry("plan.doc", true, Some("plan.doc")),
            entry("hollow", true, Some("hollow"))]);
        let round = Round::new("cloud", entries, &[], &[]);
        fs::create_dir_all(round.old.join("Users/Sam")).unwrap();
        symlink(CLOUD, round.old.join("Users/Sam/OneDrive")).unwrap();
        symlink(CLOUD, round.old.join("plan.doc")).unwrap();
        fs::File::create(round.old.join("hollow")).unwrap().set_len(1 << 20).unwrap();
        let result = round.run();
        let left = names(&result["left"]);
        assert_eq!(left.iter().map(|one| one.0).collect::<Vec<_>>(), ["C:\\Users\\Sam\\OneDrive", "C:\\plan.doc", "C:\\hollow"]);
        assert!(left.iter().all(|one| one.1.contains("“Always keep on this device”")), "{left:?}");
        assert!(result["complete"] == false && result["paths"].as_array().unwrap().iter().all(|path| path["moved"] == false));
    }

    #[test]
    fn a_link_stays_behind_and_is_named() {
        let round = Round::new("links", json!([entry("Docs", true, Some("Docs"))]), &[], &["Docs/a", "Docs/In/b"]);
        for name in ["Films", "In/My Music"] {
            link(&round.old, &format!("Docs/{name}"), "{}/.NTFS-3G/D:/Films");
        }
        let result = round.run();
        assert_eq!(round.home(), ["Docs/In/b", "Docs/a"]);
        // The one that Windows makes itself is not worth a word.
        assert_eq!(names(&result["known"]), [("C:\\Docs\\Films", LINKED)]);
        assert_eq!((names(&result["left"]), &result["complete"]), (vec![], &json!(true)));
    }

    #[test]
    fn what_cannot_be_read_is_not_called_gone() {
        let entries = json!([entry("Outer", true, Some("Outer")), entry("Deep\\in", true, Some("Deep")), entry("Stuff\\In", false, None)]);
        // A folder that is copied, one on the way to an entry, one that nobody decided about, and the entry itself.
        let places = [("Outer/In", "C:\\Outer\\In"), ("Deep", "C:\\Deep"), ("Stuff", "C:\\Stuff"), ("Outer", "C:\\Outer"), ("Outer/a", "C:\\Outer\\a")];
        let mut wrong = Vec::new();
        for (at, (broken, named)) in places.into_iter().enumerate() {
            let round = Round::new(&format!("broken-{at}"), entries.clone(), &[], &["Outer/a", "Outer/In/b", "Deep/In/c", "Stuff/In/d"]);
            BROKEN.set(Some(round.old.join(broken)));
            let result = round.run();
            BROKEN.set(None);
            let is_said = names(&result["left"]).iter().any(|one| one.0 == named && one.1.contains("cannot be read"));
            if !is_said || result["complete"] != false {
                wrong.push(format!("{broken}: {}", result["left"]));
            }
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    /// One thing on the drive that keeps Windows, and what the list has to name for it.
    struct Case {
        name: &'static str,
        make: fn(&Path),
        broken: Option<&'static str>,
        left: &'static [(&'static str, &'static str)],
    }

    fn link(root: &Path, at: &str, to: &str) {
        symlink(to.replacen("{}", &root.to_string_lossy(), 1), root.join(at)).unwrap();
    }

    fn write(root: &Path, at: &[u8]) {
        use std::os::unix::ffi::OsStrExt;
        let path = root.join(std::ffi::OsStr::from_bytes(at));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, at).unwrap();
    }

    fn pipe(at: PathBuf) {
        assert!(std::process::Command::new("mkfifo").arg(at).status().unwrap().success());
    }

    const fn case(name: &'static str, make: fn(&Path), left: &'static [(&'static str, &'static str)]) -> Case {
        Case { name, make, broken: None, left }
    }

    const fn unreadable(name: &'static str, broken: &'static str, left: &'static [(&'static str, &'static str)]) -> Case {
        Case { name, make: |_| (), broken: Some(broken), left }
    }

    const UNREAD: &str = "cannot be read";
    const CASES: [Case; 30] = [
        case("link-at-top", |root| link(root, "Mine", "{}/Program Files/Mine"), &[("C:\\Mine", UNKNOWN_LINK)]),
        case("link-other-spelling", |root| link(root, "Mine", "{}/.NTFS-3G/c:/Program Files/Mine"), &[("C:\\Mine", UNKNOWN_LINK)]),
        case("link-to-a-volume", |root| link(root, "Volume", "{}/.NTFS-3G/Volume{1234}/x"), &[("C:\\Volume", UNKNOWN_LINK)]),
        case("link-of-a-person", |root| link(root, "Users/Sam/Programs", "{}/Program Files/Mine"), &[("C:\\Users\\Sam\\Programs", UNKNOWN_LINK)]),
        case("link-in-a-kept-folder", |root| link(root, "Users/Sam/Videos/Trip/Out", "{}/Program Files/Mine"), &[("C:\\Users\\Sam\\Videos\\Trip\\Out", UNKNOWN_LINK)]),
        case("link-in-another-folder", |root| { write(root, b"Stuff/In/x"); fs::remove_file(root.join("Stuff/In/x")).unwrap(); link(root, "Stuff/In/Out", "/etc") }, &[("C:\\Stuff", UNDECIDED)]),
        case("link-is-the-entry", |root| link(root, "Users/Sam/Docs", "{}/Program Files/Mine"), &[("C:\\Users\\Sam\\Docs", UNKNOWN_LINK)]),
        case("link-around-the-entry", |root| link(root, "Deep", "{}/Program Files/Mine"), &[("C:\\Deep", UNKNOWN_LINK)]),
        case("online-at-top", |root| link(root, "cloud.txt", CLOUD), &[("C:\\cloud.txt", ONLINE)]),
        case("special-at-top", |root| link(root, "packed.exe", "unsupported reparse tag 0x80000017"), &[("C:\\packed.exe", SPECIAL)]),
        case("online-in-users", |root| link(root, "Users/Shared", CLOUD), &[("C:\\Users\\Shared", ONLINE)]),
        case("online-of-a-person", |root| link(root, "Users/Sam/OneDrive", CLOUD), &[("C:\\Users\\Sam\\OneDrive", ONLINE)]),
        case("online-in-a-kept-folder", |root| link(root, "Users/Sam/Videos/cloud.mp4", CLOUD), &[("C:\\Users\\Sam\\Videos\\cloud.mp4", ONLINE)]),
        unreadable("unread-users", "Users", &[("C:\\Users", UNREAD)]),
        unreadable("unread-person", "Users/Sam", &[("C:\\Users\\Sam", UNREAD)]),
        unreadable("unread-entry", "Users/Sam/Videos", &[("C:\\Users\\Sam\\Videos", UNREAD)]),
        unreadable("unread-deeper", "Users/Sam/Videos/Trip", &[("C:\\Users\\Sam\\Videos\\Trip", UNREAD)]),
        unreadable("unread-file", "Users/Sam/Videos/a.mp4", &[("C:\\Users\\Sam\\Videos\\a.mp4", UNREAD)]),
        Case { name: "unread-undecided", make: |root| write(root, b"Photos/In/x"), broken: Some("Photos"), left: &[("C:\\Photos", UNREAD)] },
        case("name-at-top", |root| write(root, b"bad\xff"), &[("C:\\bad\u{fffd}", NAME)]),
        case("name-in-users", |root| write(root, b"Users/\xfe/x"), &[("C:\\Users\\\u{fffd}", NAME)]),
        case("name-of-a-person", |root| write(root, b"Users/Sam/x\xff.txt"), &[("C:\\Users\\Sam\\x\u{fffd}.txt", NAME)]),
        case("name-in-a-kept-folder", |root| write(root, b"Users/Sam/Videos/Trip/\xff.mp4"), &[("C:\\Users\\Sam\\Videos\\Trip\\\u{fffd}.mp4", NAME)]),
        case("twin-file", |root| write(root, b"FILM.mkv"), &[("C:\\FILM.mkv", TWIN)]),
        case("twin-folder", |root| write(root, b"Users/Sam/VIDEOS/b.mp4"), &[("C:\\Users\\Sam\\VIDEOS", TWIN)]),
        case("twin-around", |root| write(root, b"users/Sam/Videos/b.mp4"), &[("C:\\users\\Sam\\Videos", TWIN)]),
        case("twin-of-something-left-out", |root| write(root, b"Users/Sam/OLD/y"), &[("C:\\Users\\Sam\\OLD", UNDECIDED)]),
        case("pipe-in-a-kept-folder", |root| pipe(root.join("Users/Sam/Videos/pipe")), &[("C:\\Users\\Sam\\Videos\\pipe", KIND)]),
        case("name-of-windows", |root| write(root, b"Recovery/photo.jpg"), &[("C:\\Recovery", UNDECIDED)]),
        case("pipe-at-top", |root| pipe(root.join("pipe")), &[("C:\\pipe", UNDECIDED)]),
    ];

    impl Case {
        fn round(&self) -> Round {
            let entries = json!([
                entry("Users\\Sam\\Videos", true, Some("Videos")), entry("Users\\Sam\\Old", false, None), entry("film.mkv", true, Some("film.mkv")),
                entry("Users\\Sam\\Docs", true, Some("Docs")), entry("Deep\\In", true, Some("Deep"))
            ]);
            let round = Round::new(&format!("case-{}", self.name), entries, &[], &["Users/Sam/Videos/a.mp4", "Users/Sam/Videos/Trip/b.mp4", "Users/Sam/Old/x", "film.mkv", "Program Files/Mine/x"]);
            (self.make)(&round.old);
            for at in ["Users/Sam/Docs", "Deep/In"] {
                let top = at.split('/').take(if at.starts_with("Deep") { 1 } else { 3 }).collect::<PathBuf>();
                if round.old.join(top).symlink_metadata().is_err() {
                    write(&round.old, format!("{at}/x").as_bytes());
                }
            }
            round
        }

        fn run(&self, round: &Round) -> Value {
            BROKEN.set(self.broken.map(|broken| round.old.join(broken)));
            let result = round.run();
            BROKEN.set(None);
            result
        }

        /// What is wrong with what is left, and after the yes to each line, with the end.
        fn check(&self, round: &Round) -> Option<String> {
            let note = round.made.0.join("note");
            let first = self.run(round);
            // The line about the programs is always there.
            let left: Vec<_> = names(&first["left"]).into_iter().filter(|one| one.0 != "C:\\Program Files").collect();
            let is_right = left.len() == self.left.len() && left.iter().zip(self.left).all(|(one, wanted)| one.0 == wanted.0 && one.1.contains(wanted.1));
            if !is_right || first["complete"] != false {
                return Some(format!("{}: {left:?}", self.name));
            }
            for (from, _) in names(&first["left"]) {
                give_in(&note, from).unwrap();
            }
            let last = self.run(round);
            (last["complete"] != true || last["left"] != json!([])).then(|| format!("{} after the yes: {}", self.name, last["left"]))
        }
    }

    #[test]
    fn whatever_keeps_windows_has_a_line_and_takes_a_yes() {
        let wrong: Vec<String> = CASES.iter().filter_map(|case| case.check(&case.round())).collect();
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[test]
    fn nobody_can_give_a_whole_drive_away() {
        let case = unreadable("unread-drive", "", &[]);
        let round = case.round();
        BROKEN.set(Some(round.old.clone()));
        let result = round.run();
        BROKEN.set(None);
        assert_eq!(names(&result["left"]).iter().map(|one| one.0).collect::<Vec<_>>(), ["C:\\"]);
        assert!(give_in(&round.made.0.join("note"), "C:\\").unwrap_err().contains("cannot be read"));
    }

    /// The same drives for the keeper, which has to agree. The script that starts this names a folder
    /// in TREES, and lets the keeper look at each of them.
    #[test]
    #[ignore = "writes drives for a test of the keeper"]
    fn drives_for_the_keeper() {
        let trees = PathBuf::from(std::env::var("TREES").unwrap());
        let keep = |round: Round, name: &str, broken: Option<&str>| {
            let to = trees.join(name);
            // Links lead to the place where the drive was, so that is noted too.
            fs::create_dir_all(&to).unwrap();
            fs::write(to.join("case.json"), json!({ "root": round.old, "home": round.made.home(), "broken": broken }).to_string()).unwrap();
            let notes = round.made.home().join(".local/share/universal-os");
            fs::create_dir_all(&notes).unwrap();
            fs::rename(round.made.0.join("note"), notes.join("move")).unwrap();
            fs::copy(round.made.package().join("move.json"), to.join("move.json")).unwrap();
            std::mem::forget(round.made);
        };
        for case in &CASES {
            let round = case.round();
            assert_eq!(case.check(&round), None);
            keep(round, case.name, case.broken);
        }
        // A real disk of Windows, with names that no other disk takes and with links that Windows made.
        if let Ok(mount) = std::env::var("NTFS") {
            let mut round = Round::new("case-ntfs", json!([entry("Users\\Sam\\Videos", true, Some("Videos")), entry("Users\\Sam\\Docs", true, Some("Docs"))]), &[], &[]);
            round.old = mount.into();
            let first = round.run();
            println!("left: {:#}\nknown: {}\nshortened: {}\nhome: {:#?}", first["left"], first["known"], first["shortened"], round.home());
            for (from, _) in names(&first["left"]) {
                give_in(&round.made.0.join("note"), from).unwrap();
            }
            assert_eq!(round.run()["complete"], true);
            keep(round, "ntfs", None);
        }
    }

    #[test]
    fn a_link_that_is_no_loss_needs_no_answer() {
        let cases = [
            ("Users/Sam/My Films", "{}/Users/Sam/Videos", true), ("Users/Sam/Trip", "Videos/Trip", true), ("Users/Sam/Left", "Old", true), ("People", "{}/Users", true),
            ("Users/Sam/Games", "{}/.NTFS-3G/D:/Games", true), ("Users/Sam/Nothing", "{}/.NTFS-3G/C:/Nothing", true), ("Users/Sam/Videos/Up", "../Videos", true),
            ("Users/Sam/Behind", "{}/Users/Sam/Second/Trip", true), ("Users/Sam/My Videos", "{}/Users/Sam/Videos", false), ("Documents and Settings", "{}/Users", false),
            ("Users/Sam/Videos/python.exe", "unsupported reparse tag 0x8000001b", false),
        ];
        for (at, to, is_named) in cases {
            let round = Round::new("fine", json!([entry("Users\\Sam\\Videos", true, Some("Videos")), entry("Users\\Sam\\Old", false, None)]), &[], &["Users/Sam/Videos/Trip/a", "Users/Sam/Old/x"]);
            link(&round.old, "Users/Sam/Second", "{}/Users/Sam/Videos");
            link(&round.old, at, to);
            let result = round.run();
            assert_eq!((names(&result["left"]), &result["complete"]), (vec![], &json!(true)), "{at}");
            let from = format!("C:\\{}", at.replace('/', "\\"));
            assert_eq!(names(&result["known"]).contains(&(from.as_str(), LINKED)), is_named, "{at}: {}", result["known"]);
        }
    }

    #[test]
    fn a_package_that_is_older_than_the_drive_is_completed_from_it() {
        let mut docs = entry("Docs", true, Some("Docs"));
        docs["in"] = "files/C/Docs".into();
        docs["place"] = "package".into();
        let round = Round::new("older", json!([docs]), &[("files/C/Docs/same", "Docs/same"), ("files/C/Docs/changed", "before"), ("files/C/Docs/damaged", "Docs/damaged"), ("files/C/Docs/erased", "e")],
            &["Docs/same", "Docs/changed", "Docs/damaged", "Docs/New/later"]);
        fs::write(round.made.package().join("files/C/Docs/damaged"), "Docs/xxxxxxx").unwrap();
        link(&round.old, "Docs/Out", "/etc");
        let result = round.run();
        assert_eq!(names(&result["left"]), [("C:\\Docs\\Out", UNKNOWN_LINK)]);
        assert_eq!(round.home(), ["Docs/New/later", "Docs/changed", "Docs/damaged", "Docs/erased", "Docs/same"]);
        let text = |name: &str| fs::read_to_string(round.made.home().join("Docs").join(name)).unwrap();
        assert_eq!((text("changed"), text("damaged"), text("erased")), ("Docs/changed".into(), "Docs/damaged".into(), "e".into()));
        fs::remove_file(round.old.join("Docs/Out")).unwrap();
        assert_eq!(round.run()["complete"], true);
        // Changed on both sides: nobody but the person can say which one is right.
        fs::write(round.old.join("Docs/changed"), "Windows again").unwrap();
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        fs::write(round.made.home().join("Docs/changed"), "here").unwrap();
        fs::File::options().write(true).open(round.made.home().join("Docs/changed")).unwrap().set_modified(later).unwrap();
        assert_eq!(names(&round.run()["left"]), [("C:\\Docs\\changed", BOTH)]);
        assert_eq!(text("changed"), "here");
    }

    #[test]
    fn a_file_from_the_drive_that_changed_on_both_sides_is_named() {
        let round = Round::new("both", json!([entry("Docs", true, Some("Docs"))]), &[], &["Docs/a", "Docs/b"]);
        assert_eq!(round.run()["complete"], true);
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        for name in ["a", "b"] {
            fs::write(round.made.home().join("Docs").join(name), "here").unwrap();
            fs::File::options().write(true).open(round.made.home().join("Docs").join(name)).unwrap().set_modified(later).unwrap();
        }
        assert_eq!(round.run()["complete"], true, "changed only here");
        fs::write(round.old.join("Docs/a"), "Windows again").unwrap();
        assert_eq!(names(&round.run()["left"]), [("C:\\Docs\\a", BOTH)]);
        assert_eq!(fs::read_to_string(round.made.home().join("Docs/a")).unwrap(), "here");
    }

    #[test]
    fn what_belongs_to_a_program_is_said_before_it_goes() {
        let mut round = Round::new("others", json!([entry("Docs", true, Some("Docs"))]), &[], &["Docs/a", "Games/Castle/castle.exe", "Users/Sam/.cache/x"]);
        round.list["programs"] = json!([{ "id": "castle", "name": "Castle", "keep": true, "data": true, "way": "wine", "parts": [{ "kind": "program", "from": "C:\\Games\\Castle", "to": null, "in": null }] }]);
        round.list["left"] = json!([{ "from": "C:\\Users\\Sam\\.cache", "why": "can be downloaded again" }]);
        fs::write(round.made.package().join("move.json"), round.list.to_string()).unwrap();
        let result = round.run();
        let left = names(&result["left"]);
        assert_eq!(left.iter().map(|one| one.0).collect::<Vec<_>>(), ["C:\\Games\\Castle", "C:\\Users\\Sam\\.cache"]);
        assert!(left[0].1.starts_with("It belongs to Castle"), "{left:?}");
    }

    #[test]
    fn kept_files_move_and_are_written_down() {
        let (made, package) = made("kept");
        let (home, folder) = (made.home(), made.0.join("note"));
        fs::create_dir_all(home.join("Downloads")).unwrap();
        fs::write(home.join("Downloads/a.txt"), "own").unwrap();
        symlink("a.txt", made.0.join("old/users/Sam/Downloads/link")).unwrap();
        let places = Move { home: &home, folder: &folder, old: Some(made.0.join("old")), waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() };
        let result = run(&package, &places, "now", &mut go).unwrap();
        assert_eq!(result["complete"], true, "{result}");
        assert_eq!((&result["paths"][0]["files"], &result["paths"][0]["bytes"], &result["paths"][0]["moved"]), (&json!(2), &json!(3), &json!(true)));
        assert_eq!(fs::read_to_string(home.join("Downloads/in/b.txt")).unwrap(), "bb");
        assert_eq!(fs::read_to_string(home.join("Downloads/a.txt.before-move")).unwrap(), "own");
        // Nothing is erased on the old drive.
        assert!(made.0.join("old/users/Sam/Downloads/a.txt").exists());
        let list = fs::read_to_string(folder.join("kept.sha256")).unwrap();
        assert_eq!(list.lines().count(), 2);
        assert!(look_again(&home, &list).is_empty());
        // A second round copies nothing, also after half a line.
        fs::write(folder.join("kept.sha256"), format!("{list}abc")).unwrap();
        run(&package, &places, "now", &mut |_| panic!("nothing is copied twice")).unwrap();
        assert_eq!(fs::read_to_string(folder.join("kept.sha256")).unwrap(), list);
        fs::write(home.join("Downloads/a.txt"), "changed").unwrap();
        assert_eq!(look_again(&home, &list), ["Downloads/a.txt"]);
    }

    #[test]
    fn a_film_that_nobody_knew_keeps_the_old_drive() {
        let (made, package) = made("film");
        let (home, folder) = (made.home(), made.0.join("note"));
        fs::create_dir_all(made.0.join("old/Stuff/empty")).unwrap();
        fs::write(made.0.join("old/film.mp4"), "f").unwrap();
        fs::write(made.0.join("old/users/Sam/plan.txt"), "p").unwrap();
        let places = Move { home: &home, folder: &folder, old: Some(made.0.join("old")), waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() };
        let result = run(&package, &places, "now", &mut go).unwrap();
        let left: Vec<&str> = result["left"].as_array().unwrap().iter().filter_map(|one| one["from"].as_str()).collect();
        assert_eq!(left, ["C:\\film.mp4", "C:\\users\\Sam\\plan.txt"]);
        assert_eq!(result["complete"], false);
        // Only after the person has said so.
        let mut note = result.clone();
        note["given"] = json!(left);
        fs::write(folder.join("kept.json"), note.to_string()).unwrap();
        assert_eq!(run(&package, &places, "now", &mut go).unwrap()["complete"], true);
    }

    #[test]
    fn nothing_on_the_old_drive_goes_unsaid() {
        let (made, package) = made("unsaid");
        let (home, folder, old) = (made.home(), made.0.join("note"), made.0.join("old"));
        for path in ["users/Sam/AppData/Local/Game/save", "ProgramData/x/y", "Windows.old/Users/Sam/film", "users/Eve/letter"] {
            fs::create_dir_all(old.join(path).parent().unwrap()).unwrap();
            fs::write(old.join(path), "x").unwrap();
        }
        fs::create_dir_all(old.join("Program Files/Empty")).unwrap();
        // Kept only on the internet, as each of the two drivers shows it.
        symlink("unsupported reparse tag 0x9000601a", old.join("users/Sam/Downloads/cloud.doc")).unwrap();
        fs::File::create(old.join("users/Sam/Downloads/hollow")).unwrap().set_len(1 << 20).unwrap();
        symlink("unsupported reparse tag 0x9000601a", old.join("users/Sam/cloud.txt")).unwrap();
        fs::create_dir_all(old.join("users/Sam/Downloads/empty/inner")).unwrap();
        let places = Move { home: &home, folder: &folder, old: Some(old), waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() };
        let result = run(&package, &places, "now", &mut go).unwrap();
        let mut left: Vec<&str> = result["left"].as_array().unwrap().iter().filter_map(|one| one["from"].as_str()).collect();
        left.sort();
        assert_eq!(left, [
            "C:\\ProgramData", "C:\\Users\\Sam\\Downloads\\cloud.doc", "C:\\Users\\Sam\\Downloads\\hollow", "C:\\Windows.old",
            "C:\\users\\Eve\\letter", "C:\\users\\Sam\\AppData", "C:\\users\\Sam\\cloud.txt",
        ]);
        assert!(result["complete"] == false && result["paths"][0]["moved"] == false);
        assert!(home.join("Downloads/empty/inner").is_dir() && !home.join("Downloads/hollow").exists());
    }

    #[test]
    fn what_windows_could_not_copy_is_said() {
        let list = json!({
            "version": 1, "from": { "drive": "C", "serial": "AABB-CCDD", "user": "C:\\Users\\Sam" }, "programs": [],
            "left": [{ "from": "C:\\Users\\Sam\\Notes\\open.db", "why": "could not be read" }, { "from": "C:\\Users\\Sam\\Notes\\gone", "why": "could not be read" }],
            "files": [{ "from": "C:\\Users\\Sam\\Notes", "keep": true, "to": "~/Notes", "place": "package", "in": "files/C/Notes" }]
        });
        let made = Made::new("could-not", &list, &[("files/C/Notes/a", "a"), ("files/C/Notes/b", "b")]);
        let old = made.0.join("old");
        fs::create_dir_all(old.join("Users/Sam/Notes")).unwrap();
        fs::write(old.join("Users/Sam/Notes/open.db"), "x").unwrap();
        // A file that was damaged on the way is not taken.
        fs::write(made.package().join("files/C/Notes/b"), "c").unwrap();
        let (home, folder, package) = (made.home(), made.0.join("note"), Package::open(&made.package()).unwrap());
        let result = run(&package, &Move { home: &home, folder: &folder, old: Some(old), waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() }, "now", &mut go).unwrap();
        let left: Vec<&str> = result["left"].as_array().unwrap().iter().filter_map(|one| one["from"].as_str()).collect();
        assert_eq!(left, ["C:\\Users\\Sam\\Notes\\b"]);
        // The file that was in use in Windows came from the old drive.
        assert!(home.join("Notes/a").exists() && !home.join("Notes/b").exists() && home.join("Notes/open.db").exists());
    }

    #[test]
    fn what_cannot_be_copied_waits_for_a_decision() {
        let (made, package) = made("decide");
        let (home, folder) = (made.home(), made.0.join("note"));
        // A link in the way: nothing is written through it.
        fs::remove_dir_all(home.join("Downloads")).ok();
        symlink("/tmp", home.join("Downloads")).unwrap();
        let places = Move { home: &home, folder: &folder, old: Some(made.0.join("old")), waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() };
        let mut result = run(&package, &places, "now", &mut go).unwrap();
        let left: Vec<Value> = result["left"].as_array().unwrap().iter().map(|one| one["from"].clone()).collect();
        assert!(!left.is_empty() && result["complete"] == false);
        result["given"] = left.into();
        fs::write(folder.join("kept.json"), result.to_string()).unwrap();
        assert_eq!(run(&package, &places, "now", &mut go).unwrap()["complete"], true);
    }

    #[test]
    fn a_program_that_waits_keeps_the_old_drive() {
        let (made, package) = made("waits");
        let (home, folder) = (made.home(), made.0.join("note"));
        let mut places = Move { home: &home, folder: &folder, old: Some(made.0.join("old")), waiting: vec![("Chat".into(), "why".into())], programs: json!([{ "id": "chat", "state": "ask" }]), links: Vec::new(), copies: Copies::default() };
        let result = run(&package, &places, "now", &mut go).unwrap();
        assert!(result["complete"] == false && result["left"][0]["from"] == "Chat");
        places.waiting.clear();
        assert_eq!(run(&package, &places, "now", &mut go).unwrap()["complete"], true);
    }

    #[test]
    fn it_is_not_complete_when_it_was_stopped_or_the_drive_is_away() {
        let (made, package) = made("away");
        let (home, folder) = (made.home(), made.0.join("note"));
        let old = made.0.join("old");
        let away = run(&package, &Move { home: &home, folder: &folder, old: None, waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() }, "now", &mut go).unwrap();
        assert!(away["complete"] == false && away["paths"][0]["moved"] == false);
        let places = Move { home: &home, folder: &folder, old: Some(old), waiting: Vec::new(), programs: Value::Null, links: Vec::new(), copies: Copies::default() };
        assert_eq!(run(&package, &places, "now", &mut go).unwrap()["complete"], true);
        // While a new round goes on, the old answer is not there.
        fs::remove_file(home.join("Downloads/a.txt")).unwrap();
        let note = folder.join("kept.json");
        let stopped = run(&package, &places, "now", &mut |_| {
            assert!(fs::read_to_string(&note).unwrap().contains("\"complete\":false"));
            false
        }).unwrap();
        assert!(stopped["complete"] == false && stopped["paths"][0]["moved"] == false);
        assert_eq!(run(&package, &places, "now", &mut go).unwrap()["complete"], true);
    }

    #[test]
    fn the_old_drive_is_found_by_its_number() {
        let names = [("1234-ABCD".to_owned(), "/dev/sda1".into()), ("0011223344556677".to_owned(), "/dev/sda9".into()), ("01D7AAAAaabbccdd".to_owned(), "/dev/sda2".into())];
        let mounts = "1 2 8:1 / /boot rw - vfat /dev/sda1 rw\n1 2 8:2 / /media/Old\\040C ro - ntfs3 /dev/sda2 ro\n";
        assert_eq!(place_of("AABBCCDD", &names, mounts), Some("/media/Old C".into()));
        assert_eq!(place_of("", &names, mounts), None);
        assert_eq!(place_of("44556677", &names, mounts), None);
        assert_eq!(place_of("1234ABCD", &names, mounts), Some("/boot".into()), "exFAT writes a shorter one");
    }
}
