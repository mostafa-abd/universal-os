//! Programs with an entry of their own that come neither from Flathub nor from Universal OS: Chrome,
//! Edge and Claude from their makers, packages of Debian, and what somebody put into the home folder.
//! The shell calls them "entry-" and the name of their entry, such as "entry-google-chrome".

use crate::app_files;
use crate::entries::{self, Entry};
use crate::files::home;
use crate::frames;
use crate::moving::browsers;
use crate::owner;
use crate::packages;
use crate::run::{run, start_with, Answer};
use crate::socket;
use crate::traces;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

pub const START: &str = "entry-";
const PACKAGES: &str = "/var/lib/dpkg/info";
/// Folders that many programs share, so one of these says nothing about who a program belongs to.
const SHARED: [&str; 7] = ["/usr/bin", "/usr/sbin", "/usr/local/bin", "/usr/games", "/usr/local/games", "/usr/lib", "/bin"];

/// What the keeper can take away again, with the folders of its data below the home folder.
const FROM_MAKERS: [(&str, &str, &[&str]); 5] = [
    ("chrome", "google-chrome-stable", &[".config/google-chrome", ".cache/google-chrome"]),
    ("edge", "microsoft-edge-stable", &[".config/microsoft-edge", ".cache/microsoft-edge"]),
    ("claude", "claude-desktop", &[".config/Claude", ".cache/Claude"]),
    ("antigravity", "antigravity-app", &[".config/Antigravity", ".cache/Antigravity"]),
    ("teamviewer", "teamviewer", &[".config/teamviewer", ".cache/TeamViewer"]),
];

/// Where the programs of an entry are, for the list of what runs.
struct Home {
    app: String,
    place: PathBuf,
    /// Whether everything below this place belongs to it, or only this one file.
    is_folder: bool,
}

static HOMES: Mutex<Option<Vec<Home>>> = Mutex::new(None);

fn path_of(entry: &Entry) -> Option<PathBuf> {
    app_files::program_of(entry)?.canonicalize().ok()
}

fn home_of(app: String, program: PathBuf) -> Home {
    let folder = program.parent().unwrap_or(Path::new("/")).to_owned();
    // In the home folder, one folder can hold many programs that were downloaded.
    let is_own = !SHARED.iter().any(|shared| folder == Path::new(shared)) && !folder.starts_with(home());
    if is_own { Home { app, place: folder, is_folder: true } } else { Home { app, place: program, is_folder: false } }
}

impl Home {
    fn has(&self, program: &Path) -> bool {
        if self.is_folder { program.starts_with(&self.place) } else { program == self.place }
    }
}

/// The entries that are shown. Some programs bring a second one with the same name for the system.
fn shown(all: Vec<Entry>) -> Vec<(Entry, Vec<String>)> {
    let mut found: Vec<(Entry, Vec<String>)> = Vec::new();
    for entry in all.into_iter().filter(|entry| entry.is_foreign() && entry.app().is_some()) {
        let stem = entry.id.trim_end_matches(".desktop").to_owned();
        let own: Vec<String> = [Some(stem), Some(entry.window.clone()), Some(entry.icon.clone())]
            .into_iter().flatten().filter(|name| !name.is_empty() && !name.contains('/')).collect();
        match found.iter_mut().find(|(other, _)| other.name == entry.name && other.icon == entry.icon) {
            Some((_, names)) => names.extend(own),
            None => found.push((entry, own)),
        }
    }
    for (_, names) in &mut found {
        let mut seen = HashSet::new();
        names.retain(|name| seen.insert(name.to_lowercase()));
    }
    found
}

pub fn list() -> Vec<Value> {
    let all = shown(entries::all());
    let homes = all.iter().filter_map(|(entry, _)| Some(home_of(entry.app()?, path_of(entry)?))).collect();
    *HOMES.lock().unwrap() = Some(homes);
    all.iter()
        .map(|(entry, names)| {
            json!({ "entry": entry.app(), "name": entry.name, "about": entry.about, "icon": entry.picture(), "windows": names, "types": entry.types.join(";") })
        })
        .collect()
}

/// Whom a running program belongs to, such as "entry:google-chrome".
pub fn group_of(program: &Path) -> Option<String> {
    let homes = HOMES.lock().unwrap();
    let home = homes.as_ref()?.iter().find(|home| home.has(program))?;
    Some(home.app.replacen('-', ":", 1))
}

fn find(app: &str) -> Answer<Entry> {
    entries::all().into_iter().find(|entry| entry.is_foreign() && entry.app().as_deref() == Some(app)).ok_or_else(|| "This app is not installed".into())
}

