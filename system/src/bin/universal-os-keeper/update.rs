//! Updates of the installed system. Before each one, a snapshot keeps the version that worked, and
//! the start menu can start it. "Back" makes such a version the normal one again. The files of the
//! user are in another subvolume and are never taken back.

use crate::run::{run, run_with, Answer};
use crate::when::{self, waits, Plan};
use crate::{base, browsers, carry, packages, safe, trial, Facts};
use serde_json::{json, Value};
use std::ffi::{CString, OsStr};
use std::fs;
use std::io::Write;
use std::os::unix::fs::{symlink, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

const STATE: &str = "/var/lib/universal-os/update.json";
/// Read by /etc/grub.d/09_universal-os.
const VERSIONS: &str = "/boot/universal-os/versions";
/// The place that new versions of Universal OS itself come from, as apt reads it. It is not in
/// /etc/apt, because only the keeper updates. Missing if the image was built without keys.
const OURS: &str = "/usr/share/universal-os/update.sources";
/// The same for Brave, which its maker brings.
const BRAVE: &str = "/usr/share/universal-os/brave.sources";
/// The same for browsers that somebody added, see browsers.rs.
const CHROME: &str = "/usr/share/universal-os/chrome.sources";
const EDGE: &str = "/usr/share/universal-os/edge.sources";
const CLAUDE: &str = "/usr/share/universal-os/claude.sources";
const ANTIGRAVITY: &str = "/usr/share/universal-os/antigravity.sources";
const TEAMVIEWER: &str = "/usr/share/universal-os/teamviewer.sources";
/// What dpkg knows about every package.
const PACKAGES: &str = "/var/lib/dpkg/status";
const KEPT: usize = 3;
const BOOT: &str = "/boot";
pub const UNIT: &str = "universal-os-update.service";
const START_PROGRAMS: [&str; 3] = ["shim-signed", "grub-efi-amd64-signed", "grub-pc-bin"];
const HOUR: u64 = 3600;
/// Whoever went back did not want the update. It may not return by itself a few minutes later.
const WAIT: u64 = 7 * 24 * HOUR;
const GB: u64 = 1 << 30;
/// So much has to be free on the disk and in /boot.
const ROOM: (u64, u64) = (3 * GB, GB / 4);
/// So many lines of the history are kept.
const REMEMBERED: usize = 40;

pub fn boot_id() -> String {
    fs::read_to_string("/proc/sys/kernel/random/boot_id").unwrap_or_default().trim().to_owned()
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_secs())
}

/* ---------- What is known ---------- */

fn read_state() -> Value {
    read_state_in(Path::new(STATE))
}

pub fn read_state_in(file: &Path) -> Value {
    let state = fs::read_to_string(file).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    state.filter(Value::is_object).unwrap_or_else(|| json!({}))
}

pub fn is_waiting() -> bool {
    waits(&read_state(), now()).is_some()
}

pub fn note(changes: Value) {
    if let Err(error) = note_in(Path::new(STATE), changes) {
        eprintln!("The state of the updates was not saved: {error}");
    }
}

