//! Windows programs, through Wine from Flathub. Every program gets a space of its own: a small
//! Windows folder that holds the program and all it saves. It cannot see the files of the user
//! or the spaces of other programs.
//!
//! windows/<space>/wine        what the program sees. Nothing in it is trusted
//! windows/<space>/about.json  the programs in it, out of their reach, like their icons

use crate::apps::{self, Work};
use crate::exe::Exe;
use crate::files::{full_path, home, names};
use crate::run::{run, Answer};
use crate::safe;
use crate::shortcut::{split_arguments, Shortcut};
use crate::traces;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

mod given;
mod portable;
pub use given::{open, ENTRY};

const WINE: &str = "org.winehq.Wine";
/// This branch runs 32-bit programs without a second set of 32-bit libraries and drivers.
const BRANCH: &str = "stable-26.08";
const RUNTIME: &str = "runtime/org.freedesktop.Platform/x86_64/26.08";
/// Where the file that the user opened is kept inside its space.
const APP: &str = "App";
/// The same for an installer that comes into a space with a program. "App" can hold files of a person.
const SETUP: &str = "Setup";
/// What a new space takes, about.
pub const SPACE_SIZE: u64 = 400_000_000;

const START_MENU: &str = "Microsoft/Windows/Start Menu";
const PROGRAMS: [&str; 2] = ["Program Files", "Program Files (x86)"];

static NEWS: Mutex<Option<Sender<Value>>> = Mutex::new(None);
static RECORDS: Mutex<()> = Mutex::new(());

/// Passes on what happens to Windows programs, also long after the page asked for something.
pub fn listen(mut on_news: impl FnMut(Value)) {
    let (sender, news) = channel();
    *NEWS.lock().unwrap() = Some(sender);
    given::resume();
    news.into_iter().for_each(|value| on_news(value));
}

fn tell(value: Value) {
    if let Some(sender) = NEWS.lock().unwrap().as_ref() {
        let _ = sender.send(value);
    }
}

/* ---------- Wine itself ---------- */

fn is_installed() -> bool {
    traces::flatpaks().join("app").join(WINE).join("x86_64").join(BRANCH).join("active").exists()
}

/// Bytes to download, and bytes on the disk after that. Other apps may have brought a part.
fn sizes() -> (u64, u64) {
    let has_runtime = traces::flatpaks().join(RUNTIME).join("active").exists();
    if has_runtime { (350_000_000, 1_000_000_000) } else { (1_000_000_000, 2_700_000_000) }
}

pub fn status() -> Answer<Value> {
    let (download, disk) = sizes();
    let installed = is_installed();
    let about = if installed {
        run("flatpak", &["info", "--user", WINE, BRANCH], 20).unwrap_or_default()
    } else {
        String::new()
    };
    let version = about.lines().find_map(|line| line.trim().strip_prefix("Version:")).map(str::trim);
    Ok(json!({ "installed": installed, "version": version, "download": download, "disk": disk }))
}

pub fn setup(tell: impl FnMut(Value)) -> Answer<Value> {
    if !is_installed() {
        let (_, disk) = sizes();
        if apps::room() < disk {
            return Err(format!("Windows support requires {:.1} GB of free space", disk as f64 / 1e9));
        }
        apps::add(WINE, &format!("app/{WINE}/x86_64/{BRANCH}"), tell)?;
    }
    // Our own starts give narrow rights each time. This is for starts from anywhere else.
    run("flatpak", &["override", "--user", "--nofilesystem=host:reset", WINE], 30)?;
    Ok(Value::Null)
}

/// How Wine is started for one space. `--sandbox` takes every right away, also the folder that
/// all programs of a Flatpak app share, and then only these are given.
fn arguments(wine: &str, folder: Option<&str>, program: &[String], rights: Rights) -> Vec<String> {
    let mut args: Vec<String> = ["run", "--user", "--sandbox", "--share=ipc"].map(Into::into).into();
    if rights.network {
        args.push("--share=network".into());
    }
    // Wine shows a window while it makes a space, and the shell already says the same.
    if program[0] != "wineboot" {
        args.push("--socket=x11".into());
    }
    if rights.sound {
        args.push("--socket=pulseaudio".into());
    }
    args.push("--device=dri".into());
    // Wine needs both: old 32-bit calls, and programs that write into the memory of their own
    // children, as every program made with Chromium does.
    args.extend(["--allow=multiarch", "--allow=devel"].map(Into::into));
    args.extend([
        format!("--branch={BRANCH}"),
        format!("--filesystem={wine}"),
        format!("--env=WINEPREFIX={wine}"),
        // Wine links "Documents" and other folders to the home folder. It gets one of its own.
        format!("--env=HOME={wine}/home"),
        "--env=WINEDEBUG=-all".into(),
        // It would add menu entries that nobody sees.
        "--env=WINEDLLOVERRIDES=winemenubuilder.exe=d".into(),
    ]);
    args.extend(folder.map(|folder| format!("--cwd={folder}")));
    args.push(WINE.into());
    args.extend_from_slice(program);
    args
}

/// What the user can take away from the programs of a space. They see no files in any case.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Rights {
    network: bool,
    /// Playing and the microphone are one and the same here.
    sound: bool,
}

impl Rights {
    /// Without a file nothing was taken away. With one that nobody can read, something was, and the
    /// program gets nothing until the user has chosen again.
    fn read(space: &Space) -> Self {
        fs::read(space.folder().join("rights.json")).map_or(Rights { network: true, sound: true }, |text| Rights::of(&text))
    }

    fn of(text: &[u8]) -> Self {
        let kept = serde_json::from_slice::<Value>(text).ok().filter(Value::is_object).unwrap_or_else(|| json!({ "network": false, "sound": false }));
        Rights { network: kept["network"] != false, sound: kept["sound"] != false }
    }

    fn view(self) -> Value {
        json!({ "network": self.network, "sound": self.sound })
    }
}

pub fn rights(id: &str) -> Answer<Value> {
    Ok(Rights::read(&Space::of(id)?).view())
}

/// Counts from the next start of the program on.
pub fn set_right(id: &str, right: &str, on: bool) -> Answer<()> {
    let space = Space::of(id)?;
    if !space.folder().is_dir() {
        return Err("This program is no longer installed".into());
    }
    let mut rights = Rights::read(&space);
    match right {
        "network" => rights.network = on,
        "sound" => rights.sound = on,
        _ => return Err("Unknown request".into()),
    }
    safe::write(&space.folder().join("rights.json"), rights.view().to_string().as_bytes(), 0o644).map_err(|error| error.to_string())
}

/* ---------- Spaces ---------- */

fn spaces() -> PathBuf {
    home().join(".local/share/universal-os/windows")
}

struct Space {
    name: String,
}

impl Space {
    fn new(name: &str) -> Answer<Self> {
        let good = |letter: u8| letter.is_ascii_lowercase() || letter.is_ascii_digit() || letter == b'-';
        if name.is_empty() || name.len() > 40 || name.starts_with('-') || !name.bytes().all(good) {
            return Err("This is not a Windows program".into());
        }
        Ok(Space { name: name.into() })
    }

    /// Finds the space of a program: "win-npp", or "win-office.2" for the second one in a space.
    fn of(id: &str) -> Answer<Self> {
        let name = id.strip_prefix("win-").unwrap_or_default();
        let (name, count) = name.split_once('.').unwrap_or((name, "2"));
        if count.is_empty() || count.len() > 3 || !count.bytes().all(|letter| letter.is_ascii_digit()) {
            return Err("This is not a Windows program".into());
        }
        Space::new(name)
    }

    /// A new name for the space of a file, such as "npp-8-6-installer".
    fn free(file: &str) -> Self {
        let base = file.rsplit_once('.').map_or(file, |(base, _)| base).to_ascii_lowercase();
        let words = base.split(|letter: char| !letter.is_ascii_alphanumeric()).filter(|word| !word.is_empty());
        let mut name = words.collect::<Vec<_>>().join("-");
        name.truncate(30);
        let name = match name.trim_end_matches('-') {
            "" => "program",
            name => name,
        };
        let names = std::iter::once(name.to_owned()).chain((2..).map(|count| format!("{name}-{count}")));
        let is_free = |name: &String| spaces().join(name).symlink_metadata().is_err();
        Space { name: names.into_iter().find(is_free).unwrap() }
    }

    fn folder(&self) -> PathBuf {
        spaces().join(&self.name)
    }

    fn wine(&self) -> PathBuf {
        self.folder().join("wine")
    }

    fn drive(&self) -> Option<Drive> {
        Drive::open(&self.wine())
    }

