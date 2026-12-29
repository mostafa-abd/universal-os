//! What is on the partition of Windows, and what the person wants to keep of it. Everything here only
//! reads. The files stay where they are while Universal OS is installed. The new system gets the list
//! of the choices, and moves them later.
//!
//! The list has the form of the package that the program in Windows makes, "Universal OS Move". Without
//! a package it is made here, from the folders and the registry of Windows.

use crate::disks::{Disk, Glance, Part, START_LABEL, TAKEN};
use crate::has_windows::{self, is_windows};
use crate::kept::{at, files, find, is_one_of, items, names_in, At, Choices, Found, Unclear, PACKAGE};
use crate::left_out;
use crate::ntfs;
use crate::plan;
use crate::programs;
use crate::run::{run, Answer};
use crate::undo::{Undo, UNDO};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const LIST: &str = "move.json";
const LONGEST_LIST: u64 = 8 << 20;
/// So many items of one folder are shown.
const MOST_ITEMS: usize = 3000;
/// So many of the largest things are named when the page shows what needs room.
const MOST_LARGE: usize = 8;

/// A partition that can be read for as long as this is there.
pub struct Opened {
    pub place: PathBuf,
}

impl Opened {
    pub fn new(part: &str, place: &Path, write: bool) -> Answer<Self> {
        fs::create_dir_all(place).map_err(|error| error.to_string())?;
        let command = ntfs::mount(part, &place.to_string_lossy(), write);
        let args: Vec<&str> = command[1..].iter().map(String::as_str).collect();
        run(&command[0], &args, 120).map_err(|reason| format!("The partition of Windows could not be opened ({reason})"))?;
        Ok(Opened { place: place.to_owned() })
    }

    /// Waits until everything is on the disk.
    pub fn close(self) -> Answer<()> {
        let place = self.place.to_string_lossy().into_owned();
        std::mem::forget(self);
        run("umount", &[&place], 300).map(drop)
    }
}

impl Drop for Opened {
    fn drop(&mut self) {
        let _ = run("umount", &[&self.place.to_string_lossy()], 300);
    }
}

/* ---------- What is there ---------- */

/// Only what starts Windows is in it, and nothing of a person.
pub fn is_start(root: &Path) -> bool {
    const KNOWN: [&str; 8] =
        ["boot", "bootmgr", "bootnxt", "bootsect.bak", "recovery", "system volume information", "$recycle.bin", "bootstat.dat"];
    find(root, &["bootmgr"]).is_some() && fs::read_dir(root).is_ok_and(|mut all| all.all(|entry| entry.is_ok_and(|entry| is_one_of(&entry.file_name().to_string_lossy(), &KNOWN))))
}

/// Shortcuts of Windows itself, and those that do not open a program.
fn is_program(name: &str) -> bool {
    let name = name.to_lowercase();
    let no = ["uninstall", "readme", "read me", "release notes", "license", "documentation", "website", "web site", "user guide", "manual"];
    !name.is_empty() && !no.iter().any(|word| name.contains(word)) && !name.starts_with("help")
}
const NO_PROGRAMS: [&str; 9] = [
    "accessories", "accessibility", "administrative tools", "maintenance", "startup", "system tools", "windows powershell", "windows kits", "windows system",
];

fn shortcuts(folder: &Path, depth: u8, found: &mut Vec<String>) {
    // A shortcut that cannot be read is only missing in this list.
    for (name, is_folder) in items(folder, &mut Unclear::default()) {
        if is_folder {
            if depth > 0 && !is_one_of(&name, &NO_PROGRAMS) {
                shortcuts(&folder.join(&name), depth - 1, found);
            }
        } else if let Some(name) = name.strip_suffix(".lnk").filter(|name| is_program(name)) {
            if !found.iter().any(|other| other.eq_ignore_ascii_case(name)) {
                found.push(name.to_owned());
            }
        }
    }
}

/// What the start menu of Windows shows. This is only for a Windows whose registry cannot be read: then
/// nobody knows here where a program keeps its files.
fn programs_in_menu(root: &Path) -> Vec<Value> {
    const MENU: [&str; 4] = ["Microsoft", "Windows", "Start Menu", "Programs"];
    let mut found = Vec::new();
    let mut menus = vec![find(root, &[&["ProgramData"], &MENU[..]].concat())];
    for (person, _) in find(root, &["Users"]).iter().flat_map(|users| items(users, &mut Unclear::default())) {
        menus.push(find(root, &[&["Users", &person, "AppData", "Roaming"], &MENU[..]].concat()));
        menus.push(find(root, &["Users", &person, "Desktop"]));
    }
    for menu in menus.into_iter().flatten() {
        shortcuts(&menu, 3, &mut found);
    }
    found.sort_by_key(|name| name.to_lowercase());
    let listed = found.iter().enumerate().map(|(at, name)| {
        json!({ "id": format!("windows-{}", at + 1), "name": name, "keep": true, "data": true, "way": "unknown", "parts": [], "expect": "ask",
            "why": "A sign-in can only be moved with the program for Windows." })
    });
    listed.collect()
}

/// What the program for Windows has made. Its sizes and words are only shown, and its paths are looked
/// at again before anything is moved.
///
/// One that is there and cannot be used is an error, because the person counts on it.
pub fn package(root: &Path) -> Result<Option<Value>, ()> {
    let path = match at(root, &[PACKAGE, LIST]) {
        At::Is(path) => path,
        At::Nothing => return Ok(None),
        _ => return Err(()),
    };
    let good = path.symlink_metadata().is_ok_and(|about| about.is_file() && about.len() <= LONGEST_LIST);
    let text = fs::read_to_string(path).ok().filter(|_| good).ok_or(())?;
    // Windows PowerShell writes a mark at the start of a file.
    let mut list: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| ())?;
    let good = list["version"] == 1 && list["files"].is_array() && list["programs"].is_array() && list["from"]["drive"].is_string();
    if !good {
        return Err(());
    }
    // The disk with the package can be away later. Then only this list says that something waits in it.
    list["locked"] = matches!(at(root, &[PACKAGE, "locked", "index"]), At::Is(_)).into();
    Ok(Some(list))
}

/// Whether a package was made in the Windows on this partition. Windows shows the last 8 letters of
/// its number.
pub fn is_from(list: &Value, serial: &str) -> bool {
    let named = list["from"]["serial"].as_str().unwrap_or_default().replace('-', "");
    [8, 16].contains(&named.len()) && serial.len() == 16 && serial.is_ascii() && serial[16 - named.len()..].eq_ignore_ascii_case(&named)
}

