//! Archives: looks into them, takes files out, and makes new ones. The work is done by 7-Zip and
//! bsdtar from Debian, and by RAR when the user has got it (rar.rs). An archive can come from
//! anybody, so no tool runs outside of the closed room of room.rs, and nothing in an archive is
//! ever started.

mod look;
mod make;
mod names;
mod out;
mod rar;
pub mod room;
#[cfg(test)]
mod tests;

use crate::files::{self, existing, home, why};
use crate::run::Answer;
use look::{Item, Tool};
use names::Page;
use room::{run, Input, Job, Output, Room, RESERVE};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::ffi::{CString, OsStr, OsString};
use std::fs::{self, DirBuilder, File, Permissions};
use std::io::{Read, Write};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

const SEVEN: &str = "/usr/lib/7zip/7z";
pub const BSDTAR: &str = "/usr/bin/bsdtar";
const DAMAGED: &str = "This archive is damaged, or part of it is missing";
/// Only an archive that is meant to do harm has more.
const MOST_ITEMS: usize = 1_000_000;
const MOST_OPEN: usize = 50;
/// A window shows this many hits of a search.
const MOST_HITS: usize = 300;

/* ---------- What the page can ask ---------- */

/// `tell` sends the progress of a job.
pub fn call(name: &str, args: &[Value], tell: &dyn Fn(Value)) -> Answer<Value> {
    let text = |at: usize| args.get(at).and_then(Value::as_str).unwrap_or_default();
    let number = |at: usize| args.get(at).and_then(Value::as_u64).unwrap_or(0);
    let wish = args.first().unwrap_or(&Value::Null);
    match name {
        "archives.open" => open(wish, &Watch::new(wish, tell)?),
        "archives.list" => list(number(0), text(1)),
        "archives.find" => find(number(0), text(1)),
        "archives.names" => use_page(number(0), text(1)),
        "archives.close" => {
            OPENED.lock().unwrap().remove(&number(0));
            Ok(Value::Null)
        }
        "archives.extract" => extract(wish, &Watch::new(wish, tell)?),
        "archives.look" => look_at(wish, &Watch::new(wish, tell)?),
        "archives.make" => make::make(wish, &Watch::new(wish, tell)?),
        "archives.stop" => {
            if let Some(stop) = JOBS.lock().unwrap().get(&number(0)) {
                stop.store(true, Ordering::Relaxed);
            }
            Ok(Value::Null)
        }
        "archives.rar" => Ok(rar::state()),
        "archives.getRar" => rar::get(&Watch::new(wish, tell)?),
        "archives.rarKey" => rar::use_key(text(0)),
        _ => Err(format!("Unknown request: {name}")),
    }
}

static JOBS: Mutex<BTreeMap<u64, Arc<AtomicBool>>> = Mutex::new(BTreeMap::new());

/// Work that the page can watch and stop, from its beginning to its end. The page numbers it.
struct Watch<'a> {
    number: u64,
    stop: Arc<AtomicBool>,
    tell: &'a dyn Fn(Value),
}

impl<'a> Watch<'a> {
    fn new(wish: &Value, tell: &'a dyn Fn(Value)) -> Answer<Self> {
        let number = wish["job"].as_u64().ok_or("Unknown request")?;
        let stop = Arc::<AtomicBool>::default();
        JOBS.lock().unwrap().insert(number, Arc::clone(&stop));
        Ok(Watch { number, stop, tell })
    }

    /// `all` is how many bytes will go through the bridge, or 0 when the tool tells how far it is.
    fn job(&self, all: u64, place: Option<&Path>) -> Arc<Job> {
        Arc::new(Job { stop: Arc::clone(&self.stop), moved: AtomicU64::new(0), all, place: place.map(Path::to_owned) })
    }

    fn progress(&self, percent: f64) {
        (self.tell)(json!({ "job": self.number, "percent": percent }));
    }
}

impl Drop for Watch<'_> {
    fn drop(&mut self) {
        JOBS.lock().unwrap().remove(&self.number);
    }
}

/* ---------- Looking into an archive ---------- */

