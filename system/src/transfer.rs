//! Moves and copies what was chosen. First the page hears how much it is and which names are taken
//! there, and asks the user. Then the work runs with news about how far it is, and it can rest or
//! end at any moment.
//!
//! Nothing is lost on the way: a copy gets its name when it is whole, the old version of a file
//! goes to the Trash when the new one is there, and an original is only deleted for a copy that
//! has arrived on its disk.

use crate::carry::{self, move_new, Way, STOPPED};
use crate::files::{self, existing, names, page_path_of, source, why};
use crate::properties::refuse_read_only;
use crate::run::Answer;
use crate::tags;
use crate::traces;
use crate::vault;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Read};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// So many taken names are asked about one by one. The answer for the rest is one for all.
const MOST_CLASHES: usize = 500;
/// Two files are only compared up to this size, because somebody waits for the answer.
const MOST_COMPARED: u64 = 200 << 20;
/// The name of a copy that is not whole yet.
const PART: &str = ".universal-os-part-";

/* ---------- Rest and end ---------- */

#[derive(Default)]
pub struct Job {
    stop: AtomicBool,
    pause: AtomicBool,
}

static JOBS: Mutex<BTreeMap<u64, Arc<Job>>> = Mutex::new(BTreeMap::new());

fn job(id: u64) -> Arc<Job> {
    Arc::clone(JOBS.lock().unwrap().entry(id).or_default())
}

pub fn stop(id: u64) -> Answer<Value> {
    job(id).stop.store(true, Relaxed);
    Ok(Value::Null)
}

pub fn pause(id: u64, rests: bool) -> Answer<Value> {
    job(id).pause.store(rests, Relaxed);
    Ok(Value::Null)
}

/// Other work that takes long can be ended in the same way.
pub struct Watch(u64, Arc<Job>);

impl Watch {
    pub fn new(id: u64) -> Self {
        Watch(id, job(id))
    }

    pub fn is_stopped(&self) -> bool {
        self.1.stop.load(Relaxed)
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        JOBS.lock().unwrap().remove(&self.0);
    }
}

/// Counts what is done, tells the page about it now and then, and waits while the work rests.
struct Meter<'a> {
    id: u64,
    kind: &'a str,
    /// How many items stayed where they were for a reason.
    failed: Cell<usize>,
    job: Arc<Job>,
    tell: &'a dyn Fn(Value),
    bytes: Cell<u64>,
    items: Cell<u64>,
    name: RefCell<String>,
    told: Cell<Instant>,
}

impl<'a> Meter<'a> {
    fn new(id: u64, kind: &'a str, tell: &'a dyn Fn(Value)) -> Self {
        let zero = || Cell::new(0);
        Meter { id, kind, failed: Cell::new(0), job: job(id), tell, bytes: zero(), items: zero(), name: RefCell::default(), told: Cell::new(Instant::now()) }
    }

    fn say(&self, rests: bool) {
        self.told.set(Instant::now());
        (self.tell)(json!({ "job": self.id, "kind": self.kind, "bytes": self.bytes.get(), "items": self.items.get(), "name": *self.name.borrow(), "rests": rests }));
    }

    /// Answers with false when the user ended the work.
    fn passed(&self, bytes: u64) -> bool {
        self.bytes.set(self.bytes.get() + bytes);
        if self.told.get().elapsed() > Duration::from_millis(200) {
            self.say(false);
        }
        while self.job.pause.load(Relaxed) && !self.job.stop.load(Relaxed) {
            if self.told.get().elapsed() > Duration::from_secs(1) {
                self.say(true);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        !self.job.stop.load(Relaxed)
    }
}

/// A page that was loaded again gets no answer to what the one before has asked, so it hears of the end.
impl Drop for Meter<'_> {
    fn drop(&mut self) {
        JOBS.lock().unwrap().remove(&self.id);
        (self.tell)(json!({ "job": self.id, "ended": true, "failed": self.failed.get() }));
    }
}

/* ---------- Before ---------- */

fn is_folder(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|about| about.is_dir())
}

/// Whether what is in two folders can go into one. A folder with a password keeps its files for
/// itself: closed, it holds only encrypted ones, and they must never mix with others.
fn can_merge(one: &Path, other: &Path) -> bool {
    [one, other].iter().all(|path| is_folder(path) && vault::state(path).is_none())
}

