//! Limits for accounts that do not manage the computer: time for each day, a rest at night, single
//! apps, new apps and pages of the web. A timer asks every minute, but only while the desktop of
//! somebody with limits is open. Nothing leaves the computer.
//!
//! The rules lie in /etc, how the time was used in /var, and what the bridge of a person may know in
//! /run. The rules of sites are a policy of Brave, which systemd puts into the desktop of the person.

use crate::people::{self, Person, FIRST, GUEST};
use crate::run::{run, Answer};
use crate::{account, household, sessions};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::os::unix::fs::{chown, PermissionsExt};
use std::path::Path;

const RULES: &str = "/etc/universal-os/family.json";
const SITES: &str = "/etc/universal-os/family";
const BOOKS: &str = "/var/lib/universal-os/family";
const NOTES: &str = "/run/universal-os/family";
/// The place where Brave reads it. The image has an empty one, which everybody else sees.
const POLICY: &str = "/etc/brave/policies/managed/family.json";
const TIMER: &str = "universal-os-family.timer";
/// Four weeks can be looked at.
const DAYS: usize = 28;
const DAY: u32 = 24 * 60;
/// What the password of a parent gives on the locked screen.
const MORE: u32 = 30;
/// Kinds of apps that are no Flatpak of their own. The bridge refuses them, see ../../family.rs.
const KINDS: [&str; 4] = ["browser", "terminal", "android", "wine"];

/* ---------- Rules ---------- */

#[derive(Clone, Debug, PartialEq)]
pub struct Rules {
    /// Minutes of a normal and of a free day. Without a number there is no limit.
    day: Option<u32>,
    free: Option<u32>,
    /// The free days of the week. 0 is Sunday.
    weekend: Vec<u32>,
    /// From when to when the computer rests, in minutes of the day, such as 1260 and 420.
    rest: Option<(u32, u32)>,
    /// Minutes for single apps. 0 is not at all.
    apps: BTreeMap<String, u32>,
    /// Whether new apps can be installed.
    store: bool,
    /// "off", "block" or "only".
    mode: String,
    sites: Vec<String>,
    /// Search engines leave out what is not for children.
    safe: bool,
    /// Nobody can read what a parent chose. Then only the password of a parent opens the desktop.
    unknown: bool,
}

impl Default for Rules {
    fn default() -> Self {
        Rules { day: None, free: None, weekend: Vec::new(), rest: None, apps: BTreeMap::new(), store: true, mode: "off".into(), sites: Vec::new(), safe: false, unknown: false }
    }
}

fn is_app(id: &str) -> bool {
    KINDS.contains(&id)
        || (id.len() < 200 && id.contains('.') && !id.starts_with('.') && id.bytes().all(|letter| letter.is_ascii_alphanumeric() || b"._-".contains(&letter)))
}

/// Such as "example.com". It stands for everything below it, too.
fn is_site(site: &str) -> bool {
    let is_part = |part: &str| !part.is_empty() && part.len() < 64 && !part.starts_with('-') && part.bytes().all(|letter| letter.is_ascii_lowercase() || letter.is_ascii_digit() || letter == b'-');
    site.len() < 254 && site.contains('.') && site.split('.').all(is_part)
}

impl Rules {
    fn unknown() -> Self {
        Rules { store: false, mode: "only".into(), safe: true, unknown: true, ..Rules::default() }
    }