/// An archive that the page has open.
#[derive(Clone)]
struct Opened {
    path: PathBuf,
    /// All parts, the first one first. Mostly it is only one.
    parts: Vec<PathBuf>,
    tool: Tool,
    items: Arc<Vec<Item>>,
    password: Option<String>,
    /// How the names are written, when the archive does not say it.
    page: Option<&'static Page>,
    is_damaged: bool,
    stamp: Option<(u64, SystemTime)>,
}

static OPENED: Mutex<BTreeMap<u64, Opened>> = Mutex::new(BTreeMap::new());
static LAST: AtomicU64 = AtomicU64::new(1);
/// The copies of look_at(), each after the archive that it is from.
static COPIES: Mutex<Vec<(PathBuf, PathBuf)>> = Mutex::new(Vec::new());

fn opened(id: u64) -> Answer<Opened> {
    OPENED.lock().unwrap().get(&id).cloned().ok_or_else(|| "This archive is no longer open".into())
}

fn stamp(path: &Path) -> Option<(u64, SystemTime)> {
    let about = path.metadata().ok()?;
    Some((about.len(), about.modified().ok()?))
}

/// What a tool says about the password.
enum Lock {
    None,
    Missing,
    Wrong,
}

impl Opened {
    fn show_in(&self, room: Room) -> Room {
        self.parts.iter().fold(room, |room, part| room.show(part, inside(part)))
    }

    fn inside(&self) -> OsString {
        inside(&self.parts[0])
    }

    /// The format, and that old names come as American ones, see names.rs.
    fn type_options(&self) -> Vec<OsString> {
        match self.tool {
            Tool::Seven("zip") => vec!["-tzip".into(), "-mcp=437".into()],
            Tool::Seven(format) if !format.is_empty() => vec![format!("-t{format}").into()],
            _ => Vec::new(),
        }
    }

    fn password_line(&self) -> Vec<u8> {
        self.password.as_ref().map(|password| format!("{password}\n").into_bytes()).unwrap_or_default()
    }

    fn open_file(&self) -> Answer<File> {
        File::open(&self.parts[0]).map_err(why)
    }

    /// The tar archive in a package of Debian has to be taken out first. And bsdtar does not look at
    /// the sum at the end of a gzip file, so it would give out damaged files as good ones.
    fn before_tar(&self) -> Answer<Vec<Command>> {
        if self.tool == Tool::Deb {
            return Ok(vec![Room::new().command(BSDTAR, ["-xOf", "-", "--", "data.tar*"])]);
        }
        let mut head = [0; 2];
        let is_gzip = self.open_file()?.read_exact(&mut head).is_ok() && head == [0x1f, 0x8b];
        Ok(if is_gzip { vec![Room::new().command("/usr/bin/gzip", ["-dc"])] } else { Vec::new() })
    }

    fn size(&self) -> u64 {
        self.parts.iter().filter_map(|part| part.metadata().ok()).map(|about| about.len()).sum()
    }

    fn read_list(&mut self, watch: &Watch) -> Answer<Lock> {
        let Tool::Seven(format) = self.tool else {
            let tree = ["-cf", "-", "--format=mtree", "--options=!all,type,size,time,link", "@-"];
            let mut commands = self.before_tar()?;
            commands.push(Room::new().command(BSDTAR, tree));
            let done = run(Input::File(self.open_file()?), commands, Output::Text, &watch.job(self.size(), None), &|percent| watch.progress(percent))?;
            self.items = Arc::new(look::read_tree(&done.text));
            self.is_damaged = !done.is_good();
            return Ok(Lock::None);
        };
        let mut args: Vec<OsString> = ["l", "-slt", "-spd", "-bsp0"].map(Into::into).to_vec();
        args.extend(self.type_options());
        args.extend(["--".into(), self.inside()]);
        let command = self.show_in(Room::new()).command(SEVEN, args);
        let done = run(Input::Text(self.password_line()), vec![command], Output::Text, &watch.job(0, None), &|_| ())?;
        let text = String::from_utf8_lossy(&done.text);
        if !done.is_good() {
            if done.errors.contains("Wrong password") {
                return Ok(if self.password.is_some() { Lock::Wrong } else { Lock::Missing });
            }
            if done.codes == [Some(255)] && text.contains("Enter password") {
                return Ok(Lock::Missing);
            }
            if let Some(reason) = plain_reason(&done.errors).or_else(|| plain_reason(&text[..head_of(&text)])) {
                return Err(reason);
            }
            self.is_damaged = true;
        }
        // Where the format was not clear, the tool says which one it is.
        let found = text[..head_of(&text)].lines().filter_map(|line| line.strip_prefix("Type = ")).last();
        let format = found.filter(|_| format.is_empty()).unwrap_or(format);
        let mut items = look::read_seven(&text, format);
        if self.tool.is_single() && items.is_empty() && !self.is_damaged {
            items.push(Item { tool: look::base_name(&self.path).into(), ..Item::default() });
        }
        self.items = Arc::new(items);
        Ok(Lock::None)
    }

