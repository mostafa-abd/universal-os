//! The programs of a Windows that is not running: which ones are installed, where each keeps its files
//! and its data, and how it comes along. It follows the program for Windows, see
//! migration/windows/Programs.ps1 and Move-Package.ps1, so that both make the same list. Only the
//! registry of Windows and the names of files are read, and nothing is changed.

use crate::hive::{Hive, Key};
use crate::kept::{find, items, main_person, names_in, Unclear};
use crate::main_file;
use crate::program_folder::{is_inside, Folders};
use regex_lite::Regex;
use ring::digest::{digest, SHA256};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// What is known about programs. The program for Windows reads the same file.
const MAP: &str = include_str!("../../../../migration/app-map.json");
const UNINSTALL: &str = "Microsoft\\Windows\\CurrentVersion\\Uninstall";
const STORE: &str = "Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";
/// Where the Windows version of a program lives in the new system.
const SPACES: &str = "~/.local/share/universal-os/windows";
/// A list of a program of the store is short.
const LONGEST_MANIFEST: u64 = 4 << 20;

/// Apps that come with Windows are part of Windows.
const BUILT_IN: &str = r"^(windows\.|Microsoft\.(Windows|Xbox|Bing|Zune|Gaming|MSPaint|Paint|Office\.OneNote|MicrosoftEdge|MicrosoftOfficeHub|MicrosoftSolitaire|MicrosoftStickyNotes|Microsoft3DViewer|MixedReality|People|Getstarted|GetHelp|ScreenSketch|SkypeApp|StorePurchase|Wallet|YourPhone|PowerAutomate|Todos|OutlookForWindows|Copilot|549981C3F5F10)|microsoft\.windowscommunicationsapps|MicrosoftWindows\.|Clipchamp|MicrosoftCorporationII\.)";
/// Names that many programs use would find the folders of others.
const COMMON: [&str; 21] = [
    "app", "bin", "setup", "update", "updater", "launcher", "uninstall", "uninst", "unins000", "helper", "microsoft", "windows", "google", "common", "temp",
    "programs", "packages", "python", "java", "node", "",
];

fn regex(text: &str) -> Regex {
    Regex::new(&format!("(?i){text}")).expect("the patterns are tried in a test")
}

/* ---------- What is known ---------- */

/// A pattern of the list. "A(?!X)" there means: A, but not A and X.
struct Test {
    is: Regex,
    not: Option<Regex>,
}

impl Test {
    fn new(text: &str) -> Self {
        let parts = text.split_once("(?!").and_then(|(before, rest)| rest.split_once(')').map(|(not, after)| (before, not, after)));
        match parts {
            Some((before, not, after)) => Test { is: regex(&format!("{before}{after}")), not: Some(regex(&format!("{before}{not}"))) },
            None => Test { is: regex(text), not: None },
        }
    }

    fn fits(&self, name: &str) -> bool {
        self.is.is_match(name) && !self.not.as_ref().is_some_and(|not| not.is_match(name))
    }
}

struct Map {
    programs: Vec<(Test, Value)>,
    /// Parts of other programs, by the name or by the family in the store.
    parts: Vec<Test>,
    families: Vec<Test>,
}

fn map() -> &'static Map {
    static ALL: OnceLock<Map> = OnceLock::new();
    ALL.get_or_init(|| {
        let all: Value = serde_json::from_str(MAP).expect("the list is read in a test");
        let list = |key: &str| all[key].as_array().cloned().unwrap_or_default();
        let test = |value: &Value| value.as_str().map(Test::new);
        Map {
            programs: list("programs").into_iter().filter_map(|one| Some((test(&one["match"])?, one))).collect(),
            parts: list("parts").iter().filter_map(|one| test(&one["match"])).collect(),
            families: list("parts").iter().filter_map(|one| test(&one["family"])).collect(),
        }
    })
}

/* ---------- What is installed ---------- */

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Kind {
    #[default]
    Desktop,
    /// A website that a browser has put into the list of programs.
    Web,
    Store,
}

#[derive(Clone, Debug, Default)]
struct Installed {
    name: String,
    version: String,
    kind: Kind,
    folder: Option<String>,
    publisher: String,
    /// The folder of the data of a program from the store.
    family: String,
}

/// A place with data of a program.
#[derive(Clone, Debug, PartialEq)]
struct Data {
    path: String,
    to: Option<String>,
    is_guess: bool,
    is_secret: bool,
}

/// Windows as it lies on its partition.
struct Old<'a> {
    root: &'a Path,
    drive: &'a str,
    /// "C:\Users\Mona"
    user: String,
    machine: Option<Hive>,
    own: Option<Hive>,
    classes: Option<Hive>,
}

fn leaf(path: &str) -> &str {
    path.trim_end_matches('\\').rsplit('\\').next().unwrap_or(path)
}

/// "VLC media player 3.0 (x64)" and "vlc-media-player" are the same name.
fn plain(name: &str) -> String {
    static NOISE: OnceLock<[Regex; 3]> = OnceLock::new();
    let noise = NOISE.get_or_init(|| [regex(r"\(.*?\)"), regex(r"\b(version|x64|x86|64-bit|32-bit)\b"), regex(r"\sv?\d+(\.\d+)*\b")]);
    let name = noise.iter().fold(name.to_owned(), |name, noise| noise.replace_all(&name, "").into_owned());
    name.chars().filter(|letter| letter.is_alphanumeric() || *letter == '+').flat_map(char::to_lowercase).collect()
}

/// A short mark out of a name, the same in every list.
fn mark(name: &str) -> String {
    digest(&SHA256, name.as_bytes()).as_ref()[..4].iter().map(|byte| format!("{byte:02x}")).collect()
}

