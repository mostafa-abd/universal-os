//! Puts the programs of a package in place, one after the other, and keeps the state of each: `waiting`,
//! `working`, `ready`, `ask` (the person has to do something once) or `no` (it cannot come). `ready` is
//! only said after the app is there and every file was compared, and, where a sign-in is part of it,
//! after the person has looked. The states are on the disk, so it goes on after a restart.

use super::locked::{self, Item, Kind, Locked};
use super::package::{is_in, windows_parts, Package, Part, Program, Sums};
use super::place::{self, Source, Windows};
use super::shared::Copies;
use super::{browsers, kept, registry};
use crate::files::{home, why};
use crate::hive::Hive;
use crate::run::Answer;
use crate::{apps, engine, long_name, owner, safe, socket, traces, wine};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The programs that Flathub has, by their name in the package.
const STORE: [(&str, &str); 34] = [
    ("firefox", "org.mozilla.firefox"), ("opera", "com.opera.Opera"), ("vlc", "org.videolan.VLC"), ("libreoffice", "org.libreoffice.LibreOffice"),
    ("wps", "com.wps.Office"), ("vscode", "com.visualstudio.code"), ("android-studio", "com.google.AndroidStudio"), ("postman", "com.getpostman.Postman"),
    ("discord", "com.discordapp.Discord"), ("telegram", "org.telegram.desktop"), ("zoom", "us.zoom.Zoom"), ("slack", "com.slack.Slack"),
    ("spotify", "com.spotify.Client"), ("steam", "com.valvesoftware.Steam"), ("minecraft", "com.mojang.Minecraft"), ("gimp", "org.gimp.GIMP"),
    ("krita", "org.kde.krita"), ("inkscape", "org.inkscape.Inkscape"), ("blender", "org.blender.Blender"), ("audacity", "org.audacityteam.Audacity"),
    ("obs", "com.obsproject.Studio"), ("handbrake", "fr.handbrake.ghb"), ("thunderbird", "org.mozilla.Thunderbird"), ("filezilla", "org.filezillaproject.Filezilla"),
    ("qbittorrent", "org.qbittorrent.qBittorrent"), ("anydesk", "com.anydesk.Anydesk"), ("dropbox", "com.dropbox.Client"), ("chromium", "org.chromium.Chromium"),
    ("mpv", "io.mpv.Mpv"), ("bitwarden", "com.bitwarden.desktop"), ("okular", "org.kde.okular"), ("keepassxc", "org.keepassxc.KeePassXC"),
    ("signal", "org.signal.Signal"), ("epic", "com.heroicgameslauncher.hgl"),
];

/// One entry in the package stands for all of these. The name that it had in Windows says which one.
const JETBRAINS: [(&str, &str); 12] = [
    ("IntelliJ IDEA Community", "com.jetbrains.IntelliJ-IDEA-Community"), ("IntelliJ", "com.jetbrains.IntelliJ-IDEA-Ultimate"),
    ("PyCharm Community", "com.jetbrains.PyCharm-Community"), ("PyCharm", "com.jetbrains.PyCharm-Professional"),
    ("WebStorm", "com.jetbrains.WebStorm"), ("PhpStorm", "com.jetbrains.PhpStorm"), ("CLion", "com.jetbrains.CLion"), ("GoLand", "com.jetbrains.GoLand"),
    ("DataGrip", "com.jetbrains.DataGrip"), ("RubyMine", "com.jetbrains.RubyMine"), ("RustRover", "com.jetbrains.RustRover"), ("Rider", "com.jetbrains.Rider"),
];

/// Where the programs are that open in the browser here.
const PAGES: [(&str, &str); 14] = [
    ("chatgpt", "https://chatgpt.com/"),
    ("office", "https://www.office.com/"), ("teams", "https://teams.microsoft.com/"), ("onedrive", "https://onedrive.live.com/"),
    ("google-drive", "https://drive.google.com/"), ("pikpak", "https://mypikpak.com/"), ("whatsapp", "https://web.whatsapp.com/"),
    ("whatsapp-web", "https://web.whatsapp.com/"), ("messenger", "https://www.facebook.com/messages/"), ("figma", "https://www.figma.com/"),
    ("canva", "https://www.canva.com/"), ("capcut", "https://www.capcut.com/"), ("autocad", "https://web.autocad.com/"), ("apple-music", "https://music.apple.com/"),
];

/// What the keeper brings from Debian or from its maker, and where it is then. Most are for the terminal.
const TOOLS: [(&str, &str); 5] =
    [("git", "/usr/bin/git"), ("github-cli", GITHUB), ("nodejs", "/usr/bin/nodejs"), ("claude-code", "/usr/bin/claude"), ("docker", "/usr/bin/docker")];
const GITHUB: &str = "/usr/bin/gh";
/// These have a window. dpkg knows which files belong to them, also the one that starts them.
const WINDOWS: [(&str, &str); 3] = [
    ("claude", "/var/lib/dpkg/info/claude-desktop.list"), ("antigravity", "/var/lib/dpkg/info/antigravity-app.list"), ("teamviewer", "/var/lib/dpkg/info/teamviewer.list"),
];

/// Why nothing of these can be brought from here.
const REASONS: [(&str, &str); 3] = [
    ("davinci", "Its maker gives the Linux version only to people who register on its website. Please download it there"),
    ("antigravity-ide", "Its maker offers the Linux version only as an archive that cannot be checked here. You can use this instead: Antigravity, or Visual Studio Code with the Antigravity extension"),
    ("jetbrains", "Please install the tools that you use from the Store"),
];

/// These are part of the system.
const SYSTEM: [&str; 2] = ["ffmpeg", "python"];

/// Only looking shows whether these are still signed in.
const SIGNED_IN: [&str; 4] = ["telegram", "firefox", "thunderbird", "filezilla"];

const CLOSE: &str = "Please close this program first";
const LOOK: &str = "Please open it and check that everything is there";

static BUSY: AtomicBool = AtomicBool::new(false);
/// Each start has a number, so that an old one does not go on beside it.
static ROUND: AtomicU64 = AtomicU64::new(0);
static STOP: AtomicBool = AtomicBool::new(false);
/// Only parts from other drives are still being copied, so Windows can be removed meanwhile.
static LATER: AtomicBool = AtomicBool::new(false);
static ONE: Mutex<()> = Mutex::new(());
static NEWS: Mutex<Option<Sender<Value>>> = Mutex::new(None);

#[derive(Debug, PartialEq)]
enum Way {
    /// Part of the system, as Brave is.
    Here,
    /// From the maker, through the keeper: Chrome and Edge.
    Maker,
    Store(&'static str),
    Tool(&'static str),
    Wine,
    Web,
    Instead,
    Nothing,
}

fn way(program: &Program) -> Way {
    let has_program = program.parts.iter().any(|part| part.kind == "program");
    match program.id.as_str() {
        id if id == "brave" || SYSTEM.contains(&id) => return Way::Here,
        "chrome" | "edge" => return Way::Maker,
        _ => {}
    }
    if let Some((_, place)) = WINDOWS.iter().chain(&TOOLS).find(|(id, _)| *id == program.id) {
        return Way::Tool(place);
    }
    if program.id == "jetbrains" {
        return JETBRAINS.iter().find(|(name, _)| program.name.contains(name)).map_or(Way::Nothing, |(_, app)| Way::Store(app));
    }
    // Our own viewer opens the same files, when the Windows version did not come along.
    if program.id == "sumatrapdf" {
        return if has_program { Way::Wine } else { Way::Instead };
    }
    match program.way.as_str() {
        // What has a named reason not to work is not tried.
        "alternative" if program.expect == "no" || !has_program => Way::Instead,
        "wine" | "unknown" if program.expect == "no" => Way::Nothing,
        "wine" | "unknown" | "alternative" if has_program => Way::Wine,
        "web" => Way::Web,
        "linux" => STORE.iter().find(|(id, _)| *id == program.id).map_or(Way::Nothing, |(_, app)| Way::Store(app)),
        _ => Way::Nothing,
    }
}

/// The other tools of the same entry. Only one of them is brought by itself.
fn other_tools(program: &Program, app: &str) -> String {
    let names = JETBRAINS.iter().filter(|(_, own)| *own != app).filter(|(_, own)| {
        // "PyCharm Community" is no "PyCharm" as well.
        program.name.split(", ").any(|name| JETBRAINS.iter().find(|(start, _)| name.contains(start)).is_some_and(|(_, app)| app == own))
    });
    names.map(|(name, _)| *name).collect::<Vec<_>>().join(", ")
}

/// The app of Flathub for a program of the package.
pub fn app(id: &str) -> Option<&'static str> {
    let all = if id == "jetbrains" { &JETBRAINS[..] } else { &STORE[..] };
    all.iter().filter(|(own, _)| id == "jetbrains" || *own == id).map(|(_, app)| *app).find(|app| is_there(app))
}

/// The file that starts a program with a window, out of the list of its files.
pub fn starter(id: &str) -> Option<String> {
    let (_, list) = WINDOWS.iter().find(|(own, _)| *own == id)?;
    starter_in(&fs::read_to_string(list).ok()?)
}

fn starter_in(list: &str) -> Option<String> {
    let all: Vec<&str> = list.lines().filter(|line| line.starts_with("/usr/share/applications/") && line.ends_with(".desktop")).collect();
    // A second file can be there for links. The shortest name is the program itself.
    all.into_iter().min_by_key(|line| line.len()).map(str::to_owned)
}

pub fn page(id: &str) -> Option<&'static str> {
    PAGES.iter().find(|(own, _)| *own == id).map(|(_, page)| *page)
}

/// The files of a Windows program did not come along, so only its installer can bring it.
pub fn needs_installer(program: &Program) -> bool {
    way(program) == Way::Nothing && ["wine", "unknown"].contains(&program.way.as_str()) && program.expect == "ask"
}

/// Data that no program here opens by itself is in a folder that the person can see.
fn with_place(program: &Program, words: String) -> String {
    let is_beside = |part: &Part| part.kind == "data" && part.to.as_ref().is_some_and(|to| to.starts_with("From Windows"));
    if program.parts.iter().any(is_beside) { words + ". Its data is in your home folder, in “From Windows”" } else { words }
}

/// Which data of a program is not here yet, and why.
fn lacking(missing: &[(String, String)]) -> String {
    let (from, why) = &missing[0];
    match missing.len() - 1 {
        0 => format!("Some of its data is missing: {from}. {why}"),
        more => format!("Some of its data is missing: {from}, and {more} more. {why}"),
    }
}

/// What the person sees at the end of the work on a program: the state, and why. `look` is whether the
/// person says that it is right.
fn outcome(program: &Program, way: &Way, missing: &[(String, String)]) -> (&'static str, String, bool) {
    let why = |own: &str| if program.why.is_empty() { own.to_owned() } else { program.why.clone() };
    let other = if program.offer.is_empty() && program.way == "alternative" { &program.target } else { &program.offer };
    match way {
        _ if !missing.is_empty() => ("ask", lacking(missing), false),
        Way::Web => ("ask", with_place(program, "It is an app of its own here. Please open it and sign in once".into()), false),
        Way::Here if SYSTEM.contains(&program.id.as_str()) => ("ready", "It is part of the system. You can use it in Terminal".into(), false),
        Way::Store("com.heroicgameslauncher.hgl") => ("ask", with_place(program, "The games of Epic open here in Heroic. Please open it and sign in to Epic once".into()), true),
        Way::Tool(_) if program.id == "teamviewer" => ("ask", "Please open it and sign in once. This computer has a new TeamViewer ID, and remote access must be set up again".into(), true),
        Way::Tool(_) if program.id == "docker" => ("ask", with_place(program, "You can use it in Terminal with “sudo docker”. Linux cannot open the images and containers from Windows. Please load them again".into()), true),
        Way::Tool(_) if WINDOWS.iter().any(|(id, _)| *id == program.id) => ("ask", "Please open it and sign in once. Its maker does not allow the sign-in to be transferred".into(), true),
        Way::Tool(_) => ("ready", "You can use it in Terminal".into(), false),
        Way::Instead if program.id == "sumatrapdf" => ("ready", "PDF files open in the viewer of Universal OS".into(), false),
        Way::Nothing if REASONS.iter().any(|(id, _)| *id == program.id) => {
            let reason = REASONS.iter().find(|(id, _)| *id == program.id).map_or("", |(_, reason)| reason);
            (if program.id == "jetbrains" { "ask" } else { "no" }, with_place(program, reason.into()), false)
        }
        Way::Instead if other.is_empty() => ("no", with_place(program, "It is only available for Windows".into()), false),
        Way::Instead => ("no", with_place(program, format!("It is only available for Windows. You can use this instead: {other}")), false),
        Way::Nothing if program.way == "linux" => ("no", "The Store does not offer it yet. Its maker has a version for Linux. The data that came with it is in your home folder".into(), false),
        // Its files did not come along, so its installer has to do it.
        Way::Nothing if program.expect == "ask" => ("ask", with_place(program, "Its files were not found on the Windows drive. Please choose its installer to install it again".into()), false),
        Way::Nothing => ("no", with_place(program, why("It cannot run on Universal OS yet")), false),
        Way::Wine if other.is_empty() => ("ask", "This is the Windows version. Please open it and check that it works".into(), true),
        Way::Wine => ("ask", format!("This is the Windows version. Please open it and check that it works. You can also use this instead: {other}"), true),
        Way::Store(app) if program.id == "jetbrains" && !other_tools(program, app).is_empty() => {
            ("ask", format!("Please open it and sign in once, and install these tools from the Store as well: {}", other_tools(program, app)), true)
        }
        _ if !program.sign_ins.is_empty() => ("ask", "Please open its sign-ins with the password that you chose in Windows".into(), false),
        _ if program.expect == "ask" => ("ask", why("Please open it and sign in once"), true),
        _ if program.data && SIGNED_IN.contains(&program.id.as_str()) => ("ask", LOOK.into(), true),
        _ => ("ready", String::new(), false),
    }
}

/* ---------- What is known ---------- */

fn note() -> PathBuf {
    kept::folder().join("state.json")
}

fn read() -> Value {
    let all: Value = serde_json::from_str(&fs::read_to_string(note()).unwrap_or_default()).unwrap_or_default();
    if all["version"] == 1 { all } else { json!({ "version": 1, "items": {}, "sites": {}, "running": false }) }
}

