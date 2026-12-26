//! Text files for the Text Editor. The page never damages a file: only real text is opened, a new
//! version is written next to the old one and takes its place when it is complete, and a file that
//! another program changed in the meantime is left alone until the user decides. Which places can
//! be used is decided in files.rs.

use crate::files::{free, full_path, home, take_in, why};
use crate::run::Answer;
use crate::vault;
use serde_json::{json, Value};
use std::ffi::CString;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

/// The page needs around a second for this much on a slow computer, and more for each key.
const LARGEST: u64 = 2_000_000;

/// Tells two versions of a file apart, by the length and a sum of all bytes (FNV-1a). The date is
/// not enough: some disks only know every other second, and a date can change without the text.
struct Mark(u64, u64);

impl Mark {
    fn new() -> Self {
        Mark(0, 0xcbf2_9ce4_8422_2325)
    }

    fn add(&mut self, bytes: &[u8]) {
        self.0 += bytes.len() as u64;
        self.1 = bytes.iter().fold(self.1, |sum, byte| (sum ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3));
    }

    fn of(bytes: &[u8]) -> String {
        let mut mark = Mark::new();
        mark.add(bytes);
        mark.text()
    }

    fn of_file(path: &Path) -> std::io::Result<String> {
        let mut file = File::open(path)?;
        let (mut mark, mut bytes) = (Mark::new(), vec![0; 1 << 16]);
        loop {
            match file.read(&mut bytes)? {
                0 => return Ok(mark.text()),
                size => mark.add(&bytes[..size]),
            }
        }
    }

    fn text(&self) -> String {
        format!("{}-{:016x}", self.0, self.1)
    }
}

/// Fails for a file that the user may only read. Its folder alone would let us replace it.
fn check_writable(path: &Path) -> Answer<()> {
    OpenOptions::new().write(true).open(path).map(drop).map_err(why)
}

fn check_file(path: &Path) -> Answer<fs::Metadata> {
    let about = path.metadata().map_err(why)?;
    if about.is_file() { Ok(about) } else { Err("This is not a file".into()) }
}

pub fn open(path: &str) -> Answer<Value> {
    let full = PathBuf::from(full_path(path)?);
    let too_large = || "Text Editor opens files of up to 2 MB, and this one is larger".to_owned();
    if check_file(&full)?.len() > LARGEST {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    File::open(&full).map_err(why)?.take(LARGEST + 1).read_to_end(&mut bytes).map_err(why)?;
    if bytes.len() as u64 > LARGEST {
        return Err(too_large());
    }
    let mark = Mark::of(&bytes);
    // Text in UTF-16 has a zero in every other byte, and it says so in the beginning.
    let is_utf16 = bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]);
    if bytes.contains(&0) && !is_utf16 {
        return Err("This is not a text file".into());
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| "This text is not stored as UTF-8. It was not opened, because saving it would damage it")?;
    Ok(json!({ "text": text, "mark": mark, "readOnly": check_writable(&full).is_err() }))
}

/// Writes a new file into a folder and returns its place. Nothing else has this name.
fn write_beside(folder: &Path, text: impl AsRef<[u8]>, mode: u32) -> std::io::Result<(PathBuf, File)> {
    static LAST: AtomicU32 = AtomicU32::new(0);
    loop {
        let number = LAST.fetch_add(1, Ordering::Relaxed);
        let path = folder.join(format!(".universal-os-text-{}-{number}", std::process::id()));
        match OpenOptions::new().write(true).create_new(true).mode(mode).open(&path) {
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
            Ok(mut file) => {
                return match file.write_all(text.as_ref()).and_then(|()| file.sync_all()) {
                    Ok(()) => Ok((path, file)),
                    Err(error) => Err(drop(fs::remove_file(&path))).or(Err(error)),
                };
            }
        }
    }
}

/// Waits until the disk knows the new name too. What was written has arrived there before.
fn settle(folder: &Path) {
    let _ = File::open(folder).and_then(|folder| folder.sync_all());
}