fn id_of(name: &str) -> String {
    let id: String = name.chars().map(|letter| if letter.is_ascii_alphanumeric() { letter.to_ascii_lowercase() } else { '-' }).collect();
    let id = id.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    // The place of the program gets this name.
    if id.is_empty() || id.len() > 120 { format!("app-{}", mark(name)) } else { id }
}

impl<'a> Old<'a> {
    fn new(root: &'a Path, drive: &'a str) -> Self {
        let user = main_person(root).map(|name| format!("{drive}:\\Users\\{name}")).unwrap_or_default();
        let mut old = Old { root, drive, user, machine: None, own: None, classes: None };
        old.machine = old.hive(&format!("{drive}:\\Windows\\System32\\config\\SOFTWARE"));
        if !old.user.is_empty() {
            old.own = old.hive(&format!("{}\\NTUSER.DAT", old.user));
            old.classes = old.hive(&format!("{}\\AppData\\Local\\Microsoft\\Windows\\UsrClass.dat", old.user));
        }
        old
    }

    fn place(&self, path: &str) -> Option<PathBuf> {
        find(self.root, &names_in(path, self.drive)?)
    }

    fn hive(&self, path: &str) -> Option<Hive> {
        Hive::open(&self.place(path)?)
    }

    fn is_here(&self, path: &str) -> bool {
        path.get(..1).is_some_and(|letter| letter.eq_ignore_ascii_case(self.drive))
    }

    fn folders(&self, path: &str) -> Vec<String> {
        let all = self.place(path).map(|place| items(&place, &mut Unclear::default())).unwrap_or_default();
        all.into_iter().filter(|(_, is_folder)| *is_folder).map(|(name, _)| name).collect()
    }

    /// Puts folders in the place of names such as %APPDATA%. Nothing with an unknown name.
    fn expand(&self, text: &str) -> Option<String> {
        let mut out = String::new();
        let mut rest = text;
        while let Some((before, after)) = rest.split_once('%') {
            let (name, after) = after.split_once('%')?;
            let (user, drive) = (&self.user, self.drive);
            let folder = match name.to_lowercase().as_str() {
                "userprofile" => user.clone(),
                "appdata" => format!("{user}\\AppData\\Roaming"),
                "localappdata" => format!("{user}\\AppData\\Local"),
                "programdata" | "allusersprofile" => format!("{drive}:\\ProgramData"),
                "programfiles" | "programw6432" => format!("{drive}:\\Program Files"),
                "programfiles(x86)" => format!("{drive}:\\Program Files (x86)"),
                "systemroot" | "windir" => format!("{drive}:\\Windows"),
                "systemdrive" => format!("{drive}:"),
                "public" => format!("{drive}:\\Users\\Public"),
                _ => return None,
            };
            if folder.is_empty() {
                return None;
            }
            out += before;
            out += &folder;
            rest = after;
        }
        Some(out + rest)
    }

    /// Folders with things of the person and of many programs.
    fn common(&self) -> Vec<String> {
        let names = ["%USERPROFILE%", "%PUBLIC%", "%PUBLIC%\\Desktop", "%APPDATA%", "%LOCALAPPDATA%\\Programs", "%PROGRAMDATA%"];
        let mut all: Vec<String> = names.iter().filter_map(|name| self.expand(name)).collect();
        for name in ["Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos", "Saved Games", "OneDrive"] {
            all.extend(self.expand(&format!("%USERPROFILE%\\{name}")));
        }
        let moved = self.own.as_ref().and_then(|own| own.key("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders"));
        all.extend(moved.iter().flat_map(Key::values).filter_map(|value| self.expand(value.text().trim_end_matches('\\'))).filter(|path| path.contains(":\\")));
        all
    }

    /// Where a program is installed, if it has a folder of its own. What is on another drive cannot be
    /// looked for yet.
    fn folder_of(&self, key: &Key, folders: &Folders) -> Option<String> {
        let all = folders.of(key, |text| self.expand(text));
        let is_there = |folder: &&String| !self.is_here(folder) || self.place(folder).is_some_and(|place| place.is_dir());
        all.iter().find(is_there).or(all.first()).cloned()
    }

    /// Whether a folder has a file in it that can be the program.
    fn has_program(&self, folder: &str) -> bool {
        let mut open: Vec<(PathBuf, usize)> = self.place(folder).map(|place| (place, 0)).into_iter().collect();
        while let Some((place, depth)) = open.pop() {
            for (name, is_folder) in items(&place, &mut Unclear::default()) {
                if !is_folder && main_file::can_be_program(&name) {
                    return true;
                }
                if is_folder && depth < main_file::DEEPEST {
                    open.push((place.join(name), depth + 1));
                }
            }
        }
        false
    }

    fn listed(&self, list: Option<Key>, folders: &Folders, all: &mut Vec<Installed>) {
        static UPDATE: OnceLock<Regex> = OnceLock::new();
        for key in list.iter().flat_map(Key::keys) {
            let name = key.text("DisplayName").trim().to_owned();
            let start = key.text("UninstallString");
            let is_hidden = key.number("SystemComponent") == Some(1) || !key.text("ParentKeyName").is_empty() || !key.text("ReleaseType").is_empty() || start.is_empty();
            if name.is_empty() || is_hidden || UPDATE.get_or_init(|| regex(r"\bKB\d{6,}\b")).is_match(&name) {
                continue;
            }
            let is_web = start.contains(" --uninstall-app-id=");
            all.push(Installed {
                name,
                version: key.text("DisplayVersion"),
                kind: if is_web { Kind::Web } else { Kind::Desktop },
                folder: if is_web { None } else { self.folder_of(&key, folders) },
                publisher: key.text("Publisher").trim().to_owned(),
                family: String::new(),
            });
        }
    }