fn change(work: impl FnOnce(&mut Value)) -> Answer<Value> {
    let _one = ONE.lock().unwrap();
    let mut all = read();
    work(&mut all);
    fs::create_dir_all(kept::folder()).map_err(why)?;
    safe::write(&note(), all.to_string().as_bytes(), 0o600).map_err(why)?;
    Ok(all)
}

pub fn tell(value: Value) {
    if let Some(sender) = NEWS.lock().unwrap().as_ref() {
        let _ = sender.send(value);
    }
}

pub fn set(id: &str, state: &str, reason: &str, look: bool) {
    let item = json!({ "state": state, "why": reason, "look": look });
    tell(json!({ "id": id, "state": state, "why": reason, "look": look }));
    keep(|all| {
        let before = all["items"][id].take();
        all["items"][id] = item;
        // What is still on the old drive stays known, whatever the person says about the program.
        for key in ["missing", "later", "opened", "shortened", "links"].into_iter().filter(|key| !before[key].is_null()) {
            all["items"][id][key] = before[key].clone();
        }
    });
}

fn keep(work: impl FnOnce(&mut Value)) {
    if let Err(reason) = change(work) {
        eprintln!("The state of the move was not saved: {reason}");
    }
}

/// The sign-ins of a program are in a browser now.
pub fn opened(id: &str) {
    keep(|all| all["items"][id]["opened"] = true.into());
}

fn missing_of(item: &Value) -> Vec<(String, String)> {
    item["missing"].as_array().into_iter().flatten().filter_map(|one| Some((one["from"].as_str()?.to_owned(), one["why"].as_str()?.to_owned()))).collect()
}

/// A part of a program on another drive than that of Windows. Removing Windows does not touch it, so it
/// comes after everything else, and stays on this list until it is here.
#[derive(Clone, Debug, PartialEq)]
struct Later {
    from: String,
    /// As soon as somebody has looked at the drive.
    bytes: Option<u64>,
    why: String,
    /// It comes by itself. Otherwise the person has to do something, such as connecting the drive.
    waits: bool,
}

const NEXT: &str = "It is transferred after everything else";
const ROOM: &str = "It is transferred automatically as soon as there is enough free space";

impl Later {
    fn new(from: &str) -> Self {
        Later { from: from.into(), bytes: None, why: NEXT.into(), waits: true }
    }

    fn because(&self, why: &str) -> Self {
        Later { why: why.lines().next().unwrap_or_default().into(), waits: true, ..self.clone() }
    }
}

fn is_elsewhere(package: &Package, from: &str) -> bool {
    windows_parts(from).is_some_and(|(drive, _)| drive != package.drive)
}

fn is_later(package: &Package, part: &Part) -> bool {
    part.kind != "registry" && part.inside.is_none() && is_elsewhere(package, &part.from)
}

fn later_of(item: &Value) -> Vec<Later> {
    let read = |one: &Value| Some(Later { from: one["from"].as_str()?.into(), bytes: one["bytes"].as_u64(), why: one["why"].as_str()?.into(), waits: one["waits"] == true });
    item["later"].as_array().into_iter().flatten().filter_map(read).collect()
}

/// Why a program is not opened yet: a part of it is still on its way. `id` is its name in the package,
/// or the app here.
pub fn held(id: &str) -> Option<String> {
    let items = read()["items"].take();
    let is_it = |own: &str| own == id || app(own) == Some(id);
    let (_, item) = items.as_object()?.iter().find(|(own, item)| later_of(item).iter().any(|one| one.waits) && is_it(own))?;
    Some(format!("{}. This program can be opened after that", words_for(&later_of(item))?))
}

fn words_for(later: &[Later]) -> Option<String> {
    let one = later.iter().find(|one| one.waits)?;
    let (drive, _) = windows_parts(&one.from)?;
    Some(format!("A part of this program is still on drive {drive}. {}", one.why))
}

/// Links in the data of the programs, which nobody follows.
fn links_of(items: &Value) -> Vec<String> {
    let all = items.as_object().into_iter().flat_map(|items| items.values()).filter_map(|item| item["links"].as_array());
    all.flatten().filter_map(|from| from.as_str().map(str::to_owned)).collect()
}

/// What of the programs is still nowhere else than on the partition of Windows, and why.
fn unfinished(package: &Package, known: &Value) -> Vec<(String, String)> {
    let items = &known["items"];
    let mut all = Vec::new();
    if locked::is_there(package) || package.away.is_locked {
        let reason = if package.away.is_locked { super::GONE } else { NEEDS_PASSWORD };
        match known["locked"]["left"].as_array() {
            None => all.push(("Protected items".to_owned(), reason.to_owned())),
            Some(left) => all.extend(left.iter().filter_map(|one| Some((one["from"].as_str()?.to_owned(), one["why"].as_str()?.to_owned())))),
        }
    }
    for program in &package.programs {
        let item = &items[&program.id];
        if !is_begun(item) {
            all.push((program.name.clone(), "This program has not been transferred yet".to_owned()));
            continue;
        }
        // What is on another drive is not here: that drive stays as it is.
        all.extend(missing_of(item));
        if item["opened"] != true && program.sign_ins.iter().any(|one| package.root.join(&one.inside).exists()) {
            all.push((program.name.clone(), "The sign-ins of this program have not been opened yet".to_owned()));
        }
        if item["opened"] != true && is_away(package, program) {
            all.push((program.name.clone(), super::GONE.to_owned()));
        }
        if item["reported"] == true {
            all.push((program.name.clone(), "You reported that something is missing".to_owned()));
        }
    }
    all
}

/// Whether its sign-ins are in a package that is not connected now. What the person has deleted there is
/// no longer missing.
fn is_away(package: &Package, program: &Program) -> bool {
    let mut own = package.away.sign_ins.iter().filter(|(id, _)| *id == program.id).map(|(_, inside)| inside).peekable();
    if own.peek().is_none() {
        return false;
    }
    let forgotten = forgotten(&package.mark());
    own.any(|inside| !forgotten.contains(inside))
}

/// The state of each program for `kept.json`.
fn states(package: &Package, items: &Value) -> Value {
    let all = package.programs.iter().map(|program| {
        let item = &items[&program.id];
        let state = if is_settled(item) { item["state"].clone() } else { "waiting".into() };
        let sign_ins = if program.sign_ins.is_empty() && !is_away(package, program) { "none" } else if item["opened"] == true { "ready" } else { "waiting" };
        json!({ "id": program.id, "name": program.name, "state": state, "why": item["why"].as_str().unwrap_or_default(), "signins": sign_ins })
    });
    all.collect::<Vec<_>>().into()
}

pub fn state() -> Value {
    let mut all = read();
    all["busy"] = BUSY.load(Ordering::Relaxed).into();
    all["onlyLater"] = LATER.load(Ordering::Relaxed).into();
    all["kept"] = kept::state();
    all
}

/// The notes about another Windows are set aside first.
fn take_up(package: &Package) -> Answer<()> {
    let _one = ONE.lock().unwrap();
    kept::take_up(package)
}

/// Another package than the last one begins anew.
fn begin_with(package: &Package, runs: bool) -> Answer<Value> {
    if !runs && BUSY.load(Ordering::Relaxed) && !kept::is_about(package) {
        return Err("The transfer is still in progress".into());
    }
    take_up(package)?;
    change(|all| {
        if all["mark"] != package.mark().as_str() {
            // The accounts of one computer stay apart from each other, also when a newer package comes.
            let of = format!("{} {}", package.serial, package.user);
            let profiles = if all["of"] == of.as_str() { all["profiles"].take() } else { Value::Null };
            *all = json!({ "version": 1, "mark": package.mark(), "of": of, "profiles": profiles, "seen": all["seen"], "forgotten": all["forgotten"], "items": {}, "sites": {} });
        }
        if runs {
            all["running"] = true.into();
        }
    })
}

/// The person has looked at a program: it is as it was, or something is missing.
pub fn say(package: Package, id: &str, good: bool) -> Answer<Value> {
    if read()["items"][id]["look"] != true {
        return Err("This program does not require an answer".into());
    }
    if good {
        set(id, "ready", "", false);
    } else {
        set(id, "ask", "You reported that something is missing. Please sign in there or try again", true);
        change(|all| all["items"][id]["reported"] = true.into())?;
        kept::take_back(&package.programs.iter().find(|program| program.id == id).map_or(String::new(), |program| program.name.clone()))?;
    }
    // Whether everything is there is found out again.
    let _ = start(package, &[]);
    Ok(state())
}

/// What the person saw on a page: still signed in, or not.
pub fn say_site(site: &str, good: Option<bool>) -> Answer<Value> {
    if site.is_empty() || site.len() > 200 || super::signin::site_of(site) != site {
        return Err("This is not a site".into());
    }
    let word = match good {
        None => "waiting",
        Some(true) => "ready",
        Some(false) => "ask",
    };
    change(|all| all["sites"][site] = word.into())?;
    Ok(state())
}

/// The window opened by itself for this package, and does so only once.
pub fn seen(mark: &str) -> Answer<Value> {
    change(|all| all["seen"] = mark.into())?;
    Ok(state())
}

/// The person deletes the files with the sign-ins of a program. The package is whole without them.
pub fn forget(package: &Package, id: &str) -> Answer<()> {
    let files: Vec<_> = package.programs.iter().filter(|program| program.id == id).flat_map(|program| &program.sign_ins).map(|one| json!(one.inside)).collect();
    change(|all| {
        let known = all["forgotten"][package.mark()].as_array().cloned().unwrap_or_default();
        let new = files.into_iter().filter(|file| !known.contains(file)).collect::<Vec<_>>();
        all["forgotten"][package.mark()] = known.into_iter().chain(new).collect::<Vec<_>>().into();
    }).map(drop)
}

/// The files of a package that the person has deleted.
pub fn forgotten(mark: &str) -> Vec<PathBuf> {
    read()["forgotten"][mark].as_array().into_iter().flatten().filter_map(|file| file.as_str().map(PathBuf::from)).collect()
}

/// Forgets a package after all of it is done.
pub fn done() -> Answer<Value> {
    if BUSY.load(Ordering::Relaxed) {
        return Err("The transfer is still in progress".into());
    }
    change(|all| {
        all["running"] = false.into();
        all["finished"] = true.into();
    })?;
    Ok(state())
}

/* ---------- What opens accounts ---------- */

const NEEDS_PASSWORD: &str = "They require the password that you chose in Windows";
const WITH_SIGN_INS: &str = "It is added when you open the sign-ins of this browser";

/// The opened index, for the package with this mark. It is only in memory, so after a restart the
/// password is needed again.
static UNLOCKED: Mutex<Option<(String, Arc<Locked>)>> = Mutex::new(None);

pub fn unlocked(package: &Package) -> Option<Arc<Locked>> {
    UNLOCKED.lock().unwrap().as_ref().filter(|(mark, _)| *mark == package.mark()).map(|(_, locked)| locked.clone())
}

pub fn unlock(package: &Package, password: &str) -> Answer<()> {
    if unlocked(package).is_none() {
        let new = Arc::new(Locked::open(package, password)?);
        *UNLOCKED.lock().unwrap() = Some((package.mark(), new.clone()));
        begin_with(package, false)?;
        note_items(package, &new, &[]);
    }
    Ok(())
}

fn name_of(item: &Item) -> String {
    let browser = || browsers::find(&item.program).map_or(item.program.as_str(), |browser| browser.name);
    match item.kind {
        Kind::File => item.from.clone(),
        Kind::Token => "The sign-in of GitHub CLI".into(),
        Kind::Passwords => format!("Passwords from {}", browser()),
    }
}

pub fn has_item(blob: &str) -> bool {
    read()["locked"]["done"].as_array().is_some_and(|done| done.iter().any(|one| one == blob))
}

/// Writes down which protected items are in place now, and why the others are not.
pub fn note_items(package: &Package, locked: &Locked, results: &[(&str, Answer<()>)]) {
    keep(|all| {
        let mut done: Vec<String> = all["locked"]["done"].as_array().into_iter().flatten().filter_map(|blob| blob.as_str().map(str::to_owned)).collect();
        done.extend(results.iter().filter(|(blob, result)| result.is_ok() && !done.iter().any(|one| one == blob)).map(|(blob, _)| (*blob).to_owned()).collect::<Vec<_>>());
        let reason = |blob: &str| results.iter().find(|(one, _)| *one == blob).and_then(|(_, result)| result.as_ref().err());
        let before = |blob: &str| all["locked"]["left"].as_array()?.iter().find(|one| one["blob"] == blob)?["why"].as_str().map(str::to_owned);
        let left: Vec<Value> = locked.items.iter().filter(|item| !done.contains(&item.blob) && !package.without.contains(&item.program)).map(|item| {
            let why = reason(&item.blob).cloned().or_else(|| before(&item.blob)).unwrap_or_else(|| "This item has not been transferred yet".into());
            json!({ "blob": item.blob, "from": name_of(item), "why": why })
        }).collect();
        all["locked"] = json!({ "done": done, "left": left });
    });
}

/// The profile of a browser here for one of an old browser, always the same one.
pub fn profile(to: &browsers::Browser, source: &str, folder: &str, name: &str) -> Answer<String> {
    let mut known = read()["profiles"].take();
    let chosen = browsers::profile_for(&mut known, to, source, folder, name)?;
    change(|all| all["profiles"] = known)?;
    Ok(chosen)
}

/// Puts a protected file where it belongs, when its program is there.
fn put_item(package: &Package, locked: &Locked, item: &Item, items: &Value, open: &std::collections::HashSet<String>) -> Answer<()> {
    let to = item.to.as_ref().ok_or("This place cannot be used")?;
    let put = |place: PathBuf| {
        locked.put(item, &place)?;
        // A part from another drive can come to the same place later.
        keep(|all| {
            let mut places = all["places"].as_array().cloned().unwrap_or_default();
            let place = json!(place);
            if !places.contains(&place) {
                places.push(place);
            }
            all["places"] = places.into();
        });
        Ok(())
    };
    let Some(program) = package.programs.iter().find(|program| program.id == item.program) else { return put(place::below(&home(), to)?) };
    if !is_begun(&items[&program.id]) {
        return Err("This program has not been transferred yet".into());
    }
    match way(program) {
        Way::Store(app) if open.contains(app) => Err(CLOSE.into()),
        Way::Store(app) => put(place::below(&home(), &place::for_flatpak(app, &metadata(app), to))?),
        Way::Wine => {
            let (_closed, drive, user) = wine::closed_drive(&program.id)?;
            put(place::below(&drive, &on_drive_c(&item.from, &package.user, &user).ok_or("This place cannot be used")?)?)
        }
        _ => put(place::below(&home(), to)?),
    }
}

