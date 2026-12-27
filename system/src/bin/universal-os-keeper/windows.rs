//! The old Windows, after the installer has put this system in its place. It stays until the person
//! says yes for the last time. Only the first account can do that, because the files went to its home
//! folder.
//!
//! /var/lib/universal-os/windows/, written by the installer (swap.rs there):
//!   windows.json   which partition it is, and "state": "waiting", "erasing" or "done"
//!   move.json      what the person keeps
//!   undo/          both ends of the disk from before
//!
//! Erasing goes in small steps. "erasing" is written down first, and from then on nothing goes back.
//! What is done already is seen on the disk itself, so after a power cut the same request goes on
//! where it was. This system starts after each of them, because its own partitions are not touched.

use crate::people::Person;
use crate::run::{run, Answer};
use crate::undo::{self, Ends, To, Undo};
use crate::{account, asleep, has_windows, joined, kept, safe, Facts};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const NOTES: &str = "/var/lib/universal-os/windows";
/// Where the person and the part that moves the files can read it. Nobody can write there.
const PLACE: &str = "/run/universal-os/old-windows";
/// The content of files is compared for so long right before the end. Every name, size and time is
/// always looked at, and what can have changed since the comparison before is compared in any case.
const LAST_LOOK: Duration = Duration::from_secs(90);
/// The kernel takes the new partition as soon as nobody has the old ones open.
const KERNEL_TIME: Duration = Duration::from_secs(40);
const LINUX: &str = "0FC63DAF-8483-4772-8E79-3D69D8477DE4";
/// Only a small partition can be the one that starts Windows.
const MOST_START: u64 = 2 << 30;
const START_SCRIPT: &str = "scripts/local-premount/universal-os-joined";
const START_MENU: &str = "/etc/default/grub.d/universal-os.cfg";
const COMPARE_FIRST: &str = "Windows can only be removed after every file was compared without a problem. Compare the files first";
const HIBERNATED: &str = "Windows is in hibernation, so its newest files may not be visible here. Fast Startup has the same effect. Start Windows, hold the Shift key while you choose Shut down, and then compare the files again";
const UNCLEAN: &str = "Windows was not shut down properly, so its newest files may not be visible here. Start Windows, hold the Shift key while you choose Shut down, and then compare the files again";
const WANTS_CHECK: &str = "Windows must check its drive first, because some of its files may not be visible here. Start Windows, wait until the check is complete, hold the Shift key while you choose Shut down, and then compare the files again";
const CLOSED: &str = "The drive of Windows was closed during the comparison. Compare the files again";
const GONE: &str = "The partition of Windows is no longer on this disk";

/* ---------- What is known ---------- */

fn notes() -> PathBuf {
    NOTES.into()
}

/// Nothing when this system did not take the place of a Windows, or when that is over.
fn read_note() -> Option<Value> {
    note_in(&notes()).filter(is_open)
}

/// Also when it is over.
fn note_in(folder: &Path) -> Option<Value> {
    let note: Value = serde_json::from_str(&fs::read_to_string(folder.join("windows.json")).ok()?).ok()?;
    (note["version"] == 1).then_some(note)
}

fn is_open(note: &Value) -> bool {
    ["waiting", "erasing"].iter().any(|state| note["state"] == *state)
}

fn write_note(note: &Value) -> Answer<()> {
    safe::write(&notes().join("windows.json"), format!("{note}\n").as_bytes(), 0o644).map_err(|error| format!("The settings could not be written ({error})"))
}

fn entries(table: &Value) -> impl Iterator<Item = &Value> {
    table["partitiontable"]["partitions"].as_array().into_iter().flatten()
}

fn by_name<'a>(table: &'a Value, uuid: &Value) -> Option<&'a Value> {
    let uuid = uuid.as_str()?;
    entries(table).find(|entry| entry["uuid"].as_str().is_some_and(|other| other.eq_ignore_ascii_case(uuid)))
}

/// The partition that the installer wrote down. Its name, place and size have to be the same.
fn noted<'a>(table: &'a Value, noted: &Value) -> Option<&'a Value> {
    by_name(table, &noted["part"]).filter(|entry| entry["start"] == noted["start"] && entry["size"] == noted["size"])
}

fn number_of(node: &str) -> Option<u32> {
    node.rsplit(|letter: char| !letter.is_ascii_digit()).next()?.parse().ok()
}

fn node_of(entry: &Value) -> Answer<&str> {
    entry["node"].as_str().ok_or_else(|| GONE.into())
}

struct Disk {
    path: String,
    size: u64,
    sector: u64,
    table: Value,
}

impl Disk {
    /// Windows was on the disk that this system starts from.
    fn find() -> Answer<Self> {
        let boot = crate::update::mount_fact("/boot", "SOURCE")?;
        Self::open(run("lsblk", &["--noheadings", "--nodeps", "--paths", "--output", "PKNAME", &boot], 20)?.trim())
    }

    fn open(path: &str) -> Answer<Self> {
        let number = |what: &str| run("blockdev", &[what, path], 20)?.trim().parse::<u64>().map_err(|error| error.to_string());
        let table = table_of(path)?;
        if table["partitiontable"]["label"] != "gpt" {
            return Err(GONE.into());
        }
        Ok(Disk { path: path.into(), size: number("--getsize64")?, sector: number("--getss")?, table })
    }

    /// The first megabyte, and the second copy of the table with its end.
    fn ends(&self) -> Answer<Ends> {
        let last = self.table["partitiontable"]["lastlba"].as_u64().ok_or(GONE)?;
        let back = (self.size / self.sector).checked_sub(last + 1).filter(|back| (2..=2048).contains(back)).ok_or(GONE)?;
        undo::ends_of(&self.path, self.size, self.sector, ((1 << 20) / self.sector, back))
    }
}

fn table_of(disk: &str) -> Answer<Value> {
    serde_json::from_str(&run("sfdisk", &["--json", disk], 20)?).map_err(|error| error.to_string())
}

/// In memory, and only for this service.
fn work_folder() -> Answer<PathBuf> {
    std::env::var_os("RUNTIME_DIRECTORY").map(PathBuf::from).ok_or_else(|| "This program is started by systemd".into())
}