/// Adds up what is in an item, without following links.
fn measure(path: &Path, meter: &Meter) -> Answer<u64> {
    let Ok(about) = path.symlink_metadata() else { return Ok(0) };
    meter.items.set(meter.items.get() + 1);
    if !meter.passed(0) {
        return Err(STOPPED.into());
    }
    if !about.is_dir() {
        return Ok(if about.is_file() { about.len() } else { 0 });
    }
    fs::read_dir(path).into_iter().flatten().flatten().try_fold(0, |sum, entry| Ok(sum + measure(&entry.path(), meter)?))
}

fn about(path: &Path) -> Value {
    let mut about = files::describe(path).unwrap_or_default();
    about["path"] = page_path_of(path).into();
    about
}

/// The folders that every home has are never replaced.
fn is_fixed(path: &Path) -> bool {
    let own = ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Videos"];
    page_path_of(path).is_some_and(|path| own.contains(&&*path))
}

/// Notes that a name is taken, and which ones are inside of two folders with the same name.
/// `stays` says what cannot be replaced.
fn clash(from: &Path, to: &Path, key: &str, stays: &dyn Fn(&Path) -> bool, found: &mut Vec<Value>) {
    let both = can_merge(from, to);
    found.push(json!({ "key": key, "folders": both, "fixed": stays(to), "from": about(from), "to": about(to) }));
    if !both {
        return;
    }
    for entry in fs::read_dir(from).into_iter().flatten().flatten() {
        let there = to.join(entry.file_name());
        if found.len() < MOST_CLASHES && there.symlink_metadata().is_ok() {
            clash(&entry.path(), &there, &format!("{key}/{}", entry.file_name().to_string_lossy()), stays, found);
        }
    }
}

/// The free room on the disk of a folder, and whether files there can share what is in them.
fn room(folder: &Path) -> (u64, bool) {
    let path = std::ffi::CString::new(folder.as_os_str().as_bytes()).unwrap_or_default();
    let mut about = unsafe { std::mem::zeroed::<libc::statfs>() };
    if unsafe { libc::statfs(path.as_ptr(), &mut about) } != 0 {
        return (u64::MAX, false);
    }
    (about.f_bavail as u64 * about.f_bsize as u64, about.f_type as i64 == 0x9123_683E)
}

fn device(path: &Path) -> Option<u64> {
    path.symlink_metadata().ok().map(|about| about.dev())
}

/// What the page wishes: { job, kind, paths, to }. `kind` is "move", "copy" or "duplicate".
struct Wish<'a> {
    id: u64,
    kind: &'a str,
    paths: Vec<&'a str>,
    to: &'a str,
}