    /// The programs of the store that this person has.
    fn from_store(&self, all: &mut Vec<Installed>) {
        let (built_in, web) = (regex(BUILT_IN), regex(r"^[a-z0-9-]+(\.[a-z0-9-]+)+-[0-9A-F]{8}$"));
        for key in self.classes.as_ref().and_then(|classes| classes.key(STORE)).iter().flat_map(Key::keys) {
            // "Maker.App_1.2.3.0_x64__8wekyb3d8bbwe"
            let parts: Vec<&str> = key.name.split('_').collect();
            let [name, version, .., maker] = parts[..] else { continue };
            let folder = key.text("PackageRootFolder");
            if built_in.is_match(name) || is_inside(&folder, &format!("{}:\\Windows", self.drive)) {
                continue;
            }
            let manifest = self.place(&format!("{folder}\\AppxManifest.xml")).filter(|place| place.metadata().is_ok_and(|about| about.len() <= LONGEST_MANIFEST));
            let manifest = manifest.and_then(|place| std::fs::read_to_string(place).ok()).unwrap_or_default();
            // Libraries, and packs of pictures and languages, cannot be started.
            if !manifest.contains("<Application ") || manifest.contains("AppListEntry=\"none\"") && !manifest.contains("AppListEntry=\"default\"") {
                continue;
            }
            all.push(Installed {
                name: title_of(&key.text("DisplayName"), &manifest, name),
                version: version.to_owned(),
                kind: if web.is_match(name) { Kind::Web } else { Kind::Store },
                family: format!("{name}_{maker}"),
                ..Installed::default()
            });
        }
    }

    fn installed(&self) -> Vec<Installed> {
        let mut all = Vec::new();
        let folders = Folders::new(self.machine.as_ref(), self.classes.as_ref(), self.drive, self.common());
        let machine = |path: &str| self.machine.as_ref().and_then(|hive| hive.key(path));
        self.listed(machine(UNINSTALL), &folders, &mut all);
        self.listed(machine(&format!("WOW6432Node\\{UNINSTALL}")), &folders, &mut all);
        self.listed(self.own.as_ref().and_then(|own| own.key(&format!("Software\\{UNINSTALL}"))), &folders, &mut all);
        self.from_store(&mut all);
        // Some programs are in no list of Windows. Their data shows that they are used.
        for (test, rule) in &map().programs {
            let found = rule["found"].as_str().and_then(|path| self.place(&self.expand(path)?));
            if found.is_some() && !all.iter().any(|one| test.fits(&one.name)) {
                all.push(Installed { name: rule["name"].as_str().unwrap_or_default().into(), ..Installed::default() });
            }
        }
        all.sort_by_key(|one| (one.name.to_lowercase(), one.kind as u8, one.folder.is_none()));
        all.dedup_by(|one, before| one.name.to_lowercase() == before.name.to_lowercase() && one.kind == before.kind);
        all
    }

    /* ---------- What belongs to a program ---------- */

    fn names(&self, one: &Installed) -> BTreeSet<String> {
        let mut names = vec![plain(&one.name)];
        if let Some(folder) = &one.folder {
            names.push(plain(leaf(folder)));
            let files = self.place(folder).map(|place| items(&place, &mut Unclear::default())).unwrap_or_default();
            names.extend(files.iter().filter(|(_, is_folder)| !is_folder).filter_map(|(name, _)| name.to_lowercase().strip_suffix(".exe").map(plain)));
        }
        names.into_iter().filter(|name| name.chars().count() > 2 && !COMMON.contains(&name.as_str())).collect()
    }

    /// The places where the list says that a program keeps its data, if they are there.
    fn known_data(&self, rule: &Value) -> Vec<Data> {
        let mut all = Vec::new();
        for place in rule["data"].as_array().into_iter().flatten() {
            // What can be downloaded again is there from the start.
            let Some(from) = place["from"].as_str().filter(|_| place["again"] != true) else { continue };
            // The list names the first profile of a browser. The others look the same.
            let profiles = match from.split_once("\\User Data\\Default\\") {
                Some((start, _)) => self.expand(start).map(|start| self.profiles(&format!("{start}\\User Data"))).unwrap_or_default(),
                None => vec![String::new()],
            };
            for profile in profiles {
                let (mut from, mut to) = (from.to_owned(), place["to"].as_str().map(str::to_owned));
                if !profile.is_empty() {
                    from = from.replace("\\Default\\", &format!("\\{profile}\\"));
                    to = to.map(|to| to.replace("/Default/", &format!("/{profile}/")));
                }
                let Some(path) = self.expand(&from).filter(|path| self.place(path).is_some()) else { continue };
                all.push(Data { path, to, is_guess: false, is_secret: place["secret"] == true });
            }
        }
        all
    }

    /// The passwords of each profile of a browser, and what opens the account of a program that is made
    /// with one. Nobody but this Windows can read them, so they are named instead of copied.
    fn locked(&self, rule: &Value, data: &[Data]) -> Vec<String> {
        let places = rule["data"].as_array().into_iter().flatten().filter_map(|place| place["from"].as_str()?.split_once("\\User Data\\Default\\"));
        let browsers: BTreeSet<String> = places.filter_map(|(start, _)| Some(format!("{}\\User Data", self.expand(start)?))).collect();
        let passwords = browsers.iter().flat_map(|browser| self.profiles(browser).into_iter().map(move |profile| format!("{browser}\\{profile}\\Login Data")));
        let keys = data.iter().map(|data| format!("{}\\Local State", data.path));
        passwords.chain(keys).filter(|path| self.place(path).is_some()).collect()
    }

    /// The profiles of a browser: the folders with settings, without the ones for guests.
    fn profiles(&self, data: &str) -> Vec<String> {
        let mut all = self.folders(data);
        all.retain(|name| !["Guest Profile", "System Profile"].contains(&name.as_str()) && self.place(&format!("{data}\\{name}\\Preferences")).is_some());
        all
    }