/// The words for the page, and what the request to erase has to name.
pub fn state(asker: &Person) -> Answer<Value> {
    let Some(note) = read_note() else { return Ok(json!({ "state": "none" })) };
    let disk = Disk::find()?;
    let is_erasing = note["state"] == "erasing";
    let Some(windows) = noted(&disk.table, &note["windows"]) else {
        return Ok(if is_erasing { json!({ "state": "erasing", "part": note["windows"]["part"], "serial": note["serial"] }) } else { json!({ "state": "none" }) });
    };
    let bytes = |entry: &Value| entry["size"].as_u64().unwrap_or(0) * disk.sector;
    let undo = Undo::load(&notes().join("undo"));
    // After going back, until the computer starts again.
    let is_leaving = undo.as_ref().is_some_and(|undo| !undo.is_switched(&disk.table));
    let state = if is_erasing { "erasing" } else if is_leaving { "leaving" } else { "waiting" };
    let (home, serial, drive) = (Path::new(&asker.home), note["serial"].as_str().unwrap_or_default(), note["drive"].as_str().unwrap_or("C"));
    let moved = kept::is_moved(home, asker.uid, serial, drive);
    let (open, count) = kept::open_items(home, asker.uid, serial, drive);
    let compare = compared();
    Ok(json!({
        "state": state, "drive": note["drive"], "part": note["windows"]["part"], "serial": note["serial"], "size": bytes(windows),
        "start": noted(&disk.table, &note["start"]).map(bytes), "moved": moved, "back": !is_erasing && undo.is_some(),
        "place": places(node_of(windows)?).contains(&PLACE.to_owned()).then_some(PLACE),
        "open": open, "openCount": count, "ready": state == "waiting" && moved && is_whole(&compare, serial), "compare": compare,
    }))
}

/* ---------- Reading it ---------- */

/// Where a partition is open on the computer, for everybody and not only for this service.
fn places(part: &str) -> Vec<String> {
    let text = run("findmnt", &["--noheadings", "--raw", "--task", "1", "--output", "TARGET", "--source", part], 20).unwrap_or_default();
    text.lines().map(|line| line.trim().replace("\\x20", " ")).filter(|line| !line.is_empty()).collect()
}

fn mount(part: &str, asker: &Person) -> Vec<String> {
    let options = format!("--options=ro,nosuid,nodev,noexec,uid={},gid={},umask=0077", asker.uid, asker.gid);
    // It belongs to a unit of its own, so it stays when this service ends.
    ["systemd-mount", "--quiet", "--collect", "--fsck=no", "--type=ntfs-3g", &options, part, PLACE].map(str::to_owned).to_vec()
}

fn windows_here(note: &Value) -> Answer<String> {
    let disk = Disk::find()?;
    noted(&disk.table, &note["windows"]).ok_or(GONE.into()).and_then(node_of).map(str::to_owned)
}

pub fn open(asker: &Person, on: bool) -> Answer<Value> {
    let part = windows_here(&read_note().ok_or(GONE)?)?;
    if !on {
        close(&part)?;
        return Ok(Value::Null);
    }
    if !places(&part).iter().any(|place| place == PLACE) {
        // A window with its files could have opened it for writing.
        close(&part)?;
        let command = mount(&part, asker);
        let args: Vec<&str> = command[1..].iter().map(String::as_str).collect();
        run(&command[0], &args, 120).map_err(|reason| format!("The drive of Windows could not be opened ({reason})"))?;
    }
    let is_there = kept::find(Path::new(PLACE), &["Windows"]).is_some() || kept::find(Path::new(PLACE), &["Users"]).is_some();
    if is_there { Ok(json!({ "place": PLACE })) } else { Err("The drive of Windows could not be opened".into()) }
}

/// Everywhere, also where a window with files has opened it.
fn close(part: &str) -> Answer<()> {
    let let_go = || drop(run("nsenter", &["--mount=/proc/1/ns/mnt", "umount", "--all-targets", part], 120));
    if is_closed_soon(|| places(part).is_empty(), let_go, Duration::from_secs(1)) {
        return Ok(());
    }
    Err("The drive of Windows is in use. Close the windows that show its files, and try again".into())
}

/// Some program often looks at a drive for a moment, for example at its free space. Nobody has to be told
/// to close something for that.
fn is_closed_soon(is_closed: impl Fn() -> bool, let_go: impl Fn(), rest: Duration) -> bool {
    for round in 0..10 {
        if is_closed() {
            return true;
        }
        if round > 0 {
            std::thread::sleep(rest);
        }
        let_go();
    }
    is_closed()
}

/* ---------- Comparing every file ---------- */

#[derive(Default)]
struct Round {
    is_running: bool,
    done: u64,
    all: u64,
    result: Value,
}

static ROUND: Mutex<Option<Round>> = Mutex::new(None);
static STOP: AtomicBool = AtomicBool::new(false);

/// This service must not end in the middle.
pub fn is_busy() -> bool {
    ROUND.lock().unwrap().as_ref().is_some_and(|round| round.is_running)
}

fn compared() -> Value {
    match &*ROUND.lock().unwrap() {
        Some(round) if round.is_running => json!({ "running": true, "done": round.done, "all": round.all }),
        Some(round) if !round.result.is_null() => round.result.clone(),
        _ => fs::read_to_string(notes().join("compared.json")).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default(),
    }
}

/// Every file that is kept was compared, and each of them was right.
fn is_whole(compare: &Value, serial: &str) -> bool {
    let is_done = compare["serial"] == serial && compare["error"].is_null() && compare["stopped"] == false && compare["running"].is_null();
    is_done && compare["files"].is_u64() && compare["files"] == compare["compared"] && compare["problems"].as_array().is_some_and(Vec::is_empty)
}

fn words(look: &kept::Look) -> Value {
    json!({ "files": look.files, "compared": look.compared, "changed": look.changed, "problems": look.problems, "seen": look.seen })
}

/// A short look does not compare everything, so it only counts for the files that were compared before.
fn is_as_before(look: &kept::Look, compare: &Value) -> bool {
    look.compared == look.files || compare["seen"] == look.seen.as_str()
}

/// Why files of Windows may be hidden here. The installer refuses the same states.
fn hidden(code: i32) -> Option<&'static str> {
    match code {
        0 => None,
        asleep::HIBERNATED => Some(HIBERNATED),
        asleep::UNCLEAN => Some(UNCLEAN),
        _ => Some(WANTS_CHECK),
    }
}

fn is_hidden(reason: &str) -> bool {
    [HIBERNATED, UNCLEAN, WANTS_CHECK].contains(&reason)
}