pub fn note_in(file: &Path, changes: Value) -> std::io::Result<()> {
    let folder = file.parent().unwrap();
    fs::create_dir_all(folder)?;
    // The keeper of the page and the update are two programs. Each would write back what the other has
    // just changed. The file is a new one each time, so its folder is what one waits for.
    let one = fs::File::open(folder)?;
    if unsafe { libc::flock(std::os::fd::AsRawFd::as_raw_fd(&one), libc::LOCK_EX) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let mut state = read_state_in(file);
    for (key, value) in changes.as_object().into_iter().flatten() {
        state[key] = value.clone();
    }
    safe::write(file, state.to_string().as_bytes(), 0o644)
}

/// The version of Universal OS that lies on the disk.
fn own_version() -> String {
    fs::read_to_string("/usr/share/universal-os/version").unwrap_or_default().trim().to_owned()
}

/// Adds a line to the history: what happened, and with which version of Universal OS after it.
fn remember(state: &Value, what: &str, more: Value) -> Value {
    let mut line = json!({ "time": now(), "what": what });
    for (key, value) in more.as_object().into_iter().flatten() {
        line[key] = value.clone();
    }
    let mut all = state["history"].as_array().cloned().unwrap_or_default();
    all.push(line);
    let first = all.len().saturating_sub(REMEMBERED);
    all.split_off(first).into()
}

pub fn is_unit_running(unit: &str) -> bool {
    let state = run("systemctl", &["show", "--property=ActiveState", "--value", unit], 10).unwrap_or_default();
    ["activating", "active", "deactivating"].contains(&state.trim())
}

pub fn is_running() -> bool {
    is_unit_running(UNIT)
}

const CHANGES: &str = "/run/universal-os-changes.lock";

/// The updates and the drivers change the same system, so one waits for the other. This ends when
/// the file is dropped.
pub fn alone() -> Option<fs::File> {
    locked(CHANGES, libc::LOCK_EX)
}

pub fn locked(file: &str, how: i32) -> Option<fs::File> {
    let file = fs::File::create(file).ok()?;
    let is_ours = unsafe { libc::flock(std::os::fd::AsRawFd::as_raw_fd(&file), how) } == 0;
    is_ours.then_some(file)
}

pub fn state() -> Value {
    let state = read_state();
    let running = is_running();
    json!({
        "running": running,
        "step": if running { state["step"].clone() } else { Value::Null },
        "checked": state["checked"], "installed": state["installed"], "count": state["count"],
        "error": if running { Value::Null } else { state["error"].clone() },
        "missed": if running { Value::Null } else { state["missed"].clone() },
        // Programs in memory are the old ones until the next start.
        "restart": state["boot"].as_str().is_some_and(|boot| boot == boot_id()),
        "old": on_old_version(),
        "waits": waits(&state, now()),
        "why": state["why"],
        "percent": if running { json!(when::progress(&state["step"])) } else { Value::Null },
        // Why an update that would have come by itself did not: the battery, or a connection that costs.
        "held": state["held"], "found": state["found"], "undone": state["undone"],
        "automatic": state["automatic"] != false, "metered": state["metered"] == true,
        "version": own_version(), "history": state["history"],
        "room": { "free": free("/"), "needed": ROOM.0 },
        // Without our own keys, only Debian brings updates.
        "ours": Path::new(OURS).exists(),
        "versions": versions().into_iter().rev().map(|version| version.name).collect::<Vec<_>>(),
    })
}

pub fn start() -> Answer<()> {
    note(json!({ "wait": null, "why": null, "asked": now() }));
    run("systemctl", &["start", "--no-block", UNIT], 20).map(drop)
}

/* ---------- Versions ---------- */

#[derive(Clone, Debug, PartialEq)]
struct Version {
    /// The time when it was put aside, and the name of its subvolume.
    name: String,
    kernel: String,
}

fn is_plain(text: &str) -> bool {
    !text.is_empty()
        && !text.starts_with(['.', '-'])
        && text.bytes().all(|letter| letter.is_ascii_alphanumeric() || b".+_~-".contains(&letter))
}

fn parse_versions(text: &str) -> Vec<Version> {
    // Each new one is written at the end. Their names do not tell the order: they are times, and the
    // clock may have been wrong, or the person has moved to another time zone.
    let mut found = Vec::new();
    for line in text.lines() {
        if let Some((name, kernel)) = line.split_once(' ').filter(|(name, kernel)| is_plain(name) && is_plain(kernel)) {
            found.push(Version { name: name.into(), kernel: kernel.into() });
        }
    }
    found
}

/// The versions that can still start.
fn versions() -> Vec<Version> {
    let mut found = parse_versions(&fs::read_to_string(VERSIONS).unwrap_or_default());
    let boot = Path::new(BOOT);
    found.retain(|version| {
        version.start_folder(boot).exists() || boot.join(format!("vmlinuz-{}", version.kernel)).exists()
    });
    found
}

pub fn is_kept(name: &str) -> bool {
    versions().iter().any(|version| version.name == name)
}

impl Version {
    fn start_folder(&self, boot: &Path) -> PathBuf {
        boot.join("universal-os").join(&self.name)
    }

    /// The files in /boot, and the names under which this version keeps them.
    fn start_files(&self, boot: &Path) -> [(PathBuf, PathBuf); 2] {
        ["vmlinuz", "initrd.img"]
            .map(|file| (boot.join(format!("{file}-{}", self.kernel)), self.start_folder(boot).join(file)))
    }

    /// An update can replace the start files without a new kernel. If the new ones do not start,
    /// the older versions need theirs. These are second names, so only replaced files take space.
    fn keep_start(&self, boot: &Path) -> std::io::Result<()> {
        fs::create_dir_all(self.start_folder(boot))?;
        self.start_files(boot).iter().try_for_each(|(file, kept)| link(file, kept))
    }

    /// Makes the start files of this version the normal ones. Older versions may have none.
    fn use_start(&self, boot: &Path) -> std::io::Result<()> {
        if !self.start_folder(boot).exists() {
            return Ok(());
        }
        self.start_files(boot).iter().try_for_each(|(file, kept)| link(kept, file))
    }
}

/// Gives a file a second name, in the place of what had that name. There is always one of the two.
fn link(file: &Path, name: &Path) -> std::io::Result<()> {
    let new = name.with_file_name("universal-os.new");
    let _ = fs::remove_file(&new);
    fs::hard_link(file, &new)?;
    fs::rename(&new, name)?;
    // Nothing is renamed if both were the same file already.
    let _ = fs::remove_file(&new);
    Ok(())
}

fn write_versions(versions: &[Version]) -> Answer<()> {
    let text: String = versions.iter().map(|version| format!("{} {}\n", version.name, version.kernel)).collect();
    let folder = Path::new(VERSIONS).parent().unwrap();
    fs::create_dir_all(folder).and_then(|()| safe::write(Path::new(VERSIONS), text.as_bytes(), 0o644)).map_err(|error| error.to_string())
}

pub fn mount_fact(place: &str, column: &str) -> Answer<String> {
    run("findmnt", &["--noheadings", "--first-only", "--nofsroot", "--output", column, place], 10)
        .map(|text| text.trim().to_owned())
}

/// The subvolume that runs: "/@", or "/@snapshots/<name>" for an older version.
pub fn root_name() -> Answer<String> {
    mount_fact("/", "FSROOT")
}

/// True when a version from before an update was started, and until the restart after going back.
pub fn on_old_version() -> bool {
    root_name().is_ok_and(|root| root != "/@")
}

fn newest_kernel(root: &Path) -> Answer<String> {
    let folders = fs::read_dir(root.join("usr/lib/modules")).map_err(|error| error.to_string())?;
    let names: Vec<String> = folders.flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
    let sorted = run_with("sort", &["--version-sort"], Some(&(names.join("\n") + "\n")), 10)?;
    let startable = |name: &&str| Path::new("/boot").join(format!("vmlinuz-{name}")).exists();
    let newest = sorted.lines().rev().map(str::trim).filter(|name| is_plain(name)).find(startable);
    newest.map(str::to_owned).ok_or_else(|| "No kernel was found".into())
}

/// Made by systemd for each start of this program, and only for root.
fn work_folder() -> Answer<PathBuf> {
    std::env::var_os("RUNTIME_DIRECTORY").map(PathBuf::from).ok_or_else(|| "This program is started by systemd".into())
}

/// The whole disk with all subvolumes, for as long as this is not dropped.
pub struct Top {
    pub folder: PathBuf,
    device: String,
}

impl Top {
    pub fn open() -> Answer<Self> {
        let folder = work_folder()?.join("disk");
        fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let device = mount_fact("/", "SOURCE")?;
        run("mount", &["-t", "btrfs", "-o", "noatime,subvolid=5", &device, &folder.to_string_lossy()], 60)?;
        Ok(Self { folder, device })
    }

    fn path(&self, name: &str) -> String {
        self.folder.join(name).to_string_lossy().into_owned()
    }

    fn copy(&self, from: &str, to: &str) -> Answer<()> {
        run("btrfs", &["subvolume", "snapshot", &self.path(from), &self.path(to)], 120).map(drop)
    }

    fn delete(&self, name: &str) -> Answer<()> {
        if !self.folder.join(name).exists() {
            return Ok(());
        }
        run("btrfs", &["subvolume", "delete", &self.path(name)], 300).map(drop)
    }

    /// Two folders change their names in one step, so there is never a moment without a system.
    fn exchange(&self, one: &str, other: &str) -> Answer<()> {
        let text = |name: &str| CString::new(self.path(name)).map_err(|error| error.to_string());
        let (one, other) = (text(one)?, text(other)?);
        let at = libc::AT_FDCWD;
        let result = unsafe { libc::renameat2(at, one.as_ptr(), at, other.as_ptr(), libc::RENAME_EXCHANGE) };
        if result == 0 { Ok(()) } else { Err(std::io::Error::last_os_error().to_string()) }
    }

    /// Keeps the newest versions and deletes the others.
    fn thin_out(&self, versions: Vec<Version>) -> Answer<()> {
        let (old, versions) = divided(versions, base::kept_version().as_deref());
        for version in old {
            if let Err(error) = self.delete(&format!("@snapshots/{}", version.name)) {
                eprintln!("The old version {} was not deleted: {error}", version.name);
            }
            let _ = fs::remove_dir_all(version.start_folder(Path::new(BOOT)));
        }
        write_versions(&versions)
    }
}

/// The versions that are too many, and those that stay. The one from before a new base does not
/// count, and stays for its weeks.
fn divided(versions: Vec<Version>, kept: Option<&str>) -> (Vec<Version>, Vec<Version>) {
    let is_kept = |version: &Version| kept == Some(version.name.as_str());
    let mut too_many = versions.iter().filter(|version| !is_kept(version)).count().saturating_sub(KEPT);
    versions.into_iter().partition(|version| {
        let goes = too_many > 0 && !is_kept(version);
        too_many -= usize::from(goes);
        goes
    })
}

impl Drop for Top {
    fn drop(&mut self) {
        let folder = self.folder.to_string_lossy();
        if run("umount", &["--recursive", &folder], 60).is_err() {
            let _ = run("umount", &["--recursive", "--lazy", &folder], 60);
        }
    }
}

fn name_of_now() -> Answer<String> {
    run("date", &["+%Y-%m-%d_%H-%M-%S"], 5).map(|text| text.trim().to_owned())
}

/// Deletes all older versions, with the networks and passwords in them. Not while one of them runs.
pub fn forget_versions() -> Answer<()> {
    let all = versions();
    if all.is_empty() || on_old_version() {
        return Ok(());
    }
    let top = Top::open()?;
    for version in &all {
        top.delete(&format!("@snapshots/{}", version.name))?;
        let _ = fs::remove_dir_all(version.start_folder(Path::new(BOOT)));
    }
    write_versions(&[])?;
    update_menu_in(&top)
}

/* ---------- Update ---------- */

/// Where updates come from. If one of the servers does not answer, or sends something that apt does
/// not trust, the updates of the others still arrive.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Server {
    Debian,
    Ours,
    Brave,
    Chrome,
    Edge,
    Claude,
    Antigravity,
    TeamViewer,
}