impl<'a> Wish<'a> {
    fn read(value: &'a Value) -> Answer<Self> {
        let text = |key: &str| value[key].as_str();
        let paths: Vec<&str> = value["paths"].as_array().map(|paths| paths.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        match (value["job"].as_u64(), text("kind"), text("to")) {
            (Some(id), Some(kind @ ("move" | "copy" | "duplicate")), Some(to)) if !paths.is_empty() => Ok(Wish { id, kind, paths, to }),
            _ => Err("Unknown request".into()),
        }
    }

    fn folder(&self) -> Answer<PathBuf> {
        existing(self.to).and_then(|folder| if folder.is_dir() { Ok(folder) } else { Err("This is not a folder".into()) })
    }

    /// The item behind a path. What is moved is the alias itself, and not what it stands for.
    fn item(&self, path: &str) -> Answer<PathBuf> {
        let full = if self.kind == "move" { files::item(path)? } else { source(path, self.crosses(path))? };
        full.symlink_metadata().map_err(why)?;
        Ok(full)
    }

    /// The folders of every home cannot be replaced, and neither can a folder that one of the items
    /// is in: the item would go away together with it, before it has its new place.
    fn stays(&self, there: &Path) -> bool {
        is_fixed(there) || self.paths.iter().any(|path| self.item(path).is_ok_and(|item| item.starts_with(there)))
    }

    /// Whether another disk than that of the system has to do with it.
    fn crosses(&self, path: &str) -> bool {
        files::is_on_disk(path) || files::is_on_disk(self.to)
    }
}

fn name_of(path: &Path) -> Answer<&str> {
    path.file_name().and_then(|name| name.to_str()).ok_or_else(|| "This name cannot be used".into())
}

/// How much work it is, and which names are taken.
pub fn plan(wish: &Value, tell: &dyn Fn(Value)) -> Answer<Value> {
    let wish = Wish::read(wish)?;
    let folder = wish.folder()?;
    let meter = Meter::new(wish.id, wish.kind, tell);
    let (free, shares) = room(&folder);
    let (mut bytes, mut new, mut found) = (0, 0, Vec::new());
    for path in &wish.paths {
        let full = wish.item(path)?;
        if folder.starts_with(&full) {
            return Err("A folder cannot be placed in itself".into());
        }
        let is_near = device(&full) == device(&folder);
        if wish.kind != "move" || !is_near {
            let size = measure(&full, &meter)?;
            bytes += size;
            new += if is_near && shares { 0 } else { size };
        }
        let there = folder.join(name_of(&full)?);
        if full.parent() != Some(&*folder) && there.symlink_metadata().is_ok() {
            clash(&full, &there, name_of(&full)?, &|there| wish.stays(there), &mut found);
        }
    }
    if new > free {
        return Ok(json!({ "needs": new, "free": free }));
    }
    let trash = found.is_empty() || files::has_trash(wish.to);
    Ok(json!({ "bytes": bytes, "items": meter.items.get(), "clashes": found, "trash": trash }))
}

/// Whether two files hold the same. Nothing when they are too large to look.
pub fn same(one: &str, other: &str) -> Answer<Value> {
    let open = |path: &str| {
        let file = fs::File::open(existing(path)?).map_err(why)?;
        let about = file.metadata().map_err(why)?;
        Ok::<_, String>((file, about))
    };
    let ((mut one, first), (mut other, second)) = (open(one)?, open(other)?);
    if !first.is_file() || !second.is_file() || first.len() > MOST_COMPARED {
        return Ok(Value::Null);
    }
    if first.len() != second.len() {
        return Ok(false.into());
    }
    let (mut a, mut b) = (vec![0; 1 << 16], vec![0; 1 << 16]);
    loop {
        let size = one.read(&mut a).map_err(why)?;
        if size == 0 {
            return Ok(true.into());
        }
        if other.read_exact(&mut b[..size]).is_err() || a[..size] != b[..size] {
            return Ok(false.into());
        }
    }
}

/* ---------- The work ---------- */

struct Work<'a> {
    wish: &'a Wish<'a>,
    meter: &'a Meter<'a>,
    /// The answers of the user by the key of a clash, and those for all others.
    choices: &'a Value,
    /// What the page needs to undo it, see shell/src/data/file-undo.js.
    steps: Vec<Value>,
    made: Vec<Value>,
    problems: Vec<Value>,
    skipped: usize,
    parts: usize,
}

/// Does the work. `choices` holds "replace", "both", "skip" or "merge" for the names that are
/// taken, and "*" and "*/" for the files and folders that nobody was asked about.
pub fn run(value: &Value, tell: &dyn Fn(Value)) -> Answer<Value> {
    let wish = Wish::read(value)?;
    let folder = wish.folder()?;
    let meter = Meter::new(wish.id, wish.kind, tell);
    clean(&folder);
    let mut work =
        Work { wish: &wish, meter: &meter, choices: &value["choices"], steps: vec![], made: vec![], problems: vec![], skipped: 0, parts: 0 };
    let mut stopped = false;
    for path in &wish.paths {
        if !meter.passed(0) {
            stopped = true;
            break;
        }
        let name = path.rsplit('/').next().unwrap_or(path);
        let done = wish.item(path).and_then(|full| {
            if folder.starts_with(&full) {
                return Err("A folder cannot be placed in itself".into());
            }
            if wish.kind == "move" {
                refuse_read_only(&full)?;
            }
            work.top(&full, &folder)
        });
        match done {
            Ok(()) => {}
            Err(reason) if reason == STOPPED => stopped = true,
            Err(reason) => work.problems.push(json!({ "name": name, "text": reason })),
        }
        let is_full = work.problems.last().is_some_and(|problem| problem["text"].as_str().is_some_and(|text| text.contains("The disk is full")));
        if stopped || is_full {
            break;
        }
    }
    meter.failed.set(work.problems.len());
    Ok(json!({ "steps": work.steps, "made": work.made, "problems": work.problems, "skipped": work.skipped, "stopped": stopped }))
}

