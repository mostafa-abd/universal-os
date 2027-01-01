//! Installs a program that came as a package for Debian (.deb), and takes it away again. While such a
//! package is installed it can change the whole system. So this asks for the password, and installs
//! exactly the file that the page has shown: a copy that nobody else can change, whose SHA-256 is the
//! one of that file. No server brings updates for it. A newer file takes the place of the older one.

use crate::people::Person;
use crate::run::{run, words_of, Answer};
use crate::update::{self, Server};
use crate::{account, browsers, deb};
use serde_json::{json, Value};
use std::fs::{self, File, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Not in /run, which lies in the memory. Some packages are large.
const FOLDER: &str = "/var/lib/universal-os/package";
const FILE: &str = "/var/lib/universal-os/package/new.deb";
const LARGEST: u64 = 4 << 30;
const HOUR: u64 = 3600;
/// Where apt reads which servers it asks, and the keys that it trusts for every server.
const SOURCES: [&str; 2] = ["/etc/apt/sources.list.d", "/etc/apt/trusted.gpg.d"];

/* ---------- Asking ---------- */

pub fn add(asker: &Person, path: &str, sum: &str, password: &str) -> Answer<()> {
    account::verify(asker, password)?;
    browsers::may_begin()?;
    update::has_space().map_err(|()| "There is not enough free space")?;
    let package = take(asker, path, sum).inspect_err(|_| drop(fs::remove_file(FILE)))?;
    browsers::start(json!({ "browser": null, "package": package, "leaves": false }))
}

/// Only what came as a file. All else belongs to the system, or was installed in the terminal.
pub fn remove(package: &str) -> Answer<()> {
    if !deb::ours().iter().any(|own| own == package) {
        return Err("This program is no longer installed".into());
    }
    browsers::start(json!({ "browser": null, "package": package, "leaves": true }))
}

/// Copies the file, and answers with the name of its package. It is read with the rights of the
/// person who asks, so this opens nothing that this person could not open.
fn take(asker: &Person, path: &str, sum: &str) -> Answer<String> {
    if !path.starts_with('/') {
        return Err("Unknown request".into());
    }
    let say = |error: std::io::Error| format!("The file could not be copied ({error})");
    fs::create_dir_all(FOLDER).map_err(say)?;
    let copy = File::create(FILE).map_err(say)?;
    copy.set_permissions(Permissions::from_mode(0o600)).map_err(say)?;
    let (uid, gid, most) = (asker.uid.to_string(), asker.gid.to_string(), format!("--bytes={LARGEST}"));
    let rights = ["900", "setpriv", "--reuid", &uid, "--regid", &gid, "--clear-groups", "--"];
    let copied = Command::new("timeout").args(rights).args(["head", &most, "--", path]).stdin(Stdio::null()).stdout(copy).stderr(Stdio::null()).status();
    if !copied.map_err(say)?.success() {
        return Err("The file could not be read. Copy it to your home folder first".into());
    }
    let own = run("sha256sum", &["--", FILE], 900)?;
    if sum.len() != 64 || own.split_whitespace().next() != Some(sum) {
        return Err("This file was changed just now. Open it again".into());
    }
    let file = deb::read(Path::new(FILE))?;
    if browsers::has(&file.package) {
        return Err("This program comes from the server of its developer, with its updates".into());
    }
    if let Some(reason) = file.problem() {
        return Err(reason);
    }
    // The part of apt that downloads has no rights, and reads it too.
    fs::set_permissions(FILE, Permissions::from_mode(0o644)).map_err(say)?;
    Ok(file.package)
}

/* ---------- The work of the service ---------- */

pub fn install(package: &str) -> Answer<()> {
    let result = bring(package);
    let _ = fs::remove_file(FILE);
    result.map_err(|reason| format!("{package} could not be installed. {reason}"))
}

/// The words for apt. It may take nothing away, and an older version may follow a newer one.
fn words(more: &[&'static str]) -> Vec<&'static str> {
    let usual = ["--no-install-recommends", "--no-remove", "--allow-downgrades", "--reinstall"];
    [&usual[..], more, &["install", "--", FILE][..]].concat()
}

fn bring(package: &str) -> Answer<()> {
    update::has_space().map_err(|()| "There is not enough free space")?;
    let wanted = deb::read(Path::new(FILE))?.version;
    browsers::note(json!({ "step": "check" }));
    // Without the internet it still works when nothing is missing.
    update::look(Server::Debian);
    let options = update::options(&[Server::Debian])?;
    let simulate = words(&["--simulate"]);
    let plan = update::apt(&options, &simulate, 300).map_err(|reason| {
        // The reason is in the middle of what apt writes, and not at its end.
        let line = update::command(&options, &simulate);
        why_not(&words_of(line[0], &line[1..], 300), &reason)
    })?;
    let mut with = deb::added(&plan);
    with.retain(|name| name != package);
    browsers::note(json!({ "step": "download" }));
    update::apt(&options, &words(&["--download-only"]), 6 * HOUR).map_err(|reason| format!("Parts that it requires could not be downloaded ({reason})"))?;
    // From here on, turning off the computer waits until this is done.
    unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
    browsers::note(json!({ "step": "install" }));
    let before = sources();
    let result = update::apt(&options, &words(&[]), HOUR);
    let added = sources().into_iter().filter(|file| !before.contains(file)).collect();
    remember(package, &with, added);
    if let Err(reason) = result {
        finish_all();
        // Apt also complains when another part of the system had trouble meanwhile.
        if deb::version_here(package) == Some(wanted) {
            eprintln!("{package} is installed, but: {reason}");
            return Ok(());
        }
        // When a newer file failed, the version from before can still be whole.
        if deb::version_here(package).is_none() {
            let parts = deb::leaves_with(package, with);
            let _ = update::apt(&[], &[&["--purge", "remove", "--", package][..], &names(&parts)[..]].concat(), HOUR);
            forget(package);
        }
        return Err(format!("Its installer stopped ({reason})"));
    }
    let _ = update::apt(&[], &["clean"], 300);
    Ok(())
}

/// A package that is half installed would stop all later updates.
fn finish_all() {
    let _ = run("dpkg", &["--force-confdef", "--force-confold", "--configure", "-a"], HOUR);
}

fn names(list: &[String]) -> Vec<&str> {
    list.iter().map(String::as_str).collect()
}

/// Why apt has no way to install it. `text` is all that it wrote, and `reason` its last line.
fn why_not(text: &str, reason: &str) -> String {
    let missing = missing(text);
    if !missing.is_empty() {
        return format!("It requires parts that this system does not have: {}", missing.join(", "));
    }
    if text.contains("The following packages will be REMOVED") || reason.contains("remove is disabled") {
        return "It cannot be here together with other parts of the system".into();
    }
    format!("The system cannot take it ({reason})")
}

/// The names in lines like " tool : Depends: part (>= 3) but it is not installable".
fn missing(text: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some((_, rest)) = line.split_once("Depends: ") else { continue };
        let Some((part, _)) = rest.split_once(" but ") else { continue };
        let name = part.split([' ', '(']).next().unwrap_or_default().to_owned();
        if !name.is_empty() && !found.contains(&name) {
            found.push(name);
        }
    }
    found
}

pub fn uninstall(package: &str) -> Answer<()> {
    browsers::note(json!({ "step": "remove" }));
    let parts = deb::leaves_with(package, deb::came_with(package));
    let all = [&[package][..], &names(&parts)[..]].concat();
    let say = |reason: String| format!("{package} could not be removed ({reason})");
    let plan = update::apt(&[], &[&["--simulate", "remove", "--"][..], &all[..]].concat(), 300).map_err(say)?;
    let others: Vec<String> = deb::removed(&plan).into_iter().filter(|name| !all.contains(&name.as_str())).collect();
    if !others.is_empty() {
        return Err(format!("{package} was not removed, because others require it: {}", others.join(", ")));
    }
    // From here on, turning off the computer waits until this is done.
    unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
    if let Err(reason) = update::apt(&[], &[&["--purge", "remove", "--"][..], &all[..]].concat(), HOUR) {
        finish_all();
        if deb::version_here(package).is_some() {
            return Err(say(reason));
        }
    }
    forget(package);
    Ok(())
}

/* ---------- What is known ---------- */

fn known() -> Value {
    let all = update::read_state_in(Path::new(deb::STATE))["packages"].take();
    if all.is_object() { all } else { json!({}) }
}

fn write(all: &Value) {
    if let Err(error) = update::note_in(Path::new(deb::STATE), json!({ "packages": all })) {
        eprintln!("The list of the packages was not saved: {error}");
    }
}

/// `with` are the packages that it needed, and `sources` what it has written for apt.
fn remember(package: &str, with: &[String], sources: Vec<PathBuf>) {
    let mut all = known();
    let old = all[package].take();
    let join = |key: &str, new: Vec<String>| {
        let mut list: Vec<String> = old[key].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        list.extend(new);
        list.sort();
        list.dedup();
        list
    };
    let sources = sources.iter().map(|file| file.to_string_lossy().into_owned()).collect();
    all[package] = json!({ "with": join("with", with.to_vec()), "sources": join("sources", sources), "time": update::now() });
    write(&all);
    tidy();
}

fn forget(package: &str) {
    let mut all = known();
    if let Some(list) = all.as_object_mut() {
        list.remove(package);
    }
    write(&all);
}

fn sources() -> Vec<PathBuf> {
    SOURCES.iter().flat_map(|folder| fs::read_dir(folder).into_iter().flatten().flatten()).map(|entry| entry.path()).collect()
}

/// Some packages add a server of their maker. When it does not answer, or has another key one day,
/// the updates of the whole system would stop with it. So these files go away again, also when the
/// program writes them anew.
pub fn tidy() {
    for file in written(&known()) {
        let _ = fs::remove_file(file);
    }
}

fn written(all: &Value) -> Vec<PathBuf> {
    let lists = all.as_object().into_iter().flatten().filter_map(|(_, one)| one["sources"].as_array());
    let files = lists.flatten().filter_map(Value::as_str).map(PathBuf::from);
    files.filter(|file| SOURCES.iter().any(|folder| file.parent() == Some(Path::new(folder)))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reason_is_told_in_words() {
        let text = "Some packages could not be installed.\n\nThe following packages have unmet dependencies:\n tool : Depends: no-part (>= 3) but it is not installable\n        Depends: other but 1.0 is to be installed\n        PreDepends: no-part but it is not installable\nE: Unable to correct problems\n";
        assert_eq!(missing(text), ["no-part", "other"]);
        assert!(why_not(text, "x").ends_with("no-part, other"));
        assert!(why_not("The following packages will be REMOVED:\n  a\n", "E: Packages need to be removed but remove is disabled.").contains("together"));
        assert!(why_not("", "E: odd").contains("E: odd"));
    }

    #[test]
    fn only_files_for_apt_are_taken_away() {
        let all = json!({
            "steam-launcher": { "sources": ["/etc/apt/sources.list.d/steam-stable.list", "/etc/passwd", "/etc/apt/sources.list.d/../../passwd"] },
            "other": { "sources": ["/etc/apt/trusted.gpg.d/other.gpg"] }, "plain": {},
        });
        assert_eq!(written(&all), [PathBuf::from("/etc/apt/trusted.gpg.d/other.gpg"), "/etc/apt/sources.list.d/steam-stable.list".into()]);
        assert!(written(&json!({})).is_empty());
    }

    #[test]
    fn the_words_for_apt_name_only_our_copy() {
        let all = words(&["--simulate"]);
        assert_eq!(all[all.len() - 3..], ["install", "--", FILE]);
        assert!(all.contains(&"--no-remove") && all.contains(&"--simulate"));
    }
}
