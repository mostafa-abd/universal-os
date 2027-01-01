//! Programs that came as a package for Debian (.deb). Opening one installs it: the page shows what
//! the file says about itself and asks for the password, and the keeper does the work, see
//! bin/universal-os-keeper/packages.rs. What came in this way is removed in the Store.

use crate::deb::{self, Deb};
use crate::entries::{self, Entry};
use crate::files::{existing, home};
use crate::other_apps::{self, ask_keeper, wait_for_keeper};
use crate::owner::{self, KEEPER};
use crate::run::{words_of, Answer};
use crate::{app_files, programs, publisher, safety, socket, traces};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

/// These need parts of 32 bits beside the system, which it does not have. The version at Flathub
/// brings all of it along: the package, its name for people, and the app there.
const IN_STORE: [(&str, &str, &str); 3] = [
    ("steam-launcher", "Steam", "com.valvesoftware.Steam"),
    ("steam-installer", "Steam", "com.valvesoftware.Steam"),
    ("steam", "Steam", "com.valvesoftware.Steam"),
];
/// Folders in .config that many programs share, or that belong to the system.
const NOT_THEIRS: [&str; 9] = ["autostart", "dconf", "fontconfig", "labwc", "menus", "pulse", "systemd", "universal-os", "xkb"];

/* ---------- Installing ---------- */

/// { package, version, here, about, maker, size } and one of these: `known` is a program that its
/// maker brings with updates, `store` one that only works from the Store, `problem` says why it
/// cannot be installed, and `sum` is what the page gives back when somebody agrees.
fn look(path: &str) -> Answer<Value> {
    if !owner::is_installed() {
        return Err("Such programs can only be installed after Universal OS is installed on this computer".into());
    }
    let file = existing(path)?;
    if !file.is_file() {
        return Err("This is not a file".into());
    }
    let deb = deb::read(&file)?;
    let mut answer = about(&deb);
    answer["here"] = json!(deb::version_here(&deb.package));
    if let Some((id, name)) = other_apps::maker_of_package(&deb.package) {
        answer["known"] = json!({ "id": id, "name": name });
    } else if let Some((_, name, app)) = IN_STORE.iter().find(|(package, ..)| *package == deb.package) {
        answer["store"] = json!({ "app": app, "name": name });
    } else if let Some(problem) = deb.problem() {
        answer["problem"] = problem.into();
    } else {
        answer["from"] = safety::origin(path)?;
        answer["since"] = json!(programs::since(&file));
        answer["sum"] = publisher::sum(&file).map_err(|error| error.to_string())?.into();
    }
    Ok(answer)
}

fn about(deb: &Deb) -> Value {
    json!({ "package": deb.package, "version": deb.version, "about": deb.about, "maker": deb.maker, "size": deb.size })
}

/// Returns as soon as the keeper has accepted the password and has its own copy of the file.
fn begin(path: &str, sum: &str, password: &str) -> Answer<Value> {
    let file = existing(path)?;
    socket::ask(KEEPER, &json!({ "ask": "add-package", "path": file.to_string_lossy(), "sum": sum, "password": password }), |_| ())
}

/// Waits until it is installed. Answers with the apps that came of it: [{ id, name }].
fn finish(package: &str) -> Answer<Value> {
    wait_for_keeper(|_| ())?;
    let files = deb::files_of(package).ok_or("The program was not installed")?;
    let all = entries::all().into_iter().filter(|entry| entry.is_foreign() && has(&files, entry));
    Ok(all.filter_map(|entry| Some(json!({ "id": entry.app()?, "name": entry.name }))).collect())
}

/* ---------- What is here ---------- */

/// Whether an entry belongs to a package with these files. Some packages write their entry only
/// while they are installed, so it is in no list, but the program that it starts is.
fn has(files: &[String], entry: &Entry) -> bool {
    let is_in = |path: &str| files.iter().any(|file| file == path);
    if is_in(&format!("/usr/share/applications/{}", entry.id)) {
        return true;
    }
    let Some(program) = app_files::program_of(entry) else { return false };
    is_in(&program.to_string_lossy()) || program.canonicalize().is_ok_and(|real| is_in(&real.to_string_lossy()))
}

/// The package of an app that came as a file.
pub fn of(entry: &Entry) -> Option<String> {
    deb::ours().into_iter().find(|package| deb::files_of(package).is_some_and(|files| has(&files, entry)))
}

/// The folders of its data that are really there. Nobody writes down which those are, so only what
/// has exactly the name of the app, of its window or of its package is taken for one.
pub fn data_of(package: &str, entry: &Entry) -> Vec<PathBuf> {
    // A package can have several entries with the same name, such as one that only opens its links.
    let files = deb::files_of(package).unwrap_or_default();
    let others: Vec<Entry> = entries::all().into_iter().filter(|other| other.id != entry.id && !has(&files, other)).collect();
    let is_taken = |name: &str| others.iter().any(|other| names_of(other).contains(&name));
    let mut names = names_of(entry);
    names.push(package);
    names.retain(|name| is_own_name(name) && !is_taken(name));
    names.sort_unstable();
    names.dedup();
    let folders = names.iter().flat_map(|name| [".config", ".cache"].map(|folder| home().join(folder).join(name)));
    folders.filter(|folder| folder.symlink_metadata().is_ok_and(|about| about.is_dir())).collect()
}

