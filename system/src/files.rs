//! The files of the user. Every path has to be inside the home folder, or on a disk that is
//! plugged in: "/disk:3/Pictures" is a folder on the disk with the number 3, see disks.rs.

use crate::alias;
use crate::carry::{self, move_new};
use crate::disks;
use crate::looks;
use crate::pictures;
use crate::properties::{is_read_only, refuse_read_only};
use crate::run::{run, Answer};
use crate::tags;
use crate::traces;
use crate::vault;
use serde_json::{json, Value};
use std::fs;
use std::io::Read;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

#[cfg(test)]
thread_local! {
    /// The home folder of one test.
    pub static HOME: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

pub fn home() -> PathBuf {
    #[cfg(test)]
    if let Some(home) = HOME.with_borrow(Clone::clone) {
        return home;
    }
    std::env::var_os("HOME").map_or_else(|| "/".into(), PathBuf::from)
}

/// The beginning of a path on a disk. No path inside the home folder starts like this.
pub const DISK: &str = "/disk:";

pub fn why(error: std::io::Error) -> String {
    use std::io::ErrorKind::*;
    match error.raw_os_error() {
        Some(libc::EIO | libc::ENXIO | libc::ENODEV) => return "The disk cannot be read. It is damaged, or it was disconnected".into(),
        Some(
            libc::EHOSTDOWN | libc::EHOSTUNREACH | libc::ENETDOWN | libc::ENETUNREACH | libc::ENOTCONN | libc::ETIMEDOUT | libc::ECONNREFUSED
            | libc::ECONNRESET | libc::ECONNABORTED | libc::ESTALE,
        ) => return "The server does not respond. Check the network, or connect again".into(),
        Some(libc::EINVAL | libc::ENAMETOOLONG | libc::EILSEQ) => return "This name cannot be used here".into(),
        // A file has the name now that a folder on the way had.
        Some(libc::ENOTDIR) => return "This item no longer exists".into(),
        Some(libc::ELOOP) => return "This item is only a link to another place, and links are not followed on a disk".into(),
        _ => {}
    }
    match error.kind() {
        NotFound => "This item no longer exists".into(),
        ReadOnlyFilesystem => "This disk is read only".into(),
        FileTooLarge => "This file is too large for this disk. Disks with the format FAT32 only support files of up to 4 GB".into(),
        PermissionDenied => "You are not allowed to change this item".into(),
        AlreadyExists => "There is already an item with this name".into(),
        StorageFull => "The disk is full".into(),
        _ => error.to_string(),
    }
}

/// The passwords of Mail are here, and the page never needs them.
const PRIVATE: &str = ".config/universal-os/mail";
/// The key by which linked phones know this computer. See phone/.
const PRIVATE_KEY: &str = ".config/universal-os/phone";
/// The passwords of servers. See servers/mod.rs.
const PRIVATE_SERVERS: &str = ".config/universal-os/servers";
/// The password of the backup.
const PRIVATE_BACKUP: &str = ".config/universal-os/backup";
const ALL_PRIVATE: [&str; 4] = [PRIVATE, PRIVATE_KEY, PRIVATE_SERVERS, PRIVATE_BACKUP];

/// Whether something in a list is a private folder. Lists and searches leave those out.
pub fn is_private(path: &Path) -> bool {
    ALL_PRIVATE.iter().any(|private| path.ends_with(private))
}

/// Refuses the private folder, what is in it, and the folders around it: whoever could move or
/// copy one of those would take it along. The files next to it can still be used.
fn refuse_private(home: &Path, full: &Path) -> Answer<()> {
    for private in ALL_PRIVATE.map(|private| home.join(private)) {
        if full.starts_with(&private) || (full != home && private.starts_with(full)) {
            return Err("This place cannot be opened".into());
        }
    }
    Ok(())
}

/// Where a path of the page begins: the home folder, or a disk. The page can only name disks that
/// are open at the moment.
struct Root {
    path: PathBuf,
    disk: bool,
}

fn root_of(path: &str) -> Answer<(Root, &Path)> {
    let Some(rest) = path.strip_prefix(DISK) else {
        return Ok((Root { path: home().canonicalize().map_err(why)?, disk: false }, Path::new(path)));
    };
    let (id, rest) = rest.split_once('/').unwrap_or((rest, ""));
    Ok((Root { path: disks::root(id)?.canonicalize().map_err(why)?, disk: true }, Path::new(rest)))
}

impl Root {
    /// The last check of every path, after all links in it were followed.
    fn check(&self, full: PathBuf) -> Answer<PathBuf> {
        if !full.starts_with(&self.path) {
            return Err(if self.disk { "This place is outside the disk" } else { "This place is outside your files" }.into());
        }
        if !self.disk {
            refuse_private(&self.path, &full)?;
        }
        Ok(full)
    }
}

/// Turns "Documents/plan.txt" into a full path. Links that lead out of the home folder, or out
/// of the disk, are refused.
pub fn inside(path: &str) -> Answer<PathBuf> {
    let (root, relative) = root_of(path)?;
    if relative.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err("This place cannot be opened".into());
    }
    let full = root.path.join(relative);
    let Some(name) = full.file_name().filter(|_| full != root.path) else { return root.check(root.path.clone()) };
    // The folder can have been a link, so its real place counts.
    let folder = full.parent().unwrap_or(&root.path).canonicalize().map_err(why)?;
    root.check(folder.join(name))
}

/// The same for something that is read or listed, where the last part may be a link too.
pub fn existing(path: &str) -> Answer<PathBuf> {
    root_of(path)?.0.check(inside(path)?.canonicalize().map_err(why)?)
}

/// A folder that is only looked into. The folders around the private ones can be seen, without them.
pub fn listable(path: &str) -> Answer<PathBuf> {
    existing(path).or_else(|reason| {
        let (root, relative) = root_of(path)?;
        if root.disk || relative.components().any(|part| !matches!(part, Component::Normal(_))) {
            return Err(reason);
        }
        let full = root.path.join(relative).canonicalize().map_err(why)?;
        let is_inside_private = ALL_PRIVATE.iter().any(|private| full.starts_with(root.path.join(private)));
        if full.starts_with(&root.path) && !is_inside_private { Ok(full) } else { Err(reason) }
    })
}

/// A folder on the disk of the system. Links are only made there, because on other disks they
/// are not followed.
pub fn folder_at_home(path: &str) -> Answer<PathBuf> {
    if path.starts_with(DISK) {
        return Err("This is only possible on the disk of the system".into());
    }
    existing(path).and_then(|folder| if folder.is_dir() { Ok(folder) } else { Err("This is not a folder".into()) })
}

/// How the page calls a full path, or nothing when it is no place that the page can use.
pub fn page_path(full: &Path) -> Option<String> {
    let full = full.canonicalize().ok()?;
    let home = home().canonicalize().ok()?;
    if let Ok(rest) = full.strip_prefix(&home) {
        refuse_private(&home, &full).ok()?;
        return rest.to_str().map(str::to_owned);
    }
    disks::roots().into_iter().find_map(|(id, top)| {
        let rest = full.strip_prefix(top.canonicalize().ok()?).ok()?.to_str()?;
        Some(format!("{DISK}{id}/{rest}").trim_end_matches('/').to_owned())
    })
}

/// The same for an item that can be an alias, which is itself then and not what it stands for.
pub fn page_path_of(full: &Path) -> Option<String> {
    let folder = page_path(full.parent()?)?;
    let name = full.file_name()?.to_str()?;
    Some(if folder.is_empty() { name.to_owned() } else { format!("{folder}/{name}") })
}

/// The same for something that is moved or deleted. A disk itself is not an item.
pub fn item(path: &str) -> Answer<PathBuf> {
    let full = inside(path)?;
    if full == root_of(path)?.0.path { Err("This item cannot be moved".into()) } else { Ok(full) }
}