/* ---------- Sizes ---------- */

/// What is in one folder, so that a part of it can be chosen.
pub fn inside(root: &Path, path: &str, drive: &str) -> Answer<Value> {
    let gone = "This folder is no longer available";
    let folder = find(root, &names_in(path, drive).ok_or(gone)?).filter(|folder| folder.is_dir()).ok_or(gone)?;
    let mut unclear = Unclear::default();
    let mut all = items(&folder, &mut unclear);
    let more = all.len().saturating_sub(MOST_ITEMS);
    all.truncate(MOST_ITEMS);
    let list: Vec<Value> = all.iter().map(|(name, is_folder)| json!({ "from": format!("{}\\{name}", path.trim_end_matches('\\')), "folder": is_folder })).collect();
    Ok(json!({ "items": list, "more": more, "unread": unclear.unreadable.len() }))
}

#[derive(Debug, Default, PartialEq)]
pub struct Count {
    pub bytes: u64,
    pub number: u64,
    /// Only Windows can open them.
    pub closed: u64,
    /// They could not be read, so nobody knows how large they are.
    pub unread: u64,
}

pub fn count(choices: &Choices, root: &Path) -> Count {
    let mut all = Count::default();
    choices.each(root, &mut |_, found| match found {
        Found::File(_, about) => (all.bytes, all.number) = (all.bytes + about.len(), all.number + 1),
        Found::Closed(_) => all.closed += 1,
        Found::Unreadable(_) => all.unread += 1,
        // What it leads to counts at its own place.
        Found::Link(_) => {}
    });
    all
}

pub fn size(root: &Path, path: &str, drive: &str) -> Value {
    let Count { bytes, number, closed, unread } = count(&Choices::read(&json!([{ "from": path, "keep": true }]), drive), root);
    json!({ "bytes": bytes, "count": number, "closed": closed, "unread": unread })
}

/// Everything that the new system takes over, in bytes. A kept file counts once, however many entries
/// speak of it. A part of a kept program counts on top, from the package or from its drive, and never
/// from both. What is a kept file too does not count again: whoever puts it in place makes the second
/// one a clone, which needs no room of its own. This is only right because the installer always makes
/// a btrfs. On another file system, such a part would have to count in full.
pub struct Load<'a> {
    list: &'a Value,
    drive: &'a str,
    /// By the path of the entry that keeps them.
    files: HashMap<&'a str, u64>,
    /// By id.
    programs: HashMap<&'a str, u64>,
    locked: u64,
    /// Parts of programs on drives that stay in the computer, in bytes. They need no room now: the drive
    /// stays as it is, and they are copied when there is room, at the latest when Windows is gone.
    later: u64,
    /// Parts on other drives that were not found yet.
    away: Vec<(&'a Value, &'a str)>,
    /// So many files and folders could not be read, and are not in the sums.
    unread: u64,
    /// What the files of the partition of Windows are asked with.
    kept: Choices,
}

fn all<'a>(list: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    list[key].as_array().into_iter().flatten()
}

fn is_packed(item: &Value) -> bool {
    item["in"].as_str().is_some_and(|inside| !inside.is_empty())
}

fn has_data(program: &Value) -> bool {
    program["keep"] != false && program["data"] != false
}

/// Without its data, only the program itself comes along.
fn parts_of(program: &Value) -> impl Iterator<Item = &Value> {
    all(program, "parts").filter(|part| has_data(program) || program["keep"] != false && part["kind"] == "program")
}

/// Bytes in a file or folder of a program, and how much of it could not be read. Links lead to places
/// that count for themselves, and caches and what only opens in Windows do not come along. `from` is its
/// path on the drive of Windows, in small letters, when it is from there: then the kept files in it do
/// not count.
fn weight(place: &Path, from: Option<Vec<String>>, kept: &Choices) -> (u64, u64) {
    let (mut bytes, mut unread, mut open) = (0, 0, vec![(place.to_owned(), from)]);
    while let Some((place, from)) = open.pop() {
        let looked = place.symlink_metadata().and_then(|about| {
            if about.is_dir() {
                for entry in fs::read_dir(&place)? {
                    let entry = entry?;
                    if left_out::is_bound(&entry.path()) || left_out::is_temporary(&entry.path()) {
                        continue;
                    }
                    let below = |from: &Vec<String>| [&from[..], &[entry.file_name().to_string_lossy().to_lowercase()]].concat();
                    open.push((entry.path(), from.as_ref().map(below)));
                }
            } else if about.is_file() && from.and_then(|from| kept.answer(&from)) != Some(true) {
                bytes += about.len();
            }
            Ok(())
        });
        unread += u64::from(looked.is_err());
    }
    (bytes, unread)
}

fn weight_at(root: &Path, names: &[&str], from: Option<Vec<String>>, kept: &Choices) -> (u64, u64) {
    match at(root, names) {
        At::Is(place) => weight(&place, from, kept),
        // Whoever puts it in place says that it is missing.
        At::Nothing | At::Link(_) => (0, 0),
        At::Unreadable(_) => (0, 1),
    }
}

/// What lies in one of the folders of the package. No path may lead out of it.
fn packed(package: &Path, inside: &Value, folder: &str, from: Option<Vec<String>>, kept: &Choices) -> (u64, u64) {
    let names: Vec<&str> = inside.as_str().unwrap_or_default().split('/').collect();
    let good = names.len() > 1 && names[0] == folder && !names.iter().any(|name| ["", ".", ".."].contains(name) || name.contains(['\\', '\0']));
    if good { weight_at(package, &names, from, kept) } else { (0, 0) }
}

impl<'a> Load<'a> {
    pub fn new(list: &'a Value) -> Self {
        let drive = list["from"]["drive"].as_str().unwrap_or("C");
        Load { list, drive, files: HashMap::new(), programs: HashMap::new(), locked: 0, later: 0, away: Vec::new(), unread: 0, kept: Choices::read(&list["files"], drive) }
    }

    /// Where a part was on the drive of Windows.
    fn from(&self, part: &Value) -> Option<Vec<String>> {
        Some(names_in(part["from"].as_str()?, self.drive)?.iter().map(|name| name.to_lowercase()).collect())
    }

    fn add(&mut self, program: &'a Value, (bytes, unread): (u64, u64)) {
        self.unread += unread;
        *self.programs.entry(program["id"].as_str().unwrap_or_default()).or_default() += bytes;
    }