impl Server {
    /// Those that this system asks. Without keys in the image there is no server of ours.
    fn all() -> Vec<Server> {
        let is_there = |server: &Server| match server {
            Server::Chrome | Server::Edge | Server::Claude | Server::Antigravity | Server::TeamViewer => browsers::is_here(*server),
            _ => server.file().is_none_or(|file| Path::new(file).exists()),
        };
        [Server::Debian, Server::Ours, Server::Brave, Server::Chrome, Server::Edge, Server::Claude, Server::Antigravity, Server::TeamViewer].into_iter().filter(is_there).collect()
    }

    /// What apt reads about it. For Debian that lies in the usual places.
    /// The files of those that are not Debian.
    pub fn own_files() -> Vec<PathBuf> {
        Server::all().into_iter().filter_map(|server| server.file().map(PathBuf::from)).collect()
    }

    fn file(self) -> Option<&'static str> {
        match self {
            Server::Debian => None,
            Server::Ours => Some(OURS),
            Server::Brave => Some(BRAVE),
            Server::Chrome => Some(CHROME),
            Server::Edge => Some(EDGE),
            Server::Claude => Some(CLAUDE),
            Server::Antigravity => Some(ANTIGRAVITY),
            Server::TeamViewer => Some(TEAMVIEWER),
        }
    }

    /// A sentence for System Settings, when it was left out.
    fn missed(self) -> &'static str {
        match self {
            Server::Debian => "The parts from Debian could not be updated. Their servers did not respond, or were not trusted",
            Server::Ours => "Universal OS itself could not be updated. Its server did not respond, or was not trusted",
            Server::Brave => "Brave could not be updated. Its server did not respond, or was not trusted",
            Server::Chrome => "Google Chrome could not be updated. Its server did not respond, or was not trusted",
            Server::Edge => "Microsoft Edge could not be updated. Its server did not respond, or was not trusted",
            Server::Claude => "Claude could not be updated. Its server did not respond, or was not trusted",
            Server::Antigravity => "Antigravity could not be updated. Its server did not respond, or was not trusted",
            Server::TeamViewer => "TeamViewer could not be updated. Its server did not respond, or was not trusted",
        }
    }
}

/// What is left out of an update, in sentences.
fn missed(all: &[Server], used: &[Server]) -> Option<String> {
    let left: Vec<&str> = all.iter().filter(|server| !used.contains(server)).map(|server| server.missed()).collect();
    if left.is_empty() { None } else { Some(left.join(". ")) }
}

/// Options that make apt see only these servers.
pub fn options(servers: &[Server]) -> Answer<Vec<String>> {
    let names: Vec<String> = servers.iter().map(|server| format!("{server:?}")).collect();
    let folder = work_folder()?.join(names.join("-"));
    let link = |from: &Path, name: &OsStr| symlink(from, folder.join(name)).map_err(|error| error.to_string());
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    for file in servers.iter().filter_map(|server| server.file()) {
        let name = Path::new(file).file_name().unwrap_or_default().to_string_lossy();
        link(Path::new(file), OsStr::new(&format!("universal-os-{name}")))?;
    }
    let mut options = vec!["-o".into(), format!("Dir::Etc::sourceparts={}", folder.display())];
    if !servers.contains(&Server::Debian) {
        options.extend(["-o".into(), "Dir::Etc::sourcelist=/dev/null".into()]);
        return Ok(options);
    }
    for entry in fs::read_dir("/etc/apt/sources.list.d").into_iter().flatten().flatten() {
        link(&entry.path(), &entry.file_name())?;
    }
    Ok(options)
}

/// What to try, in this order, with the servers that answered: all of them, and then fewer, because
/// a download can still fail. Of two ways that leave out as many, the first keeps the earlier ones.
fn attempts(answered: &[Server]) -> Vec<Vec<Server>> {
    let last = answered.len();
    let part = |bits: usize| (0..last).filter(|at| bits & (1 << (last - 1 - at)) != 0).map(|at| answered[at]).collect();
    let mut all: Vec<Vec<Server>> = (1..1 << last).rev().map(part).collect();
    all.sort_by_key(|servers| last - servers.len());
    // With many servers there are too many ways: without one or two of them, and then each alone.
    all.retain(|servers| servers.len() + 2 >= last || servers.len() == 1);
    all
}