    /// For programs that are not in the list: folders with the name of the program, in the places where
    /// programs keep data.
    fn guessed_data(&self, one: &Installed, names: &BTreeSet<String>) -> Vec<Data> {
        let guess = |path: String, is_guess| Data { path, to: None, is_guess, is_secret: false };
        if one.kind == Kind::Store {
            let path = self.expand(&format!("%LOCALAPPDATA%\\Packages\\{}", one.family));
            return path.filter(|path| self.place(path).is_some()).map(|path| guess(path, false)).into_iter().collect();
        }
        let maker = plain(&one.publisher);
        let mut all = Vec::new();
        for root in ["%APPDATA%", "%LOCALAPPDATA%", "%USERPROFILE%\\AppData\\LocalLow", "%PROGRAMDATA%"].iter().filter_map(|root| self.expand(root)) {
            for name in self.folders(&root) {
                let (short, path) = (plain(&name), format!("{root}\\{name}"));
                if names.contains(&short) {
                    all.push(guess(path, true));
                } else if is_maker(&maker, &short) {
                    all.extend(self.folders(&path).into_iter().filter(|name| names.contains(&plain(name))).map(|name| guess(format!("{path}\\{name}"), true)));
                }
            }
        }
        all
    }

    /// The settings of a program in the registry.
    fn settings(&self, one: &Installed, names: &BTreeSet<String>) -> BTreeSet<String> {
        let maker = plain(&one.publisher);
        let mut all = BTreeSet::new();
        let own = self.own.as_ref().and_then(|own| own.key("Software"));
        let machine = |path: &str| self.machine.as_ref().and_then(|hive| hive.key(path));
        for (path, key) in [("HKCU\\Software", own), ("HKLM\\Software", machine("")), ("HKLM\\Software\\WOW6432Node", machine("WOW6432Node"))] {
            for key in key.iter().flat_map(Key::keys) {
                let short = plain(&key.name);
                if names.contains(&short) {
                    all.insert(format!("{path}\\{}", key.name));
                } else if is_maker(&maker, &short) {
                    all.extend(key.keys().filter(|inner| names.contains(&plain(&inner.name))).map(|inner| format!("{path}\\{}\\{}", key.name, inner.name)));
                }
            }
        }
        all
    }
}

fn is_maker(maker: &str, name: &str) -> bool {
    name.chars().count() > 2 && maker.starts_with(name)
}

/// The name of a program of the store. Some of them only lead to a list of texts, which is not read.
fn title_of(shown: &str, manifest: &str, name: &str) -> String {
    let is_text = |text: &str| !text.is_empty() && !text.starts_with("@{") && !text.to_lowercase().starts_with("ms-resource:");
    let inside = manifest.split_once("<DisplayName>").and_then(|(_, rest)| rest.split_once("</DisplayName>")).map(|(text, _)| text.trim()).unwrap_or_default();
    if let Some(text) = [shown, inside].into_iter().find(|text| is_text(text)) {
        return text.replace("&amp;", "&");
    }
    let last = name.rsplit('.').next().unwrap_or(name);
    last.strip_suffix("Desktop").filter(|start| !start.is_empty()).unwrap_or(last).to_owned()
}

/* ---------- The list ---------- */

struct Item {
    id: String,
    one: Installed,
    way: String,
    rule: Value,
    /// The files of the Windows version, when that one is used.
    folder: Option<String>,
    data: Vec<Data>,
    settings: BTreeSet<String>,
    /// Files that Windows has locked for this computer.
    locked: Vec<String>,
}

fn text(rule: &Value, key: &str) -> String {
    rule[key].as_str().unwrap_or_default().to_owned()
}

impl Item {
    /// Whether the person stays signed in, and why. It is worked out before anything was tried.
    fn expect(&self) -> (&'static str, String) {
        let say = |state: &'static str, words: &str| (state, words.to_owned());
        let sign_in = text(&self.rule, "signIn");
        let runs = ["wine", "unknown"].contains(&self.way.as_str());
        if ["none", "alternative"].contains(&self.way.as_str()) {
            let reason = text(&self.rule, "reason");
            return ("no", if reason.is_empty() { "There is no way to run it on Universal OS yet.".into() } else { reason });
        }
        if runs && self.one.kind == Kind::Store {
            return say("no", "Programs of the Microsoft Store run only in Windows.");
        }
        if self.is_gone() {
            return say("ask", "Its Windows version must be installed again. This has not been tested on Universal OS yet.");
        }
        if self.way == "unknown" {
            return say("ask", "This program is not known yet. Its Windows version will be tried, which has not been done on Universal OS yet.");
        }
        if runs && self.rule["doubt"] == true {
            return say("ask", "Some reports say that its Windows version does not work well on Linux. It will still be tried.");
        }
        if runs && self.rule["evidence"] == "none" {
            return say("ask", "Its Windows version will be tried, which has not been done on Universal OS yet.");
        }
        match sign_in.as_str() {
            "none" if self.way == "wine" => say("ready", "It requires no account. Its Windows version is used, which has not been tested on Universal OS yet."),
            "none" => say("ready", "It requires no account."),
            // The files that open the account lie open for their owner, and come along with the data.
            "kept" if self.has_secret() => say("ready", "Its sign-in is transferred."),
            "kept" => say("ready", "No sign-in of this program was found on this computer."),
            _ if self.way == "web" => say("ask", "It opens in the browser. Sign in there if you are asked to."),
            "again" => say("ask", "Windows stores this sign-in for this computer only. Please sign in once."),
            _ => say("ask", "It is not known yet whether you will need to sign in."),
        }
    }

