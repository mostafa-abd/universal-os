//! Real apps: what is installed, installing from Flathub, starting and removing.

use crate::code_editor;
use crate::defaults;
use crate::engine;
use crate::files::{full_path, home};
use crate::frames;
use crate::icons;
use crate::office;
use crate::other_apps;
use crate::run::{run, start, Answer};
use crate::terminal;
use crate::traces;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::ffi::CString;
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

/// Address and key of Flathub. It is part of the image, so the key does not come from the network.
const FLATHUB: &str = "/usr/share/universal-os/flathub.flatpakrepo";

static BUSY: Mutex<Option<HashSet<String>>> = Mutex::new(None);
/// An install first brings the parts that its app needs. Until the app itself is there, they look
/// like parts that nobody needs, so nobody may remove such parts meanwhile.
pub static PARTS: RwLock<()> = RwLock::new(());

/// "org.videolan.VLC". It can never look like an option.
pub fn good_id(id: &str) -> Answer<&str> {
    let parts: Vec<&str> = id.split('.').collect();
    let good = |part: &&str| {
        !part.is_empty()
            && !part.starts_with('-')
            && part.bytes().all(|letter| letter.is_ascii_alphanumeric() || b"-_".contains(&letter))
    };
    if parts.len() < 2 || id.len() > 255 || !parts.iter().all(good) {
        return Err("This is not the name of an app".into());
    }
    Ok(id)
}

fn exports() -> PathBuf {
    home().join(".local/share/flatpak/exports/share")
}

/// Reads the entry that every Linux app brings along.
fn entry(file: &Path) -> Option<Value> {
    let text = fs::read_to_string(file).ok()?;
    let main = text.split("\n[").next()?;
    let value = |key: &str| main.lines().find_map(|line| line.strip_prefix(key)?.strip_prefix('=')).map(str::trim);
    if value("Type") != Some("Application") || value("NoDisplay") == Some("true") || value("Hidden") == Some("true") {
        return None;
    }
    let id = value("X-Flatpak").or_else(|| file.file_stem()?.to_str())?;
    Some(json!({
        "id": good_id(id).ok()?, "name": value("Name")?, "about": value("Comment").unwrap_or_default(),
        "icon": value("Icon").and_then(|name| icons::of_linux_app(&exports(), name)).or_else(|| icons::of_flathub(id)), "window": value("StartupWMClass"),
        "types": value("MimeType").unwrap_or_default(),
    }))
}

pub fn list() -> Answer<Value> {
    let mut seen = HashSet::new();
    let files = fs::read_dir(exports().join("applications")).into_iter().flatten().flatten();
    let mut apps: Vec<Value> = files.filter_map(|file| entry(&file.path())).collect();
    apps.sort_by_key(|app| app["name"].as_str().unwrap_or_default().to_lowercase());
    // Some programs bring more than one entry. The first one starts them.
    apps.retain(|app| seen.insert(app["id"].to_string()));
    apps.extend(other_apps::list());
    Ok(apps.into())
}

/// Calls `changed` when apps come or go, also when that happened in a terminal and not in the Store.
pub fn listen(changed: impl Fn() + Send + Sync + 'static) {
    let changed = Arc::new(changed);
    // Packages bring their entry into the third folder, and downloaded programs into the second.
    for folder in [exports().join("applications"), home().join(".local/share/applications"), "/usr/share/applications".into()] {
        let changed = Arc::clone(&changed);
        std::thread::spawn(move || {
            if let Err(error) = listen_in(&folder, || changed()) {
                eprintln!("New apps in {} are only seen after the next start: {error}", folder.display());
            }
        });
    }
}

fn listen_in(folder: &Path, changed: impl Fn()) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    let path = CString::new(folder.as_os_str().as_bytes())?;
    let signs = libc::IN_CREATE | libc::IN_DELETE | libc::IN_MOVED_TO | libc::IN_MOVED_FROM;
    let number = unsafe { libc::inotify_init1(libc::IN_CLOEXEC) };
    if number < 0 {
        return Err(io::Error::last_os_error());
    }
    let mut news = unsafe { File::from_raw_fd(number) };
    if unsafe { libc::inotify_add_watch(news.as_raw_fd(), path.as_ptr(), signs) } < 0 {
        return Err(io::Error::last_os_error());
    }
    let mut room = [0; 4096];
    while news.read(&mut room)? > 0 {
        // One app writes several files. What comes in this time is one more round, after the last.
        std::thread::sleep(Duration::from_secs(1));
        changed();
    }
    Ok(())
}

