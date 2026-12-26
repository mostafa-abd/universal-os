//! The pictures in Notes. The page keeps the text of the notes, and each picture is a file of its
//! own, named after what is in it, so the same picture is there only once. Notes that become files
//! are written here too, because their pictures go along.

use crate::capture::short;
use crate::files::{existing, free, good_name, home, why};
use crate::pictures;
use crate::run::Answer;
use crate::safe;
use serde_json::Value;
use std::fs;
use std::io::ErrorKind;
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};

pub fn store() -> PathBuf {
    home().join(".local/share/universal-os/notes")
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let text = args.first().and_then(Value::as_str).unwrap_or_default();
    match name {
        "notes.keep" => keep(&store(), text).map(Value::from),
        "notes.drop" => drop_one(&store(), text),
        "notes.export" => {
            let folder = existing(text)?;
            if !folder.is_dir() {
                return Err("This is not a folder".into());
            }
            let name = args.get(1).and_then(Value::as_str).unwrap_or_default();
            export(&store(), &folder, name, args.get(2).unwrap_or(&Value::Null)).map(|path| short(&path))
        }
        _ => Err(format!("Unknown request: {name}")),
    }
}

/// Only names that this file gives, so no other file can be meant.
fn is_ours(name: &str) -> bool {
    let end = |end| ["jpg", "png", "webp"].contains(&end);
    name.split_once('.').is_some_and(|(start, last)| {
        start.len() == 16 && start.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) && end(last)
    })
}

fn keep(folder: &Path, data: &str) -> Answer<String> {
    let (bytes, format) = pictures::read(data)?;
    if format == "pdf" {
        return Err("This is not a picture".into());
    }
    let name = format!("{:016x}.{format}", pictures::number_of(&bytes));
    let file = folder.join(&name);
    if !file.exists() {
        fs::create_dir_all(folder).map_err(why)?;
        safe::write(&file, &bytes, 0o644).map_err(why)?;
    }
    Ok(name)
}

fn drop_one(folder: &Path, name: &str) -> Answer<Value> {
    if !is_ours(name) {
        return Err("This is not a picture of a note".into());
    }
    match fs::remove_file(folder.join(name)) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(why(error)),
        _ => Ok(Value::Null),
    }
}

/// Writes notes into a new folder. `what` is { files: [{ name, text }], pictures: [name] }.
fn export(store: &Path, folder: &Path, name: &str, what: &Value) -> Answer<PathBuf> {
    let place = free(folder, good_name(name)?);
    fs::create_dir(&place).map_err(why)?;
    // Half of the notes would look like all of them.
    // The disk is asked once for all of them, because there can be hundreds.
    let arrives = || {
        let folder = fs::File::open(&place)?;
        if unsafe { libc::syncfs(folder.as_raw_fd()) } == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
    };
    fill(store, &place, what).and_then(|()| arrives().map_err(why)).inspect_err(|_| drop(fs::remove_dir_all(&place)))?;
    Ok(place)
}

fn fill(store: &Path, place: &Path, what: &Value) -> Answer<()> {
    let list = |key: &str| what[key].as_array().map(Vec::as_slice).unwrap_or_default();
    for file in list("files") {
        let name = good_name(file["name"].as_str().unwrap_or_default())?;
        fs::write(free(place, name), file["text"].as_str().unwrap_or_default()).map_err(why)?;
    }
    let pictures = place.join("pictures");
    for name in list("pictures").iter().filter_map(Value::as_str).filter(|name| is_ours(name) && store.join(name).is_file()) {
        fs::create_dir_all(&pictures).map_err(why)?;
        fs::copy(store.join(name), pictures.join(name)).map_err(why)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::base64;

    #[test]
    fn notes_become_files_with_their_pictures() {
        let folder = std::env::temp_dir().join(format!("notes-out-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let (store, target) = (folder.join("store"), folder.join("target"));
        fs::create_dir_all(&target).unwrap();
        let picture = keep(&store, &base64(b"\x89PNG\r\n\x1a\nmore")).unwrap();
        fs::write(store.join("secret"), "x").unwrap();
        let what = serde_json::json!({
            "files": [{ "name": "a.md", "text": "One" }, { "name": "a.md", "text": "Two" }],
            "pictures": [picture, "../store/secret", "secret", "0123456789abcdef.png"],
        });
        let first = export(&store, &target, "Trip", &what).unwrap();
        let second = export(&store, &target, "Trip", &what).unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read_dir(&first).unwrap().count(), 3);
        assert_eq!(fs::read_dir(first.join("pictures")).unwrap().count(), 1);
        for name in ["../x", "a/b", ""] {
            let what = serde_json::json!({ "files": [{ "name": name, "text": "" }] });
            assert!(export(&store, &target, "Bad", &what).is_err() && export(&store, &target, name, &what).is_err());
        }
        assert_eq!(fs::read_dir(&target).unwrap().count(), 2);
        let _ = fs::remove_dir_all(&folder);
    }

    #[test]
    fn a_picture_is_kept_once_and_only_ours_are_dropped() {
        let folder = std::env::temp_dir().join(format!("notes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let data = base64(b"\x89PNG\r\n\x1a\nmore");
        let name = keep(&folder, &data).unwrap();
        assert!(is_ours(&name) && name.ends_with(".png"));
        assert_eq!(keep(&folder, &data).unwrap(), name);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        assert!(keep(&folder, &base64(b"%PDF-1.7")).is_err());
        assert!(keep(&folder, "text").is_err());
        for other in ["", "../x.png", "0123456789abcdef.png/..", "0123456789ABCDEF.png", "0123456789abcdef.txt", "0123456789abcdef.png.part"] {
            assert!(drop_one(&folder, other).is_err(), "{other}");
        }
        drop_one(&folder, &name).unwrap();
        drop_one(&folder, &name).unwrap();
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&folder);
    }
}