    /// The partition of Windows.
    pub fn add_windows(&mut self, root: &Path) {
        let mut names = HashMap::new();
        let mut choices = Vec::new();
        for file in all(self.list, "files") {
            let Some(from) = file["from"].as_str() else { continue };
            let Some(path) = names_in(from, self.drive) else { continue };
            names.insert(path.iter().map(|name| name.to_lowercase()).collect::<Vec<_>>(), from);
            // What is in the package is taken from there.
            choices.push(json!({ "from": from, "keep": file["keep"] != false && !is_in_package(file) }));
        }
        let (files, unread) = (&mut self.files, &mut self.unread);
        Choices::read(&choices.into(), self.drive).each(root, &mut |path, found| {
            let entry = (1..=path.len()).rev().find_map(|end| names.get(&path[..end]));
            match (found, entry) {
                (Found::File(_, about), Some(from)) => *files.entry(*from).or_default() += about.len(),
                (Found::Unreadable(_), _) => *unread += 1,
                _ => {}
            }
        });
        for program in all(self.list, "programs") {
            for part in parts_of(program).filter(|part| !is_packed(part)) {
                let Some(from) = part["from"].as_str().filter(|_| part["kind"] != "registry") else { continue };
                if let Some(names) = names_in(from, self.drive) {
                    self.add(program, weight_at(root, &names, self.from(part), &self.kept));
                } else if from.split_once(":\\").is_some() {
                    self.away.push((program, from));
                }
            }
        }
    }

    /// `package` is the folder with move.json.
    pub fn add_package(&mut self, package: &Path) {
        for file in all(self.list, "files").filter(|file| file["keep"] != false && is_in_package(file)) {
            let (bytes, unread) = packed(package, &file["in"], "files", None, &self.kept);
            *self.files.entry(file["from"].as_str().unwrap_or_default()).or_default() += bytes;
            self.unread += unread;
        }
        for program in all(self.list, "programs") {
            for part in parts_of(program) {
                self.add(program, packed(package, &part["in"], "data", self.from(part), &self.kept));
            }
            // One file for each profile of a browser, or one alone.
            let sign_ins: Vec<&Value> = if program["signin"].is_array() { all(program, "signin").map(|one| &one["in"]).collect() } else { vec![&program["signin"]] };
            for inside in sign_ins.into_iter().filter(|_| has_data(program)) {
                self.add(program, packed(package, inside, "signin", None, &self.kept));
            }
        }
        // Nobody can see from outside which of them belong to which program.
        if all(self.list, "programs").any(has_data) {
            let (bytes, unread) = weight_at(package, &["locked"], None, &self.kept);
            (self.locked, self.unread) = (bytes, self.unread + unread);
        }
    }

    pub fn misses_drives(&self) -> bool {
        !self.away.is_empty()
    }

    /// Any other partition with the format of Windows. What can be pulled out can be gone later, so its
    /// parts come along at once and need room.
    pub fn add_drive(&mut self, root: &Path, is_removable: bool) {
        for (program, from) in std::mem::take(&mut self.away) {
            let (drive, _) = from.split_once(':').unwrap_or_default();
            match names_in(from, drive).and_then(|names| find(root, &names)) {
                Some(place) => {
                    let (bytes, unread) = weight(&place, None, &self.kept);
                    self.later += if is_removable { 0 } else { bytes };
                    self.add(program, (if is_removable { bytes } else { 0 }, unread));
                }
                None => self.away.push((program, from)),
            }
        }
    }

    pub fn total(&self) -> u64 {
        self.files.values().chain(self.programs.values()).sum::<u64>() + self.locked
    }

    /// For the page: the largest first, and the drives that are not here.
    pub fn describe(&self) -> Value {
        let files = self.files.iter().map(|(from, bytes)| json!({ "kind": "file", "from": from, "bytes": bytes }));
        let programs = all(self.list, "programs").filter_map(|program| {
            let (id, name) = (program["id"].as_str()?, &program["name"]);
            Some(json!({ "kind": "program", "id": id, "name": name, "bytes": self.programs.get(id)? }))
        });
        let mut items: Vec<Value> = files.chain(programs).filter(|item| item["bytes"] != 0).collect();
        items.sort_by_key(|item| std::cmp::Reverse(item["bytes"].as_u64()));
        items.truncate(MOST_LARGE);
        let mut away: Vec<Value> = self.away.iter().map(|(program, from)| json!({ "name": program["name"], "drive": from.split(':').next() })).collect();
        away.dedup();
        json!({ "items": items, "away": away, "later": self.later, "unread": self.unread })
    }
}

/// A kept folder whose files came along in the package.
fn is_in_package(file: &Value) -> bool {
    file["place"] == "package" && is_packed(file)
}

/// The page files of Windows, in bytes. They are deleted to win room, and Windows makes new ones.
pub fn page_files(root: &Path) -> Vec<(PathBuf, u64)> {
    let found = ntfs::PAGE_FILES.iter().filter_map(|name| find(root, &[name]));
    found.filter_map(|path| Some((path.clone(), path.symlink_metadata().ok().filter(|about| about.is_file())?.len()))).collect()
}

/* ---------- What goes along ---------- */

/// The list for the new system: the one of the package, or a new one, with the choices of the page.
/// What the page says nothing about is kept.
pub fn choose(found: &Value, wanted: &Value) -> Value {
    let mut list = found.clone();
    for (kind, key, flags) in [("files", "from", &["keep"][..]), ("programs", "id", &["keep", "data"][..])] {
        let mut known: Vec<Value> = list[kind].as_array().cloned().unwrap_or_default();
        // A list can have thousands of entries, and the page can speak of many of them.
        let mut places: HashMap<String, usize> = HashMap::new();
        for (at, item) in known.iter().enumerate() {
            places.entry(item[key].as_str().unwrap_or_default().to_lowercase()).or_insert(at);
        }
        for wish in wanted[kind].as_array().into_iter().flatten() {
            let Some(name) = wish[key].as_str() else { continue };
            let small = name.to_lowercase();
            let at = match places.get(&small).copied() {
                Some(at) => at,
                // A part of a folder that was chosen by itself. It goes where its folder goes.
                None if kind == "files" => {
                    let above = small.rmatch_indices('\\').find_map(|(end, _)| places.get(&small[..end]));
                    let Some(above) = above.map(|at| &known[*at]) else { continue };
                    let (folder, to) = (above["from"].as_str().unwrap_or_default(), above["to"].as_str().unwrap_or_default());
                    let Some(rest) = name.get(folder.len()..) else { continue };
                    let new = json!({ "from": name, "keep": true, "to": format!("{to}{}", rest.replace('\\', "/")), "place": above["place"] });
                    known.push(new);
                    places.insert(small, known.len() - 1);
                    known.len() - 1
                }
                None => continue,
            };
            for flag in flags {
                if let Some(value) = wish[*flag].as_bool() {
                    known[at][*flag] = value.into();
                }
            }
        }
        list[kind] = known.into();
    }
    // The new system names what this Windows has locked, and waits for none of it.
    let locked: Vec<Value> = all(&list, "programs").filter(|program| has_data(program)).flat_map(|program| all(program, "locked")).map(|from| json!({ "from": from, "why": LOCKED })).collect();
    if !locked.is_empty() {
        let left = all(&list, "left").cloned().chain(locked).collect();
        list["left"] = Value::Array(left);
    }
    list
}