/// For the page, which then also has a way for a Windows that cannot start any more.
fn failed(reason: &str) -> Value {
    json!({ "error": reason, "asleep": is_hidden(reason) })
}

/// Until the next start of the computer, no Windows can have changed anything.
fn this_start() -> Value {
    fs::read_to_string("/proc/sys/kernel/random/boot_id").map_or(Value::Null, |id| id.trim().into())
}

/// The person has said that this Windows cannot start any more, and the computer did not start since.
fn is_accepted(compare: &Value, start: &Value) -> bool {
    !start.is_null() && compare["accepted"] == *start
}

/// The folder, and which opening of its drive it belongs to. The number of one that is held is not used again.
fn which(folder: &fs::File) -> std::io::Result<(u64, String)> {
    let about = fs::read_to_string(format!("/proc/self/fdinfo/{}", folder.as_raw_fd()))?;
    let opening = about.lines().find(|line| line.starts_with("mnt_id:")).unwrap_or_default().to_owned();
    Ok((folder.metadata()?.ino(), opening))
}

/// Looks at a drive that has to stay open meanwhile. An empty folder in its place would look like a drive
/// on which nothing is missing. An open folder keeps others from closing it, and it is asked before and
/// after whether it is there.
fn while_open<T>(place: &Path, is_open: impl Fn() -> bool, look: impl FnOnce() -> T) -> Answer<T> {
    let holds = fs::File::open(place).map_err(|error| format!("The drive of Windows could not be opened ({error})"))?;
    if !is_open() {
        return Err(CLOSED.into());
    }
    let found = look();
    let is_same = fs::File::open(place).and_then(|now| Ok(which(&now)? == which(&holds)?));
    if is_open() && is_same.unwrap_or(false) { Ok(found) } else { Err(CLOSED.into()) }
}

/// With `accepted`, also when Windows has not let go of its drive.
fn look(note: &Value, asker: &Person, last: Option<(u64, Instant)>, accepted: bool, tell: &mut dyn FnMut(u64, u64) -> bool) -> Answer<kept::Look> {
    let list = fs::read_to_string(notes().join("move.json")).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let list = list.filter(|list| list["version"] == 1 && list["files"].is_array()).ok_or("The list of what you keep could not be read, so Windows remains")?;
    let part = windows_here(note)?;
    if let Some(reason) = hidden(asleep::code(&part)?).filter(|_| !accepted) {
        return Err(reason.into());
    }
    open(asker, true)?;
    let is_open = || places(&part).iter().any(|place| place == PLACE);
    while_open(Path::new(PLACE), is_open, || kept::look(&list, Path::new(PLACE), Path::new(&asker.home), asker.uid, note["serial"].as_str().unwrap_or_default(), last, tell))
}

/// Compares the content of every file, however long it takes. "state" tells how far it is.
pub fn compare(asker: &Person, on: bool, accepted: bool) -> Answer<()> {
    if !on {
        STOP.store(true, Ordering::SeqCst);
        return Ok(());
    }
    let note = read_note().filter(|note| note["state"] == "waiting").ok_or(GONE)?;
    let mut round = ROUND.lock().unwrap();
    if round.as_ref().is_some_and(|round| round.is_running) {
        return Ok(());
    }
    STOP.store(false, Ordering::SeqCst);
    *round = Some(Round { is_running: true, ..Round::default() });
    drop(round);
    let asker = asker.clone();
    std::thread::spawn(move || {
        let mut tell = |done, all| {
            if let Some(round) = &mut *ROUND.lock().unwrap() {
                (round.done, round.all) = (done, all);
            }
            !STOP.load(Ordering::SeqCst)
        };
        let looked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| look(&note, &asker, None, accepted, &mut tell))).unwrap_or_else(|_| Err("The comparison stopped unexpectedly".into()));
        let mut result = looked.map_or_else(|reason| failed(&reason), |look| words(&look));
        if accepted {
            result["accepted"] = this_start();
        }
        remember(result, &note, STOP.load(Ordering::SeqCst));
    });
    Ok(())
}

fn remember(mut result: Value, note: &Value, is_stopped: bool) {
    result["serial"] = note["serial"].clone();
    result["at"] = crate::update::now().into();
    result["stopped"] = is_stopped.into();
    let path = notes().join("compared.json");
    if safe::write(&path, result.to_string().as_bytes(), 0o600).is_err() {
        // An older answer must not come back after the next start.
        let _ = fs::remove_file(path);
    }
    *ROUND.lock().unwrap() = Some(Round { result, ..Round::default() });
}

/* ---------- The last yes ---------- */

/// Erasing was only written down: the disk was in use, or the power went right then. Windows can still
/// start and get new files, so nothing that was seen before counts, and everything is asked again.
fn is_untouched(table: &Value, note: &Value, is_whole: impl FnOnce(&str) -> bool) -> bool {
    let is_old = note["state"] == "erasing" && by_name(table, &note["new"]).is_none();
    is_old && noted(table, &note["windows"]).and_then(|entry| entry["node"].as_str()).is_some_and(is_whole)
}

/// The mark of its file system is the first thing that goes.
fn has_mark(part: &str) -> bool {
    let mut start = [0; 11];
    fs::File::open(part).and_then(|mut file| file.read_exact(&mut start)).is_ok() && start.ends_with(b"NTFS    ")
}

/// Not while Windows is being erased: before the first request, and after an error.
pub fn settle_erasing() {
    let Some(mut note) = read_note().filter(|note| note["state"] == "erasing") else { return };
    if Disk::find().is_ok_and(|disk| is_untouched(&disk.table, &note, has_mark)) {
        note["state"] = "waiting".into();
        if let Err(reason) = write_note(&note) {
            eprintln!("Windows is still there, and its note says otherwise: {reason}");
        }
    }
}

/// The room of Windows, and of the small partition right before it, as one partition.
#[derive(Debug, PartialEq)]
struct Plan {
    number: u32,
    start: u64,
    size: u64,
    uuid: String,
    /// The numbers of what goes.
    gone: Vec<u32>,
}