pub fn flatpak(args: &[&str], seconds: u64) -> Answer<String> {
    run("flatpak", args, seconds).map_err(|reason| plain_reason(&reason))
}

/// What Flatpak says is for people who know it. This finds the words that everybody understands.
/// The page shows the first line, and the second one, with what Flatpak said, only when asked.
pub fn plain_reason(reason: &str) -> String {
    let raw = reason.trim().trim_start_matches("error: ").trim_start_matches("Error: ").replace('\n', " ");
    let small = raw.to_lowercase();
    let has = |signs: &[&str]| signs.iter().any(|sign| small.contains(sign));
    let plain = if has(&["resolve host", "network is unreachable", "couldn't connect", "failed to connect", "could not connect to server"]) {
        "There is no internet connection".into()
    } else if let Some((needs, has)) = space_in(&raw) {
        format!("There is not enough free space: a part of it requires {needs}, and {has} are left")
    } else if has(&["no space left", "not enough disk space", "min-free-space"]) {
        "There is not enough free space".into()
    } else if has(&["can't find ref", "nothing matches", "no remote refs found", "not found in remote", "no such ref"]) {
        "Flathub no longer has this app".into()
    } else if has(&["is already installed"]) {
        "This app is already installed".into()
    } else if has(&["no installed refs", "is not installed", "not installed"]) && !small.contains("runtime") {
        "This app is no longer installed".into()
    } else if has(&["requires the runtime"]) {
        "A part that this app requires is missing on Flathub".into()
    } else if has(&["later flatpak version", "needs a later"]) {
        "This app requires a newer version of Universal OS".into()
    } else if has(&["gpg", "signature"]) {
        "The downloaded file is not signed by Flathub, so it was not installed".into()
    } else if has(&["extra data"]) {
        "The server of its developer did not deliver a part of this app. Try again later".into()
    } else if has(&["timeout", "timed out", "took too long", "http2", "connection reset", "server returned", "ssl", "stream error"]) {
        "The connection was interrupted. Try again".into()
    } else if has(&["corrupt", "checksum", "wrong size"]) {
        "The download was damaged. Try again".into()
    } else if has(&["read-only file system", "input/output error"]) {
        "The disk no longer accepts changes".into()
    } else {
        return raw;
    };
    format!("{plain}\n{raw}")
}

/// "Delta requires 904.7 MB free space, but only 773.7 MB available".
fn space_in(reason: &str) -> Option<(&str, &str)> {
    let (_, rest) = reason.split_once("requires ")?;
    let (needs, rest) = rest.split_once(" free space, but only ")?;
    Some((needs, rest.split_once(" available")?.0))
}

/// Runs flatpak with a terminal of its own, because only then it tells how far it is.
pub fn follow(args: &[&str], mut on_progress: impl FnMut(u32, u32, u32)) -> Answer<()> {
    // Every argument was checked before and holds no characters that a shell would notice.
    let line = format!("flatpak {}", args.join(" "));
    let mut child = Command::new("script")
        .args(["--quiet", "--return", "--flush", "--command", &line, "/dev/null"])
        .env("LC_ALL", "C.UTF-8")
        .env("COLUMNS", "120")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| error.to_string())?;
    let mut output = child.stdout.take().ok_or("No output")?;
    let mut bytes = [0; 4096];
    let mut text = String::new();
    let mut last = (0, 0, 0);
    while let Ok(size @ 1..) = output.read(&mut bytes) {
        text.push_str(&String::from_utf8_lossy(&bytes[..size]));
        if let Some(now) = progress(&text).filter(|now| *now != last) {
            last = now;
            on_progress(now.0, now.1, now.2);
        }
        if text.len() > 20_000 {
            text = text.chars().skip(text.chars().count() / 2).collect();
        }
    }
    if child.wait().is_ok_and(|status| status.success()) {
        return Ok(());
    }
    Err(reason_in(&text).unwrap_or_else(|| "Flathub did not finish the work".into()))
}