/// The same words are in moving/package.rs of the new system.
const LOCKED: &str = "opens only in this Windows";

/// A list without a package. `drives` are the letters of the other drives, with their numbers.
pub fn found(root: &Path, drive: &str, serial: &str, drives: &[(char, &Part)], unclear: &mut Unclear) -> Value {
    let drives: Vec<Value> = drives.iter().map(|(letter, part)| json!({ "drive": letter, "serial": part.uuid })).collect();
    let programs = programs::list(root, drive);
    json!({
        "version": 1, "trial": false, "from": { "drive": drive, "serial": serial, "user": programs::user(root, drive), "drives": drives },
        "files": files(root, drive, unclear), "bare": programs.is_none(), "nobody": !programs::knows_person(root, drive), "programs": programs.unwrap_or_else(|| programs_in_menu(root)),
    })
}

/// The other partitions with the letters that this Windows gave to them.
pub fn drives<'a>(root: &Path, all: &'a [Disk]) -> Vec<(char, &'a Part)> {
    let letters = programs::letters(root);
    let mut found: Vec<(char, &Part)> = Vec::new();
    for disk in all.iter().filter(|_| !letters.is_empty()) {
        let first = crate::disks::first_sector(&disk.path);
        for part in disk.parts.iter().filter(|part| is_ntfs(&part.format) && !part.uuid.is_empty()) {
            let places = programs::place_on_disk(&first, crate::disks::start_of(&part.path), &crate::disks::number_of(&part.path));
            if let Some((letter, _)) = letters.iter().find(|(letter, place)| *letter != 'C' && places.contains(place) && !found.iter().any(|(other, _)| other == letter)) {
                found.push((*letter, part));
            }
        }
    }
    found.sort_by_key(|(letter, _)| *letter);
    found
}

/// Takes the programs out of a new list that are not on their drives any more. `folder` is for looking
/// into these drives.
pub fn without_gone(list: &mut Value, drives: &[(char, &Part)], folder: &Path) {
    for (letter, part) in drives {
        let start = format!("{letter}:\\");
        let is_wanted = all(list, "programs").flat_map(|program| all(program, "parts")).any(|part| part["from"].as_str().is_some_and(|from| from.starts_with(&start)));
        if let Some(opened) = Some(()).filter(|()| is_wanted).and_then(|()| Opened::new(&part.path, folder, false).ok()) {
            programs::without_gone(list, &letter.to_string(), &opened.place);
        }
    }
}

/* ---------- For the page ---------- */

fn is_ntfs(format: &str) -> bool {
    format == "ntfs"
}

/// A short look for the list of the disks. `folder` belongs to the installer alone.
pub fn glance(disk: &Disk, folder: &Path) -> Glance {
    let mut glance = Glance::default();
    for part in disk.parts.iter().filter(|part| disk.problem.is_none() && is_ntfs(&part.format)) {
        let Ok(opened) = Opened::new(&part.path, &folder.join("windows"), false) else { continue };
        if let Some(is_windows) = has_windows::look(&opened.place) {
            glance.windows.insert(part.path.clone(), is_windows || is_start(&opened.place));
            if is_windows && glance.region.0.is_empty() {
                glance.region = programs::region(&opened.place);
            }
            glance.back |= is_windows && Undo::load(&opened.place.join(UNDO)).is_some();
        }
    }
    let mut starts = disk.parts.iter().filter(|part| disk.problem.is_none() && part.format == "ext4" && part.label == START_LABEL);
    glance.installed = starts.find_map(|part| our_language(&part.path, &folder.join("start")));
    glance
}

/// The start menu is one of the last things that an installation writes.
fn our_language(part: &str, place: &Path) -> Option<String> {
    let shown = place.to_string_lossy();
    // Without its journal nothing is written, also after a hard stop.
    let command = plan::mount("ext4", "ro,noload,nosuid,nodev,noexec", part, &shown);
    let args: Vec<&str> = command[1..].iter().map(String::as_str).collect();
    if fs::create_dir_all(place).is_err() || run(&command[0], &args, 60).is_err() {
        return None;
    }
    let read = |name: &str| String::from_utf8_lossy(&fs::read(place.join("grub").join(name)).unwrap_or_default()).into_owned();
    let (menu, notes) = (read("grub.cfg"), read("grubenv"));
    let _ = run("umount", &[&shown], 60);
    menu.contains("--id 'universal-os'").then(|| language_in(&notes))
}

fn language_in(notes: &str) -> String {
    let language = notes.lines().find_map(|line| line.strip_prefix("uos_language=")).unwrap_or_default();
    language.chars().filter(char::is_ascii_lowercase).take(3).collect()
}