    /// Where the list names no file that opens the account, all of the data stands for it.
    fn has_secret(&self) -> bool {
        let is_named = self.rule["data"].as_array().into_iter().flatten().any(|place| place["secret"] == true);
        if is_named { self.data.iter().any(|data| data.is_secret) } else { !self.data.is_empty() }
    }

    /// The files of the Windows version could not be found, so somebody has to install it again.
    fn is_gone(&self) -> bool {
        ["wine", "unknown"].contains(&self.way.as_str()) && self.one.kind != Kind::Store && self.folder.is_none()
    }

    fn parts(&self) -> Vec<Value> {
        let space = format!("{SPACES}/{}", self.id);
        // C:\Users\a -> drive_c/users/a
        let in_space = |path: &str| {
            let (letter, rest) = path.split_once(":\\").unwrap_or(("c", path));
            let rest = rest.replace('\\', "/");
            let is_users = rest.get(..5).is_some_and(|start| start.eq_ignore_ascii_case("users")) && matches!(rest.as_bytes().get(5), None | Some(b'/'));
            format!("{space}/drive_{}/{}", letter.to_lowercase(), if is_users { format!("users{}", &rest[5..]) } else { rest })
        };
        let mut parts = Vec::new();
        for data in &self.data {
            let to = data.to.clone().unwrap_or_else(|| if self.folder.is_some() { in_space(&data.path) } else { format!("~/From Windows/Programs/{}/{}/{}", self.id, parts.len() + 1, leaf(&data.path)) });
            parts.push(json!({ "kind": "data", "from": data.path, "to": to, "in": null }));
        }
        // The registry is useful only together with the program.
        if let Some(folder) = &self.folder {
            parts.push(json!({ "kind": "program", "from": folder, "to": in_space(folder), "in": null }));
            for key in &self.settings {
                parts.push(json!({ "kind": "registry", "from": key, "to": format!("{space}/registry/{}.reg", parts.len() + 1), "in": null }));
            }
        }
        parts
    }

    fn entry(&self) -> Value {
        let (expect, why) = self.expect();
        let target = match &self.rule["target"] {
            Value::Null if self.way == "web" => json!(self.one.name),
            target => target.clone(),
        };
        json!({
            "id": self.id, "name": self.one.name, "version": self.one.version, "keep": true, "data": true, "way": self.way, "target": target,
            "offer": self.rule["offer"], "expect": expect, "why": why, "parts": self.parts(), "locked": self.locked,
            "stays": expect == "ready" && self.rule["signIn"] == "kept" && self.has_secret(), "again": self.is_gone(),
            "account": self.rule["signIn"] != "none",
        })
    }
}

fn item(old: &Old, one: Installed) -> Item {
    let rule = map().programs.iter().find(|(test, _)| test.fits(&one.name)).map(|(_, rule)| rule.clone()).unwrap_or_default();
    let way = rule["way"].as_str().unwrap_or(if one.kind == Kind::Web { "web" } else { "unknown" }).to_owned();
    let names = old.names(&one);
    let mut data = old.known_data(&rule);
    // A Linux version only understands the data that the list knows about.
    if way != "linux" && one.kind != Kind::Web {
        for guess in old.guessed_data(&one, &names) {
            if !data.iter().any(|known| is_inside(&guess.path, &known.path) || is_inside(&known.path, &guess.path)) {
                data.push(guess);
            }
        }
    }
    // Whether it is still on another drive is looked for later.
    let folder = one.folder.clone().filter(|folder| !old.is_here(folder) || old.place(folder).is_some_and(|place| place.is_dir()));
    // The Windows version comes along only when it is what will run here.
    let runs = ["wine", "unknown"].contains(&way.as_str()) && rule["installer"].is_null();
    let mut folder = folder.filter(|_| runs && one.kind == Kind::Desktop);
    if let Some(own) = &folder {
        // Data inside the folder of the program comes along with it, and the other way around.
        data.retain(|data| !is_inside(&data.path, own));
        if data.iter().any(|data| is_inside(own, &data.path)) {
            folder = None;
        }
    }
    // Without a file to start it, somebody has to install it again. Its files come along like data.
    if let Some(own) = folder.take_if(|own| old.is_here(own) && !old.has_program(own)) {
        data.push(Data { path: own, to: None, is_guess: false, is_secret: false });
    }
    if !runs {
        data.retain(|data| !data.is_guess);
    }
    let settings = if folder.is_some() { old.settings(&one, &names) } else { BTreeSet::new() };
    let locked = old.locked(&rule, &data);
    let id = rule["id"].as_str().map_or_else(|| id_of(&one.name), str::to_owned);
    Item { id, one, way, rule, folder, data, settings, locked }
}

/// Every program with what comes along, one entry for one id. Nothing when the registry cannot be read.
pub fn list(root: &Path, drive: &str) -> Option<Vec<Value>> {
    let old = Old::new(root, drive);
    old.machine.as_ref()?;
    let mut all: Vec<Item> = Vec::new();
    for one in old.installed() {
        let map = map();
        if map.parts.iter().any(|part| part.fits(&one.name)) || !one.family.is_empty() && map.families.iter().any(|part| part.fits(&one.family)) {
            continue;
        }
        let mut new = item(&old, one);
        if let Some(before) = all.iter_mut().find(|before| before.id == new.id) {
            // The same program in another version. Its data is already in the list.
            if !new.rule.is_null() && new.way != "wine" {
                // One entry stands for all tools of this maker, so another tool has to be named.
                if new.id == "jetbrains" && !before.one.name.split(", ").any(|name| plain(name) == plain(&new.one.name)) {
                    before.one.name = format!("{}, {}", before.one.name, new.one.name);
                }
                continue;
            }
            new.id = format!("{}-{}", new.id, mark(&new.one.name));
            if all.iter().any(|before| before.id == new.id) {
                new.id = format!("{}-{}", new.id, all.len() + 1);
            }
        }
        // Two names for one folder are one program, and both kinds of data belong to it.
        let twin = all.iter_mut().find(|before| new.folder.is_some() && before.folder.as_ref().map(|path| path.to_lowercase()) == new.folder.as_ref().map(|path| path.to_lowercase()));
        if let Some(twin) = twin {
            twin.one.name = format!("{}, {}", twin.one.name, new.one.name);
            new.data.retain(|data| !twin.data.iter().any(|known| known.path.eq_ignore_ascii_case(&data.path)));
            twin.data.extend(new.data);
            twin.settings.extend(new.settings);
            twin.locked.extend(new.locked);
            continue;
        }
        all.push(new);
    }
    Some(all.iter().map(Item::entry).collect())
}