    fn read(value: &Value) -> Answer<Self> {
        if !value.is_object() {
            return Err("This rule is not known".into());
        }
        let limit = |value: &Value, most: u32| -> Answer<Option<u32>> {
            match value.as_u64() {
                None if value.is_null() => Ok(None),
                Some(minutes) if minutes <= u64::from(most) => Ok(Some(minutes as u32)),
                _ => Err("This is not a valid time".into()),
            }
        };
        let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
        let rest = match (limit(&value["rest"][0], DAY - 1)?, limit(&value["rest"][1], DAY - 1)?) {
            (Some(from), Some(to)) if from != to => Some((from, to)),
            _ => None,
        };
        let mut apps = BTreeMap::new();
        for (id, minutes) in value["apps"].as_object().into_iter().flatten() {
            if !is_app(id) || apps.len() >= 300 {
                return Err("This app is not known".into());
            }
            if let Some(minutes) = limit(minutes, DAY)? {
                apps.insert(id.clone(), minutes);
            }
        }
        let mode = value["mode"].as_str().unwrap_or("off");
        if !["off", "block", "only"].contains(&mode) {
            return Err("This rule is not known".into());
        }
        let sites: BTreeSet<String> = list(&value["sites"]).iter().filter_map(Value::as_str).map(str::to_owned).collect();
        if let Some(bad) = sites.iter().find(|site| !is_site(site)) {
            return Err(format!("“{}” is not the name of a website", bad.chars().take(60).collect::<String>()));
        }
        if sites.len() > 500 {
            return Err("There are too many sites".into());
        }
        Ok(Rules {
            day: limit(&value["day"], DAY)?,
            free: limit(&value["free"], DAY)?,
            weekend: list(&value["weekend"]).iter().filter_map(Value::as_u64).filter(|day| *day < 7).map(|day| day as u32).collect(),
            rest,
            apps,
            store: value["store"] != false,
            mode: mode.to_owned(),
            sites: sites.into_iter().collect(),
            safe: value["safe"] == true,
            unknown: false,
        })
    }

    fn shown(&self) -> Value {
        json!({
            "day": self.day, "free": self.free, "weekend": self.weekend, "rest": self.rest.map(|(from, to)| [from, to]),
            "apps": self.apps, "store": self.store, "mode": self.mode, "sites": self.sites, "safe": self.safe,
        })
    }

    /// What Brave obeys for this person.
    fn policy(&self) -> Value {
        let mut policy = Map::new();
        let mut add = |name: &str, value: Value| policy.insert(name.into(), value);
        match self.mode.as_str() {
            "block" => drop(add("URLBlocklist", json!(self.sites))),
            "only" => {
                add("URLBlocklist", json!(["*"]));
                // The desktop itself is a page, too, and does not start without this. A star works
                // only for a whole scheme: in a path it is a letter like any other.
                let own = ["file://*".to_owned()];
                add("URLAllowlist", json!([&self.sites[..], &own].concat()));
            }
            _ => {}
        }
        if self.safe {
            add("ForceGoogleSafeSearch", true.into());
            add("ForceYouTubeRestrict", 1.into());
        }
        if self.safe || self.mode != "off" {
            add("IncognitoModeAvailability", 1.into());
            add("TorDisabled", true.into());
        }
        policy.into()
    }
}

/// The rules of all people. Without a file there are none, but one that cannot be read is no answer.
fn all_rules(file: &Path) -> Option<Map<String, Value>> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes).ok().and_then(|value| value.as_object().cloned()),
        Err(error) => (error.kind() == std::io::ErrorKind::NotFound).then(Map::new),
    }
}

fn rules_in(all: Option<&Map<String, Value>>, user: &str) -> Option<Rules> {
    let Some(all) = all else { return Some(Rules::unknown()) };
    let rules = Rules::read(all.get(user)?).unwrap_or_else(|_| Rules::unknown());
    (rules != Rules::default()).then_some(rules)
}

/// The rules of a person, if there are any and the person cannot simply change them. Who manages the
/// computer has none, whatever is in the file.
fn rules_of(person: &Person) -> Option<Rules> {
    if household::is_admin(person) {
        return None;
    }
    rules_in(all_rules(Path::new(RULES)).as_ref(), &person.user)
}

/// Writes the rules of one person. When those of the others cannot be read, they stay unknown until
/// somebody chooses them again, and the damaged file is set aside.
fn change_rules(file: &Path, user: &str, rules: &Rules, others: impl FnOnce() -> Vec<String>) -> Answer<()> {
    let mut all = all_rules(file).unwrap_or_else(|| {
        let mut name = file.file_name().unwrap_or_default().to_owned();
        name.push(".damaged");
        let _ = fs::copy(file, file.with_file_name(name));
        others().into_iter().map(|other| (other, Value::Null)).collect()
    });
    all.insert(user.to_owned(), rules.shown());
    write(&file.to_string_lossy(), &all.into(), None)
}

/* ---------- Time ---------- */

struct Now {
    /// Such as "2026-12-25".
    day: String,
    /// 0 is Sunday.
    weekday: u32,
    minute: u32,
    seconds: u64,
}