/// Asks the servers which versions there are. Lists of the other servers stay as they are.
pub fn look(from: Server) -> bool {
    let args = ["-o", "APT::Get::List-Cleanup=0", "--error-on=any", "update"];
    let result = options(&[from]).and_then(|options| apt(&options, &args, 900));
    if let Err(reason) = &result {
        eprintln!("Looking for updates ({from:?}) failed: {reason}");
    }
    result.is_ok()
}

/// Lines like "Inst libc6 [1] (2 Debian-Security:13/stable-security [amd64])".
pub fn count(simulation: &str) -> usize {
    simulation.lines().filter(|line| line.starts_with("Inst ")).count()
}

/// Nobody is there to answer questions: settings that were changed here stay as they are.
const QUIET: [&str; 9] = [
    "DEBIAN_FRONTEND=noninteractive", "apt-get", "--yes", "-o", "Dpkg::Options::=--force-confdef",
    "-o", "Dpkg::Options::=--force-confold", "-o", "DPkg::Lock::Timeout=300",
];

fn words<'a>(options: &'a [String], args: &[&'a str]) -> Vec<&'a str> {
    let options: Vec<&str> = options.iter().map(String::as_str).collect();
    [&QUIET, &options[..], args].concat()
}

pub fn apt(options: &[String], args: &[&str], seconds: u64) -> Answer<String> {
    run("env", &words(options, args), seconds)
}

/// The whole line for apt, for those who want to hear how far it is.
pub fn command<'a>(options: &'a [String], args: &[&'a str]) -> Vec<&'a str> {
    [&["env"], &words(options, args)[..]].concat()
}

/// The same, and the page can show how far it is.
fn apt_with_progress(options: &[String], args: &[&str], step: &str, seconds: u64) -> Answer<()> {
    when::watch_apt(&command(options, args), step, seconds)
}

/// An update removes nothing. Only the rest of a new base, which somebody has started although the
/// power went in the middle of it, may do that.
fn way() -> &'static [&'static str] {
    let is_rest = trial::pending().is_some_and(|notes| notes["update"] == "unfinished" && notes["base"].is_string());
    if is_rest { &["dist-upgrade"] } else { &["--with-new-pkgs", "upgrade"] }
}

/// What waits on these servers, without loading it.
fn find(options: &[String]) -> Answer<Value> {
    let simulation = apt(options, &[&["--simulate"], way()].concat(), 300)?;
    let addresses = apt(options, &[&["-qq", "--print-uris"], way()].concat(), 300)?;
    Ok(when::found(&simulation, &addresses))
}

/// Downloads all that waits on these servers, and says how much it is.
fn download(options: &[String]) -> Answer<usize> {
    let why = |reason| format!("The update could not be downloaded ({reason})");
    let found = find(options).map_err(why)?;
    let waiting = found["count"].as_u64().unwrap_or(0) as usize;
    note(json!({ "found": if waiting > 0 { found } else { Value::Null } }));
    if waiting == 0 {
        return Ok(0);
    }
    if has_space().is_err() {
        make_room();
    }
    has_space().map_err(|()| missing_room())?;
    note(json!({ "step": "download" }));
    apt_with_progress(options, &[&["--download-only"], way()].concat(), "download", 6 * HOUR).map_err(why)?;
    Ok(waiting)
}

pub fn has_space() -> Result<(), ()> {
    if free("/") < ROOM.0 || free(BOOT) < ROOM.1 { Err(()) } else { Ok(()) }
}

fn missing_room() -> String {
    let gb = |bytes: u64| format!("{:.1} GB", bytes as f64 / GB as f64);
    if free("/") < ROOM.0 {
        return format!("The update requires {} of free space, and there are {}. Cleaner can free some space", gb(ROOM.0), gb(free("/")));
    }
    format!("The part of the disk for the start files is full. {} are free there, and {} are required", gb(free(BOOT)), gb(ROOM.1))
}

/// Older versions take the room of everything that was changed since. The newest one stays, and the
/// one from before a new base as long as there is any other way.
fn make_room() {
    let mut all = versions();
    let Some(newest) = all.pop().filter(|_| !all.is_empty()) else { return };
    let mut stay = vec![newest];
    let kept = base::kept_version();
    if all.len() > 1 {
        if let Some(at) = all.iter().position(|version| Some(&version.name) == kept.as_ref()) {
            stay.insert(0, all.remove(at));
        }
    }
    println!("There is little space, so {} older versions are deleted", all.len());
    let result = Top::open().and_then(|top| {
        for version in all {
            top.delete(&format!("@snapshots/{}", version.name))?;
            let _ = fs::remove_dir_all(version.start_folder(Path::new(BOOT)));
        }
        // The room is free only after this.
        run("btrfs", &["subvolume", "sync", &top.folder.to_string_lossy()], 600)?;
        write_versions(&stay)
    });
    if let Err(reason) = result {
        eprintln!("There is not more room now: {reason}");
    }
}

pub fn free(place: &str) -> u64 {
    let path = CString::new(place).unwrap_or_default();
    let mut about = unsafe { std::mem::zeroed::<libc::statvfs>() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut about) } == 0 { about.f_bavail * about.f_frsize } else { 0 }
}

fn versions_of_start_programs() -> String {
    run("dpkg-query", &[&["--show", "--showformat=${Version} "], &START_PROGRAMS[..]].concat(), 20).unwrap_or_default()
}

fn grub_for_uefi(efi: &Value) -> Option<Vec<String>> {
    let folder = efi["folder"].as_str().filter(|folder| ["debian", "universal-os"].contains(folder))?;
    let signed = if efi["signed"] == true { "--uefi-secure-boot" } else { "--no-uefi-secure-boot" };
    let mut args = ["--target=x86_64-efi", "--efi-directory=/boot/efi", "--no-nvram", signed].map(str::to_owned).to_vec();
    args.push(format!("--bootloader-id={folder}"));
    if efi["fallback"] == true {
        args.push("--force-extra-removable".into());
    }
    Some(args)
}

