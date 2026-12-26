//! Files and the clipboard that all apps share. Files that were copied here can be put into other
//! apps, and a picture or a text that was copied there becomes a file.

use crate::carry::move_new;
use crate::files::{self, existing, full_path, names, page_path_of, why};
use crate::fresh;
use crate::run::{run, Answer};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

const FILES: &str = "text/uri-list";
const PLAIN: &str = "text/plain;charset=utf-8";
/// The kinds of pictures that can become a file, the best first.
const PICTURES: [(&str, &str); 5] =
    [("image/png", "png"), ("image/jpeg", "jpg"), ("image/webp", "webp"), ("image/gif", "gif"), ("image/svg+xml", "svg")];

/// The files that were copied here last, as the clipboard has them.
static OURS: Mutex<String> = Mutex::new(String::new());

/// wl-copy stays in the background until something else is copied, so nothing waits for its end.
fn copy(kind: &str, text: &str) -> Answer<()> {
    let failed = |error: std::io::Error| format!("It was not copied: {error}");
    let mut command = Command::new("wl-copy");
    command.args(["--type", kind]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = command.spawn().map_err(failed)?;
    if let Some(mut pipe) = child.stdin.take() {
        pipe.write_all(text.as_bytes()).map_err(failed)?;
    }
    std::thread::spawn(move || child.wait());
    Ok(())
}

pub fn full_paths(paths: &Value) -> Answer<Vec<String>> {
    let paths = paths.as_array().ok_or("Unknown request")?;
    paths.iter().filter_map(Value::as_str).map(full_path).collect()
}

/// Copies where files are, as text.
pub fn copy_paths(paths: &Value) -> Answer<Value> {
    copy(PLAIN, &full_paths(paths)?.join("\n")).map(|()| Value::Null)
}

fn encode(path: &str) -> String {
    let safe = |byte: u8| byte.is_ascii_alphanumeric() || b"/-_.~".contains(&byte);
    path.bytes().map(|byte| if safe(byte) { (byte as char).to_string() } else { format!("%{byte:02X}") }).collect()
}

fn decode(text: &str) -> Option<PathBuf> {
    let (mut bytes, mut rest) = (Vec::new(), text.strip_prefix("file://")?.as_bytes());
    while let Some((first, after)) = rest.split_first() {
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
    String::from_utf8(bytes).ok().filter(|path| path.starts_with('/')).map(PathBuf::from)
}

/// Puts files where other apps look when the user pastes. `for_others` says that Files did not copy
/// them itself, so it takes them from there too, and not what it had before.
pub fn copy_files(paths: &Value, for_others: bool) -> Answer<Value> {
    let list: String = full_paths(paths)?.iter().map(|path| format!("file://{}\r\n", encode(path))).collect();
    copy(FILES, &list)?;
    *OURS.lock().unwrap() = if for_others { String::new() } else { list };
    Ok(Value::Null)
}

fn kinds() -> Vec<String> {
    run("wl-paste", &["--list-types"], 5).unwrap_or_default().lines().map(str::to_owned).collect()
}

/// What the clipboard has: the files that were copied here, files from another app, or something
/// that can become a file.
pub fn look() -> Answer<Value> {
    let kinds = kinds();
    if kinds.iter().any(|kind| kind == FILES) {
        let list = run("wl-paste", &["--no-newline", "--type", FILES], 5)?;
        if list.trim() == OURS.lock().unwrap().trim() {
            return Ok(json!({ "kind": "ours" }));
        }
        let paths: Vec<String> = list.lines().filter_map(|line| page_path_of(&decode(line.trim())?)).collect();
        return Ok(json!({ "kind": "files", "paths": paths }));
    }
    Ok(json!({ "kind": best(&kinds).map(|(kind, _)| if kind == PLAIN { "text" } else { "picture" }) }))
}

/// A text goes before a picture, because a table that was copied is also there as a picture.
fn best(kinds: &[String]) -> Option<(&'static str, &'static str)> {
    if kinds.iter().any(|kind| kind.starts_with("text/plain")) {
        return Some((PLAIN, "txt"));
    }
    PICTURES.into_iter().find(|(kind, _)| kinds.iter().any(|one| one == kind))
}

/// Makes a file from the picture or the text on the clipboard, and returns its name.
pub fn make(folder: &str) -> Answer<Value> {
    let (kind, end) = best(&kinds()).ok_or("There is nothing to paste")?;
    if kind == PLAIN {
        let text = run("wl-paste", &["--no-newline", "--type", "text"], 20)?;
        return fresh::put(folder, "Pasted text.txt", text.as_bytes());
    }
    let folder = existing(folder)?;
    let part = files::free(&folder, ".universal-os-pasted");
    let made = fetch(kind, &part).and_then(|()| name_it(&part, &folder, &format!("Pasted picture.{end}")));
    made.inspect_err(|_| drop(fs::remove_file(&part)))
}

fn fetch(kind: &str, to: &Path) -> Answer<()> {
    let file = File::create_new(to).map_err(why)?;
    let done = Command::new("timeout").args(["30", "wl-paste", "--type", kind]).stdin(Stdio::null()).stdout(file).stderr(Stdio::null()).status();
    let is_there = done.is_ok_and(|status| status.success()) && to.metadata().is_ok_and(|about| about.len() > 0);
    if !is_there {
        return Err("The picture on the clipboard could not be read".into());
    }
    // It exists nowhere else.
    File::open(to).and_then(|file| file.sync_all()).map_err(why)
}

fn name_it(part: &Path, folder: &Path, name: &str) -> Answer<Value> {
    for name in names(name) {
        match move_new(part, &folder.join(&name)) {
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(why(error)),
            Ok(()) => return Ok(name.into()),
        }
    }
    unreachable!("there is always another number")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_survives_the_clipboard() {
        for path in ["/home/a/Plan 100% #1.txt", "/home/a/صورة.png", "/a/%41"] {
            assert_eq!(decode(&format!("file://{}", encode(path))), Some(PathBuf::from(path)));
        }
        for bad in ["https://example.org/x", "file://other-computer/x", "", "/home/a"] {
            assert_eq!(decode(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_text_goes_before_its_picture() {
        let kinds = |list: &[&str]| list.iter().map(|kind| (*kind).to_owned()).collect::<Vec<_>>();
        assert_eq!(best(&kinds(&["image/png", "text/plain"])), Some((PLAIN, "txt")));
        assert_eq!(best(&kinds(&["text/html", "image/jpeg", "image/png"])), Some(("image/png", "png")));
        assert_eq!(best(&kinds(&["application/x-thing"])), None);
    }
}
