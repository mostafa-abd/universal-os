//! The backup of the home folder on a disk or a server that the user has connected: by itself, once an
//! hour or a day, while it is there and the computer has little to do. store.rs reads and writes it,
//! shelf.rs opens it for looking, and bring.rs takes everything back.
//!
//! <disk>/Universal OS Backups/<name>/about.json    { "format", "user", "computer", "made", "locked" }
//! <disk>/Universal OS Backups/<name>/data/         the backup itself, in the format of restic
//! ~/.config/universal-os/backup/choices.json       { "disk", "name", "folder", "locked", "every", "leave" }
//! ~/.config/universal-os/backup/password           only for a backup with a password

mod bring;
pub mod shelf;
mod store;

pub use bring::{bring, forget_apps, settle};

use crate::files::{self, home, why};
use crate::run::Answer;
use crate::socket::ask;
use crate::{device, disks, notices, owner, past, safe, traces, vault};
use serde_json::{json, Value};
use std::fs;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use store::Store;

const TOP: &str = "Universal OS Backups";
const HOUR: u64 = 3600;
const DAY: u64 = 24 * HOUR;
/// The start of the computer has enough to do.
const FIRST_LOOK: Duration = Duration::from_secs(5 * 60);
const EACH_LOOK: Duration = Duration::from_secs(5 * 60);
/// After a failure that nobody was waiting for.
const REST: Duration = Duration::from_secs(HOUR);
/// Below this, the oldest versions go first.
const LEAST_ROOM: u64 = 1_000_000_000;
/// So long the user hears nothing when the disk is not there.
const PATIENCE: u64 = 10 * DAY;
const LEAST_LETTERS: usize = 8;

/// What can be had again, or is of no use anywhere else. Settings shows the same list in words.
const LEFT_OUT: [&str; 30] = [
    ".cache", ".local/share/Trash", ".local/share/flatpak", ".local/state/universal-os/backup.json",
    ".local/state/universal-os/crashes", ".local/share/universal-os/bringing", ".local/share/universal-os/rar", ".local/share/universal-os/player",
    ".local/share/universal-os/store", ".local/share/universal-os/screen-text", ".local/share/universal-os/rclone", ".local/share/waydroid",
    ".var/app/*/cache", ".var/app/*/.cache", ".config/universal-os/shell.old",
    ".config/**/Cache", ".config/**/Code Cache", ".config/**/GPUCache", ".config/**/ShaderCache", ".config/**/GrShaderCache",
    ".config/**/GraphiteDawnCache", ".config/**/DawnWebGPUCache", ".config/**/DawnGraphiteCache", ".config/**/CacheStorage",
    ".config/**/component_crx_cache", ".config/**/Crash Reports", "**/*.crdownload", "**/*.part",
    // Copies that are not whole yet, see transfer.rs.
    "**/.universal-os-part-*",
    // The same while a folder gets a password or loses it, see vault/convert.rs.
    "**/.universal-os-lock-*",
];

/// What the page shows while something is done: { "step", "percent" }.
static NOW: Mutex<Option<Value>> = Mutex::new(None);
/// Only one thing at a time.
static ONE: Mutex<()> = Mutex::new(());
static TELL: OnceLock<Box<dyn Fn(Value) + Send + Sync>> = OnceLock::new();
/// Whether the user wants one now.
static ASKED: Mutex<bool> = Mutex::new(false);
static WAKE: Condvar = Condvar::new();

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs())
}

/* ---------- What is remembered ---------- */

fn folder() -> PathBuf {
    home().join(".config/universal-os/backup")
}

fn read(path: &Path) -> Value {
    safe::json(path).unwrap_or_default()
}

/// Null until there is a backup.
fn choices() -> Value {
    read(&folder().join("choices.json"))
}

fn write_choices(choices: &Value) -> Answer<()> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder()).map_err(why)?;
    safe::write(&folder().join("choices.json"), choices.to_string().as_bytes(), 0o600).map_err(why)
}

fn notes_file() -> PathBuf {
    home().join(".local/state/universal-os/backup.json")
}

/// { "last", "size", "problem", "unread", "told", "tidied", "checked" }
fn notes() -> Value {
    Some(read(&notes_file())).filter(Value::is_object).unwrap_or_else(|| json!({}))
}

fn note(change: Value) {
    let mut all = notes();
    for (key, value) in change.as_object().into_iter().flatten() {
        all[key] = value.clone();
    }
    let _ = notes_file().parent().map(fs::create_dir_all);
    let _ = safe::write(&notes_file(), all.to_string().as_bytes(), 0o600);
}

/* ---------- The disk ---------- */