    /// Tries the password with one small file, so that the answer does not come after an hour.
    fn is_right_password(&self, watch: &Watch) -> Answer<bool> {
        let locked = self.items.iter().filter(|item| item.locked && !item.folder).take(20);
        let Some(item) = locked.min_by_key(|item| item.size) else { return Ok(true) };
        let mut args: Vec<OsString> = ["t", "-spd", "-bso0", "-bsp0"].map(Into::into).to_vec();
        args.extend(self.type_options());
        args.extend(["--".into(), self.inside(), item.tool.clone()]);
        let command = self.show_in(Room::new()).command(SEVEN, args);
        let done = run(Input::Text(self.password_line()), vec![command], Output::Text, &watch.job(0, None), &|_| ())?;
        Ok(!done.errors.contains("Wrong password"))
    }

    fn is_locked(&self) -> bool {
        self.items.iter().any(|item| item.locked)
    }

    fn describe(&self, id: u64) -> Value {
        let folders = self.items.iter().filter(|item| item.folder).count();
        let size: u64 = self.items.iter().map(|item| item.size).sum();
        let choices = || names::PAGES.iter().map(|page| json!({ "id": page.id, "name": page.name })).collect::<Vec<_>>();
        json!({
            "id": id,
            "name": self.path.file_name().map(|name| name.to_string_lossy()),
            "base": look::base_name(&self.path),
            "parts": self.parts.len(),
            "folders": folders, "files": self.items.len() - folders,
            "size": size, "packed": self.size(),
            "locked": self.is_locked(), "needsPassword": self.is_locked() && self.password.is_none(),
            "damaged": self.is_damaged,
            "names": self.page.map(|page| json!({ "now": page.id, "choices": choices() })),
        })
    }
}

/// Where the tools find a file. An own folder for all of them keeps their names as they are.
fn inside(part: &Path) -> OsString {
    Path::new("/in").join(part.file_name().unwrap_or_default()).into_os_string()
}

/// The end of what 7-Zip says about the archive itself. The names in it come after that.
fn head_of(text: &str) -> usize {
    text.find("\n----------").unwrap_or(text.len())
}

/// `{ path, password, languages: "ar en", job }`. Answers with what the archive is, or with
/// `{ needsPassword: true, wrong }` when not even its names can be read without one.
fn open(wish: &Value, watch: &Watch) -> Answer<Value> {
    let path = existing(wish["path"].as_str().unwrap_or_default())?;
    open_at(&path, wish["password"].as_str(), wish["languages"].as_str().unwrap_or_default(), watch)
}