fn plan(table: &Value, note: &Value, sector: u64) -> Answer<Plan> {
    let read = |entry: &Value| Some((number_of(entry["node"].as_str()?)?, entry["start"].as_u64()?, entry["size"].as_u64()?));
    let (number, mut start, mut size) = noted(table, &note["windows"]).and_then(read).ok_or(GONE)?;
    let uuid = note["new"].as_str().ok_or(GONE)?.to_owned();
    let mut gone = vec![number];
    if let Some((other, first, length)) = noted(table, &note["start"]).and_then(read) {
        // With a gap in between, something that nobody knows could be there.
        if first + length == start && length * sector <= MOST_START {
            gone.push(other);
            (start, size) = (first, size + length);
        }
    }
    Ok(Plan { number, start, size, uuid, gone })
}

/// The new table for sfdisk. All other lines go on as they are, with their names and marks.
fn script(dump: &str, plan: &Plan) -> String {
    let mut lines = Vec::new();
    for line in dump.lines() {
        let device = line.split_once(" : ").map(|(device, _)| device.trim_end());
        match device.and_then(number_of) {
            Some(number) if number == plan.number => {
                let (start, size, uuid) = (plan.start, plan.size, &plan.uuid);
                lines.push(format!("{} : start={start}, size={size}, type={LINUX}, uuid={uuid}, name=\"Universal OS\"", device.unwrap_or_default()));
            }
            Some(number) if plan.gone.contains(&number) => {}
            _ => lines.push(line.to_owned()),
        }
    }
    lines.join("\n") + "\n"
}

/// The new table has exactly what was planned, and everything else is where it was.
fn is_right(before: &Value, after: &Value, plan: &Plan) -> bool {
    let read = |table: &Value| -> Vec<Value> {
        let numbered = entries(table).map(|entry| {
            let mut entry = entry.clone();
            entry["node"] = entry["node"].as_str().and_then(number_of).into();
            entry
        });
        numbered.collect()
    };
    let (before, after) = (read(before), read(after));
    let others = |all: &[Value]| -> Vec<Value> { all.iter().filter(|entry| !plan.gone.iter().any(|number| entry["node"] == *number)).cloned().collect() };
    let new: Vec<&Value> = after.iter().filter(|entry| plan.gone.iter().any(|number| entry["node"] == *number)).collect();
    let is_new = |entry: &Value| entry["node"] == plan.number && entry["start"] == plan.start && entry["size"] == plan.size && entry["uuid"].as_str().is_some_and(|uuid| uuid.eq_ignore_ascii_case(&plan.uuid));
    others(&before) == others(&after) && new.len() == 1 && is_new(new[0])
}

/// Two Windows of one computer start from the same small partition. It only goes with the last one, so it
/// also stays when nobody can say now whether there is another one.
fn start_that_goes(start: &Value, another: &Answer<bool>) -> Value {
    if *another == Ok(false) { start.clone() } else { Value::Null }
}

/// The request names what the person has seen on the page.
fn is_meant(request: &Value, now: &Value) -> bool {
    let same = |key: &str| !now[key].is_null() && request[key] == now[key];
    same("part") && same("serial") && (now["state"] == "erasing" || same("size"))
}

/// Looks one last time, and then erases Windows. The answer says what it has seen. With "problems",
/// nothing was changed.
pub fn erase(facts: &Facts, asker: &Person, request: &Value) -> Answer<Value> {
    account::verify(asker, request["password"].as_str().unwrap_or_default())?;
    let (mut note, now) = (read_note().ok_or(GONE)?, state(asker)?);
    if !is_meant(request, &now) {
        return Err("The partition of Windows is not the one that was shown. Open this page again".into());
    }
    if is_busy() {
        return Err("The files are still being compared".into());
    }
    let mut seen = json!({});
    match now["state"].as_str() {
        Some("waiting") => {
            if now["ready"] != true {
                return Err(COMPARE_FIRST.into());
            }
            // Everything that can fail comes before the first change.
            start_image_knows_it(facts)?;
            let last = (compared()["at"].as_u64().unwrap_or_default(), Instant::now() + LAST_LOOK);
            let accepted = is_accepted(&compared(), &this_start());
            let look = look(&note, asker, Some(last), accepted, &mut |_, _| true).inspect_err(|reason| {
                if is_hidden(reason) {
                    remember(failed(reason), &note, false);
                }
            })?;
            seen = words(&look);
            if !look.problems.is_empty() {
                // What was compared before is not true any more.
                remember(seen.clone(), &note, false);
                seen["erased"] = false.into();
                return Ok(seen);
            }
            if !is_as_before(&look, &compared()) {
                remember(seen, &note, false);
                return Err(COMPARE_FIRST.into());
            }
            let disk = Disk::find()?;
            note["new"] = run("cat", &["/proc/sys/kernel/random/uuid"], 5)?.trim().to_uppercase().into();
            let own = windows_here(&note)?;
            // It is written down, so a removal that is continued after a power cut decides the same.
            note["start"] = start_that_goes(&note["start"], &another_windows(Some(&own)));
            plan(&disk.table, &note, disk.sector)?;
            close(&own)?;
            note["state"] = "erasing".into();
            write_note(&note)?;
        }
        Some("erasing") => {}
        _ => return Err("The computer goes back to Windows at its next start".into()),
    }
    let key = || facts.luks.is_some().then(|| joined::key("/dev/mapper/system")).transpose();
    let finished = key().and_then(|key| finish(&Disk::find()?, &note, "/", key.as_deref(), &work_folder()?));
    if finished.is_err() {
        settle_erasing();
    }
    finished?;
    note["state"] = "done".into();
    write_note(&note)?;
    for name in ["undo", "compared.json"] {
        let path = notes().join(name);
        let _ = if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) };
    }
    if let Err(reason) = hide_menu() {
        eprintln!("The start menu still waits for a choice: {reason}");
    }
    settle_clock();
    seen["erased"] = true.into();
    Ok(seen)
}

/// Windows keeps the clock of the board in local time, so this system did the same until now. Without
/// a Windows it runs in UTC. It is noted when this is decided, and until then every start of this
/// service tries again. The removal is complete without it.
pub fn settle_clock() {
    let _one = CLOCK.lock().unwrap();
    let Some(mut note) = note_in(&notes()).filter(waits_for_clock) else { return };
    let settled = another_windows(None).and_then(|is_there| {
        note["clock"] = if is_there { "local" } else { "utc" }.into();
        if !is_there {
            run("timedatectl", &["--no-ask-password", "set-local-rtc", "0"], 60)?;
        }
        write_note(&note)
    });
    if let Err(reason) = settled {
        eprintln!("The clock of the board still runs as for Windows: {reason}");
    }
}