fn now() -> Now {
    unsafe {
        let seconds = libc::time(std::ptr::null_mut());
        let mut time: libc::tm = std::mem::zeroed();
        libc::localtime_r(&seconds, &mut time);
        Now {
            day: format!("{:04}-{:02}-{:02}", time.tm_year + 1900, time.tm_mon + 1, time.tm_mday),
            weekday: time.tm_wday as u32,
            minute: (time.tm_hour * 60 + time.tm_min) as u32,
            seconds: seconds as u64,
        }
    }
}

/// How the time of the last weeks was used.
#[derive(Clone, Debug, Default, PartialEq)]
struct Book {
    days: BTreeMap<String, (u32, BTreeMap<String, u32>)>,
    /// Until then no limit counts, in seconds since 1970.
    pass: u64,
    /// When time was counted or given last, to see a clock that goes back.
    seen: u64,
}

/// A clock that goes back by less than this was only set a little.
const LITTLE: u64 = 60;

fn book_file(user: &str) -> String {
    format!("{BOOKS}/{user}.json")
}

impl Book {
    fn read(text: &str) -> Self {
        let value: Value = serde_json::from_str(text).unwrap_or_default();
        let minutes = |value: &Value| value.as_u64().unwrap_or(0).min(u64::from(DAY)) as u32;
        let days = value["days"].as_object().into_iter().flatten().map(|(day, used)| {
            let apps = used["apps"].as_object().into_iter().flatten().map(|(id, time)| (id.clone(), minutes(time))).collect();
            (day.clone(), (minutes(&used["used"]), apps))
        });
        Book { days: days.collect(), pass: value["pass"].as_u64().unwrap_or(0), seen: value["seen"].as_u64().unwrap_or(0) }
    }

    fn of(user: &str) -> Self {
        Book::read(&fs::read_to_string(book_file(user)).unwrap_or_default())
    }

    fn shown(&self) -> Value {
        let days: Map<String, Value> = self.days.iter().map(|(day, (used, apps))| (day.clone(), json!({ "used": used, "apps": apps }))).collect();
        json!({ "days": days, "pass": self.pass, "seen": self.seen })
    }

    fn keep(&self, user: &str) -> Answer<()> {
        write(&book_file(user), &self.shown(), None)
    }

    fn today(&self, now: &Now) -> (u32, BTreeMap<String, u32>) {
        self.days.get(&now.day).cloned().unwrap_or_default()
    }

    /// When the clock was ahead and is right again, the time that a parent gave goes back with it.
    fn follow_clock(&mut self, now: u64) {
        if now + LITTLE < self.seen {
            self.pass = self.pass.saturating_sub(self.seen - now);
        }
        self.seen = now;
    }

    /// One more minute, for the day and for each app that is open.
    fn count(&mut self, now: &Now, open: &BTreeSet<String>) {
        self.follow_clock(now.seconds);
        let (used, apps) = self.days.entry(now.day.clone()).or_default();
        *used += 1;
        for id in open {
            *apps.entry(id.clone()).or_default() += 1;
        }
        // Today stays, also when the clock went back and all others seem to be later.
        while let Some(oldest) = self.days.keys().find(|day| **day != now.day).filter(|_| self.days.len() > DAYS).cloned() {
            self.days.remove(&oldest);
        }
    }
}

fn rests(rest: Option<(u32, u32)>, minute: u32) -> bool {
    rest.is_some_and(|(from, to)| if from < to { (from..to).contains(&minute) } else { minute >= from || minute < to })
}

/// How many minutes are left, and what ends them: "day" or "rest". Nothing when there is no limit.
fn left(rules: &Rules, book: &Book, now: &Now) -> Option<(u32, &'static str)> {
    let unknown = rules.unknown.then_some((0, "unknown"));
    let limit = if rules.weekend.contains(&now.weekday) { rules.free } else { rules.day };
    let of_day = limit.map(|limit| (limit.saturating_sub(book.today(now).0), "day"));
    let of_night = rules.rest.map(|(from, _)| {
        let left = if rests(rules.rest, now.minute) { 0 } else { (from + DAY - now.minute) % DAY };
        (left, "rest")
    });
    let (minutes, why) = [unknown, of_day, of_night].into_iter().flatten().min_by_key(|(minutes, _)| *minutes)?;
    let given = book.pass.saturating_sub(now.seconds).div_ceil(60).min(u64::from(DAY)) as u32;
    Some((minutes.max(given), why))
}

