//! Moving between the browsers of one person: bookmarks and history go directly, where a browser lets
//! the program that started it speak to it. Sign-ins only leave a browser through the extension that
//! the person added to it, and passwords through the export of the browser itself.

use super::locked::{is_profile, Item, Kind, Locked};
use super::pipe::{wipe, Pipe};
use super::{package::safe, signin};
use crate::engine;
use crate::files::{home, why};
use crate::run::Answer;
use crate::secrets::sqlite;
use crate::traces;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub const HELPER: &str = include_str!("helper.js");
pub const OPEN: &str = "Please close this browser and all of its windows first";

pub struct Browser {
    pub id: &'static str,
    pub name: &'static str,
    /// Its id on Flathub, or where its program is.
    place: &'static str,
    /// Its data, below the home folder.
    data: &'static str,
    /// Whether it lets the program that started it speak to it. Chrome and Edge do that only for data
    /// that is not the one of the person, and that is theirs to decide.
    speaks: bool,
}

pub const ALL: [Browser; 5] = [
    Browser { id: "brave", name: "Brave", place: "/opt/brave.com/brave/brave", data: ".config/BraveSoftware/Brave-Browser", speaks: true },
    Browser { id: "chrome", name: "Google Chrome", place: "/opt/google/chrome/chrome", data: ".config/google-chrome", speaks: false },
    Browser { id: "edge", name: "Microsoft Edge", place: "/opt/microsoft/msedge/msedge", data: ".config/microsoft-edge", speaks: false },
    Browser { id: "chromium", name: "Chromium", place: "org.chromium.Chromium", data: ".var/app/org.chromium.Chromium/config/chromium", speaks: true },
    Browser { id: "firefox", name: "Firefox", place: "org.mozilla.firefox", data: ".var/app/org.mozilla.firefox", speaks: false },
];

/// Chrome and Edge from Flathub, with their data below the home folder and their program inside.
const FROM_FLATHUB: [(&str, &str, &str); 2] = [
    ("com.google.Chrome", ".var/app/com.google.Chrome/config/google-chrome", "/app/extra/chrome"),
    ("com.microsoft.Edge", ".var/app/com.microsoft.Edge/config/microsoft-edge", "/app/extra/msedge"),
];

fn begin(name: &str, data: &Path) {
    if let Err(error) = engine::begin_other(data) {
        eprintln!("{name} begins with its own title bar: {error}");
    }
}

/// The same as `settle` for an app of Flathub, by its id. Any other app is left alone.
pub fn settle_flatpak(id: &str) {
    let Some((_, data, program)) = FROM_FLATHUB.iter().find(|(app, ..)| *app == id) else { return };
    let entries = fs::read_dir("/proc").into_iter().flatten().flatten();
    let runs = entries.filter_map(|entry| fs::read_link(entry.path().join("exe")).ok()).any(|exe| exe.to_string_lossy().starts_with(program));
    if !runs {
        begin(id, &home().join(data));
    }
}

pub fn find(id: &str) -> Answer<&'static Browser> {
    ALL.iter().find(|browser| browser.id == id).ok_or_else(|| "This browser is not known".into())
}

impl Browser {
    fn is_flatpak(&self) -> bool {
        !self.place.starts_with('/')
    }

    pub fn is_installed(&self) -> bool {
        if self.is_flatpak() { traces::flatpaks().join("app").join(self.place).join("current").exists() } else { Path::new(self.place).exists() }
    }

    fn is_it(&self, program: &str, line: &str) -> bool {
        let is_helper = line.split(['\0', ' ']).any(|arg| arg.starts_with("--type=") || arg == "-contentproc");
        let name = match self.id {
            "chromium" => "/app/chromium/chrome",
            "firefox" => "/app/lib/firefox/firefox",
            _ => self.place,
        };
        program.trim_end_matches(" (deleted)") == name && !is_helper
    }

    pub fn runs(&self) -> bool {
        if self.id == "brave" {
            return engine::runs();
        }
        let entries = fs::read_dir("/proc").into_iter().flatten().flatten();
        entries.map(|entry| entry.path()).any(|place| {
            let (Ok(program), Ok(line)) = (fs::read_link(place.join("exe")), fs::read(place.join("cmdline"))) else { return false };
            self.is_it(&program.to_string_lossy(), &String::from_utf8_lossy(&line))
        })
    }