static CLOCK: Mutex<()> = Mutex::new(());

fn waits_for_clock(note: &Value) -> bool {
    note["state"] == "done" && note["clock"].is_null()
}

/// Two names of one partition count as one.
fn is_node(part: &str, own: Option<&str>) -> bool {
    let real = |node: &str| fs::canonicalize(node).unwrap_or_else(|_| node.into());
    own.is_some_and(|own| real(own) == real(part))
}

/// Whether any disk of this computer still has a Windows, besides the partition `own`. An error when
/// that cannot be seen now.
fn another_windows(own: Option<&str>) -> Answer<bool> {
    let list = run("lsblk", &["--json", "--tree", "--output", "NAME,KNAME,PATH,TYPE,RM,HOTPLUG,TRAN,FSTYPE"], 20)?;
    let list: Value = serde_json::from_str(&list).map_err(|error| error.to_string())?;
    let folder = work_folder()?;
    is_any(has_windows::partitions(&list).iter().filter(|(part, _)| !is_node(part, own)).map(|(part, format)| (part.as_str(), has_windows::holds(part, format, &folder))))
}

fn is_any<'a>(parts: impl Iterator<Item = (&'a str, Option<bool>)>) -> Answer<bool> {
    let mut unclear = None;
    for (part, answer) in parts {
        match answer {
            Some(true) => return Ok(true),
            Some(false) => {}
            None => unclear = Some(part),
        }
    }
    unclear.map_or(Ok(false), |part| Err(format!("{part} could not be read")))
}

/// On an encrypted disk, the start of the computer has to open the new part too.
fn start_image_knows_it(facts: &Facts) -> Answer<()> {
    if facts.luks.is_none() {
        return Ok(());
    }
    joined::key("/dev/mapper/system")?;
    let images = || -> Answer<Vec<PathBuf>> {
        let all: Result<Vec<_>, _> = fs::read_dir("/boot").and_then(|all| all.map(|entry| Ok(entry?.path())).collect());
        let mut all = all.map_err(|error| error.to_string())?;
        all.retain(|path| path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("initrd.img-")));
        Ok(all)
    };
    let knows = |image: &PathBuf| run("lsinitramfs", &[&image.to_string_lossy()], 120).is_ok_and(|list| list.lines().any(|line| line.ends_with(START_SCRIPT)));
    if !images()?.iter().all(knows) {
        run("update-initramfs", &["-u", "-k", "all"], 1800)?;
    }
    let all = images()?;
    if !all.is_empty() && all.iter().all(knows) { Ok(()) } else { Err("The start of the computer could not be prepared for this, so Windows remains".into()) }
}

/// Nobody else may use it. The kernel says so when it is open anywhere.
fn is_free(part: &str) -> Answer<()> {
    let open = OpenOptions::new().read(true).custom_flags(libc::O_EXCL | libc::O_CLOEXEC).open(part);
    open.map(drop).map_err(|error| format!("The partition of Windows is in use ({error})"))
}

fn sysfs(node: &str, what: &str) -> Option<u64> {
    let name = Path::new(node).file_name()?;
    fs::read_to_string(Path::new("/sys/class/block").join(name).join(what)).ok()?.trim().parse().ok()
}

/// The kernel learns about one partition. The others are in use, so it does not read them all again.
fn tell_kernel(disk: &Disk, plan: &Plan, node: &str) -> Answer<()> {
    let units = disk.sector / 512;
    let is_known = || sysfs(node, "start") == Some(plan.start * units) && sysfs(node, "size") == Some(plan.size * units);
    let settle = || drop(run("udevadm", &["settle", "--timeout=20"], 30));
    let until = Instant::now() + KERNEL_TIME;
    // Others look at a disk that was written to, and what they have open cannot go for that moment.
    let mut reason = String::new();
    while !is_known() && Instant::now() < until {
        settle();
        for number in &plan.gone {
            // After a new start, some of them are not there any more.
            let _ = run("partx", &["--delete", "--nr", &number.to_string(), &disk.path], 30);
        }
        match run("partx", &["--add", "--nr", &plan.number.to_string(), &disk.path], 30) {
            Ok(_) => break,
            Err(why) => reason = why,
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    settle();
    if is_known() {
        return Ok(());
    }
    eprintln!("The kernel does not know the new partition: {reason}");
    Err("The new partition is not available yet. Restart the computer, and then continue here".into())
}

/// The devices that a btrfs lies on, from "btrfs filesystem show --raw".
fn devices_in(text: &str) -> Vec<&str> {
    text.lines().filter(|line| line.trim_start().starts_with("devid")).filter_map(|line| line.split_once(" path ")).map(|(_, path)| path.trim()).collect()
}

fn is_joined(place: &str, device: &str) -> Answer<bool> {
    let real = |path: &str| fs::canonicalize(path).ok();
    let text = run("btrfs", &["filesystem", "show", "--raw", place], 60)?;
    Ok(real(device).is_some_and(|device| devices_in(&text).iter().any(|other| real(other).as_ref() == Some(&device))))
}

/// Windows itself first, as in the plan. Without its small partition it could not start, and after a power
/// cut the installer would still offer to go back to it.
fn nodes_of<'a>(table: &'a Value, gone: &[u32]) -> Vec<&'a str> {
    let node = |number: &u32| entries(table).filter_map(|entry| entry["node"].as_str()).find(|node| number_of(node) == Some(*number));
    gone.iter().filter_map(node).collect()
}

