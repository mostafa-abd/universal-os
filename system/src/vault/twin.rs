//! An exact second copy of a folder, and the proof that it is one. The first folder is deleted
//! after that, so nothing is guessed here: what cannot be copied exactly is a reason to stop
//! before anything has changed.

use crate::files::why;
use crate::run::Answer;
use std::collections::HashMap;
use std::ffi::{CString, OsStr, OsString};
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

const DEEPEST: usize = 200;
const PART: usize = 1 << 20;
pub const STOPPED: &str = "It was stopped. Nothing was changed";

/// Whether to go on, and who hears how many bytes are done.
pub struct Watch<'a> {
    pub stop: &'a AtomicBool,
    pub tell: &'a dyn Fn(u64),
}

impl Watch<'_> {
    fn passed(&self, bytes: u64) -> Answer<()> {
        (self.tell)(bytes);
        if self.stop.load(Ordering::Relaxed) { Err(STOPPED.into()) } else { Ok(()) }
    }
}

#[derive(Debug, Default, PartialEq, Clone, Copy)]
pub struct Size {
    pub files: u64,
    pub bytes: u64,
}

fn c_path(path: &Path) -> CString {
    CString::new(path.as_os_str().as_bytes()).unwrap_or_default()
}

fn about(path: &Path, reason: impl Into<String>) -> String {
    format!("“{}”: {}", path.file_name().unwrap_or_default().to_string_lossy(), reason.into())
}

fn failed(path: &Path) -> impl Fn(io::Error) -> String + '_ {
    move |error| about(path, why(error))
}

/// The names in a folder, always in the same order. One that cannot be read is an error.
pub fn names(folder: &Path) -> Answer<Vec<OsString>> {
    let entries = fs::read_dir(folder).map_err(failed(folder))?;
    let mut names = entries.map(|entry| entry.map(|entry| entry.file_name())).collect::<io::Result<Vec<_>>>().map_err(failed(folder))?;
    names.sort();
    Ok(names)
}

fn walk(path: &Path, depth: usize, visit: &mut dyn FnMut(&Path, &Metadata) -> Answer<()>) -> Answer<()> {
    if depth > DEEPEST {
        return Err(about(path, "There are too many nested folders"));
    }
    let look = path.symlink_metadata().map_err(failed(path))?;
    visit(path, &look)?;
    if look.is_dir() {
        for name in names(path)? {
            walk(&path.join(name), depth + 1, visit)?;
        }
    }
    Ok(())
}

/* ---------- Marks that programs put on files, such as tags ---------- */

fn mark_names(path: &Path) -> io::Result<Vec<CString>> {
    let path = c_path(path);
    let size = unsafe { libc::llistxattr(path.as_ptr(), std::ptr::null_mut(), 0) };
    if size < 0 {
        let error = io::Error::last_os_error();
        return if error.raw_os_error() == Some(libc::EOPNOTSUPP) { Ok(Vec::new()) } else { Err(error) };
    }
    let mut text = vec![0u8; size as usize + 1024];
    let size = unsafe { libc::llistxattr(path.as_ptr(), text.as_mut_ptr().cast(), text.len()) };
    if size < 0 {
        return Err(io::Error::last_os_error());
    }
    text.truncate(size as usize);
    // The others belong to the system and are made anew by it.
    let mut names: Vec<CString> =
        text.split(|byte| *byte == 0).filter(|name| name.starts_with(b"user.")).filter_map(|name| CString::new(name).ok()).collect();
    names.sort();
    Ok(names)
}

fn marks(path: &Path) -> io::Result<Vec<(CString, Vec<u8>)>> {
    let names = mark_names(path)?;
    let path = c_path(path);
    let read = |name: CString| {
        let mut value = vec![0u8; 65536];
        let size = unsafe { libc::lgetxattr(path.as_ptr(), name.as_ptr(), value.as_mut_ptr().cast(), value.len()) };
        if size < 0 {
            return Err(io::Error::last_os_error());
        }
        value.truncate(size as usize);
        Ok((name, value))
    };
    names.into_iter().map(read).collect()
}

