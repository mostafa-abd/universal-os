//! Writes a file so that a power cut leaves the old one or the new one, never half of one.

use serde_json::Value;
use std::fs::{self, File, OpenOptions};
use std::io::{Result, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// The name for the next version of a file, next to it. Nobody sees it, no other work of this program
/// has the same one, and it is short, also where the name of the file itself is as long as it can be.
pub fn beside(file: &Path) -> PathBuf {
    static LAST: AtomicU64 = AtomicU64::new(0);
    file.with_file_name(format!(".universal-os-{}-{}.new", std::process::id(), LAST.fetch_add(1, Ordering::Relaxed)))
}

/// The new text arrives on the disk first, and only then takes the name of the old one. `mode` counts
/// for the new file, whatever the old one had.
pub fn write(file: &Path, bytes: &[u8], mode: u32) -> Result<()> {
    // Two at once would write into the same new one.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    let mut name = file.file_name().unwrap_or_default().to_owned();
    name.push(".new");
    let new = file.with_file_name(name);
    let _ = fs::remove_file(&new);
    let made = OpenOptions::new().write(true).create_new(true).mode(mode).open(&new);
    let done = made.and_then(|mut out| out.write_all(bytes).and_then(|()| out.sync_all())).and_then(|()| fs::rename(&new, file));
    if done.is_err() {
        let _ = fs::remove_file(&new);
        return done;
    }
    settle(file.parent().unwrap_or(file));
    Ok(())
}

/// The same for a copy of a file. Half of one never has the name of a whole one.
pub fn copy(from: &Path, to: &Path) -> Result<()> {
    let new = beside(to);
    let done = fs::copy(from, &new).and_then(|_| File::open(&new)?.sync_all()).and_then(|()| fs::rename(&new, to));
    if done.is_err() {
        let _ = fs::remove_file(&new);
        return done;
    }
    settle(to.parent().unwrap_or(to));
    Ok(())
}

/// What this system has written into a file as JSON. When nobody can understand it any more, it goes
/// to the side with the end ".damaged": the next one would take its place, and it may still be of use.
pub fn json(file: &Path) -> Option<Value> {
    let bytes = fs::read(file).ok()?;
    let value = serde_json::from_slice(&bytes).ok();
    if value.is_none() && !bytes.is_empty() {
        let mut name = file.file_name().unwrap_or_default().to_owned();
        name.push(".damaged");
        eprintln!("{} is damaged and was set aside", file.display());
        let _ = fs::rename(file, file.with_file_name(name));
    }
    value
}

/// Waits until the disk knows the names in a folder.
pub fn settle(folder: &Path) {
    let _ = File::open(folder).and_then(|folder| folder.sync_all());
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn what_is_damaged_is_set_aside() {
        let folder = std::env::temp_dir().join(format!("uos-damaged-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("accounts.json");
        assert_eq!(json(&file), None);
        fs::write(&file, "[1]").unwrap();
        assert_eq!(json(&file), Some(serde_json::json!([1])));
        fs::write(&file, "[{\"address\": \"mona@").unwrap();
        assert_eq!(json(&file), None);
        assert!(!file.exists() && fs::read_to_string(folder.join("accounts.json.damaged")).unwrap().contains("mona@"));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_copy_that_fails_leaves_nothing_behind() {
        let folder = std::env::temp_dir().join(format!("uos-copy-{}", std::process::id()));
        fs::create_dir_all(folder.join("source")).unwrap();
        fs::write(folder.join("a"), "one").unwrap();
        copy(&folder.join("a"), &folder.join("b")).unwrap();
        assert_eq!(fs::read_to_string(folder.join("b")).unwrap(), "one");
        // A folder can be opened, and only fails later. The one from before stays.
        assert!(copy(&folder.join("source"), &folder.join("b")).is_err());
        assert_eq!(fs::read_to_string(folder.join("b")).unwrap(), "one");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 3);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_file_is_replaced_as_a_whole() {
        let folder = std::env::temp_dir().join(format!("uos-safe-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("a.json");
        // What a power cut has left here before.
        fs::write(folder.join("a.json.new"), "half").unwrap();
        write(&file, b"one", 0o600).unwrap();
        write(&file, b"two", 0o600).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "two");
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        // The old one stays when the new one cannot be written.
        assert!(write(&folder.join("missing/b"), b"x", 0o600).is_err());
        fs::remove_dir_all(folder).unwrap();
    }
}