/// Everything from the first change on. Called again, it goes on where it was. `system` is where the
/// file system is open that gets the room.
fn finish(disk: &Disk, note: &Value, system: &str, key: Option<&str>, folder: &Path) -> Answer<()> {
    let plan = match by_name(&disk.table, &note["new"]) {
        Some(entry) => {
            let read = |key: &str| entry[key].as_u64().ok_or(GONE);
            let number = number_of(node_of(entry)?).ok_or(GONE)?;
            Plan { number, start: read("start")?, size: read("size")?, uuid: note["new"].as_str().unwrap_or_default().into(), gone: vec![number] }
        }
        None => {
            let plan = plan(&disk.table, note, disk.sector)?;
            let nodes = nodes_of(&disk.table, &plan.gone);
            for node in &nodes {
                close(node)?;
                // After a power cut the kernel can know them, and the table too, but their content is gone.
                if Path::new(node).exists() {
                    is_free(node)?;
                }
            }
            let ends = disk.ends()?;
            let dump = run("sfdisk", &["--dump", &disk.path], 20)?;
            let change = |device: &str| {
                let args = ["--quiet", "--no-reread", "--no-tell-kernel", "--wipe=never", "--wipe-partitions=never", device];
                crate::run::run_with("sfdisk", &args, Some(&script(&dump, &plan)), 60)?;
                table_of(device)
            };
            let (table, new) = undo::on_paper(&ends, folder, change)?;
            if !is_right(&disk.table, &table, &plan) {
                return Err("The partition table did not come out as planned, so nothing was changed".into());
            }
            for node in nodes.iter().filter(|node| Path::new(node).exists()) {
                run("wipefs", &["--all", "--quiet", node], 120)?;
            }
            undo::switch(&disk.path, &ends, &new, To::Gpt)?;
            plan
        }
    };
    let entry = |table: &Value| by_name(table, &note["new"]).and_then(|entry| entry["node"].as_str().map(str::to_owned));
    let node = entry(&table_of(&disk.path)?).ok_or(GONE)?;
    tell_kernel(disk, &plan, &node)?;
    let device = match key {
        None => node,
        Some(key) => {
            let opened = format!("/dev/mapper/{}", joined::OPENED);
            if Path::new(&opened).exists() { opened } else { joined::encrypt(&node, key)? }
        }
    };
    if !is_joined(system, &device)? {
        run("btrfs", &["device", "add", "--force", &device, system], 1800).map_err(|reason| format!("The space of Windows has not been added to this system yet ({reason})"))?;
    }
    let _ = run("btrfs", &["filesystem", "sync", system], 600);
    if is_joined(system, &device)? { Ok(()) } else { Err("The space of Windows has not been added to this system yet".into()) }
}

/// Without Windows there is nothing to choose when the computer starts. Another one, on another disk, is
/// only reached from there, so the menu also stays when nobody can say now whether there is one.
fn start_menu(text: &str, another: &Answer<bool>) -> String {
    if *another != Ok(false) {
        return text.to_owned();
    }
    text.replace("GRUB_TIMEOUT_STYLE=menu\nGRUB_TIMEOUT=5\n", "GRUB_TIMEOUT_STYLE=hidden\nGRUB_TIMEOUT=1\n")
}

fn hide_menu() -> Answer<()> {
    let text = fs::read_to_string(START_MENU).map_err(|error| error.to_string())?;
    let new = start_menu(&text, &another_windows(None));
    if new != text {
        safe::write(Path::new(START_MENU), new.as_bytes(), 0o644).map_err(|error| error.to_string())?;
    }
    run("update-grub", &[], 300).map(drop)
}

/* ---------- Going back ---------- */