fn open_at(path: &Path, password: Option<&str>, languages: &str, watch: &Watch) -> Answer<Value> {
    let (Some(folder), Some(name)) = (path.parent(), path.file_name().and_then(OsStr::to_str)) else { return Err("This is not a file".into()) };
    if password.is_some_and(|password| password.contains(['\n', '\r', '\0'])) {
        return Err("This password cannot be used".into());
    }
    let is_file = |path: &Path| path.symlink_metadata().is_ok_and(|about| about.is_file());
    if !is_file(path) {
        return Err("This is not a file".into());
    }
    let near: Vec<String> = fs::read_dir(folder).map_err(why)?.flatten().filter_map(|entry| entry.file_name().into_string().ok()).collect();
    let parts: Vec<PathBuf> = look::parts(name, &near).into_iter().map(|name| folder.join(name)).filter(|path| is_file(path)).collect();
    let first = parts.first().map_or(path, PathBuf::as_path).to_owned();
    let file = File::open(&first).map_err(why)?;
    let first_name = first.file_name().unwrap_or_default().to_string_lossy();
    let tool = look::tool_for(&file, &first_name).ok_or("This is not an archive, or archives of its type cannot be opened here")?;
    let mut archive = Opened {
        stamp: stamp(&first), path: first.clone(), parts, tool, items: Arc::default(), password: password.map(str::to_owned), page: None, is_damaged: false,
    };
    match archive.read_list(watch)? {
        Lock::Missing => return Ok(json!({ "needsPassword": true, "wrong": false })),
        Lock::Wrong => return Ok(json!({ "needsPassword": true, "wrong": true })),
        Lock::None => {}
    }
    if archive.items.len() > MOST_ITEMS {
        return Err("This archive contains more items than can be shown".into());
    }
    if archive.items.is_empty() && archive.is_damaged {
        return Err(DAMAGED.into());
    }
    if archive.password.is_some() && !archive.is_right_password(watch)? {
        return Ok(json!({ "needsPassword": true, "wrong": true }));
    }
    let unknown = look::raw_bytes(&archive.items);
    if !unknown.is_empty() {
        archive.page = Some(names::guess(&unknown, &languages.split(' ').collect::<Vec<_>>()));
    }
    let id = LAST.fetch_add(1, Ordering::Relaxed);
    let about = archive.describe(id);
    let mut opened = OPENED.lock().unwrap();
    opened.insert(id, archive);
    // A page that was loaded again cannot close what it had open.
    if opened.len() > MOST_OPEN {
        opened.pop_first();
    }
    Ok(about)
}

fn steps_of(path: &str) -> Vec<String> {
    path.split('/').filter(|step| !step.is_empty()).map(str::to_owned).collect()
}

fn describe_item(name: &str, item: &Item) -> Value {
    json!({
        "name": name, "kind": files::kind_of(Path::new(name), item.folder), "bytes": item.size, "packed": item.packed,
        "modified": item.changed.map(|seconds| seconds * 1000), "link": item.link, "locked": item.locked,
    })
}

/// What is in one folder of the archive. Many archives do not name their folders by themselves.
fn list(id: u64, folder: &str) -> Answer<Value> {
    let archive = opened(id)?;
    let wanted = steps_of(folder);
    let mut found: BTreeMap<String, Value> = BTreeMap::new();
    for item in archive.items.iter() {
        let steps = item.steps(archive.page);
        let Some(rest) = steps.strip_prefix(wanted.as_slice()) else { continue };
        match rest {
            [] => {}
            [name] => {
                found.insert(name.clone(), describe_item(name, item));
            }
            [name, ..] => {
                found.entry(name.clone()).or_insert_with(|| describe_item(name, &Item { folder: true, ..Item::default() }));
            }
        }
    }
    let mut items: Vec<Value> = found.into_values().collect();
    items.sort_by_key(|item| item["name"].as_str().unwrap_or_default().to_lowercase());
    Ok(items.into())
}

fn find(id: u64, words: &str) -> Answer<Value> {
    let archive = opened(id)?;
    let words = words.trim().to_lowercase();
    let hits = archive.items.iter().filter_map(|item| {
        let steps = item.steps(archive.page);
        let name = steps.last().filter(|name| !words.is_empty() && name.to_lowercase().contains(&words))?;
        let mut hit = describe_item(name, item);
        hit["path"] = steps.join("/").into();
        Some(hit)
    });
    Ok(hits.take(MOST_HITS).collect::<Vec<_>>().into())
}

/// The user knows better how the names are written.
fn use_page(id: u64, page: &str) -> Answer<Value> {
    let page = names::find(page).ok_or("Unknown request")?;
    let mut opened = OPENED.lock().unwrap();
    let archive = opened.get_mut(&id).ok_or("This archive is no longer open")?;
    if archive.page.is_some() {
        archive.page = Some(page);
    }
    Ok(archive.describe(id))
}

/* ---------- Taking out ---------- */

fn enough_room(target: &Path, needed: u64) -> Answer<()> {
    let free = why_free(target)?;
    if free < needed.saturating_add(RESERVE) {
        let text = |bytes: u64| format!("{:.1} GB", bytes as f64 / 1e9);
        return Err(format!("There is not enough space here. This requires {}, and {} are free", text(needed.saturating_add(RESERVE)), text(free)));
    }
    Ok(())
}