/// Whether the settings of the person can be read. Without them, the programs that only this person
/// installed and all data of programs are missing in the list.
pub fn knows_person(root: &Path, drive: &str) -> bool {
    let old = Old::new(root, drive);
    old.own.is_some_and(|own| own.key("Software").is_some())
}

/// "C:\Users\Mona", whose programs these are.
pub fn user(root: &Path, drive: &str) -> String {
    main_person(root).map(|name| format!("{drive}:\\Users\\{name}")).unwrap_or_default()
}

/* ---------- The other drives ---------- */

/// Where a partition is, as Windows writes it down: on an old disk by its mark and the first byte, on a
/// new one by the number of the partition.
pub fn place_on_disk(first_sector: &[u8], start: u64, id: &str) -> Vec<Vec<u8>> {
    let mut all = Vec::new();
    if let Some(mark) = first_sector.get(440..444) {
        all.push([mark, &start.to_le_bytes()].concat());
    }
    let digits: String = id.chars().filter(|letter| *letter != '-').collect();
    let bytes: Option<Vec<u8>> = (digits.len() == 32 && digits.is_ascii()).then(|| (0..32).step_by(2).map(|at| u8::from_str_radix(&digits[at..at + 2], 16).unwrap_or(0)).collect());
    if let Some(bytes) = bytes {
        let order = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
        all.push([&b"DMIO:ID:"[..], &order.map(|at| bytes[at])].concat());
    }
    all
}

/// The letters that Windows gave to its drives, each with such a place.
pub fn letters(root: &Path) -> Vec<(char, Vec<u8>)> {
    let Some(system) = find(root, &["Windows", "System32", "config", "SYSTEM"]).and_then(|path| Hive::open(&path)) else { return Vec::new() };
    let all = system.key("MountedDevices");
    let letter = |name: &str| name.to_ascii_uppercase().strip_prefix("\\DOSDEVICES\\")?.strip_suffix(':')?.chars().next().filter(char::is_ascii_uppercase);
    all.iter().flat_map(Key::values).filter_map(|value| Some((letter(&value.name)?, value.data))).collect()
}

/// The time zone and the country that Windows was set to, by its own name such as "Egypt Standard Time"
/// and as two letters. Both can be empty.
pub fn region(root: &Path) -> (String, String) {
    let hive = |names: &[&str]| find(root, names).and_then(|path| Hive::open(&path));
    let zone = hive(&["Windows", "System32", "config", "SYSTEM"]).and_then(|system| {
        let now = system.key("Select").and_then(|key| key.number("Current")).unwrap_or(1);
        Some(system.key(&format!("ControlSet{now:03}\\Control\\TimeZoneInformation"))?.text("TimeZoneKeyName"))
    });
    let country = main_person(root).and_then(|name| hive(&["Users", &name, "NTUSER.DAT"])).and_then(|own| Some(own.key("Control Panel\\International\\Geo")?.text("Name")));
    let zone = zone.unwrap_or_default().split('\0').next().unwrap_or_default().to_owned();
    (zone, country.filter(|code| code.len() == 2 && code.bytes().all(|letter| letter.is_ascii_uppercase())).unwrap_or_default())
}