fn over(why: &str) -> &'static str {
    match why {
        "rest" => "The computer is resting at this time",
        "unknown" => "The limits of this account cannot be read",
        _ => "The time for today has ended",
    }
}

/* ---------- Files ---------- */

/// In one step, so nobody reads half of it. Only root, and the group if there is one, can read it.
fn write(path: &str, value: &Value, group: Option<u32>) -> Answer<()> {
    let say = |error: std::io::Error| error.to_string();
    let new = format!("{path}.new");
    if let Some(folder) = Path::new(path).parent() {
        fs::create_dir_all(folder).map_err(say)?;
    }
    fs::write(&new, format!("{value}\n")).and_then(|()| fs::File::open(&new)?.sync_all()).map_err(say)?;
    fs::set_permissions(&new, fs::Permissions::from_mode(if group.is_some() { 0o640 } else { 0o600 })).map_err(say)?;
    if group.is_some() {
        chown(&new, None, group).map_err(say)?;
    }
    fs::rename(&new, path).map_err(say)
}

fn sites_file(user: &str) -> String {
    format!("{SITES}/{user}.json")
}

/// The unit of the desktop puts this file in the place of the empty policy.
pub fn unit_line(person: &Person) -> String {
    format!("BindReadOnlyPaths=-{}:{POLICY}\n", sites_file(&person.user))
}

/// The file stays the same one and only its text changes, so an open desktop sees it.
pub fn write_policy(person: &Person) -> Answer<()> {
    let rules = rules_of(person).unwrap_or_default();
    let file = sites_file(&person.user);
    // What was written last is nearer to what a parent chose.
    if rules.unknown && Path::new(&file).exists() {
        return Ok(());
    }
    let policy = rules.policy();
    let done = fs::create_dir_all(SITES)
        .and_then(|()| fs::write(&file, format!("{policy}\n")))
        .and_then(|()| fs::set_permissions(&file, fs::Permissions::from_mode(0o644)));
    done.map_err(|error| error.to_string())
}

/// What the bridge of the person tells and refuses. Without rules there is no such file.
fn tell(person: &Person, rules: &Rules, book: &Book, now: &Now) -> Answer<()> {
    let (used, apps) = book.today(now);
    let state = left(rules, book, now);
    let limits: Map<String, Value> = rules
        .apps
        .iter()
        .map(|(id, limit)| (id.clone(), json!({ "limit": limit, "used": apps.get(id).unwrap_or(&0) })))
        .collect();
    let note = json!({
        "left": state.map(|(minutes, _)| minutes), "why": state.map(|(_, why)| why), "used": used, "day": now.day,
        "rest": rules.rest.map(|(from, to)| [from, to]), "apps": limits, "store": rules.store, "mode": rules.mode,
    });
    write(&note_file(person.uid), &note, Some(person.gid))
}

fn note_file(uid: u32) -> String {
    format!("{NOTES}/{uid}.json")
}

/* ---------- Every minute ---------- */

/// "app-flatpak-org.gimp.GIMP-812.scope" is org.gimp.GIMP.
fn app_of(scope: &str) -> Option<String> {
    let name = scope.strip_prefix("app-flatpak-")?.strip_suffix(".scope")?;
    Some(name.rsplit_once('-')?.0.replace("\\x2d", "-"))
}

/// The apps from Flathub that are open, with the place where the kernel keeps their programs together.
fn open_apps(uid: u32) -> Vec<(String, std::path::PathBuf)> {
    let place = format!("/sys/fs/cgroup/user.slice/user-{uid}.slice/user@{uid}.service/app.slice");
    let folders = fs::read_dir(place).into_iter().flatten().flatten();
    folders.filter_map(|entry| Some((app_of(entry.file_name().to_str()?)?, entry.path()))).collect()
}

/// Runs once a minute. When nobody with limits is there, the timer ends.
pub fn tick() {
    let mut is_needed = false;
    for person in people::all().into_iter().filter(|person| person.uid != FIRST) {
        let Some(rules) = rules_of(&person) else { continue };
        if !sessions::is_on(&person) {
            continue;
        }
        is_needed = true;
        if let Err(reason) = look_at(&person, &rules) {
            eprintln!("The time of number {} was not counted ({reason})", person.uid);
        }
    }
    if !is_needed {
        let _ = run("systemctl", &["stop", TIMER], 20);
    }
}