/// Opens a file for reading. A pipe or a device would never come to an end.
fn open(path: &str) -> Answer<fs::File> {
    let full = existing(path)?;
    if !full.metadata().map_err(why)?.is_file() {
        return Err("This is not a file".into());
    }
    fs::File::open(full).map_err(why)
}

pub fn good_name(name: &str) -> Answer<&str> {
    let name = name.trim();
    if name.is_empty() || name.starts_with('.') || name.len() > 250 || name.contains(['/', '\0']) {
        return Err("This name cannot be used".into());
    }
    Ok(name)
}

/// A name has at most so many bytes on the usual disks. An Arabic letter takes two of them.
const LONGEST_NAME: usize = 255;

/// "Plan.txt", then "Plan 2.txt" and so on.
pub fn names(name: &str) -> impl Iterator<Item = String> + '_ {
    names_up_to(name, LONGEST_NAME)
}

/// The same, where a name can have only so many bytes. Longer ones lose the end of their first part.
fn names_up_to(name: &str, most: usize) -> impl Iterator<Item = String> + '_ {
    let (base, end) = match name.rfind('.') {
        // Something longer is no kind of file.
        Some(at) if at > 0 && name.len() - at < 20 => name.split_at(at),
        _ => (name, ""),
    };
    let first = if name.len() > most { fitting(base, "", end, most) } else { name.to_owned() };
    std::iter::once(first).chain((2..).map(move |count| fitting(base, &format!(" {count}"), end, most)))
}

fn fitting(base: &str, number: &str, end: &str, most: usize) -> String {
    let mut length = base.len().min(most.saturating_sub(number.len() + end.len()));
    while !base.is_char_boundary(length) {
        length -= 1;
    }
    format!("{}{number}{end}", &base[..length])
}

/// "Plan.txt" becomes "Plan 2.txt" when there is one already.
pub fn free(folder: &Path, name: &str) -> PathBuf {
    names(name).map(|name| folder.join(name)).find(|path| path.symlink_metadata().is_err()).unwrap()
}

pub fn kind_of(path: &Path, is_folder: bool) -> &'static str {
    if is_folder {
        return "folder";
    }
    let end = path.extension().and_then(|end| end.to_str()).unwrap_or_default().to_ascii_lowercase();
    match end.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "svg" | "bmp" => "picture",
        "mp3" | "ogg" | "oga" | "opus" | "flac" | "m4a" | "wav" | "aac" => "audio",
        "mp4" | "webm" | "mkv" | "mov" | "m4v" | "ogv" => "video",
        "txt" | "md" | "log" | "csv" | "tsv" | "json" | "xml" | "ini" | "conf" | "cfg" | "toml" | "yaml" | "yml" | "sh"
        | "py" | "js" | "mjs" | "jsx" | "tsx" | "css" | "rs" | "c" | "h" | "cpp" | "hpp" | "java" | "kt" | "go" | "rb"
        | "php" | "lua" | "sql" | "tex" | "srt" | "diff" | "patch" => "text",
        "exe" | "msi" | "apk" | "deb" => "installer",
        _ => "file",
    }
}

pub fn describe(path: &Path) -> Option<Value> {
    let name = path.file_name()?.to_str()?;
    let own = path.symlink_metadata().ok()?;
    // What an alias stands for can be gone. The alias is still there and can be deleted.
    let about = path.metadata().or_else(|_| path.symlink_metadata()).ok()?;
    let original = if own.is_symlink() { path.canonicalize().unwrap_or_else(|_| path.into()) } else { path.into() };
    let time = |time: std::io::Result<std::time::SystemTime>| {
        time.ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map(|time| time.as_millis() as u64)
    };
    let mut item = json!({
        "name": name, "kind": kind_of(&original, about.is_dir()), "bytes": about.len(),
        "modified": time(about.modified()), "created": time(about.created()).or(time(about.modified())),
        "tags": tags::of(path), "look": looks::of(path, &own),
    });
    if is_read_only(path) {
        item["readOnly"] = true.into();
    }
    alias::describe(path, &own, &mut item);
    if own.is_dir() {
        if let Some(state) = vault::state(path) {
            item["lock"] = state.into();
        }
        if vault::hide::is_hidden(path) {
            item["hidden"] = true.into();
        }
    }
    Some(item)
}

/// A link on a disk. It is shown, so that it can be deleted, but nothing behind it is looked at.
fn describe_link(entry: &fs::DirEntry) -> Option<Value> {
    let time = entry.metadata().ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    Some(json!({ "name": entry.file_name().to_str()?, "kind": "file", "bytes": 0, "modified": time, "created": time, "tags": [] }))
}

fn describe_all(folder: &Path, on_disk: bool, hidden: bool) -> std::io::Result<Vec<Value>> {
    let is_hidden = |entry: &fs::DirEntry| entry.file_name().as_bytes().starts_with(b".") || OF_WINDOWS.iter().any(|name| entry.file_name().eq_ignore_ascii_case(name));
    let look = |entry: fs::DirEntry| {
        let mut item = match entry.file_type() {
            Ok(kind) if on_disk && kind.is_symlink() => describe_link(&entry),
            _ => describe(&entry.path()),
        }?;
        if is_hidden(&entry) {
            item["hidden"] = true.into();
        }
        Some(item)
    };
    let shown = |entry: &fs::DirEntry| (hidden || !is_hidden(entry)) && !is_private(&entry.path());
    if !on_disk {
        return Ok(fs::read_dir(folder)?.flatten().filter(shown).filter_map(look).collect());
    }
    // A server or a disk that has just gone away must not look like an empty folder.
    let mut problem = None;
    let entries = fs::read_dir(folder)?.collect::<std::io::Result<Vec<_>>>()?;
    let items: Vec<Value> = entries.into_iter().filter(shown).filter_map(|entry| {
        let path = entry.path();
        look(entry).or_else(|| {
            problem = path.symlink_metadata().err().filter(|error| error.kind() != std::io::ErrorKind::NotFound).or(problem.take());
            None
        })
    }).collect();
    match problem {
        Some(error) if items.is_empty() => Err(error),
        _ => Ok(items),
    }
}

/// Windows writes these into folders for itself and hides them there.
const OF_WINDOWS: [&str; 3] = ["desktop.ini", "Thumbs.db", "ehthumbs.db"];

/// Folders that systems make for themselves at the top of a disk.
const OF_SYSTEMS: [&str; 3] = ["System Volume Information", "$RECYCLE.BIN", "lost+found"];

/// What is in a folder. The names that begin with a dot are only in the list when they are asked for.
pub fn list(path: &str, hidden: bool) -> Answer<Value> {
    let on_disk = path.starts_with(DISK);
    let full = listable(path)?;
    if vault::is_locked(&full) {
        return Err(vault::CLOSED.into());
    }
    let mut items = describe_all(&full, on_disk, hidden).map_err(why)?;
    if !hidden {
        items.retain(|item| item["hidden"] != true);
    }
    if on_disk && !path[DISK.len()..].contains('/') {
        items.retain(|item| !OF_SYSTEMS.iter().any(|name| item["name"].as_str().is_some_and(|own| own.eq_ignore_ascii_case(name))));
    }
    items.sort_by_key(|item| item["name"].as_str().unwrap_or_default().to_lowercase());
    Ok(items.into())
}

/// So many pictures or songs are told at most, and then the newest ones.
const MOST_COLLECTED: usize = 50_000;
/// The pictures of an older computer often lie in a copy of all its folders.
const DEEPEST: usize = 30;

/// Pictures or music in a folder and in the folders below it, newest first.
pub fn collect(path: &str, kind: &str) -> Answer<Value> {
    collect_newest(path, kind, MOST_COLLECTED)
}