/// A part took the place of a folder with protected items, which the password from Windows has opened: it
/// came from another drive, or once more. They go back into it, and nobody would bring them again.
fn keep_opened(places: &Value, to: &Path, aside: &Path) -> Answer<()> {
    for place in places.as_array().into_iter().flatten().filter_map(|place| Path::new(place.as_str()?).strip_prefix(to).ok()) {
        let from = place::within(aside, place);
        if from.symlink_metadata().is_ok_and(|about| about.is_file()) {
            place::put_file(&from, &place::within(to, place), None, Windows { path: "", copies: &Copies::default() }, &mut |_| true)?;
        }
    }
    Ok(())
}

fn is_settled(item: &Value) -> bool {
    ["ready", "ask", "no"].contains(&item["state"].as_str().unwrap_or_default())
}

/// Everything of it that could go away with Windows is here, or has a reason not to be.
fn is_begun(item: &Value) -> bool {
    is_settled(item) || !later_of(item).is_empty()
}

/// The tool of the maker takes its token itself, and keeps it in its own way.
fn give_token(locked: &Locked, item: &Item) -> Answer<()> {
    if !Path::new(GITHUB).exists() {
        return Err("GitHub CLI is not installed yet".into());
    }
    let mut token = locked.secret(item)?;
    let word = std::str::from_utf8(&token).unwrap_or_default().trim();
    let is_token = !word.is_empty() && word.bytes().all(|letter| letter.is_ascii_graphic());
    let done = if is_token { crate::run::run_with(GITHUB, &["auth", "login", "--hostname", "github.com", "--with-token"], Some(word), 60).map(drop) } else { Err(String::new()) };
    super::pipe::wipe(&mut token);
    done.map_err(|_| "GitHub did not confirm this sign-in. Please check the internet connection and try again".into())
}

/// Puts everything in place that the password has opened. What belongs to a browser waits for the
/// person, who chooses the browser that gets it.
fn bring_locked(package: &Package, locked: &Locked) {
    let known = read();
    let is_done = |item: &&Item| known["locked"]["done"].as_array().is_some_and(|done| done.iter().any(|blob| *blob == item.blob));
    let open = apps::open_now();
    let mut results: Vec<(&str, Answer<()>)> = Vec::new();
    let mut places: std::collections::BTreeMap<(String, String), Answer<Vec<String>>> = Default::default();
    let mut changed = std::collections::BTreeSet::new();
    for item in locked.items.iter().filter(|item| !package.without.contains(&item.program) && !is_done(item)) {
        if STOP.load(Ordering::Relaxed) {
            break;
        }
        let browser = browsers::find(&item.program).ok().filter(|browser| browser.id != "firefox");
        let result = match (item.kind, browser) {
            (Kind::Token, _) => give_token(locked, item),
            (Kind::Passwords, _) => Err(WITH_SIGN_INS.into()),
            // Edge and Chrome take nothing from this program, but their own files have a place.
            (Kind::File, Some(browser)) if browser.takes_files() => {
                let all = places.entry((item.program.clone(), item.folder.clone())).or_insert_with(|| {
                    if browser.runs() {
                        return Err(browsers::OPEN.into());
                    }
                    let own = package.programs.iter().find(|program| program.id == browser.id);
                    let name = own.and_then(|own| own.sign_ins.iter().find(|one| one.folder == item.folder)).map_or("", |one| one.profile.as_str());
                    browsers::put_site_data(locked, browser.id, &item.folder, browser, &profile(browser, browser.id, &item.folder, name)?)
                });
                all.clone().and_then(|all| if all.contains(&item.blob) { Ok(()) } else { Err(WITH_SIGN_INS.into()) })
            }
            (Kind::File, Some(_)) => Err(WITH_SIGN_INS.into()),
            (Kind::File, None) => put_item(package, locked, item, &known["items"], &open),
        };
        if result.is_ok() {
            changed.insert(item.program.as_str());
        }
        results.push((&item.blob, result));
    }
    note_items(package, locked, &results);
    for program in package.programs.iter().filter(|program| changed.contains(program.id.as_str()) && matches!(way(program), Way::Store(_) | Way::Wine)) {
        let item = read()["items"][&program.id].take();
        // What is still missing or on its way matters more than looking at it.
        let is_all = missing_of(&item).is_empty() && later_of(&item).is_empty();
        let (state, reason, look) = if is_all { ("ask", LOOK.into(), true) } else { verdict(program, &item) };
        set(&program.id, state, &reason, look);
    }
}

/* ---------- The work ---------- */

fn go_on(id: &str) -> impl FnMut(u64) -> bool {
    let (id, mut all, mut told) = (id.to_owned(), 0, 0);
    move |size| {
        all += size;
        // Enough for a bar that moves, and not a message for each small part.
        if all - told > 8 << 20 {
            told = all;
            tell(json!({ "id": id, "bytes": all }));
        }
        !STOP.load(Ordering::Relaxed)
    }
}

/// The metadata of an app from Flathub, which names the folders that it keeps for itself.
fn metadata(app: &str) -> String {
    fs::read_to_string(traces::flatpaks().join("app").join(app).join("current/active/metadata")).unwrap_or_default()
}

fn is_there(app: &str) -> bool {
    traces::flatpaks().join("app").join(app).join("current").exists()
}

fn install(program: &Program, way: &Way) -> Answer<()> {
    let id = program.id.clone();
    let step = move |value: Value| tell(json!({ "id": id, "percent": value["percent"], "step": "install" }));
    match way {
        Way::Store(app) if !is_there(app) => apps::install(app, step).map(drop),
        Way::Maker => {
            let browser = browsers::find(&program.id)?;
            add_by_keeper(&program.id, &|| browser.is_installed())
        }
        Way::Tool(place) => add_by_keeper(&program.id, &|| Path::new(place).exists()),
        Way::Wine => wine::setup(step).map(drop),
        _ => Ok(()),
    }
}

/// The keeper brings it from the server of its maker or from Debian, checked with their keys.
fn add_by_keeper(id: &str, is_here: &dyn Fn() -> bool) -> Answer<()> {
    if is_here() {
        return Ok(());
    }
    socket::ask(owner::KEEPER, &json!({ "ask": "add-browser", "browser": id }), |_| ())?;
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let state = socket::ask(owner::KEEPER, &json!({ "ask": "browsers" }), |_| ())?;
        if state["running"] == true {
            tell(json!({ "id": id, "step": state["step"] }));
            continue;
        }
        return match state["error"].as_str() {
            Some(reason) => Err(reason.to_owned()),
            None if is_here() => Ok(()),
            None => Err("The program was not installed".into()),
        };
    }
}

/// What came of the parts of a program.
#[derive(Debug, Default)]
struct Came {
    /// What is on no drive that is there now, or cannot be read, and why.
    missing: Vec<(String, String)>,
    /// So many names were too long.
    shortened: usize,
    links: Vec<String>,
    /// Something did not fit. The smaller parts are in place all the same.
    is_full: bool,
}

impl Came {
    fn end(self) -> Answer<Came> {
        if self.is_full { Err(place::FULL.into()) } else { Ok(self) }
    }
}

const DAMAGED_SETTINGS: &str = "The settings of this program could not be read";

/// What the work on the programs needs to know about files.
struct Stock {
    /// The checksums of the package.
    sums: Sums,
    /// Where the kept files are, which can be the same.
    copies: Copies,
}

/// Where the programs have their files, for the kept ones that can be the same.
fn places_of_programs(package: &Package, sums: Sums) -> Copies {
    let home = home();
    let mut copies = Copies::new(&home, sums);
    for program in &package.programs {
        let way = way(program);
        let space = if way == Way::Wine { wine::adopted_drive(&program.id) } else { None };
        let about = if let Way::Store(app) = &way { metadata(app) } else { String::new() };
        for part in program.parts.iter().filter(|part| part.kind != "registry") {
            let place = match (&way, &space, &part.to) {
                (Way::Wine, Some((drive, user)), _) => on_drive_c(&part.from, &package.user, user).and_then(|to| place::below(drive, &to).ok()),
                (Way::Wine, None, _) | (_, _, None) => None,
                (Way::Store(app), _, Some(to)) => place::below(&home, &place::for_flatpak(app, &about, to)).ok(),
                (_, _, Some(to)) => place::below(&home, to).ok(),
            };
            if let Some(place) = place {
                copies.add(&part.from, place, part.inside.clone());
            }
        }
    }
    copies
}

/// Whether a reason counts for the whole work, and not only for one part.
fn is_for_all(reason: &str) -> bool {
    reason == place::STOPPED || place::is_full(reason)
}