/// The programs in the list whose files should be on this other drive, and are not there any more.
/// Windows still names them, but nothing of them can come along.
pub fn without_gone(list: &mut Value, letter: &str, root: &Path) {
    if let Some(programs) = list["programs"].as_array_mut() {
        programs.retain(|program| {
            let mut own = program["parts"].as_array().into_iter().flatten().filter(|part| part["kind"] == "program").filter_map(|part| names_in(part["from"].as_str()?, letter));
            !own.any(|names| find(root, &names).is_none())
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hive::tests::{wide_of, Made};
    use crate::kept::tests::Sample;

    fn add(hive: &mut Made, start: &str, name: &str, folder: &str, maker: &str) {
        let key = format!("{start}{UNINSTALL}\\{name}");
        hive.text(&key, "DisplayName", name);
        hive.text(&key, "InstallLocation", folder);
        hive.text(&key, "Publisher", maker);
        hive.text(&key, "UninstallString", "x.exe /u");
    }

    /// A made-up Windows with programs of every kind.
    fn windows(name: &str) -> Sample {
        let sample = Sample::new(name, &[
            ("Program Files/Trial Notes/Trial Notes.exe", 10), ("Program Files/WindowsApps/Chat/AppxManifest.xml", 1),
            ("Users/Mona/Desktop/a", 1), ("Users/Mona/AppData/Roaming/Trial Notes/notes.db", 5), ("Users/Mona/AppData/Roaming/Mozilla/Firefox/profiles.ini", 5),
            ("Users/Mona/AppData/Roaming/vlc/vlcrc", 5), ("Users/Mona/AppData/Local/Google/Chrome/User Data/Default/Preferences", 5),
            ("Users/Mona/AppData/Local/Google/Chrome/User Data/Default/Bookmarks", 5), ("Users/Mona/AppData/Local/Google/Chrome/User Data/Profile 2/Preferences", 5),
            ("Users/Mona/AppData/Local/Google/Chrome/User Data/Profile 2/Bookmarks", 5), ("Users/Mona/AppData/Local/Google/Chrome/User Data/Guest Profile/Preferences", 5),
            ("Users/Mona/AppData/Local/Packages/5319275A.WhatsAppDesktop_cv1g1gvanyjgm/x", 5), ("Users/Mona/.claude/x", 5),
            ("Users/Mona/AppData/Roaming/Somebody/Trial Notes/more.db", 5), ("Users/Mona/AppData/Roaming/Trial Notes/Local State", 5),
            ("Users/Mona/AppData/Local/Google/Chrome/User Data/Profile 2/Login Data", 5), ("Program Files/Trial Pack/pack.dll", 5),
        ]);
        std::fs::write(sample.0.join("Program Files/WindowsApps/Chat/AppxManifest.xml"), "<Package><Properties><DisplayName>ms-resource:Name</DisplayName></Properties><Applications><Application Id=\"App\"></Application></Applications></Package>").unwrap();
        let mut software = Made::default();
        add(&mut software, "", "Trial Notes", "C:\\Program Files\\Trial Notes\\", "Somebody");
        add(&mut software, "", "VLC media player", "C:\\Program Files\\VideoLAN\\VLC", "VideoLAN");
        add(&mut software, "", "Mozilla Firefox (x64 en-US)", "C:\\Program Files\\Mozilla Firefox", "Mozilla");
        add(&mut software, "", "Google Chrome", "C:\\Program Files\\Google\\Chrome", "Google LLC");
        add(&mut software, "WOW6432Node\\", "Trial Game", "E:\\Games\\Trial Game", "Somebody else");
        add(&mut software, "", "Microsoft Visual C++ 2015 Redistributable (x64)", "", "Microsoft");
        add(&mut software, "", "Trial Pack", "C:\\Program Files\\Trial Pack", "Somebody");
        add(&mut software, "", "Hidden thing", "C:\\Hidden", "x");
        software.put(&format!("{UNINSTALL}\\Hidden thing"), "SystemComponent", crate::hive::NUMBER, vec![1, 0, 0, 0]);
        software.text("Somebody\\Trial Notes", "Place", "C:\\Program Files\\Trial Notes");
        software.write(&sample.0.join("Windows/System32/config/SOFTWARE"));
        let mut own = Made::default();
        add(&mut own, "Software\\", "أداة الرسم", "C:\\Tools", "Nobody");
        own.text("Software\\Trial Notes", "Colour", "blue");
        own.text("Control Panel\\International\\Geo", "Name", "EG");
        own.write(&sample.0.join("Users/Mona/NTUSER.DAT"));
        let mut classes = Made::default();
        let app = format!("{STORE}\\5319275A.WhatsAppDesktop_2.1.0.0_x64__cv1g1gvanyjgm");
        classes.text(&app, "DisplayName", "@{5319275A.WhatsAppDesktop?ms-resource://x}");
        classes.text(&app, "PackageRootFolder", "C:\\Program Files\\WindowsApps\\Chat");
        classes.text(&format!("{STORE}\\Microsoft.WindowsCalculator_1.0_x64__8wekyb3d8bbwe"), "DisplayName", "Calculator");
        classes.write(&sample.0.join("Users/Mona/AppData/Local/Microsoft/Windows/UsrClass.dat"));
        let mut system = Made::default();
        system.put("MountedDevices", "\\DosDevices\\E:", 3, [&[1, 2, 3, 4][..], &1_048_576u64.to_le_bytes()].concat());
        system.put("Select", "Current", crate::hive::NUMBER, vec![2, 0, 0, 0]);
        system.text("ControlSet001\\Control\\TimeZoneInformation", "TimeZoneKeyName", "UTC");
        system.text("ControlSet002\\Control\\TimeZoneInformation", "TimeZoneKeyName", "Egypt Standard Time");
        system.write(&sample.0.join("Windows/System32/config/SYSTEM"));
        sample
    }

    fn by_id<'a>(list: &'a [Value], id: &str) -> &'a Value {
        list.iter().find(|one| one["id"] == id).unwrap_or_else(|| panic!("{id} is missing: {:?}", list.iter().map(|one| &one["id"]).collect::<Vec<_>>()))
    }

    fn froms(one: &Value, kind: &str) -> Vec<String> {
        one["parts"].as_array().unwrap().iter().filter(|part| part["kind"] == kind).map(|part| part["from"].as_str().unwrap().to_owned()).collect()
    }

    #[test]
    fn every_pattern_of_the_list_can_be_read() {
        let map = map();
        assert!(map.programs.len() > 80 && !map.parts.is_empty() && !map.families.is_empty());
        let id = |name: &str| map.programs.iter().find(|(test, _)| test.fits(name)).map(|(_, rule)| rule["id"].as_str().unwrap().to_owned()).unwrap_or_default();
        assert_eq!([id("WhatsApp"), id("WhatsApp Web"), id("Adobe Photoshop 2024"), id("Adobe Photoshop Lightroom Classic")], ["whatsapp", "whatsapp-web", "photoshop", "lightroom"]);
    }

    #[test]
    fn programs_come_with_their_data_without_a_step_in_windows() {
        let sample = windows("programs-of-windows");
        let list = list(&sample.0, "C").unwrap();
        let mut ids: Vec<&str> = list.iter().map(|one| one["id"].as_str().unwrap()).collect();
        ids.sort_unstable();
        let drawing = id_of("أداة الرسم");
        let mut wanted = vec!["chrome", "claude-code", "firefox", "trial-game", "trial-notes", "trial-pack", "vlc", "whatsapp", drawing.as_str()];
        wanted.sort_unstable();
        assert_eq!(ids, wanted);

        let notes = by_id(&list, "trial-notes");
        assert_eq!((notes["way"].as_str(), notes["expect"].as_str()), (Some("unknown"), Some("ask")));
        assert_eq!(froms(notes, "program"), ["C:\\Program Files\\Trial Notes"]);
        assert_eq!(froms(notes, "data"), ["C:\\Users\\Mona\\AppData\\Roaming\\Somebody\\Trial Notes", "C:\\Users\\Mona\\AppData\\Roaming\\Trial Notes"]);
        assert_eq!(froms(notes, "registry"), ["HKCU\\Software\\Trial Notes", "HKLM\\Software\\Somebody\\Trial Notes"]);
        assert_eq!(notes["parts"][0]["to"], "~/.local/share/universal-os/windows/trial-notes/drive_c/users/Mona/AppData/Roaming/Somebody/Trial Notes");

        let firefox = by_id(&list, "firefox");
        assert_eq!((firefox["way"].as_str(), firefox["expect"].as_str(), froms(firefox, "program").len()), (Some("linux"), Some("ready"), 0));
        assert_eq!(firefox["parts"][0]["to"], "~/.mozilla/firefox");
        assert_eq!(froms(by_id(&list, "vlc"), "data"), ["C:\\Users\\Mona\\AppData\\Roaming\\vlc"]);
        let chrome = by_id(&list, "chrome");
        assert_eq!(chrome["expect"], "ask", "Windows has locked its sign-ins");
        assert_eq!(froms(chrome, "data").iter().filter(|from| from.ends_with("Bookmarks")).count(), 2, "one for each profile");
        assert_eq!(chrome["locked"], json!(["C:\\Users\\Mona\\AppData\\Local\\Google\\Chrome\\User Data\\Profile 2\\Login Data"]));
        assert_eq!(notes["locked"], json!(["C:\\Users\\Mona\\AppData\\Roaming\\Trial Notes\\Local State"]));
        assert_eq!([&firefox["stays"], &chrome["stays"], &firefox["again"], &by_id(&list, &drawing)["again"]], [true, false, false, true]);
        assert_eq!([&by_id(&list, "vlc")["account"], &chrome["account"], &notes["account"]], [false, true, true]);
        assert_eq!(by_id(&list, "whatsapp")["name"], "WhatsApp");
        // Nothing in it can be started, but its files are not lost.
        let pack = by_id(&list, "trial-pack");
        assert_eq!((froms(pack, "program").len(), froms(pack, "data"), &pack["again"]), (0, vec!["C:\\Program Files\\Trial Pack".to_owned()], &json!(true)));
        assert_eq!(froms(by_id(&list, "trial-game"), "program"), ["E:\\Games\\Trial Game"]);
    }

    #[test]
    fn a_program_that_is_gone_from_another_drive_is_not_offered() {
        let sample = windows("programs-gone");
        let mut all = json!({ "programs": list(&sample.0, "C").unwrap() });
        let has_game = |all: &Value| all["programs"].as_array().unwrap().iter().any(|one| one["id"] == "trial-game");
        let there = Sample::new("programs-drive-e", &[("Games/Trial Game/game.exe", 1)]);
        without_gone(&mut all, "E", &there.0);
        assert!(has_game(&all));
        let empty = Sample::new("programs-drive-other", &[("x", 1)]);
        without_gone(&mut all, "E", &empty.0);
        assert!(!has_game(&all));
    }

    #[test]
    fn drives_are_known_by_their_place() {
        let sample = windows("programs-places");
        let mut sector = vec![0; 512];
        sector[440..444].copy_from_slice(&[1, 2, 3, 4]);
        let all = letters(&sample.0);
        assert!(all.iter().any(|(letter, place)| *letter == 'E' && place_on_disk(&sector, 1_048_576, "04030201-02").contains(place)));
        let new = place_on_disk(&[], 0, "00112233-4455-6677-8899-aabbccddeeff");
        assert_eq!(new, [[&b"DMIO:ID:"[..], &[0x33, 0x22, 0x11, 0, 0x55, 0x44, 0x77, 0x66, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]].concat()]);
    }

    #[test]
    fn a_moved_desktop_hides_no_program_and_no_data() {
        let sample = windows("programs-moved-desktop");
        let before = list(&sample.0, "C").unwrap();
        std::fs::remove_dir_all(sample.0.join("Users/Mona/Desktop")).unwrap();
        assert_eq!(user(&sample.0, "C"), "C:\\Users\\Mona");
        assert_eq!(list(&sample.0, "C").unwrap(), before);
        assert!(knows_person(&sample.0, "C"));
        std::fs::remove_file(sample.0.join("Users/Mona/NTUSER.DAT")).unwrap();
        assert!(!knows_person(&sample.0, "C"), "the page says that something is missing");
    }

    #[test]
    fn windows_knows_its_country_and_time_zone() {
        let sample = windows("programs-region");
        assert_eq!(region(&sample.0), ("Egypt Standard Time".into(), "EG".into()));
        let empty = Sample::new("programs-no-region", &[("Users/Mona/Desktop/a", 1)]);
        assert_eq!(region(&empty.0), Default::default());
    }

    #[test]
    fn without_a_registry_there_is_no_list() {
        let sample = Sample::new("programs-no-registry", &[("Windows/System32/config/SOFTWARE", 100), ("Users/Mona/Desktop/a", 1)]);
        assert!(list(&sample.0, "C").is_none());
    }

    #[test]
    fn names_are_compared_without_what_changes() {
        assert_eq!([plain("VLC media player 3.0 (x64)"), plain("Notepad++ (64-bit x64)"), plain("vlc-media-player")], ["vlcmediaplayer", "notepad++", "vlcmediaplayer"]);
        assert_eq!(wide_of("a"), [97, 0, 0, 0]);
        assert_eq!(id_of("Trial  Notes!"), "trial-notes");
    }
}