/// Tags and other notes that a disk keeps next to a file. A disk without them has none to copy.
pub fn copy_notes(from: &Path, to: &File) {
    let path = CString::new(from.as_os_str().as_bytes()).unwrap_or_default();
    let mut names = vec![0u8; 1 << 16];
    let size = unsafe { libc::listxattr(path.as_ptr(), names.as_mut_ptr().cast(), names.len()) };
    for name in names[..size.max(0) as usize].split(|byte| *byte == 0).filter(|name| !name.is_empty()) {
        let (name, mut value) = (CString::new(name).unwrap_or_default(), vec![0u8; 1 << 16]);
        unsafe {
            let size = libc::getxattr(path.as_ptr(), name.as_ptr(), value.as_mut_ptr().cast(), value.len());
            if size >= 0 {
                libc::fsetxattr(to.as_raw_fd(), name.as_ptr(), value.as_ptr().cast(), size as usize, 0);
            }
        }
    }
}

/// Gives a new version what the old one had: group, permissions and notes.
fn dress(from: &Path, to: &File) -> Answer<()> {
    let old = from.metadata().map_err(why)?;
    unsafe { libc::fchown(to.as_raw_fd(), old.uid(), old.gid()) };
    copy_notes(from, to);
    let wanted = old.mode() & 0o7777;
    let _ = to.set_permissions(fs::Permissions::from_mode(wanted));
    // Disks with FAT have the same permissions for every file, so there it is right already.
    if to.metadata().map_err(why)?.mode() & 0o7777 != wanted {
        return Err("The permissions of this file could not be kept, so it was not changed".into());
    }
    Ok(())
}

/// Writes a new version of a file. `mark` is the version that the user has seen. When there is
/// another one by now, nothing happens and the answer says so: `gone`, or `changed` with its mark.
pub fn save(path: &str, text: &str, mark: &str) -> Answer<Value> {
    let full = match full_path(path) {
        Err(_) if vault::is_closed_around(path) => return Err(vault::CLOSED.into()),
        Err(reason) if reason == why(ErrorKind::NotFound.into()) => return Ok(json!({ "gone": true })),
        full => PathBuf::from(full?),
    };
    check_file(&full)?;
    check_writable(&full)?;
    let folder = full.parent().ok_or("This item has no folder")?;
    let (new, file) = write_beside(folder, text, 0o600).map_err(why)?;
    let done = dress(&full, &file).and_then(|()| {
        // As late as possible, so that hardly any time is left for another program.
        let now = Mark::of_file(&full).map_err(why)?;
        if now != mark {
            return Ok(json!({ "changed": true, "mark": now }));
        }
        fs::rename(&new, &full).map_err(why)?;
        Ok(json!({ "mark": Mark::of(text.as_bytes()) }))
    });
    if !matches!(&done, Ok(answer) if answer["changed"].is_null()) {
        let _ = fs::remove_file(&new);
    }
    settle(folder);
    done
}

/// Puts something else into a file, which keeps its name, its rights, its notes and its date: a photo
/// without a date in it would move to another day.
pub fn renew(full: &Path, bytes: &[u8]) -> Answer<()> {
    check_writable(full)?;
    let folder = full.parent().ok_or("This item has no folder")?;
    let (new, file) = write_beside(folder, bytes, 0o600).map_err(why)?;
    let date = || full.metadata()?.modified().and_then(|time| file.set_modified(time));
    let done = dress(full, &file).and_then(|()| date().and_then(|()| file.sync_all()).and_then(|()| fs::rename(&new, full)).map_err(why));
    if done.is_err() {
        let _ = fs::remove_file(&new);
    }
    settle(folder);
    done
}

/// Makes a new file and returns its name. It never takes the place of another one: when the name
/// is taken, it gets a number.
pub fn create(folder: &str, name: &str, text: &str) -> Answer<Value> {
    let place = PathBuf::from(full_path(folder)?);
    let (new, _) = write_beside(&place, text, 0o666).map_err(why)?;
    let name = take_in(&new, folder, name).inspect_err(|_| drop(fs::remove_file(&new)))?;
    settle(&place);
    Ok(json!({ "name": name, "mark": Mark::of(text.as_bytes()) }))
}