    pub fn view(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "installed": self.is_installed(), "open": self.runs(), "speaks": self.speaks })
    }

    /// Whether it is here and only files can bring it something.
    pub fn takes_files(&self) -> bool {
        !self.speaks && self.is_installed()
    }

    fn folder(&self) -> PathBuf {
        home().join(self.data)
    }

    /// Chrome and Edge begin without a page of welcome and with the title bar of the system. What the
    /// person chose there stays. They write their settings when they close, so not while they are open.
    pub fn settle(&self) {
        if ["chrome", "edge"].contains(&self.id) && self.is_installed() && !self.runs() {
            begin(self.name, &self.folder());
        }
    }

    /// Opens a window for the person, with a page if there is one.
    pub fn show(&self, url: Option<&str>) -> Answer<()> {
        self.show_in("", url)
    }

    /// The same in one of its profiles.
    pub fn show_in(&self, profile: &str, url: Option<&str>) -> Answer<()> {
        self.settle();
        let page = url.filter(|url| url.starts_with("https://") || url.starts_with("http://"));
        let is_there = is_profile(profile) && self.folder().join(profile).is_dir();
        let profile = Some(format!("--profile-directory={profile}")).filter(|_| is_there && self.id != "firefox");
        let more: Vec<&str> = profile.as_deref().into_iter().chain(page).collect();
        match self.id {
            "brave" => crate::run::start(engine::START, &more),
            _ if self.is_flatpak() => crate::run::start("flatpak", &[&["run", "--user", self.place], &more[..]].concat()),
            "chrome" => crate::run::start("/usr/bin/google-chrome-stable", &more),
            _ => crate::run::start("/usr/bin/microsoft-edge-stable", &more),
        }
    }

    /// Starts it without a window and with the data of the person, only when it is closed.
    fn begin(&self, helper: bool, profile: &str) -> Answer<Pipe> {
        if !self.speaks {
            return Err(format!("{} does not allow other programs to add anything to it", self.name));
        }
        if !self.is_installed() {
            return Err(format!("{} is not installed", self.name));
        }
        // The last parts of a browser that was just closed need a moment.
        let is_closed = (0..50).any(|_| {
            let runs = self.runs();
            if runs {
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            !runs
        });
        if !is_closed {
            return Err(OPEN.into());
        }
        let profile = format!("--profile-directory={profile}");
        let mut args = vec!["--no-startup-window", &profile];
        if helper {
            args.push("--enable-unsafe-extension-debugging");
        }
        if self.is_flatpak() { Pipe::start("flatpak", &[&["run", "--user", self.place], &args[..]].concat()) } else { Pipe::start(engine::START, &args) }
    }
}

/* ---------- The helper for bookmarks and history ---------- */

struct Folder(PathBuf);

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// It may read and write bookmarks and the history, and nothing else.
fn manifest() -> Value {
    json!({
        "manifest_version": 3, "name": "Universal OS Move", "version": "1", "description": "Moves bookmarks and history, and is removed afterwards",
        "permissions": ["bookmarks", "history"], "background": { "service_worker": "helper.js" },
    })
}

fn make_helper(browser: &Browser) -> Answer<Folder> {
    // An app of Flathub sees only its own folders.
    let own = home().join(".var/app").join(browser.place).join("cache");
    let base = if browser.is_flatpak() { own } else { std::env::var_os("XDG_RUNTIME_DIR").map_or_else(std::env::temp_dir, PathBuf::from) };
    let folder = Folder(base.join("universal-os-move-helper"));
    let _ = fs::remove_dir_all(&folder.0);
    fs::create_dir_all(&folder.0).map_err(why)?;
    fs::write(folder.0.join("manifest.json"), manifest().to_string()).map_err(why)?;
    fs::write(folder.0.join("helper.js"), HELPER).map_err(why)?;
    Ok(folder)
}