fn collect_newest(path: &str, kind: &str, most: usize) -> Answer<Value> {
    let root = existing(path)?;
    let mut all = Vec::new();
    let mut folders = vec![(root.clone(), 0)];
    while let Some((folder, depth)) = folders.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let Ok(about) = entry.file_type() else { continue };
            if entry.file_name().as_bytes().starts_with(b".") || about.is_symlink() {
                continue;
            }
            let full = entry.path();
            if about.is_dir() {
                if depth < DEEPEST && !vault::hide::is_hidden(&full) {
                    folders.push((full, depth + 1));
                }
            } else if kind_of(&full, false) == kind {
                all.push((entry.metadata().and_then(|about| about.modified()).ok(), full));
            }
        }
    }
    all.sort_by_key(|(time, _)| std::cmp::Reverse(*time));
    let one = |(_, full): (_, PathBuf)| {
        let (mut item, place) = (describe(&full)?, full.strip_prefix(&root).ok()?.to_str()?);
        item["path"] = if path.is_empty() { place.into() } else { format!("{path}/{place}").into() };
        Some(item)
    };
    Ok(all.into_iter().take(most).filter_map(one).collect::<Vec<_>>().into())
}

pub fn make_folder(path: &str, name: &str) -> Answer<Value> {
    let full = free(&existing(path)?, good_name(name)?);
    fs::create_dir(&full).map_err(why)?;
    Ok(name_of(&full))
}

pub fn name_of(path: &Path) -> Value {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).into()
}

/// Moves an item, also to another disk. There it is copied first, and deleted here only when
/// everything has arrived.
fn move_to(from: &Path, to: &Path) -> Answer<()> {
    let moving = vault::before_move(from)?;
    move_away(from, to)?;
    moving.arrived(to);
    Ok(())
}

fn move_away(from: &Path, to: &Path) -> Answer<()> {
    match move_new(from, to) {
        Err(error) if error.raw_os_error() == Some(libc::EXDEV) => {
            carry::copy_new(from, to)?;
            carry::settle(to)?;
            carry::remove_copied(from, to).map_err(|error| {
                format!("Everything was copied, but the original could not be deleted: {}", why(error))
            })
        }
        result => result.map_err(why),
    }
}

/// Some disks do not tell "plan.txt" from "Plan.txt", and then the item is in its own way.
fn changes_only_letters(full: &Path, new: &Path) -> bool {
    let number = |path: &Path| path.symlink_metadata().map(|about| (about.dev(), about.ino())).ok();
    let small = |path: &Path| path.file_name().map(|name| name.to_string_lossy().to_lowercase());
    full != new && small(full) == small(new) && number(new).is_some() && number(full) == number(new)
}

pub fn rename(path: &str, name: &str) -> Answer<Value> {
    let full = item(path)?;
    refuse_read_only(&full)?;
    crate::servers::settle(&full)?;
    let folder = full.parent().ok_or("This item has no folder")?;
    // A dot hides an item. Get Info puts one in front, and hidden items keep theirs.
    let old = full.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    let shown = name.trim().strip_prefix('.').filter(|rest| *rest == old || old.starts_with('.'));
    good_name(shown.unwrap_or(name))?;
    let wanted = folder.join(name.trim());
    if changes_only_letters(&full, &wanted) {
        let between = free(folder, ".universal-os-rename");
        vault::close_below(&full)?;
        move_new(&full, &between).map_err(why)?;
        return match move_new(&between, &wanted) {
            Ok(()) => Ok(name_of(&wanted)),
            Err(error) => move_new(&between, &full).and(Err(error)).map_err(why),
        };
    }
    let new = free(folder, name.trim());
    move_to(&full, &new)?;
    Ok(name_of(&new))
}

/// What a copy is made of. The copy of an alias is another alias. On a disk links are not
/// followed, so what goes there is the file itself.
pub fn source(path: &str, with_disk: bool) -> Answer<PathBuf> {
    let full = item(path)?;
    let is_link = full.symlink_metadata().is_ok_and(|about| about.is_symlink());
    if is_link && !with_disk { Ok(full) } else { existing(path) }
}

pub fn duplicate(path: &str) -> Answer<Value> {
    let full = source(path, path.starts_with(DISK))?;
    let name = full.file_name().and_then(|name| name.to_str()).ok_or("This name cannot be used")?;
    let (base, end) = match name.rfind('.') {
        Some(at) if at > 0 => name.split_at(at),
        _ => (name, ""),
    };
    let new = free(full.parent().ok_or("This item has no folder")?, &format!("{base} copy{end}"));
    copy_to(&full, &new, path.starts_with(DISK))?;
    Ok(name_of(&new))
}

/// Copies a file or a whole folder with its dates and tags. Half a copy is removed again.
fn copy_to(from: &Path, to: &Path, with_disk: bool) -> Answer<()> {
    // The copy of an open folder with a password would be a plain one.
    vault::close_below(from)?;
    carry::copy_by(from, to, &carry::Way { passed: &|_| true, stays: !with_disk })?;
    if with_disk {
        return crate::servers::settle(to);
    }
    Ok(())
}

/// Puts a copy of an item into another folder and returns its name there.
pub fn copy(path: &str, folder_name: &str) -> Answer<Value> {
    let with_disk = [path, folder_name].iter().any(|path| path.starts_with(DISK));
    let full = source(path, with_disk)?;
    let name = full.file_name().and_then(|name| name.to_str()).ok_or("This name cannot be used")?;
    let new = free(&existing(folder_name)?, name);
    copy_to(&full, &new, with_disk)?;
    Ok(name_of(&new))
}

/// Copies a file of the user for Mail. The size is checked again when it is read.
pub fn copy_out(path: &str, to: &Path) -> Answer<()> {
    let full = existing(path)?;
    let about = full.metadata().map_err(why)?;
    if !about.is_file() || about.len() > 25 << 20 {
        return Err("Only files of up to 25 MB can be attached to a message".into());
    }
    fs::copy(full, to).map(drop).map_err(why)
}

/// Copies something that another app brought from outside of the files of the user.
pub fn copy_in(from: &Path, folder: &str) -> Answer<Value> {
    let from = from.canonicalize().map_err(why)?;
    // What the page cannot see at home stays unseen, whatever way it comes.
    if home().canonicalize().is_ok_and(|home| from.starts_with(home)) {
        return Err("This file belongs to the settings of an app. Save it from that app instead".into());
    }
    let name = from.file_name().and_then(|name| name.to_str()).ok_or("This name cannot be used")?;
    let new = free(&existing(folder)?, name);
    copy_to(&from, &new, folder.starts_with(DISK))?;
    Ok(name_of(&new))
}

/// Moves a file that Mail made to the files of the user and returns its name there.
pub fn take_in(from: &Path, folder: &str, name: &str) -> Answer<Value> {
    let new = free(&existing(folder)?, good_name(name)?);
    move_to(from, &new)?;
    Ok(name_of(&new))
}

/// Moves an item into another folder and returns its name there. `name` can be another one, or
/// empty.
pub fn move_into(path: &str, folder: &str, name: &str) -> Answer<Value> {
    let full = item(path)?;
    let folder = existing(folder)?;
    let old = full.file_name().and_then(|name| name.to_str()).ok_or("This name cannot be used")?;
    let name = if name.is_empty() { old } else { good_name(name)? };
    if folder.starts_with(&full) {
        return Err("A folder cannot be placed in itself".into());
    }
    if full.parent() == Some(&*folder) {
        return Ok(name.into());
    }
    refuse_read_only(&full)?;
    let new = free(&folder, name);
    crate::servers::settle(&full)?;
    move_to(&full, &new)?;
    Ok(name_of(&new))
}