/// The names in the list of the kernel have numbers for blanks.
fn plain_path(text: &str) -> String {
    let mut bytes = Vec::new();
    let mut rest = text.as_bytes();
    while let [first, end @ ..] = rest {
        let number = end.get(..3).filter(|_| *first == b'\\').and_then(|digits| u8::from_str_radix(std::str::from_utf8(digits).ok()?, 8).ok());
        bytes.push(number.unwrap_or(*first));
        rest = if number.is_some() { &end[3..] } else { end };
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// The kind of file system in a place and the device behind it, by /proc/self/mountinfo.
fn mounted(mounts: &str, place: &Path) -> Option<(String, PathBuf)> {
    let one = |line: &str| {
        let (before, after) = line.split_once(" - ")?;
        let is_here = Path::new(&plain_path(before.split(' ').nth(4)?)) == place;
        let mut words = after.split(' ');
        is_here.then(|| (words.next().unwrap_or_default().to_owned(), PathBuf::from(plain_path(words.next().unwrap_or_default()))))
    };
    mounts.lines().rev().find_map(one)
}

fn mounted_now(place: &Path) -> Option<(String, PathBuf)> {
    mounted(&fs::read_to_string("/proc/self/mountinfo").ok()?, place)
}

/// Servers that write at once. The disks of companies on the internet only take files later, and then
/// nobody knows whether a backup is complete.
fn is_server(kind: &str) -> bool {
    ["cifs", "smb3", "nfs", "nfs4", "fuse.sshfs"].contains(&kind)
}

/// The number of a server in the list of disks stays the same for ever, and larger than all others.
const FIRST_SERVER: u64 = 2_000_000;
const SERVER: &str = "server:";

fn server_number(id: &str) -> Option<u64> {
    id.strip_prefix(SERVER)?.parse().ok().filter(|number| *number >= FIRST_SERVER)
}

/// What is remembered of a disk that the page has chosen.
fn lasting_id(disk: &str, place: &Path) -> Option<String> {
    let server = format!("{SERVER}{disk}");
    match server_number(&server) {
        Some(_) => is_server(&mounted_now(place)?.0).then_some(server),
        None => id_of(place),
    }
}

/// A name for the disk or the server that is open at a place. It is the same the next time.
pub fn disk_name(place: &Path) -> Option<String> {
    id_of(place).or_else(|| {
        let (kind, source) = mounted_now(place)?;
        (!source.starts_with("/dev")).then(|| format!("{kind} {}", source.display()))
    })
}

/// The number that the file system of a disk keeps for ever, wherever it is plugged in.
fn id_of(place: &Path) -> Option<String> {
    let device = mounted_now(place)?.1.canonicalize().ok()?;
    let links = fs::read_dir("/dev/disk/by-uuid").ok()?.flatten();
    links.into_iter().find(|link| link.path().canonicalize().is_ok_and(|path| path == device))?.file_name().into_string().ok()
}

fn find_disk(id: &str) -> Option<(u32, PathBuf)> {
    if let Some(number) = server_number(id) {
        return Some((number.try_into().ok()?, disks::root(&number.to_string()).ok()?));
    }
    disks::roots().into_iter().find(|(_, place)| id_of(place).as_deref() == Some(id))
}

/// Connects the server of the backup when it is away and its password is known. Says whether it did.
fn connect(choices: &Value) -> bool {
    let id = choices["disk"].as_str().unwrap_or_default();
    server_number(id).is_some_and(|number| find_disk(id).is_none() && disks::open(number).is_ok())
}

/// Free and whole size, in bytes. Zero when nobody knows.
fn room(place: &Path) -> (u64, u64) {
    let path = std::ffi::CString::new(place.as_os_str().as_encoded_bytes()).unwrap_or_default();
    let mut about = unsafe { std::mem::zeroed::<libc::statvfs>() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut about) } != 0 {
        return (0, 0);
    }
    (about.f_bavail * about.f_frsize, about.f_blocks * about.f_frsize)
}

const AWAY: &str = "The backup disk is not connected";

/// The backup of this computer, when its disk is there.
fn target(choices: &Value) -> Answer<(PathBuf, Store)> {
    let place = find_disk(choices["disk"].as_str().ok_or("There is no backup yet")?).ok_or(AWAY)?.1;
    let name = choices["folder"].as_str().unwrap_or_default();
    let password = match choices["locked"] == true {
        true => Some(fs::read_to_string(folder().join("password")).map_err(|_| "The password of the backup is missing. Set it up again")?),
        false => None,
    };
    let data = place.join(TOP).join(name).join("data");
    if !data.is_dir() {
        return Err("The backup no longer exists on its disk".into());
    }
    Ok((place, Store { place: data, password }))
}

/// Where a backup lies that was found on a disk. Both names come from the page.
fn place_on(disk: &str, name: &str) -> Answer<PathBuf> {
    let place = disks::root(disk)?.join(TOP).join(files::good_name(name)?);
    if read(&place.join("about.json")).is_object() { Ok(place) } else { Err("There is no longer a backup in this place".into()) }
}

fn store_on(disk: &str, name: &str, password: &str) -> Answer<Store> {
    let place = place_on(disk, name)?;
    let locked = read(&place.join("about.json"))["locked"] == true;
    // The user does not have to type the password of the own backup.
    if password.is_empty() {
        if let Ok((_, store)) = target(&choices()) {
            if store.place == place.join("data") {
                return Ok(store);
            }
        }
    }
    Ok(Store { place: place.join("data"), password: locked.then(|| password.to_owned()) })
}

/* ---------- What the page asks ---------- */

pub fn state() -> Value {
    let (choices, notes) = (choices(), notes());
    let running = NOW.lock().unwrap().clone();
    let mut state = json!({ "running": running, "apps": bring::missing_apps(), "waits": bring::is_waiting(), "on": choices.is_object() });
    if choices.is_object() {
        for key in ["name", "locked", "every", "leave"] {
            state[key] = choices[key].clone();
        }
        state["server"] = choices["disk"].as_str().and_then(server_number).is_some().into();
        for key in ["last", "size", "problem", "unread"] {
            state[key] = notes[key].clone();
        }
        let place = choices["disk"].as_str().and_then(find_disk);
        state["there"] = place.is_some().into();
        if let Some((id, place)) = place {
            let (free, whole) = room(&place);
            state["id"] = id.into();
            state["free"] = free.into();
            state["whole"] = whole.into();
        }
    }
    state
}

fn tell() {
    if let Some(tell) = TELL.get() {
        tell(state());
    }
}

fn show(step: &str, percent: Option<u64>) {
    let new = json!({ "step": step, "percent": percent });
    let is_new = NOW.lock().unwrap().replace(new.clone()).as_ref() != Some(&new);
    if is_new {
        tell();
    }
}

/// The backups that are on a disk already, also those of other computers.
pub fn found(disk: &str) -> Answer<Value> {
    let entries = fs::read_dir(disks::root(disk)?.join(TOP)).into_iter().flatten().flatten();
    let one = |entry: fs::DirEntry| {
        let mut about = Some(read(&entry.path().join("about.json"))).filter(Value::is_object)?;
        about["folder"] = entry.file_name().to_str()?.into();
        let changed = entry.path().join("data/snapshots").metadata().and_then(|about| about.modified()).ok();
        about["last"] = changed.and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map(|time| time.as_secs()).into();
        Some(about)
    };
    let mut all: Vec<Value> = entries.filter_map(one).collect();
    all.sort_by_key(|about| std::cmp::Reverse(about["last"].as_u64()));
    Ok(all.into())
}

/// The versions in a backup on a disk, for taking everything back.
pub fn times(disk: &str, name: &str, password: &str) -> Answer<Value> {
    let store = store_on(disk, name, password)?;
    store::begin();
    store.times().map(Value::from)
}

fn person() -> (String, String) {
    let user = home().file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let computer = fs::read_to_string("/etc/hostname").map(|text| text.trim().to_owned()).unwrap_or_default();
    (user, computer)
}

const README: &str = "This is a backup that Universal OS has made.\n\n\
    To get files back, connect the disk to a computer with Universal OS and open\n\
    System Settings > Backup.\n\n\
    On any other system, the free program restic (https://restic.net) opens it:\n\n    \
    restic --repo data snapshots\n    restic --repo data restore latest --target <a folder>\n\n\
    A backup without a password also needs the option --insecure-no-password.\n";

/// The password of the backup in use, for the person who chose it.
pub fn password() -> Option<String> {
    fs::read_to_string(folder().join("password")).ok().filter(|password| !password.is_empty())
}

/// Begins a backup on a disk, or goes on with the one in `name`. Without a password, everybody who
/// has the disk can read it.
pub fn start(disk: &str, name: &str, password: &str) -> Answer<Value> {
    let one = ONE.try_lock().map_err(|_| BUSY)?;
    let root = disks::root(disk)?;
    let id = lasting_id(disk, &root).ok_or("This disk cannot hold a backup")?;
    let shown = disks::name_of(disk).unwrap_or_else(|| "Disk".into());
    store::begin();
    let (folder_name, locked) = if name.is_empty() {
        make_new(&root, password)?
    } else {
        let store = store_on(disk, name, password)?;
        store.test()?;
        (name.to_owned(), store.password.is_some())
    };
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder()).map_err(why)?;
    if locked {
        safe::write(&folder().join("password"), password.as_bytes(), 0o600).map_err(why)?;
    }
    shelf::close();
    let _ = fs::remove_file(notes_file());
    write_choices(&json!({ "disk": id, "name": shown, "folder": folder_name, "locked": locked, "every": "hour", "leave": [] }))?;
    drop(one);
    now_please()
}