fn helper_target(pipe: &mut Pipe, id: &str) -> Answer<String> {
    let start = format!("chrome-extension://{id}/");
    for _ in 0..50 {
        let targets = pipe.ask("Target.getTargets", json!({}))?;
        let own = targets["targetInfos"].as_array().into_iter().flatten()
            .find(|one| one["type"] == "service_worker" && one["url"].as_str().is_some_and(|url| url.starts_with(&start)));
        if let Some(target) = own.and_then(|one| one["targetId"].as_str()) {
            // It is listed a moment before its code has run.
            if pipe.run_in(target, "typeof uosAddHistory === 'function' && Boolean(chrome.bookmarks && chrome.history)", 10).is_ok_and(|ready| ready == true) {
                return Ok(target.to_owned());
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    Err(super::pipe::SILENT.into())
}

/// Does something with the helper in the browser, and takes the helper out again in any case.
fn with_helper<T>(browser: &Browser, pipe: &mut Pipe, work: impl FnOnce(&mut Pipe, &str) -> Answer<T>) -> Answer<T> {
    let folder = make_helper(browser)?;
    let loaded = pipe.ask("Extensions.loadUnpacked", json!({ "path": folder.0 }))?;
    let id = loaded["id"].as_str().unwrap_or_default().to_owned();
    let done = helper_target(pipe, &id).and_then(|target| work(pipe, &target));
    pipe.ask("Extensions.uninstall", json!({ "id": id }))?;
    done
}

/* ---------- Reading ---------- */

/// { bookmarks, history }, as an extension would see them.
fn read(browser: &Browser) -> Answer<Value> {
    if browser.id == "firefox" {
        if browser.runs() {
            return Err(OPEN.into());
        }
        let profile = firefox_profile(&home().join(browser.data)).ok_or("Firefox does not have any bookmarks or history yet")?;
        // While Firefox is closed, everything is in this one file.
        return places(&fs::read(profile.join("places.sqlite")).map_err(why)?).ok_or_else(|| "The history of Firefox cannot be read".into());
    }
    if !browser.speaks {
        return Err(format!("{} does not allow other programs to read from it. Please use the extension in that browser", browser.name));
    }
    let mut pipe = browser.begin(true, FIRST)?;
    let found = with_helper(browser, &mut pipe, |pipe, target| pipe.run_in(target, "uosRead()", 60))?;
    pipe.end()?;
    Ok(found)
}

/// The folder of the profile that Firefox opens by itself.
fn firefox_profile(data: &Path) -> Option<PathBuf> {
    [".mozilla/firefox", "config/mozilla/firefox"].iter().map(|base| data.join(base)).find_map(|base| {
        let list = fs::read_to_string(base.join("profiles.ini")).ok()?;
        let paths = |start: &str, key: &str| -> Vec<String> {
            let parts = list.split("\n[").filter(|part| part.trim_start_matches('[').starts_with(start));
            parts.filter_map(|part| part.lines().find_map(|line| line.strip_prefix(key))).map(str::to_owned).collect()
        };
        let chosen = paths("Install", "Default=").into_iter().chain(paths("Profile", "Path="));
        chosen.filter_map(|path| Some(base.join(safe(path.trim())?))).find(|path| path.join("places.sqlite").is_file())
    })
}

/// The things in a folder of bookmarks, and in the folders below it.
fn below(id: i64, deep: usize, all: &dyn Fn(i64) -> Vec<(i64, Value)>) -> Vec<Value> {
    let own = if deep > 0 { all(id) } else { Vec::new() };
    own.into_iter().map(|(id, mut node)| {
        if node["url"].is_null() {
            node["children"] = below(id, deep - 1, all).into();
        }
        node
    }).collect()
}

/// The bookmarks and the history of Firefox, in the form that the others use.
fn places(file: &[u8]) -> Option<Value> {
    // Firefox writes new rows into a second file first. Closed, it has moved them all here.
    let mut file = file.to_vec();
    if file.get(18..20)? == [2, 2] {
        file[18..20].copy_from_slice(&[1, 1]);
    }
    let (sites, marks) = (sqlite::table(&file, "moz_places")?, sqlite::table(&file, "moz_bookmarks")?);
    let (url, title, last) = (sites.column("url")?, sites.column("title")?, sites.column("last_visit_date")?);
    let text = |row: &[sqlite::Cell], column: usize| row.get(column).map(sqlite::Cell::text).unwrap_or_default();
    let number = |row: &[sqlite::Cell], column: usize| row.get(column).map_or(0, |cell| cell.number);
    let mut urls = std::collections::HashMap::new();
    let mut history = Vec::new();
    for (id, row) in &sites.rows {
        // Millionths of a second here, thousandths everywhere else.
        let time = number(row, last) / 1000;
        if time > 0 {
            history.push(json!({ "url": text(row, url), "title": text(row, title), "lastVisitTime": time }));
        }
        urls.insert(*id, text(row, url));
    }
    let (kind, parent, at) = (marks.column("type")?, marks.column("parent")?, marks.column("position")?);
    let (place, name, guid) = (marks.column("fk")?, marks.column("title")?, marks.column("guid")?);
    let children = |id: i64| -> Vec<(i64, Value)> {
        let mut own: Vec<_> = marks.rows.iter().filter(|(_, row)| number(row, parent) == id).collect();
        own.sort_by_key(|(_, row)| number(row, at));
        own.into_iter().filter_map(|(id, row)| match number(row, kind) {
            // "place:" is a search of Firefox and no page.
            1 => Some((*id, json!({ "title": text(row, name), "url": urls.get(&number(row, place)).filter(|url| !url.starts_with("place:"))? }))),
            2 => Some((*id, json!({ "title": text(row, name) }))),
            _ => None,
        }).collect()
    };
    let root = |mark: &str| marks.rows.iter().find(|(_, row)| text(row, guid) == mark).map(|(id, _)| *id);
    let tree: Vec<Value> = ["toolbar_____", "menu________", "unfiled_____", "mobile______"].iter()
        .map(|mark| json!({ "title": "", "children": root(mark).map(|id| below(id, 40, &children)).unwrap_or_default() })).collect();
    Some(json!({ "bookmarks": [{ "children": tree }], "history": history }))
}

/* ---------- Writing ---------- */

#[derive(Clone, Copy)]
pub struct Parts {
    pub bookmarks: bool,
    pub history: bool,
    pub sign_ins: bool,
}

impl Parts {
    pub fn read(value: &Value) -> Self {
        Parts { bookmarks: value["bookmarks"] == true, history: value["history"] == true, sign_ins: value["signins"] == true }
    }
}

/// Adds bookmarks and history. Says how many were added, and how many the browser did not want.
fn add(browser: &Browser, pipe: &mut Pipe, all: &Value, parts: Parts) -> Answer<Value> {
    let (roots, (visits, older)) = (signin::roots(&all["bookmarks"]), signin::visits(&all["history"]));
    let (has_marks, has_visits) = (parts.bookmarks && signin::count_bookmarks(&roots) > 0, parts.history && !visits.is_empty());
    if !has_marks && !has_visits {
        return Ok(json!({}));
    }
    with_helper(browser, pipe, |pipe, target| {
        let mut done = json!({});
        if has_marks {
            done["bookmarks"] = pipe.run_in(target, &format!("uosAddBookmarks({roots})"), 120)?;
        }
        if has_visits {
            let mut added = 0;
            // In parts, so that the browser answers in between.
            for part in visits.chunks(500) {
                added += pipe.run_in(target, &format!("uosAddHistory({})", Value::from(part.to_vec())), 120)?.as_u64().unwrap_or(0);
            }
            done["history"] = json!({ "added": added, "all": visits.len(), "older": older });
        }
        Ok(done)
    })
}

/// Bookmarks and history from one browser here to another one.
pub fn between(from: &str, to: &str, parts: Parts) -> Answer<Value> {
    let (from, to) = (find(from)?, find(to)?);
    if from.id == to.id {
        return Err("Please choose two different browsers".into());
    }
    if !to.speaks {
        return Err(format!("{} does not allow other programs to add anything to it", to.name));
    }
    if to.runs() || from.runs() {
        return Err(OPEN.into());
    }
    let all = read(from)?;
    let mut pipe = to.begin(true, FIRST)?;
    let done = add(to, &mut pipe, &all, parts)?;
    pipe.end()?;
    Ok(done)
}

/// What an opened file with sign-ins gives a browser. The browser is started once more after it, and
/// only what is still there then counts.
pub fn take_in(mut all: Value, to: &Browser, profile: &str, parts: Parts, passwords: Option<&[u8]>) -> Answer<Value> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |time| time.as_secs_f64());
    let (cookies, ended) = signin::cookies(&mut all, now);
    let result = (|| {
        let mut pipe = to.begin(true, profile)?;
        let mut done = add(to, &mut pipe, &all, parts)?;
        let added = passwords.map(|list| add_passwords(&mut pipe, list)).transpose()?;
        if parts.sign_ins {
            signin::put(&mut pipe, &cookies)?;
        }
        pipe.end()?;
        if let Some(added) = added {
            done["passwords"] = check_passwords(to, profile, added)?;
        }
        if parts.sign_ins {
            done["ended"] = ended.into();
            let sites = check_twice(to, profile, &cookies)?;
            is_kept(&sites, &cookies)?;
            done["sites"] = sites.into();
        }
        done["extensions"] = signin::extensions(&all, all["browser"].as_str().unwrap_or_default()).into();
        Ok(done)
    })();
    cookies.into_iter().for_each(super::pipe::forget);
    super::pipe::forget(all);
    result
}

/// When nothing is left of all the cookies that last longer than the browser runs, nobody is signed in.
fn is_kept(sites: &[Value], cookies: &[Value]) -> Answer<()> {
    let is_lost = cookies.iter().any(|one| !one["expires"].is_null()) && sites.iter().all(|site| site["kept"] == 0);
    if is_lost { Err("The browser did not keep the sign-ins. Please try again".into()) } else { Ok(()) }
}

/// Right after its start a browser can still be reading its files, so an empty answer is asked again.
fn check_twice(browser: &Browser, profile: &str, cookies: &[Value]) -> Answer<Vec<Value>> {
    let kept = |sites: &[Value]| sites.iter().filter_map(|site| site["kept"].as_u64()).sum::<u64>();
    let mut pipe = browser.begin(false, profile)?;
    let mut sites = signin::check(&mut pipe, cookies)?;
    for _ in 0..5 {
        if kept(&sites) as usize >= cookies.len() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
        let again = signin::check(&mut pipe, cookies)?;
        if kept(&again) > kept(&sites) {
            sites = again;
        }
    }
    pipe.end()?;
    Ok(sites)
}

/* ---------- Passwords ---------- */

/// The rows of a file with values between commas, as each browser exports it. A value in quotes can
/// hold commas, line ends and doubled quotes.
fn rows(text: &str) -> Vec<Vec<String>> {
    let (mut all, mut row, mut value) = (Vec::new(), Vec::new(), String::with_capacity(256));
    let (mut is_quoted, mut letters) = (false, text.trim_start_matches('\u{feff}').chars().peekable());
    while let Some(letter) = letters.next() {
        match letter {
            '"' if is_quoted && letters.peek() == Some(&'"') => { letters.next(); value.push('"') }
            '"' if is_quoted => is_quoted = false,
            _ if is_quoted => value.push(letter),
            '"' if value.is_empty() => is_quoted = true,
            ',' => row.push(std::mem::take(&mut value)),
            '\r' if letters.peek() == Some(&'\n') => {}
            '\n' => {
                row.push(std::mem::take(&mut value));
                all.push(std::mem::take(&mut row));
            }
            _ => value.push(letter),
        }
    }
    if !value.is_empty() || !row.is_empty() {
        row.push(value);
        all.push(row);
    }
    all
}

/// What the page of the password manager takes.
fn passwords(list: &[u8]) -> Answer<Vec<Value>> {
    let text = std::str::from_utf8(list).map_err(|_| "The file with passwords cannot be read")?;
    let mut rows = rows(text).into_iter();
    let head = rows.next().unwrap_or_default();
    let place = |names: &[&str]| head.iter().position(|name| names.contains(&name.trim().to_ascii_lowercase().as_str()));
    let (Some(url), Some(name), Some(password)) = (place(&["url"]), place(&["username"]), place(&["password"])) else {
        return Err("The file with passwords cannot be read".into());
    };
    let note = place(&["note", "notes"]);
    Ok(rows.filter(|row| row.len() > 1).map(|mut row| {
        let mut take = |at: Option<usize>| at.and_then(|at| row.get_mut(at)).map(std::mem::take).unwrap_or_default();
        let one = json!({ "url": take(Some(url)), "username": take(Some(name)), "password": take(Some(password)), "note": take(note), "useAccountStore": false });
        row.into_iter().for_each(|text| wipe(&mut text.into_bytes()));
        one
    }).collect())
}

/// Opens the page of the browser for passwords, runs this there, and closes it.
fn on_password_page<T>(pipe: &mut Pipe, work: impl FnOnce(&mut Pipe, &str) -> Answer<T>) -> Answer<T> {
    let page = pipe.ask("Target.createTarget", json!({ "url": "chrome://password-manager/passwords", "background": true }))?;
    let target = page["targetId"].as_str().unwrap_or_default().to_owned();
    let is_ready = (0..50).any(|_| {
        let ready = pipe.run_in(&target, "typeof chrome.passwordsPrivate?.addPassword === 'function'", 10).is_ok_and(|ready| ready == true);
        if !ready {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        ready
    });
    let done = if is_ready { work(pipe, &target) } else { Err("The password manager of the browser did not respond".into()) };
    let _ = pipe.ask("Target.closeTarget", json!({ "targetId": target }));
    done
}

/// How many passwords the browser has. It answers only when it has read all of them, and before that
/// it would not notice that one is there already.
fn count_passwords(pipe: &mut Pipe, target: &str) -> Answer<usize> {
    let count = pipe.run_in(target, "chrome.passwordsPrivate.getSavedPasswordList().then((all) => all.length)", 60)?;
    count.as_u64().map(|count| count as usize).ok_or_else(|| "The password manager of the browser did not respond".into())
}

/// Adds passwords through the page of the browser for them, as if the person had typed each one there.
/// They are on no disk before the browser has locked them. Returns how many there were before.
fn add_passwords(pipe: &mut Pipe, list: &[u8]) -> Answer<(usize, usize, usize)> {
    let all = passwords(list)?;
    let done = on_password_page(pipe, |pipe, target| {
        let before = count_passwords(pipe, target)?;
        let mut added = 0;
        for part in all.chunks(50) {
            let part = Value::from(part.to_vec());
            let code = format!("(async (all) => {{ let added = 0; for (const one of all) try {{ await chrome.passwordsPrivate.addPassword(one); added += 1; }} catch {{}} return added; }})({part})");
            let count = pipe.run_in(target, &code, 120);
            wipe(&mut code.into_bytes());
            super::pipe::forget(part);
            added += count?.as_u64().unwrap_or(0) as usize;
        }
        Ok((before, added, all.len() - added))
    });
    all.into_iter().for_each(super::pipe::forget);
    done
}

/// After a new start of the browser: are they there?
fn check_passwords(browser: &Browser, profile: &str, (before, added, refused): (usize, usize, usize)) -> Answer<Value> {
    let mut pipe = browser.begin(false, profile)?;
    let now = on_password_page(&mut pipe, |pipe, target| count_passwords(pipe, target))?;
    pipe.end()?;
    if now < before + added {
        return Err("The browser did not keep all passwords. Please try again".into());
    }
    Ok(json!({ "added": added, "refused": refused }))
}

/* ---------- Profiles ---------- */

const FIRST: &str = "Default";

/// The profile here for one of an old browser. Each gets its own, so that two accounts of the same
/// site do not take the place of each other. `known` is what was chosen before.
fn choose_profile(known: &Value, to: &str, source: &str, folder: &str, is_there: impl Fn(&str) -> bool) -> String {
    if let Some(before) = known[format!("{to}/{source}/{folder}")].as_str().filter(|name| is_profile(name)) {
        return before.to_owned();
    }
    let taken: Vec<&str> = known.as_object().into_iter().flatten().filter(|(key, _)| key.starts_with(&format!("{to}/"))).filter_map(|(_, name)| name.as_str()).collect();
    if folder == FIRST && !taken.contains(&FIRST) {
        return FIRST.into();
    }
    let is_free = |name: &str| !taken.contains(&name) && !is_there(name);
    if source == to && is_free(folder) {
        return folder.into();
    }
    (1..).map(|number| format!("Profile {number}")).find(|name| is_free(name)).unwrap_or_default()
}

/// Makes the profile for one of the old browser, if there is none yet, and says which one it is.
pub fn profile_for(known: &mut Value, to: &Browser, source: &str, folder: &str, name: &str) -> Answer<String> {
    let data = to.folder();
    let chosen = choose_profile(known, to.id, source, folder, |name| data.join(name).exists());
    known[format!("{}/{source}/{folder}", to.id)] = chosen.as_str().into();
    if chosen != FIRST {
        let own = if name.is_empty() { folder } else { name };
        let name = match find(source) {
            Ok(old) if old.id != to.id => format!("{own} ({})", old.name),
            _ => own.to_owned(),
        };
        engine::begin_profile(&data.join(&chosen), &name).map_err(why)?;
        if to.id == "brave" && stays() {
            engine::go_on_where_it_stopped(true).map_err(why)?;
        }
    }
    Ok(chosen)
}

/// What sites have saved in the old browser goes into a profile that has nothing of that yet, as a
/// whole or not at all. Returns the numbers of the files that are in place.
pub fn put_site_data(locked: &Locked, source: &str, folder: &str, to: &Browser, profile: &str) -> Answer<Vec<String>> {
    put_site_data_in(locked, source, folder, &to.folder().join(profile))
}

fn put_site_data_in(locked: &Locked, source: &str, folder: &str, profile: &Path) -> Answer<Vec<String>> {
    let mut groups: std::collections::BTreeMap<String, Vec<(&Item, PathBuf)>> = Default::default();
    for item in locked.items.iter().filter(|item| item.kind == Kind::File && item.program == source && item.folder == folder) {
        let parts: Vec<_> = item.to.iter().flat_map(|to| to.components()).map(|part| part.as_os_str().to_string_lossy().into_owned()).collect();
        let start = parts.iter().position(|part| part == folder).ok_or("This place cannot be used")?;
        let [top, rest @ ..] = &parts[start + 1..] else { return Err("This place cannot be used".into()) };
        groups.entry(top.clone()).or_default().push((item, rest.iter().collect()));
    }
    let mut done = Vec::new();
    for (top, items) in groups {
        let (place, new) = (profile.join(&top), profile.join(format!(".{top}.moving")));
        // It may be here from before a power cut. What a newer package has is something else.
        let mark = profile.join(format!(".{top}.moved"));
        let what: String = items.iter().map(|(item, rest)| format!("{} {}\n", item.sum, rest.display())).collect();
        let what = super::package::sum_of(what.as_bytes(), |_| ()).map_err(why)?;
        let before = fs::read_to_string(&mark).ok();
        if before.as_ref().is_some_and(|before| !before.is_empty() && *before != what) {
            return Err("This browser already contains data of websites, and it stays as it is".into());
        }
        if before.is_none() {
            if place.symlink_metadata().is_ok() {
                return Err("This browser already contains data of websites, and it stays as it is".into());
            }
            for (item, rest) in &items {
                locked.put(item, &if rest.as_os_str().is_empty() { new.clone() } else { new.join(crate::long_name::fit_path(rest)) })?;
            }
            crate::safe::write(&mark, what.as_bytes(), 0o600).and_then(|()| fs::rename(&new, &place)).map_err(why)?;
            crate::safe::settle(profile);
        } else if new.symlink_metadata().is_ok() && place.symlink_metadata().is_err() {
            fs::rename(&new, &place).map_err(why)?;
        }
        done.extend(items.iter().map(|(item, _)| item.blob.clone()));
    }
    Ok(done)
}

/* ---------- Staying signed in ---------- */

/// Some sites end a sign-in when the browser closes. With this file, the start script of Brave tells
/// it to go on with all of it where it stopped.
fn stay_file() -> PathBuf {
    home().join(".config/universal-os/stay-signed-in")
}

pub fn stays() -> bool {
    stay_file().exists()
}

/// Counts from the next start of Brave on. Brave has a setting for a part of it.
pub fn set_stay(on: bool) -> Answer<()> {
    if engine::runs() {
        return Err(OPEN.into());
    }
    engine::go_on_where_it_stopped(on).map_err(why)?;
    if on {
        fs::create_dir_all(home().join(".config/universal-os")).map_err(why)?;
        return traces::replace(&stay_file(), "on\n").map_err(why);
    }
    match fs::remove_file(stay_file()) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(why(error)),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_helper_never_gets_a_right_to_cookies() {
        assert_eq!(manifest()["permissions"], json!(["bookmarks", "history"]));
        assert!(manifest()["host_permissions"].is_null() && !HELPER.contains("chrome.cookies"));
    }

    #[test]
    fn sign_ins_that_the_browser_threw_away_are_not_in_place() {
        let site = |kept: u32| vec![json!({ "site": "a.example", "wanted": 2, "kept": kept })];
        let lasting = [json!({ "name": "a", "expires": 9.0 }), json!({ "name": "b" })];
        assert!(is_kept(&site(0), &lasting).unwrap_err().contains("did not keep"));
        assert!(is_kept(&site(1), &lasting).is_ok() && is_kept(&[], &[]).is_ok());
        // Some end with the browser, and nobody can keep those.
        assert!(is_kept(&site(0), &lasting[1..]).is_ok());
    }

    #[test]
    fn data_of_sites_from_a_newer_package_is_not_called_done() {
        use super::super::{locked::tests::{entry, folder}, package::tests::Made};
        let made = Made::new("site-data-newer", &json!({ "version": 1 }), &[]);
        let profile = made.home().join("Default");
        fs::create_dir_all(&profile).unwrap();
        let put = |plain: &[u8]| {
            let one = entry("0001", "edge", Some("~/.config/x/Default/Local Storage/1.log"), plain, json!({ "folder": "Default" }));
            put_site_data_in(&folder(&made.0.join("locked"), &[(one, plain)]).unwrap(), "edge", "Default", &profile)
        };
        assert_eq!(put(b"first").unwrap(), ["0001"]);
        assert_eq!(fs::read(profile.join("Local Storage/1.log")).unwrap(), b"first");
        // Once more after a power cut, before anybody has noted it.
        assert_eq!(put(b"first").unwrap(), ["0001"]);
        assert!(put(b"newer").unwrap_err().contains("already contains"));
        assert_eq!(fs::read(profile.join("Local Storage/1.log")).unwrap(), b"first");
    }

    #[test]
    fn a_browser_is_known_by_its_program() {
        let edge = find("edge").unwrap();
        assert!(edge.is_it("/opt/microsoft/msedge/msedge", "msedge\0") && edge.is_it("/opt/microsoft/msedge/msedge (deleted)", "msedge\0"));
        assert!(!edge.is_it("/opt/microsoft/msedge/msedge", "msedge --type=renderer") && !edge.is_it("/usr/bin/foot", ""));
        assert!(find("opera").is_err());
    }

    #[test]
    fn chrome_and_edge_are_left_alone() {
        let parts = Parts { bookmarks: true, history: true, sign_ins: false };
        for id in ["chrome", "edge", "firefox"] {
            assert!(find(id).unwrap().begin(true, FIRST).is_err());
            assert!(between("brave", id, parts).unwrap_err().contains("does not allow"));
        }
        assert!(between("brave", "brave", parts).is_err());
        assert!(read(find("edge").unwrap()).unwrap_err().contains("extension"));
    }

    #[test]
    fn the_profile_of_firefox_is_found() {
        let data = std::env::temp_dir().join(format!("uos-firefox-{}", std::process::id()));
        let base = data.join(".mozilla/firefox");
        fs::create_dir_all(base.join("b.release")).unwrap();
        fs::create_dir_all(base.join("a.default")).unwrap();
        fs::write(base.join("b.release/places.sqlite"), "").unwrap();
        fs::write(base.join("profiles.ini"), "[Profile0]\nName=default\nIsRelative=1\nPath=a.default\n\n[InstallABC]\nDefault=b.release\nLocked=1\n").unwrap();
        assert_eq!(firefox_profile(&data), Some(base.join("b.release")));
        fs::write(base.join("profiles.ini"), "[InstallABC]\nDefault=../../..\n").unwrap();
        assert_eq!(firefox_profile(&data), None);
        fs::remove_dir_all(data).unwrap();
        assert!(places(b"no database").is_none());
    }

    /// Closes the window of Brave as the end of a session does.
    fn close_brave() {
        let _ = crate::run::run("pkill", &["--full", "--oldest", "^/opt/brave.com/brave/brave --profile-directory"], 5);
        for _ in 0..40 {
            if !engine::runs() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        panic!("Brave did not end");
    }

    /// Needs a home folder that nobody uses, a display, and the site of the script that starts it. It
    /// writes down which cookies it gets.
    #[test]
    #[ignore = "starts Brave, with the home folder that HOME names"]
    fn sign_ins_reach_a_real_browser() {
        assert!(home().starts_with("/tmp"), "only with a home folder for this");
        let day = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64() + 86400.0;
        let cookie = |name: &str, more: Value| {
            let mut one = json!({ "name": name, "value": "made-up-secret", "domain": "site.localhost", "hostOnly": true, "path": "/", "secure": false, "httpOnly": true, "sameSite": "lax", "session": true });
            more.as_object().unwrap().iter().for_each(|(key, value)| one[key] = value.clone());
            one
        };
        let all = json!({ "version": 1, "browser": "edge",
            "cookies": [
                cookie("short", json!({})), cookie("long", json!({ "session": false, "expirationDate": day })), cookie("strict", json!({ "sameSite": "strict" })),
                cookie("ended", json!({ "session": false, "expirationDate": 1000 })),
                cookie("wide", json!({ "domain": ".wide.example", "hostOnly": false, "secure": true, "sameSite": "no_restriction", "session": false, "expirationDate": day })),
                cookie("apart", json!({ "domain": "in.example", "secure": true, "sameSite": "no_restriction", "session": false, "expirationDate": day, "partitionKey": { "topLevelSite": "https://out.example", "hasCrossSiteAncestor": true } })),
            ],
            "bookmarks": [{ "children": [{ "title": "Bar", "children": [{ "title": "Shop", "url": "https://shop.example/" }, { "title": "Folder", "children": [{ "title": "Deep", "url": "https://deep.example/" }] }] }, { "title": "Other", "children": [] }] }],
            "history": [{ "url": "https://seen.example/", "title": "Seen", "lastVisitTime": 1 }],
            "extensions": [{ "id": "a".repeat(32), "name": "Good", "enabled": true }] });
        let file = home().join("edge.uosmove");
        fs::write(&file, signin::tests::close(&all, "a made-up word", signin::ROUNDS)).unwrap();
        assert!(signin::open(&file, "another").is_err());
        // One that the extension itself has closed, if the script brought it.
        if let Ok(own) = std::env::var("UOS_FILE") {
            println!("from the extension: {}", signin::open(Path::new(&own), "a made-up word").unwrap());
        }
        engine::prepare();
        set_stay(true).unwrap();
        let every = Parts { bookmarks: true, history: true, sign_ins: true };
        let done = take_in(signin::open(&file, "a made-up word").unwrap(), find("brave").unwrap(), FIRST, every, None).unwrap();
        println!("taken in: {done}");
        for turn in 1..=3 {
            find("brave").unwrap().show(Some(&format!("http://site.localhost:8099/turn-{turn}"))).unwrap();
            std::thread::sleep(std::time::Duration::from_secs(8));
            assert!(matches!(find("brave").unwrap().begin(false, FIRST), Err(reason) if reason == OPEN));
            close_brave();
        }
        // Without it, what lasts only as long as the browser is open is gone.
        set_stay(false).unwrap();
        find("brave").unwrap().show(Some("http://site.localhost:8099/turn-without")).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(8));
        close_brave();
        println!("from Firefox: {:?}", between("firefox", "brave", Parts { sign_ins: false, ..every }));
        println!("once more: {:?}", between("firefox", "brave", Parts { sign_ins: false, ..every }));
        println!("in Brave: {}", read(find("brave").unwrap()).unwrap());
        two_profiles(&file, every);
    }

    /// A second profile of Edge, with what its sites have saved and with passwords.
    fn two_profiles(file: &Path, every: Parts) {
        use super::super::locked::tests::{entry, folder};
        let brave = find("brave").unwrap();
        set_stay(true).unwrap();
        let list = "name,url,username,password,note\nx,https://x.example/,sam,\"made,up\"\"word\",\ny,https://y.example/,,made-up-two,\nbad,,,,\n";
        let site = entry("0001", "edge", Some("~/.config/microsoft-edge/Profile 3/Local Storage/note"), b"of a site", json!({ "folder": "Profile 3" }));
        let secret = entry("0002", "edge", None, list.as_bytes(), json!({ "folder": "Profile 3", "kind": "passwords" }));
        let locked = folder(&home().join("locked"), &[(site, b"of a site"), (secret, list.as_bytes())]).unwrap();
        let mut known = json!({ "brave/edge/Default": "Default" });
        let profile = profile_for(&mut known, brave, "edge", "Profile 3", "Work").unwrap();
        println!("the profile: {profile}, its data: {:?}", put_site_data(&locked, "edge", "Profile 3", brave, &profile));
        let done = take_in(signin::open(file, "a made-up word").unwrap(), brave, &profile, every, Some(&locked.secret(&locked.items[1]).unwrap())).unwrap();
        println!("into it: passwords {}, sites {}", done["passwords"], done["sites"]);
        println!("once more: {}", take_in(json!({}), brave, &profile, Parts { bookmarks: false, history: false, sign_ins: false }, Some(list.as_bytes())).unwrap());
        let state: Value = serde_json::from_str(&fs::read_to_string(brave.folder().join("Local State")).unwrap()).unwrap();
        println!("its name: {}, the file of the site: {:?}", state["profile"]["info_cache"][&profile]["name"], fs::read_to_string(brave.folder().join(&profile).join("Local Storage/note")));
        println!("in the first profile: {:?}", signin::check(&mut brave.begin(false, FIRST).unwrap(), &[json!({ "name": "wide", "domain": ".wide.example", "url": "https://wide.example/", "path": "/", "value": "made-up-secret" })]).unwrap());
    }

    #[test]
    fn a_file_with_passwords_is_read_as_browsers_write_it() {
        let read = |text: &str| passwords(text.as_bytes()).unwrap();
        let one = read("name,url,username,password,note\r\nShop,https://shop.example/,sam,\"a,\"\"b\nc\",\"\"\r\n");
        assert_eq!(one, [json!({ "url": "https://shop.example/", "username": "sam", "password": "a,\"b\nc", "note": "", "useAccountStore": false })]);
        // Firefox has other columns, and the last line may have no end.
        let two = read("\u{feff}\"url\",\"username\",\"password\",\"httpRealm\"\n\"https://a.example\",\"كلمة\",\"p\",\n\"https://b.example\",\"\",\"q\",");
        assert_eq!((two.len(), &two[0]["username"], &two[1]["password"]), (2, &json!("كلمة"), &json!("q")));
        assert!(passwords(b"a,b\n1,2\n").is_err() && passwords(b"").is_err() && passwords(&[0xff, 0xfe]).is_err());
    }

    #[test]
    fn each_old_profile_gets_one_of_its_own() {
        let nothing = |_: &str| false;
        let mut known = json!({});
        let mut go = |source: &str, folder: &str, is_there: &dyn Fn(&str) -> bool| {
            let chosen = choose_profile(&known, "brave", source, folder, is_there);
            known[format!("brave/{source}/{folder}")] = chosen.as_str().into();
            chosen
        };
        assert_eq!(go("edge", "Default", &nothing), "Default");
        assert_eq!(go("edge", "Profile 1", &nothing), "Profile 1");
        assert_eq!(go("chrome", "Default", &|name| name == "Profile 2"), "Profile 3");
        assert_eq!(go("brave", "Profile 5", &nothing), "Profile 5");
        assert_eq!(go("chrome", "Default", &|_| true), "Profile 3");
    }

    #[test]
    fn data_of_sites_goes_only_into_an_empty_profile() {
        use super::super::locked::tests::{entry, folder};
        let made = super::super::package::tests::Made::new("site-data", &json!({ "version": 1 }), &[]);
        let to = |name: &str| format!("~/.config/microsoft-edge/Profile 1/{name}");
        let edge = |blob: &str, name: &str| entry(blob, "edge", Some(&to(name)), b"x", json!({ "folder": "Profile 1" }));
        let locked = folder(&made.0.join("locked"), &[(edge("1", "Local Storage/leveldb/CURRENT"), b"x"), (edge("2", "IndexedDB/a/b"), b"x")]).unwrap();
        let profile = made.home().join("Default");
        fs::create_dir_all(&profile).unwrap();
        assert_eq!(put_site_data_in(&locked, "edge", "Profile 1", &profile).unwrap(), ["2", "1"]);
        assert!(profile.join("Local Storage/leveldb/CURRENT").is_file() && profile.join("IndexedDB/a/b").is_file());
        // Again after a power cut: what the browser changed since then stays.
        fs::write(profile.join("IndexedDB/a/b"), "new").unwrap();
        assert_eq!(put_site_data_in(&locked, "edge", "Profile 1", &profile).unwrap().len(), 2);
        assert_eq!(fs::read(profile.join("IndexedDB/a/b")).unwrap(), b"new");
        let used = made.home().join("Used");
        fs::create_dir_all(used.join("Local Storage")).unwrap();
        fs::create_dir_all(used.join("IndexedDB")).unwrap();
        assert!(put_site_data_in(&locked, "edge", "Profile 1", &used).is_err());
        assert_eq!(fs::read_dir(&used).unwrap().count(), 2);
    }
}