/// Copies new versions of the start programs to the places where the firmware looks for them.
pub fn refresh_start_programs(facts: &Facts) -> Answer<()> {
    if let Some(args) = grub_for_uefi(&facts.efi) {
        run("grub-install", &args.iter().map(String::as_str).collect::<Vec<_>>(), 300)?;
    }
    if Path::new("/boot/grub/i386-pc").exists() {
        let boot = mount_fact("/boot", "SOURCE")?;
        let disk = run("lsblk", &["--noheadings", "--nodeps", "--paths", "--output", "PKNAME", &boot], 20)?;
        // Its package brings the greetings back. A line of text at the start is no reason to stop.
        let _ = run("/usr/libexec/universal-os/quiet-start", &[], 20);
        run("grub-install", &["--target=i386-pc", disk.trim()], 300)?;
    }
    Ok(())
}

/// Puts the version of now aside, for the start menu and for "back". Returns its name.
pub fn keep_now() -> Answer<String> {
    let keep = || -> Answer<String> {
        let top = Top::open()?;
        let version = Version { name: name_of_now()?, kernel: newest_kernel(Path::new("/"))? };
        version.keep_start(Path::new(BOOT)).map_err(|error| error.to_string())?;
        top.copy("@", &format!("@snapshots/{}", version.name))?;
        let mut all = versions();
        all.push(version.clone());
        top.thin_out(all)?;
        Ok(version.name)
    };
    keep().map_err(|reason| format!("The current version could not be kept ({reason})"))
}

/// How many packages were updated, and what was left out.
fn update(facts: &Facts) -> Answer<(usize, Option<String>)> {
    if on_old_version() {
        return Err("An older version of the system is running. Restart, or return to it permanently".into());
    }
    note(json!({ "step": "check", "error": null, "undone": null, "held": null }));
    let earlier = trial::pending();
    let configure = ["DEBIAN_FRONTEND=noninteractive", "dpkg", "--force-confdef", "--force-confold", "--configure", "-a"];
    run("env", &configure, HOUR).map_err(|reason| format!("An earlier update cannot be finished ({reason})"))?;
    browsers::tidy();
    packages::tidy();
    let all = Server::all();
    let answered: Vec<Server> = all.iter().copied().filter(|&server| look(server)).collect();
    let attempts = attempts(&answered);
    if attempts.is_empty() {
        return Err("The servers with the updates could not be reached".into());
    }
    note(json!({ "checked": now() }));
    base::look_for_offer();
    let mut ready = Err(String::new());
    for from in attempts {
        let options = options(&from)?;
        match download(&options) {
            Ok(waiting) => {
                ready = Ok((waiting, from, options));
                break;
            }
            Err(reason) => {
                eprintln!("{from:?}: {reason}");
                ready = Err(reason);
            }
        }
    }
    let (waiting, from, options) = ready?;
    let missed = missed(&all, &from);
    if waiting == 0 {
        // The step before may have finished what a power cut left.
        if let Some(before) = earlier.filter(|notes| notes["update"] == "unfinished").as_ref().and_then(|notes| notes["before"].as_str()) {
            trial::end_update(before)?;
        }
        return Ok((0, missed));
    }

    // From here on, turning off the computer waits until the update is done.
    unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
    note(json!({ "step": "install" }));
    let start_programs = versions_of_start_programs();
    // Old kernels go first, so the snapshot does not keep them.
    if let Err(reason) = apt(&[], &["autoremove"], HOUR) {
        eprintln!("Old packages were not removed: {reason}");
    }
    let way = way();
    let before = trial::keep_before()?;
    trial::begin_update(&before)?;
    let packages = || fs::read(PACKAGES).unwrap_or_default();
    let was = packages();

    // The desktop runs with old programs from the first changed file on.
    note(json!({ "boot": boot_id() }));
    let upgrade = || apt_with_progress(&options, way, "install", 4 * HOUR);
    let result = upgrade().or_else(|reason| {
        eprintln!("The update stopped ({reason}), and goes on");
        let _ = run("env", &configure, HOUR);
        if let Err(reason) = apt(&options, &["--fix-broken", "install"], HOUR) {
            eprintln!("Broken packages were not repaired: {reason}");
        }
        upgrade()
    });
    if let Err(reason) = result {
        if packages() == was {
            trial::forget_update(earlier);
            note(json!({ "boot": null }));
            return Err(format!("The update could not be installed ({reason}). Nothing was changed"));
        }
        // The menu already knows it: see trial.rs.
        return Err(format!("The update could not be finished ({reason}). After a restart, the previous version runs again"));
    }
    if versions_of_start_programs() != start_programs {
        refresh_start_programs(facts).map_err(|reason| format!("The start programs were not updated ({reason})"))?;
    }
    run("update-grub", &[], 300).map_err(|reason| format!("The start menu was not updated ({reason})"))?;
    if way == ["dist-upgrade"] {
        base::keep_for_weeks(&before);
    }
    trial::end_update(&before)?;
    if way != ["dist-upgrade"] {
        // The release that is here now may be the one that is ready for the next base.
        base::look_for_offer();
    }
    let _ = apt(&[], &["clean"], 300);
    Ok((waiting, missed))
}

/// A new base in the history, written by the start that only upgrades.
pub fn remember_base(number: Option<u32>, count: usize) {
    let version = own_version();
    let history = remember(&read_state(), "base", json!({ "base": number, "count": count, "from": version, "version": version }));
    note(json!({ "history": history, "installed": now(), "found": null, "missed": null }));
}

/// The whole work of the update service.
pub fn run_update(facts: &Facts) -> bool {
    if base::is_waiting() {
        println!("No update now: the next start upgrades the whole base");
        return true;
    }
    let state = read_state();
    let is_half = trial::pending().is_some_and(|notes| notes["update"] == "unfinished") && !on_old_version();
    let plan = if is_half { Plan::Go } else { when::plan_now(&state) };
    note(json!({ "asked": null, "held": if let Plan::Hold(why) = plan { why.into() } else { Value::Null } }));
    match plan {
        Plan::Go => {}
        Plan::Look => return look_only(),
        Plan::Hold(why) => {
            println!("No update now: {why}");
            if why != "wait" {
                when::try_again_soon();
            }
            return true;
        }
    }
    let _one = alone();
    let from = own_version();
    let result = update(facts);
    when::forget_progress();
    note(json!({ "step": null }));
    let state = read_state();
    match result {
        Ok((count, missed)) => {
            println!("{count} packages were updated");
            if count > 0 {
                let history = remember(&state, "update", json!({ "count": count, "from": from, "version": own_version() }));
                note(json!({ "installed": now(), "count": count, "history": history, "found": null }));
            }
            note(json!({ "missed": missed, "wait": null, "why": null }));
            true
        }
        Err(reason) => {
            eprintln!("{reason}");
            note(json!({ "error": reason, "missed": null, "history": remember(&state, "failed", json!({ "text": reason })) }));
            false
        }
    }
}