/// Copies that were never finished, because the computer went off. Those of today may be at work.
fn clean(folder: &Path) {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
    let ours = format!("{PART}{}-", std::process::id());
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let is_left = name.as_bytes().starts_with(PART.as_bytes()) && !name.as_bytes().starts_with(ours.as_bytes());
        // A copy has the date of its original, so the time of the last change to its entry counts.
        if is_left && entry.metadata().is_ok_and(|about| now - about.ctime() > 86_400) {
            let _ = files::remove(&entry.path());
        }
    }
}

impl Work<'_> {
    fn moves(&self) -> bool {
        self.wish.kind == "move"
    }

    fn note(&mut self, step: Value) {
        self.steps.push(step);
    }

    fn top(&mut self, from: &Path, folder: &Path) -> Answer<()> {
        let name = name_of(from)?;
        let beside = from.parent() == Some(folder);
        if self.wish.kind == "duplicate" {
            let (base, end) = if is_folder(from) { (name, "") } else { name.rfind('.').filter(|at| *at > 0).map_or((name, ""), |at| name.split_at(at)) };
            let folder = from.parent().ok_or("This item has no folder")?;
            let made = self.bring(from, folder, &format!("{base} copy{end}"))?;
            self.made.push(name_of(&made)?.into());
            return Ok(());
        }
        if beside && self.moves() {
            return Ok(());
        }
        let choice = if beside { "both".into() } else { self.choice(from, &folder.join(name), name) };
        if let Some(made) = self.settle(from, folder, name, name, &choice)? {
            self.made.push(name_of(&made)?.into());
        }
        Ok(())
    }

    /// What happens to an item whose name is taken. Without an answer nothing is replaced.
    fn choice(&self, from: &Path, there: &Path, key: &str) -> String {
        if there.symlink_metadata().is_err() {
            return "new".into();
        }
        let both = can_merge(from, there);
        let rest = &self.choices[if both { "*/" } else { "*" }];
        let choice = self.choices[key].as_str().or(rest.as_str()).unwrap_or("both");
        // Something else can be there by now than what the user was asked about.
        let fits = !(choice == "merge" && !both || choice == "replace" && (from.starts_with(there) || self.wish.stays(there)));
        if fits { choice.into() } else { "both".into() }
    }

    /// Brings an item into a folder as the user wants it. Answers with its new place, if it has one.
    fn settle(&mut self, from: &Path, folder: &Path, name: &str, key: &str, choice: &str) -> Answer<Option<PathBuf>> {
        let there = folder.join(name);
        match choice {
            "skip" => {
                self.skipped += 1;
                if !(self.moves() && device(from) == device(folder)) {
                    self.meter.passed(traces::size(from));
                }
                Ok(None)
            }
            "merge" => self.merge(from, &there, key).map(|()| Some(there)),
            "replace" => self.replace(from, folder, name).map(Some),
            _ => self.bring(from, folder, name).map(Some),
        }
    }

    fn merge(&mut self, from: &Path, there: &Path, key: &str) -> Answer<()> {
        clean(there);
        let mut inside: Vec<PathBuf> = fs::read_dir(from).map_err(why)?.flatten().map(|entry| entry.path()).collect();
        inside.sort();
        for item in inside {
            if !self.meter.passed(0) {
                return Err(STOPPED.into());
            }
            let done = name_of(&item).and_then(|name| {
                let key = format!("{key}/{name}");
                let choice = self.choice(&item, &there.join(name), &key);
                self.settle(&item, there, name, &key, &choice)
            });
            match done {
                Err(reason) if reason == STOPPED || reason.contains("The disk is full") => return Err(reason),
                Err(reason) => self.problems.push(json!({ "name": item.file_name().map(|name| name.to_string_lossy()), "text": reason })),
                Ok(_) => {}
            }
        }
        // What was skipped is still in the old folder, and then the folder stays too.
        if self.moves() {
            let path = page_path_of(from);
            if fs::remove_dir(from).is_ok() {
                tags::apart::gone(from);
                self.note(json!({ "kind": "removed", "path": path }));
            }
        }
        Ok(())
    }

    /// The new one arrives as a whole before the old one leaves.
    fn replace(&mut self, from: &Path, folder: &Path, name: &str) -> Answer<PathBuf> {
        let there = folder.join(name);
        if from.starts_with(&there) {
            return Err("The item is in the folder that it would replace. Move it to another folder first.".into());
        }
        let old = page_path_of(&there).ok_or("This place cannot be opened")?;
        vault::close_below(from)?;
        let near = self.moves() && device(from) == device(folder);
        let part = if near { None } else { Some(self.fetch(from, folder)?) };
        let gone = files::throw_away(&old).and_then(|kept| {
            if kept["noTrash"] == true {
                return files::remove(&there).map_err(why);
            }
            self.note(json!({ "kind": "trashed", "path": old, "kept": kept }));
            Ok(())
        });
        if let Err(reason) = gone {
            if let Some(part) = part {
                let _ = files::remove(&part);
            }
            return Err(reason);
        }
        let placed = self.place(from, part.as_deref(), folder, name);
        if placed.is_err() && self.steps.last().is_some_and(|step| step["kind"] == "trashed") {
            let kept = self.steps.last().map(|step| step["kept"].clone()).unwrap_or_default();
            if files::put_back(kept["name"].as_str().unwrap_or_default(), kept["disk"].as_u64()).is_ok() {
                self.steps.pop();
            }
        }
        placed
    }

    fn bring(&mut self, from: &Path, folder: &Path, name: &str) -> Answer<PathBuf> {
        // An open folder with a password would look like another disk, and its copy be a plain one.
        vault::close_below(from)?;
        let near = self.moves() && device(from) == device(folder);
        let part = if near { None } else { Some(self.fetch(from, folder)?) };
        self.place(from, part.as_deref(), folder, name)
    }

    /// Copies an item into the folder where it will be, under a name that nobody sees.
    fn fetch(&mut self, from: &Path, folder: &Path) -> Answer<PathBuf> {
        self.parts += 1;
        *self.meter.name.borrow_mut() = from.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let part = folder.join(format!("{PART}{}-{}-{}", std::process::id(), self.wish.id, self.parts));
        let crosses = files::is_on_disk(self.wish.to) || self.wish.paths.iter().any(|path| files::is_on_disk(path));
        carry::copy_by(from, &part, &Way { passed: &|bytes| self.meter.passed(bytes), stays: !crosses })?;
        if crosses || self.moves() {
            carry::settle(&part).inspect_err(|_| drop(files::remove(&part)))?;
        }
        Ok(part)
    }

    /// A folder with a password that is closed gets the right to move for that moment.
    fn move_item(&self, from: &Path, to: &Path) -> std::io::Result<()> {
        let moving = vault::before_move(from).map_err(std::io::Error::other)?;
        move_new(from, to)?;
        moving.arrived(to);
        Ok(())
    }

    /// Gives the copy its name, or moves the item itself when there is no copy.
    fn place(&mut self, from: &Path, part: Option<&Path>, folder: &Path, name: &str) -> Answer<PathBuf> {
        let old = page_path_of(from);
        let item = part.unwrap_or(from);
        if part.is_none() {
            crate::servers::settle(from)?;
        }
        for name in names(name) {
            let new = folder.join(name);
            match self.move_item(item, &new) {
                Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
                // Two places can look like one disk and be none, such as parts of Btrfs.
                Err(error) if error.raw_os_error() == Some(libc::EXDEV) && part.is_none() => {
                    let part = self.fetch(from, folder)?;
                    return self.place(from, Some(&part), folder, name_of(&new)?);
                }
                Err(error) => {
                    if let Some(part) = part {
                        let _ = files::remove(part);
                    }
                    return Err(carry::not_made(from, error));
                }
                Ok(()) => {}
            }
            let path = page_path_of(&new);
            let mut step = if self.moves() { json!({ "kind": "moved", "from": old, "to": path }) } else { json!({ "kind": "made", "path": path }) };
            if self.moves() && part.is_some() {
                if let Err(error) = carry::remove_copied(from, &new) {
                    step = json!({ "kind": "made", "path": path });
                    let text = format!("Everything was copied, but the original could not be deleted: {}", why(error));
                    self.problems.push(json!({ "name": name_of(&new)?, "text": text }));
                }
            }
            self.note(step);
            return Ok(new);
        }
        unreachable!("there is always another number")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    static NEXT: AtomicU64 = AtomicU64::new(1);

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("uos-transfer-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn read(path: &Path) -> String {
        fs::read_to_string(path).unwrap_or_default()
    }

    /// Runs without the checks of the paths, which the tests of files.rs cover.
    fn with(kind: &str, choices: Value, does: impl FnOnce(&mut Work)) -> (Vec<Value>, usize) {
        let value = json!({ "job": 1, "kind": kind, "paths": ["x"], "to": "" });
        let wish = Wish::read(&value).unwrap();
        let tell = |_: Value| {};
        let meter = Meter::new(NEXT.fetch_add(1, Relaxed), kind, &tell);
        let mut work = Work { wish: &wish, meter: &meter, choices: &choices, steps: vec![], made: vec![], problems: vec![], skipped: 0, parts: 0 };
        does(&mut work);
        (work.problems, work.skipped)
    }

    #[test]
    fn the_end_is_told_also_to_a_page_that_did_not_ask() {
        let news = RefCell::new(Vec::new());
        let tell = |value: Value| news.borrow_mut().push(value);
        let meter = Meter::new(NEXT.fetch_add(1, Relaxed), "copy", &tell);
        let id = meter.id;
        meter.say(false);
        meter.failed.set(2);
        drop(meter);
        let news = news.into_inner();
        assert_eq!((news.len(), news[0]["kind"].as_str()), (2, Some("copy")));
        assert_eq!(news[1], json!({ "job": id, "ended": true, "failed": 2 }));
    }

    #[test]
    fn a_folder_with_a_password_is_never_mixed_with_another_one() {
        let top = folder("locked");
        let closed = |path: &str| fs::set_permissions(top.join(path), std::os::unix::fs::PermissionsExt::from_mode(0o500)).unwrap();
        for (path, text) in [("a/Set/.locked/about.json", "{}"), ("a/Set/.locked/files/x", "secret"), ("b/Set/plain", "p"), ("c/Set/.locked/about.json", "{}"), ("d/Set/plain", "p")] {
            let path = top.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        closed("a/Set");
        closed("c/Set");
        for (kind, to) in [("copy", "b"), ("copy", "c"), ("move", "d")] {
            let (from, to) = (top.join("a/Set"), top.join(to));
            let mut found = Vec::new();
            clash(&from, &to.join("Set"), "Set", &|_| false, &mut found);
            assert!(found.len() == 1 && found[0]["folders"] == false, "nobody is asked to merge them");
            let (problems, _) = with(kind, json!({ "Set": "merge", "*/": "merge", "*": "merge" }), |work| work.top(&from, &to).unwrap());
            assert!(problems.is_empty(), "{problems:?}");
            assert_eq!(read(&to.join("Set 2/.locked/files/x")), "secret", "{kind}");
            assert_eq!(to.join("Set 2").metadata().unwrap().mode() & 0o777, 0o500, "it stays closed");
            assert!(!to.join("Set/.locked/files").exists());
        }
        assert!(!top.join("a/Set").exists() && read(&top.join("d/Set/plain")) == "p");
        vault::twin::remove(&top).unwrap();
    }

    #[test]
    fn two_folders_become_one_and_nothing_is_lost() {
        let top = folder("merge");
        for (path, text) in [("a/Set/one", "new"), ("a/Set/two", "two"), ("a/Set/in/x", "x"), ("a/Set/keep", "k1"), ("b/Set/one", "old"), ("b/Set/in/y", "y"), ("b/Set/keep", "k2")] {
            let path = top.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let choices = json!({ "Set": "merge", "*/": "merge", "Set/one": "both", "*": "skip" });
        let (problems, skipped) = with("move", choices, |work| work.top(&top.join("a/Set"), &top.join("b")).unwrap());
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(skipped, 1);
        let set = top.join("b/Set");
        assert_eq!((read(&set.join("one")), read(&set.join("one 2"))), ("old".into(), "new".into()));
        assert_eq!((read(&set.join("two")), read(&set.join("in/x")), read(&set.join("in/y"))), ("two".into(), "x".into(), "y".into()));
        // What was skipped stays where it was, and so do its folders. The empty one is gone.
        assert_eq!((read(&top.join("a/Set/keep")), read(&set.join("keep"))), ("k1".into(), "k2".into()));
        assert!(!top.join("a/Set/in").exists());
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_copy_that_is_ended_leaves_nothing_behind() {
        let top = folder("stop");
        fs::create_dir_all(top.join("a/Set")).unwrap();
        fs::create_dir_all(top.join("b")).unwrap();
        fs::write(top.join("a/Set/file"), vec![7; 3 << 20]).unwrap();
        with("copy", Value::Null, |work| {
            work.meter.job.stop.store(true, Relaxed);
            assert_eq!(work.top(&top.join("a/Set"), &top.join("b")).unwrap_err(), STOPPED);
        });
        assert_eq!(fs::read_dir(top.join("b")).unwrap().count(), 0);
        assert!(top.join("a/Set/file").exists());
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_copy_beside_the_original_gets_another_name() {
        let top = folder("beside");
        fs::write(top.join("a.txt"), "a").unwrap();
        std::os::unix::fs::symlink("/nowhere", top.join("link")).unwrap();
        with("copy", json!({ "*": "replace" }), |work| {
            work.top(&top.join("a.txt"), &top).unwrap();
            work.top(&top.join("link"), &top).unwrap();
            assert_eq!(work.made, ["a 2.txt", "link 2"]);
        });
        with("duplicate", Value::Null, |work| {
            work.top(&top.join("a.txt"), &top).unwrap();
            assert_eq!(work.made, ["a copy.txt"]);
        });
        assert_eq!((read(&top.join("a.txt")), read(&top.join("a 2.txt")), read(&top.join("a copy.txt"))), ("a".into(), "a".into(), "a".into()));
        assert_eq!(fs::read_link(top.join("link 2")).unwrap(), Path::new("/nowhere"));
        with("move", Value::Null, |work| work.top(&top.join("a.txt"), &top).unwrap());
        assert!(top.join("a.txt").exists());
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn taken_names_are_found_in_every_depth() {
        let top = folder("clash");
        for path in ["a/Set/in/x", "a/Set/new", "b/Set/in/x"] {
            let path = top.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "x").unwrap();
        }
        let mut found = Vec::new();
        clash(&top.join("a/Set"), &top.join("b/Set"), "Set", &|_| false, &mut found);
        let keys: Vec<_> = found.iter().map(|one| (one["key"].as_str().unwrap(), one["folders"] == true)).collect();
        assert_eq!(keys, [("Set", true), ("Set/in", true), ("Set/in/x", false)]);
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_wish_has_to_be_whole() {
        for bad in [json!({}), json!({ "job": 1, "kind": "erase", "paths": ["a"], "to": "" }), json!({ "job": 1, "kind": "copy", "paths": [], "to": "" })] {
            assert!(Wish::read(&bad).is_err());
        }
    }

    #[test]
    fn a_folder_is_not_replaced_by_something_that_is_in_it() {
        let top = folder("around");
        // A disk on which no Trash can be made.
        fs::write(top.join(format!(".Trash-{}", unsafe { libc::getuid() })), "").unwrap();
        let to = format!("/disk:{}", crate::disks::tests::pretend(top.clone()));
        let work = |kind: &str, paths: [&str; 2], choice: &str| {
            for path in ["Album/Album/wedding.jpg", "Other/Album/new.jpg"] {
                let path = top.join(path);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "the only one").unwrap();
            }
            let paths: Vec<_> = paths.iter().filter(|path| !path.is_empty()).map(|path| format!("{to}/{path}")).collect();
            let wish = json!({ "job": 990_001, "kind": kind, "paths": paths, "to": to, "choices": { "Album": choice } });
            let planned = plan(&wish, &|_| ()).unwrap();
            assert_eq!((&planned["clashes"][0]["fixed"], &planned["trash"]), (&json!(true), &json!(false)), "it is not offered");
            let done = run(&wish, &|_| ()).unwrap();
            let left = ["Album", "Album 2", "Album 3", "Album/Album"].iter().filter(|name| top.join(name).join("wedding.jpg").exists()).count();
            for name in ["Album", "Album 2", "Album 3", "Other"] {
                let _ = fs::remove_dir_all(top.join(name));
            }
            (left, done["problems"].as_array().unwrap().len())
        };
        assert_eq!(work("move", ["Album/Album", ""], "replace"), (1, 0));
        assert_eq!(work("copy", ["Album/Album", ""], "replace"), (2, 0));
        assert_eq!(work("move", ["Album/Album", ""], "merge"), (1, 0));
        // The folder that would be replaced has another item that is moved.
        assert_eq!(work("move", ["Other/Album", "Album/Album/wedding.jpg"], "replace").1, 0);
        fs::remove_dir_all(top).unwrap();
    }
}