/* ---------- Text that was not saved yet ---------- */

fn kept_folder() -> PathBuf {
    let place = if cfg!(test) { std::env::temp_dir().join(format!("uos-kept-{}", std::process::id())) } else { home() };
    place.join(".local/share/universal-os/text-editor")
}

/// Text of a file in a folder with a password is kept in that folder, never outside of it.
fn kept_in(folder: &Path) -> PathBuf {
    folder.join(".universal-os/text-editor")
}

fn kept_folders() -> impl Iterator<Item = PathBuf> {
    std::iter::once(kept_folder()).chain(vault::cipher::all_open().iter().map(|folder| kept_in(folder)).collect::<Vec<_>>())
}

/// Keeps what the user has not saved, for the case that the computer or the desktop stops.
pub fn keep(number: u64, document: &Value) -> Answer<Value> {
    let folder = place_for(document["path"].as_str())?.map_or_else(kept_folder, |folder| kept_in(&folder));
    keep_in(&folder, number, document)?;
    // It was saved in another place in between, and is kept there from now on.
    for other in kept_folders().filter(|other| *other != folder) {
        let _ = fs::remove_file(other.join(format!("{number}.json")));
    }
    Ok(Value::Null)
}

/// The open folder with a password in which something is kept, or nothing for all others. For a
/// locked one there is no place: outside of it everybody could read what was written.
pub fn place_for(path: Option<&str>) -> Answer<Option<PathBuf>> {
    let Some(path) = path else { return Ok(None) };
    match full_path(path) {
        Ok(full) => Ok(vault::around(Path::new(&full))),
        Err(_) if vault::is_closed_around(path) => Err(vault::CLOSED.into()),
        // The file is gone. The folder in which it was is still the one.
        Err(_) => {
            let above = Path::new(path).ancestors().skip(1).filter_map(Path::to_str).find_map(|above| full_path(above).ok());
            Ok(above.and_then(|folder| vault::around(&Path::new(&folder).join("x"))))
        }
    }
}

/// Texts outside whose files lie in this folder.
fn outside_of(folder: &Path) -> Vec<(PathBuf, Value)> {
    let entries = fs::read_dir(kept_folder()).into_iter().flatten().flatten().map(|entry| entry.path());
    let read = |path: PathBuf| serde_json::from_slice::<Value>(&fs::read(&path).ok()?).ok().map(|document| (path, document));
    let is_in = |document: &Value| document["path"].as_str().and_then(|path| full_path(path).ok()).is_some_and(|full| Path::new(&full).starts_with(folder));
    entries.filter_map(read).filter(|(_, document)| is_in(document)).collect()
}

/// A folder is about to get a password, so the texts of its files are kept in it. The answer is what
/// lies outside and has to go when the folder is locked.
pub fn take_into(folder: &Path) -> Answer<Vec<PathBuf>> {
    let mut outside = Vec::new();
    for (path, document) in outside_of(folder) {
        let number = path.file_stem().and_then(|name| name.to_str()?.parse().ok());
        number.map_or(Ok(()), |number| keep_in(&kept_in(folder), number, &document))?;
        outside.push(path);
    }
    Ok(outside)
}

fn keep_in(folder: &Path, number: u64, document: &Value) -> Answer<()> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder).map_err(why)?;
    let (new, _) = write_beside(folder, document.to_string(), 0o600).map_err(why)?;
    fs::rename(&new, folder.join(format!("{number}.json"))).inspect_err(|_| drop(fs::remove_file(&new))).map_err(why)
}