/// The same update once more, while the system is being installed: see updates.rs of the installer.
/// Its first start is a trial too, and the version without the updates is there to go back to.
pub fn run_first(facts: &Facts) -> bool {
    when::ALOUD.store(true, Ordering::Relaxed);
    note(json!({ "asked": now() }));
    if when::plan_now(&read_state()) != Plan::Go {
        return false;
    }
    let result = {
        let _one = alone();
        update(facts)
    };
    note(json!({ "asked": null, "step": null }));
    match result {
        Ok((count, missed)) => {
            if count > 0 {
                // Nobody has used the version from before, so there is no news to tell.
                let version = own_version();
                let history = remember(&read_state(), "update", json!({ "count": count, "from": version, "version": version }));
                note(json!({ "installed": now(), "count": count, "history": history, "found": null }));
            }
            note(json!({ "missed": missed }));
            let drivers = crate::repair::run_automatic(true);
            println!("result {}", if count > 0 || drivers { "new" } else { "none" });
            true
        }
        Err(reason) => {
            eprintln!("{reason}");
            // The usual timer tries it again. This is no failure that the user has to know.
            note(json!({ "error": null }));
            false
        }
    }
}

/// Updates do not come by themselves here, but the user hears about them.
fn look_only() -> bool {
    if on_old_version() {
        return true;
    }
    let _one = alone();
    note(json!({ "step": "check", "error": null }));
    let answered: Vec<Server> = Server::all().into_iter().filter(|&server| look(server)).collect();
    let found = if answered.is_empty() {
        Err("The servers with the updates could not be reached".into())
    } else {
        note(json!({ "checked": now(), "missed": missed(&Server::all(), &answered) }));
        base::look_for_offer();
        options(&answered).and_then(|options| find(&options))
    };
    note(json!({ "step": null }));
    match found {
        Ok(found) => note(json!({ "found": if found["count"] == 0 { Value::Null } else { found } })),
        Err(reason) => note(json!({ "error": reason })),
    }
    true
}

/// Written by the version from before, after the menu had to start it.
pub fn undone(reason: &str, wait: bool) {
    let state = read_state();
    let (until, why) = if wait { (json!(now() + WAIT), json!("failed")) } else { (Value::Null, Value::Null) };
    note(json!({
        "undone": { "time": now(), "text": reason }, "history": remember(&state, "undone", json!({ "text": reason })),
        "wait": until, "why": why, "boot": null, "step": null, "error": null, "found": null,
    }));
}

/* ---------- Back ---------- */

/// The line of a user in /etc/shadow.
fn line_of<'a>(shadow: &'a str, user: &str) -> Option<&'a str> {
    shadow.lines().find(|line| line.split(':').next() == Some(user))
}

/// The same file with the line of one user from another one. Everybody else stays as they were.
fn with_line_of(old: &str, new: &str, user: &str) -> Option<String> {
    let line = line_of(new, user)?;
    line_of(old, user)?;
    Some(old.lines().map(|other| if other.split(':').next() == Some(user) { line } else { other }).fold(
        String::new(),
        |text, line| text + line + "\n",
    ))
}

/// Puts the password of now into one older version. A new file takes the place of the old one in
/// one step, so a power cut cannot leave half of it.
fn give_password(file: &Path, new: &str, user: &str) -> Answer<()> {
    let old = fs::read_to_string(file).map_err(|error| error.to_string())?;
    // An account that came later. "back" brings it along.
    let Some(text) = with_line_of(&old, new, user) else { return Ok(()) };
    put_in_place(file, &text)
}

/// Replaces a list of accounts. The new one has the same owner and rights.
fn put_in_place(file: &Path, text: &str) -> Answer<()> {
    let say = |error: std::io::Error| error.to_string();
    let about = fs::symlink_metadata(file).map_err(say)?;
    let draft = file.with_extension("uos");
    let _ = fs::remove_file(&draft);
    let mut out = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&draft).map_err(say)?;
    out.write_all(text.as_bytes()).and_then(|()| out.sync_all()).map_err(say)?;
    std::os::unix::fs::fchown(&out, Some(about.uid()), Some(about.gid())).map_err(say)?;
    out.set_permissions(about.permissions()).map_err(say)?;
    fs::rename(&draft, file).map_err(say)
}

/// Every version in the start menu takes the password of now, and none the one from before.
pub fn carry_password(user: &str) -> Answer<()> {
    let new = fs::read_to_string("/etc/shadow").map_err(|error| error.to_string())?;
    let top = Top::open()?;
    let folders = match fs::read_dir(top.path("@snapshots")) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        folders => folders.map_err(|error| error.to_string())?,
    };
    let mut result = Ok(());
    // Also the ones that the menu does not list any more.
    for folder in folders.flatten().map(|entry| entry.path()).chain([top.folder.join("@")]) {
        let file = folder.join("etc/shadow");
        if file.exists() {
            result = give_password(&file, &new, user).and(result);
        }
    }
    result
}

/// Writes the start menu with the eyes of another version of the system.
fn update_menu_in(top: &Top) -> Answer<()> {
    let root = top.folder.with_file_name("next");
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    let root = root.to_string_lossy().into_owned();
    run("mount", &["-t", "btrfs", "-o", "noatime,subvol=@", &top.device, &root], 60)?;
    let write = || -> Answer<()> {
        for place in ["/dev", "/proc", "/sys", "/boot"] {
            run("mount", &["--rbind", "--make-rslave", place, &format!("{root}{place}")], 60)?;
        }
        run("chroot", &[&root, "update-grub"], 300).map(drop)
    };
    let result = write();
    if run("umount", &["--recursive", &root], 60).is_err() {
        let _ = run("umount", &["--recursive", "--lazy", &root], 60);
    }
    result
}

const RUNNING: &str = "An update is running. Wait until it is finished";

/// Makes a version from before an update the normal one again. The one of now is kept too, so
/// this can be taken back in the same way. It counts from the next start on.
pub fn back(name: &str) -> Answer<()> {
    if is_unit_running(crate::repair::UNIT) {
        return Err("Drivers are being installed. Wait until this is finished".into());
    }
    if is_running() {
        return Err(RUNNING.into());
    }
    // An update that begins by itself now would put half of itself into each of the two versions. It
    // waits, and then sees that an older version runs.
    let _one = locked(CHANGES, libc::LOCK_EX | libc::LOCK_NB).ok_or("The system is currently being changed. Try again when this is finished")?;
    back_to(name, true)
}