fn make_new(root: &Path, password: &str) -> Answer<(String, bool)> {
    let locked = !password.is_empty();
    if locked && password.chars().count() < LEAST_LETTERS {
        return Err(format!("The password needs {LEAST_LETTERS} characters or more"));
    }
    let top = root.join(TOP);
    fs::create_dir_all(&top).map_err(why)?;
    let (user, computer) = person();
    let place = files::free(&top, &format!("{user} on {computer}"));
    let store = Store { place: place.join("data"), password: locked.then(|| password.to_owned()) };
    let about = json!({ "format": 1, "user": user, "computer": computer, "made": now(), "locked": locked });
    let made = store.make().and_then(|()| {
        fs::write(place.join("README.txt"), README).map_err(why)?;
        safe::write(&place.join("about.json"), about.to_string().as_bytes(), 0o644).map_err(why)
    });
    if let Err(reason) = made {
        let _ = fs::remove_dir_all(&place);
        let _ = fs::remove_dir(&top);
        return Err(reason);
    }
    Ok((place.file_name().unwrap_or_default().to_string_lossy().into_owned(), locked))
}

const BUSY: &str = "The backup is currently in use. Try again in some minutes";

/// The answer comes at once, and the page sees how it goes on.
pub fn now_please() -> Answer<Value> {
    let choices = choices();
    connect(&choices);
    target(&choices)?;
    *ASKED.lock().unwrap() = true;
    WAKE.notify_all();
    Ok(Value::Null)
}