/// One kept text. One that nobody can understand goes to the side, and the page hears of it as
/// { damaged: its place, why }: the person must know that it does not come back by itself.
fn read_kept(path: &Path) -> Option<Value> {
    let (reason, place) = match fs::read(path) {
        Ok(bytes) => {
            if let Ok(document) = serde_json::from_slice(&bytes) {
                return Some(document);
            }
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            let aside = free(path.parent()?, &format!("{name}.damaged"));
            ("It is damaged".into(), if fs::rename(path, &aside).is_ok() { aside } else { path.into() })
        }
        // It was saved or thrown away a moment ago.
        Err(error) if error.kind() == ErrorKind::NotFound => return None,
        Err(error) => (why(error), path.into()),
    };
    let shown = place.strip_prefix(home()).map_or_else(|_| place.display().to_string(), |inside| format!("~/{}", inside.display()));
    Some(json!({ "damaged": shown, "why": reason }))
}

pub fn kept() -> Answer<Value> {
    let entries = kept_folders().flat_map(|folder| fs::read_dir(folder).into_iter().flatten().flatten());
    let mut files: Vec<PathBuf> = entries.map(|entry| entry.path()).filter(|path| path.extension().is_some_and(|end| end == "json")).collect();
    files.sort();
    Ok(files.iter().filter_map(|path| read_kept(path)).collect::<Vec<Value>>().into())
}