    fn start(&self, folder: Option<&Path>, program: &[String]) -> Answer<Child> {
        let folder = folder.map(|folder| self.wine().join("drive_c").join(folder));
        let mut command = Command::new("flatpak");
        command
            .args(arguments(&self.wine().to_string_lossy(), folder.as_deref().and_then(Path::to_str), program, Rights::read(self)))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // A session of its own, so the program does not end together with the shell.
        unsafe {
            command.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        command.spawn().map_err(|error| format!("Wine did not start: {error}"))
    }

    /// Everything that runs in this space, found by the folder that Wine was told to use.
    fn processes(&self) -> Vec<i32> {
        let mark = [b"WINEPREFIX=", self.wine().as_os_str().as_bytes()].concat();
        let ids = fs::read_dir("/proc").into_iter().flatten().flatten();
        ids.filter_map(|entry| entry.file_name().to_str()?.parse().ok())
            .filter(|id| fs::read(format!("/proc/{id}/environ")).is_ok_and(|all| all.split(|byte| *byte == 0).any(|part| part == mark)))
            .collect()
    }

    fn is_running(&self) -> bool {
        !self.processes().is_empty()
    }

    /// What somebody saved in this space, also beside a program that needs no installer.
    fn documents(&self, drive: &Drive) -> Answer<Vec<(PathBuf, u64)>> {
        let all = drive.documents().and_then(|mut all| {
            all.extend(portable::added(&self.folder(), drive)?);
            Ok(all)
        });
        all.map_err(|error| format!("Its documents could not be read: {error}"))
    }

    /// Wine goes on for some seconds after its last program.
    fn wait_until_quiet(&self, seconds: u64) -> bool {
        let end = Instant::now() + Duration::from_secs(seconds);
        while self.is_running() {
            if Instant::now() > end {
                return false;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        true
    }

    fn stop(&self) -> bool {
        for _ in 0..10 {
            for id in self.processes() {
                unsafe { libc::kill(id, libc::SIGKILL) };
            }
            if self.wait_until_quiet(1) {
                return true;
            }
        }
        false
    }

    /// Makes the small Windows folder. Nothing but Wine itself has run in it when this ends.
    fn prepare(&self) -> Answer<()> {
        let wine = self.wine();
        fs::create_dir_all(wine.join("home")).map_err(|error| error.to_string())?;
        let mut child = self.start(None, &["wineboot".into(), "--init".into()])?;
        let end = Instant::now() + Duration::from_secs(1800);
        while matches!(child.try_wait(), Ok(None)) {
            if Instant::now() > end {
                self.stop();
                let _ = child.kill();
                let _ = child.wait();
                return Err("Wine took too long to start".into());
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        if !self.wait_until_quiet(60) {
            self.stop();
        }
        if !wine.join("drive_c/windows").is_dir() {
            return Err("Wine could not create a space for this program".into());
        }
        cut_links(&wine).map_err(|error| error.to_string())
    }

    fn delete(&self) -> Answer<()> {
        if !self.stop() {
            return Err("This program could not be stopped".into());
        }
        // Without its list a space counts as unfinished, so half of one never comes back.
        let _ = fs::remove_file(self.folder().join("about.json"));
        match fs::remove_dir_all(self.folder()) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        }
    }
}

/// Wine shows the whole sandbox as drive Z. What a program saves there would be lost, so only
/// drive C stays. Links from the user's folders to other places become real folders.
fn cut_links(wine: &Path) -> std::io::Result<()> {
    for drive in fs::read_dir(wine.join("dosdevices"))?.flatten() {
        if drive.file_name() != "c:" {
            fs::remove_file(drive.path())?;
        }
    }
    let mut folders = vec![(wine.join("drive_c/users"), 0)];
    while let Some((folder, depth)) = folders.pop() {
        for entry in fs::read_dir(folder)?.flatten() {
            let kind = entry.file_type()?;
            if kind.is_symlink() {
                fs::remove_file(entry.path())?;
                fs::create_dir(entry.path())?;
            } else if kind.is_dir() && depth < 5 {
                folders.push((entry.path(), depth + 1));
            }
        }
    }
    Ok(())
}

/* ---------- Reading what a program left in its space ---------- */

/// Drive C of a space. Links are never followed, because a program could lead us out with them.
struct Drive {
    root: File,
}

impl Drive {
    /// The program can replace everything inside the folder of Wine, but not that folder itself.
    fn open(wine: &Path) -> Option<Self> {
        let wine = Drive { root: File::open(wine).ok()? };
        Some(Drive { root: wine.at(Path::new("drive_c"))? })
    }

    fn at(&self, path: &Path) -> Option<File> {
        const NO_MAGIC_LINKS: u64 = 0x02;
        const NO_LINKS: u64 = 0x04;
        const BENEATH: u64 = 0x08;
        let path = if path.as_os_str().is_empty() { Path::new(".") } else { path };
        let name = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        // Without waiting, or a pipe with the name of a program would stop us.
        let flags = (libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NONBLOCK) as u64;
        let how: [u64; 3] = [flags, 0, NO_MAGIC_LINKS | NO_LINKS | BENEATH];
        let size = std::mem::size_of_val(&how);
        let file = unsafe { libc::syscall(libc::SYS_openat2, self.root.as_raw_fd(), name.as_ptr(), how.as_ptr(), size) };
        (file >= 0).then(|| unsafe { File::from_raw_fd(file as i32) })
    }

    fn file(&self, path: &Path) -> Option<File> {
        self.at(path).filter(|file| file.metadata().is_ok_and(|about| about.is_file()))
    }

    fn delete(&self, path: &Path) {
        let folder = path.parent().and_then(|folder| self.at(folder));
        let name = path.file_name().and_then(|name| std::ffi::CString::new(name.as_bytes()).ok());
        if let (Some(folder), Some(name)) = (folder, name) {
            unsafe { libc::unlinkat(folder.as_raw_fd(), name.as_ptr(), 0) };
        }
    }

    /// Goes in through the open folder, so a link in its place cannot lead the deletion away.
    fn delete_folder(&self, name: &str) {
        let _ = fs::remove_dir_all(format!("/proc/self/fd/{}/{name}", self.root.as_raw_fd()));
    }

    /// Names in a folder, and whether each is a folder too.
    fn list(&self, path: &Path) -> Vec<(String, bool)> {
        let Some(folder) = self.at(path) else { return Vec::new() };
        let entries = fs::read_dir(format!("/proc/self/fd/{}", folder.as_raw_fd())).into_iter().flatten().flatten();
        let mut names: Vec<(String, bool)> = entries
            .take(20_000)
            .filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.file_type().ok()?)))
            .filter(|(_, kind)| !kind.is_symlink())
            .map(|(name, kind)| (name, kind.is_dir()))
            .collect();
        names.sort();
        names
    }

    /// Finds "C:\Program Files\x.exe". Windows does not care about capital letters.
    fn find(&self, path: &str) -> Option<PathBuf> {
        let rest = path.strip_prefix("C:").or_else(|| path.strip_prefix("c:"))?.strip_prefix(['\\', '/'])?;
        let mut found = PathBuf::new();
        for part in rest.split(['\\', '/']).filter(|part| !part.is_empty()) {
            if part == "." || part == ".." {
                return None;
            }
            let names = self.list(&found);
            let same = names.iter().find(|(name, _)| name == part);
            let small = part.to_lowercase();
            let (name, _) = same.or_else(|| names.iter().find(|(name, _)| name.to_lowercase() == small))?;
            found.push(name);
        }
        Some(found)
    }

    /// Files with this ending in a folder and below it.
    fn collect(&self, folder: &Path, end: &str, deepest: usize) -> Vec<PathBuf> {
        let mut found = Vec::new();
        let mut folders = vec![(folder.to_owned(), 0)];
        while let Some((folder, depth)) = folders.pop() {
            for (name, is_folder) in self.list(&folder) {
                let path = folder.join(&name);
                if is_folder && depth < deepest && folders.len() < 1000 {
                    folders.push((path, depth + 1));
                } else if !is_folder && name.to_lowercase().ends_with(end) && found.len() < 500 {
                    found.push(path);
                }
            }
        }
        found
    }

    fn users(&self) -> Vec<PathBuf> {
        let users = Path::new("users");
        self.list(users).into_iter().filter(|(_, is_folder)| *is_folder).map(|(name, _)| users.join(name)).collect()
    }

    fn shortcuts(&self) -> Vec<PathBuf> {
        let mut all = self.collect(&Path::new("ProgramData").join(START_MENU), ".lnk", 4);
        for user in self.users() {
            all.extend(self.collect(&user.join("AppData/Roaming").join(START_MENU), ".lnk", 4));
            all.extend(self.collect(&user.join("Desktop"), ".lnk", 0));
        }
        all
    }

    /// The folders of installed programs, to see later which of them are new.
    fn installed(&self) -> HashSet<PathBuf> {
        let mut parents: Vec<PathBuf> = PROGRAMS.iter().map(PathBuf::from).collect();
        parents.extend(self.users().iter().map(|user| user.join("AppData/Local/Programs")));
        parents.iter().flat_map(|parent| self.list(parent).into_iter().map(|(name, _)| parent.join(name))).collect()
    }
}

fn windows_path(path: &Path) -> String {
    format!("C:\\{}", path.to_string_lossy().replace('/', "\\"))
}

/* ---------- Programs ---------- */

#[derive(Debug, Clone, PartialEq)]
struct Program {
    id: String,
    name: String,
    exe: String,
    args: Vec<String>,
    folder: String,
}

impl Program {
    fn new(name: &str, exe: &Path) -> Self {
        let folder = windows_path(exe.parent().unwrap_or(Path::new("")));
        Program { id: String::new(), name: clean(name), exe: windows_path(exe), args: Vec::new(), folder }
    }