/// With `wait`, the updates after this version do not come by themselves for some days.
pub fn back_to(name: &str, wait: bool) -> Answer<()> {
    if is_running() {
        return Err(RUNNING.into());
    }
    let mut all = versions();
    let Some(older) = all.iter().find(|version| version.name == name).cloned() else {
        return Err("This version no longer exists".into());
    };
    let boot = Path::new(BOOT);
    let top = Top::open()?;
    top.delete("@next")?;
    top.copy(&format!("@snapshots/{name}"), "@next")?;
    carry::carry(Path::new("/"), &top.folder.join("@next")).map_err(|reason| format!("The current settings could not be transferred ({reason})"))?;
    let state = top.folder.join("@next").join(STATE.trim_start_matches('/'));
    let until = wait.then(|| now() + WAIT);
    let here = read_state();
    note_in(&state, json!({
        "wait": until, "why": wait.then_some("back"), "error": null, "missed": null, "held": null, "found": null, "undone": null,
        "step": null, "boot": null, "automatic": here["automatic"], "metered": here["metered"],
        "history": remember(&here, "back", json!({ "to": name })),
    }))
    .map_err(|error| error.to_string())?;
    let now = Version { name: name_of_now()?, kernel: newest_kernel(&top.folder.join("@"))? };
    let kept = format!("@snapshots/{}", now.name);
    let before = all.clone();
    let forget = || {
        let _ = write_versions(&before);
        let _ = top.delete(&kept);
        let _ = fs::remove_dir_all(now.start_folder(boot));
        let _ = run("update-grub", &[], 300);
    };
    // The start menu offers a copy of now before anything else changes. The power can go before the
    // menu fits to what is started without a choice.
    all.push(now.clone());
    let keep = || -> Answer<()> {
        now.keep_start(boot).map_err(|error| error.to_string())?;
        top.copy("@", &kept)?;
        write_versions(&all)?;
        run("update-grub", &[], 300)?;
        unsafe { libc::sync() };
        Ok(())
    };
    if let Err(reason) = keep() {
        forget();
        return Err(format!("The current version could not be kept ({reason})"));
    }
    top.exchange("@next", "@")?;
    let changed = older.use_start(boot).map_err(|error| error.to_string()).and_then(|()| update_menu_in(&top));
    if let Err(reason) = changed {
        top.exchange("@next", "@")?;
        now.use_start(boot).map_err(|error| error.to_string())?;
        forget();
        let _ = top.delete("@next");
        return Err(format!("The start menu could not be changed ({reason}). Everything is as before"));
    }
    // What was "@" until now is called "@next". It runs, and it takes the place of its copy.
    top.exchange("@next", &kept)?;
    if let Err(reason) = top.delete("@next") {
        eprintln!("A copy of this version was not deleted: {reason}");
    }
    top.thin_out(all)?;
    update_menu_in(&top)?;
    note(json!({ "boot": boot_id() }));
    carry::watch();
    eprintln!("The version {name} is the normal one from the next start on");
    Ok(())
}