/// The archive with this number, if it is still the same file.
fn ready(id: u64) -> Answer<Opened> {
    let archive = opened(id)?;
    if archive.stamp != stamp(&archive.path) {
        return Err("The archive has changed. Open it again".into());
    }
    if archive.is_locked() && archive.password.is_none() {
        return Err("This archive requires its password first".into());
    }
    Ok(archive)
}

fn needed_for(archive: &Opened, wanted: &[Vec<String>]) -> u64 {
    let is_wanted = |item: &&Item| wanted.is_empty() || {
        let steps = item.steps(archive.page);
        wanted.iter().any(|wish| steps.starts_with(wish))
    };
    archive.items.iter().filter(is_wanted).map(|item| item.size).sum()
}

/// `{ id, to, own: true, items: ["a/b.txt"], job }`. Without items everything comes out, with
/// `own` in a folder of its own.
fn extract(wish: &Value, watch: &Watch) -> Answer<Value> {
    let archive = ready(wish["id"].as_u64().unwrap_or(0))?;
    let target = existing(wish["to"].as_str().unwrap_or_default())?;
    let wanted: Vec<Vec<String>> = wish["items"].as_array().into_iter().flatten().filter_map(|path| Some(steps_of(path.as_str()?))).collect();
    if !target.is_dir() || wanted.iter().any(Vec::is_empty) {
        return Err("This place cannot be opened".into());
    }
    enough_room(&target, needed_for(&archive, &wanted))?;
    let is_carried = !matches!(archive.tool, Tool::Seven(_));
    let job = watch.job(if is_carried { archive.size() } else { 0 }, Some(&target));
    let taken = out::take(&archive, &wanted, &target, wish["own"] == true, &job, &|percent| watch.progress(percent))?;
    Ok(json!({ "names": taken.names, "unsafe": taken.unsafe_items, "missed": taken.missed }))
}

/// Copies of files that the user looks at without taking them out. They go with the next start.
fn copies() -> PathBuf {
    home().join(".cache/universal-os/archives")
}

/// A folder with a password was closed, and nothing from its archives stays outside of it.
pub fn forget_below(folder: &Path) {
    OPENED.lock().unwrap().retain(|_, archive| !archive.path.starts_with(folder));
    COPIES.lock().unwrap().retain(|(archive, copy)| {
        let is_below = archive.starts_with(folder);
        if is_below {
            remove(copy);
        }
        !is_below
    });
}

/// `{ id, item: "a/b.txt", job }`. Answers with the path of a copy.
fn look_at(wish: &Value, watch: &Watch) -> Answer<Value> {
    let archive = ready(wish["id"].as_u64().unwrap_or(0))?;
    let wanted = [steps_of(wish["item"].as_str().unwrap_or_default())];
    let number = LAST.fetch_add(1, Ordering::Relaxed);
    let target = copies().join(number.to_string());
    DirBuilder::new().recursive(true).mode(0o700).create(&target).map_err(why)?;
    COPIES.lock().unwrap().push((archive.path.clone(), target.clone()));
    enough_room(&target, needed_for(&archive, &wanted))?;
    let is_carried = !matches!(archive.tool, Tool::Seven(_));
    let job = watch.job(if is_carried { archive.size() } else { 0 }, Some(&target));
    let taken = out::take(&archive, &wanted, &target, false, &job, &|percent| watch.progress(percent))?;
    let name = taken.names.first().ok_or(DAMAGED)?;
    // Changes would be lost without a word, so there are none.
    let _ = fs::set_permissions(target.join(name), Permissions::from_mode(0o400));
    Ok(format!(".cache/universal-os/archives/{number}/{name}").into())
}

/* ---------- Together ---------- */

/// The reason in words, for what the tools say about everything they do.
fn plain_reason(errors: &str) -> Option<String> {
    let has = |words: &[&str]| words.iter().any(|word| errors.contains(word));
    if has(&["Wrong password"]) {
        return Some("The password is not correct".into());
    }
    if has(&["No space left", "errno=28 ", "Write error in the file"]) {
        return Some("The disk is full. No incomplete items were left".into());
    }
    if has(&["File too large", "errno=27 "]) {
        return Some(why(std::io::ErrorKind::FileTooLarge.into()));
    }
    if let Some(rest) = errors.lines().find_map(|line| line.split_once("Missing volume : ")) {
        let name = rest.1.rsplit('/').next().unwrap_or_default();
        return Some(format!("The part “{name}” is missing. All parts must be in the same folder"));
    }
    has(&["Unsupported Method", "Unsupported method"]).then(|| "This archive was compressed with a method that is not supported here".into())
}