/// Puts one part in its place: from the package, or from a drive of the old computer. A part that is
/// damaged in the package comes from there too. What is missing after that is noted, and does not
/// stop the other parts.
fn bring_part(package: &Package, stock: &Stock, part: &Part, to: &Path, came: &mut Came, on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<()> {
    let windows = Windows { path: &part.from, copies: &stock.copies };
    let packed = part.inside.as_ref().map(|inside| place::put(&Source { root: &package.root, part: inside, sums: Some(&stock.sums), windows }, to, on_bytes));
    let old = |on_bytes: &mut dyn FnMut(u64) -> bool| {
        let found = kept::on_old_drives(package, &part.from)?;
        let (Some(root), Some(name)) = (found.parent(), found.file_name()) else { return Err("This place cannot be used".into()) };
        place::put(&Source { root, part: Path::new(name), sums: None, windows }, to, on_bytes)
    };
    let put = match packed {
        Some(Ok(put)) => Ok(put),
        Some(Err(reason)) if is_for_all(&reason) => Err(reason),
        // Why it did not come from the package says more than that there is no old drive.
        Some(Err(damaged)) => old(on_bytes).map_err(|reason| if is_for_all(&reason) { reason } else { damaged }),
        None => old(on_bytes),
    };
    // Nothing half of a part from another drive stays behind when there is no room for it.
    if is_later(package, part) && put.as_ref().is_err_and(|reason| place::is_full(reason)) {
        place::forget_half(to);
    }
    let put = match put {
        Ok(put) => put,
        // The rest is tried as well, so that the person learns at once how much is missing.
        Err(reason) if place::is_full(&reason) => {
            came.is_full = true;
            return Ok(());
        }
        Err(reason) if reason == place::STOPPED => return Err(reason),
        Err(reason) => {
            came.missing.push((part.from.clone(), reason));
            return Ok(());
        }
    };
    if let Some(aside) = &put.aside {
        if let Err(reason) = keep_opened(&read()["places"], to, aside) {
            eprintln!("A protected item stayed in {}: {reason}", aside.display());
        }
    }
    let name = |path: &Path| path.components().fold(part.from.trim_end_matches('\\').to_owned(), |name, part| name + "\\" + &part.as_os_str().to_string_lossy());
    came.shortened += put.shortened;
    came.links.extend(put.links.iter().map(|path| name(path)));
    came.missing.extend(put.left.into_iter().map(|(path, why)| (name(&path), why)));
    Ok(())
}

/// The data of a program, or with `only` just these places. One of them can also be inside of a part,
/// such as a file that could not be read before.
fn wanted(program: &Program, only: Option<&[String]>) -> Vec<Part> {
    // The files of a Windows program itself only count when some of them were missing.
    let data = || program.parts.iter().filter(|part| part.kind == "data" || only.is_some() && part.kind == "program");
    let Some(only) = only else { return data().cloned().collect() };
    let inside_of = |from: &String| {
        let (drive, parts) = windows_parts(from)?;
        let around = data().filter_map(|part| Some((part, windows_parts(&part.from)?))).filter(|(_, (other, outer))| *other == drive && is_in(&parts, outer));
        let (part, (_, outer)) = around.max_by_key(|(_, (_, outer))| outer.len())?;
        let below = |path: &PathBuf| parts[outer.len()..].iter().fold(path.clone(), |path, name| path.join(name));
        Some(Part { from: from.clone(), to: part.to.as_ref().map(below), inside: part.inside.as_ref().map(below), ..part.clone() })
    };
    let inner = |from: &String| {
        let same: Vec<Part> = data().filter(|part| part.from.eq_ignore_ascii_case(from)).cloned().collect();
        if same.is_empty() { inside_of(from).into_iter().collect() } else { same }
    };
    only.iter().flat_map(inner).collect()
}

/// A place below a folder, or a note that this part cannot get there.
fn place_for(base: &Path, to: &Path, part: &Part, came: &mut Came) -> Option<PathBuf> {
    place::below(base, to).map_err(|reason| came.missing.push((part.from.clone(), reason))).ok()
}

/// Puts the data of a program into the home folder. With `only`,
/// nothing else is touched: the person may have changed the rest since then.
fn place_data(package: &Package, stock: &Stock, program: &Program, way: &Way, home: &Path, only: Option<&[String]>, on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<Came> {
    let about = if let Way::Store(app) = way { metadata(app) } else { String::new() };
    let mut came = Came::default();
    for part in wanted(program, only).into_iter().filter(|part| only.is_some() || !is_later(package, part)) {
        let Some(to) = &part.to else {
            came.missing.push((part.from.clone(), "It does not have a place in the new system yet".into()));
            continue;
        };
        let to = if let Way::Store(app) = way { place::for_flatpak(app, &about, to) } else { to.clone() };
        let Some(place) = place_for(home, &to, &part, &mut came) else { continue };
        bring_part(package, stock, &part, &place, &mut came, on_bytes)?;
    }
    came.end()
}

/// Where something of Windows is in the space of a program: all on drive C, and for the user there.
pub fn on_drive_c(from: &str, windows_user: &str, user: &str) -> Option<PathBuf> {
    let (_, parts) = windows_parts(from).filter(|(_, parts)| !parts.is_empty())?;
    let own = windows_parts(windows_user).map(|(_, parts)| parts).filter(|own| !own.is_empty()).unwrap_or_default();
    let is_own = !own.is_empty() && parts.len() >= own.len() && parts.iter().zip(&own).all(|(a, b)| a.eq_ignore_ascii_case(b));
    let rest = if is_own { &parts[own.len()..] } else { &parts[..] };
    let mut path = if is_own { Path::new("users").join(user) } else { PathBuf::new() };
    path.extend(rest);
    // Windows does not tell capital letters apart, and Wine writes this folder in small ones.
    if let Ok(rest) = path.clone().strip_prefix("Users") {
        path = Path::new("users").join(rest);
    }
    Some(path)
}

/// The same for a Windows program, on drive C of its own space.
fn place_on_drive(package: &Package, stock: &Stock, program: &Program, (drive, user): (&Path, &str), only: &[String], on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<Came> {
    let mut came = Came::default();
    for part in wanted(program, Some(only)) {
        let to = on_drive_c(&part.from, &package.user, user).ok_or("This place cannot be used")?;
        let Some(place) = place_for(drive, &to, &part, &mut came) else { continue };
        bring_part(package, stock, &part, &place, &mut came, on_bytes)?;
        if part.kind == "program" {
            place::let_run(&place);
        }
    }
    came.end()
}

/// Settings of a program out of the package, or else out of the registry on the drive of Windows.
/// Nothing when they are damaged in both.
fn settings_of(package: &Package, stock: &Stock, part: &Part) -> Option<Vec<u8>> {
    let packed = part.inside.as_ref().and_then(|inside| {
        let bytes = fs::read(package.root.join(inside)).ok()?;
        (stock.sums.get(inside) == super::package::sum_of(&bytes[..], |_| ()).ok().as_ref()).then_some(bytes)
    });
    packed.or_else(|| {
        let (file, inside, name) = registry::place_of(&part.from, package.drive, &package.user)?;
        let hive = Hive::open(&kept::on_old_drives(package, &file).ok()?)?;
        let text = hive.key(&inside)?.export(&name);
        Some([&[0xef, 0xbb, 0xbf], text.as_bytes()].concat())
    })
}

/// The old and the new places of a program. The registry has to name each one as it is here.
fn places_here(package: &Package, program: &Program, user: &str) -> Vec<(String, String)> {
    let name = |path: &Path| format!("C:\\{}", path.to_string_lossy().replace('/', "\\"));
    let parts = program.parts.iter().filter(|part| part.kind != "registry");
    let places = parts.filter_map(|part| Some((part.from.clone(), name(&long_name::fit_path(&on_drive_c(&part.from, &package.user, user)?)))));
    std::iter::once((package.user.clone(), format!("C:\\users\\{user}"))).chain(places).collect()
}

/// Adds the settings in `wanted` to a space that was there before this package. What the program knows
/// by itself until now stays beside it.
fn add_settings(package: &Package, stock: &Stock, program: &Program, wanted: &[(String, String)], came: &mut Came) {
    let own: Vec<&Part> = program.parts.iter().filter(|part| part.kind == "registry" && wanted.iter().any(|(from, _)| *from == part.from)).collect();
    // No drive has these in another form.
    came.missing.extend(wanted.iter().filter(|(from, why)| why == DAMAGED_SETTINGS && !own.iter().any(|part| part.from == *from)).cloned());
    let (good, damaged): (Vec<_>, Vec<_>) = own.into_iter().map(|part| (part, settings_of(package, stock, part))).partition(|(_, bytes)| bytes.is_some());
    came.missing.extend(damaged.into_iter().map(|(part, _)| (part.from.clone(), DAMAGED_SETTINGS.into())));
    let files: Vec<Vec<u8>> = good.iter().filter_map(|(_, bytes)| bytes.clone()).collect();
    let add = || {
        let (closed, drive, user) = wine::closed_drive(&program.id)?;
        let Some(all) = registry::join(&files, &places_here(package, program, &user)) else { return Ok(()) };
        for name in ["user.reg", "system.reg"] {
            let now = drive.with_file_name(name);
            if now.exists() {
                place::put_file(&now, &drive.with_file_name(format!("{name}.before-move")), None, Windows { path: "", copies: &Copies::default() }, &mut |_| true)?;
            }
        }
        drop(closed);
        wine::add_settings(&program.id, &all)
    };
    if let Err(reason) = if files.is_empty() { Ok(()) } else { add() } {
        came.missing.extend(good.into_iter().map(|(part, _)| (part.from.clone(), reason.clone())));
    }
}

/// The space of a Windows program with everything that is not on another drive. It is a program when
/// nothing more of it comes later.
fn place_windows(package: &Package, stock: &Stock, program: &Program, on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<Came> {
    let mut found = None;
    wine::adopt(&program.id, &program.name, |drive, user| {
        let (mut folders, mut files, mut came) = (Vec::new(), Vec::new(), Came::default());
        for part in &program.parts {
            if part.kind == "registry" {
                match settings_of(package, stock, part) {
                    Some(bytes) => files.push(bytes),
                    None => came.missing.push((part.from.clone(), DAMAGED_SETTINGS.into())),
                }
                continue;
            }
            let to = long_name::fit_path(&on_drive_c(&part.from, &package.user, user).ok_or("This place cannot be used")?);
            let is_later = is_later(package, part);
            if let Some(place) = place_for(drive, &to, part, &mut came).filter(|_| !is_later) {
                bring_part(package, stock, part, &place, &mut came, on_bytes)?;
            }
            if part.kind == "program" {
                if let Some((from, why)) = came.missing.iter().find(|(from, _)| *from == part.from) {
                    return Err(format!("The files of the program are missing: {from}. {why}"));
                }
                if !is_later {
                    place::let_run(&drive.join(&to));
                }
                folders.push(to);
            }
        }
        let came = came.end()?;
        // Before it counts as a program: what did not come is only known here.
        note_came(package, &program.id, &came, None)?;
        found = Some(came);
        let waits = program.parts.iter().any(|part| is_later(package, part));
        Ok(wine::Brought { folders, registry: registry::join(&files, &places_here(package, program, user)), waits })
    })?;
    match found {
        Some(came) => Ok(came),
        // The space was ready before a power cut, or before the disk was full.
        None => {
            let item = read()["items"][&program.id].take();
            // Without a note, such as for a newer package, every part is compared, and its settings count.
            let all = || program.parts.iter().filter(|part| !is_later(package, part)).map(|part| (part.from.clone(), String::new())).collect();
            let before = if item["missing"].is_null() { all() } else { missing_of(&item) };
            bring_missing(package, stock, program, &before, on_bytes)
        }
    }
}

/// Looks once more for what was missing before, and says what is missing now.
fn bring_missing(package: &Package, stock: &Stock, program: &Program, before: &[(String, String)], on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<Came> {
    let only: Vec<String> = before.iter().map(|(from, _)| from.clone()).collect();
    let mut came = again(package, stock, program, &only, on_bytes)?;
    add_settings(package, stock, program, before, &mut came);
    Ok(came)
}

/// Looks once more for what was on no drive before.
fn again(package: &Package, stock: &Stock, program: &Program, only: &[String], on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<Came> {
    match way(program) {
        Way::Wine => {
            let (_closed, drive, user) = wine::closed_drive(&program.id)?;
            place_on_drive(package, stock, program, (&drive, &user), only, on_bytes)
        }
        way => place_data(package, stock, program, &way, &home(), Some(only), on_bytes),
    }
}

/// Two programs that write the same files would destroy them.
fn is_open(program: &Program) -> bool {
    if program.id == "brave" { engine::runs() } else { browsers::find(&program.id).is_ok_and(browsers::Browser::runs) }
}

fn is_running(program: &Program) -> bool {
    is_open(program) || matches!(way(program), Way::Store(app) if apps::open_now().contains(app))
}

fn is_closed(program: &Program) -> Answer<()> {
    if is_open(program) { Err(browsers::OPEN.into()) } else if is_running(program) { Err(CLOSE.into()) } else { Ok(()) }
}

/// Writes down what came. `later` is what is still on other drives; without it, that list stays.
fn note_came(package: &Package, id: &str, came: &Came, later: Option<&[Later]>) -> Answer<Value> {
    let (elsewhere, missing): (Vec<_>, Vec<_>) = came.missing.iter().partition(|(from, _)| is_elsewhere(package, from));
    let all = change(|all| {
        let item = &mut all["items"][id];
        // A later round only looks at what was missing before.
        item["shortened"] = item["shortened"].as_u64().unwrap_or(0).max(came.shortened as u64).into();
        let before = item["links"].as_array().cloned().unwrap_or_default();
        item["links"] = came.links.iter().map(|from| json!(from)).filter(|from| !before.contains(from)).chain(before.iter().cloned()).collect::<Vec<_>>().into();
        item["missing"] = missing.iter().map(|(from, why)| json!({ "from": from, "why": why })).collect::<Vec<_>>().into();
        let mut later = later.map_or_else(|| later_of(item), <[Later]>::to_vec);
        for (from, why) in &elsewhere {
            later.retain(|one| !one.from.eq_ignore_ascii_case(from));
            later.push(Later { from: from.clone(), bytes: None, why: why.clone(), waits: false });
        }
        item["later"] = later.iter().map(|one| json!({ "from": one.from, "bytes": one.bytes, "why": one.why, "waits": one.waits })).collect::<Vec<_>>().into();
    })?;
    Ok(all["items"][id].clone())
}

/// The state of a program out of what is noted about it.
fn verdict(program: &Program, item: &Value) -> (&'static str, String, bool) {
    let later = later_of(item);
    if let Some(words) = words_for(&later) {
        return ("waiting", words, false);
    }
    let missing: Vec<_> = missing_of(item).into_iter().chain(later.into_iter().map(|one| (one.from, one.why))).collect();
    // The person has opened its sign-ins before.
    if missing.is_empty() && item["opened"] == true {
        return ("ask", LOOK.into(), true);
    }
    outcome(program, &way(program), &missing)
}

/// `Err` is a reason to try it again later.
fn bring(package: &Package, stock: &Stock, program: &Program) -> Answer<(&'static str, String, bool)> {
    let way = way(program);
    is_closed(program)?;
    if place::room(&home()) < place::RESERVE {
        return Err(place::full(&program.name, 0));
    }
    install(program, &way)?;
    is_closed(program)?;
    let mut on_bytes = go_on(&program.id);
    let came = match way {
        Way::Wine => place_windows(package, stock, program, &mut on_bytes).inspect_err(|reason| {
            // There was not even room for the space around it.
            if place::is_full(reason) && wine::adopted_drive(&program.id).is_none() {
                place::full(&program.name, wine::SPACE_SIZE);
            }
        })?,
        _ => place_data(package, stock, program, &way, &home(), None, &mut on_bytes)?,
    };
    // Before the state, so that a power cut between them loses nothing.
    let own = |part: &&Part| is_later(package, part) && (part.kind == "data" || way == Way::Wine);
    let later: Vec<Later> = program.parts.iter().filter(own).map(|part| Later::new(&part.from)).collect();
    Ok(verdict(program, &note_came(package, &program.id, &came, Some(&later))?))
}

/// Brings what was missing, and says what is missing now.
fn complete(package: &Package, stock: &Stock, program: &Program, before: &[(String, String)]) -> Answer<()> {
    if is_running(program) {
        return Ok(());
    }
    let came = bring_missing(package, stock, program, before, &mut go_on(&program.id))?;
    let item = note_came(package, &program.id, &came, None)?;
    // What the person has said about the program counts until something is different.
    if came.missing != before {
        let (state, reason, look) = verdict(program, &item);
        set(&program.id, state, &reason, look);
    }
    Ok(())
}

/// Brings one part of a program from another drive. `Err` is what stays on the list.
fn bring_one(package: &Package, stock: &Stock, program: &Program, one: &Later, is_full: bool, came: &mut Came) -> Result<(), Later> {
    if STOP.load(Ordering::Relaxed) {
        return Err(one.because(NEXT));
    }
    // Also when the drive is not there, it stays on the list.
    let there = kept::on_old_drives(package, &one.from).map_err(|why| Later { why, waits: false, ..one.clone() })?;
    let one = Later { bytes: Some(kept::size_of(&there)), ..one.clone() };
    if is_full {
        return Err(one.because(ROOM));
    }
    match again(package, stock, program, std::slice::from_ref(&one.from), &mut go_on(&program.id)) {
        Ok(new) => {
            came.shortened += new.shortened;
            came.links.extend(new.links);
            came.missing.extend(new.missing);
            Ok(())
        }
        Err(reason) if place::is_full(&reason) => Err(one.because(ROOM)),
        Err(reason) if reason == place::STOPPED => Err(one.because(NEXT)),
        Err(reason) => Err(one.because(&reason)),
    }
}

/// Now everything of a Windows program is in its space, so it is a program.
fn finish_windows(package: &Package, program: &Program) -> Answer<()> {
    wine::adopt(&program.id, &program.name, |_, user| {
        let own = program.parts.iter().filter(|part| part.kind == "program");
        let folders = own.filter_map(|part| on_drive_c(&part.from, &package.user, user)).map(|to| long_name::fit_path(&to));
        Ok(wine::Brought { folders: folders.collect(), registry: None, waits: false })
    }).map(drop)
}

/// The last of all: the parts of the programs that are on other drives than that of Windows. Those that
/// do not fit wait, and nothing half of them stays. Returns the size of the smallest one that waits
/// for room. With `is_full`, something more important still waits for the same room.
fn bring_later(package: &Package, stock: &Stock, is_full: bool) -> Answer<Option<u64>> {
    let mut next: Option<u64> = None;
    for program in &package.programs {
        let item = read()["items"][&program.id].take();
        let before = later_of(&item);
        if before.is_empty() {
            continue;
        }
        let is_closed = !is_running(program);
        if before.iter().any(|one| one.waits) && is_closed && !is_full && !STOP.load(Ordering::Relaxed) {
            set(&program.id, "working", "", false);
        }
        let mut came = Came { missing: missing_of(&item), ..Came::default() };
        let mut left: Vec<Later> = Vec::new();
        for one in &before {
            let done = if is_closed { bring_one(package, stock, program, one, is_full, &mut came) } else { Err(one.because(CLOSE)) };
            left.extend(done.err());
        }
        // Without its own files, or while more of it comes, it cannot be started.
        let is_program = |from: &str| program.parts.iter().any(|part| part.kind == "program" && part.from.eq_ignore_ascii_case(from));
        if way(program) == Way::Wine && !left.iter().any(|one| one.waits || is_program(&one.from)) {
            if let Err(reason) = finish_windows(package, program) {
                left.extend(before.first().map(|one| one.because(&reason)));
            }
        }
        next = left.iter().filter(|one| one.why == ROOM).filter_map(|one| one.bytes).chain(next).min();
        let item = note_came(package, &program.id, &came, Some(&left))?;
        // What the person has said counts until something is different.
        if later_of(&item) != before || before.iter().any(|one| one.waits) {
            let (state, reason, look) = verdict(program, &item);
            set(&program.id, state, &reason, look);
        }
    }
    save_rest(package)?;
    Ok(next)
}

/// The package can go away together with Windows. What is still to come has to be known after that.
fn save_rest(package: &Package) -> Answer<()> {
    let items = read()["items"].take();
    let waiting: Vec<&Program> = package.programs.iter().filter(|program| !later_of(&items[&program.id]).is_empty()).collect();
    super::package::save_rest(package, &waiting)
}

/// How much room was missing at the end.
#[derive(Default)]
struct Short {
    /// For what has to be here before Windows may go.
    now: Option<u64>,
    /// For the next part from another drive.
    later: Option<u64>,
}

fn run(package: &Package, short: &mut Short) -> Answer<()> {
    if super::package::is_over(package) {
        let stock = Stock { sums: Sums::new(), copies: Copies::kept(package, &home(), &kept::folder()) };
        short.later = bring_later(package, &stock, false)?;
        return Ok(());
    }
    package.check_names()?;
    let stock = Stock { sums: package.sums()?, copies: Copies::kept(package, &home(), &kept::folder()) };
    for program in &package.programs {
        let item = read()["items"][&program.id].take();
        let missing = missing_of(&item);
        let is_new = !is_begun(&item);
        if !is_new && missing.is_empty() {
            continue;
        }
        if STOP.load(Ordering::Relaxed) {
            return Ok(());
        }
        if !is_new {
            // It stays in the list of what is missing, so nothing has to be said here.
            let _ = complete(package, &stock, program, &missing);
            continue;
        }
        set(&program.id, "working", "", false);
        match bring(package, &stock, program) {
            Ok((state, reason, look)) => set(&program.id, state, &reason, look),
            Err(reason) if reason == place::STOPPED => set(&program.id, "waiting", "", false),
            // The others may still work, also when the internet is away for a moment.
            // What follows after the first line is for technicians.
            Err(reason) => set(&program.id, "waiting", reason.lines().next().unwrap_or_default(), false),
        }
    }
    if let Some(locked) = unlocked(package).filter(|_| !STOP.load(Ordering::Relaxed)) {
        bring_locked(package, &locked);
    }
    if !STOP.load(Ordering::Relaxed) {
        save_rest(package)?;
        let mut on_bytes = go_on("files");
        let known = read();
        let copies = places_of_programs(package, package.sums()?);
        let moved = kept::move_all(package, unfinished(package, &known), states(package, &known["items"]), links_of(&known["items"]), copies, &mut |step| on_bytes(step["bytes"].as_u64().unwrap_or(0)));
        short.now = place::take_needed();
        let all = moved?;
        // Windows can be removed from now on, if nothing else is missing.
        LATER.store(true, Ordering::Relaxed);
        tell(json!({ "kept": all }));
        // The kept files are in their places now, so what is the same can share their room.
        let stock = Stock { sums: Sums::new(), copies: Copies::kept(package, &home(), &kept::folder()) };
        let done = bring_later(package, &stock, short.now.is_some());
        kept::note_programs(states(package, &read()["items"]))?;
        short.later = done?;
    }
    Ok(())
}

/// Goes on by itself as soon as there is enough room, unless somebody was faster.
fn wait_for_room(package: Package, needed: u64, round: u64) {
    let before = place::room(&home());
    loop {
        std::thread::sleep(Duration::from_secs(20));
        if ROUND.load(Ordering::SeqCst) != round || STOP.load(Ordering::Relaxed) {
            return;
        }
        let room = place::room(&home());
        if room > before && room >= needed.saturating_add(place::RESERVE) {
            let _ = start(package, &[]);
            return;
        }
    }
}

/// A program that is brought once more. When its space `is_there` already, only what was missing comes
/// again, so that has to stay known.
fn anew(before: &Value, is_there: bool) -> Value {
    let mut item = json!({ "state": "waiting", "why": "", "look": false, "opened": before["opened"] });
    for key in ["missing", "links", "shortened"].into_iter().filter(|key| is_there && !before[key].is_null()) {
        item[key] = before[key].clone();
    }
    item
}

/// Works in the background. Says at once when it cannot begin.
pub fn start(package: Package, again: &[String]) -> Answer<Value> {
    // What matters more goes first. The parts from other drives go on where they were after that.
    if LATER.load(Ordering::Relaxed) {
        STOP.store(true, Ordering::Relaxed);
        (0..100).take_while(|_| BUSY.load(Ordering::Relaxed)).for_each(|_| std::thread::sleep(Duration::from_millis(100)));
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("The transfer is still in progress".into());
    }
    STOP.store(false, Ordering::Relaxed);
    // After Windows is gone, that everything was moved stays true.
    let is_over = super::package::is_over(&package);
    let opened = take_up(&package).and_then(|()| if is_over { Ok(()) } else { kept::reopen() });
    let begun = opened.and_then(|()| begin_with(&package, true)).and_then(|_| {
        change(|all| {
            // What only waits for another drive is not done anew.
            for id in again.iter().filter(|_| !is_over) {
                if !later_of(&all["items"][id]).is_empty() {
                    continue;
                }
                all["items"][id] = anew(&all["items"][id], wine::adopted(id).is_some());
            }
        })
    });
    if let Err(reason) = begun {
        BUSY.store(false, Ordering::SeqCst);
        return Err(reason);
    }
    let round = ROUND.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        kept::open_old();
        LATER.store(is_over, Ordering::Relaxed);
        let mut found = Short::default();
        let done = run(&package, &mut found);
        // The rest of these notes is about parts that come later.
        let rest = place::take_needed();
        let needed = found.now.or(rest.filter(|_| !LATER.load(Ordering::Relaxed)));
        let short = needed.map(|needed| needed.saturating_add(place::RESERVE).saturating_sub(place::room(&home())).max(1));
        let is_stopped = STOP.load(Ordering::Relaxed);
        // What still waits is tried again after the next start of the desktop.
        let given = kept::state()["given"].take();
        let is_given = |item: &Value| missing_of(item).iter().all(|(from, _)| given.as_array().is_some_and(|given| given.iter().any(|one| one == from)));
        let waits = |all: &Value| all["items"].as_object().is_some_and(|items| items.values().any(|item| item["state"] == "waiting" || !later_of(item).is_empty() || !is_given(item)));
        let _ = change(|all| {
            all["running"] = (!is_stopped && (done.is_err() || short.is_some() || waits(all))).into();
            all["short"] = short.into();
        });
        LATER.store(false, Ordering::Relaxed);
        BUSY.store(false, Ordering::SeqCst);
        tell(json!({ "done": true, "why": done.err() }));
        if let Some(needed) = needed.or(found.later).filter(|_| !is_stopped) {
            wait_for_room(package, needed, round);
        }
    });
    Ok(state())
}

pub fn stop() -> Value {
    STOP.store(true, Ordering::Relaxed);
    state()
}

/// Passes on how far it is, and goes on with what a restart or a power cut has ended.
pub fn listen(mut on_news: impl FnMut(Value)) {
    let (sender, news) = channel();
    *NEWS.lock().unwrap() = Some(sender);
    std::thread::spawn(|| {
        owner::wait_until_open();
        // The disk with the package is opened a moment after the desktop.
        for turn in 0..20 {
            if read()["running"] != true || BUSY.load(Ordering::Relaxed) {
                return;
            }
            kept::open_old();
            let found = super::package::find().ok().flatten().filter(|package| read()["mark"] == package.mark().as_str());
            // The package itself brings more than the list of what is still to come.
            let is_all = |package: &Package| !package.is_rest || turn > 3 || super::package::is_gone(package);
            if let Some(package) = found.filter(is_all) {
                let _ = start(package, &[]);
                return;
            }
            std::thread::sleep(Duration::from_secs(15));
        }
    });
    news.into_iter().for_each(|value| on_news(value));
}

#[cfg(test)]
mod tests {
    use super::super::package::tests::Made;
    use super::*;

    fn program(id: &str, way: &str, parts: Value, more: Value) -> Program {
        let mut one = json!({ "id": id, "name": id, "keep": true, "data": true, "way": way, "parts": parts, "expect": "ready" });
        for (key, value) in more.as_object().into_iter().flatten() {
            one[key] = value.clone();
        }
        let made = Made::new(&format!("work-{id}"), &json!({ "version": 1, "programs": [one] }), &[]);
        Package::open(&made.package()).unwrap().programs.remove(0)
    }

    #[test]
    fn each_program_gets_its_way() {
        let own = json!([{ "kind": "program", "from": "C:\\Games\\X", "in": "data/x/1" }]);
        assert_eq!(way(&program("brave", "linux", json!([]), json!({}))), Way::Here);
        assert_eq!(way(&program("edge", "linux", json!([]), json!({}))), Way::Maker);
        assert_eq!(way(&program("vlc", "linux", json!([]), json!({}))), Way::Store("org.videolan.VLC"));
        assert_eq!(way(&program("python", "linux", json!([]), json!({}))), Way::Here);
        assert_eq!(way(&program("newer", "linux", json!([]), json!({}))), Way::Nothing);
        assert_eq!(way(&program("npp", "wine", own.clone(), json!({}))), Way::Wine);
        assert_eq!(way(&program("some", "unknown", own, json!({}))), Way::Wine);
        assert_eq!(way(&program("some2", "unknown", json!([]), json!({}))), Way::Nothing);
        assert_eq!(way(&program("git", "linux", json!([]), json!({}))), Way::Tool("/usr/bin/git"));
        let claude = program("claude", "linux", json!([]), json!({}));
        assert!(matches!(outcome(&claude, &way(&claude), &[]), ("ask", _, true)));
        // The Windows version is tried, and another program is only an offer beside it.
        let folder = json!([{ "kind": "program", "from": "C:\\P", "in": "data/p/1" }]);
        let paint = program("paint", "alternative", folder.clone(), json!({ "expect": "ask", "offer": "Pinta" }));
        assert_eq!(way(&paint), Way::Wine);
        assert!(matches!(outcome(&paint, &Way::Wine, &[]), ("ask", reason, true) if reason.ends_with("instead: Pinta")));
        let driver = program("driver", "unknown", folder, json!({ "expect": "no", "why": "It is a driver for Windows." }));
        assert_eq!(outcome(&driver, &way(&driver), &[]), ("no", "It is a driver for Windows.".into(), false));
        assert_eq!(way(&program("figma", "web", json!([]), json!({}))), Way::Web);
    }

    #[test]
    fn what_has_a_way_is_not_called_impossible() {
        let own = |id: &str, name: &str| program(id, "linux", json!([]), json!({ "name": name, "expect": "ask" }));
        for (id, state, look) in [("claude", "ask", true), ("claude-code", "ready", false), ("antigravity", "ask", true), ("teamviewer", "ask", true), ("docker", "ask", true), ("epic", "ask", true), ("sumatrapdf", "ready", false), ("davinci", "no", false), ("antigravity-ide", "no", false)] {
            let one = own(id, id);
            let (real, reason, asks) = outcome(&one, &way(&one), &[]);
            assert_eq!((real, asks), (state, look), "{id}");
            assert!(!reason.is_empty());
        }
        for (name, app) in [("PyCharm 2026.1", "com.jetbrains.PyCharm-Professional"), ("PyCharm Community Edition 2025.2", "com.jetbrains.PyCharm-Community"), ("JetBrains Rider 2026.1", "com.jetbrains.Rider"), ("IntelliJ IDEA 2026.1", "com.jetbrains.IntelliJ-IDEA-Ultimate")] {
            assert_eq!(way(&own("jetbrains", name)), Way::Store(app));
        }
        // One of them gets the settings. Nobody would miss the others by themselves.
        let several = own("jetbrains", "PyCharm 2026.1, WebStorm 2026.1, GoLand 2026.1");
        assert_eq!(way(&several), Way::Store("com.jetbrains.PyCharm-Professional"));
        let (state, words, look) = outcome(&several, &way(&several), &[]);
        assert_eq!((state, words.as_str(), look), ("ask", "Please open it and sign in once, and install these tools from the Store as well: WebStorm, GoLand", true));
        assert_eq!(outcome(&own("jetbrains", "PyCharm 2026.1"), &Way::Store("com.jetbrains.PyCharm-Professional"), &[]).1, "Please open it and sign in once");
        let toolbox = own("jetbrains", "JetBrains Toolbox");
        assert!(matches!(outcome(&toolbox, &way(&toolbox), &[]), ("ask", reason, false) if reason.contains("Store")));
        let folder = json!([{ "kind": "program", "from": "C:\\P", "in": "data/p/1" }]);
        assert_eq!(way(&program("sumatrapdf", "wine", folder, json!({}))), Way::Wine);
        let wsl = program("wsl", "none", json!([]), json!({ "expect": "no", "why": "It runs Linux inside Windows." }));
        assert_eq!(outcome(&wsl, &way(&wsl), &[]), ("no", "It runs Linux inside Windows.".into(), false));
        let files = "/.\n/usr/share/applications/maker-url-handler.desktop\n/usr/share/applications/maker.desktop\n/usr/share/doc/x.desktop\n";
        assert_eq!(starter_in(files).unwrap(), "/usr/share/applications/maker.desktop");
        assert_eq!(starter_in("/usr/bin/x\n"), None);
    }

    #[test]
    fn ready_is_only_said_when_it_is_known() {
        let state = |program: &Program, is_missing: bool| {
            let missing = vec![("D:\\x".to_owned(), "Why".to_owned()); usize::from(is_missing)];
            let (state, reason, look) = outcome(program, &way(program), &missing);
            assert!(state == "ready" || !reason.is_empty());
            (state, look)
        };
        assert_eq!(state(&program("vlc", "linux", json!([]), json!({})), false), ("ready", false));
        assert_eq!(state(&program("vlc", "linux", json!([]), json!({})), true), ("ask", false));
        assert_eq!(state(&program("telegram", "linux", json!([]), json!({})), false), ("ask", true));
        assert_eq!(state(&program("telegram", "linux", json!([]), json!({ "data": false })), false), ("ready", false));
        assert_eq!(state(&program("discord", "linux", json!([]), json!({ "expect": "ask", "why": "Sign in" })), false), ("ask", true));
        assert_eq!(state(&program("edge", "linux", json!([]), json!({ "signin": "signin/edge.uosmove" })), false), ("ask", false));
        assert_eq!(state(&program("newer", "linux", json!([]), json!({})), false), ("no", false));
        assert_eq!(state(&program("photoshop", "alternative", json!([]), json!({})), false), ("no", false));
        assert_eq!(state(&program("npp", "wine", json!([{ "kind": "program", "from": "C:\\N", "in": "data/npp/1" }]), json!({})), false), ("ask", true));
    }

    #[test]
    fn places_of_windows_are_on_drive_c() {
        let at = |from: &str| on_drive_c(from, "C:\\Users\\Sam", "live").unwrap().to_str().unwrap().to_owned();
        assert_eq!(at("c:\\users\\sam\\AppData\\Roaming\\X"), "users/live/AppData/Roaming/X");
        assert_eq!(at("D:\\Games\\X"), "Games/X");
        assert_eq!(at("C:\\Users\\Public\\Y"), "users/Public/Y");
        assert_eq!(at("C:\\Users\\Samuel\\Y"), "users/Samuel/Y");
        assert!(on_drive_c("C:\\", "C:\\Users\\Sam", "live").is_none() && on_drive_c("C:\\a\\..\\b", "", "live").is_none());
    }

    #[test]
    fn data_goes_where_the_app_looks_for_it() {
        let list = json!({ "version": 1, "programs": [{ "id": "vlc", "name": "VLC", "keep": true, "data": true, "way": "linux", "parts": [
            { "kind": "data", "from": "C:\\Users\\Sam\\AppData\\Roaming\\vlc", "to": "~/.config/vlc", "in": "data/vlc/1" },
            { "kind": "data", "from": "Q:\\gone", "to": "~/.config/gone", "in": null }] }] });
        let made = Made::new("data", &list, &[("data/vlc/1/vlcrc", "x")]);
        let package = Package::open(&made.package()).unwrap();
        let (stock, one) = (Stock { sums: package.sums().unwrap(), copies: Copies::default() }, &package.programs[0]);
        let place = |only: Option<&[String]>| place_data(&package, &stock, one, &way(one), &made.home(), only, &mut |_| true).unwrap().missing;
        // What is on another drive comes later.
        assert_eq!(place(None), []);
        let missing = place(Some(&["Q:\\gone".to_owned()]));
        assert_eq!(missing.iter().map(|one| one.0.as_str()).collect::<Vec<_>>(), ["Q:\\gone"]);
        // The person learns which drive to connect.
        assert!(missing[0].1.contains("drive Q") && lacking(&missing).contains("Q:\\gone"));
        let file = made.home().join(".var/app/org.videolan.VLC/config/vlc/vlcrc");
        assert_eq!(fs::read_to_string(&file).unwrap(), "x");
        // What the person has changed since then stays when only the rest is looked for.
        fs::write(&file, "own").unwrap();
        assert_eq!(place(Some(&["Q:\\gone".to_owned()])), missing);
        assert_eq!(fs::read_to_string(&file).unwrap(), "own");
    }

    #[test]
    fn a_damaged_part_does_not_stop_the_others() {
        let part = |number: u8| json!({ "kind": "data", "from": format!("C:\\App\\{number}"), "to": format!("~/.app/{number}"), "in": format!("data/x/{number}") });
        let list = json!({ "version": 1, "programs": [{ "id": "x", "name": "X", "keep": true, "data": true, "way": "linux", "parts": [part(1), part(2), part(3)] }] });
        let made = Made::new("damaged-part", &list, &[("data/x/1/a", "a"), ("data/x/2/b", "b"), ("data/x/3/c", "c")]);
        let package = Package::open(&made.package()).unwrap();
        let (stock, one) = (Stock { sums: package.sums().unwrap(), copies: Copies::default() }, &package.programs[0]);
        fs::write(made.package().join("data/x/1/a"), "z").unwrap();
        let place = || place_data(&package, &stock, one, &Way::Here, &made.home(), None, &mut |_| true).unwrap();
        let came = place();
        assert!(came.missing.len() == 1 && came.missing[0].0 == "C:\\App\\1" && came.missing[0].1.contains("damaged"), "{came:?}");
        assert!(fs::read_dir(made.home().join(".app")).unwrap().count() == 2, "nothing of it stays");
        assert!(!made.home().join(".app/1").exists() && made.home().join(".app/2/b").is_file() && made.home().join(".app/3/c").is_file());
        // Windows is still there, so it comes from there.
        let old = made.0.join("old");
        fs::create_dir_all(old.join("app/1")).unwrap();
        fs::write(old.join("app/1/a"), "from Windows").unwrap();
        kept::OLD.set(Some(old));
        let came = place();
        kept::OLD.set(None);
        assert!(came.missing.is_empty(), "{came:?}");
        assert_eq!(fs::read_to_string(made.home().join(".app/1/a")).unwrap(), "from Windows");
    }

    /// Programs and kept files in both orders, on a disk that the script which starts this has made. It
    /// says in SHARES whether that disk can share what is in files.
    #[test]
    #[ignore = "needs a disk for this alone, and HOME on it"]
    fn what_is_needed_twice_takes_its_room_once() {
        const SIZE: u64 = 100 << 20;
        let (home, shares) = (home(), std::env::var("SHARES").unwrap() == "yes");
        assert!(home.starts_with("/root/mh-shared"), "only with a home folder for this");
        let list = json!({ "version": 1, "from": { "drive": "C", "serial": "AABB-CCDD", "user": "C:\\Users\\Sam" },
            "files": [{ "from": "C:\\Users\\Sam\\AppData", "keep": true, "to": "~/.local/share/universal-os/from-windows/Sam/AppData", "place": "stays", "in": null }],
            "programs": [
                { "id": "vlc", "name": "VLC", "keep": true, "data": true, "way": "linux", "parts": [{ "kind": "data", "from": "C:\\Users\\Sam\\AppData\\Roaming\\vlc", "to": "~/.config/vlc", "in": null }] },
                { "id": "npp", "name": "Notes", "keep": true, "data": true, "way": "wine", "parts": [{ "kind": "program", "from": "C:\\Users\\Sam\\AppData\\Local\\Npp", "to": null, "in": "data/npp/1" }] }] });
        let content = |seed: u8| (0..SIZE as usize).map(|at| (at as u32).wrapping_mul(2_654_435_761).to_le_bytes()[3] ^ seed).collect::<Vec<u8>>();
        let made = Made::new("twice", &list, &[]);
        let (old, app) = (made.0.join("old"), made.0.join("old/Users/Sam/AppData"));
        for (path, seed) in [("Roaming/vlc/large.db", 1), ("Local/Npp/npp.exe", 2)] {
            fs::create_dir_all(app.join(path).parent().unwrap()).unwrap();
            fs::write(app.join(path), content(seed)).unwrap();
        }
        fs::create_dir_all(made.package().join("data/npp/1")).unwrap();
        fs::copy(app.join("Local/Npp/npp.exe"), made.package().join("data/npp/1/npp.exe")).unwrap();
        let time = app.join("Local/Npp/npp.exe").metadata().unwrap().modified().unwrap();
        fs::File::options().write(true).open(made.package().join("data/npp/1/npp.exe")).unwrap().set_modified(time).unwrap();
        fs::write(made.package().join("files.sha256"), format!("{}  data/npp/1/npp.exe\n", super::super::package::sum_of(&content(2)[..], |_| ()).unwrap())).unwrap();
        let package = Package::open(&made.package()).unwrap();
        kept::OLD.set(Some(old));
        let room = || {
            crate::run::run("sync", &[], 60).unwrap();
            place::room(&home)
        };
        let drive = home.join(".local/share/universal-os/windows/moved-npp/wine/drive_c");
        let programs = || {
            let stock = Stock { sums: package.sums().unwrap(), copies: Copies::kept(&package, &home, &kept::folder()) };
            let (vlc, npp) = (&package.programs[0], &package.programs[1]);
            fs::create_dir_all(drive.join("users/live")).unwrap();
            assert!(place_data(&package, &stock, vlc, &way(vlc), &home, None, &mut |_| true).unwrap().missing.is_empty());
            assert!(place_on_drive(&package, &stock, npp, (&drive, "live"), &["C:\\Users\\Sam\\AppData\\Local\\Npp".into()], &mut |_| true).unwrap().missing.is_empty());
        };
        let files = || assert_eq!(kept::move_all(&package, Vec::new(), Value::Null, Vec::new(), places_of_programs(&package, package.sums().unwrap()), &mut |_| true).unwrap()["complete"], true);
        let places = [home.join(".var/app/org.videolan.VLC/config/vlc/large.db"), drive.join("users/live/AppData/Local/Npp/npp.exe"),
            home.join(".local/share/universal-os/from-windows/Sam/AppData/Roaming/vlc/large.db"), home.join(".local/share/universal-os/from-windows/Sam/AppData/Local/Npp/npp.exe")];
        let orders: [(&str, &dyn Fn(), &dyn Fn()); 2] = [("programs first", &programs, &files), ("kept files first", &files, &programs)];
        for (name, first, second) in orders {
            let start = room();
            first();
            let middle = room();
            second();
            let end = room();
            println!("{name}: the first took {} MB, the second {} MB", start.saturating_sub(middle) >> 20, middle.saturating_sub(end) >> 20);
            assert!(start - middle > 2 * SIZE * 9 / 10);
            assert_eq!(middle.saturating_sub(end) < SIZE / 10, shares);
            assert!(places.iter().all(|place| place.metadata().unwrap().len() == SIZE));
            println!("{}", crate::run::run("sh", &["-c", "command -v btrfs >/dev/null && btrfs filesystem du --raw \"$@\" 2>&1 || true", "sh", places[0].to_str().unwrap(), places[2].to_str().unwrap(), places[1].to_str().unwrap(), places[3].to_str().unwrap()], 60).unwrap());
            // One of them changes, in the middle of the file as well.
            for (changed, other, seed) in [(0, 2, 1), (3, 1, 2)] {
                use std::os::unix::fs::FileExt;
                fs::File::options().write(true).open(&places[changed]).unwrap().write_all_at(b"changed here", SIZE / 2).unwrap();
                assert!(fs::read(&places[other]).unwrap() == content(seed), "the other one stays");
                assert!(fs::read(&places[changed]).unwrap() != content(seed));
            }
            for folder in [".var", ".local"] {
                fs::remove_dir_all(home.join(folder)).unwrap();
            }
            room();
        }
        kept::OLD.set(None);
    }

    /// A home folder, a Windows drive with a package, and another drive D with two parts of 3 and 100 bytes.
    struct Drives {
        made: Made,
        package: Package,
    }

    impl Drives {
        fn new(name: &str) -> Self {
            let list = json!({ "version": 1, "from": { "drive": "C", "serial": "AABB-CCDD", "user": "C:\\Users\\Sam" },
                "files": [{ "from": "C:\\Users\\Sam\\Docs", "keep": true, "to": "~/Docs", "place": "stays", "in": null }],
                "programs": [
                    { "id": "python", "name": "Large", "keep": true, "data": true, "way": "linux", "parts": [
                        { "kind": "data", "from": "D:\\Large", "to": "~/Large", "in": null }, { "kind": "data", "from": "C:\\Users\\Sam\\Set", "to": "~/.set", "in": "data/large/1" }] },
                    { "id": "ffmpeg", "name": "Small", "keep": true, "data": true, "way": "linux", "parts": [{ "kind": "data", "from": "D:\\Small", "to": "~/Small", "in": null }] }] });
            let made = Made::new(name, &list, &[("data/large/1/a", "set")]);
            for (path, size) in [("old/Users/Sam/Docs/plan", 10), ("d/Large/one", 60), ("d/Large/two", 40), ("d/Small/a", 3)] {
                let path = made.0.join(path);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "x".repeat(size)).unwrap();
            }
            fs::create_dir_all(made.home()).unwrap();
            crate::files::HOME.set(Some(made.home()));
            kept::OLD.set(Some(made.0.join("old")));
            kept::OTHERS.set(vec![made.0.join("d")]);
            let package = Package::open(&made.package()).unwrap();
            Drives { made, package }
        }

        fn round(&self, room: u64) -> Short {
            self.round_of(&self.package, room)
        }

        fn round_of(&self, package: &Package, room: u64) -> Short {
            place::tests::ROOM.set(Some(place::RESERVE + room));
            let mut short = Short::default();
            run(package, &mut short).unwrap();
            place::take_needed();
            short
        }

        fn is_here(&self, path: &str) -> bool {
            self.made.home().join(path).exists()
        }

        fn items(&self) -> [Value; 2] {
            ["python", "ffmpeg"].map(|id| read()["items"][id].clone())
        }
    }

    impl Drop for Drives {
        fn drop(&mut self) {
            crate::files::HOME.set(None);
            kept::OLD.set(None);
            kept::OTHERS.set(Vec::new());
            super::super::package::tests::CHOSEN.set(None);
            place::tests::ROOM.set(Some(u64::MAX / 2));
        }
    }

    #[test]
    fn parts_on_other_drives_wait_for_room_while_windows_can_go() {
        let drives = Drives::new("later");
        let short = drives.round(50);
        assert_eq!((short.now, short.later), (None, Some(100)));
        // Everything else is here, and the part that fits too. Nothing half of the other one is.
        assert!(drives.is_here("Docs/plan") && drives.is_here(".set/a") && drives.is_here("Small/a"));
        assert!(!fs::read_dir(drives.made.home()).unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().contains("moving")));
        let [large, small] = drives.items();
        assert_eq!(large["later"], json!([{ "from": "D:\\Large", "bytes": 100, "why": ROOM, "waits": true }]));
        assert!(large["state"] == "waiting" && large["why"].as_str().unwrap().contains("still on drive D"), "{large}");
        assert!(small["state"] == "ready" && small["later"] == json!([]), "{small}");
        assert!(held("python").is_some() && held("ffmpeg").is_none());
        // Windows can go: this has nothing to do with it.
        let known = kept::state();
        assert!(known["complete"] == true && known["left"] == json!([]), "{known}");
        assert_eq!(known["programs"][0]["state"], "waiting");
        assert_eq!(known["programs"][1]["state"], "ready");

        // It goes, and the package with it. The Windows of another computer is something else.
        let folder = drives.made.0.join("notes");
        fs::create_dir_all(&folder).unwrap();
        super::super::package::tests::CHOSEN.set(Some(folder.join("move.json")));
        let gone = |serial: &str| fs::write(folder.join("windows.json"), json!({ "version": 1, "state": "done", "serial": serial }).to_string()).unwrap();
        gone("0123456701234567");
        assert!(!super::super::package::is_over(&drives.package));
        gone("01234567AABBCCDD");
        assert!(super::super::package::is_over(&drives.package));
        fs::remove_dir_all(drives.made.package()).unwrap();
        fs::remove_dir_all(drives.made.0.join("old")).unwrap();
        kept::OLD.set(Some(drives.made.0.join("old")));
        let rest = super::super::package::rest().unwrap().unwrap();
        assert_eq!((rest.mark(), rest.programs.len()), (drives.package.mark(), 1));
        assert_eq!(drives.round_of(&rest, 99).later, Some(100));
        assert!(!drives.is_here("Large"));
        // Now there is room.
        assert_eq!(drives.round_of(&rest, 100).later, None);
        assert!(drives.is_here("Large/one") && drives.is_here("Large/two") && drives.is_here(".set/a"));
        let [large, _] = drives.items();
        assert!(large["state"] == "ready" && large["later"] == json!([]), "{large}");
        assert!(held("python").is_none() && super::super::package::rest().unwrap().is_none());
        assert_eq!(kept::state()["complete"], true);
    }

    #[test]
    fn parts_on_other_drives_take_no_room_from_the_rest() {
        let drives = Drives::new("order");
        // The small part would fit, but a kept file does not yet.
        let short = drives.round(5);
        assert_eq!(short.now, Some(10));
        assert!(!drives.is_here("Docs/plan") && !drives.is_here("Small"));
        let [_, small] = drives.items();
        assert_eq!(small["later"][0]["bytes"], 3);
        assert!(small["state"] == "waiting" && kept::state()["complete"] == false);
        let short = drives.round(1000);
        assert_eq!((short.now, short.later), (None, None));
        assert!(drives.is_here("Docs/plan") && drives.is_here("Small/a") && drives.is_here("Large/two") && kept::state()["complete"] == true);
        // What the person changes after that stays.
        fs::write(drives.made.home().join("Small/a"), "mine").unwrap();
        drives.round(1000);
        assert_eq!(fs::read_to_string(drives.made.home().join("Small/a")).unwrap(), "mine");
    }

    #[test]
    fn a_drive_that_is_not_there_stays_on_the_list() {
        let drives = Drives::new("away");
        let others = kept::OTHERS.take();
        for _ in 0..2 {
            let short = drives.round(1000);
            assert_eq!((short.now, short.later), (None, None));
            let [large, _] = drives.items();
            assert!(large["state"] == "ask" && large["later"][0]["waits"] == false, "{large}");
            assert!(large["later"][0]["why"].as_str().unwrap().contains("connect this drive"));
            assert!(kept::state()["complete"] == true && super::super::package::rest().unwrap().unwrap().programs.len() == 2);
        }
        kept::OTHERS.set(others);
        drives.round(1000);
        assert!(drives.is_here("Large/one") && drives.items().iter().all(|item| item["state"] == "ready"));
    }

    #[test]
    fn protected_items_stay_when_a_part_comes_to_their_place() {
        let drives = Drives::new("opened");
        let home = drives.made.home();
        fs::create_dir_all(home.join("Large")).unwrap();
        fs::write(home.join("Large/one"), "opened with the password").unwrap();
        change(|all| all["places"] = json!([home.join("Large/one"), home.join("Other/x")])).unwrap();
        drives.round(1000);
        assert_eq!(fs::read_to_string(home.join("Large/one")).unwrap(), "opened with the password");
        assert_eq!(home.join("Large/two").metadata().unwrap().len(), 40);
    }

    #[test]
    fn a_package_without_its_deleted_sign_ins_is_whole() {
        let drives = Drives::new("forget");
        let list = json!({ "version": 1, "made": "1", "programs": [
            { "id": "edge", "name": "Edge", "keep": true, "data": true, "way": "linux", "signin": "signin/edge-1.uosmove" },
            { "id": "chrome", "name": "Chrome", "keep": true, "data": true, "way": "linux", "signin": "signin/chrome-1.uosmove" }] });
        let made = Made::new("forget-files", &list, &[("signin/edge-1.uosmove", "x"), ("signin/chrome-1.uosmove", "y")]);
        let package = Package::open(&made.package()).unwrap();
        forget(&package, "edge").unwrap();
        // It counts until it is really gone.
        assert_eq!(package.sums().unwrap().len(), 2);
        fs::remove_file(made.package().join("signin/edge-1.uosmove")).unwrap();
        assert_eq!(package.check_names().unwrap().0, 1);
        assert_eq!(package.check(|_, _| ()).unwrap(), 1);
        // Another package in between changes nothing about this.
        begin_with(&drives.package, false).unwrap();
        assert!(package.check_names().is_ok());
        fs::remove_file(made.package().join("signin/chrome-1.uosmove")).unwrap();
        assert!(package.check_names().unwrap_err().contains("missing: signin/chrome"));
    }

    #[test]
    fn protected_items_stay_when_a_program_is_brought_once_more() {
        let drives = Drives::new("opened-again");
        let home = drives.made.home();
        drives.round(1000);
        fs::write(home.join(".set/key"), "opened with the password").unwrap();
        fs::write(home.join(".set/a"), "changed").unwrap();
        change(|all| {
            all["places"] = json!([home.join(".set/key")]);
            all["items"]["python"] = anew(&all["items"]["python"], false);
        }).unwrap();
        drives.round(1000);
        assert_eq!(fs::read_to_string(home.join(".set/a")).unwrap(), "set");
        assert_eq!(fs::read_to_string(home.join(".set/key")).unwrap(), "opened with the password");
    }

    /// A finished space of a Windows program, as Wine leaves it.
    fn space_of(home: &Path, id: &str) -> PathBuf {
        let space = home.join(format!(".local/share/universal-os/windows/moved-{id}"));
        fs::create_dir_all(space.join("wine/drive_c/users/live")).unwrap();
        let about = json!({ "programs": [{ "id": format!("win-moved-{id}"), "name": "Notes", "exe": "C:\\Npp\\npp.exe", "folder": "Npp", "args": [] }] });
        fs::write(space.join("about.json"), about.to_string()).unwrap();
        space
    }

    #[test]
    fn settings_that_were_not_added_are_named() {
        let drives = Drives::new("settings");
        let key = "HKCU\\Software\\Npp";
        let list = json!({ "version": 1, "from": { "drive": "C", "serial": "AABB-CCDD", "user": "C:\\Users\\Sam" }, "programs": [
            { "id": "notes", "name": "Notes", "keep": true, "data": true, "way": "wine", "parts": [
                { "kind": "program", "from": "C:\\Npp", "to": null, "in": "data/notes/1" }, { "kind": "registry", "from": key, "to": null, "in": "data/notes/2/2.reg" }] }] });
        let made = Made::new("settings-notes", &list, &[("data/notes/1/notes.exe", "x"), ("data/notes/2/2.reg", "[HKEY_CURRENT_USER\\Software\\Npp]\r\n\"a\"=\"b\"\r\n")]);
        let package = Package::open(&made.package()).unwrap();
        let program = &package.programs[0];
        let stock = Stock { sums: package.sums().unwrap(), copies: Copies::default() };
        // The program has its space from an earlier package, and nothing is known about this one.
        space_of(&drives.made.home(), "notes");
        let missing = || place_windows(&package, &stock, program, &mut |_| true).unwrap().missing;
        // There is no Wine where the tests run.
        let first = missing();
        assert_eq!(first.iter().map(|(from, _)| from.as_str()).collect::<Vec<_>>(), [key]);
        // It is tried again as long as it is on the list.
        change(|all| all["items"]["notes"] = json!({ "missing": [{ "from": key, "why": first[0].1 }] })).unwrap();
        assert_eq!(missing(), first);
        // One that was brought before stays as the person has it now.
        change(|all| all["items"]["notes"] = json!({ "missing": [] })).unwrap();
        assert!(missing().is_empty());
        fs::write(made.package().join("data/notes/2/2.reg"), "other").unwrap();
        change(|all| all["items"]["notes"] = Value::Null).unwrap();
        assert_eq!(missing(), [(key.to_owned(), DAMAGED_SETTINGS.to_owned())]);
    }

    #[test]
    fn settings_come_from_the_drive_of_windows_without_a_package() {
        let drives = Drives::new("settings-old");
        let old = drives.made.home().join("old-windows");
        let mut own = crate::hive::tests::Made::default();
        own.text("Software\\Npp", "Place", "C:\\Npp\\notes");
        own.write(&old.join("Users/Sam/ntuser.dat"));
        let mut software = crate::hive::tests::Made::default();
        software.text("WOW6432Node\\Npp", "a", "b");
        software.write(&old.join("Windows/System32/config/SOFTWARE"));
        kept::OLD.set(Some(old));
        let part = |key: &str| json!({ "kind": "registry", "from": key, "to": null, "in": null });
        let list = json!({ "version": 1, "from": { "drive": "C", "serial": "AABB-CCDD", "user": "C:\\Users\\Sam" }, "programs": [
            { "id": "notes", "name": "Notes", "keep": true, "data": true, "way": "unknown", "parts": [
                part("HKCU\\Software\\Npp"), part("HKLM\\Software\\WOW6432Node\\Npp"), part("HKCU\\Software\\Nothing"), part("HKLM\\System\\x")] }] });
        let made = Made::new("settings-old-notes", &list, &[]);
        let package = Package::open(&made.package()).unwrap();
        let stock = Stock { sums: Sums::new(), copies: Copies::default() };
        let all: Vec<Option<Vec<u8>>> = package.programs[0].parts.iter().map(|part| settings_of(&package, &stock, part)).collect();
        assert_eq!(all.iter().map(Option::is_some).collect::<Vec<_>>(), [true, true, false, false]);
        let files: Vec<Vec<u8>> = all.into_iter().flatten().collect();
        let joined = registry::join(&files, &[("C:\\Npp".into(), "C:\\Here".into())]).unwrap();
        let text = String::from_utf16(&joined[2..].chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect::<Vec<_>>()).unwrap();
        assert!(text.contains("[HKEY_CURRENT_USER\\Software\\Npp]\r\n\"Place\"=\"C:\\\\Here\\\\notes\""), "{text}");
        assert!(text.contains("[HKEY_LOCAL_MACHINE\\Software\\WOW6432Node\\Npp]\r\n\"a\"=\"b\""), "{text}");
        kept::OLD.set(None);
    }

    #[test]
    fn protected_items_do_not_hide_what_is_missing() {
        let drives = Drives::new("hide");
        let list = json!({ "version": 1, "programs": [{ "id": "vlc", "name": "VLC", "keep": true, "data": true, "way": "linux" }] });
        let made = Made::new("hide-vlc", &list, &[]);
        let package = Package::open(&made.package()).unwrap();
        let entry = locked::tests::entry("0001", "vlc", Some("~/.config/vlc/key"), b"key", json!({}));
        let bring_with = |item: Value| {
            change(|all| *all = json!({ "version": 1, "items": { "vlc": item }, "sites": {} })).unwrap();
            let locked = locked::tests::folder(&made.0.join("locked"), &[(entry.clone(), b"key")]).unwrap();
            bring_locked(&package, &locked);
            assert!(has_item("0001") && drives.is_here(".var/app/org.videolan.VLC/config/vlc/key"));
            read()["items"]["vlc"].take()
        };
        let item = bring_with(json!({ "state": "ask", "why": "w", "missing": [{ "from": "C:\\x", "why": "w" }] }));
        assert!(item["look"] == false && item["why"].as_str().unwrap().contains("C:\\x"), "{item}");
        let item = bring_with(json!({ "state": "waiting", "why": "w", "later": [{ "from": "D:\\x", "bytes": 5, "why": NEXT, "waits": true }] }));
        assert!(item["state"] == "waiting" && item["look"] == false, "{item}");
        let item = bring_with(json!({ "state": "ready", "why": "" }));
        assert!(item["state"] == "ask" && item["look"] == true && item["why"] == LOOK, "{item}");
    }

    #[test]
    fn a_program_that_is_open_keeps_its_files() {
        let drives = Drives::new("open");
        let list = json!({ "version": 1, "programs": [{ "id": "vlc", "name": "VLC", "keep": true, "data": true, "way": "linux", "parts": [
            { "kind": "data", "from": "C:\\vlc", "to": "~/.config/vlc", "in": "data/vlc/1" }] }] });
        let made = Made::new("open-vlc", &list, &[("data/vlc/1/vlcrc", "x")]);
        let package = Package::open(&made.package()).unwrap();
        let (stock, one) = (Stock { sums: package.sums().unwrap(), copies: Copies::default() }, &package.programs[0]);
        apps::tests::OPEN.set(vec!["org.videolan.VLC".into()]);
        let first = bring(&package, &stock, one);
        complete(&package, &stock, one, &[("C:\\vlc".into(), "w".into())]).unwrap();
        let is_here = drives.is_here(".var/app/org.videolan.VLC/config/vlc/vlcrc");
        apps::tests::OPEN.set(Vec::new());
        assert_eq!(first, Err(CLOSE.to_owned()));
        assert!(!is_here);
        complete(&package, &stock, one, &[("C:\\vlc".into(), "w".into())]).unwrap();
        assert!(drives.is_here(".var/app/org.videolan.VLC/config/vlc/vlcrc"));
    }

    #[test]
    fn a_newer_package_of_the_same_computer_uses_the_same_profiles() {
        let _drives = Drives::new("profiles");
        let known = |made_at: &str, serial: &str| {
            let list = json!({ "version": 1, "made": made_at, "from": { "drive": "C", "serial": serial, "user": "C:\\Users\\Sam" } });
            let made = Made::new("profiles-of", &list, &[]);
            begin_with(&Package::open(&made.package()).unwrap(), false).unwrap()["profiles"].take()
        };
        let chosen = json!({ "brave/edge/Default": "Default", "brave/chrome/Default": "Profile 1" });
        known("1", "AABB-CCDD");
        change(|all| all["profiles"] = chosen.clone()).unwrap();
        assert_eq!(known("2", "AABB-CCDD"), chosen);
        assert_eq!(known("3", "1111-2222"), Value::Null);
    }

    #[test]
    fn a_package_of_another_computer_leaves_the_notes_about_this_windows() {
        let drives = Drives::new("two");
        begin_with(&drives.package, false).unwrap();
        drives.round(50);
        let own = drives.package.serial.clone();
        change(|all| all["seen"] = "own".into()).unwrap();
        change(|all| all["forgotten"]["other"] = json!(["signin/x"])).unwrap();
        let known = || (kept::state(), read()["items"].clone(), fs::read_to_string(kept::folder().join("kept.sha256")).unwrap(), fs::read_to_string(kept::folder().join("later.json")).unwrap());
        let before = known();
        assert!(before.0["complete"] == true && before.2.contains("Docs/plan"));

        let list = json!({ "version": 1, "made": "9", "from": { "drive": "C", "serial": "1111-2222", "user": "C:\\Users\\Eve" }, "files": [], "programs": [] });
        let made = Made::new("two-other", &list, &[]);
        let other = Package::open(&made.package()).unwrap();
        for _ in 0..2 {
            begin_with(&other, false).unwrap();
            assert!(kept::is_about(&other) && kept::state().is_null() && read()["items"] == json!({}));
            assert!(read()["seen"] == "own" && forgotten("other") == [PathBuf::from("signin/x")]);
            save_rest(&other).unwrap();
            // The rest of the first one is not forgotten, and neither is that everything else is here.
            let rest = super::super::package::rest().unwrap().unwrap();
            assert_eq!((rest.serial.as_str(), rest.mark()), (own.as_str(), drives.package.mark()));
            assert!(kept::is_done(&own) && !kept::is_done(&other.serial));
            begin_with(&rest, false).unwrap();
            assert_eq!(known(), before);
        }
        // The power goes between the two steps.
        begin_with(&other, false).unwrap();
        fs::rename(kept::folder(), kept::folder().with_file_name("move-11112222")).unwrap();
        assert!(kept::is_done(&own));
        seen("later").unwrap();
        begin_with(&drives.package, false).unwrap();
        assert_eq!((known(), read()["seen"].clone()), (before, "later".into()));
    }

    #[test]
    fn what_a_windows_program_misses_stays_known_after_a_power_cut() {
        let drives = Drives::new("cut");
        let list = json!({ "version": 1, "from": { "drive": "C", "serial": "AABB-CCDD", "user": "C:\\Users\\Sam" }, "programs": [
            { "id": "npp", "name": "Notes", "keep": true, "data": true, "way": "wine", "parts": [{ "kind": "program", "from": "C:\\Npp", "to": null, "in": "data/npp/1" }] }] });
        let made = Made::new("cut-npp", &list, &[("data/npp/1/npp.exe", "x"), ("data/npp/1/notes.db", "notes")]);
        let package = Package::open(&made.package()).unwrap();
        let program = &package.programs[0];
        // The package is damaged, and the old drive does not have the file.
        fs::write(made.package().join("data/npp/1/notes.db"), "other").unwrap();
        let stock = Stock { sums: package.sums().unwrap(), copies: Copies::default() };
        let space = space_of(&drives.made.home(), "npp");
        let notes = "C:\\Npp\\notes.db";
        let known = json!({ "state": "waiting", "missing": [{ "from": notes, "why": "w" }, { "from": "HKCU\\Npp", "why": DAMAGED_SETTINGS }] });
        change(|all| all["items"]["npp"] = known).unwrap();
        let names = || place_windows(&package, &stock, program, &mut |_| true).unwrap().missing.into_iter().map(|(from, _)| from).collect::<Vec<_>>();
        assert_eq!(names(), [notes, "HKCU\\Npp"]);
        // Also when the person asks for it once more.
        change(|all| all["items"]["npp"] = anew(&all["items"]["npp"], wine::adopted("npp").is_some())).unwrap();
        assert_eq!(names(), [notes, "HKCU\\Npp"]);
        // Nothing is known about it, so everything is compared, and what is not there comes.
        change(|all| all["items"]["npp"] = Value::Null).unwrap();
        assert_eq!(names(), ["C:\\Npp"]);
        fs::write(made.package().join("data/npp/1/notes.db"), "notes").unwrap();
        assert!(names().is_empty());
        assert_eq!(fs::read_to_string(space.join("wine/drive_c/Npp/notes.db")).unwrap(), "notes");
        assert_eq!(anew(&json!({ "opened": true, "missing": [1] }), false), json!({ "state": "waiting", "why": "", "look": false, "opened": true }));
    }

    #[test]
    fn a_file_inside_of_a_part_can_be_fetched_alone() {
        let one = program("x", "linux", json!([{ "kind": "data", "from": "C:\\App", "to": "~/.app", "in": null }, { "kind": "data", "from": "C:\\App\\Two", "to": "~/two", "in": "data/x/2" }]), json!({}));
        let parts = wanted(&one, Some(&["c:\\app\\in\\a.db".to_owned(), "C:\\App\\two\\b".to_owned(), "C:\\Apple".to_owned()]));
        assert_eq!(parts.iter().map(|part| part.to.clone().unwrap()).collect::<Vec<_>>(), [Path::new(".app/in/a.db"), Path::new("two/b")]);
        assert_eq!(parts[1].inside, Some("data/x/2/b".into()));
        assert_eq!(wanted(&one, None).len(), 2);
    }

    #[test]
    fn music_of_a_program_that_is_a_page_here_comes_along() {
        for (id, way_of, target) in [("apple-music", "web", "Apple Music on the web"), ("visual-studio", "alternative", "Visual Studio Code"), ("odd", "unknown", "")] {
            let to = format!("~/From Windows/Programs/{id}/1/iTunes");
            let list = json!({ "version": 1, "programs": [{ "id": id, "name": id, "keep": true, "data": true, "way": way_of, "target": target,
                "parts": [{ "kind": "data", "from": "C:\\Users\\Sam\\Music\\iTunes", "to": to, "in": "data/x/1" }] }] });
            let made = Made::new(&format!("page-{id}"), &list, &[("data/x/1/song", "la")]);
            let package = Package::open(&made.package()).unwrap();
            let one = &package.programs[0];
            assert!(place_data(&package, &Stock { sums: package.sums().unwrap(), copies: Copies::default() }, one, &way(one), &made.home(), None, &mut |_| true).unwrap().missing.is_empty());
            assert_eq!(fs::read_to_string(made.home().join(&to[2..]).join("song")).unwrap(), "la");
            assert!(outcome(one, &way(one), &[]).1.contains("From Windows"));
        }
        assert!(PAGES.iter().all(|(id, page)| page.starts_with("https://") && page.ends_with('/') && self::page(id).is_some()));
    }

    #[test]
    fn protected_items_are_named_until_they_are_in_place() {
        let list = json!({ "version": 1, "programs": [{ "id": "git", "name": "Git", "keep": true, "data": true, "way": "linux" }] });
        let made = Made::new("protected", &list, &[("locked/index", "x")]);
        let package = Package::open(&made.package()).unwrap();
        let names = |locked: Value| unfinished(&package, &json!({ "items": { "git": { "state": "ready" } }, "locked": locked })).into_iter().map(|(name, _)| name).collect::<Vec<_>>();
        assert_eq!(names(Value::Null), ["Protected items"]);
        assert_eq!(names(json!({ "done": [], "left": [{ "blob": "1", "from": "C:\\k", "why": "w" }] })), ["C:\\k"]);
        assert!(names(json!({ "done": ["1"], "left": [] })).is_empty());
        // The person opened it and missed something.
        let items = json!({ "git": { "state": "ask", "why": "w", "reported": true } });
        assert_eq!(unfinished(&package, &json!({ "items": items, "locked": { "left": [] } })), [("Git".to_owned(), "You reported that something is missing".to_owned())]);
        assert_eq!(states(&package, &items), json!([{ "id": "git", "name": "Git", "state": "ask", "why": "w", "signins": "none" }]));
        assert_eq!(states(&package, &Value::Null)[0]["state"], "waiting");
    }

    /// The installer has seen the package on a disk that is not connected now.
    #[test]
    fn sign_ins_in_a_package_that_is_not_connected_are_named() {
        let list = |locked: bool| json!({ "version": 1, "made": "m", "from": { "drive": "C", "serial": "AABBCCDD" }, "locked": locked, "files": [], "programs": [
            { "id": "edge", "name": "Edge", "keep": true, "data": true, "way": "linux", "parts": [], "signin": [{ "in": "signin/edge-1.uosmove", "folder": "Default" }] },
            { "id": "git", "name": "Git", "keep": true, "data": true, "way": "linux", "parts": [], "signin": [] },
            { "id": "chrome", "name": "Chrome", "keep": true, "data": false, "way": "linux", "parts": [], "signin": "signin/chrome-1.uosmove" }] });
        let package = super::super::package::only_choices(list(true)).unwrap();
        let ready = |edge: Value| json!({ "edge": edge, "git": { "state": "ready" }, "chrome": { "state": "ready" } });
        let names = |package: &Package, known: Value| unfinished(package, &known).into_iter().map(|(name, _)| name).collect::<Vec<_>>();
        assert_eq!(names(&package, json!({ "items": ready(json!({ "state": "ask" })) })), ["Protected items", "Edge"]);
        assert_eq!(states(&package, &ready(json!({ "state": "ask" })))[0]["signins"], "waiting");
        // It was connected before, and all of it is here.
        assert!(names(&package, json!({ "items": ready(json!({ "state": "ask", "opened": true })), "locked": { "done": ["1"], "left": [] } })).is_empty());
        let open = json!({ "items": ready(json!({ "state": "ask", "opened": true })), "locked": { "left": [{ "blob": "1", "from": "C:\\k", "why": "w" }] } });
        assert_eq!(names(&package, open), ["C:\\k"]);
        let package = super::super::package::only_choices(list(false)).unwrap();
        assert_eq!(names(&package, json!({ "items": ready(json!({ "state": "ask" })) })), ["Edge"]);
    }

    #[test]
    fn what_is_only_on_the_old_drive_is_named() {
        let list = json!({ "version": 1, "from": { "drive": "C" }, "programs": [
            { "id": "a", "name": "A", "keep": true, "data": true, "way": "linux", "signin": "signin/a.uosmove" }, { "id": "b", "name": "B", "keep": true, "data": true, "way": "linux" }] });
        let made = Made::new("unfinished", &list, &[("signin/a.uosmove", "x")]);
        let package = Package::open(&made.package()).unwrap();
        let names = |items: Value| unfinished(&package, &json!({ "items": items })).into_iter().map(|(name, _)| name).collect::<Vec<_>>();
        assert_eq!(names(json!({})), ["A", "B"]);
        assert_eq!(names(json!({ "a": { "state": "ask" }, "b": { "state": "working" } })), ["A", "B"]);
        assert_eq!(names(json!({ "a": { "state": "ask", "opened": true }, "b": { "state": "ready", "missing": [{ "from": "C:\\x", "why": "w" }] } })), ["C:\\x"]);
        // A part on another drive has nothing to do with Windows, also while its program waits for it.
        let later = json!([{ "from": "D:\\y", "bytes": 5, "why": "w", "waits": true }]);
        assert!(names(json!({ "a": { "state": "ask", "opened": true }, "b": { "state": "waiting", "later": later } })).is_empty());
        assert!(names(json!({ "a": { "state": "ask", "opened": true }, "b": { "state": "no", "missing": [] } })).is_empty());
        fs::remove_file(made.package().join("signin/a.uosmove")).unwrap();
        assert!(names(json!({ "a": { "state": "ready" }, "b": { "state": "ready" } })).is_empty());
    }

    /// The whole way of a package on a real drive of Windows, which the script that starts this makes.
    #[test]
    #[ignore = "needs a drive with a package, and writes to the home folder that HOME names"]
    fn a_whole_move() {
        assert!(home().starts_with("/tmp"), "only with a home folder for this");
        let stop_now = || drop(stop());
        let wait = |ends: bool| {
            for turn in 0.. {
                std::thread::sleep(Duration::from_millis(50));
                if ends && turn == 4 {
                    stop_now();
                }
                if !BUSY.load(Ordering::Relaxed) {
                    return state();
                }
            }
            unreachable!()
        };
        let package = || super::super::package::find().unwrap().expect("no package was found");
        println!("found: {}", package().view());
        println!("checked: {:?}", package().check(|_, _| ()));
        let begun = fs::read_to_string(note()).is_ok();
        start(package(), &[]).unwrap();
        println!("stopped: {}", wait(!begun)["kept"]["paths"]);
        start(package(), &[]).unwrap();
        println!("after it went on: {}", wait(false));
        if let Ok(word) = std::env::var("UOS_WORD") {
            println!("with a wrong password: {:?}", unlock(&package(), "wrong"));
            unlock(&package(), &word).unwrap();
            start(package(), &[]).unwrap();
            println!("protected items: {}", wait(false)["locked"]);
        }
        for one in state()["kept"]["left"].as_array().unwrap().clone() {
            kept::give(one["from"].as_str().unwrap()).unwrap();
        }
        start(package(), &[]).unwrap();
        let end = wait(false);
        println!("after the decisions: complete {}, left {}", end["kept"]["complete"], end["kept"]["left"]);
        println!("changed since: {:?}", kept::changed());
    }
}