    fn is_inside(&self, folder: &Path) -> bool {
        let folder = format!("{}\\", windows_path(folder)).to_lowercase();
        self.exe.to_lowercase().starts_with(&folder)
    }

    fn read(value: &Value) -> Option<Self> {
        let text = |key: &str| value[key].as_str().map(str::to_owned);
        let args = value["args"].as_array()?.iter().filter_map(|arg| arg.as_str().map(str::to_owned)).collect();
        Some(Program { id: text("id")?, name: text("name")?, exe: text("exe")?, folder: text("folder")?, args })
    }

    fn write(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "exe": self.exe, "args": self.args, "folder": self.folder })
    }

    fn exe_name(&self) -> String {
        self.exe.rsplit('\\').next().unwrap_or_default().to_lowercase()
    }
}

/// Names come from the program, so nothing in them may confuse the screen.
fn clean(name: &str) -> String {
    let hidden = |letter: &char| {
        letter.is_control() || matches!(letter, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    };
    let plain: String = name.chars().filter(|letter| !hidden(letter)).take(60).collect();
    match plain.trim() {
        "" => "Windows program".into(),
        name => name.into(),
    }
}

/// Uninstallers, help and links to websites are no programs of their own.
fn is_extra(name: &str, exe: &str) -> bool {
    let name = name.to_lowercase();
    let words = [
        "uninstall", "uninstaller", "uninst", "readme", "help", "manual", "license", "licence", "website", "homepage", "faq",
        "changelog", "documentation",
    ];
    let phrases = ["read me", "web site", "home page", "release notes", "what's new"];
    let stem = exe.rsplit(['\\', '/']).next().unwrap_or_default().to_lowercase();
    name.split(|letter: char| !letter.is_alphanumeric()).any(|word| words.contains(&word))
        || phrases.iter().any(|phrase| name.contains(phrase))
        || name.starts_with("remove ")
        || stem.starts_with("unins")
        || stem.contains("uninst")
}

/// The programs that shortcuts lead to, each of them once.
fn from_shortcuts(drive: &Drive) -> Vec<Program> {
    let mut found: Vec<Program> = Vec::new();
    for path in drive.shortcuts() {
        let mut bytes = Vec::new();
        let read = drive.file(&path).map(|file| file.take(65_536).read_to_end(&mut bytes));
        let Some(link) = read.and_then(|_| Shortcut::read(&bytes)) else { continue };
        let name = path.file_stem().unwrap_or_default().to_string_lossy();
        let Some(exe) = drive.find(&link.target) else { continue };
        let is_exe = exe.extension().is_some_and(|end| end.eq_ignore_ascii_case("exe"));
        let is_windows = exe.starts_with("windows") || exe.starts_with("Windows");
        if !is_exe || is_windows || is_extra(&name, &link.target) || drive.file(&exe).is_none() {
            continue;
        }
        let mut program = Program::new(&name, &exe);
        program.args = split_arguments(&link.arguments);
        if let Some(folder) = drive.find(&link.folder) {
            program.folder = windows_path(&folder);
        }
        // Some programs add a second shortcut with a special option. The plain one is enough.
        match found.iter_mut().find(|other| other.exe == program.exe) {
            Some(other) if program.args.len() < other.args.len() => *other = program,
            Some(_) => {}
            None => found.push(program),
        }
    }
    found.sort_by_key(|program| program.name.to_lowercase());
    found
}

/// For installers without shortcuts: the biggest program in each new folder.
fn from_folders(drive: &Drive, before: &HashSet<PathBuf>) -> Vec<Program> {
    let mut folders: Vec<PathBuf> = drive.installed().into_iter().filter(|folder| !before.contains(folder)).collect();
    folders.sort();
    folders.iter().filter_map(|folder| largest(drive, folder)).collect()
}

/// The biggest program in a folder, which is most likely the one that people open.
fn largest(drive: &Drive, folder: &Path) -> Option<Program> {
    let exes = drive.collect(folder, ".exe", 3).into_iter().filter(|exe| {
        let name = exe.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
        !is_extra("", &exe.to_string_lossy()) && !["setup", "update", "crash", "helper"].iter().any(|word| name.contains(word))
    });
    let size = |exe: &PathBuf| drive.file(exe).and_then(|file| file.metadata().ok()).map_or(0, |about| about.len());
    let exe = exes.max_by_key(size)?;
    let name = drive.file(&exe).and_then(|file| Exe::new(file).name());
    Some(Program::new(&name.unwrap_or_else(|| folder.file_name().unwrap_or_default().to_string_lossy().into()), &exe))
}

fn read_programs(space: &Space) -> Vec<Program> {
    let about = fs::read(space.folder().join("about.json")).unwrap_or_default();
    let about: Value = serde_json::from_slice(&about).unwrap_or_default();
    about["programs"].as_array().into_iter().flatten().filter_map(Program::read).collect()
}

/// Gives every program a number that it keeps, also when others come and go.
fn number(space: &str, old: &[Program], found: Vec<Program>) -> Vec<Program> {
    let mut used: HashSet<String> = HashSet::new();
    let mut programs = found;
    for program in &mut programs {
        if let Some(same) = old.iter().find(|other| other.exe == program.exe) {
            program.id = same.id.clone();
            used.insert(same.id.clone());
        }
    }
    let mut ids = std::iter::once(format!("win-{space}")).chain((2..).map(|count| format!("win-{space}.{count}")));
    for program in programs.iter_mut().filter(|program| program.id.is_empty()) {
        program.id = ids.find(|id| !used.contains(id)).unwrap();
    }
    programs
}

/// Keeps the programs of a space, with their icons.
fn save(space: &Space, found: Vec<Program>) -> Answer<Vec<Program>> {
    let _one = RECORDS.lock().unwrap();
    let old = read_programs(space);
    let programs = number(&space.name, &old, found);
    if programs == old {
        return Ok(old);
    }
    if let Some(drive) = space.drive() {
        for program in &programs {
            let icon = drive.find(&program.exe).and_then(|exe| drive.file(&exe)).and_then(|file| Exe::new(file).icon());
            for end in ["png", "ico"] {
                let _ = fs::remove_file(space.folder().join(format!("{}.{end}", program.id)));
            }
            if let Some((end, bytes)) = icon {
                let _ = fs::write(space.folder().join(format!("{}.{end}", program.id)), bytes);
            }
        }
    }
    let about = json!({ "programs": programs.iter().map(Program::write).collect::<Vec<_>>() });
    crate::safe::write(&space.folder().join("about.json"), about.to_string().as_bytes(), 0o644).map_err(|error| error.to_string())?;
    Ok(programs)
}

fn describe(space: &Space, programs: &[Program]) -> Vec<Value> {
    let icon = |id: &str| ["png", "ico"].iter().map(|end| space.folder().join(format!("{id}.{end}"))).find(|file| file.exists());
    let from: Value = serde_json::from_slice(&fs::read(space.folder().join("from.json")).unwrap_or_default()).unwrap_or_default();
    let about = |program: &Program| {
        let others: Vec<&str> = programs.iter().filter(|other| other.id != program.id).map(|other| &*other.name).collect();
        json!({
            "id": program.id, "name": program.name, "window": program.exe_name(), "icon": icon(&program.id), "with": others, "from": from["id"],
        })
    };
    programs.iter().map(about).collect()
}

pub fn list() -> Answer<Value> {
    given::note();
    let names = fs::read_dir(spaces()).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok());
    let known = names.filter_map(|name| Space::new(&name).ok());
    let mut all: Vec<Value> = known.flat_map(|space| describe(&space, &read_programs(&space))).collect();
    all.sort_by_key(|program| program["name"].as_str().unwrap_or_default().to_lowercase());
    Ok(all.into())
}

/// Size, version and place in the catalogue for the first program of each space. The others in it
/// share all of that.
pub fn details() -> Value {
    let mut all = serde_json::Map::new();
    for space in used_spaces() {
        let from: Value = serde_json::from_slice(&fs::read(space.folder().join("from.json")).unwrap_or_default()).unwrap_or_default();
        let size = traces::size(&space.folder());
        for program in read_programs(&space) {
            all.insert(program.id, json!({ "size": size, "version": from["version"], "from": from["id"] }));
        }
    }
    all.into()
}

/* ---------- Starting ---------- */

