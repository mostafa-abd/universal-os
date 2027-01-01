//! Programs for Linux that came as one file (AppImage). Opening one starts it, and it can do all
//! that the person can. So the page asks before the first start, and this list keeps which files
//! somebody has agreed to: by their content, so a file that was changed is asked about again. The
//! page says which file it asked about, and no other one starts instead.

use crate::files::{existing, home, why};
use crate::publisher;
use crate::run::{self, start_with, Answer};
use crate::{app_files, safe, safety};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::os::unix::fs::{FileExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once};
use std::time::UNIX_EPOCH;

const MOST: usize = 500;
const NO_PROGRAM: &str = "This is not an AppImage, or the file is damaged";
/// The library that older ones need to show their files. Debian does not bring it along.
const OLD_LIBRARY: &str = "libfuse.so.2";

fn place() -> PathBuf {
    home().join(".local/share/universal-os/programs.json")
}

/// A file as it is now. The last number changes with everything that is done to it.
fn state(path: &Path) -> Answer<String> {
    let about = fs::metadata(path).map_err(why)?;
    Ok(format!("{}.{}.{}.{}.{}.{}.{}", about.dev(), about.ino(), about.size(), about.mtime(), about.mtime_nsec(), about.ctime(), about.ctime_nsec()))
}

/// One that somebody has agreed to.
#[derive(Clone, Debug, PartialEq)]
struct Known {
    sum: String,
    size: u64,
    state: String,
}

#[derive(Debug, Default)]
struct List(Vec<Known>);

impl List {
    fn read(place: &Path) -> Self {
        let value: Value = fs::read(place).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        let one = |one: &Value| Some(Known { sum: one["sum"].as_str()?.to_owned(), size: one["size"].as_u64()?, state: one["state"].as_str()?.to_owned() });
        List(value["programs"].as_array().into_iter().flatten().filter_map(one).collect())
    }

    fn write(&self, place: &Path) -> Answer<()> {
        let list: Vec<Value> = self.0.iter().map(|one| json!({ "sum": one.sum, "size": one.size, "state": one.state })).collect();
        fs::create_dir_all(place.parent().unwrap_or(place)).map_err(why)?;
        safe::write(place, json!({ "version": 1, "programs": list }).to_string().as_bytes(), 0o600).map_err(why)
    }

    /// Whether somebody has agreed to this file. It is only read when something about it is new.
    fn has(&self, path: &Path) -> Answer<bool> {
        let state = state(path)?;
        if self.0.iter().any(|one| one.state == state) {
            return Ok(true);
        }
        let size = fs::metadata(path).map_err(why)?.len();
        if !self.0.iter().any(|one| one.size == size) {
            return Ok(false);
        }
        let sum = publisher::sum(path).map_err(why)?;
        Ok(self.0.iter().any(|one| one.sum == sum))
    }

    fn put(&mut self, path: &Path) -> Answer<()> {
        let known = Known { sum: publisher::sum(path).map_err(why)?, size: fs::metadata(path).map_err(why)?.len(), state: state(path)? };
        self.0.retain(|one| one.sum != known.sum);
        self.0.insert(0, known);
        self.0.truncate(MOST);
        Ok(())
    }
}

/// The beginning of a program, when it is an AppImage.
fn beginning(path: &Path) -> Answer<Vec<u8>> {
    let file = File::open(path).map_err(why)?;
    let mut bytes = vec![0; 1 << 18];
    let size = file.read_at(&mut bytes, 0).map_err(why)?;
    bytes.truncate(size);
    let is_one = bytes.starts_with(b"\x7FELF") && matches!(bytes.get(8..11), Some([b'A', b'I', 1 | 2]));
    if is_one { Ok(bytes) } else { Err(NO_PROGRAM.into()) }
}

fn program(path: &str) -> Answer<PathBuf> {
    let full = existing(path)?;
    if !full.is_file() {
        return Err("This is not a file".into());
    }
    beginning(&full).map(|_| full)
}

/// { asks, state, from, since, size }. `since` is when the file came here, in milliseconds.
fn look(path: &str) -> Answer<Value> {
    let full = program(path)?;
    if List::read(&place()).has(&full)? {
        return Ok(json!({ "asks": false }));
    }
    let about = fs::metadata(&full).map_err(why)?;
    Ok(json!({ "asks": true, "state": state(&full)?, "from": safety::origin(path)?, "since": since(&full), "size": about.len() }))
}