fn why_free(folder: &Path) -> Answer<u64> {
    let path = CString::new(folder.as_os_str().as_bytes()).unwrap_or_default();
    let mut about = unsafe { std::mem::zeroed::<libc::statvfs>() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut about) } != 0 {
        return Err(why(std::io::Error::last_os_error()));
    }
    Ok(about.f_bavail * about.f_frsize)
}

/// "a.tar.gz", "a 2.tar.gz" and so on. A folder "v1.2" becomes "v1.2 2".
fn names_like(name: &str, is_folder: bool) -> impl Iterator<Item = String> + '_ {
    let end = match name.rfind('.') {
        Some(at) if at > 0 && !is_folder => name[..at].strip_suffix(".tar").filter(|base| !base.is_empty()).map_or(at, str::len),
        _ => name.len(),
    };
    let (base, end) = name.split_at(end);
    std::iter::once(name.to_owned()).chain((2..).map(move |count| format!("{base} {count}{end}")))
}

const NEST: &str = ".universal-os-archive-";

/// A hidden folder next to the target. It goes with everything in it, also after a crash.
struct Nest {
    path: PathBuf,
}

/// The nests that are there now. They are also written down, for the next start.
static NESTS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn note() -> PathBuf {
    home().join(".local/state/universal-os/archives")
}

fn write_nests(nests: &[PathBuf]) {
    let path = note();
    let _ = path.parent().map(fs::create_dir_all);
    let lines = nests.iter().flat_map(|nest| [nest.as_os_str().as_bytes(), b"\n"]).collect::<Vec<_>>().concat();
    let _ = if lines.is_empty() { fs::remove_file(path) } else { fs::write(path, lines) };
}

impl Nest {
    fn new(target: &Path) -> Answer<Self> {
        let number = LAST.fetch_add(1, Ordering::Relaxed);
        let path = target.join(format!("{NEST}{}-{number}", std::process::id()));
        let mut nests = NESTS.lock().unwrap();
        nests.push(path.clone());
        write_nests(&nests);
        drop(nests);
        let nest = Nest { path };
        DirBuilder::new().mode(0o700).create(&nest.path).map_err(why)?;
        Ok(nest)
    }
}

impl Drop for Nest {
    fn drop(&mut self) {
        remove(&self.path);
        let mut nests = NESTS.lock().unwrap();
        nests.retain(|nest| *nest != self.path);
        write_nests(&nests);
    }
}

/// Deletes a folder, also when it holds folders that nobody may change.
fn remove(folder: &Path) {
    fn open(folder: &Path) {
        let _ = fs::set_permissions(folder, Permissions::from_mode(0o700));
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                open(&entry.path());
            }
        }
    }
    if folder.symlink_metadata().is_ok_and(|about| about.is_dir()) && fs::remove_dir_all(folder).is_err() {
        open(folder);
        let _ = fs::remove_dir_all(folder);
    }
}

/// Clears what an earlier run could not. It has to be called before the page can ask for
/// anything, and goes on alone.
pub fn prepare() {
    let old = copies().with_extension("old");
    if fs::rename(copies(), &old).is_err() {
        remove(&copies());
    }
    let lines = fs::read(note()).unwrap_or_default();
    let nests = lines.split(|byte| *byte == b'\n').map(|line| PathBuf::from(OsString::from_vec(line.to_vec())));
    let is_nest = |path: &PathBuf| path.file_name().is_some_and(|name| name.as_bytes().starts_with(NEST.as_bytes()));
    let nests: Vec<PathBuf> = nests.filter(is_nest).collect();
    // They stay written down until they are gone.
    NESTS.lock().unwrap().extend(nests.iter().cloned());
    std::thread::spawn(move || {
        remove(&old);
        nests.into_iter().for_each(|path| drop(Nest { path }));
    });
}

/// Writes a file that only the user can read.
fn write_private(path: &Path, bytes: &[u8]) -> Answer<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path).map_err(why)?;
    file.write_all(bytes).map_err(why)
}