/// Why Flatpak stopped. It writes that right behind its progress, on the same line.
fn reason_in(text: &str) -> Option<String> {
    let plain = without_colors(text);
    let reason = |line: &str| ["error: ", "Error: "].iter().find_map(|start| line.find(start).map(|at| plain_reason(&line[at..])));
    plain.lines().rev().find_map(reason)
}

fn without_colors(text: &str) -> String {
    let mut plain = String::new();
    let mut letters = text.chars();
    while let Some(letter) = letters.next() {
        match letter {
            '\u{1b}' => {
                if letters.next() == Some('[') {
                    letters.by_ref().find(|letter| letter.is_ascii_alphabetic() || *letter == '@');
                }
            }
            '\r' => plain.push('\n'),
            _ => plain.push(letter),
        }
    }
    plain
}

/// Finds "Installing 2/3… ███ 45%" in what flatpak wrote last: (2, 3, 45).
fn progress(text: &str) -> Option<(u32, u32, u32)> {
    let plain = without_colors(text);
    let line = plain.lines().rev().find(|line| {
        ["Installing", "Updating", "Uninstalling"].iter().any(|word| line.trim_start().starts_with(word)) && line.contains('%')
    })?;
    let digits = |text: &str| -> Option<u32> {
        let digits: String = text.chars().rev().take_while(char::is_ascii_digit).collect();
        digits.chars().rev().collect::<String>().parse().ok()
    };
    let percent = digits(line.split('%').next()?)?;
    let steps = line.split_once('/').and_then(|(before, after)| {
        let all: String = after.chars().take_while(char::is_ascii_digit).collect();
        Some((digits(before)?, all.parse().ok()?))
    });
    let (step, all) = steps.unwrap_or((1, 1));
    Some((step, all, percent.min(100)))
}

/// Free space for apps, in bytes.
pub fn room() -> u64 {
    let path = std::ffi::CString::new(home().as_os_str().as_encoded_bytes()).unwrap_or_default();
    let mut about = unsafe { std::mem::zeroed::<libc::statvfs>() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut about) } != 0 {
        return u64::MAX;
    }
    about.f_bavail * about.f_frsize
}

/// Marks an app as being changed, and forgets it again at the end.
pub struct Work(String);

impl Work {
    pub fn begin(id: &str) -> Answer<Self> {
        let mut busy = BUSY.lock().unwrap();
        if !busy.get_or_insert_with(HashSet::new).insert(id.to_owned()) {
            return Err("This app is already being changed".into());
        }
        Ok(Work(id.to_owned()))
    }
}

impl Drop for Work {
    fn drop(&mut self) {
        if let Some(busy) = BUSY.lock().unwrap().as_mut() {
            busy.remove(&self.0);
        }
    }
}

pub fn install(id: &str, tell: impl FnMut(Value)) -> Answer<Value> {
    let id = good_id(id)?;
    add(id, id, tell)
}

/// Flathub, as this system knows it from the start.
pub fn add_flathub() -> Answer<()> {
    if room() < 100_000_000 {
        return Err("There is not enough free space".into());
    }
    flatpak(&["remote-add", "--user", "--if-not-exists", "flathub", FLATHUB], 60)?;
    crate::store::prepare();
    Ok(())
}

/// Installs an app. The reference names its branch too, for an app that has more than one.
pub fn add(id: &str, reference: &str, mut tell: impl FnMut(Value)) -> Answer<Value> {
    let _work = Work::begin(id)?;
    let _parts = PARTS.read();
    add_flathub()?;
    follow(&["install", "--user", "--assumeyes", "flathub", reference], |step, all, percent| {
        tell(json!({ "id": id, "percent": ((step - 1) * 100 + percent) / all.max(1), "step": step, "steps": all }));
    })?;
    frames::begin_app(id);
    Ok(Value::Null)
}