fn look_at(person: &Person, rules: &Rules) -> Answer<()> {
    let now = now();
    let mut book = Book::of(&person.user);
    let is_locked = sessions::is_locked(person.uid);
    if !is_locked {
        let open = open_apps(person.uid);
        book.count(&now, &open.iter().map(|(id, _)| id.clone()).collect());
        book.keep(&person.user)?;
        let today = book.today(&now).1;
        for (id, place) in open {
            let used = today.get(&id).unwrap_or(&0);
            if rules.apps.get(&id).is_some_and(|limit| used > limit) {
                // Ends everything in there at once.
                let _ = fs::write(place.join("cgroup.kill"), "1");
            }
        }
    }
    tell(person, rules, &book, &now)?;
    if !matches!(left(rules, &book, &now), Some((0, _))) {
        return Ok(());
    }
    if !is_locked {
        eprintln!("The time of number {} is over", person.uid);
        return sessions::lock(person.uid);
    }
    // After a minute the desktop has to be covered. When it is not, somebody has seen to that.
    if sessions::is_covered(person.uid) { Ok(()) } else { sessions::end(person) }
}

/// The desktop of this person opens now, or its rules have changed.
pub fn follow(person: &Person) {
    let Some(rules) = rules_of(person) else {
        let _ = fs::remove_file(note_file(person.uid));
        return;
    };
    let done = tell(person, &rules, &Book::of(&person.user), &now()).and_then(|()| run("systemctl", &["start", TIMER], 20).map(drop));
    if let Err(reason) = done {
        eprintln!("The limits of number {} are not looked at ({reason})", person.uid);
    }
}

/// Asked before the desktop opens. When the time is over, the password of somebody who manages the
/// computer gives some more of it. A PIN does not count then.
pub fn enter(asker: u32, person: &Person, password: &str) -> Answer<()> {
    let check = || if person.uid == GUEST { Ok(()) } else { account::verify_or_pin(asker, person, password) };
    let Some(rules) = rules_of(person) else { return check() };
    let mut book = Book::of(&person.user);
    let now = now();
    let Some((0, why)) = left(&rules, &book, &now) else { return check() };
    if person.uid == GUEST {
        return Err(over(why).into());
    }
    let parents: Vec<Person> = people::all().into_iter().filter(household::is_admin).collect();
    let names: Vec<&str> = std::iter::once(&person.user).chain(parents.iter().map(|parent| &parent.user)).map(String::as_str).collect();
    if account::verify_one_of(asker, &names, password)? == 0 {
        return Err(format!("{}. The password of a parent adds {MORE} more minutes", over(why)));
    }
    (book.pass, book.seen) = (now.seconds + u64::from(MORE) * 60, now.seconds);
    book.keep(&person.user)
}

/* ---------- For who manages the computer ---------- */

fn flatpaks_of(person: &Person) -> Vec<String> {
    let folder = Path::new(&person.home).join(".local/share/flatpak/app");
    let names = fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok());
    let mut names: Vec<String> = names.filter(|name| is_app(name)).take(300).collect();
    names.sort();
    names
}

pub fn list() -> Value {
    let now = now();
    let all = people::all().into_iter().filter(|person| !household::is_admin(person));
    let list: Vec<Value> = all
        .map(|person| {
            let rules = rules_of(&person).unwrap_or_default();
            let is_unknown = rules.unknown;
            let book = Book::of(&person.user);
            json!({
                "user": person.user, "name": person.name, "uid": person.uid, "guest": person.uid == GUEST, "rules": if is_unknown { Rules::default().shown() } else { rules.shown() }, "unknown": is_unknown,
                "days": book.shown()["days"], "left": left(&rules, &book, &now).map(|(minutes, _)| minutes), "today": now.day,
                "on": sessions::is_on(&person), "apps": flatpaks_of(&person),
            })
        })
        .collect();
    list.into()
}

fn limited(user: &str) -> Answer<Person> {
    let person = people::all().into_iter().find(|person| person.user == user).ok_or("This account no longer exists")?;
    if household::is_admin(&person) {
        return Err("Those who manage this computer have no limits".into());
    }
    Ok(person)
}

pub fn set(user: &str, wish: &Value) -> Answer<()> {
    let person = limited(user)?;
    let rules = Rules::read(wish)?;
    let others = || people::all().into_iter().filter(|other| !household::is_admin(other)).map(|other| other.user).collect();
    change_rules(Path::new(RULES), &person.user, &rules, others)?;
    refresh(&person)
}