fn names_of(entry: &Entry) -> Vec<&str> {
    vec![entry.id.trim_end_matches(".desktop"), &entry.window]
}

fn is_own_name(name: &str) -> bool {
    name.len() > 2 && !name.starts_with('.') && !name.contains('/') && !NOT_THEIRS.contains(&name) && !name.starts_with("gtk-")
}

/// Like the other apps: { app, data, parts }, and the folders of its data for the page.
pub fn weigh(package: &str, entry: Option<&Entry>) -> Value {
    let size = |packages: &[String]| sizes(packages).iter().map(|(_, _, size)| size).sum::<u64>();
    let folders = entry.map(|entry| data_of(package, entry)).unwrap_or_default();
    json!({
        "app": size(&[package.to_owned()]),
        "data": folders.iter().map(|folder| traces::size(folder)).sum::<u64>(),
        "folders": folders.iter().filter_map(|folder| folder.strip_prefix(home()).ok()).map(|folder| folder.to_string_lossy()).collect::<Vec<_>>(),
        "parts": size(&deb::leaves_with(package, deb::came_with(package))),
    })
}

/// Name, version and bytes of these packages, as far as they are here.
fn sizes(packages: &[String]) -> Vec<(String, String, u64)> {
    if packages.is_empty() {
        return Vec::new();
    }
    let names: Vec<&str> = packages.iter().map(String::as_str).collect();
    let args = [&["--show", "--showformat=${db:Status-Status}\t${Package}\t${Version}\t${Installed-Size}\n", "--"][..], &names[..]].concat();
    rows(&words_of("dpkg-query", &args, 20))
}

fn rows(text: &str) -> Vec<(String, String, u64)> {
    let row = |line: &str| {
        let cells: Vec<&str> = line.split('\t').collect();
        let [state, package, version, size] = cells[..] else { return None };
        (state == "installed").then(|| (package.to_owned(), version.to_owned(), size.parse::<u64>().unwrap_or(0) * 1024))
    };
    text.lines().filter_map(row).collect()
}

/// For the list in the Store: { apps, others }. `apps` has version and size by the name of the app,
/// and `others` are the packages without an app, which are only found here.
pub fn details() -> Value {
    let ours = deb::ours();
    let entries: Vec<Entry> = if ours.is_empty() { Vec::new() } else { entries::all().into_iter().filter(Entry::is_foreign).collect() };
    let (mut apps, mut others) = (Map::new(), Vec::new());
    for (package, version, size) in sizes(&ours) {
        let files = deb::files_of(&package).unwrap_or_default();
        let own: Vec<String> = entries.iter().filter(|entry| has(&files, entry)).filter_map(Entry::app).collect();
        if own.is_empty() {
            others.push(json!({ "package": package, "version": version, "size": size }));
        }
        apps.extend(own.into_iter().map(|app| (app, json!({ "version": version, "size": size }))));
    }
    json!({ "apps": apps, "others": others })
}

pub fn remove(package: &str) -> Answer<()> {
    socket::ask(KEEPER, &json!({ "ask": "remove-package", "package": package }), |_| ())?;
    wait_for_keeper(|_| ())
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let text = |at: usize| args.get(at).and_then(Value::as_str).ok_or("Unknown request");
    match name {
        "packages.look" => look(text(0)?),
        "packages.begin" => begin(text(0)?, text(1)?, text(2)?),
        "packages.finish" => finish(text(0)?),
        // It comes from the server of its maker, whose key the keeper knows.
        "packages.known" => ask_keeper("add-browser", text(0)?, |_| ()).map(|()| Value::Null),
        "packages.weigh" => Ok(weigh(text(0)?, None)),
        "packages.remove" => remove(text(0)?).map(|()| Value::Null),
        _ => Err("Unknown request".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, text: &str) -> Entry {
        Entry { id: id.into(), ..entries::read(&format!("[Desktop Entry]\nType=Application\nName=x\n{text}")).unwrap() }
    }

    #[test]
    fn an_app_belongs_to_the_package_that_has_its_entry() {
        let files = ["/.", "/usr/share/applications/discord.desktop", "/opt/discord/discord"].map(str::to_owned);
        assert!(has(&files, &entry("discord.desktop", "Exec=/nothing/here\n")));
        assert!(!has(&files, &entry("other.desktop", "Exec=/nothing/here\n")));
    }

    #[test]
    fn only_a_clear_name_stands_for_data() {
        let code = entry("code.desktop", "StartupWMClass=Code\n");
        assert_eq!(names_of(&code), ["code", "Code"]);
        for (name, is_own) in [("Code", true), ("discord", true), ("", false), ("..", false), ("a/b", false), ("systemd", false), ("gtk-3.0", false), ("universal-os", false)] {
            assert_eq!(is_own_name(name), is_own, "{name}");
        }
    }

    #[test]
    fn what_dpkg_says_is_read() {
        let text = "installed\tdiscord\t0.0.90\t250\ndeinstall\told\t1\t3\ninstalled\tsmall\t2\t\nbad line\n";
        let row = |package: &str, version: &str, size: u64| (package.to_owned(), version.to_owned(), size);
        assert_eq!(rows(text), [row("discord", "0.0.90", 250 * 1024), row("small", "2", 0)]);
    }

    #[test]
    fn requests_are_whole() {
        for name in ["packages.look", "packages.begin", "packages.finish", "packages.remove", "packages.other"] {
            assert!(call(name, &[]).is_err());
        }
    }
}