/// The names of all menu entries that an app brought along.
fn entries_of(id: &str) -> Vec<String> {
    let files = fs::read_dir(exports().join("applications")).into_iter().flatten().flatten();
    let own = files.filter(|file| {
        let text = fs::read_to_string(file.path()).unwrap_or_default();
        text.lines().any(|line| line.strip_prefix("X-Flatpak=").map(str::trim) == Some(id))
    });
    own.filter_map(|file| file.file_name().into_string().ok()).chain([format!("{id}.desktop")]).collect()
}

/// What an app takes, in bytes: itself, what it saved, and the parts that only it needs.
pub fn weigh(id: &str) -> Answer<Value> {
    if id.starts_with(other_apps::START) {
        return other_apps::weigh(id);
    }
    let id = good_id(id)?;
    let app = traces::size(&traces::flatpaks().join("app").join(id));
    let own_data = code_editor::own_data(id).map_or(0, |folder| traces::size(&folder));
    Ok(json!({ "app": app, "data": traces::size(&traces::data(id)) + own_data, "parts": traces::parts(id) }))
}

/// Removes parts that no app needs any more. During an install they stay until the next time.
pub fn drop_unused() {
    let Ok(_alone) = PARTS.try_write() else { return };
    let _ = flatpak(&["uninstall", "--user", "--assumeyes", "--unused"], 300);
}

/// Bytes of the parts that no app needs. During an install nobody can tell.
pub fn unused() -> u64 {
    PARTS.try_write().map_or(0, |_alone| traces::unused())
}

