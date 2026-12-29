//! Which apps reach which files. Apps from Flathub have a sandbox already. Programs from Debian,
//! AppImages and others have none: they reach all that the person reaches. When the person limits
//! one, its entry is replaced by a copy that starts it through `within.rs`. All that starts apps
//! reads entries from the home folder first, so the limit counts from everywhere.

mod flatpak;
mod line;
mod places;
pub mod within;

use crate::app_rights::Groups;
use crate::entries::{self, Entry};
use crate::files::{home, why};
use crate::run::{run, Answer};
use crate::{safe, traces};
use places::Reach;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const BRIDGE: &str = "/usr/libexec/universal-os/bridge";
/// Tells our copy of an entry from the entry itself.
const MARK: &str = "X-Universal-OS-Limited";
const MARK_OF_COPY: &str = "# Written by Universal OS, because this program has a limit in System Settings.";
/// Programs that came with the image and bring an entry. They belong to the system.
/// They run programs of all kinds, so their own name must not lead to one of them.
const FOR_ALL: [&str; 12] = ["sh", "bash", "dash", "env", "java", "flatpak", "gio", "xterm", "foot", "node", "sudo", "pkexec"];
const FOR_ALL_KINDS: [&str; 4] = ["python", "perl", "ruby", "bwrap"];
const SERVICES: &str = "/usr/share/dbus-1/services";

static ONE: Mutex<()> = Mutex::new(());

fn folder() -> PathBuf {
    home().join(".local/share/universal-os/app-files")
}

/// The commands in here come first in the terminal, see the script "session".
fn commands() -> PathBuf {
    folder().join("commands")
}

fn own_entries() -> PathBuf {
    home().join(".local/share/applications")
}

fn own_services() -> PathBuf {
    home().join(".local/share/dbus-1/services")
}

/* ---------- What was chosen ---------- */

fn choices() -> Answer<Map<String, Value>> {
    match fs::read_to_string(folder().join("choices.json")) {
        Ok(text) => serde_json::from_str(&text).map_err(|_| "The list of limits is damaged".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
        Err(error) => Err(why(error)),
    }
}

/// How far a program reaches that is started now. When the list is damaged, nothing is given.
pub fn reach_of(id: &str) -> Reach {
    choices().map_or(Reach::None, |all| all.get(id).map_or(Reach::All, Reach::read))
}

fn keep(all: &Map<String, Value>) -> Answer<()> {
    fs::create_dir_all(folder()).map_err(why)?;
    safe::write(&folder().join("choices.json"), Value::from(all.clone()).to_string().as_bytes(), 0o600).map_err(why)
}

/* ---------- The programs ---------- */

struct Program {
    entry: Entry,
    /// The entry of the program itself, also when a copy of ours is before it.
    text: String,
    words: Vec<String>,
}

fn value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let main = text.split_once("[Desktop Entry]")?.1.split("\n[").next()?;
    main.lines().find_map(|line| line.strip_prefix(key)?.trim_start().strip_prefix('=')).map(str::trim)
}

/// The name of an entry goes into lines that others read, so only plain ones can be limited.
fn is_plain_id(id: &str) -> bool {
    entries::good_id(id) && id.chars().all(|letter| letter.is_alphanumeric() || "._-+@ ".contains(letter))
}

/// The entry of the program itself: what our copy stands in front of.
fn source(entry: &Entry) -> Option<String> {
    let text = entries::text_of(&entry.file)?;
    if value(&text, MARK).is_none() {
        return Some(text);
    }
    let kept = folder().join("entries").join(&entry.id);
    let others = entries::folders().into_iter().filter(|folder| *folder != own_entries()).map(|folder| folder.join(&entry.id));
    std::iter::once(kept).chain(others).find_map(|file| entries::text_of(&file))
}

fn programs() -> Vec<Program> {
    let all = entries::all().into_iter().filter(Entry::is_foreign);
    all.filter_map(|entry| {
        let text = source(&entry)?;
        let words = line::words(value(&text, "Exec").unwrap_or_default()).unwrap_or_default();
        Some(Program { entry, text, words })
    })
    .collect()
}

impl Program {
    fn path(&self) -> Option<PathBuf> {
        find_program(line::program(&self.words)?)
    }