/* ---------- Trash, in the folder and format that all desktops share ---------- */

pub fn encode(path: &Path) -> String {
    let safe = |byte: &u8| byte.is_ascii_alphanumeric() || b"/-_.~".contains(byte);
    path.as_os_str().as_bytes().iter().map(|byte| if safe(byte) { (*byte as char).to_string() } else { format!("%{byte:02X}") }).collect()
}

fn decode(text: &str) -> PathBuf {
    let mut bytes = Vec::new();
    let mut rest = text.as_bytes();
    while let [first, after @ ..] = rest {
        let value = after.get(..2).and_then(|two| u8::from_str_radix(std::str::from_utf8(two).ok()?, 16).ok());
        match (first, value) {
            (b'%', Some(value)) => {
                bytes.push(value);
                rest = &after[2..];
            }
            _ => {
                bytes.push(*first);
                rest = after;
            }
        }
    }
    PathBuf::from(std::ffi::OsString::from(String::from_utf8_lossy(&bytes).into_owned()))
}

/// The Trash of the home folder, or the one that a disk brings along, so that nothing has to be
/// copied to be thrown away. A folder with a password has one too: its files never leave it.
struct Bin {
    folder: PathBuf,
    /// Number and top folder of the disk.
    disk: Option<(u32, PathBuf)>,
}

/// Disks and phones have smaller numbers than the folders with a password.
const FIRST_FOLDER: u32 = 1 << 31;

impl Bin {
    fn of_home() -> Self {
        Bin { folder: home().join(".local/share/Trash"), disk: None }
    }

    fn of_disk(id: u32, top: PathBuf) -> Self {
        Bin { folder: top.join(format!(".Trash-{}", unsafe { libc::getuid() })), disk: Some((id, top)) }
    }

    fn of_folder(top: PathBuf) -> Self {
        let sum = top.as_os_str().as_bytes().iter().fold(7u32, |sum, byte| sum.wrapping_mul(31).wrapping_add(u32::from(*byte)));
        Self::of_disk(FIRST_FOLDER | sum, top)
    }

    fn all() -> Vec<Self> {
        let disks = disks::roots().into_iter().map(|(id, top)| Self::of_disk(id, top));
        let folders = vault::cipher::all_open().into_iter().filter(|top| page_path(top).is_some()).map(Self::of_folder);
        std::iter::once(Self::of_home()).chain(disks.chain(folders).filter(Self::is_there)).collect()
    }

    /// How the page calls the folder with the items.
    fn page_place(&self) -> Option<String> {
        let (id, top) = self.disk.as_ref()?;
        if *id >= FIRST_FOLDER {
            return page_path(&self.files());
        }
        Some(format!("{DISK}{id}/{}", self.files().strip_prefix(top).ok()?.display()))
    }

    fn find(disk: Option<u64>) -> Answer<Self> {
        match disk {
            None => Ok(Self::of_home()),
            Some(id) => Self::all().into_iter().find(|bin| bin.id().map(u64::from) == Some(id)).ok_or_else(|| "This disk is no longer available".into()),
        }
    }

    fn id(&self) -> Option<u32> {
        self.disk.as_ref().map(|(id, _)| *id)
    }

    fn files(&self) -> PathBuf {
        self.folder.join("files")
    }

    fn info(&self) -> PathBuf {
        self.folder.join("info")
    }

    /// On a disk from somewhere else, each folder could be a link to other files.
    fn is_real(&self, folder: &Path) -> bool {
        let about = if self.disk.is_some() { folder.symlink_metadata() } else { folder.metadata() };
        about.is_ok_and(|about| about.is_dir())
    }

    fn is_there(&self) -> bool {
        [self.folder.clone(), self.files(), self.info()].iter().all(|folder| self.is_real(folder))
    }

    fn make(&self) -> std::io::Result<()> {
        let mut maker = fs::DirBuilder::new();
        maker.mode(0o700).recursive(self.disk.is_none());
        for folder in [self.folder.clone(), self.files(), self.info()] {
            match maker.create(&folder) {
                Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => return Err(error),
                // Looked at before anything is made inside of it.
                _ if !self.is_real(&folder) => return Err(std::io::ErrorKind::NotADirectory.into()),
                _ => {}
            }
        }
        Ok(())
    }

    /// Deletes everything in it. An item that stays keeps its note, so it can still be put back.
    fn empty(&self, remove: &dyn Fn(&Path) -> std::io::Result<()>) -> std::io::Result<()> {
        let mut result = Ok(());
        for entry in fs::read_dir(self.files()).into_iter().flatten().flatten() {
            result = remove(&entry.path()).and(result);
        }
        for entry in fs::read_dir(self.info()).into_iter().flatten().flatten() {
            let item = entry.file_name().to_str().and_then(|name| name.strip_suffix(".trashinfo")).map(|name| self.files().join(name));
            if item.is_none_or(|item| item.symlink_metadata().is_err()) {
                result = fs::remove_file(entry.path()).or_else(|_| fs::remove_dir_all(entry.path())).and(result);
            }
        }
        result
    }

    /// Writes the note about an item under a name that is not taken, and returns note and place.
    fn note(&self, name: &str, text: &str) -> std::io::Result<(PathBuf, PathBuf)> {
        // The note has a longer name than the item, and it knows the right one.
        for name in names_up_to(name, LONGEST_NAME - ".trashinfo".len()) {
            let (note, place) = (self.info().join(format!("{name}.trashinfo")), self.files().join(&name));
            // Never written through a link that is already there.
            match fs::File::create_new(&note) {
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                file if place.symlink_metadata().is_err() => {
                    let written = file.and_then(|mut file| std::io::Write::write_all(&mut file, text.as_bytes()));
                    return written.map(|()| (note.clone(), place)).inspect_err(|_| drop(fs::remove_file(&note)));
                }
                _ => drop(fs::remove_file(&note)),
            }
        }
        unreachable!("there is always another number")
    }
}

/// Whether what is in a folder can go into a Trash.
pub fn has_trash(path: &str) -> bool {
    let id = path.strip_prefix(DISK).and_then(|rest| rest.split('/').next()?.parse().ok());
    id.is_none_or(|id| root_of(path).is_ok_and(|(root, _)| Bin::of_disk(id, root.path).make().is_ok()))
}

pub fn is_on_disk(path: &str) -> bool {
    path.starts_with(DISK)
}

/// Puts an item into the Trash. Where a disk has no place for one, nothing happens and the
/// answer says so, because then the page has to ask before the item is deleted.
pub fn throw_away(path: &str) -> Answer<Value> {
    let full = item(path)?;
    let name = full.file_name().and_then(|name| name.to_str()).ok_or("This item cannot be moved")?;
    if full.symlink_metadata().is_err() {
        return Err("This item no longer exists".into());
    }
    refuse_read_only(&full)?;
    let id = path.strip_prefix(DISK).and_then(|rest| rest.split('/').next()?.parse::<u32>().ok());
    // The Trash does not look at phones and servers, so nothing may disappear in one there.
    if id.is_some_and(|id| id >= disks::FAR) {
        return Ok(json!({ "noTrash": true }));
    }
    let bin = match id {
        Some(id) => Bin::of_disk(id, root_of(path)?.0.path),
        None => vault::around(&full).map_or_else(Bin::of_home, Bin::of_folder),
    };
    if full.starts_with(&bin.folder) {
        return Err("This item is already in the Trash".into());
    }
    if let Err(error) = bin.make() {
        let no_trash = bin.disk.is_some() && error.kind() != std::io::ErrorKind::ReadOnlyFilesystem;
        return if no_trash { Ok(json!({ "noTrash": true })) } else { Err(why(error)) };
    }
    // On a disk the old place is written from its top, because the disk moves around.
    let old = bin.disk.as_ref().and_then(|(_, top)| full.strip_prefix(top).ok()).unwrap_or(&full);
    let date = run("date", &["+%Y-%m-%dT%H:%M:%S"], 5)?;
    let text = format!("[Trash Info]\nPath={}\nDeletionDate={}\n", encode(old), date.trim());
    let (note, target) = bin.note(name, &text).map_err(why)?;
    if let Err(reason) = move_to(&full, &target) {
        let _ = fs::remove_file(note);
        return Err(reason);
    }
    // With this it can be put back again.
    Ok(json!({ "name": name_of(&target), "disk": bin.id() }))
}