/// Puts the old partition table back and restarts the computer. Windows and its files are as they
/// were, and what was made in this system is gone.
pub fn back(asker: &Person, request: &Value) -> Answer<Value> {
    account::verify(asker, request["password"].as_str().unwrap_or_default())?;
    let now = state(asker)?;
    if now["state"] != "waiting" || !is_meant(request, &now) {
        return Err("It is no longer possible to go back to Windows".into());
    }
    if is_busy() {
        return Err("The files are still being compared".into());
    }
    let undo = Undo::load(&notes().join("undo")).ok_or("What is needed to go back to Windows is damaged. Nothing was changed")?;
    let disk = Disk::find()?;
    undo.fits(&disk.table, &work_folder()?)?;
    close(&windows_here(&read_note().ok_or(GONE)?)?)?;
    undo.go_back(&disk.path, disk.size)?;
    run("systemctl", &["reboot"], 60)?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> Value {
        let part = |number: u32, start: u64, size: u64, uuid: &str| json!({ "node": format!("/dev/sda{number}"), "start": start, "size": size, "type": "T", "uuid": uuid });
        json!({ "partitiontable": { "label": "gpt", "lastlba": 499_966, "partitions": [
            part(1, 2048, 2048, "S"), part(2, 4096, 100_000, "W"), part(3, 200_000, 1000, "D"), part(5, 34, 2014, "B"), part(6, 104_096, 90_000, "U"),
        ] } })
    }

    fn note() -> Value {
        json!({ "version": 1, "state": "erasing", "serial": "01D7AAAAAABBCCDD", "new": "N-1",
            "windows": { "part": "w", "start": 4096, "size": 100_000 }, "start": { "part": "S", "start": 2048, "size": 2048 } })
    }

    const DUMP: &str = "label: gpt\nunit: sectors\n\n/dev/sda1 : start=2048, size=2048, type=T, uuid=S\n/dev/sda2 : start=4096, size=100000, type=T, uuid=W\n\
        /dev/sda3 : start=200000, size=1000, type=T, uuid=D, name=\"Data\", attrs=\"GUID:63\"\n/dev/sda5 : start=34, size=2014, type=T, uuid=B\n";

    #[test]
    fn a_drive_that_is_only_looked_at_for_a_moment_is_closed() {
        let tries = std::cell::Cell::new(0);
        let let_go = || tries.set(tries.get() + 1);
        assert!(is_closed_soon(|| true, let_go, Duration::ZERO) && tries.get() == 0);
        assert!(is_closed_soon(|| tries.get() > 3, let_go, Duration::ZERO) && tries.get() == 4);
        assert!(!is_closed_soon(|| false, let_go, Duration::ZERO), "a window that stays open is told");
    }

    #[test]
    fn windows_and_its_start_become_one_partition() {
        let plan = plan(&table(), &note(), 512).unwrap();
        assert_eq!(plan, Plan { number: 2, start: 2048, size: 102_048, uuid: "N-1".into(), gone: vec![2, 1] });
        let script = script(DUMP, &plan);
        assert!(!script.contains("/dev/sda1 ") && !script.contains("uuid=W"));
        assert!(script.contains("/dev/sda2 : start=2048, size=102048, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4, uuid=N-1, name=\"Universal OS\"\n"));
        assert!(script.contains(DUMP.lines().find(|line| line.contains("uuid=D")).unwrap()), "others keep their names and marks");
    }

    #[test]
    fn what_starts_another_windows_stays() {
        for another in [Ok(true), Err("/dev/sdb1 could not be read".to_owned())] {
            let mut note = note();
            note["start"] = start_that_goes(&note["start"], &another);
            let plan = plan(&table(), &note, 512).unwrap();
            assert_eq!(plan, Plan { number: 2, start: 4096, size: 100_000, uuid: "N-1".into(), gone: vec![2] });
            assert!(script(DUMP, &plan).contains("/dev/sda1 : start=2048, size=2048, type=T, uuid=S\n"));
        }
        assert_eq!(start_that_goes(&note()["start"], &Ok(false)), note()["start"]);
        // The one that goes is no other one, also by another name.
        assert!(is_node("/dev/null", Some("/dev/../dev/null")) && !is_node("/dev/null", Some("/dev/zero")) && !is_node("/dev/null", None));
    }

    #[test]
    fn windows_is_erased_before_what_starts_it() {
        assert_eq!(nodes_of(&table(), &plan(&table(), &note(), 512).unwrap().gone), ["/dev/sda2", "/dev/sda1"]);
    }

    #[test]
    fn a_windows_that_was_not_touched_yet_is_asked_about_again() {
        let folder = std::env::temp_dir().join(format!("uos-mark-{}", std::process::id()));
        fs::write(&folder, b"\xebR\x90NTFS    \0\x02").unwrap();
        let part = folder.to_string_lossy().into_owned();
        assert!(has_mark(&part));
        assert!(is_untouched(&table(), &note(), |node| node == "/dev/sda2" && has_mark(&part)));
        // What wipefs leaves, and nothing at all.
        for start in [&b"\xebR\x90\0\0\0\0\0\0\0\0\0\x02"[..], b"\xebR"] {
            fs::write(&folder, start).unwrap();
            assert!(!is_untouched(&table(), &note(), |_| has_mark(&part)));
        }
        fs::remove_file(&folder).unwrap();
        assert!(!has_mark(&part));
        // The new partition is there, or the old one is not, or erasing was never written down.
        for (at, to) in [("new", json!("d")), ("windows", Value::Null), ("state", "waiting".into()), ("state", "done".into())] {
            let mut note = note();
            note[at] = to;
            assert!(!is_untouched(&table(), &note, |_| true), "{at}");
        }
    }

    #[test]
    fn windows_stays_until_every_file_was_compared() {
        let good = json!({ "serial": "01D7AAAAAABBCCDD", "files": 7, "compared": 7, "changed": 1, "problems": [], "stopped": false, "at": 1 });
        assert!(is_whole(&good, "01D7AAAAAABBCCDD"));
        assert!(!is_whole(&good, "01D7AAAAAABBCCDE"), "another partition");
        assert!(!is_whole(&Value::Null, "01D7AAAAAABBCCDD"));
        for (key, value) in [("compared", json!(6)), ("problems", json!(["x"])), ("stopped", json!(true)), ("error", json!("x")), ("files", Value::Null), ("problems", Value::Null), ("running", json!(true))] {
            let mut bad = good.clone();
            bad[key] = value;
            assert!(!is_whole(&bad, "01D7AAAAAABBCCDD"), "{key}");
        }
    }

    #[test]
    fn a_drive_that_was_closed_is_never_a_drive_without_problems() {
        let place = std::env::temp_dir().join(format!("uos-open-{}", std::process::id()));
        let _ = fs::remove_dir_all(&place);
        fs::create_dir_all(&place).unwrap();
        assert_eq!(while_open(&place, || true, || 7), Ok(7));
        assert_eq!(while_open(&place, || false, || panic!("nothing is there to look at")), Err::<(), _>(CLOSED.into()));
        let is_open = std::cell::Cell::new(true);
        assert_eq!(while_open(&place, || is_open.get(), || is_open.set(false)), Err(CLOSED.into()));
        // Closed and opened again meanwhile.
        let other = place.with_extension("other");
        assert_eq!(while_open(&place, || true, || fs::rename(&place, &other).and_then(|()| fs::create_dir(&place)).unwrap()), Err(CLOSED.into()));
        fs::remove_dir_all(&other).unwrap();
        fs::remove_dir_all(&place).unwrap();
        assert!(while_open(&place, || true, || ()).is_err());
    }

    #[test]
    fn a_windows_that_is_asleep_hides_files() {
        assert_eq!(hidden(0), None);
        for (code, word) in [(14, "Fast Startup"), (15, "not shut down properly"), (13, "check"), (-1, "check")] {
            let reason = hidden(code).unwrap();
            assert!(reason.contains(word) && reason.contains("Shift"), "{code}");
            assert!(failed(reason)["asleep"] == true && !is_whole(&failed(reason), ""));
        }
        assert_eq!(failed(GONE)["asleep"], false);
        // The yes counts until the computer starts again, because Windows could start then.
        let compare = json!({ "accepted": "one" });
        assert!(is_accepted(&compare, &"one".into()));
        assert!(!is_accepted(&compare, &"two".into()) && !is_accepted(&json!({}), &Value::Null) && !is_accepted(&json!({}), &"one".into()));
        assert!(this_start().is_string());
    }

    #[test]
    fn files_that_changed_since_the_comparison_are_compared_again() {
        let look = |files, compared, seen: &str| kept::Look { files, compared, seen: seen.into(), ..kept::Look::default() };
        assert!(is_as_before(&look(7, 3, "a"), &json!({ "seen": "a" })));
        assert!(!is_as_before(&look(7, 3, "b"), &json!({ "seen": "a" })));
        assert!(!is_as_before(&look(7, 3, "b"), &json!({})), "from an older version");
        assert!(is_as_before(&look(7, 7, "b"), &json!({ "seen": "a" })), "everything was compared just now");
        assert!(!is_whole(&json!({ "serial": "S", "files": 7, "compared": 3, "problems": [], "stopped": false }), "S"));
    }

    #[test]
    fn only_what_the_installer_wrote_down_is_erased() {
        let change = |key: &str, what: &str, value: Value| {
            let mut note = note();
            note[key][what] = value;
            plan(&table(), &note, 512)
        };
        for (what, value) in [("part", "D".into()), ("start", 4097.into()), ("size", 99_999.into()), ("part", Value::Null)] {
            assert_eq!(change("windows", what, value), Err(GONE.into()), "{what}");
        }
        // The small one stays when anything about it is different.
        for (what, value) in [("part", json!("D")), ("start", 2049.into()), ("size", 2047.into())] {
            assert_eq!(change("start", what, value).unwrap().gone, [2], "{what}");
        }
        assert_eq!(plan(&table(), &note(), 4 << 20).unwrap().gone, [2], "too large to be only a start");
        let mut without = note();
        without["start"] = Value::Null;
        assert_eq!(plan(&table(), &without, 512).unwrap().start, 4096);
        without["new"] = Value::Null;
        assert!(plan(&table(), &without, 512).is_err());
        let mut apart = table();
        apart["partitiontable"]["partitions"][0]["start"] = 1000.into();
        let mut noted = note();
        noted["start"]["start"] = 1000.into();
        assert_eq!(plan(&apart, &noted, 512).unwrap().gone, [2], "with a gap in between");
    }

    #[test]
    fn the_new_table_is_compared_with_the_plan() {
        let plan = plan(&table(), &note(), 512).unwrap();
        let mut after = table();
        let parts = after["partitiontable"]["partitions"].as_array_mut().unwrap();
        parts.remove(0);
        (parts[0]["start"], parts[0]["size"], parts[0]["uuid"]) = (2048.into(), 102_048.into(), "n-1".into());
        assert!(is_right(&table(), &after, &plan));
        for (at, key, value) in [(0, "size", json!(102_049)), (0, "uuid", "W".into()), (1, "start", 200_001.into()), (2, "size", 2013.into()), (3, "uuid", "X".into())] {
            let mut wrong = after.clone();
            wrong["partitiontable"]["partitions"][at][key] = value;
            assert!(!is_right(&table(), &wrong, &plan), "{at} {key}");
        }
        let mut less = after.clone();
        less["partitiontable"]["partitions"].as_array_mut().unwrap().remove(1);
        assert!(!is_right(&table(), &less, &plan));
        assert!(!is_right(&table(), &table(), &plan));
    }

    #[test]
    fn the_request_names_what_was_shown() {
        let now = json!({ "state": "waiting", "part": "W", "serial": "01D7", "size": 5 });
        assert!(is_meant(&json!({ "part": "W", "serial": "01D7", "size": 5 }), &now));
        for wrong in [json!({}), json!({ "part": "D", "serial": "01D7", "size": 5 }), json!({ "part": "W", "serial": "02D7", "size": 5 }), json!({ "part": "W", "serial": "01D7", "size": 6 }), json!({ "part": "W", "serial": "01D7" })] {
            assert!(!is_meant(&wrong, &now), "{wrong}");
        }
        assert!(!is_meant(&json!({ "part": null, "serial": null }), &json!({ "state": "erasing" })), "nothing is not a name");
    }

    #[test]
    fn it_is_opened_only_for_reading() {
        let person = Person { user: "mona".into(), name: "Mona".into(), uid: 1000, gid: 1000, home: "/home/mona".into() };
        let command = mount("/dev/sda2", &person);
        assert!(command.contains(&"--options=ro,nosuid,nodev,noexec,uid=1000,gid=1000,umask=0077".to_owned()));
    }

    #[test]
    fn the_devices_of_the_system_are_read() {
        let text = "Label: none  uuid: 1\n\tTotal devices 2 FS bytes used 1\n\tdevid    1 size 10 used 5 path /dev/mapper/system\n\tdevid    2 size 10 used 0 path /dev/sda2\n";
        assert_eq!(devices_in(text), ["/dev/mapper/system", "/dev/sda2"]);
        assert_eq!((number_of("/dev/nvme0n1p12"), number_of("/dev/sda")), (Some(12), None));
    }

    #[test]
    fn the_clock_changes_once_and_only_without_any_windows() {
        for (note, waits) in [
            (json!({ "state": "waiting" }), false), (json!({ "state": "erasing" }), false), (json!({ "state": "leaving" }), false), (json!({ "state": "done" }), true),
            (json!({ "state": "done", "clock": "utc" }), false), (json!({ "state": "done", "clock": "local" }), false),
        ] {
            assert_eq!(waits_for_clock(&note), waits, "{note}");
        }
        // Windows is no longer there for the page, and the clock still has its note.
        let folder = std::env::temp_dir().join(format!("uos-clock-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        for (note, is_there) in [(json!({ "version": 1, "state": "done" }), true), (json!({ "version": 2, "state": "done" }), false)] {
            fs::write(folder.join("windows.json"), note.to_string()).unwrap();
            assert_eq!(note_in(&folder).is_some_and(|note| waits_for_clock(&note) && !is_open(&note)), is_there, "{note}");
        }
        fs::remove_dir_all(&folder).unwrap();
        let any = |answers: &[Option<bool>]| is_any(answers.iter().map(|answer| ("/dev/sdb1", *answer)));
        assert_eq!(any(&[]), Ok(false));
        assert_eq!(any(&[Some(false), Some(false)]), Ok(false));
        assert_eq!(any(&[None, Some(true)]), Ok(true));
        assert!(any(&[Some(false), None, Some(false)]).is_err(), "it is asked again later");
    }

    #[test]
    fn the_start_menu_waits_for_as_long_as_there_is_a_windows() {
        let text = "GRUB_DISTRIBUTOR=x\nGRUB_TIMEOUT_STYLE=menu\nGRUB_TIMEOUT=5\nGRUB_DISABLE_OS_PROBER=true\n";
        assert_eq!(start_menu(text, &Ok(true)), text);
        assert_eq!(start_menu(text, &Err("/dev/sdb1 could not be read".into())), text);
        assert!(start_menu(text, &Ok(false)).contains("GRUB_TIMEOUT_STYLE=hidden\nGRUB_TIMEOUT=1\n"));
    }

    /// The disk that a script has made for a trial: UOS_DISK, its notes in UOS_NOTE, and where the
    /// system is open in UOS_SYSTEM. UOS_POWER ends it after so many writes of the table.
    #[test]
    #[ignore = "changes the disk that UOS_DISK names"]
    fn trial() {
        let read = |name: &str| std::env::var(name).unwrap();
        let path = read("UOS_DISK");
        assert!(path.starts_with("/dev/loop"), "never a real disk");
        let note: Value = serde_json::from_str(&fs::read_to_string(read("UOS_NOTE")).unwrap()).unwrap();
        let key = std::env::var("UOS_SOURCE").ok().map(|system| joined::key(&system).unwrap());
        finish(&Disk::open(&path).unwrap(), &note, &read("UOS_SYSTEM"), key.as_deref(), Path::new(&read("UOS_FOLDER"))).unwrap();
    }
}