    fn made(&self) -> &'static str {
        let path = self.path().unwrap_or_default();
        if path.to_string_lossy().to_lowercase().ends_with(".appimage") {
            "appimage"
        } else if path.starts_with(home()) {
            "own"
        } else {
            "debian"
        }
    }

    /// Why this program cannot have a limit.
    fn problem(&self) -> Option<&'static str> {
        if !is_plain_id(&self.entry.id) {
            return Some("Its name contains characters that do not work with a limit");
        }
        match self.path() {
            None => Some("It does not specify how it is started"),
            Some(path) if path.starts_with("/usr/bin/flatpak") || path.starts_with("/usr/bin/waydroid") => Some("It is started by another program"),
            Some(_) => None,
        }
    }
}

/// The entry through which this program has to start, because the person limited it.
pub fn limited_entry(program: &Path) -> Option<PathBuf> {
    let all = choices().ok()?;
    if all.is_empty() {
        return None;
    }
    let is_it = |known: &Program| all.contains_key(&known.entry.id) && known.path().and_then(|path| path.canonicalize().ok()).as_deref() == Some(program);
    programs().into_iter().find(is_it).map(|known| known.entry.file)
}

/// The program behind an entry, also when a copy of ours stands before it.
pub fn program_of(entry: &Entry) -> Option<PathBuf> {
    let words = line::words(value(&source(entry)?, "Exec")?)?;
    find_program(line::program(&words)?)
}

/// Where a program is, without the commands that we put before it.
fn find_program(name: &str) -> Option<PathBuf> {
    if name.contains('/') {
        return Some(PathBuf::from(name)).filter(|path| path.is_absolute() && path.is_file());
    }
    ["/usr/local/bin", "/usr/bin", "/usr/local/games", "/usr/games"].iter().map(|folder| Path::new(folder).join(name)).find(|path| path.is_file())
}

/* ---------- Entries that keep a limit ---------- */

fn start_line(id: &str, fixed: usize) -> String {
    format!("{BRIDGE} --within \"{id}\" {fixed}")
}

/// The same entry, but every way to start the program goes through the limit.
fn limited(text: &str, id: &str) -> String {
    let mut lines = vec![MARK_OF_COPY.to_owned()];
    for line in text.lines() {
        let (key, rest) = line.split_once('=').map_or((line.trim(), ""), |(key, rest)| (key.trim(), rest.trim()));
        match key {
            "Exec" => {
                let fixed = line::words(rest).map_or(0, |words| line::fixed(&words));
                lines.push(format!("Exec={} {rest}", start_line(id, fixed)));
            }
            // It would start past the entry.
            "DBusActivatable" | MARK => {}
            _ => lines.push(line.to_owned()),
        }
        if line.trim() == "[Desktop Entry]" {
            lines.push(format!("{MARK}=true"));
        }
    }
    lines.join("\n") + "\n"
}

/// The names that a program has on D-Bus, with the line that starts it there.
fn services(program: &Path, id: &str) -> Vec<(String, String)> {
    let stem = id.trim_end_matches(".desktop");
    let files = fs::read_dir(SERVICES).into_iter().flatten().flatten();
    let read = files.filter_map(|file| fs::read_to_string(file.path()).ok()).filter_map(|text| {
        let value = |key: &str| text.lines().find_map(|line| line.strip_prefix(key)?.trim_start().strip_prefix('=')).map(|value| value.trim().to_owned());
        Some((value("Name")?, value("Exec")?))
    });
    read.filter(|(name, exec)| {
        let words = line::words(exec).unwrap_or_default();
        is_bus_name(name) && (name == stem || line::program(&words).and_then(find_program).is_some_and(|path| path == program))
    })
    .collect()
}

fn is_bus_name(name: &str) -> bool {
    let good = |part: &str| part.bytes().next().is_some_and(|letter| !letter.is_ascii_digit()) && part.bytes().all(|letter| letter.is_ascii_alphanumeric() || b"_-".contains(&letter));
    name.len() < 200 && name.contains('.') && name.split('.').all(good)
}

/// Writes only what is different, because others hear of every change in these folders.
fn put(file: &Path, text: &str) -> Answer<()> {
    if fs::read_to_string(file).is_ok_and(|old| old == text) {
        return Ok(());
    }
    fs::create_dir_all(file.parent().unwrap_or(file)).map_err(why)?;
    traces::replace(file, text).map_err(why)
}