/// When a file came here, in milliseconds.
pub fn since(path: &Path) -> Option<u64> {
    let about = fs::metadata(path).ok()?;
    let time = about.created().or_else(|_| about.modified()).ok()?;
    Some(time.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// Without a way to show the files in it, the program unpacks itself first.
fn has_to_unpack(beginning: &[u8]) -> bool {
    let is_old = beginning.windows(OLD_LIBRARY.len()).any(|part| part == OLD_LIBRARY.as_bytes());
    let has = |name: &str| ["/usr/lib/x86_64-linux-gnu", "/lib/x86_64-linux-gnu", "/usr/bin"].iter().any(|folder| Path::new(folder).join(name).exists());
    !Path::new("/dev/fuse").exists() || !has("fusermount3") || (is_old && !has(OLD_LIBRARY))
}

/// Not in /tmp, which lies in the memory. What a program left there is gone with the next session.
fn room() -> Answer<PathBuf> {
    static FIRST: Once = Once::new();
    let folder = home().join(".cache/universal-os/programs");
    FIRST.call_once(|| drop(fs::remove_dir_all(&folder)));
    fs::create_dir_all(&folder).map_err(why)?;
    Ok(folder)
}

/// `agreed` is the state of the file that the page asked about, or nothing.
fn start(path: &str, agreed: Option<&str>) -> Answer<()> {
    static ONE: Mutex<()> = Mutex::new(());
    let full = program(path)?;
    {
        let _one = ONE.lock().unwrap();
        let mut list = List::read(&place());
        if !list.has(&full)? {
            if agreed != Some(state(&full)?.as_str()) {
                return Err(if agreed.is_some() { "This file was changed just now. Open it again" } else { "The opening of this program has not been approved yet" }.into());
            }
            let_run(&full)?;
            list.put(&full)?;
            list.write(&place())?;
        } else {
            let_run(&full)?;
        }
    }
    if let Some(entry) = app_files::limited_entry(&full) {
        return run::start("gio", &["launch", &entry.to_string_lossy()]);
    }
    let unpacks = has_to_unpack(&beginning(&full)?).then(room).transpose()?;
    let words: Vec<(&str, String)> = unpacks.iter().flat_map(|room| [("APPIMAGE_EXTRACT_AND_RUN", "1".to_owned()), ("TMPDIR", room.to_string_lossy().into_owned())]).collect();
    start_with(&full.to_string_lossy(), &[], &words)
}

/// Downloaded files may not be started until somebody allows it.
fn let_run(path: &Path) -> Answer<()> {
    let mode = |path: &Path| fs::metadata(path).map(|about| about.permissions().mode());
    if mode(path).map_err(why)? & 0o100 == 0 {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode(path).map_err(why)? & 0o777 | 0o100));
    }
    if mode(path).map_err(why)? & 0o100 != 0 { Ok(()) } else { Err("Programs cannot start from this disk. First copy it to your home folder".into()) }
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let path = args.first().and_then(Value::as_str).ok_or("Unknown request")?;
    match name {
        "programs.look" => look(path),
        "programs.start" => start(path, args.get(1).and_then(Value::as_str)).map(|()| Value::Null),
        _ => Err("Unknown request".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_is_asked_about_once_and_again_when_it_changed() {
        let folder = std::env::temp_dir().join(format!("uos-programs-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let (one, other, notes) = (folder.join("a.AppImage"), folder.join("b.AppImage"), folder.join("list/programs.json"));
        fs::write(&one, "one").unwrap();
        let mut list = List::read(&notes);
        assert_eq!(list.has(&one), Ok(false));
        list.put(&one).unwrap();
        list.write(&notes).unwrap();
        let list = List::read(&notes);
        assert_eq!(list.has(&one), Ok(true));
        // Another name, a copy, and the right to run it change nothing.
        fs::copy(&one, &other).unwrap();
        let_run(&one).unwrap();
        assert_eq!((list.has(&one), list.has(&other)), (Ok(true), Ok(true)));
        fs::write(&one, "two").unwrap();
        fs::write(&other, "three").unwrap();
        assert_eq!((list.has(&one), list.has(&other)), (Ok(false), Ok(false)));
        fs::write(&notes, "no list").unwrap();
        assert_eq!(List::read(&notes).0, []);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_an_appimage_is_one() {
        let file = std::env::temp_dir().join(format!("uos-programs-kind-{}", std::process::id()));
        for (bytes, is_one) in [(&b"\x7FELF\x02\x01\x01\0AI\x02\0"[..], true), (b"\x7FELF\x02\x01\x01\0\0\0\0", false), (b"#!/bin/sh", false), (b"", false)] {
            fs::write(&file, bytes).unwrap();
            assert_eq!(beginning(&file).is_ok(), is_one);
        }
        fs::remove_file(file).unwrap();
        assert!(has_to_unpack(b"\x7FELF libfuse.so.2") || Path::new("/usr/lib/x86_64-linux-gnu").join(OLD_LIBRARY).exists());
    }
}