/// Moves an item to the Trash so that `place` can put another one there. When that does not work, the
/// item comes back.
pub fn exchange<T>(path: &str, place: impl FnOnce() -> Answer<T>) -> Answer<T> {
    let kept = throw_away(path)?;
    place().map_err(|reason| match kept["name"].as_str().map(|name| put_back(name, kept["disk"].as_u64())) {
        Some(Err(_)) => format!("{reason}. The previous one is in the Trash"),
        _ => reason,
    })
}

/// Deletes an item of a disk for good. Items in the home folder always go through the Trash.
pub fn erase(path: &str) -> Answer<Value> {
    let full = item(path)?;
    let in_folder = vault::around(&full).is_some_and(|top| full.starts_with(Bin::of_folder(top).folder));
    if !path.starts_with(DISK) && !in_folder {
        return Err("This item must first be moved to the Trash".into());
    }
    refuse_read_only(&full)?;
    crate::servers::settle(&full)?;
    remove(&full).map_err(why)?;
    Ok(Value::Null)
}

/// Deletes one item for good that is in the Trash.
pub fn erase_trashed(name: &str, disk: Option<u64>) -> Answer<Value> {
    let bin = Bin::find(disk)?;
    remove(&bin.files().join(good_trash_name(name)?)).map_err(why)?;
    let _ = fs::remove_file(bin.info().join(format!("{name}.trashinfo")));
    Ok(Value::Null)
}

/// Links are deleted themselves, never what they point to.
pub fn remove(path: &Path) -> std::io::Result<()> {
    let is_folder = path.symlink_metadata()?.is_dir();
    remove_all(path).inspect(|()| {
        tags::apart::gone(path);
        pictures::gone(path, is_folder);
    })
}

fn remove_all(path: &Path) -> std::io::Result<()> {
    if !path.symlink_metadata()?.is_dir() {
        return fs::remove_file(path);
    }
    vault::close_below(path).map_err(std::io::Error::other)?;
    // A closed folder with a password may not be written, not even by us.
    fs::remove_dir_all(path).or_else(|_| vault::twin::remove(path).map_err(std::io::Error::other))
}

#[derive(Debug, PartialEq)]
enum Age {
    New,
    Old,
    /// From before the Trash itself was made, so the clock was wrong then.
    Impossible,
}

/// `written` is the moment when the note came to this disk, in seconds.
fn age(written: i64, born: i64, now: i64, days: u64) -> Age {
    match written {
        written if written < born => Age::Impossible,
        written if written < now - days as i64 * 24 * 3600 => Age::Old,
        _ => Age::New,
    }
}

/// Deletes what was thrown away before `day`, such as "2026-11-25", which was `days` days ago, and
/// says how many items that were. Only in the home folder: other disks may belong to somebody else.
pub fn empty_before(day: &str, days: u64) -> u64 {
    let bin = Bin::of_home();
    let seconds = |time: std::time::SystemTime| time.duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs() as i64);
    let born = bin.info().metadata().and_then(|about| about.created()).map_or(0, seconds);
    let now = seconds(std::time::SystemTime::now());
    let mut gone = 0;
    for entry in fs::read_dir(bin.info()).into_iter().flatten().flatten() {
        let Some(name) = entry.file_name().to_str().and_then(|name| name.strip_suffix(".trashinfo")).map(str::to_owned) else { continue };
        let Ok(note) = read_note(&entry.path()) else { continue };
        let age = entry.metadata().map_or(Age::New, |about| age(about.ctime(), born, now, days));
        if age == Age::Impossible {
            // Written again, it counts from today.
            let _ = fs::write(entry.path(), note);
            continue;
        }
        if age == Age::Old && was_before(&note, day) && good_trash_name(&name).is_ok() && remove(&bin.files().join(&name)).is_ok() {
            let _ = fs::remove_file(entry.path());
            gone += 1;
        }
    }
    gone
}

/// Dates in a note are written so that they can be compared as text. One without a date stays.
fn was_before(note: &str, day: &str) -> bool {
    let date = note.lines().find_map(|line| line.strip_prefix("DeletionDate=")).unwrap_or_default();
    let is_date = |text: &str| text.len() == 10 && text.bytes().enumerate().all(|(at, letter)| if [4, 7].contains(&at) { letter == b'-' } else { letter.is_ascii_digit() });
    date.get(..10).is_some_and(|date| is_date(date) && is_date(day) && date < day)
}

/// Everything in the Trash. An item on a disk says on which one, and its path for the page.
pub fn list_trash() -> Answer<Value> {
    let mut items = Vec::new();
    for bin in Bin::all() {
        for mut item in describe_all(&bin.files(), bin.disk.is_some(), true).unwrap_or_default() {
            // Whatever was thrown away can be seen here, or it could never be put back.
            item.as_object_mut().and_then(|item| item.remove("hidden"));
            if let (Some(id), Some(place)) = (bin.id(), bin.page_place()) {
                item["disk"] = id.into();
                item["path"] = format!("{place}/{}", item["name"].as_str().unwrap_or_default()).into();
            }
            items.push(item);
        }
    }
    Ok(items.into())
}

fn read_note(note: &Path) -> Answer<String> {
    let about = note.symlink_metadata().map_err(why)?;
    if !about.is_file() || about.len() > 1 << 16 {
        return Err("Its original place is not known".into());
    }
    fs::read_to_string(note).map_err(why)
}

pub fn put_back(name: &str, disk: Option<u64>) -> Answer<Value> {
    let bin = Bin::find(disk)?;
    let from = bin.files().join(good_trash_name(name)?);
    let note = bin.info().join(format!("{name}.trashinfo"));
    let about = read_note(&note)?;
    let old = about.lines().find_map(|line| line.strip_prefix("Path=")).map(decode).ok_or("Its original place is not known")?;
    let top = bin.disk.map_or_else(home, |(_, top)| top).canonicalize().map_err(why)?;
    let folder = top.join(&old).parent().and_then(|folder| folder.canonicalize().ok());
    let folder = folder.filter(|folder| folder.starts_with(&top)).unwrap_or(top);
    let old_name = old.file_name().and_then(|name| name.to_str()).unwrap_or(name);
    let new = free(&folder, old_name);
    move_to(&from, &new)?;
    let _ = fs::remove_file(note);
    Ok(page_path_of(&new).into())
}

fn good_trash_name(name: &str) -> Answer<&str> {
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\0']) {
        return Err("This item is not in the Trash".into());
    }
    Ok(name)
}

/// The room that everything in the Trash takes.
pub fn trash_size() -> u64 {
    Bin::all().iter().map(|bin| traces::size(&bin.files())).sum()
}

/// Empties every Trash. One that cannot be emptied does not keep the others full.
pub fn empty_trash() -> Answer<Value> {
    let mut result = Ok(Value::Null);
    for bin in Bin::all() {
        if let Err(error) = bin.empty(&remove) {
            result = Err(why(error));
        }
    }
    result
}

/// The beginning of a text file, for a preview.
pub fn read_text(path: &str) -> Answer<Value> {
    let mut bytes = Vec::new();
    open(path)?.take(200_000).read_to_end(&mut bytes).map_err(why)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned().into())
}