fn is_ours(file: &Path) -> bool {
    fs::read_to_string(file).is_ok_and(|text| text.lines().take(2).any(|line| line == MARK_OF_COPY))
}

/// Puts the copies in their places, and takes away those that nothing needs any more. Also after
/// Debian has changed an entry, or an AppImage has written its own one again.
fn settle(all: &Map<String, Value>, programs: &[Program]) -> Answer<()> {
    let mut wanted = HashSet::new();
    let mut result = Ok(());
    for program in programs {
        let id = &program.entry.id;
        let has_limit = all.get(id).is_some_and(|kept| Reach::read(kept) != Reach::All) && program.problem().is_none();
        let kept = folder().join("entries").join(id);
        if !has_limit {
            continue;
        }
        let done = (|| -> Answer<()> {
            if program.entry.file.starts_with(own_entries()) && !is_ours(&program.entry.file) {
                put(&kept, &program.text)?;
            }
            let entry = own_entries().join(id);
            put(&entry, &limited(&program.text, id))?;
            wanted.insert(entry);
            let path = program.path().ok_or("This program is no longer available")?;
            for (name, exec) in services(&path, id) {
                let file = own_services().join(format!("{name}.service"));
                let fixed = line::words(&exec).map_or(0, |words| words.len());
                put(&file, &format!("{MARK_OF_COPY}\n[D-BUS Service]\nName={name}\nExec={} {exec}\n", start_line(id, fixed)))?;
                wanted.insert(file);
            }
            let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
            if !path.starts_with(home()) && is_command(name) && !path.to_string_lossy().contains('\'') {
                let file = commands().join(name);
                put(&file, &format!("#!/bin/sh\n{MARK_OF_COPY}\nexec {BRIDGE} --within '{id}' 1 '{}' \"$@\"\n", path.display()))?;
                fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).map_err(why)?;
                wanted.insert(file);
            }
            Ok(())
        })();
        result = result.and(done);
    }
    for place in [own_entries(), own_services(), commands()] {
        for file in fs::read_dir(place).into_iter().flatten().flatten().map(|file| file.path()) {
            if !wanted.contains(&file) && is_ours(&file) {
                take_away(&file)?;
            }
        }
    }
    result
}

/// The program gets its own entry back, when it was in the same folder.
fn take_away(copy: &Path) -> Answer<()> {
    let kept = folder().join("entries").join(copy.file_name().unwrap_or_default());
    if copy.starts_with(own_entries()) && kept.is_file() {
        return fs::rename(kept, copy).map_err(why);
    }
    fs::remove_file(copy).map_err(why)
}

fn is_command(name: &str) -> bool {
    let is_plain = !name.is_empty() && name.bytes().all(|letter| letter.is_ascii_alphanumeric() || b"-_.+".contains(&letter));
    is_plain && !FOR_ALL.contains(&name) && !FOR_ALL_KINDS.iter().any(|start| name.starts_with(start))
}

/// At the start of the desktop. Most people limit nothing, and then this reads one file.
pub fn prepare() {
    let _one = ONE.lock().unwrap();
    match choices() {
        Ok(all) if all.is_empty() => {}
        Ok(all) => {
            if let Err(reason) = settle(&all, &programs()) {
                eprintln!("A limit for the files of an app is not in place: {reason}");
            }
        }
        Err(reason) => eprintln!("{reason}"),
    }
}

/// The entry in "autostart" of a program with a limit, or nothing when it has none.
pub fn limited_start(text: &str) -> Option<String> {
    let all = choices().ok().filter(|all| !all.is_empty())?;
    let path = find_program(line::program(&line::words(value(text, "Exec")?)?)?)?;
    let programs = programs();
    let same = programs.iter().find(|program| all.contains_key(&program.entry.id) && program.path().as_deref() == Some(&path))?;
    Some(limited(text, &same.entry.id))
}

/* ---------- For the page ---------- */

fn of_program(program: &Program, all: &Map<String, Value>) -> Value {
    let mut view = all.get(&program.entry.id).map_or(Reach::All, Reach::read).view();
    view["id"] = program.entry.id.as_str().into();
    view["name"] = program.entry.name.as_str().into();
    view["icon"] = program.entry.picture().into();
    view["made"] = program.made().into();
    view["problem"] = program.problem().into();
    view
}

