//! What the user chose, in one small file. It belongs to the system, so an older version of the
//! system that is started again has its own choices back.

use crate::run::Answer;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

pub const FILE: &str = "/var/lib/universal-os/choices.json";

pub fn read() -> Value {
    let choices = fs::read_to_string(FILE).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    choices.filter(Value::is_object).unwrap_or_else(|| json!({}))
}

/// The warden and the keeper change the choices, and one waits here for the other. Without the file it
/// goes on: a choice that is lost in a rare moment is better than none at all.
pub fn turn() -> Option<fs::File> {
    let file = fs::File::create("/run/universal-os-choices.lock").ok()?;
    unsafe { libc::flock(std::os::fd::AsRawFd::as_raw_fd(&file), libc::LOCK_EX) };
    Some(file)
}

/// Keeps one choice. Null forgets it.
pub fn keep(key: &str, value: Value) -> Answer<()> {
    let _turn = turn();
    let mut choices = read();
    if value.is_null() {
        choices.as_object_mut().map(|all| all.remove(key));
    } else {
        choices[key] = value;
    }
    write_whole(FILE, &choices.to_string())
}

/// Writes a file so that there is always the old or the new one, never a half.
pub fn write_whole(file: &str, text: &str) -> Answer<()> {
    let why = |error: std::io::Error| format!("{file}: {error}");
    if let Some(folder) = Path::new(file).parent() {
        fs::create_dir_all(folder).map_err(why)?;
    }
    let draft = format!("{file}.new");
    fs::write(&draft, text).and_then(|()| fs::File::open(&draft)?.sync_all()).and_then(|()| fs::rename(&draft, file)).map_err(why)
}

/// Deletes a file. One that is not there is fine.
pub fn drop_file(file: &str) -> Answer<()> {
    match fs::remove_file(file) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!("{file}: {error}")),
        _ => Ok(()),
    }
}