pub fn forget(number: u64) -> Answer<Value> {
    for folder in kept_folders() {
        match fs::remove_file(folder.join(format!("{number}.json"))) {
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(why(error)),
            _ => {}
        }
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    /// A folder that the page knows as an open disk: its place, and the beginning of its paths.
    fn disk(name: &str) -> (PathBuf, String) {
        let folder = std::env::temp_dir().join(format!("uos-text-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let top = format!("/disk:{}", crate::disks::tests::pretend(folder.clone()));
        (folder, top)
    }

    fn mark_of(path: &str) -> String {
        open(path).unwrap()["mark"].as_str().unwrap().to_owned()
    }

    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_new_version_keeps_what_the_file_had() {
        let (folder, top) = disk("save");
        let (file, path) = (folder.join("خطة.txt"), format!("{top}/خطة.txt"));
        fs::write(&file, "\u{feff}one\r\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
        crate::tags::set(&path, &json!(["red"])).unwrap();
        let first = open(&path).unwrap();
        assert_eq!(first["text"], "\u{feff}one\r\n", "nothing is changed on the way to the page");
        assert_eq!(first["readOnly"], false);

        let saved = save(&path, "two مرحبا\r\n", first["mark"].as_str().unwrap()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "two مرحبا\r\n");
        assert_eq!(saved["mark"], mark_of(&path).as_str(), "the answer is the mark of the new version");
        assert_eq!(file.metadata().unwrap().mode() & 0o7777, 0o640);
        assert!(crate::files::list(&top, false).unwrap()[0]["tags"] == json!(["red"]), "the tag stays");
        assert_eq!(names(&folder), ["خطة.txt"], "nothing is left over");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn what_another_program_wrote_is_not_lost() {
        let (folder, top) = disk("changed");
        let (file, path) = (folder.join("a.txt"), format!("{top}/a.txt"));
        fs::write(&file, "old").unwrap();
        let mark = mark_of(&path);
        // The same length and, on some disks, the same date.
        fs::write(&file, "new").unwrap();
        let answer = save(&path, "mine", &mark).unwrap();
        assert_eq!(answer["changed"], true);
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        assert_eq!(names(&folder), ["a.txt"]);
        // After the question, the page sends the mark of the version that may go.
        save(&path, "mine", answer["mark"].as_str().unwrap()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "mine");

        fs::remove_file(&file).unwrap();
        assert_eq!(save(&path, "x", &mark).unwrap(), json!({ "gone": true }));
        assert!(names(&folder).is_empty(), "a file that was deleted does not come back by itself");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_new_file_never_replaces_another_one() {
        let (folder, top) = disk("create");
        assert_eq!(create(&top, "a.txt", "one").unwrap()["name"], "a.txt");
        assert_eq!(create(&top, "a.txt", "two").unwrap()["name"], "a 2.txt");
        assert_eq!(fs::read_to_string(folder.join("a.txt")).unwrap(), "one");
        for name in ["", ".hidden", "../b.txt", "a/b.txt"] {
            assert!(create(&top, name, "x").is_err(), "{name} was made");
        }
        assert!(create(&format!("{top}/none"), "a.txt", "x").is_err());
        assert!(create("../", "a.txt", "x").is_err() && create("/etc", "a.txt", "x").is_err());
        assert_eq!(names(&folder), ["a 2.txt", "a.txt"]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_text_is_opened() {
        let (folder, top) = disk("kinds");
        let write = |name: &str, bytes: &[u8]| fs::write(folder.join(name), bytes).unwrap();
        write("latin.txt", b"caf\xe9");
        write("wide.txt", b"\xff\xfea\0b\0");
        write("program", b"\x7fELF\0\0");
        write("large.log", &vec![b'a'; LARGEST as usize + 1]);
        write("full.log", &vec![b'a'; LARGEST as usize]);
        write("empty.txt", b"");
        symlink("/etc/passwd", folder.join("out.txt")).unwrap();
        fs::create_dir(folder.join("folder")).unwrap();
        for (name, reason) in [
            ("latin.txt", "UTF-8"), ("wide.txt", "UTF-8"), ("program", "not a text file"), ("large.log", "2 MB"),
            ("folder", "not a file"), ("out.txt", "outside the disk"), ("../x", "cannot be opened"),
        ] {
            let error = open(&format!("{top}/{name}")).unwrap_err();
            assert!(error.contains(reason), "{name}: {error}");
            assert!(name == "large.log" || save(&format!("{top}/{name}"), "x", "").map_or(true, |answer| answer["changed"] == true), "{name} was written");
        }
        assert!(open(&format!("{top}/full.log")).is_ok());
        assert_eq!(open(&format!("{top}/empty.txt")).unwrap()["text"], "");
        assert_eq!(fs::read(folder.join("latin.txt")).unwrap(), b"caf\xe9");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_file_that_can_only_be_read_stays() {
        if unsafe { libc::geteuid() } == 0 {
            return; // Nothing is closed to root.
        }
        let (folder, top) = disk("read-only");
        let (file, path) = (folder.join("a.txt"), format!("{top}/a.txt"));
        fs::write(&file, "old").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o444)).unwrap();
        assert_eq!(open(&path).unwrap()["readOnly"], true);
        assert!(save(&path, "new", &mark_of(&path)).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "old");
        assert_eq!(names(&folder), ["a.txt"]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn unsaved_text_is_kept_until_it_is_not_needed() {
        keep(7, &json!({ "id": 7, "text": "مرحبا" })).unwrap();
        keep(8, &json!({ "id": 8, "text": "b" })).unwrap();
        keep(7, &json!({ "id": 7, "text": "later" })).unwrap();
        let mode = |path: &Path| path.metadata().unwrap().mode() & 0o777;
        assert_eq!((mode(&kept_folder()), mode(&kept_folder().join("7.json"))), (0o700, 0o600));
        fs::write(kept_folder().join("9.json"), "{ half a").unwrap();
        // Another test, of locked folders, keeps a text at the same time.
        let mine = || -> Vec<Value> {
            let all = kept().unwrap();
            all.as_array().unwrap().iter().filter(|one| one["id"].as_u64().is_none_or(|id| [7, 8, 9].contains(&id))).cloned().collect()
        };
        // The damaged one is named once, and what is left of it stays.
        let first = mine();
        let damaged = kept_folder().join("9.json.damaged");
        assert_eq!(first[2], json!({ "damaged": damaged, "why": "It is damaged" }));
        assert_eq!(fs::read_to_string(&damaged).unwrap(), "{ half a");
        assert_eq!(json!(mine()), json!([{ "id": 7, "text": "later" }, { "id": 8, "text": "b" }]));
        forget(7).unwrap();
        forget(7).unwrap();
        assert_eq!(mine().len(), 1);
        for id in [8, 9] {
            forget(id).unwrap();
        }
        fs::remove_file(damaged).unwrap();
    }
}