/// Looks for a program that ends at once. Everything else is left alone.
fn failed_at_once(child: &mut Child) -> bool {
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        if let Ok(Some(status)) = child.try_wait() {
            return !status.success();
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

/// Waits in the background until a program ends, and looks what it added to its space.
fn follow(space: Space, mut child: Child) {
    std::thread::spawn(move || {
        let _ = child.wait();
        while space.is_running() {
            std::thread::sleep(Duration::from_secs(3));
        }
        let old = read_programs(&space);
        let found = space.drive().map(|drive| from_shortcuts(&drive)).unwrap_or_default();
        if old.is_empty() || found.is_empty() {
            return;
        }
        // An installer that did not look like one has done its work now.
        let kept = old.iter().filter(|program| !program.exe.starts_with(&format!("C:\\{APP}\\")));
        let missing: Vec<Program> = kept.filter(|program| found.iter().all(|other| other.exe != program.exe)).cloned().collect();
        let missing = missing.into_iter().filter(|program| space.drive().is_some_and(|drive| drive.find(&program.exe).is_some()));
        let all: Vec<Program> = missing.chain(found.iter().cloned()).collect();
        if save(&space, all).is_ok_and(|now| now != old) {
            tell(json!({ "changed": true }));
        }
    });
}

pub fn launch(id: &str) -> Answer<Value> {
    launch_with(id, None)
}

/// Starts a program, with a file if there is one: "C:\users\me\Documents\Plan.txt".
fn launch_with(id: &str, file: Option<String>) -> Answer<Value> {
    let space = Space::of(id)?;
    if !is_installed() {
        return Err("Windows support is not installed. Open the installer of a Windows program to install it".into());
    }
    let programs = read_programs(&space);
    let program = programs.iter().find(|program| program.id == id).ok_or("This program is no longer installed")?;
    let _work = Work::begin(&format!("win-{}", space.name))?;
    // Two copies of Wine in one space would destroy its settings.
    if !space.wait_until_quiet(6) {
        return Ok(json!({ "running": true }));
    }
    let drive = space.drive().ok_or("The space of this program is damaged")?;
    drive.find(&program.exe).ok_or("The program is no longer in its space. Remove it and install it again")?;
    let command: Vec<String> = std::iter::once(program.exe.clone()).chain(program.args.iter().cloned()).chain(file).collect();
    let mut child = space.start(drive.find(&program.folder).as_deref(), &command)?;
    if failed_at_once(&mut child) {
        return Err("The program closed immediately after it started. Wine cannot run every Windows program".into());
    }
    follow(space, child);
    Ok(Value::Null)
}

/// Ends everything in the space of a program, for one that hangs or works on without a window.
pub fn stop(id: &str) -> Answer<Value> {
    if Space::of(id)?.stop() { Ok(Value::Null) } else { Err("This program could not be stopped".into()) }
}

/* ---------- Removing ---------- */

/// Folders of a Windows user that hold what people save, and not what programs need.
const SAVED: [&str; 7] = ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Saved Games", "Videos"];
/// Temporary files, in the folder of a user and in the one of Windows.
const TEMP: [&str; 2] = ["AppData/Local/Temp", "windows/temp"];

impl Drive {
    /// Every file below a folder, with its size. Fails when a part cannot be read, because then a
    /// document could be missing in the answer.
    fn files(&self, folder: &Path) -> std::io::Result<Vec<(PathBuf, u64)>> {
        let mut found = Vec::new();
        let mut folders = vec![folder.to_owned()];
        while let Some(folder) = folders.pop() {
            let open = self.at(&folder).ok_or(std::io::ErrorKind::PermissionDenied)?;
            for entry in fs::read_dir(format!("/proc/self/fd/{}", open.as_raw_fd()))? {
                let entry = entry?;
                let (path, kind) = (folder.join(entry.file_name()), entry.file_type()?);
                if kind.is_dir() {
                    folders.push(path);
                } else if kind.is_file() {
                    found.push((path, entry.metadata()?.len()));
                }
            }
        }
        Ok(found)
    }

    /// What the user saved with the programs of this space. Shortcuts and the notes of Windows
    /// about its folders are left out.
    fn documents(&self) -> std::io::Result<Vec<(PathBuf, u64)>> {
        let mut all = Vec::new();
        for user in self.users() {
            for (name, _) in self.list(&user).into_iter().filter(|(name, is_folder)| *is_folder && SAVED.contains(&&**name)) {
                all.extend(self.files(&user.join(name))?);
            }
        }
        all.retain(|(path, _)| {
            let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
            !name.ends_with(".lnk") && name != "desktop.ini"
        });
        all.sort();
        Ok(all)
    }

    /// Moves a file out of the space, or copies it where that is not possible.
    fn move_out(&self, path: &Path, to: &Path) -> std::io::Result<()> {
        let mut file = self.file(path).ok_or(std::io::ErrorKind::NotFound)?;
        let folder = path.parent().and_then(|folder| self.at(folder)).ok_or(std::io::ErrorKind::NotFound)?;
        let name = std::ffi::CString::new(path.file_name().unwrap_or_default().as_bytes())?;
        let target = std::ffi::CString::new(to.as_os_str().as_bytes())?;
        if unsafe { libc::renameat(folder.as_raw_fd(), name.as_ptr(), libc::AT_FDCWD, target.as_ptr()) } == 0 {
            return Ok(());
        }
        let mut new = File::create_new(to)?;
        std::io::copy(&mut file, &mut new)?;
        // The space is deleted after this.
        new.sync_all()
    }

    /// Puts a copy of a file of the user into the space, in the place of an older one. A program that
    /// was here before could have left links on the way or in its place. None of them is followed.
    fn put_in(&self, from: &Path, path: &Path) -> std::io::Result<()> {
        self.write_in(&mut File::open(from)?, path)
    }

    /// The folder for a file, with all the ones above it.
    fn folder_for(&self, path: &Path) -> std::io::Result<File> {
        let damaged = || std::io::Error::other("The space of this program is damaged");
        let mut folder = PathBuf::new();
        for part in path.parent().unwrap_or(Path::new("")) {
            let above = self.at(&folder).ok_or_else(damaged)?;
            let name = std::ffi::CString::new(part.as_bytes())?;
            unsafe { libc::mkdirat(above.as_raw_fd(), name.as_ptr(), 0o755) };
            folder.push(part);
        }
        self.at(&folder).ok_or_else(damaged)
    }

    /// The same for something that is not in a file yet.
    fn write_in(&self, from: &mut impl std::io::Read, path: &Path) -> std::io::Result<()> {
        self.folder_for(path)?;
        self.delete(path);
        std::io::copy(from, &mut self.create(path)?).map(drop)
    }
}

/// Puts the documents of a space into a folder. "users/a/Documents/x.txt" becomes
/// "Documents/x.txt" there, and a second file with the same name gets a number.
fn keep_documents(drive: &Drive, documents: &[(PathBuf, u64)], folder: &Path) -> std::io::Result<()> {
    for (path, _) in documents {
        // Of "users/name/Documents/x.txt" only the end, of "App/x.txt" all.
        let place = folder.join(path.iter().skip(if path.starts_with(APP) { 0 } else { 2 }).collect::<PathBuf>());
        let parent = place.parent().unwrap_or(folder);
        fs::create_dir_all(parent)?;
        let name = place.file_name().unwrap_or_default().to_string_lossy();
        let free = names(&name).map(|name| parent.join(name)).find(|path| path.symlink_metadata().is_err());
        drive.move_out(path, &free.unwrap_or(place.clone()))?;
    }
    Ok(())
}

/// The same for all documents of a space, in a new folder with this name. Returns it if there are any.
fn keep_all(drive: &Drive, documents: &[(PathBuf, u64)], name: &str, parent: &Path) -> Answer<Option<PathBuf>> {
    if documents.is_empty() {
        return Ok(None);
    }
    let name = name.replace('/', " ");
    let name = match name.trim_start_matches(['.', ' ']) {
        "" => "Windows program",
        name => name,
    };
    let free = names(name).find(|name| parent.join(name).symlink_metadata().is_err());
    let folder = parent.join(free.unwrap_or_default());
    keep_documents(drive, documents, &folder).map_err(|error| format!("Its documents could not be moved: {error}"))?;
    Ok(Some(folder))
}

/// Deletes the space of a program that was not installed. It can have been no installer but a program
/// with such a name, and somebody has worked with it. What was saved there moves to Documents first.
/// When that is not possible, the space stays until the next time.
fn give_up(space: &Space, reason: String) -> String {
    if !space.stop() {
        return reason;
    }
    // What moves here from Windows is a copy.
    let has_own = !space.name.starts_with("moved-");
    let kept = match space.drive().filter(|_| has_own).map(|drive| keep_all(&drive, &space.documents(&drive)?, &space.name, &home().join("Documents"))) {
        Some(Err(problem)) => {
            eprintln!("The space {} stays: {problem}", space.name);
            return reason;
        }
        Some(Ok(kept)) => kept,
        None => None,
    };
    let _ = space.delete();
    match kept {
        Some(folder) => format!("{reason}. What was saved with it is now in {}", folder.strip_prefix(home()).unwrap_or(&folder).display()),
        None => reason,
    }
}

/// Spaces that hold programs, and not only what is left of one.
fn used_spaces() -> Vec<Space> {
    let names = fs::read_dir(spaces()).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok());
    names.filter_map(|name| Space::new(&name).ok()).filter(|space| !read_programs(space).is_empty()).collect()
}

/// What leaves with a program, in bytes: its space, and in it the documents of the user. For the
/// last program of all, `support` is what Wine takes, because nothing needs it then.
pub fn weigh(id: &str) -> Answer<Value> {
    let space = Space::of(id)?;
    let documents = space.drive().and_then(|drive| space.documents(&drive).ok()).unwrap_or_default();
    let data: u64 = documents.iter().map(|(_, size)| size).sum();
    let is_last = used_spaces().iter().all(|other| other.name == space.name);
    let support = if is_last && is_installed() { apps::weigh(WINE)? } else { Value::Null };
    let support = support["app"].as_u64().unwrap_or(0) + support["parts"].as_u64().unwrap_or(0);
    let all = traces::size(&space.folder());
    Ok(json!({ "app": all.saturating_sub(data), "data": data, "files": documents.len(), "parts": 0, "support": support }))
}

/// Removes a program with its whole space. With `keep`, the documents in it move to a folder in
/// Documents first, and when that fails nothing is removed. With `support`, Wine leaves too when
/// no other program needs it.
pub fn remove(id: &str, keep: bool, support: bool) -> Answer<Value> {
    let space = Space::of(id)?;
    let _work = Work::begin(&format!("win-{}", space.name))?;
    let before = apps::room();
    let mut kept = Value::Null;
    // Nothing may change in the space while its documents leave.
    if !space.stop() {
        return Err("This program could not be stopped".into());
    }
    given::finish(&space)?;
    if keep {
        let drive = space.drive().ok_or("The space of this program is damaged, so its documents cannot be moved")?;
        let programs = read_programs(&space);
        let name = programs.iter().find(|program| program.id == id).map_or(&*space.name, |program| &*program.name);
        if let Some(folder) = keep_all(&drive, &space.documents(&drive)?, name, &home().join("Documents"))? {
            kept = folder.strip_prefix(home()).unwrap_or(&folder).to_string_lossy().into();
        }
    }
    space.delete()?;
    let mut problem = Value::Null;
    if support && is_installed() && used_spaces().is_empty() {
        if let Err(reason) = apps::remove(WINE, false) {
            problem = format!("The program was removed, but Windows support stayed. {reason}").into();
        }
    }
    Ok(json!({ "freed": apps::room().saturating_sub(before), "kept": kept, "problem": problem }))
}

/// Bytes of temporary files in spaces where nothing runs. With `delete` they are gone after it.
pub fn temporary(delete: bool) -> u64 {
    let mut all = 0;
    for space in used_spaces() {
        let Ok(_work) = Work::begin(&format!("win-{}", space.name)) else { continue };
        let Some(drive) = space.drive().filter(|_| !space.is_running()) else { continue };
        let places = drive.users().into_iter().map(|user| user.join(TEMP[0])).chain([PathBuf::from(TEMP[1])]);
        for (path, size) in places.filter_map(|place| drive.files(&place).ok()).flatten() {
            all += size;
            if delete {
                drive.delete(&path);
            }
        }
    }
    all
}

/* ---------- Installing ---------- */

/// Installers say what they were made with. Without such a sign, a file is a program itself.
fn is_installer(name: &str, file: File) -> bool {
    let name = name.to_lowercase();
    if name.ends_with(".msi") || name.contains("setup") || name.contains("install") {
        return true;
    }
    let mut start = Vec::new();
    let _ = file.take(4_000_000).read_to_end(&mut start);
    let signs: [&[u8]; 6] = [b"Nullsoft Install", b"NullsoftInst", b"Inno Setup", b"InstallShield", b".wixburn", b"Advanced Installer"];
    signs.iter().any(|sign| start.windows(sign.len()).any(|part| part == *sign))
}

/// A name that Wine and Flatpak take without questions.
fn plain_name(name: &str) -> String {
    let (base, end) = name.rsplit_once('.').unwrap_or((name, "exe"));
    let good = |letter: char| if letter.is_ascii_alphanumeric() || "._ ()+-".contains(letter) { letter } else { '_' };
    let base: String = base.chars().map(good).take(80).collect();
    let base = base.trim_matches([' ', '.', '-']);
    format!("{}.{}", if base.is_empty() { "program" } else { base }, end.to_ascii_lowercase())
}

/// The files next to a program: how many, and their size. A program that was unpacked into a
/// folder of its own often needs them. Folders like Downloads belong to the user instead.
struct Beside {
    files: usize,
    size: u64,
}

const MOST_FILES: usize = 20_000;

fn beside(full: &Path) -> Option<Beside> {
    let folder = full.parent()?;
    let home = home().canonicalize().ok()?;
    let shared = folder == home || folder.parent() == Some(&home);
    let mut all = Beside { files: 0, size: 0 };
    if shared || !walk(folder, 0, &mut |path, about| {
        if path != full {
            all.files += 1;
            all.size += about.len();
        }
        all.files <= MOST_FILES
    }) {
        return None;
    }
    (all.files > 0).then_some(all)
}

/// Calls `each` for every file below a folder, until it says no. Links are left out.
fn walk(folder: &Path, depth: usize, each: &mut impl FnMut(&Path, &fs::Metadata) -> bool) -> bool {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let Ok(about) = entry.path().symlink_metadata() else { continue };
        let goes_on = match about.file_type() {
            kind if kind.is_dir() => depth < 20 && walk(&entry.path(), depth + 1, each),
            kind if kind.is_file() => each(&entry.path(), &about),
            _ => true,
        };
        if !goes_on {
            return false;
        }
    }
    true
}