/// Removes an app with all that belongs to it. With `keep`, what it saved stays and is there
/// again when the app comes back.
pub fn remove(id: &str, keep: bool) -> Answer<Value> {
    if id.starts_with(other_apps::START) {
        let _work = Work::begin(id)?;
        return other_apps::remove(id, keep);
    }
    let id = good_id(id)?;
    let _work = Work::begin(id)?;
    let before = room();
    let entries = entries_of(id);
    // An app that is still open would write its data anew.
    if flatpak(&["kill", id], 20).is_ok() {
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    let mut args = vec!["uninstall", "--user", "--assumeyes"];
    // Flatpak cannot delete data with a password. That is done below.
    if !keep && crate::vault::state(&traces::data(id)).is_none() {
        args.push("--delete-data");
    }
    args.push(id);
    flatpak(&args, 300)?;
    if !keep {
        traces::forget(id, &entries);
        crate::app_lock::let_go(id)?;
        for folder in std::iter::once(traces::data(id)).chain(code_editor::own_data(id)) {
            traces::erase(&folder).map_err(|reason| format!("The app was removed, but not all of its data. {reason}"))?;
        }
    }
    drop_unused();
    Ok(json!({ "freed": room().saturating_sub(before) }))
}

/// Names of the Linux apps that are open.
pub fn open_now() -> HashSet<String> {
    #[cfg(test)]
    if let Some(open) = tests::OPEN.with_borrow(|open| (!open.is_empty()).then(|| open.iter().cloned().collect())) {
        return open;
    }
    let list = flatpak(&["ps", "--columns=application"], 20).unwrap_or_default();
    list.lines().map(|line| line.trim().to_owned()).filter(|id| good_id(id).is_ok()).collect()
}

/// Brings the newest version of all apps, or of one.
pub fn update(id: &str, mut tell: impl FnMut(Value)) -> Answer<Value> {
    let _work = Work::begin("update").map_err(|_| "Your apps are already being updated")?;
    let _parts = PARTS.read();
    let mut args = vec!["update", "--user", "--assumeyes"];
    if !id.is_empty() {
        args.push(good_id(id)?);
    }
    follow(&args, |step, all, percent| {
        tell(json!({ "id": "update", "percent": ((step - 1) * 100 + percent) / all.max(1) }));
    })?;
    if id.is_empty() {
        crate::app_updates::remember();
    }
    Ok(Value::Null)
}

/* ---------- Starting ---------- */

fn good_page(url: &str) -> Answer<&str> {
    let safe = url.starts_with("https://") || url.starts_with("http://");
    if !safe || url.bytes().any(|letter| letter <= b' ' || letter == 127) {
        return Err("This address cannot be opened".into());
    }
    Ok(url)
}

pub fn launch(id: &str) -> Answer<Value> {
    // It would begin with empty data, and the real data is still on its way.
    if let Some(reason) = crate::moving::work::held(id) {
        return Err(reason);
    }
    if id.starts_with(other_apps::START) {
        return other_apps::launch(id);
    }
    code_editor::prepare(id);
    match id {
        "browser" => start(engine::START, &[])?,
        "terminal" => return terminal::launch(),
        "player" => return crate::player::show(),
        _ if office::program(id).is_some() => return office::launch(id, None),
        _ => {
            crate::moving::browsers::settle_flatpak(id);
            crate::font_choice::give(good_id(id)?);
            start("flatpak", &["run", "--user", good_id(id)?])?;
        }
    }
    Ok(Value::Null)
}

/// Opens the terminal in a folder of the user.
pub fn terminal_in(path: &str) -> Answer<Value> {
    let folder = full_path(path)?;
    if !Path::new(&folder).is_dir() {
        return Err("This is not a folder".into());
    }
    terminal::open_in(&folder)
}

/// The programs behind our own apps, by the line that a process was started with.
pub fn is_of(id: &str, program: &Path, line: &str) -> bool {
    match id {
        "browser" => engine::is_it(program, line),
        "terminal" => terminal::is_it(program, line),
        "player" => program == Path::new("/usr/bin/mpv"),
        _ => office::app_of(program) == Some(id),
    }
}

/// Ends an app at once, for one that hangs. What was not saved is lost.
pub fn end(id: &str) -> Answer<Value> {
    if id.starts_with(other_apps::START) {
        return other_apps::end(id);
    }
    if !["browser", "terminal", "player"].contains(&id) && office::program(id).is_none() {
        return flatpak(&["kill", good_id(id)?], 20).map(|_| Value::Null);
    }
    let mut ended = false;
    for entry in fs::read_dir("/proc").map_err(|error| error.to_string())?.flatten() {
        let Some(number) = entry.file_name().to_str().and_then(|name| name.parse::<i32>().ok()) else { continue };
        // The programs of others cannot be looked at, so only those of the user are left.
        let (Ok(program), Ok(line)) = (fs::read_link(entry.path().join("exe")), fs::read(entry.path().join("cmdline"))) else {
            continue;
        };
        if is_of(id, &program, &String::from_utf8_lossy(&line)) {
            ended |= unsafe { libc::kill(number, libc::SIGKILL) } == 0;
        }
    }
    if ended { Ok(Value::Null) } else { Err("This app is no longer running".into()) }
}

/// Opens a page in the browser that Settings names, or else in the one of the system.
pub fn open_page(url: &str) -> Answer<Value> {
    let url = good_page(url)?;
    if !defaults::open_page(url).unwrap_or(false) {
        start(engine::START, &[url])?;
    }
    Ok(Value::Null)
}

/// Opens a page in a window of its own, with a profile of its own (see web_apps.rs).
pub fn open_alone(url: &str, profile: &str) -> Answer<Value> {
    let url = good_page(url)?;
    start(engine::START, &[&format!("--profile-directory={profile}"), &format!("--app={url}")])?;
    Ok(Value::Null)
}

#[cfg(test)]
pub mod tests {
    use super::*;

    thread_local! {
        /// The apps that are open, for one test.
        pub static OPEN: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    #[test]
    fn names_of_apps_are_checked() {
        assert!(good_id("org.videolan.VLC").is_ok());
        assert!(good_id("com.github.tchx84.Flatseal").is_ok());
        for id in ["", "vlc", "--help", "org.-x", "org.a;reboot", "org.a b", "org..a", "org.$(id)", "../x.y"] {
            assert!(good_id(id).is_err(), "{id}");
        }
    }

    #[test]
    fn an_app_from_a_terminal_is_noticed() {
        let folder = std::env::temp_dir().join(format!("uos-apps-{}", std::process::id()));
        let (tell, news) = std::sync::mpsc::channel();
        let watched = folder.clone();
        std::thread::spawn(move || listen_in(&watched, || {
            let _ = tell.send(());
        }));
        // The folder is made by the watcher, right before it listens.
        let file = folder.join("org.a.B.desktop");
        let seen = (0..50).any(|_| {
            let _ = fs::write(&file, "").and_then(|()| fs::remove_file(&file));
            news.recv_timeout(Duration::from_millis(200)).is_ok()
        });
        assert!(seen);
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn the_shell_is_never_ended_with_the_browser() {
        let brave = Path::new("/opt/brave.com/brave/brave");
        assert!(is_of("browser", brave, "brave\0"));
        assert!(!is_of("browser", brave, "brave\0--user-data-dir=/home/a/.config/universal-os/shell\0--kiosk\0"));
        assert!(!is_of("browser", Path::new("/usr/bin/foot"), "foot\0"));
        assert!(is_of("terminal", Path::new("/usr/bin/foot"), "foot\0") && !is_of("browser", Path::new("/usr/bin/python3.13"), ""));
        assert!(end("--all").is_err() && end("").is_err());
    }

    #[test]
    fn the_reason_stands_right_behind_the_progress() {
        let text = "\rInstalling… ████ 100%\u{1b}[6n\u{1b}[?25h\u{1b}[31m\u{1b}[1merror: \u{1b}[22m\u{1b}[0mFailed to install \u{1b}[1morg.a.B\u{1b}[22m: No such file\r\n";
        assert_eq!(reason_in(text).unwrap(), "Failed to install org.a.B: No such file");
        let offline = reason_in("Looking for matches…\r\nerror: Could not resolve hostname\r\n").unwrap();
        assert_eq!(offline, "There is no internet connection\nCould not resolve hostname");
        assert_eq!(reason_in("Installing… 7%"), None);
    }

    #[test]
    fn progress_is_read_from_the_terminal() {
        let text = "\u{1b}[?25l\rInstalling 1/3… ████ 20%  1.0 MB/s\r\u{1b}[KInstalling 2/3… ███████▌ 45%  4.9 MB/s  00:12";
        assert_eq!(progress(text), Some((2, 3, 45)));
        assert_eq!(progress("Installing… 7%"), Some((1, 1, 7)));
        assert_eq!(progress("Looking for matches…"), None);
    }

    #[test]
    fn reasons_are_short_and_plain() {
        let first = |reason: &str| plain_reason(reason).lines().next().unwrap().to_owned();
        let offline = "error: Unable to load summary from remote flathub: [6] Could not resolve hostname";
        assert_eq!(first(offline), "There is no internet connection");
        assert_eq!(plain_reason(offline).lines().nth(1), Some(&offline[7..]));
        let full = "Failed to install org.kde.Platform: While pulling runtime/org.kde.Platform/x86_64/5.15-25.08 from remote flathub: \
            Delta requires 904.7\u{a0}MB free space, but only 546.0\u{a0}MB available";
        assert_eq!(first(full), "There is not enough free space: a part of it requires 904.7\u{a0}MB, and 546.0\u{a0}MB are left");
        assert_eq!(first("error: Error searching remote flathub: Can't find ref org.x.NotThere"), "Flathub no longer has this app");
        assert_eq!(first("error: org.a.B/x86_64/stable is already installed"), "This app is already installed");
        let runtime = "The application org.a.B/x86_64/stable requires the runtime org.c.D/x86_64/1 which is not installed";
        assert_eq!(first(runtime), "A part that this app requires is missing on Flathub");
        assert_eq!(first("No installed refs found for ‘org.gnome.Mines’"), "This app is no longer installed");
        // What nobody thought of is still better than nothing.
        assert_eq!(plain_reason("error: Something odd"), "Something odd");
    }

    #[test]
    fn only_web_pages_are_opened() {
        assert!(good_page("https://web.whatsapp.com").is_ok());
        for url in ["file:///etc/passwd", "--headless", "javascript:alert(1)", "https://a b"] {
            assert!(good_page(url).is_err(), "{url}");
        }
    }
}