/// A whole picture, which the page needs to make a smaller copy for the wallpaper.
pub fn read_picture(path: &str) -> Answer<Value> {
    const LARGEST: u64 = 60_000_000;
    let file = open(path)?;
    if file.metadata().map_err(why)?.len() > LARGEST {
        return Err("This picture is too large".into());
    }
    let mut bytes = Vec::new();
    file.take(LARGEST).read_to_end(&mut bytes).map_err(why)?;
    Ok(base64(&bytes).into())
}

pub fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for part in bytes.chunks(3) {
        let all = (0..3).fold(0, |all, at| all << 8 | u32::from(*part.get(at).unwrap_or(&0)));
        for at in 0..4 {
            let letter = LETTERS[(all >> (18 - 6 * at)) as usize & 63];
            text.push(if at > part.len() { '=' } else { letter.into() });
        }
    }
    text
}

/// The address of a picture that carries the picture itself.
pub fn data_address(kind: &str, bytes: &[u8]) -> Value {
    format!("data:{kind};base64,{}", base64(bytes)).into()
}

pub fn full_path(path: &str) -> Answer<String> {
    existing(path)?.into_os_string().into_string().map_err(|_| "This name cannot be used".into())
}

/// Folders every home has.
pub fn prepare() {
    for name in ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Videos"] {
        let _ = fs::create_dir_all(home().join(name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_are_written_as_text() {
        for (bytes, text) in [("", ""), ("M", "TQ=="), ("Ma", "TWE="), ("Man", "TWFu"), ("Many", "TWFueQ==")] {
            assert_eq!(base64(bytes.as_bytes()), text);
        }
        assert_eq!(base64(&[0xff, 0xfe, 0xfd]), "//79");
    }

    #[test]
    fn a_folder_that_became_a_file_has_nothing_in_it() {
        let made = std::env::temp_dir().join(format!("uos-way-{}", std::process::id()));
        fs::write(&made, "").unwrap();
        assert_eq!(why(fs::metadata(made.join("a")).unwrap_err()), "This item no longer exists");
        fs::remove_file(made).unwrap();
    }

    #[test]
    fn the_newest_pictures_are_found_however_deep() {
        let made = std::env::temp_dir().join(format!("uos-collect-{}", std::process::id()));
        let deep = "Pictures/Old computer/Users/Mona/Pictures/2010/Summer/Sea/Boat";
        fs::create_dir_all(made.join(deep)).unwrap();
        HOME.set(Some(made.clone()));
        let files = [(3, "Pictures/c.jpg".to_owned()), (4, format!("{deep}/d.jpg")), (1, "Pictures/a.jpg".into()), (2, "Pictures/b.jpg".into()), (9, "Pictures/x.txt".into())];
        for (time, file) in &files {
            let time = UNIX_EPOCH + std::time::Duration::from_secs(1_000_000 * time);
            fs::File::create(made.join(file)).unwrap().set_modified(time).unwrap();
        }
        let found = |most| collect_newest("Pictures", "picture", most).unwrap().as_array().unwrap().iter().map(|item| item["path"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        let (all, two) = (found(10), found(2));
        HOME.set(None);
        assert_eq!(all, [&*format!("{deep}/d.jpg"), "Pictures/c.jpg", "Pictures/b.jpg", "Pictures/a.jpg"]);
        assert_eq!(two, all[..2], "the oldest are left out, not any");
        fs::remove_dir_all(made).unwrap();
    }

    #[test]
    fn what_cannot_be_replaced_comes_back() {
        let made = std::env::temp_dir().join(format!("uos-exchange-{}", std::process::id()));
        fs::create_dir_all(made.join("Documents")).unwrap();
        HOME.set(Some(made.clone()));
        let file = made.join("Documents/Plan.txt");
        fs::write(&file, "my work").unwrap();
        let failed = exchange("Documents/Plan.txt", || Err::<(), _>("The disk is full".into()));
        let back = fs::read_to_string(&file);
        let done = exchange("Documents/Plan.txt", || fs::write(&file, "earlier").map_err(why));
        HOME.set(None);
        assert_eq!((failed, back.unwrap().as_str()), (Err("The disk is full".into()), "my work"));
        assert_eq!((done, fs::read_to_string(&file).unwrap().as_str()), (Ok(()), "earlier"));
        assert_eq!(fs::read_to_string(made.join(".local/share/Trash/files/Plan.txt")).unwrap(), "my work");
        fs::remove_dir_all(made).unwrap();
    }

    #[test]
    fn files_stay_inside_the_home_folder() {
        let home = std::env::temp_dir().join(format!("uos-files-{}", std::process::id()));
        fs::create_dir_all(home.join("Documents")).unwrap();
        std::env::set_var("HOME", &home);
        std::os::unix::fs::symlink("/etc", home.join("way-out")).unwrap();
        for path in ["../etc/passwd", "/etc/passwd", "Documents/../../x", "way-out", "way-out/passwd"] {
            assert!(read_text(path).is_err(), "{path} was opened");
            assert!(throw_away(path).is_err() || path == "way-out", "{path} was moved");
        }
        assert!(Path::new("/etc/passwd").exists());

        let private = home.join(PRIVATE);
        fs::create_dir_all(&private).unwrap();
        fs::write(private.join("accounts.json"), "secret").unwrap();
        std::os::unix::fs::symlink(&private, home.join("Documents/short-cut")).unwrap();
        std::os::unix::fs::symlink(home.join(".config"), home.join("settings")).unwrap();
        for path in [
            PRIVATE, ".config/universal-os/mail/accounts.json", ".config/universal-os", ".config",
            "Documents/short-cut/accounts.json", "settings/universal-os", "settings/universal-os/mail",
        ] {
            let is_seen = [".config", ".config/universal-os", "settings/universal-os"].contains(&path);
            assert!(read_text(path).is_err() && list(path, true).is_ok() == is_seen, "{path} was opened");
            assert!(rename(path, "x").is_err(), "{path} was renamed");
            assert!(move_into(path, "Documents", "").is_err(), "{path} was moved");
            assert!(copy(path, "Documents").is_err() && duplicate(path).is_err(), "{path} was copied");
            assert!(throw_away(path).is_err(), "{path} was thrown away");
            assert!(make_folder(path, "x").is_err() && full_path(path).is_err(), "{path} was used");
        }
        assert_eq!(fs::read_to_string(private.join("accounts.json")).unwrap(), "secret");
        fs::write(home.join(".config/universal-os/.other"), "x").unwrap();
        let names = |hidden| list(".config/universal-os", hidden).unwrap().as_array().unwrap().iter().map(|item| item["name"].clone()).collect::<Vec<_>>();
        assert_eq!((names(true), names(false)), (vec![Value::from(".other")], vec![]), "the private folder is not in the list");
        assert_eq!(list(".config/universal-os", true).unwrap()[0]["hidden"], true);
        fs::write(home.join(".config/universal-os/Desktop.ini"), "x").unwrap();
        assert_eq!((names(true).len(), names(false)), (2, vec![]), "what Windows hides in its folders");
        fs::remove_file(home.join(".config/universal-os/Desktop.ini")).unwrap();
        for link in ["Documents/short-cut", "settings"] {
            fs::remove_file(home.join(link)).unwrap();
        }

        fs::write(home.join("Documents/ملف 1%.txt"), "hello").unwrap();
        assert_eq!(rename("Documents/ملف 1%.txt", "b.txt").unwrap(), "b.txt");
        assert_eq!(duplicate("Documents/b.txt").unwrap(), "b copy.txt");
        assert_eq!(rename("Documents/b copy.txt", "b.txt").unwrap(), "b 2.txt");
        assert!(rename("Documents/b.txt", "../b.txt").is_err());
        assert!(rename("Documents/b.txt", ".hidden").is_err());
        assert_eq!(make_folder("Documents", "New").unwrap(), "New");
        assert_eq!(make_folder("Documents", "New").unwrap(), "New 2");

        fs::write(home.join("Documents/New/-in.txt"), "in").unwrap();
        assert_eq!(duplicate("Documents/New").unwrap(), "New copy");
        assert_eq!(read_text("Documents/New copy/-in.txt").unwrap(), "in");
        assert!(copy("Documents/New", "Documents/New").is_err());
        assert!(move_into("Documents/New", "Documents/New", "").is_err());
        assert!(copy("Documents/New", "../").is_err());
        assert!(move_into("Documents/New", "way-out", "").is_err());
        assert_eq!(copy("Documents/New/-in.txt", "Documents").unwrap(), "-in.txt");
        assert_eq!(move_into("Documents/-in.txt", "Documents/New", "").unwrap(), "-in 2.txt");
        assert_eq!(move_into("Documents/New copy", "", "").unwrap(), "New copy");
        assert_eq!(move_into("New copy", "Documents", "Other").unwrap(), "Other");
        assert_eq!(move_into("Documents/Other", "", "New copy").unwrap(), "New copy");
        assert!(move_into("New copy", "Documents", "../x").is_err() && move_into("New copy", "Documents", ".x").is_err());
        assert_eq!(read_text("New copy/-in.txt").unwrap(), "in");

        // An alias is a thing of its own: it is copied, moved and thrown away without its original.
        assert_eq!(alias::make("Documents/b.txt", "New copy").unwrap(), "b.txt");
        assert_eq!(alias::make("New copy/b.txt", "New copy").unwrap(), "b alias.txt");
        let look = |folder: &str, name: &str| {
            let items = list(folder, false).unwrap();
            items.as_array().unwrap().iter().find(|item| item["name"] == name).cloned().unwrap()
        };
        assert_eq!(look("New copy", "b alias.txt")["original"], "Documents/b.txt");
        assert_eq!(alias::make("Documents/New", "").unwrap(), "New");
        assert_eq!((&look("", "New")["kind"], &look("", "New")["original"]), (&"folder".into(), &"Documents/New".into()));
        std::os::unix::fs::symlink("/etc", home.join("out")).unwrap();
        assert_eq!((&look("", "out")["original"], &look("", "out")["gone"]), (&Value::Null, &false.into()));
        assert_eq!(duplicate("New copy/b.txt").unwrap(), "b copy.txt");
        assert_eq!(copy("New copy/b.txt", "").unwrap(), "b.txt");
        assert!(home.join("b.txt").is_symlink() && home.join("New copy/b copy.txt").is_symlink());
        fs::write(home.join("only.txt"), "x").unwrap();
        alias::make("only.txt", "Documents/New").unwrap();
        fs::remove_file(home.join("only.txt")).unwrap();
        assert_eq!(look("Documents/New", "only.txt")["gone"], true);
        assert_eq!(rename("Documents/New/only.txt", "lost.txt").unwrap(), "lost.txt");
        throw_away("Documents/New/lost.txt").unwrap();
        assert!(alias::make("out", "").is_err() && alias::make("Documents/b.txt", "out").is_err());
        assert!(alias::make(".config/universal-os/mail", "").is_err() && alias::make("Documents/b.txt", "Documents/b.txt").is_err());
        assert_eq!(alias::make_launcher("linux-org.x.Y", "A/B", "Documents/New").unwrap(), "A:B.desktop");
        assert_eq!(look("Documents/New", "A:B.desktop")["app"], "linux-org.x.Y");
        // On a stick it is a file, and it still leads to the file at home.
        let stick = home.join("stick");
        fs::create_dir(&stick).unwrap();
        let top = format!("/disk:{}", crate::disks::tests::pretend(stick.clone()));
        assert_eq!(alias::make("Documents/b.txt", &top).unwrap(), "b.txt.desktop");
        assert_eq!(alias::make("Documents/New", &top).unwrap(), "New.desktop");
        assert_eq!((&look(&top, "b.txt.desktop")["original"], &look(&top, "New.desktop")["kind"]), (&"Documents/b.txt".into(), &"folder".into()));
        assert_eq!(alias::make(&format!("{top}/b.txt.desktop"), "Documents/New").unwrap(), "b.txt");
        assert_eq!(look("Documents/New", "b.txt")["original"], "Documents/b.txt");
        let bad = |place: &str| format!("[Desktop Entry]\nType=Link\nX-Universal-OS-Original={place}\n");
        for place in ["home:.config/universal-os/mail", "home:/etc", "home:../x", "disk:../Documents/b.txt", "/etc/passwd", "home:/disk:1/a"] {
            fs::write(stick.join("bad.desktop"), bad(place)).unwrap();
            assert_eq!((&look(&top, "bad.desktop")["gone"], &look(&top, "bad.desktop")["original"]), (&true.into(), &Value::Null), "{place}");
        }
        fs::write(stick.join("bad.desktop"), bad("disk:bad.desktop")).unwrap();
        assert_eq!(look(&top, "bad.desktop")["gone"], true, "it would lead to itself forever");
        fs::remove_dir_all(&stick).unwrap();
        assert_eq!(page_path(&home.join("New/-in.txt")).unwrap(), "Documents/New/-in.txt");
        assert!(page_path(Path::new("/etc/passwd")).is_none() && page_path(&private).is_none());
        for name in ["b.txt", "New", "out"] {
            fs::remove_file(home.join(name)).unwrap();
        }

        assert_eq!(throw_away("Documents/b.txt").unwrap(), json!({ "name": "b.txt", "disk": null }));
        assert_eq!(list("Documents", false).unwrap().as_array().unwrap().len(), 3);
        assert_eq!(put_back("b.txt", None).unwrap(), "Documents/b.txt");
        assert_eq!(read_text("Documents/b.txt").unwrap(), "hello");
        throw_away("Documents/b.txt").unwrap();
        make_folder("Documents", "Gone").unwrap();
        throw_away("Documents/Gone").unwrap();
        erase_trashed("Gone", None).unwrap();
        for bad in ["Gone", "../Trash", "..", ""] {
            assert!(erase_trashed(bad, None).is_err(), "{bad}");
        }
        let left = list_trash().unwrap();
        let has = |name: &str| left.as_array().unwrap().iter().any(|item| item["name"] == name);
        assert!(has("b.txt") && !has("Gone"));
        empty_trash().unwrap();
        assert!(list_trash().unwrap().as_array().unwrap().is_empty());
        assert!(Path::new("/etc/passwd").exists());
        vault::tests::the_whole_way(&home);
        vault::hide::tests::the_whole_way(&home);
        crate::app_lock::tests::the_whole_way(&home);
        // Other tests run at the same time and may write into this home folder just now.
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_disk_is_a_place_of_its_own() {
        use std::os::unix::fs::symlink;
        let disk = std::env::temp_dir().join(format!("uos-disk-{}", std::process::id()));
        let own = std::env::temp_dir().join(format!("uos-not-disk-{}", std::process::id()));
        fs::create_dir_all(disk.join("Pictures/In")).unwrap();
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("mine"), "mine").unwrap();
        fs::write(disk.join("a.txt"), "a").unwrap();
        fs::write(disk.join("Pictures/In/b.txt"), "b").unwrap();
        symlink("/etc", disk.join("out")).unwrap();
        symlink(own.join("mine"), disk.join("mine.png")).unwrap();
        symlink(&own, disk.join("Pictures/up")).unwrap();
        let top = format!("/disk:{}", crate::disks::tests::pretend(disk.clone()));
        let at = |path: &str| format!("{top}/{path}");

        for path in ["out", "out/passwd", "mine.png", "Pictures/up/mine", "../x", "Pictures/../../x", "/etc/passwd", "./a.txt"] {
            let path = at(path);
            assert!(read_text(&path).is_err() && list(&path, false).is_err() && read_picture(&path).is_err(), "{path} was opened");
            assert!(copy(&path, &top).is_err() && make_folder(&path, "x").is_err() && full_path(&path).is_err(), "{path} was used");
        }
        for path in ["/disk:0/a.txt", "/disk:/a.txt", "/disk:+1/a.txt", "/disk:99999999999999999999999", "/disk:1x", "/disk"] {
            assert!(read_text(path).is_err() && list(path, false).is_err() && throw_away(path).is_err(), "{path} was opened");
        }
        for result in [rename(&top, "x"), move_into(&top, &top, ""), throw_away(&top), erase(&top), copy(&top, &top), erase("Documents")] {
            assert!(result.is_err(), "the disk itself is not an item");
        }
        // A link is shown as what it is. Nobody follows it, not even for its size.
        let items = list(&top, false).unwrap();
        let link = items.as_array().unwrap().iter().find(|item| item["name"] == "mine.png").unwrap();
        assert!(link["kind"] == "file" && link["bytes"] == 0);

        assert_eq!(copy(&at("a.txt"), &at("Pictures")).unwrap(), "a.txt");
        assert_eq!(copy(&at("a.txt"), &at("Pictures")).unwrap(), "a 2.txt");
        assert!(copy(&at("Pictures"), &at("Pictures/In")).is_err());
        assert!(duplicate(&at("Pictures")).unwrap_err().contains("only a link to another place"));
        assert_eq!(alias::make(&at("a.txt"), &at("Pictures/In")).unwrap(), "a.txt.desktop");
        assert_eq!(alias::make(&at("a.txt"), &top).unwrap(), "a alias.txt.desktop");
        let items = list(&at("Pictures/In"), false).unwrap();
        let alias = items.as_array().unwrap().iter().find(|item| item["name"] == "a.txt.desktop").unwrap();
        assert_eq!((&alias["original"], &alias["gone"]), (&at("a.txt").into(), &false.into()));
        assert_eq!(rename(&at("a.txt"), "A.txt").unwrap(), "A.txt");

        // A disk from somebody else can bring a Trash that leads to the files of the user.
        let bin = disk.join(format!(".Trash-{}", unsafe { libc::getuid() }));
        symlink(&own, &bin).unwrap();
        assert_eq!(throw_away(&at("A.txt")).unwrap(), json!({ "noTrash": true }));
        fs::remove_file(&bin).unwrap();
        fs::create_dir_all(bin.join("files")).unwrap();
        fs::create_dir(bin.join("info")).unwrap();
        symlink(own.join("mine"), bin.join("info/A.txt.trashinfo")).unwrap();
        throw_away(&at("A.txt")).unwrap();
        assert_eq!(fs::read_to_string(own.join("mine")).unwrap(), "mine");
        assert_eq!(fs::read_dir(&own).unwrap().count(), 1);
        let bin = Bin::of_disk(1, disk.clone());
        assert!(bin.files().join("A 2.txt").exists() && read_note(&bin.info().join("A 2.txt.trashinfo")).unwrap().contains("Path=A.txt\n"));
        assert!(read_note(&bin.info().join("A.txt.trashinfo")).is_err(), "a link is not a note");

        erase(&at("mine.png")).unwrap();
        erase(&at("Pictures")).unwrap();
        assert_eq!(fs::read_to_string(own.join("mine")).unwrap(), "mine", "only the links are deleted");
        fs::remove_dir_all(&disk).unwrap();
        assert!(list(&top, false).is_err(), "the disk is gone");
        fs::remove_dir_all(own).unwrap();
    }

    #[test]
    fn only_old_items_with_a_date_are_deleted_by_themselves() {
        let note = |date: &str| format!("[Trash Info]\nPath=a\nDeletionDate={date}\n");
        assert!(was_before(&note("2026-11-24T23:59:59"), "2026-11-25"));
        for date in ["2026-11-25T00:00:00", "2027-01-01T10:00:00", "", "soon", "0"] {
            assert!(!was_before(&note(date), "2026-11-25"), "{date}");
        }
        assert!(!was_before(&note("2026-11-24T23:59:59"), "x"));
    }

    #[test]
    fn names_in_the_trash_survive_the_way_there_and_back() {
        let path = Path::new("/home/live/ملف 100%/a b.txt");
        assert_eq!(decode(&encode(path)), path);
    }

    #[test]
    fn a_long_name_can_be_thrown_away() {
        let top = std::env::temp_dir().join(format!("uos-long-names-{}", std::process::id()));
        fs::create_dir_all(&top).unwrap();
        let name = format!("{}.pdf", "\u{645}".repeat(123));
        fs::write(top.join(&name), "x").unwrap();
        let disk = disks::tests::pretend(top.clone());
        for _ in 0..2 {
            let gone = throw_away(&format!("/disk:{disk}/{name}")).unwrap();
            let short = gone["name"].as_str().unwrap();
            assert!(short.ends_with(".pdf") && short.len() <= 245);
            put_back(short, Some(disk.into())).unwrap();
            assert!(top.join(&name).exists(), "it gets its whole name back");
            fs::copy(top.join(&name), top.join("other")).unwrap();
            throw_away(&format!("/disk:{disk}/{name}")).unwrap();
            fs::rename(top.join("other"), top.join(&name)).unwrap();
        }
        // The copy beside a file with a long name has room for its number.
        assert!(free(&top, &name).file_name().unwrap().len() <= 255);
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_name_is_cut_between_letters() {
        let most = |name: &str, most| names_up_to(name, most).take(2).collect::<Vec<_>>();
        assert_eq!(most("Plan.txt", 255), ["Plan.txt", "Plan 2.txt"]);
        assert_eq!(most("مرحبا.txt", 11), ["مرح.txt", "مر 2.txt"]);
        assert_eq!(most("no end but. a very long part of it", 12), ["no end but. ", "no end but 2"]);
    }

    #[test]
    fn what_cannot_be_deleted_keeps_its_old_place() {
        let top = std::env::temp_dir().join(format!("uos-empty-{}", std::process::id()));
        let bin = Bin { folder: top.join("Trash"), ..Bin::of_home() };
        bin.make().unwrap();
        for name in ["a", "b"] {
            let (_, place) = bin.note(name, "Path=x\nDeletionDate=2026-01-01T00:00:00\n").unwrap();
            fs::write(place, name).unwrap();
        }
        fs::write(bin.info().join("lost.trashinfo"), "Path=x\n").unwrap();
        bin.empty(&|path| if path.ends_with("b") { Err(std::io::ErrorKind::PermissionDenied.into()) } else { remove(path) }).unwrap_err();
        let left = |folder: PathBuf| fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name()).collect::<Vec<_>>();
        assert_eq!((left(bin.files()), left(bin.info())), (vec!["b".into()], vec!["b.trashinfo".into()]));
        bin.empty(&|path| remove(path)).unwrap();
        assert!(left(bin.files()).is_empty() && left(bin.info()).is_empty());
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_wrong_clock_does_not_empty_the_trash() {
        let day = 24 * 3600;
        let (born, now) = (20_000 * day, 20_100 * day);
        assert_eq!(age(now - 40 * day, born, now, 30), Age::Old);
        assert_eq!(age(now - 20 * day, born, now, 30), Age::New);
        assert_eq!(age(born - 2000 * day, born, now, 30), Age::Impossible);
        assert_eq!(age(born - 2000 * day, 0, now, 30), Age::Old, "a disk that does not know when it was made");
    }
}