/* ---------- Starting and ending ---------- */

/// Before a program starts, in whatever way: its data may still be on its way from Windows, and
/// Chrome and Edge get our buttons beside their tabs.
pub fn before(entry: &Entry) -> Answer<()> {
    let Some(maker) = maker_of(entry) else { return Ok(()) };
    let id = maker.0;
    if let Some(reason) = crate::moving::work::held(id) {
        return Err(reason);
    }
    if let Ok(browser) = browsers::find(id) {
        browser.settle();
    }
    Ok(())
}

pub fn launch(app: &str) -> Answer<Value> {
    let entry = find(app)?;
    open(&entry, &[]).map(|()| Value::Null)
}

/// Starts it with these files or addresses.
pub fn open(entry: &Entry, targets: &[&str]) -> Answer<()> {
    before(entry)?;
    let file = entry.file.to_string_lossy();
    // It fills in the line of the entry, also for apps that are started through D-Bus.
    start_with("gio", &[&["launch", &file], targets].concat(), &words_of(entry))
}

/// What its environment says besides the usual.
pub fn words_of(entry: &Entry) -> Vec<(&'static str, String)> {
    if entry.is_foreign() { frames::words_for(path_of(entry).as_deref()) } else { Vec::new() }
}

/// Ends it at once with all its helpers. What was not saved is lost.
pub fn end(app: &str) -> Answer<Value> {
    let program = path_of(&find(app)?).ok_or("This app is no longer running")?;
    let home = home_of(app.to_owned(), program.clone());
    let mark = format!("APPIMAGE={}", program.display());
    let mut ended = false;
    for entry in fs::read_dir("/proc").map_err(|error| error.to_string())?.flatten() {
        let Some(number) = entry.file_name().to_str().and_then(|name| name.parse::<i32>().ok()) else { continue };
        // The programs of others cannot be looked at, so only those of the user are left.
        let Ok(running) = fs::read_link(entry.path().join("exe")) else { continue };
        // An AppImage runs from a place of its own that has another name each time.
        let is_image = || fs::read(entry.path().join("environ")).is_ok_and(|all| all.split(|byte| *byte == 0).any(|word| word == mark.as_bytes()));
        let running = PathBuf::from(running.to_string_lossy().trim_end_matches(" (deleted)"));
        if home.has(&running) || (!running.starts_with("/usr") && is_image()) {
            ended |= unsafe { libc::kill(number, libc::SIGKILL) } == 0;
        }
    }
    if ended { Ok(Value::Null) } else { Err("This app is no longer running".into()) }
}

/* ---------- Removing ---------- */

type Maker = (&'static str, &'static str, &'static [&'static str]);

fn package_has(package: &str, entry: &str) -> bool {
    let list = fs::read_to_string(Path::new(PACKAGES).join(format!("{package}.list"))).unwrap_or_default();
    list.lines().any(|line| line.strip_prefix("/usr/share/applications/") == Some(entry))
}

fn maker_of(entry: &Entry) -> Option<Maker> {
    FROM_MAKERS.into_iter().find(|maker| package_has(maker.1, &entry.id))
}

/// The short name and the name for people of a program that the keeper brings from its maker.
pub fn maker_of_package(package: &str) -> Option<(&'static str, &'static str)> {
    Some(match package {
        "google-chrome-stable" => ("chrome", "Google Chrome"),
        "microsoft-edge-stable" => ("edge", "Microsoft Edge"),
        "claude-desktop" => ("claude", "Claude"),
        "claude-code" => ("claude-code", "Claude Code"),
        "antigravity-app" => ("antigravity", "Antigravity"),
        "teamviewer" => ("teamviewer", "TeamViewer"),
        _ => return None,
    })
}

fn data_of(maker: &Maker) -> Vec<PathBuf> {
    maker.2.iter().map(|folder| home().join(folder)).collect()
}

/// In bytes, like the other apps: { app, data, parts }.
pub fn weigh(app: &str) -> Answer<Value> {
    let entry = find(app)?;
    let Some(maker) = maker_of(&entry) else {
        if let Some(package) = packages::of(&entry) {
            return Ok(packages::weigh(&package, Some(&entry)));
        }
        let size = path_of(&entry).and_then(|path| path.metadata().ok()).map(|about| about.len());
        return Ok(json!({ "app": size, "data": 0, "parts": 0 }));
    };
    let size = run("dpkg-query", &["--show", "--showformat=${Installed-Size}", maker.1], 20).ok().and_then(|text| text.trim().parse::<u64>().ok());
    Ok(json!({ "app": size.map(|size| size * 1024), "data": data_of(&maker).iter().map(|folder| traces::size(folder)).sum::<u64>(), "parts": 0 }))
}