/// Gives the second item the marks of the first one.
pub fn copy_marks(from: &Path, to: &Path) -> io::Result<()> {
    let (old, new) = (marks(from)?, mark_names(to)?);
    let path = c_path(to);
    for name in new.iter().filter(|name| !old.iter().any(|(other, _)| other == *name)) {
        unsafe { libc::lremovexattr(path.as_ptr(), name.as_ptr()) };
    }
    for (name, value) in old {
        if unsafe { libc::lsetxattr(path.as_ptr(), name.as_ptr(), value.as_ptr().cast(), value.len(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

/* ---------- Looking ---------- */

/// Shows every file in a folder and in the folders below it.
pub fn each_file(top: &Path, visit: &mut dyn FnMut(&Metadata)) -> Answer<()> {
    walk(top, 0, &mut |_, look| {
        if look.is_file() {
            visit(look);
        }
        Ok(())
    })
}

/// How much there is, or why this folder cannot be copied exactly.
pub fn measure(top: &Path) -> Answer<Size> {
    let me = unsafe { libc::getuid() };
    let mut size = Size::default();
    walk(top, 0, &mut |path, look| {
        let kind = look.file_type();
        if look.uid() != me {
            return Err(about(path, "This item belongs to another person"));
        }
        if kind.is_fifo() || kind.is_socket() || kind.is_block_device() || kind.is_char_device() {
            return Err(about(path, "This is not a file, so it cannot be encrypted"));
        }
        let needed = if kind.is_dir() { libc::R_OK | libc::X_OK } else { libc::R_OK };
        if !kind.is_symlink() && unsafe { libc::access(c_path(path).as_ptr(), needed) } != 0 {
            return Err(about(path, "This item cannot be read"));
        }
        if kind.is_file() {
            size.files += 1;
            // A file can have holes that take no room.
            size.bytes += look.len().min(look.blocks() * 512 + 4096);
        }
        Ok(())
    })?;
    Ok(size)
}

/// A number for the state of a whole folder. Any change of a file in it gives another one, also a
/// change that puts back the old date. The folder itself may be moved.
pub fn stamp(top: &Path) -> Answer<String> {
    let mut sum = ring::digest::Context::new(&ring::digest::SHA256);
    walk(top, 0, &mut |path, look| {
        let place = path.strip_prefix(top).unwrap_or(path).as_os_str().as_bytes();
        sum.update(&(place.len() as u64).to_le_bytes());
        sum.update(place);
        let mut parts = vec![look.ino(), u64::from(look.mode())];
        if path != top {
            parts.extend([look.mtime() as u64, look.mtime_nsec() as u64, look.ctime() as u64, look.ctime_nsec() as u64]);
        }
        if look.is_file() {
            parts.push(look.len());
        }
        for part in parts {
            sum.update(&part.to_le_bytes());
        }
        Ok(())
    })?;
    Ok(sum.finish().as_ref().iter().map(|byte| format!("{byte:02x}")).collect())
}

/* ---------- Copying ---------- */

/// Copies what is in a folder into another one, which is there and empty.
pub fn copy(from: &Path, to: &Path, watch: &Watch) -> Answer<()> {
    fill(from, to, &mut HashMap::new(), watch)
}

/// Puts an exact copy of one item under a name that is not taken yet, and looks whether it is one.
pub fn copy_one(from: &Path, to: &Path, watch: &Watch) -> Answer<()> {
    copy_item(from, to, &mut HashMap::new(), watch)?;
    compare(from, to, watch)
}

type Links = HashMap<(u64, u64), PathBuf>;

fn fill(from: &Path, to: &Path, links: &mut Links, watch: &Watch) -> Answer<()> {
    for name in names(from)? {
        copy_item(&from.join(&name), &to.join(&name), links, watch)?;
    }
    dress(from, to)
}

fn copy_item(from: &Path, to: &Path, links: &mut Links, watch: &Watch) -> Answer<()> {
    let look = from.symlink_metadata().map_err(failed(from))?;
    let kind = look.file_type();
    if kind.is_dir() {
        fs::DirBuilder::new().mode(0o700).create(to).map_err(failed(from))?;
        return fill(from, to, links, watch);
    }
    if kind.is_symlink() {
        let target = fs::read_link(from).map_err(failed(from))?;
        std::os::unix::fs::symlink(target, to).map_err(failed(from))?;
        return dress(from, to);
    }
    if !kind.is_file() {
        return Err(about(from, "This is not a file, so it cannot be encrypted"));
    }
    if look.nlink() > 1 {
        // One file under two names stays one file.
        if let Some(first) = links.get(&(look.dev(), look.ino())) {
            return fs::hard_link(first, to).map_err(failed(from));
        }
        links.insert((look.dev(), look.ino()), to.to_path_buf());
    }
    let mut source = File::open(from).map_err(failed(from))?;
    let mut target = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(to).map_err(failed(from))?;
    copy_bytes(&mut source, &mut target, &look, watch).map_err(|reason| if reason == STOPPED { reason } else { about(from, reason) })?;
    dress(from, to)
}

fn copy_bytes(source: &mut File, target: &mut File, look: &Metadata, watch: &Watch) -> Answer<()> {
    let has_holes = look.blocks() * 512 < look.len();
    let mut part = vec![0u8; PART.min(look.len() as usize + 1)];
    let mut size = 0;
    loop {
        let count = match source.read(&mut part) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            count => count.map_err(why)?,
        };
        if count == 0 {
            break;
        }
        if has_holes && part[..count].iter().all(|byte| *byte == 0) {
            target.seek(SeekFrom::Current(count as i64)).map_err(why)?;
        } else {
            target.write_all(&part[..count]).map_err(why)?;
        }
        size += count as u64;
        watch.passed(count as u64)?;
    }
    if size != look.len() {
        return Err("It was changed while it was being read".into());
    }
    if has_holes {
        target.set_len(size).map_err(why)?;
    }
    Ok(())
}

/// Marks, rights and dates. For a folder this comes after its content.
pub fn dress(from: &Path, to: &Path) -> Answer<()> {
    let look = from.symlink_metadata().map_err(failed(from))?;
    copy_marks(from, to).map_err(failed(from))?;
    if !look.is_symlink() {
        fs::set_permissions(to, fs::Permissions::from_mode(look.mode() & 0o7777)).map_err(failed(from))?;
    }
    let time = |seconds: i64, part: i64| libc::timespec { tv_sec: seconds as _, tv_nsec: part as _ };
    let times = [time(look.atime(), look.atime_nsec()), time(look.mtime(), look.mtime_nsec())];
    match unsafe { libc::utimensat(libc::AT_FDCWD, c_path(to).as_ptr(), times.as_ptr(), libc::AT_SYMLINK_NOFOLLOW) } {
        0 => Ok(()),
        _ => Err(failed(from)(io::Error::last_os_error())),
    }
}

/* ---------- The proof ---------- */

/// Reads both folders completely. Everything has to be the same: names, contents, dates, rights,
/// marks, and where links lead.
pub fn compare(one: &Path, other: &Path, watch: &Watch) -> Answer<()> {
    let differs = |what: &str| Err(about(one, format!("The encrypted copy is not the same ({what})")));
    let (old, new) = (one.symlink_metadata().map_err(failed(one))?, other.symlink_metadata().map_err(failed(one))?);
    if old.file_type() != new.file_type() || (old.mode() ^ new.mode()) & 0o7777 != 0 && !old.is_symlink() {
        return differs("kind");
    }
    if (old.mtime(), old.mtime_nsec()) != (new.mtime(), new.mtime_nsec()) {
        return differs("date");
    }
    if marks(one).map_err(failed(one))? != marks(other).map_err(failed(one))? {
        return differs("marks");
    }
    if old.is_symlink() {
        let target = |path: &Path| fs::read_link(path).map_err(failed(one));
        return if target(one)? == target(other)? { Ok(()) } else { differs("target") };
    }
    if old.is_dir() {
        let list = names(one)?;
        if list != names(other)? {
            return differs("names");
        }
        return list.iter().try_for_each(|name| compare(&one.join(name), &other.join(name), watch));
    }
    if old.len() != new.len() {
        return differs("size");
    }
    let (mut first, mut second) = (File::open(one).map_err(failed(one))?, File::open(other).map_err(failed(one))?);
    let mut parts = (vec![0u8; PART.min(old.len() as usize + 1)], vec![0u8; PART.min(old.len() as usize + 1)]);
    loop {
        let count = read_full(&mut first, &mut parts.0).map_err(failed(one))?;
        if count != read_full(&mut second, &mut parts.1).map_err(failed(one))? || parts.0[..count] != parts.1[..count] {
            return differs("content");
        }
        if count == 0 {
            return Ok(());
        }
        watch.passed(count as u64)?;
    }
}

fn read_full(file: &mut File, part: &mut [u8]) -> io::Result<usize> {
    let mut size = 0;
    while size < part.len() {
        match file.read(&mut part[size..]) {
            Ok(0) => break,
            Ok(count) => size += count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(size)
}

/* ---------- Deleting ---------- */

/// Deletes a folder with everything in it, also what may not be written. Links are deleted
/// themselves, and nothing that is mounted is entered.
pub fn remove(top: &Path) -> Answer<()> {
    if !super::cipher::mounted_below(top).is_empty() {
        return Err(about(top, "Something in this folder is still open"));
    }
    remove_item(top)
}

fn remove_item(path: &Path) -> Answer<()> {
    let look = match path.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        look => look.map_err(failed(path))?,
    };
    if !look.is_dir() {
        return fs::remove_file(path).map_err(failed(path));
    }
    if look.mode() & 0o700 != 0o700 {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(failed(path))?;
    }
    // A folder can hold more names than fit into one reading, so it is read until it is empty.
    for name in names(path)? {
        remove_item(&path.join(name))?;
    }
    fs::remove_dir(path).map_err(failed(path))
}

/// The room that is free for the user where this folder lies.
pub fn room(folder: &Path) -> u64 {
    let mut about = unsafe { std::mem::zeroed::<libc::statvfs>() };
    if unsafe { libc::statvfs(c_path(folder).as_ptr(), &mut about) } == 0 { about.f_bavail * about.f_frsize } else { 0 }
}

/// Programs that have a file of this folder open, or work in it. A program that is only being started has
/// for a moment everything open that this one has, and one that ends needs a moment as well. So whoever is
/// there has to be there for longer.
pub fn users(folder: &Path) -> Vec<String> {
    let mut found = users_now(folder);
    for _ in 0..10 {
        if found.is_empty() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
        let now = users_now(folder);
        found.retain(|name| now.contains(name));
    }
    found
}

fn users_now(folder: &Path) -> Vec<String> {
    let me = std::process::id().to_string();
    let mut found: Vec<String> = Vec::new();
    for entry in fs::read_dir("/proc").into_iter().flatten().flatten() {
        let name = entry.file_name();
        if !name.as_bytes().iter().all(u8::is_ascii_digit) || name == OsStr::new(&me) {
            continue;
        }
        let process = entry.path();
        let is_inside = |link: PathBuf| fs::read_link(link).is_ok_and(|target| target.starts_with(folder));
        let mut files = fs::read_dir(process.join("fd")).into_iter().flatten().flatten().map(|file| file.path());
        if !(is_inside(process.join("cwd")) || is_inside(process.join("exe")) || files.any(is_inside)) {
            continue;
        }
        let name = fs::read(process.join("comm")).unwrap_or_default();
        let name = String::from_utf8_lossy(&name).trim().to_owned();
        let shown = match name.as_str() {
            "" | "gocryptfs" => continue,
            "brave" => "Browser",
            "terminal" | "foot" | "bash" | "sh" => "Terminal",
            "soffice.bin" => "LibreOffice",
            other => other,
        };
        if !found.iter().any(|other| other == shown) {
            found.push(shown.to_owned());
        }
    }
    found
}

pub fn list_of(names: &[String]) -> String {
    match names {
        [] => "Another program".into(),
        [name] => name.clone(),
        [names @ .., last] => format!("{} and {last}", names.join(", ")),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("uos-vault-{name}-{}", std::process::id()));
        let _ = remove(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder.canonicalize().unwrap()
    }

    /// A folder with all the odd things that a real one can have.
    pub fn fill_with_oddities(top: &Path) {
        let at = |name: &str| top.join(name);
        fs::create_dir_all(at("deep/deeper")).unwrap();
        fs::write(at("plan.txt"), "a plan").unwrap();
        fs::write(at("empty"), "").unwrap();
        fs::write(at("deep/ملف سرّي 1%.txt"), "سر").unwrap();
        fs::write(at(&format!("deep/{}", "n".repeat(255))), "long name").unwrap();
        fs::write(top.join(OsString::from_vec(b"not \xff text\n".to_vec())), "odd").unwrap();
        fs::write(at(".hidden"), "h").unwrap();
        fs::write(at("deep/deeper/large"), (0..3_000_017u32).map(|at| (at * 7 % 251) as u8).collect::<Vec<_>>()).unwrap();
        fs::hard_link(at("plan.txt"), at("deep/same plan.txt")).unwrap();
        std::os::unix::fs::symlink("/etc/passwd", at("way-out")).unwrap();
        std::os::unix::fs::symlink("nowhere", at("deep/broken")).unwrap();
        let hole = File::create(at("hole")).unwrap();
        hole.set_len(20 << 20).unwrap();
        (&hole).write_all(b"start").unwrap();
        fs::write(at("run.sh"), "#!/bin/sh").unwrap();
        fs::set_permissions(at("run.sh"), fs::Permissions::from_mode(0o750)).unwrap();
        fs::write(at("deep/read only"), "r").unwrap();
        fs::set_permissions(at("deep/read only"), fs::Permissions::from_mode(0o400)).unwrap();
        let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_nanos(1_234_567_890_123_456_789);
        File::options().write(true).open(at("plan.txt")).unwrap().set_modified(old).unwrap();
        fs::set_permissions(at("deep/deeper"), fs::Permissions::from_mode(0o500)).unwrap();
    }

    pub fn quiet() -> Watch<'static> {
        static NEVER: AtomicBool = AtomicBool::new(false);
        Watch { stop: &NEVER, tell: &|_| {} }
    }

    #[test]
    fn a_copy_is_exact_and_every_difference_is_found() {
        let top = folder("twin");
        let (one, two) = (top.join("one"), top.join("two"));
        fs::create_dir(&one).unwrap();
        fs::create_dir(&two).unwrap();
        fill_with_oddities(&one);
        assert_eq!(measure(&one).unwrap().files, 11);
        assert!(measure(&one).unwrap().bytes < 10 << 20, "holes are not counted");
        let before = stamp(&one).unwrap();
        copy(&one, &two, &quiet()).unwrap();
        compare(&one, &two, &quiet()).unwrap();
        assert_eq!(stamp(&one).unwrap(), before, "reading changes nothing");
        let number = |name: &str| two.join(name).metadata().unwrap().ino();
        assert_eq!(number("plan.txt"), number("deep/same plan.txt"));

        let plan = two.join("plan.txt");
        let date = plan.metadata().unwrap().modified().unwrap();
        fs::write(&plan, "a plaN").unwrap();
        File::options().write(true).open(&plan).unwrap().set_modified(date).unwrap();
        assert!(compare(&one, &two, &quiet()).unwrap_err().contains("content"));
        fs::write(&plan, "a plan").unwrap();
        assert!(compare(&one, &two, &quiet()).unwrap_err().contains("date"));
        File::options().write(true).open(&plan).unwrap().set_modified(date).unwrap();
        compare(&one, &two, &quiet()).unwrap();
        fs::write(two.join("deep/new"), "").unwrap();
        assert!(compare(&one, &two, &quiet()).is_err());

        remove(&top).unwrap();
        assert!(!top.exists() && Path::new("/etc/passwd").exists());
    }

    #[test]
    fn a_change_that_puts_back_the_date_is_seen() {
        let top = folder("stamp");
        fs::write(top.join("a"), "one").unwrap();
        let (before, date) = (stamp(&top).unwrap(), top.join("a").metadata().unwrap().modified().unwrap());
        assert_eq!(before, stamp(&top).unwrap());
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(top.join("a"), "two").unwrap();
        File::options().write(true).open(top.join("a")).unwrap().set_modified(date).unwrap();
        assert_ne!(before, stamp(&top).unwrap());
        let before = stamp(&top).unwrap();
        let moved = top.with_extension("moved");
        let _ = remove(&moved);
        fs::rename(&top, &moved).unwrap();
        assert_eq!(before, stamp(&moved).unwrap(), "moving the folder is no change");
        remove(&moved).unwrap();
    }

    #[test]
    fn what_cannot_be_copied_exactly_is_refused_first() {
        let top = folder("refused");
        let pipe = c_path(&top.join("pipe"));
        assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
        assert!(measure(&top).unwrap_err().starts_with("“pipe”: "));
        fs::remove_file(top.join("pipe")).unwrap();
        fs::write(top.join("closed"), "x").unwrap();
        fs::set_permissions(top.join("closed"), fs::Permissions::from_mode(0)).unwrap();
        if unsafe { libc::getuid() } != 0 {
            assert!(measure(&top).unwrap_err().contains("cannot be read"));
        }
        remove(&top).unwrap();
    }

    #[test]
    fn stopping_ends_a_copy() {
        let top = folder("stop");
        fs::create_dir(top.join("two")).unwrap();
        fs::create_dir(top.join("one")).unwrap();
        fs::write(top.join("one/a"), vec![1; 3 << 20]).unwrap();
        let stop = AtomicBool::new(false);
        let watch = Watch { stop: &stop, tell: &|_| stop.store(true, Ordering::Relaxed) };
        assert_eq!(copy(&top.join("one"), &top.join("two"), &watch), Err(STOPPED.into()));
        remove(&top).unwrap();
    }

    #[test]
    fn a_program_that_works_in_a_folder_is_named() {
        let top = folder("users");
        assert!(users(&top).is_empty());
        // One that is gone in a moment does not count.
        let mut short = std::process::Command::new("sleep").arg("0.15").current_dir(&top).spawn().unwrap();
        assert!(!users_now(&top).is_empty() && users(&top).is_empty());
        short.wait().unwrap();
        let mut child = std::process::Command::new("sleep").arg("20").current_dir(&top).spawn().unwrap();
        let found = users(&top);
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(found, ["sleep"]);
        assert_eq!(list_of(&["A".into(), "B".into(), "C".into()]), "A, B and C");
        remove(&top).unwrap();
    }
}