/// The version that runs is an older one, and what was "@" is no good: half an update, or one that
/// does not start. The one that runs takes its name without a restart, so nothing of what is done
/// in it gets lost. At each step, both names that the menu can start lead to something whole.
/// `end` tells the menu to start "@" again.
pub fn stay_on(top: &Top, name: &str, end: fn()) -> Answer<()> {
    let mut all = versions();
    let at = all.iter().position(|version| version.name == name).ok_or("This version no longer exists")?;
    let version = all.remove(at);
    let here = format!("@snapshots/{name}");
    let menu = || run("update-grub", &[], 300);
    version.use_start(Path::new(BOOT)).map_err(|error| error.to_string())?;
    top.delete("@next")?;
    top.copy(&here, "@next")?;
    top.exchange("@next", "@")?;
    menu()?;
    unsafe { libc::sync() };
    end();
    top.exchange(&here, "@")?;
    write_versions(&all)?;
    menu()?;
    // Now nothing leads to them any more.
    for name in ["@next", &here] {
        if let Err(reason) = top.delete(name) {
            eprintln!("{name} was not deleted: {reason}");
        }
    }
    let _ = fs::remove_dir_all(version.start_folder(Path::new(BOOT)));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_updates_are_counted() {
        let text = "NOTE: This is only a simulation!\nInst brave-browser [1] (2 x)\nInst libc6 [1] (2 x)\nConf libc6 (2 x)\n";
        assert_eq!(count(text), 2);
        assert_eq!(count("0 upgraded, 0 newly installed\n"), 0);
    }

    #[test]
    fn two_notes_at_once_are_both_kept() {
        let folder = std::env::temp_dir().join(format!("uos-notes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let file = folder.join("update.json");
        std::thread::scope(|scope| {
            for one in 0..8 {
                let file = &file;
                scope.spawn(move || (0..20).for_each(|two| note_in(file, json!({ (format!("{one}-{two}")): true })).unwrap()));
            }
        });
        assert_eq!(read_state_in(&file).as_object().unwrap().len(), 160);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn older_versions_take_the_new_password() {
        let old = "root:!:1::\nmona:$old$:1:0:99999\nmonarch:$other$:1::\n";
        let new = "root:x:2::\nnews:!:2::\nmona:$new$:2:0:99999\n";
        let text = with_line_of(old, new, "mona").unwrap();
        assert_eq!(text, "root:!:1::\nmona:$new$:2:0:99999\nmonarch:$other$:1::\n");
        assert_eq!(with_line_of(old, new, "monarch"), None);
        assert_eq!(with_line_of("root:!::\n", new, "mona"), None);

        let folder = std::env::temp_dir().join(format!("uos-shadow-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("shadow");
        fs::write(&file, old).unwrap();
        fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o640)).unwrap();
        give_password(&file, new, "mona").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o640);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn one_server_does_not_stop_the_updates_of_the_others() {
        use Server::{Brave, Debian, Ours};
        let all = [Debian, Ours, Brave];
        let ways: [&[Server]; 7] = [&all, &[Debian, Ours], &[Debian, Brave], &[Ours, Brave], &[Debian], &[Ours], &[Brave]];
        assert_eq!(attempts(&all), ways);
        assert_eq!(attempts(&[Debian; 8]).len(), 1 + 8 + 28 + 8);
        assert_eq!(attempts(&[Ours]), [[Ours]]);
        assert!(attempts(&[]).is_empty());
        assert_eq!(missed(&all, &all), None);
        // An image without keys does not miss a server that it does not have.
        assert_eq!(missed(&[Debian, Brave], &[Debian, Brave]), None);
        assert!(missed(&all, &[Debian, Brave]).unwrap().starts_with("Universal OS itself could not be updated"));
        let two = missed(&all, &[Ours]).unwrap();
        assert!(two.starts_with("The parts from Debian could not") && two.contains(". Brave could not be updated"));
    }

    #[test]
    fn the_version_before_a_new_base_outlives_the_others() {
        let all = |names: &str| names.split(' ').map(|name| Version { name: name.into(), kernel: "6".into() }).collect::<Vec<_>>();
        let names = |all: Vec<Version>| all.into_iter().map(|version| version.name).collect::<Vec<_>>().join(" ");
        let (old, stay) = divided(all("a b c d e"), Some("a"));
        assert_eq!((names(old).as_str(), names(stay).as_str()), ("b", "a c d e"));
        let (old, stay) = divided(all("a b c d e"), None);
        assert_eq!((names(old).as_str(), names(stay).as_str()), ("a b", "c d e"));
        assert!(divided(all("a b c"), Some("gone")).0.is_empty());
    }

    #[test]
    fn updates_wait_after_going_back() {
        let file = std::env::temp_dir().join(format!("uos-state-{}/update.json", std::process::id()));
        note_in(&file, json!({ "checked": 5 })).unwrap();
        note_in(&file, json!({ "wait": 1000 + WAIT })).unwrap();
        let state = read_state_in(&file);
        assert_eq!(state["checked"], 5);
        assert_eq!(waits(&state, 1000), Some(1000 + WAIT));
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn the_history_does_not_grow_for_ever() {
        let mut state = json!({});
        for count in 0..50 {
            state["history"] = remember(&state, "update", json!({ "count": count }));
        }
        let all = state["history"].as_array().unwrap();
        assert_eq!((all.len(), &all[0]["count"], &all[39]["count"]), (REMEMBERED, &json!(10), &json!(49)));
        assert_eq!(all[39]["what"], "update");
    }

    #[test]
    fn older_versions_keep_their_start_files() {
        let boot = std::env::temp_dir().join(format!("uos-boot-{}", std::process::id()));
        fs::create_dir_all(&boot).unwrap();
        let write = |text: &str| {
            for file in ["vmlinuz-6.12", "initrd.img-6.12"] {
                // As dpkg and update-initramfs do it.
                fs::write(boot.join("made"), format!("{file} {text}")).unwrap();
                fs::rename(boot.join("made"), boot.join(file)).unwrap();
            }
        };
        let read = |file: &str| fs::read_to_string(boot.join(file)).unwrap();
        let version = |name: &str| Version { name: name.into(), kernel: "6.12".into() };
        write("one");
        version("a").keep_start(&boot).unwrap();
        version("a").keep_start(&boot).unwrap();
        assert_eq!(fs::metadata(boot.join("initrd.img-6.12")).unwrap().nlink(), 2);
        write("two");
        assert_eq!(read("universal-os/a/initrd.img"), "initrd.img-6.12 one");
        version("b").keep_start(&boot).unwrap();
        version("a").use_start(&boot).unwrap();
        assert_eq!(read("initrd.img-6.12"), "initrd.img-6.12 one");
        assert_eq!(read("universal-os/b/vmlinuz"), "vmlinuz-6.12 two");
        // One from before this was done keeps what is there.
        version("c").use_start(&boot).unwrap();
        assert_eq!(read("vmlinuz-6.12"), "vmlinuz-6.12 one");
        assert_eq!(fs::read_dir(&boot).unwrap().count(), 3);
        fs::remove_dir_all(boot).unwrap();
    }

    #[test]
    fn two_changes_of_the_system_never_happen_at_once() {
        let file = std::env::temp_dir().join(format!("uos-changes-{}", std::process::id()));
        let now = || locked(file.to_str().unwrap(), libc::LOCK_EX | libc::LOCK_NB);
        let one = now();
        assert!(one.is_some() && now().is_none());
        drop(one);
        // A program that another test starts at this moment holds a copy of it until it runs.
        let is_free = (0..100).any(|_| {
            let free = now().is_some();
            if !free {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            free
        });
        assert!(is_free);
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn versions_are_read_and_checked() {
        let text = "2026-12-20_10-00-00 6.12.8\n../../etc 6.12\n2026-12-23_10-00-00 6.12.9+deb13-amd64\nx y z\n-x 6\nalone\n";
        let found = parse_versions(text);
        let names: Vec<&str> = found.iter().map(|version| version.name.as_str()).collect();
        assert_eq!(names, ["2026-12-20_10-00-00", "2026-12-23_10-00-00"]);
        assert_eq!(found[1].kernel, "6.12.9+deb13-amd64");
    }

    #[test]
    fn a_version_from_a_wrong_clock_does_not_count_as_the_newest() {
        let text = "2036-01-01_00-00-00 6\n2026-12-20_10-00-00 6\n2026-12-23_12-00-00 6\n2026-12-23_09-00-00 6\n";
        let (old, stay) = divided(parse_versions(text), None);
        let names = |all: &[Version]| all.iter().map(|version| version.name.clone()).collect::<Vec<_>>();
        assert_eq!(names(&old), ["2036-01-01_00-00-00"]);
        // The last one is what a failed update goes back to.
        assert_eq!(names(&stay).last().unwrap(), "2026-12-23_09-00-00");
    }

    #[test]
    fn the_start_programs_go_where_the_installer_put_them() {
        let args = grub_for_uefi(&json!({ "folder": "debian", "signed": true, "fallback": true })).unwrap();
        assert!(args.contains(&"--uefi-secure-boot".into()) && args.contains(&"--force-extra-removable".into()));
        let args = grub_for_uefi(&json!({ "folder": "universal-os", "signed": false, "fallback": false })).unwrap();
        assert!(args.contains(&"--no-uefi-secure-boot".into()) && !args.contains(&"--force-extra-removable".into()));
        assert_eq!(grub_for_uefi(&json!({ "folder": "../x" })), None);
        assert_eq!(grub_for_uefi(&Value::Null), None);
    }
}