/// What the page tells the user before a file is opened.
pub fn look(path: &str) -> Answer<Value> {
    let full = PathBuf::from(full_path(path)?);
    let folder = full.parent().and_then(Path::file_name).and_then(|name| name.to_str());
    Ok(beside(&full).map_or(Value::Null, |all| json!({ "folder": folder, "files": all.files, "size": all.size })))
}

/// Copies the files next to a program into its space. Nothing of Wine runs at this time.
fn copy_beside(full: &Path, drive: &Drive, to: &Path) -> std::io::Result<()> {
    let from = full.parent().unwrap_or(full);
    let mut result = Ok(());
    walk(from, 0, &mut |path, _| {
        if let Some(place) = path.strip_prefix(from).ok().filter(|_| path != full) {
            result = drive.put_in(path, &to.join(place));
        }
        result.is_ok()
    });
    result
}

fn is_unfinished(folder: &Path) -> bool {
    !folder.join("about.json").exists() && !folder.join(WAITS).exists()
}

/// Spaces that were never finished, for example because the computer was turned off.
fn forget_unfinished() {
    for entry in fs::read_dir(spaces()).into_iter().flatten().flatten() {
        let space = entry.file_name().to_str().and_then(|name| Space::new(name).ok());
        if let Some(space) = space.filter(|space| is_unfinished(&space.folder()) && !space.is_running()) {
            give_up(&space, String::new());
        }
    }
}

/// Runs an installer, or a program that needs none, in a new space. `whole` also brings the
/// files next to it.
pub fn run_file(path: &str, whole: bool) -> Answer<Value> {
    let full = PathBuf::from(full_path(path)?);
    let name = full.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_owned();
    let small = name.to_ascii_lowercase();
    if !full.is_file() || !(small.ends_with(".exe") || small.ends_with(".msi")) {
        return Err("This is not a Windows program".into());
    }
    if !is_installed() {
        return Err("Windows support is not installed yet".into());
    }
    let _one = Work::begin("wine-run").map_err(|_| "Another Windows program is being installed. First finish that one")?;
    forget_unfinished();
    let more = if whole { beside(&full) } else { None };
    let size = full.metadata().map_err(|error| error.to_string())?.len() + more.as_ref().map_or(0, |more| more.size);
    if apps::room() < SPACE_SIZE + size.saturating_mul(2) {
        return Err("There is not enough free space. Every Windows program requires about 400 MB for its own space".into());
    }
    let space = Space::free(&name);
    install(&space, &full, &name, more.is_some(), None).map_err(|reason| {
        let reason = give_up(&space, reason);
        tell(json!({ "changed": true }));
        reason
    })
}

/// A program from a catalogue, already loaded and checked, that installs without questions.
pub struct Loaded {
    pub file: PathBuf,
    pub name: String,
    /// Such as "/S", as its maker says it.
    pub args: String,
    /// The file is the program itself.
    pub is_portable: bool,
    /// It needs the other files in its folder.
    pub whole: bool,
    /// Its id and version in the catalogue, to find newer ones later.
    pub from: Value,
}

/// How long an installer may take that asks nothing. One that shows a question anyway hangs.
const QUIET: Duration = Duration::from_secs(20 * 60);

/// Installs a program without questions, in a new space or over the older one in the space of `id`.
pub fn install_loaded(program: &Loaded, id: &str) -> Answer<Value> {
    if !is_installed() {
        return Err("Windows support is not installed yet".into());
    }
    let _one = Work::begin("wine-run").map_err(|_| "Another Windows program is being installed. First finish that one")?;
    forget_unfinished();
    let is_new = id.is_empty();
    let space = if is_new { Space::free(&format!("{}.exe", program.name)) } else { Space::of(id)? };
    let _space = Work::begin(&format!("win-{}", space.name))?;
    if !is_new && !space.wait_until_quiet(3) {
        return Err("This program is open. First quit it".into());
    }
    let name = program.file.file_name().and_then(|name| name.to_str()).unwrap_or("setup.exe");
    let done = install(&space, &program.file, name, program.whole, Some(program)).map_err(|reason| {
        if !is_new {
            return reason;
        }
        let reason = give_up(&space, reason);
        tell(json!({ "changed": true }));
        reason
    });
    if done.is_ok() {
        let _ = traces::replace(&space.folder().join("from.json"), &program.from.to_string());
        tell(json!({ "changed": true }));
    }
    done
}