pub fn stop() -> Answer<Value> {
    store::stop();
    Ok(Value::Null)
}

/// How often, and which folders are left out.
pub fn set(key: &str, value: &Value) -> Answer<Value> {
    let mut choices = choices();
    if !choices.is_object() {
        return Err("There is no backup yet".into());
    }
    match key {
        "every" if ["hour", "day", "never"].contains(&value.as_str().unwrap_or_default()) => {}
        "leave" => {
            let list = value.as_array().filter(|list| list.len() <= 200).ok_or("Unknown request")?;
            for path in list {
                // It can be gone already, and stands in a list where each line is one.
                let path = path.as_str().filter(|path| !path.contains('\n')).ok_or("This folder cannot be left out")?;
                if path.is_empty() || path.starts_with('/') || path.split('/').any(|part| part.is_empty() || part.starts_with('.')) {
                    return Err("Only folders in your home folder can be left out".into());
                }
            }
        }
        _ => return Err("Unknown request".into()),
    }
    choices[key] = value.clone();
    write_choices(&choices)?;
    WAKE.notify_all();
    Ok(Value::Null)
}

/// Stops making backups. What is on the disk stays there.
pub fn leave() -> Answer<Value> {
    store::stop();
    let _one = ONE.lock().unwrap();
    shelf::close();
    fs::remove_dir_all(folder()).map_err(why)?;
    let _ = fs::remove_file(notes_file());
    Ok(Value::Null)
}

/// Opens the backup, so that Earlier Versions shows what is in it too. False when its disk is away.
pub fn look() -> Answer<Value> {
    let choices = choices();
    if !choices.is_object() {
        return Ok(false.into());
    }
    connect(&choices);
    match target(&choices) {
        Ok((_, store)) => shelf::open(&store).map(|()| true.into()),
        Err(reason) if reason == AWAY => Ok(false.into()),
        Err(reason) => Err(reason),
    }
}