/// Looks into every partition with the format of Windows. `folder` belongs to the installer alone.
pub fn look(disk: &Disk, all: &[Disk], folder: &Path) -> Answer<Value> {
    let place = folder.join("windows");
    let table = crate::disks::table_of(&disk.path)?;
    let mut parts = Vec::new();
    let (mut packages, mut is_damaged) = (Vec::new(), false);
    let mut add = |path: &str, root: &Path| match package(root) {
        Ok(list) => packages.extend(list.map(|list| (path.to_owned(), list))),
        Err(()) => is_damaged = true,
    };
    for part in &disk.parts {
        let number = plan::number_of(&part.path, &disk.path).and_then(|number| number.parse::<u32>().ok());
        let mut about = json!({ "number": number, "name": part.label, "size": part.size, "format": part.format, "kind": "other" });
        if part.format == "BitLocker" {
            about["kind"] = "locked".into();
        } else if let Some(kind) = crate::disks::part_of_windows(part) {
            about["kind"] = kind.into();
        } else if is_ntfs(&part.format) {
            if let Ok(opened) = Opened::new(&part.path, &place, false) {
                if is_windows(&opened.place) {
                    about["kind"] = "windows".into();
                    let undo = Undo::load(&opened.place.join(UNDO));
                    let problem = if undo.as_ref().is_some_and(|undo| undo.is_switched(&table)) { Some(TAKEN.to_owned()) } else { disk.replace.clone().err() };
                    about["problem"] = problem.or(ntfs::state(&part.path)?).into();
                    about["freed"] = page_files(&opened.place).iter().map(|(_, size)| size).sum::<u64>().into();
                    about["back"] = undo.is_some().into();
                    let mut unclear = Unclear::default();
                    let drives = drives(&opened.place, all);
                    about["list"] = found(&opened.place, "C", &part.uuid, &drives, &mut unclear);
                    without_gone(&mut about["list"], &drives, &folder.join("other"));
                    let names = unclear.unreadable.iter().take(MOST_LARGE).map(|place| place.strip_prefix(&opened.place).unwrap_or(place).to_string_lossy().replace('/', "\\"));
                    about["unread"] = names.map(|name| format!("C:\\{name}")).collect();
                } else if is_start(&opened.place) {
                    about["kind"] = "start".into();
                } else {
                    about["kind"] = "files".into();
                }
                add(&part.path, &opened.place);
            }
        }
        parts.push(about);
    }
    let others = all.iter().filter(|other| other.id != disk.id && other.problem.is_none()).flat_map(|other| &other.parts);
    for part in others.filter(|part| is_ntfs(&part.format)) {
        if let Ok(opened) = Opened::new(&part.path, &place, false) {
            add(&part.path, &opened.place);
        }
    }
    let windows: Vec<(Option<u32>, &str)> = parts.iter().zip(&disk.parts).filter(|(about, _)| about["kind"] == "windows")
        .map(|(about, part)| (about["number"].as_u64().map(|number| number as u32), part.uuid.as_str())).collect();
    let is_foreign = !packages.is_empty();
    let package = packages.into_iter().find_map(|(path, list)| {
        let (number, _) = windows.iter().find(|(_, serial)| is_from(&list, serial))?;
        Some(json!({ "path": path, "windows": number, "list": list }))
    });
    Ok(json!({ "parts": parts, "foreign": is_foreign && package.is_none(), "damaged": is_damaged && package.is_none(), "package": package }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kept::tests::Sample;

    fn windows() -> Vec<(&'static str, usize)> {
        vec![
            ("WINDOWS/system32/config/SYSTEM", 1),
            ("Program Files/VLC/vlc.exe", 1),
            ("ProgramData/Microsoft/Windows/Start Menu/Programs/VLC/VLC media player.lnk", 1),
            ("ProgramData/Microsoft/Windows/Start Menu/Programs/VLC/Uninstall VLC.lnk", 1),
            ("ProgramData/Microsoft/Windows/Start Menu/Programs/Accessories/Paint.lnk", 1),
            ("Users/Default/Documents/x", 1),
            ("Users/Mona/Desktop/vlc media player.lnk", 1),
            ("Users/Mona/Desktop/Postman.lnk", 1),
            ("Users/Mona/Videos/a.mp4", 100),
            ("Users/Mona/Videos/Trip/b.mp4", 1000),
            ("Users/Mona/فيديو/c.mp4", 10_000),
            ("Users/Mona/AppData/Roaming/x/y", 5),
            ("Users/Mona/NTUSER.DAT", 9),
            ("Users/Public/Documents/z", 2),
            ("pagefile.sys", 50),
            ("film.mkv", 20),
            ("Work/plan.txt", 30),
            ("Universal OS Undo/undo.json", 1),
        ]
    }

    #[test]
    fn the_language_of_an_installed_system_is_in_the_notes_of_its_menu() {
        assert_eq!(language_in("# GRUB Environment Block\nuos_language=ar\nsaved_entry=x\n####"), "ar");
        assert_eq!(language_in("# GRUB Environment Block\n####"), "", "an older one wrote none down");
        assert_eq!(language_in("uos_language=../A r"), "r", "nothing but letters");
    }

    #[test]
    fn nothing_of_a_person_is_left_out() {
        let sample = Sample::new("files", &windows());
        assert!(is_windows(&sample.0));
        let all = files(&sample.0, "C", &mut Unclear::default());
        let to = |from: &str| all.iter().find(|file| file["from"] == from).and_then(|file| file["to"].as_str()).unwrap_or_default().to_owned();
        assert_eq!(to(r"C:\Users\Mona\Videos"), "~/Videos");
        assert_eq!(to(r"C:\Users\Mona\فيديو"), "~/From Windows/Mona/فيديو");
        assert_eq!(to(r"C:\Users\Public\Documents"), "~/From Windows/Public/Documents");
        assert_eq!(to(r"C:\film.mkv"), "~/From Windows/Drive C/film.mkv");
        assert_eq!(to(r"C:\Work"), "~/From Windows/Drive C/Work");
        assert!(to(r"C:\Users\Mona\AppData").contains("from-windows"));
        assert!(all.iter().all(|file| file["keep"] == true));
        let paths = all.iter().filter_map(|file| file["from"].as_str()).collect::<Vec<_>>().join("|").to_lowercase();
        for own in ["c:\\windows", "pagefile", "undo", "default", "ntuser", "program files"] {
            assert!(!paths.contains(own), "{own} in {paths}");
        }
    }

    #[test]
    fn programs_come_from_the_start_menu_once() {
        let sample = Sample::new("programs", &windows());
        let names: Vec<Value> = programs_in_menu(&sample.0).iter().map(|program| program["name"].clone()).collect();
        assert_eq!(names, ["Postman", "VLC media player"]);
    }

    #[test]
    fn what_windows_has_locked_is_named_when_the_program_stays() {
        let one = |id: &str| json!({ "id": id, "locked": [format!("C:\\{id}\\Local State")] });
        let list = json!({ "files": [], "programs": [one("a"), one("b"), one("c"), { "id": "d" }] });
        let chosen = choose(&list, &json!({ "programs": [{ "id": "b", "keep": false }, { "id": "c", "keep": true, "data": false }] }));
        assert_eq!(chosen["left"], json!([{ "from": "C:\\a\\Local State", "why": LOCKED }]));
        assert!(choose(&json!({ "files": [], "programs": [] }), &json!({}))["left"].is_null());
    }

    #[test]
    fn caches_of_a_program_need_no_room() {
        let c = Sample::new("no-room-for-caches", &[
            ("Users/Mona/AppData/Roaming/chat/Preferences", 1), ("Users/Mona/AppData/Roaming/chat/Cache/a", 1_000), ("Users/Mona/AppData/Roaming/chat/Local State", 100),
            ("Users/Mona/AppData/Roaming/chat/Storage/a", 10),
        ]);
        let list = json!({ "version": 1, "from": { "drive": "C" }, "files": [], "programs": [{ "id": "chat", "parts": [{ "kind": "data", "from": "C:\\Users\\Mona\\AppData\\Roaming\\chat", "in": null }] }] });
        assert_eq!(loaded(&list, &c, None, None).0, 11);
    }

    #[test]
    fn the_longest_path_decides_what_is_kept() {
        let sample = Sample::new("sizes", &windows());
        let count = |files: Value| {
            let all = super::count(&Choices::read(&files, "C"), &sample.0);
            (all.bytes, all.number)
        };
        assert_eq!(size(&sample.0, r"C:\Users\Mona\Videos", "C"), json!({ "bytes": 1100, "count": 2, "closed": 0, "unread": 0 }));
        assert_eq!(count(json!([{ "from": r"C:\users\mona\VIDEOS", "keep": true }, { "from": r"C:\Users\Mona\Videos\Trip", "keep": false }])), (100, 1));
        assert_eq!(count(json!([{ "from": r"C:\Users\Mona\Videos", "keep": false }, { "from": r"C:\Users\Mona\Videos\Trip\b.mp4", "keep": true }])), (1000, 1));
        assert_eq!(count(json!([{ "from": r"D:\Users\Mona\Videos", "keep": true }, { "from": r"C:\gone", "keep": true }])), (0, 0));
        assert_eq!(page_files(&sample.0).iter().map(|(_, size)| *size).collect::<Vec<_>>(), [50]);
    }

    fn loaded(list: &Value, windows: &Sample, package: Option<&Sample>, other: Option<&Sample>) -> (u64, Value) {
        let mut load = Load::new(list);
        load.add_windows(&windows.0);
        if let Some(package) = package {
            load.add_package(&package.0);
        }
        if let Some(other) = other {
            load.add_drive(&other.0, true);
        }
        (load.total(), load.describe())
    }

    #[test]
    fn a_package_on_another_drive_counts_with_all_its_folders() {
        let c = Sample::new("load-c", &windows());
        let package = Sample::new("load-package", &[
            ("data/vlc/1/a", 3000), ("data/vlc/2/vlc.exe", 40_000), ("data/gone/1/x", 7), ("signin/edge-1.uosmove", 500), ("signin/edge-2.uosmove", 600),
            ("signin/old.uosmove", 70), ("locked/index", 10), ("locked/0001", 90), ("files/D/Photos/p.jpg", 100_000), ("files/C/Work/plan.txt", 31),
        ]);
        let mut list = json!({ "from": { "drive": "C" }, "files": [
            { "from": r"C:\Users\Mona\Videos", "keep": true, "place": "stays" },
            { "from": r"C:\Work", "keep": true, "place": "package", "in": "files/C/Work" },
            { "from": r"D:\Photos", "keep": true, "place": "package", "in": "files/D/Photos" },
            { "from": r"D:\Stays", "keep": true, "place": "stays" },
        ], "programs": [
            { "id": "vlc", "name": "VLC", "keep": true, "data": true, "parts": [{ "kind": "data", "from": r"C:\Users\Mona\AppData\Roaming\x", "in": "data/vlc/1" }, { "kind": "program", "from": r"C:\Program Files\VLC", "in": "data/vlc/2" }] },
            { "id": "gone", "name": "Gone", "keep": false, "data": true, "parts": [{ "kind": "data", "from": r"C:\x", "in": "data/gone/1" }] },
            { "id": "edge", "name": "Edge", "keep": true, "data": true, "parts": [], "signin": [{ "in": "signin/edge-1.uosmove" }, { "in": "signin/edge-2.uosmove" }] },
            { "id": "old", "name": "Old", "keep": true, "data": true, "parts": [{ "kind": "registry", "from": r"HKCU\Software\Old", "in": null }], "signin": "signin/old.uosmove" },
        ] });
        // The work is in the package, so what lies on the drive does not count again.
        let files = 1100 + 31 + 100_000;
        assert_eq!(loaded(&list, &c, Some(&package), None).0, files + 43_000 + 1100 + 70 + 100);
        // Without its data only the program itself comes along.
        list["programs"][0]["data"] = false.into();
        list["programs"][2]["data"] = false.into();
        let (total, about) = loaded(&list, &c, Some(&package), None);
        assert_eq!(total, files + 40_000 + 70 + 100);
        assert_eq!(about["items"][0], json!({ "kind": "file", "from": r"D:\Photos", "bytes": 100_000 }));
        assert_eq!(about["items"][1], json!({ "kind": "program", "id": "vlc", "name": "VLC", "bytes": 40_000 }));
        // Without the data of any program, the closed files stay as well.
        list["programs"][3]["data"] = false.into();
        assert_eq!(loaded(&list, &c, Some(&package), None).0, files + 40_000);
    }

    #[test]
    fn a_part_inside_of_a_kept_folder_needs_no_room_of_its_own() {
        let c = Sample::new("load-inside", &windows());
        let part = json!({ "kind": "data", "from": r"C:\Users\Mona\Videos\Trip", "in": null });
        let list = |files: Value, program: Value| json!({ "from": { "drive": "C" }, "files": files, "programs": [program] });
        let program = |keep: bool, data: bool| json!({ "id": "x", "name": "X", "keep": keep, "data": data, "parts": [part] });
        let kept = json!([{ "from": r"C:\Users\Mona\Videos", "keep": true }, { "from": r"c:\users\mona\videos\trip", "keep": true }]);
        assert_eq!(loaded(&list(kept.clone(), program(true, true)), &c, None, None).0, 1100, "the second one is a clone");
        assert_eq!(loaded(&list(kept.clone(), program(true, false)), &c, None, None).0, 1100);
        assert_eq!(loaded(&list(kept.clone(), program(false, true)), &c, None, None).0, 1100);
        let without = json!([{ "from": r"C:\Users\Mona\Videos", "keep": true }, { "from": r"C:\Users\Mona\Videos\Trip", "keep": false }]);
        assert_eq!(loaded(&list(without.clone(), program(true, true)), &c, None, None).0, 100 + 1000);
        // The same when the part is packed.
        let package = Sample::new("load-inside-package", &[("data/x/1/a.mp4", 1000)]);
        let packed = json!({ "id": "x", "name": "X", "parts": [{ "kind": "data", "from": r"C:\Users\Mona\Videos\TRIP", "in": "data/x/1" }] });
        assert_eq!(loaded(&list(kept, packed.clone()), &c, Some(&package), None).0, 1100);
        assert_eq!(loaded(&list(without, packed), &c, Some(&package), None).0, 100 + 1000);
        // A cache in it that is left out of the files counts with the program alone, and so does the rest
        // of a part that is larger than what is kept.
        let cache = json!([{ "from": r"C:\Users\Mona\Videos", "keep": true }, { "from": r"C:\Users\Mona\Videos\Trip\Cache", "keep": false }]);
        fs::create_dir(c.0.join("Users/Mona/Videos/Trip/Cache")).unwrap();
        fs::write(c.0.join("Users/Mona/Videos/Trip/Cache/x"), [0; 30]).unwrap();
        assert_eq!(loaded(&list(cache, program(true, true)), &c, None, None).0, 1100 + 30);
        assert_eq!(loaded(&list(json!([]), program(true, true)), &c, None, None).0, 1030);
    }

    #[test]
    fn a_part_on_another_drive_counts_when_it_is_there() {
        let (c, d) = (Sample::new("load-c2", &[]), Sample::new("load-d", &[("tools/x/a", 70), ("Tools/x/b", 7)]));
        let list = json!({ "files": [], "programs": [{ "id": "x", "name": "X", "parts": [
            { "kind": "program", "from": r"D:\tools\x", "in": null }, { "kind": "data", "from": r"E:\Gone", "in": null }, { "kind": "data", "from": r"E:\..\x", "in": null },
        ] }] });
        let (total, about) = loaded(&list, &c, None, None);
        assert_eq!((total, about["away"].as_array().unwrap().len()), (0, 2));
        let (total, about) = loaded(&list, &c, None, Some(&d));
        assert_eq!((total, &about["later"]), (70, &json!(0)), "that drive can be gone later");
        assert_eq!(about["away"], json!([{ "name": "X", "drive": "E" }]));
        // A drive that stays needs no room now, and nothing of it is among the largest things.
        let mut load = Load::new(&list);
        load.add_windows(&c.0);
        load.add_drive(&d.0, false);
        let about = load.describe();
        assert_eq!((load.total(), &about["later"], &about["items"]), (0, &json!(70), &json!([])));
        assert_eq!(about["away"], json!([{ "name": "X", "drive": "E" }]));
        // What is packed counts at once, wherever it came from.
        let packed = json!({ "files": [], "programs": [{ "id": "x", "name": "X", "parts": [{ "kind": "program", "from": r"D:\tools\x", "in": "data/x/1" }] }] });
        let package = Sample::new("load-d-package", &[("data/x/1/a", 70)]);
        assert_eq!(loaded(&packed, &c, Some(&package), Some(&d)).0, 70);
    }

    #[test]
    fn what_cannot_be_read_is_counted() {
        use crate::kept::tests::BROKEN;
        let c = Sample::new("load-broken", &windows());
        let list = json!({ "files": [{ "from": r"C:\Users\Mona", "keep": true }], "programs": [{ "id": "x", "name": "X", "parts": [{ "kind": "data", "from": r"C:\Work", "in": null }] }] });
        BROKEN.set(vec![c.0.join("Users/Mona/Videos"), c.0.join("Work")]);
        let (_, about) = loaded(&list, &c, None, None);
        let sizes = size(&c.0, r"C:\Users\Mona", "C");
        let mut unclear = Unclear::default();
        found(&c.0, "C", "", &[], &mut unclear);
        BROKEN.set(Vec::new());
        assert_eq!((&about["unread"], &sizes["unread"]), (&json!(2), &json!(1)));
        assert_eq!(unclear.unreadable, [c.0.join("Users/Mona/Videos"), c.0.join("Work")]);
    }

    #[test]
    fn no_path_leads_out_of_the_package() {
        let none = Choices::read(&Value::Null, "C");
        let package = Sample::new("load-out", &[("data/x/1", 5), ("other/1", 9)]);
        std::os::unix::fs::symlink("/etc", package.0.join("data/link")).unwrap();
        for inside in ["data/../other/1", "other/1", "/etc/passwd", "data", "data/link", "data/link/passwd", "data//x", ""] {
            assert_eq!(packed(&package.0, &inside.into(), "data", None, &none), (0, 0), "{inside}");
        }
        assert_eq!(packed(&package.0, &"data/x/1".into(), "data", None, &none), (5, 0));
    }

    #[test]
    fn a_package_of_another_computer_is_told_apart() {
        let list = |serial: Value| json!({ "from": { "drive": "C", "serial": serial } });
        for good in ["DDCCBBAA", "ddcc-bbaa", "11223344DDCCBBAA"] {
            assert!(is_from(&list(good.into()), "11223344DDCCBBAA"), "{good}");
        }
        for bad in [json!("AABBCCDD"), json!(""), json!("AA"), Value::Null] {
            assert!(!is_from(&list(bad.clone()), "11223344DDCCBBAA"), "{bad}");
        }
        assert!(!is_from(&list("DDCCBBAA".into()), "DDCCBBAA"));
    }

    #[test]
    fn a_link_is_not_followed() {
        let sample = Sample::new("links", &[("Users/Mona/a", 1)]);
        std::os::unix::fs::symlink("/etc", sample.0.join("Users/Mona/out")).unwrap();
        assert!(inside(&sample.0, r"C:\Users\Mona\out", "C").is_err());
        assert_eq!(inside(&sample.0, r"C:\Users\Mona", "C").unwrap()["items"], json!([{ "from": r"C:\Users\Mona\a", "folder": false }]));
        assert_eq!(size(&sample.0, r"C:\Users\Mona", "C")["count"], 1);
    }

    #[test]
    fn only_a_partition_without_files_of_a_person_is_the_start() {
        let good = Sample::new("start", &[("Boot/BCD", 1), ("bootmgr", 1), ("BOOTNXT", 1), ("System Volume Information/x", 1)]);
        assert!(is_start(&good.0) && !is_windows(&good.0));
        let more = Sample::new("start-more", &[("Boot/BCD", 1), ("bootmgr", 1), ("photo.jpg", 1)]);
        assert!(!is_start(&more.0));
        assert!(!is_start(&Sample::new("start-none", &[("Boot/BCD", 1)]).0));
    }

    #[test]
    fn a_package_is_read_only_when_it_is_understood() {
        let sample = Sample::new("package", &[]);
        fs::create_dir_all(sample.0.join(PACKAGE)).unwrap();
        let put = |text: &str| {
            fs::write(sample.0.join(PACKAGE).join(LIST), text).unwrap();
            package(&sample.0)
        };
        assert!(put("{").is_err());
        assert!(put(r#"{"version":2,"files":[],"programs":[],"from":{"drive":"C"}}"#).is_err());
        assert!(put(r#"{"version":1,"files":[],"programs":[]}"#).is_err());
        assert!(put("\u{feff}{\"version\":1,\"files\":[],\"programs\":[],\"from\":{\"drive\":\"C\"}}").unwrap().is_some());
        // Whether something waits for the password is known without the disk of the package later.
        assert_eq!(package(&sample.0).unwrap().unwrap()["locked"], false);
        fs::create_dir_all(sample.0.join(PACKAGE).join("locked")).unwrap();
        fs::write(sample.0.join(PACKAGE).join("locked/index"), "x").unwrap();
        assert_eq!(package(&sample.0).unwrap().unwrap()["locked"], true);
        fs::remove_file(sample.0.join(PACKAGE).join(LIST)).unwrap();
        assert_eq!(package(&sample.0), Ok(None));
    }

    #[test]
    fn what_came_after_the_package_is_kept_too() {
        let sample = Sample::new("rest", &windows());
        let package = json!({ "from": { "drive": "C" }, "files": [
            { "from": r"C:\Users\Mona\videos", "keep": false, "to": "~/Videos" }, { "from": r"C:\Work\plan.txt", "keep": false, "to": "x" },
        ], "programs": [] });
        let list = crate::kept::with_rest(&package, &sample.0, &mut Unclear::default());
        let find = |from: &str| list["files"].as_array().unwrap().iter().filter(|file| file["from"].as_str().unwrap().eq_ignore_ascii_case(from)).collect::<Vec<_>>();
        assert_eq!(find(r"C:\Users\Mona\Videos").len(), 1, "that was decided");
        assert_eq!(find(r"C:\film.mkv")[0]["keep"], true);
        assert_eq!(find(r"C:\Work")[0]["keep"], true, "only one file of it was decided");
        assert_eq!(count(&Choices::read(&list["files"], "C"), &sample.0).number, 9);
    }

    /// What the program for Windows sends: every folder of a program for itself, and none for AppData.
    #[test]
    fn folders_of_programs_are_decided_one_by_one() {
        let sample = Sample::new("one-by-one", &[
            ("Users/Mona/Desktop/a", 1), ("Users/Mona/AppData/Roaming/Notes/n", 10), ("Users/Mona/AppData/Roaming/Notes/Cache/c", 100),
            ("Users/Mona/AppData/Roaming/vlc/v", 1000), ("Users/Mona/AppData/Local/Temp/t", 10_000), ("Users/Mona/AppData/Local/New/n", 100_000),
        ]);
        let from = |name: &str| format!(r"C:\Users\Mona\{name}");
        let package = json!({ "from": { "drive": "C" }, "files": [
            { "from": from("Desktop"), "keep": true, "to": "~/Desktop" }, { "from": from(r"AppData\Roaming\Notes"), "keep": true, "to": "~/n" },
            { "from": from(r"AppData\Roaming\vlc"), "keep": false, "to": "~/v" },
            { "from": from(r"AppData\Roaming\Notes\Cache"), "keep": false, "temporary": true, "to": "~/n/Cache" },
            { "from": from(r"AppData\Local\Temp"), "keep": false, "temporary": true, "to": "~/t" },
        ], "programs": [{ "id": "notes", "parts": [{ "kind": "data", "from": from(r"AppData\Roaming\Notes"), "in": null }] }] });
        let mut unclear = Unclear::default();
        let list = crate::kept::with_rest(&package, &sample.0, &mut unclear);
        let bytes = |list: &Value| count(&Choices::read(&list["files"], "C"), &sample.0).bytes;
        // Nobody has decided about the new folder. The cache counts with the program that needs it.
        assert_eq!((bytes(&list), loaded(&list, &sample, None, None).0), (100_011, 100_111));
        let without = json!({ "files": [{ "from": from("AppData").to_uppercase(), "keep": false }, { "from": from(r"AppData\Roaming\Notes"), "keep": false }] });
        assert_eq!(bytes(&choose(&list, &without)), 1);
        // A name that differs only in its letters is the same entry, also outside of the English ones.
        let list = json!({ "files": [{ "from": r"C:\Été", "keep": true }] });
        assert_eq!(choose(&list, &json!({ "files": [{ "from": r"C:\ÉTÉ", "keep": false }] }))["files"], json!([{ "from": r"C:\Été", "keep": false }]));
    }

    #[test]
    fn what_the_page_does_not_name_is_kept() {
        let list = json!({ "version": 1, "files": [
            { "from": r"C:\Users\Mona\Videos", "keep": true, "to": "~/Videos", "place": "stays" }, { "from": r"C:\Work", "keep": true, "to": "~/From Windows/Work", "place": "stays" },
        ], "programs": [{ "id": "vlc", "name": "VLC", "keep": true, "data": true, "parts": [] }] });
        let wanted = json!({
            "files": [{ "from": r"c:\work", "keep": false }, { "from": r"C:\Users\Mona\Videos\Trip\a.mp4", "keep": false }, { "from": r"C:\Windows", "keep": true }],
            "programs": [{ "id": "vlc", "data": false }, { "id": "unknown", "keep": true }],
        });
        let chosen = choose(&list, &wanted);
        assert_eq!(chosen["files"].as_array().unwrap().len(), 3, "{chosen}");
        assert_eq!((&chosen["files"][0]["keep"], &chosen["files"][1]["keep"]), (&json!(true), &json!(false)));
        assert_eq!((&chosen["files"][2]["to"], &chosen["files"][2]["keep"]), (&json!("~/Videos/Trip/a.mp4"), &json!(false)));
        assert_eq!((&chosen["programs"][0]["keep"], &chosen["programs"][0]["data"]), (&json!(true), &json!(false)));
        assert_eq!(chosen["programs"].as_array().unwrap().len(), 1);
        assert_eq!(choose(&list, &Value::Null), list);
    }
}