pub fn remove(app: &str, keep: bool) -> Answer<Value> {
    let entry = find(app)?;
    let maker = maker_of(&entry);
    let package = if maker.is_none() { packages::of(&entry) } else { None };
    if maker.is_none() && package.is_none() {
        return Err(if entry.file.starts_with(home()) {
            "Universal OS did not install this program. Delete its file in Files, and it will disappear from here".into()
        } else {
            "This program was installed in the terminal. Please remove it there".into()
        });
    }
    let before = crate::apps::room();
    if end(app).is_ok() {
        std::thread::sleep(Duration::from_millis(500));
    }
    // Afterwards nobody can tell any more which folders were its own.
    let data = match (&maker, &package) {
        (Some(maker), _) => data_of(maker),
        (None, Some(package)) => packages::data_of(package, &entry),
        _ => Vec::new(),
    };
    match (&maker, &package) {
        (None, Some(package)) => packages::remove(package)?,
        (Some(maker), _) => ask_keeper("remove-browser", maker.0, |_| ())?,
        _ => {}
    }
    if maker_of(&entry).is_some() || packages::of(&entry).is_some() {
        return Err("The program was not removed".into());
    }
    if !keep {
        for folder in data {
            traces::erase(&folder).map_err(|reason| format!("The app was removed, but not all of its data. {reason}"))?;
        }
    }
    Ok(json!({ "freed": crate::apps::room().saturating_sub(before) }))
}

/// Lets the keeper bring or remove one program, and waits until that is done.
pub fn ask_keeper(what: &str, id: &str, tell: impl FnMut(&Value)) -> Answer<()> {
    socket::ask(owner::KEEPER, &json!({ "ask": what, "browser": id }), |_| ())?;
    wait_for_keeper(tell)
}

/// Waits for what the keeper was asked last. Fails with the reason when that did not work.
pub fn wait_for_keeper(mut tell: impl FnMut(&Value)) -> Answer<()> {
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let state = socket::ask(owner::KEEPER, &json!({ "ask": "browsers" }), |_| ())?;
        if state["running"] == true {
            tell(&state["step"]);
            continue;
        }
        return state["error"].as_str().map_or(Ok(()), |reason| Err(reason.to_owned()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, more: &str) -> Entry {
        let text = format!("[Desktop Entry]\nType=Application\nExec=/opt/google/chrome/google-chrome %U\n{more}");
        Entry { id: id.into(), ..entries::read(&text).unwrap() }
    }

    #[test]
    fn a_program_is_shown_once_with_all_names_of_its_windows() {
        let all = shown(vec![
            entry("com.google.Chrome.desktop", "Name=Google Chrome\nIcon=google-chrome\n"),
            entry("google-chrome.desktop", "Name=Google Chrome\nIcon=google-chrome\nStartupWMClass=Google-chrome\n"),
            entry("claude-desktop.desktop", "Name=Claude\nIcon=/usr/share/x.png\nStartupWMClass=Claude\n"),
            entry("foot.desktop", "Name=Foot\n"),
            entry("quiet.desktop", "Name=Quiet\nNoDisplay=true\n"),
            entry("org.a.B.desktop", "Name=B\nX-Flatpak=org.a.B\n"),
        ]);
        let ids: Vec<_> = all.iter().map(|(entry, _)| entry.app().unwrap()).collect();
        assert_eq!(ids, ["entry-com.google.Chrome", "entry-claude-desktop"]);
        assert_eq!(all[0].1, ["com.google.Chrome", "google-chrome"]);
        assert_eq!(all[1].1, ["claude-desktop", "Claude"]);
    }

    #[test]
    fn what_the_keeper_removes_it_can_bring_from_its_maker() {
        for (id, package, _) in FROM_MAKERS {
            assert_eq!(maker_of_package(package).map(|(own, _)| own), Some(id));
        }
        assert_eq!(maker_of_package("discord"), None);
    }

    #[test]
    fn running_programs_are_known_by_their_place() {
        let chrome = home_of("entry-google-chrome".into(), "/opt/google/chrome/google-chrome".into());
        assert!(chrome.has(Path::new("/opt/google/chrome/chrome")) && !chrome.has(Path::new("/opt/google/earth/x")));
        let tool = home_of("entry-tool".into(), "/usr/bin/tool".into());
        assert!(tool.has(Path::new("/usr/bin/tool")) && !tool.has(Path::new("/usr/bin/foot")));
        let own = home_of("entry-own".into(), home().join("Apps/own.AppImage"));
        assert!(!own.has(&home().join("Apps/other")));
    }
}