/// Before a disk leaves. Otherwise it would be in use.
pub fn let_go(id: u64) {
    let ours = choices()["disk"].as_str().and_then(find_disk);
    if ours.is_some_and(|(disk, _)| u64::from(disk) == id) {
        store::stop();
        shelf::close();
        // Whoever holds it ends soon after it was stopped.
        for _ in 0..100 {
            if ONE.try_lock().is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

/* ---------- By itself ---------- */

/// A time in the future comes from a clock that was wrong.
fn is_due(every: &str, last: Option<u64>, now: u64) -> bool {
    let pause = match every {
        "hour" => HOUR,
        "day" => DAY,
        _ => return false,
    };
    // A little earlier, so that it does not move by some minutes each time.
    last.is_none_or(|last| last > now || now - last >= pause - 5 * 60)
}

/// Whoever is late does not wait for a quiet moment any more.
fn is_late(every: &str, last: Option<u64>, now: u64) -> bool {
    let most = if every == "day" { DAY + 4 * HOUR } else { 2 * HOUR };
    last.is_none_or(|last| last > now || now - last >= most)
}

/// Less than half of the processor had work in the last minute.
fn is_quiet() -> bool {
    let load = fs::read_to_string("/proc/loadavg").ok().and_then(|text| text.split(' ').next()?.parse::<f64>().ok());
    let cores = std::thread::available_parallelism().map_or(1, |cores| cores.get());
    load.is_none_or(|load| load < cores as f64 / 2.0)
}

fn enough_power() -> bool {
    let battery = device::battery();
    battery["state"] != "Discharging" || battery["charge"].as_u64().is_some_and(|charge| charge >= 40)
}

/// Runs for as long as the desktop does, and sleeps when there is no backup.
pub fn keep(news: impl Fn(Value) + Send + Sync + 'static) {
    if !owner::is_installed() {
        return;
    }
    let _ = TELL.set(Box::new(news));
    let (mut failed, mut tried): (Option<Instant>, Option<Instant>) = (None, None);
    let mut pause = FIRST_LOOK;
    loop {
        let asked = {
            let mut asked = ASKED.lock().unwrap();
            if !*asked {
                asked = if choices().is_object() { WAKE.wait_timeout(asked, pause).unwrap().0 } else { WAKE.wait(asked).unwrap() };
            }
            std::mem::take(&mut *asked)
        };
        pause = EACH_LOOK;
        let choices = choices();
        if !choices.is_object() {
            continue;
        }
        let (every, notes, now) = (choices["every"].as_str().unwrap_or_default().to_owned(), notes(), now());
        let last = notes["last"].as_u64();
        let rested = failed.is_none_or(|time| time.elapsed() >= REST);
        if !asked && !(rested && is_due(&every, last, now) && enough_power() && (is_late(&every, last, now) || is_quiet())) {
            continue;
        }
        // A server that is somewhere else is not asked all the time.
        let connected = (asked || tried.is_none_or(|time| time.elapsed() >= REST)) && {
            tried = Some(Instant::now());
            connect(&choices)
        };
        let Some((disk, _)) = choices["disk"].as_str().and_then(find_disk) else {
            remind(&choices, &notes, now);
            continue;
        };
        failed = make(&choices).err().map(|_| Instant::now());
        // As it was before.
        if connected && !shelf::is_open() {
            let _ = disks::eject(disk.into());
        }
    }
}

fn remind(choices: &Value, notes: &Value, now: u64) {
    let since = |key: &str| notes[key].as_u64().map_or(u64::MAX, |time| now.saturating_sub(time));
    if since("last") > PATIENCE && notes["last"].is_u64() && since("told") > PATIENCE / 2 {
        let (days, name) = (since("last") / DAY, choices["name"].as_str().unwrap_or_default());
        let help = match choices["disk"].as_str().and_then(server_number) {
            Some(_) => format!("“{name}” did not respond. Connect it in Files, and the backup continues automatically."),
            None => format!("Connect the disk “{name}”, and it continues automatically."),
        };
        notices::say(&format!("No backup for {days} days"), &help);
        note(json!({ "told": now }));
    }
}

/// One backup from the beginning to the end.
fn make(choices: &Value) -> Answer<()> {
    let one = ONE.lock().unwrap();
    store::begin();
    show("prepare", None);
    let result = write(choices);
    *NOW.lock().unwrap() = None;
    drop(one);
    match &result {
        Ok(()) => note(json!({ "problem": null })),
        // The user did that, or the disk is just being ejected.
        Err(_) if store::was_stopped() => {}
        Err(reason) => {
            eprintln!("The backup was not made: {reason}");
            let is_new = notes()["problem"] != reason.as_str();
            note(json!({ "problem": reason }));
            if is_new {
                notices::say("The backup was not made", reason);
            }
        }
    }
    tell();
    result
}

fn write(choices: &Value) -> Answer<()> {
    let (place, store) = target(choices)?;
    store.unlock();
    bring::list_apps();
    let (time, from, _open) = source();
    if from == home() {
        refuse_open()?;
    }
    let without = home().join(".cache/universal-os/backup-without");
    let _ = without.parent().map(fs::create_dir_all);
    safe::write(&without, without_text(&from, &choices["leave"]).as_bytes(), 0o600).map_err(why)?;
    // Only when it did not fit the last time, because looking takes as long as a backup.
    let look = || store.needed(&from, &without);
    let was_full = notes()["problem"] == store::FULL;
    give_room(&store, LEAST_ROOM, was_full.then_some(&look), || room(&place))?;
    let mut size = 0;
    show("copy", None);
    let unread = store.keep(&from, &without, time, |line| match line["message_type"].as_str() {
        Some("status") => show("copy", line["percent_done"].as_f64().map(|done| (done * 100.0) as u64)),
        Some("summary") => size = line["total_bytes_processed"].as_u64().unwrap_or(0),
        _ => {}
    })?;
    tell_unread(&unread, &from);
    note(json!({ "last": now(), "size": size }));
    show("tidy", None);
    store.thin()?;
    let (notes, now) = (notes(), now());
    let is_old = |key: &str, days: u64| notes[key].as_u64().is_none_or(|time| now.saturating_sub(time) >= days * DAY);
    // The first time is a week after the first backup.
    if notes["tidied"].is_null() {
        note(json!({ "tidied": now, "checked": now }));
    } else if is_old("tidied", 7) {
        shelf::close();
        store.tidy()?;
        note(json!({ "tidied": now }));
    } else if is_old("checked", 30) {
        show("check", None);
        store.check().map_err(|reason| if store::was_stopped() { reason } else { format!("The backup contains an error. Begin a new one on this disk or on another one. ({reason})") })?;
        note(json!({ "checked": now }));
    }
    Ok(())
}

/// Makes room on a disk that has less than `least`. What is of no use goes first, and old versions only
/// when that is not enough, and never for a backup that would not fit anyway. `look` finds out how much
/// comes, after a backup that did not fit.
fn give_room(store: &Store, least: u64, look: Option<&dyn Fn() -> Answer<u64>>, room: impl Fn() -> (u64, u64)) -> Answer<()> {
    let free = || match room() {
        (_, 0) => u64::MAX,
        (free, _) => free,
    };
    if look.is_none() && free() >= least {
        return Ok(());
    }
    show("room", None);
    shelf::close();
    // Before looking, or the pieces of the backup that did not fit would count as kept.
    let _ = store.clear();
    let more = look.map_or(Ok(0), |look| look())?;
    let most = free().saturating_add(traces::size(&store.place).saturating_sub(store.size_of_last()?));
    let Some(goal) = goal(more, least, most) else { return Err(store::FULL.into()) };
    while free() < goal && store.make_room().is_ok() {}
    if free() < more { Err(store::FULL.into()) } else { Ok(()) }
}

/// So much has to be free before a backup that brings `more`. `most` is what there would be without all
/// the versions that may go. When it fits, but without the usual reserve, only that much goes, and a
/// little for the lists of the backup itself.
fn goal(more: u64, least: u64, most: u64) -> Option<u64> {
    let wanted = more.saturating_add(least);
    match most {
        most if most < more => None,
        most if most >= wanted => Some(wanted),
        _ => Some(more.saturating_add(more / 50).min(most)),
    }
}

/// Keeps for the page which files are not in the new version, and says so when it is the first time.
fn tell_unread(unread: &store::Unread, from: &Path) {
    let was_whole = notes()["unread"].is_null();
    let names: Vec<_> = unread.first.iter().map(|path| Path::new(path).strip_prefix(from).unwrap_or(Path::new(path)).to_string_lossy()).collect();
    note(json!({ "unread": names.first().map(|_| json!({ "count": unread.count, "first": names })) }));
    if let Some(first) = names.first().filter(|_| was_whole) {
        notices::say("Some files are not in the backup", &format!("Files that could not be read: {}. The first one is “{first}”", unread.count));
    }
}

/// A backup does not look behind an open folder with a password, and would hold an empty one. In a
/// version of this computer and in the plain view it is always closed.
fn refuse_open() -> Answer<()> {
    let Some(open) = vault::open_here().into_iter().next() else { return Ok(()) };
    let name = open.file_name().unwrap_or_default().to_string_lossy();
    Err(format!("“{name}” is open, and only a locked folder can be in the backup. Lock it, and make the backup again"))
}

/// The home folder of now without what is mounted in it, so an open folder with a password shows its
/// encrypted files. It goes away again when nobody uses it.
struct Plain(Option<fs::File>);

const PLAIN: &str = "/run/homes";

impl Plain {
    fn open() -> Option<(PathBuf, Self)> {
        let place = Path::new(PLAIN).join(home().strip_prefix("/home").ok()?);
        ask(owner::KEEPER, &json!({ "ask": "homes", "on": true }), |_| ()).ok()?;
        // As long as this is open, the backup of somebody else cannot take the view away.
        let held = Self(fs::File::open(&place).ok());
        held.0.is_some().then_some((place, held))
    }
}

impl Drop for Plain {
    fn drop(&mut self) {
        self.0 = None;
        let _ = ask(owner::KEEPER, &json!({ "ask": "homes", "on": false }), |_| ());
    }
}

/// A version of this moment, so no file changes while it is copied. Without one, the home folder.
fn source() -> (u64, PathBuf, Option<Plain>) {
    if past::is_on() {
        let _ = past::keep();
        if let Some((time, place)) = past::newest().filter(|(time, _)| now().abs_diff(*time) < 10 * 60) {
            return (time, place, None);
        }
    }
    match Plain::open() {
        Some((place, open)) => (now(), place, Some(open)),
        None => (now(), home(), None),
    }
}

/// The list for restic, with full paths.
fn without_text(from: &Path, leave: &Value) -> String {
    let from = store::pattern(&from.to_string_lossy());
    let own = leave.as_array().into_iter().flatten().filter_map(Value::as_str).map(store::pattern);
    LEFT_OUT.iter().map(|path| path.to_string()).chain(own).map(|path| format!("{from}/{path}\n")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_keeps_its_number() {
        assert_eq!(server_number("server:2000001"), Some(2_000_001));
        for other in ["2000001", "server:12", "server:", "server:x", "1234-ABCD"] {
            assert_eq!(server_number(other), None, "{other}");
        }
        assert!(is_server("cifs") && is_server("fuse.sshfs") && !is_server("fuse.rclone") && !is_server("exfat"));
        assert_eq!(lasting_id("2000001", Path::new("/proc")), None, "not a server");
    }

    #[test]
    fn the_device_of_a_disk_is_found() {
        let mounts = "36 35 8:1 / / rw - btrfs /dev/sda2 rw\n\
            90 36 8:17 / /media/mona/My\\040Disk rw,nosuid shared:9 - exfat /dev/sdb1 rw\n\
            91 36 0:50 /@ /media/mona/Other rw - btrfs /dev/mapper/luks\\0551 rw\n";
        assert_eq!(mounted(mounts, Path::new("/media/mona/My Disk")), Some(("exfat".into(), "/dev/sdb1".into())));
        assert_eq!(mounted(mounts, Path::new("/media/mona/Other")).unwrap().1, Path::new("/dev/mapper/luks-1"));
        assert_eq!(mounted(mounts, Path::new("/media/mona")), None);
        assert_eq!(plain_path("a\\0"), "a\\0");
    }

    #[test]
    fn a_backup_that_just_fits_is_made() {
        assert_eq!(goal(4_500, 1_000, 9_000), Some(5_500));
        assert_eq!(goal(4_500, 1_000, 5_000), Some(4_590), "old versions go although the usual reserve is not possible");
        assert_eq!(goal(4_500, 1_000, 4_510), Some(4_510));
        assert_eq!(goal(4_500, 1_000, 4_000), None);
        assert_eq!(goal(0, 1_000, 500), Some(0), "nothing goes when nobody knows that it helps");
    }

    #[test]
    fn it_comes_once_an_hour_or_once_a_day() {
        assert!(is_due("hour", None, 5) && is_due("hour", Some(10_000), 10_000 + HOUR));
        assert!(!is_due("hour", Some(10_000), 10_000 + HOUR / 2) && !is_due("day", Some(10_000), 10_000 + HOUR));
        assert!(is_due("day", Some(10_000), 10_000 + DAY) && !is_due("never", None, 5));
        assert!(is_due("day", Some(9_000_000), 10_000), "the clock was wrong");
        assert!(!is_late("hour", Some(10_000), 10_000 + HOUR) && is_late("hour", Some(10_000), 10_000 + 2 * HOUR));
    }

    /// Needs restic, FUSE, and a home folder that may be changed. The workflow "Updates keep everything"
    /// has them.
    #[test]
    #[ignore = "needs restic"]
    fn a_real_backup_goes_there_and_back() {
        let home = home();
        assert!(home.ends_with("trial/mona"), "HOME has to be a folder for this trial");
        let write = |path: &str, text: &str| {
            fs::create_dir_all(home.join(path).parent().unwrap()).unwrap();
            fs::write(home.join(path), text).unwrap();
        };
        let read = |path: &str| fs::read_to_string(home.join(path)).ok();
        write("Documents/Plan.txt", "one");
        write("Documents/قائمة [1].txt", "list");
        write("Videos/Raw [1]/big", "big");
        write(".cache/x", "x");
        write(".config/app/Cache/x", "x");
        write(".config/app/settings", "then");
        write(".local/share/flatpak/app/x", "x");
        // The trial runs on a disk, on a shared folder of Windows and over SFTP.
        let place = home.with_file_name("disk");
        fs::create_dir_all(&place).unwrap();
        println!("on {:?}", mounted_now(&place));
        let (name, locked) = make_new(&place, "a long password").unwrap();
        let place = place.join(TOP).join(name);
        assert!(locked && place.join("README.txt").exists() && super::read(&place.join("about.json"))["locked"] == true);
        let store = Store { place: place.join("data"), password: Some("a long password".into()) };
        store.test().unwrap();
        let wrong = Store { place: store.place.clone(), password: Some("another one".into()) };
        assert_eq!(wrong.test().unwrap_err(), "This password is not correct");
        let nowhere = Store { place: place.join("nothing"), password: None };
        assert!(nowhere.test().is_err());

        let without = home.with_file_name("without");
        fs::write(&without, without_text(&home, &json!(["Videos/Raw [1]"]))).unwrap();
        let mut percents = Vec::new();
        let mut size = 0;
        assert!(store.keep(&home, &without, 1000, |line| match line["message_type"].as_str() {
            Some("status") => percents.push(line["percent_done"].as_f64()),
            Some("summary") => size = line["total_bytes_processed"].as_u64().unwrap(),
            _ => {}
        }).unwrap() == store::Unread::default());
        assert_eq!(size, 3 + 4 + 4, "caches, apps and the chosen folder are left out");
        write("Documents/Plan.txt", "two, which is longer");
        fs::remove_file(home.join("Documents/قائمة [1].txt")).unwrap();
        // From another place, like a version of the home folder.
        let copy = home.with_file_name("copy");
        crate::run::run("cp", &["-a", &home.to_string_lossy(), &copy.to_string_lossy()], 60).unwrap();
        fs::write(&without, without_text(&copy, &json!(["Videos/Raw [1]"]))).unwrap();
        store.keep(&copy, &without, 2000, |_| ()).unwrap();
        assert_eq!(store.times().unwrap(), [2000, 1000]);
        store.thin().unwrap();
        assert_eq!(store.times().unwrap(), [2000, 1000]);
        store.unlock();
        store.tidy().unwrap();
        store.check().unwrap();

        shelf::open(&store).unwrap();
        let versions: std::collections::BTreeMap<u64, PathBuf> = shelf::versions().into_iter().collect();
        assert_eq!(versions.keys().copied().collect::<Vec<_>>(), [1000, 2000]);
        assert_eq!(fs::read_to_string(versions[&1000].join("Documents/Plan.txt")).unwrap(), "one");
        assert!(!versions[&2000].join("Documents/قائمة [1].txt").exists() && !versions[&1000].join(".cache").exists());
        shelf::close();
        assert!(shelf::versions().is_empty());

        // A new computer: only what somebody has made there since.
        write("Documents/New.txt", "new");
        write(".config/app/settings", "now");
        bring::bring_now(&store, 1000, true, true).unwrap();
        assert_eq!(read("Documents/قائمة [1].txt").as_deref(), Some("list"));
        assert_eq!(read("Documents/Plan.txt").as_deref(), Some("two, which is longer"), "the newer one stays when no version was kept");
        assert_eq!(read("Documents/New.txt").as_deref(), Some("new"));
        assert_eq!(read(".config/app/settings").as_deref(), Some("now"), "until the next start");
        // A folder that got a password after the backup does not take the files of then.
        write("Diary [$1]/day", "plain");
        store.keep(&home, &without, 2500, |_| ()).unwrap();
        fs::remove_dir_all(home.join("Diary [$1]")).unwrap();
        write("Diary [$1]/.locked/about.json", r#"{ "id": "1" }"#);
        store.keep(&home, &without, 2600, |_| ()).unwrap();
        bring::bring_now(&store, 2500, true, false).unwrap();
        assert!(read("Diary [$1]/day").is_none());
        assert_eq!(read("Diary [$1] (from the backup)/day").as_deref(), Some("plain"));
        // The same one goes where it was.
        bring::bring_now(&store, 2600, true, false).unwrap();
        assert!(!home.join("Diary [$1] (from the backup) 2").exists());
        write("Diary [$1]/.locked/about.json", r#"{ "id": "2" }"#);
        bring::bring_now(&store, 2600, true, false).unwrap();
        assert_eq!(read("Diary [$1] (from the backup) 2/.locked/about.json").as_deref(), Some(r#"{ "id": "1" }"#));
        assert!(bring::is_waiting());
        settle();
        assert!(!bring::is_waiting());
        assert_eq!(read(".config/app/settings").as_deref(), Some("then"));

        for time in 5..9 {
            store.keep(&home, &without, time * 1000, |_| ()).unwrap();
        }
        store.make_room().unwrap();
        assert_eq!(store.times().unwrap().last(), Some(&2500), "the oldest ones go first");

        // Something large that only older versions have.
        let mut noise = vec![0; 3_000_000];
        std::io::Read::read_exact(&mut fs::File::open("/dev/urandom").unwrap(), &mut noise).unwrap();
        fs::write(home.join("Videos/old"), noise).unwrap();
        store.keep(&home, &without, 9000, |_| ()).unwrap();
        fs::remove_file(home.join("Videos/old")).unwrap();
        for time in 10..13 {
            store.keep(&home, &without, time * 1000, |_| ()).unwrap();
        }
        let all = store.times().unwrap();
        let size = traces::size(&store.place);
        let inside = &store.place;
        let disk = |whole: u64| move || (whole.saturating_sub(traces::size(inside)), whole);
        // A backup that did not fit has left a piece that belongs to no version.
        let piece = store.place.join("data/ab").join(format!("ab{}", "0".repeat(62)));
        fs::create_dir_all(piece.parent().unwrap()).unwrap();
        fs::write(&piece, vec![7; 4_000_000]).unwrap();
        give_room(&store, 2_000_000, None, disk(size + 3_000_000)).unwrap();
        assert!(!piece.exists());
        assert_eq!(store.times().unwrap(), all, "no version goes while something else can");
        // Too much, also without all the older versions.
        assert_eq!(give_room(&store, 0, Some(&|| Ok(50_000_000)), disk(size + 1_000_000)).unwrap_err(), store::FULL);
        give_room(&store, 50_000_000, None, disk(size + 1_000_000)).unwrap();
        assert_eq!(store.times().unwrap(), all, "no version goes for nothing");
        write("Documents/more", "something new");
        assert!(store.needed(&home, &without).unwrap() > 0);
        assert_eq!(store.times().unwrap(), all, "that was only a look");
        // Now it helps.
        give_room(&store, 0, Some(&|| Ok(3_000_000)), disk(size + 1_000_000)).unwrap();
        let left = store.times().unwrap();
        assert_eq!(left[..3], [12000, 11000, 10000]);
        assert!(!left.contains(&9000) && disk(size + 1_000_000)().0 >= 3_000_000);

        // A disk that is really full.
        let small = home.with_file_name("small");
        fs::create_dir_all(&small).unwrap();
        let small_text = small.to_string_lossy().into_owned();
        crate::run::run("mount", &["-t", "tmpfs", "-o", "size=30m", "none", &small_text], 20).unwrap();
        let store = Store { place: small.join("data"), password: None };
        store.make().unwrap();
        store.keep(&home, &without, 1000, |_| ()).unwrap();
        let mut noise = vec![0; 60_000_000];
        std::io::Read::read_exact(&mut fs::File::open("/dev/urandom").unwrap(), &mut noise).unwrap();
        fs::write(home.join("Videos/large"), noise).unwrap();
        let begin = Instant::now();
        assert_eq!(store.keep(&home, &without, 2000, |_| ()).unwrap_err(), store::FULL);
        assert!(begin.elapsed() < Duration::from_secs(60), "it says so at once");
        let look = || store.needed(&home, &without);
        assert_eq!(give_room(&store, 0, Some(&look), || room(&small)).unwrap_err(), store::FULL);
        assert!(room(&small).0 > 25_000_000, "the pieces of it are gone");
        fs::remove_file(home.join("Videos/large")).unwrap();
        give_room(&store, 0, Some(&look), || room(&small)).unwrap();
        store.keep(&home, &without, 3000, |_| ()).unwrap();
        assert_eq!(store.times().unwrap(), [3000, 1000]);
        store.check().unwrap();
        crate::run::run("umount", &[&small_text], 20).unwrap();
    }

    #[test]
    fn what_is_left_out_has_a_full_path() {
        let text = without_text(Path::new("/home/.versions/5/mona"), &json!(["Videos/Raw [1]"]));
        assert!(text.starts_with("/home/.versions/5/mona/.cache\n"));
        assert!(text.ends_with("/home/.versions/5/mona/Videos/Raw \\[1\\]\n"));
    }
}
