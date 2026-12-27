//! New files: an empty one, a small document, or a copy of what the user put into Templates.

mod office;

use crate::carry;
use crate::files::{self, existing, free, good_name, home, kind_of, name_of, why};
use crate::run::Answer;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::PathBuf;

const MOST: usize = 60;

/// The kinds that the page can ask for, with the end of the name of the new file.
fn ending(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "empty" => "",
        "text" => ".txt",
        "markdown" => ".md",
        "document" => ".docx",
        "table" => ".xlsx",
        "slides" => ".pptx",
        _ => return None,
    })
}

/// Makes a new file in a folder and returns its name. The page says "untitled" in its language.
pub fn make(folder: &str, kind: &str, untitled: &str) -> Answer<Value> {
    let end = ending(kind).ok_or("Unknown request")?;
    let name = format!("{}{end}", if untitled.is_empty() { "untitled" } else { untitled });
    put(folder, &name, &office::file(kind).unwrap_or_default())
}

/// Writes a new file under a name that is not taken. Half a file does not stay.
pub fn put(folder: &str, name: &str, bytes: &[u8]) -> Answer<Value> {
    let new = free(&existing(folder)?, good_name(name)?);
    let mut file = fs::File::create_new(&new).map_err(why)?;
    file.write_all(bytes).and_then(|()| file.sync_all()).map_err(|error| {
        let _ = fs::remove_file(&new);
        why(error)
    })?;
    Ok(name_of(&new))
}

/* ---------- The folder Templates ---------- */

/// Other desktops use the same folder. Its name can be in the language of the user.
fn templates() -> PathBuf {
    let config = fs::read_to_string(home().join(".config/user-dirs.dirs")).unwrap_or_default();
    let named = config.lines().find_map(|line| line.trim().strip_prefix("XDG_TEMPLATES_DIR=\"$HOME/")?.strip_suffix('"'));
    let simple = |name: &&str| !name.is_empty() && !name.split('/').any(|part| part.is_empty() || part.starts_with('.'));
    home().join(named.filter(simple).unwrap_or("Templates"))
}

/// What the user put there: the names of files and folders.
pub fn list() -> Answer<Value> {
    let mut found: Vec<(String, &str)> = fs::read_dir(templates())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok().filter(|name| !name.starts_with('.'))?;
            let about = entry.path().metadata().ok()?;
            (about.is_dir() || about.is_file()).then(|| (name, kind_of(&entry.path(), about.is_dir())))
        })
        .collect();
    found.sort_by_key(|(name, _)| name.to_lowercase());
    found.truncate(MOST);
    Ok(found.into_iter().map(|(name, kind)| json!({ "name": name, "kind": kind })).collect::<Vec<_>>().into())
}

/// Makes the folder, so that the user can put something into it, and returns its path.
pub fn folder() -> Answer<Value> {
    let folder = templates();
    fs::create_dir_all(&folder).map_err(why)?;
    files::page_path(&folder).map(Value::from).ok_or_else(|| "This place cannot be opened".into())
}

/// Puts a copy of a template into a folder and returns its name.
pub fn from_template(place: &str, name: &str) -> Answer<Value> {
    let from = templates().join(good_name(name)?).canonicalize().map_err(why)?;
    if !from.starts_with(home().canonicalize().map_err(why)?) {
        return Err("This place is outside your files".into());
    }
    let new = free(&existing(place)?, name.trim());
    carry::copy_new(&from, &new)?;
    // It is new, whenever the template was made.
    if let Ok(file) = fs::File::open(&new) {
        let _ = file.set_modified(std::time::SystemTime::now());
    }
    Ok(name_of(&new))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_kind_has_a_name_and_nothing_else_is_made() {
        for kind in ["empty", "text", "markdown", "document", "table", "slides"] {
            assert!(ending(kind).is_some_and(|end| good_name(&format!("بلا عنوان{end}")).is_ok()), "{kind}");
        }
        for kind in ["", "exe", "../x", "Text"] {
            assert!(make("Documents", kind, "").is_err(), "{kind}");
        }
    }
}