/// What a program that moves here from Windows brings along.
pub struct Brought {
    /// Its folders on drive C, such as "Program Files/Editor".
    pub folders: Vec<PathBuf>,
    /// Its part of the registry, as a file for regedit.
    pub registry: Option<Vec<u8>>,
    /// More of it comes later, so it is no program yet.
    pub waits: bool,
}

/// Beside `about.json` and as long as that is not there: a part of this program is still on another
/// drive, so the space stays although it is not finished.
const WAITS: &str = "waits";

/// The space of a program that moved here. Names in Windows can be longer than the name of a space.
fn moved(id: &str) -> Answer<Space> {
    if id.len() <= 34 || !id.is_ascii() {
        return Space::new(&format!("moved-{id}"));
    }
    let sum = ring::digest::digest(&ring::digest::SHA256, id.as_bytes());
    Space::new(&format!("moved-{}-{}", &id[..24], crate::sealed::hex(&sum.as_ref()[..4])))
}

/// Gives a program that comes from another computer a space of its own. `fill` puts its files on drive
/// C, for the user of that name. Called again after a power cut, it goes on. Returns its id, or nothing
/// when more of it comes later.
pub fn adopt(id: &str, name: &str, fill: impl FnOnce(&Path, &str) -> Answer<Brought>) -> Answer<Option<String>> {
    let space = moved(id)?;
    let first = |programs: &[Program]| programs.first().map(|program| program.id.clone());
    if let Some(done) = first(&read_programs(&space)) {
        return Ok(Some(done));
    }
    let _one = Work::begin("wine-run").map_err(|_| "Another Windows program is being installed. First finish that one")?;
    let _space = Work::begin(&format!("win-{}", space.name))?;
    if !space.wine().join("drive_c/windows").is_dir() {
        if apps::room() < SPACE_SIZE {
            return Err("There is not enough free space".into());
        }
        space.prepare()?;
    }
    if !space.wait_until_quiet(60) {
        space.stop();
    }
    let drive = space.drive().ok_or("Wine could not make a space for this program")?;
    let brought = fill(&space.wine().join("drive_c"), &person(&drive).ok_or("Wine could not make a space for this program")?)?;
    if let Some(registry) = &brought.registry {
        import(&space, &drive, registry)?;
    }
    if brought.waits {
        return crate::safe::write(&space.folder().join(WAITS), b"", 0o644).map(|()| None).map_err(|error| error.to_string());
    }
    let mut found: Vec<Program> = brought.folders.iter().filter_map(|folder| largest(&drive, folder)).collect();
    // The name that the person knew it by in Windows.
    if let Some(program) = found.first_mut() {
        program.name = clean(name);
    }
    let programs = save(&space, found)?;
    tell(json!({ "changed": true }));
    first(&programs).map(Some).ok_or_else(|| "The program itself was not found in the transferred files. Please install it again".into())
}

/// Adds settings to a program that moved here before.
pub fn add_settings(id: &str, registry: &[u8]) -> Answer<()> {
    let (_closed, ..) = closed_drive(id)?;
    let space = moved(id)?;
    import(&space, &space.drive().ok_or(NOT_ADDED)?, registry)
}

const NOT_ADDED: &str = "The settings of this program could not be added. Please try again";

/// Adds a file for regedit to the registry of a space where nothing else runs.
fn import(space: &Space, drive: &Drive, mut registry: &[u8]) -> Answer<()> {
    let own = Path::new(APP).join("moved.reg");
    drive.write_in(&mut registry, &own).map_err(|error| error.to_string())?;
    let done = space.start(None, &["regedit".into(), "/S".into(), windows_path(&own)]).and_then(|mut child| {
        wait_quietly(space, &mut child)?;
        ended_well(&mut child)
    });
    drive.delete(&own);
    if !space.wait_until_quiet(60) {
        space.stop();
    }
    done.map_err(|_| NOT_ADDED.into())
}

/// Regedit only says with its end that it, or Wine itself, did not work.
fn ended_well(child: &mut Child) -> Answer<()> {
    if child.wait().is_ok_and(|end| end.success()) { Ok(()) } else { Err(NOT_ADDED.into()) }
}

/// The name of the user on drive C of a space.
fn person(drive: &Drive) -> Option<String> {
    let path = drive.users().into_iter().find(|path| !path.ends_with("Public"))?;
    Some(path.file_name()?.to_str()?.to_owned())
}

/// Drive C of a program that moved here, and the name of its user there.
pub fn adopted_drive(id: &str) -> Option<(PathBuf, String)> {
    let space = moved(id).ok()?;
    let user = person(&space.drive()?)?;
    Some((space.wine().join("drive_c"), user))
}

/// The same for whoever writes there. As long as the first value lives, no program can start in the
/// space, so nothing puts a link in the way after somebody has looked for one.
pub fn closed_drive(id: &str) -> Answer<(Work, PathBuf, String)> {
    let space = moved(id)?;
    let work = Work::begin(&format!("win-{}", space.name))?;
    if !space.wait_until_quiet(6) {
        return Err("Please close this program first".into());
    }
    let (drive, user) = adopted_drive(id).ok_or("The space of this program is not there")?;
    Ok((work, drive, user))
}

/// Whether a program that moved here has its space.
pub fn adopted(id: &str) -> Option<String> {
    read_programs(&moved(id).ok()?).first().map(|program| program.id.clone())
}