fn of_flatpak(id: &str) -> Option<Value> {
    let metadata = fs::read_to_string(traces::flatpaks().join("app").join(id).join("current/active/metadata")).ok()?;
    let own = fs::read_to_string(crate::app_rights::overrides(id)).unwrap_or_default();
    let (app, own) = (Groups::read(&metadata), Groups::read(&own));
    let mut view = flatpak::reach(&app, &own).view();
    view["getsOut"] = flatpak::gets_out(&app, &own).into();
    Some(view)
}

/// Every app that can have a limit, and how far it reaches now.
pub fn list() -> Answer<Value> {
    let _one = ONE.lock().unwrap();
    let all = choices()?;
    let programs = programs();
    if !all.is_empty() {
        settle(&all, &programs)?;
    }
    let ids = fs::read_dir(traces::flatpaks().join("app")).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok());
    let flatpaks: Map<String, Value> = ids.filter_map(|id| Some((id.clone(), of_flatpak(&id)?))).collect();
    let programs: Vec<Value> = programs.iter().map(|program| of_program(program, &all)).collect();
    Ok(json!({ "linux": flatpaks, "programs": programs }))
}

/// Counts from the next start of the app on.
pub fn set(kind: &str, id: &str, reach: &str, places: &Value) -> Answer<Value> {
    let reach = Reach::ask(reach, places)?;
    match kind {
        "linux" => crate::app_rights::change_files(id, |app, own| flatpak::set(app, own, &reach))?,
        "program" => {
            let _one = ONE.lock().unwrap();
            let programs = programs();
            let program = programs.iter().find(|program| program.entry.id == id).ok_or("This app is no longer installed")?;
            if let Some(problem) = program.problem() {
                return Err(problem.into());
            }
            let mut all = choices()?;
            if reach == Reach::All {
                all.remove(id);
            } else {
                all.insert(id.to_owned(), reach.view());
            }
            keep(&all)?;
            settle(&all, &programs)?;
            // It has read its list of services when it started.
            let _ = run("busctl", &["--user", "call", "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ReloadConfig"], 5);
        }
        _ => return Err("Unknown request".into()),
    }
    list()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIMP: &str = "[Desktop Entry]\nType=Application\nName=GIMP\nExec=gimp-3.0 %U\nTryExec=gimp-3.0\nDBusActivatable=true\nMimeType=image/png;\n\n[Desktop Action new]\nName=New\nExec=gimp-3.0 --new\n";

    #[test]
    fn every_way_to_start_goes_through_the_limit() {
        let text = limited(GIMP, "gimp.desktop");
        let starts: Vec<&str> = text.lines().filter(|line| line.starts_with("Exec=")).collect();
        assert_eq!(starts, [
            "Exec=/usr/libexec/universal-os/bridge --within \"gimp.desktop\" 1 gimp-3.0 %U",
            "Exec=/usr/libexec/universal-os/bridge --within \"gimp.desktop\" 2 gimp-3.0 --new",
        ]);
        assert!(!text.contains("DBusActivatable") && value(&text, MARK) == Some("true"));
        let entry = entries::read(&text).unwrap();
        assert!(entry.takes && !entry.by_bridge && entry.types == ["image/png"]);
        assert_eq!(limited(&text, "gimp.desktop").matches(MARK).count(), 1);
    }

    #[test]
    fn only_plain_names_get_into_a_line() {
        for good in ["gimp.desktop", "org.gnome.gedit.desktop", "appimagekit_12-My App.desktop"] {
            assert!(is_plain_id(good), "{good}");
        }
        for bad in ["a\"b.desktop", "a'b.desktop", "a$b.desktop", "a%f.desktop", "a`b.desktop", "a\\b.desktop"] {
            assert!(!is_plain_id(bad), "{bad}");
        }
        assert!(is_command("gimp-3.0") && !is_command("python3.13") && !is_command("sh") && !is_command("a b") && !is_command(""));
        assert!(is_bus_name("org.gnome.gedit") && !is_bus_name("gedit") && !is_bus_name("org.1x") && !is_bus_name("org..x") && !is_bus_name("org.x\nExec=evil"));
    }
}