/// The rules count from now on, also in a desktop that is open.
pub fn refresh(person: &Person) -> Answer<()> {
    write_policy(person)?;
    if sessions::is_on(person) {
        follow(person);
    }
    Ok(())
}

pub fn give(user: &str, minutes: u64) -> Answer<()> {
    let person = limited(user)?;
    if ![15, 30, 60, 120].contains(&minutes) {
        return Err("This is not a valid time".into());
    }
    let mut book = Book::of(&person.user);
    let now = now().seconds;
    book.follow_clock(now);
    book.pass = book.pass.max(now) + minutes * 60;
    book.keep(&person.user)?;
    if sessions::is_on(&person) {
        follow(&person);
    }
    Ok(())
}

/// The account is gone.
pub fn forget(person: &Person) {
    // Without the others nothing is written, because theirs would be gone too.
    if let Some(mut all) = all_rules(Path::new(RULES)) {
        if all.remove(&person.user).is_some() {
            let _ = write(RULES, &all.into(), None);
        }
    }
    for file in [sites_file(&person.user), book_file(&person.user), note_file(person.uid)] {
        let _ = fs::remove_file(file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(weekday: u32, minute: u32) -> Now {
        Now { day: "2026-12-25".into(), weekday, minute, seconds: 1_000_000 }
    }

    fn rules() -> Rules {
        let wish = json!({
            "day": 60, "free": 120, "weekend": [5, 6], "rest": [1260, 420], "apps": { "org.gimp.GIMP": 30, "terminal": 0, "browser": null },
            "store": false, "mode": "only", "sites": ["example.com", "example.com"], "safe": true,
        });
        Rules::read(&wish).unwrap()
    }

    #[test]
    fn rules_are_checked_and_stay_the_same() {
        let rules = rules();
        assert_eq!((rules.day, rules.free, rules.rest, rules.store), (Some(60), Some(120), Some((1260, 420)), false));
        assert_eq!(rules.apps, BTreeMap::from([("org.gimp.GIMP".into(), 30), ("terminal".into(), 0)]));
        assert_eq!(rules.sites, ["example.com"]);
        assert_eq!(Rules::read(&rules.shown()).unwrap(), rules);
        assert_eq!(Rules::read(&json!({})).unwrap(), Rules::default());
        for bad in [
            json!({ "day": 5000 }), json!({ "day": "x" }), json!({ "rest": [2000, 3] }), json!({ "apps": { "../x": 3 } }), json!({ "apps": { "a b.c": 3 } }),
            json!({ "mode": "all" }), json!({ "sites": ["https://example.com"] }), json!({ "sites": ["com"] }), json!({ "sites": ["a..b"] }), json!({ "sites": ["*"] }),
        ] {
            assert!(Rules::read(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn rules_that_cannot_be_read_are_not_the_same_as_none() {
        let folder = std::env::temp_dir().join(format!("uos-family-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("family.json");
        let of = |user: &str| rules_in(all_rules(&file).as_ref(), user);
        assert_eq!(of("lina"), None, "nobody made a rule");
        for damaged in ["", "{\"lina\":{\"da", "[]"] {
            fs::write(&file, damaged).unwrap();
            assert_eq!(of("lina"), Some(Rules::unknown()), "{damaged}");
        }
        assert_eq!(left(&Rules::unknown(), &Book::default(), &at(1, 600)), Some((0, "unknown")));
        let given = Book { pass: 1_000_000 + 30 * 60, ..Book::default() };
        assert_eq!(left(&Rules::unknown(), &given, &at(1, 600)), Some((30, "unknown")), "a parent opened it");
        assert_eq!(Rules::unknown().policy()["URLBlocklist"], json!(["*"]));
        // New limits for one child do not free the other one.
        let children = || vec!["lina".to_owned(), "omar".to_owned()];
        change_rules(&file, "lina", &rules(), children).unwrap();
        assert_eq!((of("lina"), of("omar")), (Some(rules()), Some(Rules::unknown())));
        assert_eq!(fs::read_to_string(folder.join("family.json.damaged")).unwrap(), "[]");
        change_rules(&file, "omar", &Rules::default(), children).unwrap();
        assert_eq!((of("lina"), of("omar")), (Some(rules()), None));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn the_time_of_a_day_ends() {
        let rules = rules();
        let mut book = Book::default();
        assert_eq!(left(&rules, &book, &at(1, 600)), Some((60, "day")));
        assert_eq!(left(&rules, &book, &at(5, 600)), Some((120, "day")), "a free day");
        for _ in 0..60 {
            book.count(&at(1, 600), &BTreeSet::from(["org.gimp.GIMP".to_owned()]));
        }
        assert_eq!(left(&rules, &book, &at(1, 600)), Some((0, "day")));
        assert_eq!(book.today(&at(1, 600)).1["org.gimp.GIMP"], 60);
        book.pass = 1_000_000 + 15 * 60;
        assert_eq!(left(&rules, &book, &at(1, 600)), Some((15, "day")), "a parent gave more");
        assert_eq!(left(&Rules::default(), &book, &at(1, 600)), None);
        assert_eq!(Book::read(&book.shown().to_string()), book);
    }

    #[test]
    fn the_night_goes_over_midnight() {
        let rules = Rules { rest: Some((1260, 420)), ..Rules::default() };
        let left = |minute| left(&rules, &Book::default(), &at(1, minute));
        assert_eq!((left(1250), left(1260), left(0), left(419)), (Some((10, "rest")), Some((0, "rest")), Some((0, "rest")), Some((0, "rest"))));
        assert_eq!(left(420), Some((840, "rest")));
        assert!(rests(Some((60, 120)), 60) && !rests(Some((60, 120)), 120) && !rests(None, 0));
    }

    #[test]
    fn only_some_weeks_are_kept() {
        let mut book = Book::default();
        for day in 1..=31 {
            book.count(&Now { day: format!("2026-12-{day:02}"), ..at(0, 0) }, &BTreeSet::new());
        }
        assert_eq!((book.days.len(), book.days.keys().next().map(String::as_str)), (DAYS, Some("2026-12-04")));
    }

    #[test]
    fn a_clock_that_goes_back_keeps_today_and_gives_no_more_time() {
        let mut book = Book::default();
        for day in 1..=28 {
            book.count(&Now { day: format!("2027-03-{day:02}"), ..at(0, 0) }, &BTreeSet::new());
        }
        let rules = rules();
        for _ in 0..60 {
            book.count(&at(1, 600), &BTreeSet::new());
        }
        assert_eq!((book.days.len(), left(&rules, &book, &at(1, 600))), (DAYS, Some((0, "day"))));
        // A parent gave 15 minutes while the clock was three hours ahead.
        (book.seen, book.pass) = (1_000_000 + 10_800, 1_000_000 + 10_800 + 15 * 60);
        book.count(&at(1, 600), &BTreeSet::new());
        assert_eq!(left(&rules, &book, &at(1, 600)), Some((15, "day")));
        // A few seconds back are nothing.
        book.count(&Now { seconds: 1_000_000 - 5, ..at(1, 600) }, &BTreeSet::new());
        assert_eq!(book.pass, 1_000_000 + 15 * 60);
    }

    #[test]
    fn brave_gets_a_policy() {
        let policy = rules().policy();
        assert_eq!(policy["URLBlocklist"], json!(["*"]));
        assert_eq!(policy["URLAllowlist"], json!(["example.com", "file://*"]));
        assert_eq!((&policy["TorDisabled"], &policy["ForceYouTubeRestrict"]), (&json!(true), &json!(1)));
        assert_eq!(Rules::default().policy(), json!({}));
        let block = Rules { mode: "block".into(), sites: vec!["example.com".into()], ..Rules::default() };
        assert_eq!((&block.policy()["URLBlocklist"], block.policy().get("URLAllowlist")), (&json!(["example.com"]), None));
        // The image has the empty policy that the one of a person covers.
        let empty = Path::new(env!("CARGO_MANIFEST_DIR")).join("../image/config/includes.chroot").join(POLICY.trim_start_matches('/'));
        assert_eq!(fs::read_to_string(empty).unwrap().trim(), "{}");
    }

    #[test]
    fn apps_are_read_from_the_names_of_systemd() {
        assert_eq!(app_of("app-flatpak-org.a\\x2db.C-56.scope").as_deref(), Some("org.a-b.C"));
        assert_eq!(app_of("app-gnome-x.scope"), None);
    }
}