/// Waits for an installer, but not for ever.
fn wait_quietly(space: &Space, child: &mut Child) -> Answer<()> {
    let end = Instant::now() + QUIET;
    while matches!(child.try_wait(), Ok(None)) {
        if Instant::now() > end {
            space.stop();
            let _ = child.wait();
            return Err("Its installer was not completed. Wine cannot run every Windows program".into());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    Ok(())
}

fn install(space: &Space, full: &Path, name: &str, whole: bool, quiet: Option<&Loaded>) -> Answer<Value> {
    // With the id, the page can stop what goes on in this space.
    let step = |step: &str| tell(json!({ "step": step, "id": format!("win-{}", space.name) }));
    if !space.wine().join("drive_c/windows").is_dir() {
        step("prepare");
        space.prepare()?;
    }
    let drive = space.drive().ok_or("Wine could not create a space for this program")?;
    let source = File::open(full).map_err(|error| error.to_string())?;
    let installer = quiet.map_or_else(|| is_installer(name, source), |program| !program.is_portable);
    let app = Path::new(if installer && quiet.is_some() { SETUP } else { APP });
    let own = app.join(plain_name(name));
    if installer {
        let copied = if whole { copy_beside(full, &drive, app) } else { Ok(()) };
        copied.and_then(|()| drive.put_in(full, &own))
    } else {
        portable::bring(&space.folder(), &drive, full, &own, whole)
    }
    .map_err(|error| error.to_string())?;
    let open = || drive.file(&own).ok_or("The space of this program is damaged");
    let file = windows_path(&own);

    if !installer {
        let title = quiet.map(|program| program.name.clone()).or(Exe::new(open()?).name());
        let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
        let programs = save(space, vec![Program::new(title.as_deref().unwrap_or(stem), &own)])?;
        tell(json!({ "changed": true }));
        if quiet.is_some() {
            return Ok(json!({ "installer": false, "programs": describe(space, &programs) }));
        }
        step("open");
        let mut child = space.start(Some(Path::new(APP)), &[file])?;
        if failed_at_once(&mut child) {
            return Err("This program closed immediately after it started. Wine cannot run every Windows program".into());
        }
        follow(Space { name: space.name.clone() }, child);
        return Ok(json!({ "installer": false, "programs": describe(space, &programs) }));
    }

    let before = drive.installed();
    let mut command = if own.extension().is_some_and(|end| end == "msi") {
        vec!["msiexec".into(), "/i".into(), file]
    } else {
        vec![file]
    };
    command.extend(quiet.map(|program| split_arguments(&program.args)).unwrap_or_default());
    step("install");
    let mut child = space.start(Some(app), &command)?;
    if quiet.is_some() {
        wait_quietly(space, &mut child)?;
    } else {
        let _ = child.wait();
    }
    let mut found = wait_for_programs(space, &drive, &before);
    if found.is_empty() {
        // A newer version often leaves the places of its programs as they are.
        found = read_programs(space).into_iter().filter(|program| drive.find(&program.exe).is_some()).collect();
    }
    if found.is_empty() {
        return Err("Nothing was installed. The installer was closed, or Wine cannot run it".into());
    }
    // The installer is not needed any more. The user still has the first copy of it.
    if whole && !found.iter().any(|program| program.is_inside(app)) {
        drive.delete_folder(&app.to_string_lossy());
    } else {
        drive.delete(&own);
    }
    let programs = save(space, found)?;
    tell(json!({ "changed": true }));
    Ok(json!({ "installer": true, "programs": describe(space, &programs) }))
}

/// Many installers end while a helper goes on, and some start the new program at the end. So
/// this waits until everything ended, or until the same shortcuts were there twice.
fn wait_for_programs(space: &Space, drive: &Drive, before: &HashSet<PathBuf>) -> Vec<Program> {
    let mut last = Vec::new();
    loop {
        let running = space.is_running();
        let found = from_shortcuts(drive);
        if !running {
            return if found.is_empty() { from_folders(drive, before) } else { found };
        }
        if !found.is_empty() && found == last {
            return found;
        }
        last = found;
        std::thread::sleep(Duration::from_secs(3));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shortcut::tests::link;

    fn place(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("uos-wine-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(folder.join("drive_c")).unwrap();
        folder
    }

    fn put(wine: &Path, path: &str, bytes: &[u8]) {
        let full = wine.join("drive_c").join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, bytes).unwrap();
    }

    #[test]
    fn a_tool_of_wine_that_failed_is_noticed() {
        let end = |program: &str| ended_well(&mut Command::new(program).spawn().unwrap());
        assert!(end("true").is_ok() && end("false").is_err());
    }

    #[test]
    fn long_names_of_moved_programs_have_a_space_too() {
        assert_eq!(moved("npp").unwrap().name, "moved-npp");
        let most = "a".repeat(34);
        assert_eq!(moved(&most).unwrap().name, format!("moved-{most}"));
        let long = "windows-software-development-kit-windows-10-0-22621-1-and-more-words";
        let (one, two) = (moved(long).unwrap(), moved(&format!("{long}-2")).unwrap());
        assert!(one.name != two.name && one.name == moved(long).unwrap().name);
        assert!(Space::of(&format!("win-{}", one.name)).is_ok());
        assert!(moved("../x").is_err());
    }

    #[test]
    fn a_space_that_waits_for_more_is_not_forgotten() {
        let folder = std::env::temp_dir().join(format!("uos-waits-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        assert!(is_unfinished(&folder));
        std::fs::write(folder.join(WAITS), "").unwrap();
        assert!(!is_unfinished(&folder));
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn rights_that_nobody_can_read_are_no_rights() {
        let (network, sound) = (true, true);
        assert_eq!(Rights::of(br#"{"network":false}"#), Rights { network: false, sound });
        assert_eq!(Rights::of(Rights { network, sound: false }.view().to_string().as_bytes()), Rights { network, sound: false });
        for damaged in ["", "{\"network\":fal", "\0\0\0\0", "7"] {
            assert_eq!(Rights::of(damaged.as_bytes()), Rights { network: false, sound: false }, "{damaged:?}");
        }
    }

    #[test]
    fn a_program_gets_only_its_own_folder() {
        let file = "C:\\App\\a b $(x).exe".to_owned();
        let args = arguments("/home/live/w/npp/wine", Some("/home/live/w/npp/wine/drive_c/App"), std::slice::from_ref(&file), Rights { network: true, sound: true });
        let without = arguments("/w", None, std::slice::from_ref(&file), Rights { network: false, sound: false });
        assert!(args.contains(&"--share=network".into()) && !without.iter().any(|arg| arg == "--share=network" || arg == "--socket=pulseaudio"));
        assert_eq!(args.last(), Some(&file));
        let wine = args.iter().position(|arg| arg == WINE).unwrap();
        assert_eq!(wine, args.len() - 2);
        assert!(args.contains(&"--sandbox".into()));
        let folders: Vec<_> = args.iter().filter(|arg| arg.starts_with("--filesystem")).collect();
        assert_eq!(folders, ["--filesystem=/home/live/w/npp/wine"]);
        assert!(args.contains(&"--socket=x11".into()));
    }

    #[test]
    fn ids_of_programs_are_checked() {
        assert_eq!(Space::of("win-npp").unwrap().name, "npp");
        assert_eq!(Space::of("win-office-2.12").unwrap().name, "office-2");
        for id in ["", "win-", "npp", "win-../x", "win-a/b", "win-a.b", "win-a.", "win-a.1.2", "win--a", "win-A", "win-a b"] {
            assert!(Space::of(id).is_err(), "{id}");
        }
        assert!(Space::of(&format!("win-{}", "a".repeat(41))).is_err());
    }

    #[test]
    fn a_newer_version_stays_in_the_space() {
        let base = place("newer");
        let (drive_c, mine) = (base.join("drive_c"), base.join("mine"));
        fs::create_dir_all(drive_c.join(APP)).unwrap();
        fs::create_dir_all(&mine).unwrap();
        fs::write(mine.join("Plan.txt"), "plan").unwrap();
        let new = base.join("pad.exe");
        fs::write(&new, "new").unwrap();
        let drive = Drive::open(&base).unwrap();
        let own = Path::new(APP).join("pad.exe");
        // In the place of the older one is a link to a file of the user.
        std::os::unix::fs::symlink(mine.join("Plan.txt"), drive_c.join(&own)).unwrap();
        drive.put_in(&new, &own).unwrap();
        assert_eq!(fs::read_to_string(mine.join("Plan.txt")).unwrap(), "plan");
        assert_eq!(fs::read_to_string(drive_c.join(&own)).unwrap(), "new");
        assert!(!drive_c.join(&own).symlink_metadata().unwrap().is_symlink());
        // And here in the place of the folder.
        fs::remove_dir_all(drive_c.join(APP)).unwrap();
        std::os::unix::fs::symlink(&mine, drive_c.join(APP)).unwrap();
        assert!(drive.put_in(&new, &own).is_err());
        assert_eq!(fs::read_dir(&mine).unwrap().count(), 1);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn files_next_to_a_program_come_along() {
        let from = place("beside").join("drive_c");
        for path in ["Setup/setup.exe", "Setup/data1.cab", "Setup/lang/en.ini"] {
            fs::create_dir_all(from.join(path).parent().unwrap()).unwrap();
            fs::write(from.join(path), "1234").unwrap();
        }
        std::os::unix::fs::symlink("/etc", from.join("Setup/link")).unwrap();
        let exe = from.join("Setup/setup.exe");
        let to = from.join("App");
        let drive = Drive::open(from.parent().unwrap()).unwrap();
        copy_beside(&exe, &drive, Path::new(APP)).unwrap();
        assert_eq!(fs::read(to.join("lang/en.ini")).unwrap(), b"1234");
        assert!(to.join("data1.cab").exists());
        assert!(!to.join("setup.exe").exists() && !to.join("link").exists());

        std::os::unix::fs::symlink(from.join("Setup"), from.join("Trap")).unwrap();
        drive.delete_folder("Trap");
        drive.delete_folder(APP);
        assert!(!to.exists() && from.join("Setup/data1.cab").exists());
        let program = |exe: &str| Program::new("x", Path::new(exe)).is_inside(Path::new(APP));
        assert!(program("app/x.exe") && !program("Apps/x.exe"));
        fs::remove_dir_all(from.parent().unwrap()).unwrap();
    }

    #[test]
    fn names_of_files_are_plain() {
        assert_eq!(plain_name("npp 8.6 (x64).EXE"), "npp 8.6 (x64).exe");
        assert_eq!(plain_name("--ملف:a.msi"), "___:a.msi".replace(':', "_"));
        assert_eq!(plain_name("-.exe"), "program.exe");
        assert_eq!(clean("  A\u{202e}b\nc "), "Abc");
        assert_eq!(clean("\u{200f}"), "Windows program");
    }

    #[test]
    fn extras_are_left_out() {
        for name in ["Uninstall 7-Zip", "7-Zip Help", "Remove Foo", "Foo on the Web Site", "README"] {
            assert!(is_extra(name, "C:\\a.exe"), "{name}");
        }
        assert!(is_extra("Foo", "C:\\Foo\\unins000.exe"));
        for name in ["Notepad++", "HelpNDoc", "TeamSpeak 3 Client", "Removed Reality"] {
            assert!(!is_extra(name, "C:\\Foo\\foo.exe"), "{name}");
        }
    }

    #[test]
    fn programs_are_found_once_through_their_shortcuts() {
        let wine = place("links");
        let menu = "ProgramData/Microsoft/Windows/Start Menu/Programs";
        let exe = "C:\\Program Files\\Editor\\Editor.exe";
        put(&wine, "Program Files/Editor/editor.EXE", b"MZ");
        put(&wine, "Program Files/Editor/unins000.exe", b"MZ");
        put(&wine, "windows/system32/notepad.exe", b"MZ");
        put(&wine, &format!("{menu}/Editor/Editor (safe mode).lnk"), &link(exe, "--safe \"a b\"", ""));
        put(&wine, &format!("{menu}/Editor/Editor.lnk"), &link(exe, "", "C:\\Program Files\\Editor"));
        put(&wine, &format!("{menu}/Editor/Uninstall.lnk"), &link("C:\\Program Files\\Editor\\unins000.exe", "", ""));
        put(&wine, &format!("{menu}/Notes.lnk"), &link("C:\\windows\\system32\\notepad.exe", "", ""));
        put(&wine, &format!("{menu}/Gone.lnk"), &link("C:\\Gone\\gone.exe", "", ""));
        put(&wine, &format!("{menu}/Out.lnk"), &link("C:\\..\\..\\etc\\passwd.exe", "", ""));
        put(&wine, &format!("{menu}/Broken.lnk"), b"L\0\0\0");
        put(&wine, "users/live/Desktop/Editor.lnk", &link(exe, "", ""));
        let drive = Drive::open(&wine).unwrap();
        let found = from_shortcuts(&drive);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!((&*found[0].name, &*found[0].exe), ("Editor", "C:\\Program Files\\Editor\\editor.EXE"));
        assert!(found[0].args.is_empty());
        assert_eq!(found[0].exe_name(), "editor.exe");
        assert_eq!(Program::read(&found[0].write()).unwrap(), found[0]);
        fs::remove_dir_all(wine).unwrap();
    }

    #[test]
    fn links_never_lead_out_of_a_space() {
        let wine = place("out");
        let secret = place("secret");
        put(&secret, "secret.exe", b"MZ");
        std::os::unix::fs::symlink(secret.join("drive_c"), wine.join("drive_c/Program Files")).unwrap();
        std::os::unix::fs::symlink(secret.join("drive_c/secret.exe"), wine.join("drive_c/a.exe")).unwrap();
        let drive = Drive::open(&wine).unwrap();
        assert!(drive.find("C:\\a.exe").is_none());
        assert!(drive.find("C:\\Program Files\\secret.exe").is_none());
        assert!(drive.file(Path::new("a.exe")).is_none());
        assert!(drive.file(Path::new("Program Files/secret.exe")).is_none());
        assert!(drive.at(Path::new("../../etc")).is_none());
        assert!(drive.at(Path::new("/etc")).is_none());
        drive.delete(Path::new("Program Files/secret.exe"));
        assert!(secret.join("drive_c/secret.exe").exists());

        fs::remove_dir_all(wine.join("drive_c")).unwrap_or_default();
        let _ = fs::remove_file(wine.join("drive_c"));
        std::os::unix::fs::symlink(secret.join("drive_c"), wine.join("drive_c")).unwrap();
        assert!(Drive::open(&wine).is_none());
        fs::remove_dir_all(wine).unwrap();
        fs::remove_dir_all(secret).unwrap();
    }

    #[test]
    fn without_shortcuts_the_biggest_new_program_counts() {
        let wine = place("folders");
        put(&wine, "Program Files/Internet Explorer/iexplore.exe", &[0; 900]);
        let drive = Drive::open(&wine).unwrap();
        let before = drive.installed();
        put(&wine, "Program Files/Tool/bin/tool.exe", &[0; 50]);
        put(&wine, "Program Files/Tool/small.exe", &[0; 5]);
        put(&wine, "Program Files/Tool/uninstall.exe", &[0; 500]);
        put(&wine, "Program Files/Data/readme.txt", &[0; 5]);
        let found = from_folders(&drive, &before);
        assert_eq!(found.len(), 1);
        assert_eq!((&*found[0].name, &*found[0].exe), ("Tool", "C:\\Program Files\\Tool\\bin\\tool.exe"));
        fs::remove_dir_all(wine).unwrap();
    }

    #[test]
    fn programs_keep_their_ids() {
        let program = |exe: &str| Program::new(exe, Path::new(exe));
        let first = number("office", &[], vec![program("b.exe"), program("c.exe")]);
        assert_eq!(first.iter().map(|one| &*one.id).collect::<Vec<_>>(), ["win-office", "win-office.2"]);
        let next = number("office", &first, vec![program("a.exe"), program("b.exe"), program("c.exe")]);
        assert_eq!(next.iter().map(|one| &*one.id).collect::<Vec<_>>(), ["win-office.3", "win-office", "win-office.2"]);
    }

    #[test]
    fn folders_of_the_user_are_not_linked() {
        let wine = place("cut");
        let outside = place("documents");
        fs::write(outside.join("plan.txt"), "plan").unwrap();
        fs::create_dir_all(wine.join("dosdevices")).unwrap();
        fs::create_dir_all(wine.join("drive_c/users/live/AppData/Roaming/Microsoft/Windows")).unwrap();
        let link = |to: &Path, at: &str| std::os::unix::fs::symlink(to, wine.join(at)).unwrap();
        link(Path::new("../drive_c"), "dosdevices/c:");
        link(Path::new("/"), "dosdevices/z:");
        link(&outside, "drive_c/users/live/Documents");
        link(&outside, "drive_c/users/live/AppData/Roaming/Microsoft/Windows/Templates");
        cut_links(&wine).unwrap();
        assert!(wine.join("dosdevices/c:").exists() && !wine.join("dosdevices/z:").exists());
        for folder in ["Documents", "AppData/Roaming/Microsoft/Windows/Templates"] {
            let about = wine.join("drive_c/users/live").join(folder).symlink_metadata().unwrap();
            assert!(about.is_dir(), "{folder}");
        }
        assert!(outside.join("plan.txt").exists());
        fs::remove_dir_all(wine).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }

    #[test]
    fn documents_of_the_user_can_be_kept() {
        let wine = place("keep");
        let secret = place("keep-secret");
        put(&secret, "secret.txt", b"secret");
        for (path, text) in [
            ("users/live/Documents/plan.txt", "plan"), ("users/live/Documents/a/b/deep.txt", "deep"),
            ("users/Public/Documents/plan.txt", "other plan"), ("users/live/Desktop/note.txt", "note"),
            ("users/live/Desktop/Editor.lnk", "L"), ("users/live/Documents/desktop.ini", "x"),
            ("users/live/AppData/Local/Temp/t.tmp", "temporary"), ("Program Files/Editor/readme.txt", "x"),
        ] {
            put(&wine, path, text.as_bytes());
        }
        std::os::unix::fs::symlink(secret.join("drive_c"), wine.join("drive_c/users/live/Documents/link")).unwrap();
        std::os::unix::fs::symlink(secret.join("drive_c/secret.txt"), wine.join("drive_c/users/live/Documents/link.txt")).unwrap();
        let drive = Drive::open(&wine).unwrap();
        let documents = drive.documents().unwrap();
        assert_eq!(documents.len(), 4, "{documents:?}");
        assert_eq!(documents.iter().map(|(_, size)| size).sum::<u64>(), 22);

        let to = wine.join("kept");
        keep_documents(&drive, &documents, &to).unwrap();
        let read = |path: &str| fs::read_to_string(to.join(path)).unwrap_or_default();
        let mut plans = [read("Documents/plan.txt"), read("Documents/plan 2.txt")];
        plans.sort();
        assert_eq!(plans, ["other plan", "plan"]);
        assert_eq!((&*read("Documents/a/b/deep.txt"), &*read("Desktop/note.txt")), ("deep", "note"));
        assert!(!to.join("Documents/link").exists() && !to.join("Documents/link.txt").exists());
        assert!(drive.documents().unwrap().is_empty());
        assert!(secret.join("drive_c/secret.txt").exists());
        fs::remove_dir_all(wine).unwrap();
        fs::remove_dir_all(secret).unwrap();
    }

    /// "Setup Designer.exe" is no installer, and a plan was drawn with it.
    #[test]
    fn what_was_saved_in_a_space_that_goes_is_kept() {
        let wine = place("given-up");
        put(&wine, "users/me/Documents/Plan.txt", b"plan");
        put(&wine, "users/me/Desktop/Designer.lnk", b"x");
        put(&wine, "users/me/AppData/Local/Temp/x", b"x");
        let (drive, parent) = (Drive::open(&wine).unwrap(), wine.join("mine"));
        let folder = keep_all(&drive, &drive.documents().unwrap(), "setup-designer", &parent).unwrap().unwrap();
        assert_eq!(folder, parent.join("setup-designer"));
        assert_eq!(fs::read(folder.join("Documents/Plan.txt")).unwrap(), b"plan");
        assert_eq!(keep_all(&drive, &drive.documents().unwrap(), "setup-designer", &parent).unwrap(), None, "nothing is left, so there is no second folder");
        put(&wine, "users/me/Documents/Plan.txt", b"later");
        assert_eq!(keep_all(&drive, &drive.documents().unwrap(), "../setup-designer", &parent).unwrap().unwrap().parent(), Some(&*parent));
        fs::remove_dir_all(wine).unwrap();
    }

    #[test]
    fn installers_are_told_from_programs() {
        let folder = place("kinds");
        let file = |bytes: &[u8]| {
            fs::write(folder.join("x"), bytes).unwrap();
            File::open(folder.join("x")).unwrap()
        };
        assert!(is_installer("npp.8.6.Installer.x64.exe", file(b"MZ")));
        assert!(is_installer("a.msi", file(b"")));
        assert!(is_installer("a.exe", file(b"MZ ... Inno Setup Setup Data")));
        assert!(!is_installer("putty.exe", file(b"MZ")));
        fs::remove_dir_all(folder).unwrap();
    }
}
