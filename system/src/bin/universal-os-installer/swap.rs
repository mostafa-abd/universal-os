//! The steps by which Universal OS takes the place of Windows, and the way back. They are in an order
//! that leaves a computer that starts after every single one:
//!
//! 1. The first and last sectors of the disk are kept on the partition of Windows.
//! 2. Its page files go, and it is made smaller. Windows starts as before, with less free space. Both
//!    happen at once in the end, see careful.rs.
//! 3. The new system is made in the space behind it. The disk still has its old table, see stage.rs.
//! 4. The new table takes over with one write of one sector. From then on Universal OS starts.
//!
//! On the way back the old table comes first, and then Windows gets its size back.

use crate::careful::{self, Careful, Quiet};
use crate::disks::{self, Disk};
use crate::install::{go, new_uuid, settle, wait_for, Tell, FOLDER};
use crate::kept::{self, Unclear, PACKAGE};
use crate::moving::{self, Load, Opened};
use crate::plan::{self, NewPart};
use crate::replace::{self, Map, Replace, Room};
use crate::request::{Mode, Request};
use crate::run::{run, Answer};
use crate::undo::{self, Ends, To, Undo, UNDO};
use crate::{has_windows, ntfs, replace::node};
use serde_json::{json, Value};
use std::fs;
use std::os::unix::fs::{chown, DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// In the new system. The program that moves the files reads it, and the keeper before it erases
/// Windows: see windows.rs there.
pub const NOTES: &str = "var/lib/universal-os/windows";
const FIRST_USER: u32 = 1000;
/// It can move a hundred gigabytes on a slow disk.
const SHRINK_MINUTES: u64 = 24 * 60;
const SMALLER: &str = "The partition of Windows could not be made smaller";
const NOT_LARGER: &str = "The partition of Windows could not be enlarged again";
/// The kernel takes another table as soon as nobody has the old partitions open.
const KERNEL_TIME: Duration = Duration::from_secs(40);

pub struct Swap {
    disk: Disk,
    map: Map,
    new: Replace,
    /// /dev/sda2
    part: String,
    serial: String,
    /// The first and last sectors of now.
    pub ends: Ends,
    dump: String,
    undo: Undo,
    /// What moves, in the form of the package.
    list: Value,
    /// Where the package is, if there is one.
    package: Value,
    /// The number of the small partition that starts Windows.
    start: Option<u32>,
}

fn place() -> PathBuf {
    Path::new(FOLDER).join("windows")
}

fn part_of(disk: &Disk, number: u32) -> Answer<&disks::Part> {
    let path = node(&disk.path, number);
    disk.parts.iter().find(|part| part.path == path).ok_or_else(|| "The partition of Windows is no longer available".into())
}

fn sizes(part: &str, ours: bool) -> Answer<ntfs::Volume> {
    // The program gives advice that is only meant for experts.
    let text = go(&ntfs::info(part, ours), None, 60, ntfs::WANTS_CHECK).map_err(|reason| {
        eprintln!("{reason}");
        ntfs::WANTS_CHECK.to_owned()
    })?;
    ntfs::volume(&text).ok_or_else(|| ntfs::WANTS_CHECK.into())
}

/// What is on the disk now, and what goes along.
struct Study<'a> {
    part: &'a disks::Part,
    map: Map,
    ends: Ends,
    package: Value,
    list: Value,
    volume: ntfs::Volume,
    freed: u64,
    /// Everything that the new system takes over, in bytes.
    moves: u64,
    /// The largest of it, for the page.
    about: Value,
}

/// Finds every reason not to do it, apart from the room. Changes nothing.
fn study<'a>(windows: u32, moving: &Value, disk: &'a Disk, all: &'a [Disk]) -> Answer<Study<'a>> {
    if careful::resume(disk)? {
        return Err(disks::CHANGED.into());
    }
    let part = part_of(disk, windows)?;
    if part.format == "BitLocker" {
        return Err(disks::LOCKED.into());
    }
    if let Some(problem) = if part.format == "ntfs" { ntfs::state(&part.path)? } else { ntfs::problem_of(12) } {
        return Err(problem);
    }
    let table = disks::table_of(&disk.path)?;
    let looked = moving::look(disk, all, Path::new(FOLDER))?;
    let package = if looked["package"]["windows"] == windows { looked["package"].clone() } else { Value::Null };
    let opened = Opened::new(&part.path, &place(), false)?;
    if !has_windows::is_windows(&opened.place) {
        return Err("There is no Windows on this partition".into());
    }
    let earlier = Undo::load(&opened.place.join(UNDO));
    if earlier.as_ref().is_some_and(|undo| undo.is_switched(&table)) {
        return Err(disks::TAKEN.into());
    }
    // Only now, because our own table would be refused for another reason.
    disk.replace.clone()?;
    let map = replace::map(&disk.path, disk.size, &table, &disks::first_sector(&disk.path), disks::started_with_uefi())?;
    let ends = undo::ends_of(&disk.path, disk.size, disk.sector, map.ends())?;
    if earlier.as_ref().is_some_and(|undo| undo.before.lengths() == ends.lengths() && undo.is_half_written(&ends)) {
        return Err("An earlier installation on this disk was interrupted. Choose Go Back to Windows, start Windows once so that it checks its drive, shut it down, and start this installer again".into());
    }
    // What cannot be read is no part of the list, and the page has named it. It keeps Windows later.
    let mut unclear = Unclear::default();
    let base = if package.is_null() { moving::found(&opened.place, "C", &part.uuid, &mut unclear) } else { kept::with_rest(&package["list"], &opened.place, &mut unclear) };
    let list = moving::choose(&base, moving);
    let (moves, about) = load(&list, &opened, part, package["path"].as_str(), disk, all)?;
    let freed = moving::page_files(&opened.place).iter().map(|(_, size)| size).sum();
    opened.close()?;

    // After a try that ended half way, Windows was made smaller by us and still has to check itself.
    let volume = sizes(&part.path, earlier.is_some_and(|undo| undo.before == ends))?;
    Ok(Study { part, map, ends, package, list, volume, freed, moves, about })
}

/// Adds up what goes along: from Windows, from the package, and from the other drives of the computer.
fn load(list: &Value, windows: &Opened, part: &disks::Part, package: Option<&str>, disk: &Disk, all: &[Disk]) -> Answer<(u64, Value)> {
    let mut load = Load::new(list);
    load.add_windows(&windows.place);
    let place = Path::new(FOLDER).join("other");
    let folder = |root: &Path| kept::find(root, &[PACKAGE]).ok_or("The folder “Universal OS Move” can no longer be read");
    match package {
        Some(path) if path == part.path => load.add_package(&folder(&windows.place)?),
        Some(path) => load.add_package(&folder(&Opened::new(path, &place, false)?.place)?),
        None => {}
    }
    let others = all.iter().filter(|other| other.id != disk.id && other.problem.is_none()).chain([disk]).flat_map(|other| other.parts.iter().map(|part| (part, other.removable)));
    for (other, is_removable) in others.filter(|(other, _)| other.format == "ntfs" && other.path != part.path) {
        if load.misses_drives() {
            if let Ok(opened) = Opened::new(&other.path, &place, false) {
                load.add_drive(&opened.place, is_removable);
            }
        }
    }
    Ok((load.total(), load.describe()))
}

/// For the page, before the last question.
fn room(windows: u32, moving: &Value, disk: &Disk, all: &[Disk]) -> Answer<Value> {
    let Study { map, volume, freed, moves, mut about, .. } = study(windows, moving, disk, all)?;
    let room = Room::new(map.part(windows)?.size * map.sector, volume, freed, moves);
    (about["required"], about["available"], about["fits"]) = (room.required.into(), room.available.into(), room.is_enough().into());
    about["moving"] = moves.into();
    Ok(about)
}

/// Finds every reason not to do it. Changes nothing.
pub fn check(request: &Request, disk: &Disk, all: &[Disk]) -> Answer<Swap> {
    let Study { part, map, ends, package, list, volume, freed, moves, .. } = study(request.windows, &request.moving, disk, all)?;
    let new = replace::work_out(&map, request.windows, volume, freed, moves, &mut new_uuid)?;
    let start = map.start_part(request.windows, |old| {
        Opened::new(&node(&disk.path, old.number), &place(), false).is_ok_and(|opened| moving::is_start(&opened.place))
    });
    let start = start.map(|part| part.number);
    let dump = run("sfdisk", &["--dump", &disk.path], 20)?;
    let undo = Undo::new(ends.clone(), map.gpt, new.parts.iter().map(|part| part.uuid.clone()).collect());
    Ok(Swap { disk: disk.clone(), part: part.path.clone(), serial: part.uuid.clone(), map, new, ends, dump, undo, list, package, start })
}

impl Swap {
    pub fn parts(&self) -> &[NewPart] {
        &self.new.parts
    }

    pub fn shares_efi(&self) -> bool {
        self.map.gpt
    }

    /// Keeps the way back, and makes the partition of Windows smaller. None of its files is lost.
    pub fn make_room(&self, tell: Tell) -> Answer<()> {
        tell("save", 1);
        let _quiet = Quiet::hold(&self.disk.path)?;
        let problem = "The information for returning to Windows could not be saved";
        let start = self.map.part(self.new.windows)?.start * self.map.sector;
        let careful = Careful::open(&self.disk.path, &self.part, start)?;
        let opened = Opened::new(&careful.path, &place(), true)?;
        self.undo.save(&opened.place.join(UNDO)).map_err(|error| format!("{problem} ({error})"))?;
        if Undo::load(&opened.place.join(UNDO)).is_none_or(|undo| undo.before != self.ends) {
            return Err(problem.into());
        }
        for (path, _) in moving::page_files(&opened.place) {
            fs::remove_file(path).map_err(|error| format!("{SMALLER} ({error})"))?;
        }
        opened.close()?;
        careful.commit()?;

        tell("shrink", 2);
        let careful = Careful::open(&self.disk.path, &self.part, start)?;
        go(&ntfs::shrink(&careful.path, self.new.volume, false), None, SHRINK_MINUTES, SMALLER)?;
        careful.commit()?;
        if sizes(&self.part, true)?.size > self.new.volume {
            return Err(SMALLER.into());
        }
        Ok(())
    }

    /// Writes the new table to the disk that is put together, and gives it back as it was read.
    pub fn divide(&self, disk: &str) -> Answer<Value> {
        let problem = "The disk could not be divided";
        let script = replace::script(&self.map, &self.new, &self.dump, disk, &new_uuid())?;
        go(&plan::write_table(Mode::Replace, disk), Some(&script), 3, problem)?;
        settle();
        let table = disks::table_of(disk)?;
        if replace::is_kept(&self.map, &self.new, &table, disk) { Ok(table) } else { Err("The new partition table is not as planned".into()) }
    }

    /// The same partition on the disk that is put together.
    pub fn on_stage(&self, part: &str, disk: &str, stage: &str) -> Answer<String> {
        let number = plan::number_of(part, disk).and_then(|number| number.parse().ok()).ok_or("A partition is missing in the plan")?;
        let path = node(stage, number);
        wait_for(&path).map(|()| path)
    }

    /// What the new system needs to move the files, to go back, and to erase Windows at the end.
    pub fn leave_notes(&self, target: &Path) -> Answer<()> {
        let why = |error: std::io::Error| format!("The settings could not be written ({error})");
        let folder = target.join(NOTES);
        fs::DirBuilder::new().recursive(true).mode(0o755).create(&folder).map_err(why)?;
        self.undo.save(&folder.join("undo")).map_err(why)?;
        fs::set_permissions(folder.join("undo"), fs::Permissions::from_mode(0o700)).map_err(why)?;
        fs::write(folder.join("windows.json"), format!("{}\n", self.note())).map_err(why)?;
        // Names of files are only for the person who installs.
        let list = folder.join("move.json");
        fs::write(&list, format!("{}\n", self.list)).map_err(why)?;
        fs::set_permissions(&list, fs::Permissions::from_mode(0o600)).map_err(why)?;
        chown(&list, Some(FIRST_USER), Some(FIRST_USER)).map_err(why)
    }

    fn note(&self) -> Value {
        let name = |number: u32| self.new.names.iter().find(|(other, _)| *other == number).map(|(_, name)| name.clone());
        let about = |number: u32| self.map.part(number).ok().map(|part| (part, name(number)));
        let entry = |found: Option<(&replace::Old, Option<String>)>, size: Option<u64>| match found {
            Some((part, name)) => json!({ "part": name, "start": part.start, "size": size.unwrap_or(part.size) }),
            None => Value::Null,
        };
        let package = self.package["path"].as_str().and_then(|path| {
            let on_this = self.disk.parts.iter().find(|part| part.path == path).map(|part| part.uuid.clone());
            Some(json!({ "serial": on_this?, "folder": kept::PACKAGE }))
        });
        json!({
            "version": 1, "state": "waiting", "drive": self.list["from"]["drive"], "serial": self.serial, "sector": self.map.sector,
            "windows": entry(about(self.new.windows), Some(self.new.keeps.size)),
            "start": entry(self.start.and_then(about), None),
            "package": package,
        })
    }

    /// The new table takes over. Everything on the new partitions is on the disk already.
    pub fn take_over(&self, new: &Ends) -> Answer<()> {
        unsafe { libc::sync() };
        let _quiet = Quiet::hold(&self.disk.path)?;
        undo::switch(&self.disk.path, &self.ends, new, To::Gpt)?;
        reread(&self.disk.path);
        Ok(())
    }

    /// After an installation that did not work: the old table, and Windows as large as before.
    pub fn give_back(&self) -> Answer<()> {
        let _quiet = Quiet::hold(&self.disk.path)?;
        let now = undo::ends_of(&self.disk.path, self.disk.size, self.disk.sector, self.map.ends())?;
        if now != self.ends {
            self.undo.go_back(&self.disk.path, self.disk.size)?;
            forget_start(&self.undo);
            reread(&self.disk.path);
        }
        finish_back(&self.disk, &self.part)
    }
}

/// udev learns about them when the disk is let go. Others look at a disk that was written to, and the
/// kernel says no for as long as they have one of its partitions open.
fn reread(disk: &str) {
    let until = Instant::now() + KERNEL_TIME;
    while let Err(reason) = run("blockdev", &["--rereadpt", disk], 30) {
        if Instant::now() > until {
            return eprintln!("The kernel keeps the old partitions until the next start: {reason}");
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

/// Where a partition begins, in bytes, when the kernel gives it the same size as the table. With the
/// size from before, Windows would stay small, and what is kept to go back would be gone.
fn begin_of(table: &Value, part: &str, sector: u64, size: u64) -> Answer<u64> {
    let mut entries = table["partitiontable"]["partitions"].as_array().into_iter().flatten();
    let entry = entries.find(|entry| entry["node"] == part).ok_or(NOT_LARGER)?;
    if entry["size"].as_u64().map(|sectors| sectors * sector) != Some(size) {
        return Err(format!("{NOT_LARGER}, because its disk is in use. Restart the computer from the installation medium, and choose Go Back to Windows again"));
    }
    entry["start"].as_u64().map(|start| start * sector).ok_or_else(|| NOT_LARGER.into())
}

/// Windows gets its size back. What was kept to go back is not needed any more. Whoever calls this
/// holds the disk.
fn finish_back(disk: &Disk, part: &str) -> Answer<()> {
    careful::resume_quietly(disk)?;
    let size = run("blockdev", &["--getsize64", part], 20)?.trim().parse().map_err(|_| NOT_LARGER)?;
    let start = begin_of(&disks::table_of(&disk.path)?, part, disk.sector, size)?;
    let careful = Careful::open(&disk.path, part, start)?;
    go(&ntfs::grow(&careful.path), None, SHRINK_MINUTES, NOT_LARGER)?;
    careful.commit()?;
    let careful = Careful::open(&disk.path, part, start)?;
    let opened = Opened::new(&careful.path, &place(), true)?;
    fs::remove_dir_all(opened.place.join(UNDO)).or_else(|error| if error.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(error.to_string()) })?;
    opened.close()?;
    careful.commit()
}

/// The numbers of our entries in the start menu of the firmware, from the text of efibootmgr. They
/// name the partition that they start from. `parts` are the names of all partitions of the disk.
fn entries(text: &str, parts: &[String]) -> Vec<String> {
    let ours = text.lines().filter(|line| line.contains("Universal OS\t") && parts.iter().any(|part| line.to_lowercase().contains(&part.to_lowercase())));
    ours.filter_map(|line| line.strip_prefix("Boot")?.get(..4).map(str::to_owned)).filter(|number| number.bytes().all(|byte| byte.is_ascii_hexdigit())).collect()
}

/// Or the firmware would first try a system that is not there any more. Windows comes next in its list.
fn forget_start(undo: &Undo) {
    if !disks::started_with_uefi() || undo.parts.is_empty() {
        return;
    }
    let text = run("efibootmgr", &["--verbose"], 20).unwrap_or_default();
    let list = run("lsblk", &["--noheadings", "--raw", "--output", "PARTUUID"], 20).unwrap_or_default();
    let parts: Vec<String> = list.lines().map(str::trim).filter(|part| part.len() > 8).map(str::to_owned).collect();
    for number in entries(&text, &parts) {
        if let Err(reason) = run("efibootmgr", &["--quiet", "--delete-bootnum", "--bootnum", &number], 20) {
            eprintln!("The start menu of the firmware still names Universal OS: {reason}");
        }
    }
}

/* ---------- Questions of the page ---------- */

fn back(disk: &Disk) -> Answer<Value> {
    let _quiet = Quiet::hold(&disk.path)?;
    let table = disks::table_of(&disk.path)?;
    for part in disk.parts.iter().filter(|part| part.format == "ntfs") {
        let Ok(opened) = Opened::new(&part.path, &place(), false) else { continue };
        let Some(undo) = Undo::load(&opened.place.join(UNDO)) else { continue };
        opened.close()?;
        let is_switched = undo.is_switched(&table);
        if is_switched {
            undo.fits(&table, Path::new(FOLDER))?;
            forget_start(&undo);
            undo.go_back(&disk.path, disk.size)?;
            reread(&disk.path);
            // The same number in both tables.
            wait_for(&part.path)?;
        } else if undo.before.size == disk.size && undo.is_half_written(&undo::ends_of(&disk.path, disk.size, disk.sector, undo.before.lengths())?) {
            undo.go_back(&disk.path, disk.size)?;
        }
        finish_back(disk, &part.path)?;
        return Ok(Value::Null);
    }
    Err("This disk has no saved state of Windows to return to".into())
}

/// Whoever changes a disk, or finishes such a change, holds this. Two of them would undo each other.
pub static ALONE: Mutex<()> = Mutex::new(());

/// The disks, after a change that a power cut has stopped was finished on them.
pub fn ready() -> Answer<Vec<Disk>> {
    // Until this is done, a partition can be there without its format.
    settle();
    let all = disks::now()?;
    let mut was_changed = false;
    for disk in all.iter().filter(|disk| disk.problem.is_none()) {
        match careful::resume(disk) {
            Ok(is_done) => was_changed |= is_done,
            Err(reason) => eprintln!("{}: {reason}", disk.path),
        }
    }
    if was_changed { disks::now() } else { Ok(all) }
}

pub fn answer(ask: &str, request: &Value) -> Answer<Value> {
    let text = |key: &str| request[key].as_str().unwrap_or_default();
    let all = ready()?;
    let disk = disks::choose(&all, text("disk"), request["size"].as_u64().unwrap_or(0), text("state"), request["removable"] == true)?;
    match ask {
        "look" => moving::look(disk, &all, Path::new(FOLDER)),
        "back" if request["confirmed"] != true => Err("The return to Windows was not confirmed".into()),
        "back" => back(disk),
        _ => {
            let number = request["windows"].as_u64().and_then(|number| number.try_into().ok()).unwrap_or(0);
            if ask == "room" {
                return room(number, &request["moving"], disk, &all);
            }
            let opened = Opened::new(&part_of(disk, number)?.path, &place(), false)?;
            let (path, drive) = (text("path"), request["drive"].as_str().unwrap_or("C"));
            if ask == "size" { Ok(moving::size(&opened.place, path, drive)) } else { moving::inside(&opened.place, path, drive) }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stage::Stage;

    /// The disk that a script has made for a trial. All others stay unseen.
    fn made_up() -> Disk {
        let path = std::env::var("UOS_DISK").expect("only for a trial");
        assert!(path.starts_with("/dev/loop"), "never a real disk");
        disks::made_up(&path).unwrap()
    }

    fn wish(windows: u32) -> Request {
        let mut value = crate::request::tests::sample();
        (value["mode"], value["windows"]) = ("replace".into(), windows.into());
        value["moving"] = json!({ "files": [{ "from": r"C:\filler1", "keep": false }, { "from": r"C:\filler2", "keep": false }] });
        Request::read(&value, &[]).unwrap()
    }

    /// One part of the way on a whole disk, which a script has made. UOS_DO says which, and with
    /// UOS_POWER the program ends after so many writes, as if the power was gone.
    #[test]
    #[ignore = "changes the disk that UOS_DISK names"]
    fn trial() {
        fs::create_dir_all(FOLDER).unwrap();
        settle();
        let disk = made_up();
        let what = std::env::var("UOS_DO").unwrap();
        if what == "back" {
            careful::resume(&disk).unwrap();
            back(&made_up()).unwrap();
            return;
        }
        if what == "page" {
            println!("{}", disks::describe(&disk, &moving::glance(&disk, Path::new(FOLDER))));
            let looked = moving::look(&disk, &[], Path::new(FOLDER)).unwrap();
            let about = looked["parts"].as_array().unwrap().iter().find(|part| part["kind"] == "windows").unwrap();
            return println!("back {}, problem {}", about["back"], about["problem"]);
        }
        if what == "resume" {
            careful::resume(&disk).unwrap();
            return;
        }
        let windows = std::env::var("UOS_WINDOWS").unwrap().parse().unwrap();
        if what == "room" {
            return println!("{}", room(windows, &wish(windows).moving, &disk, &[]).unwrap());
        }
        let swap = check(&wish(windows), &disk, &[]).unwrap();
        println!("{}", serde_json::to_string(&swap.note()).unwrap());
        if what == "check" {
            return;
        }
        let writes = || crate::undo::tests::ALL.load(std::sync::atomic::Ordering::SeqCst);
        let tell = |step: &'static str, _| println!("{step} after {} writes", writes());
        swap.make_room(&tell).unwrap();
        let stage = Stage::build(&disk.path, &swap.ends, Path::new(FOLDER)).unwrap();
        let table = swap.divide(&stage.disk).unwrap();
        let boot = swap.parts().iter().find(|part| part.role == plan::Role::Boot).unwrap();
        let path = plan::path_of(&table, boot).unwrap();
        wait_for(&path).unwrap();
        run("mkfs.ext4", &["-q", "-F", "-L", "trial", &path], 60).unwrap();
        println!("filled after {} writes", writes());
        let new = stage.finish(&swap.ends).unwrap();
        if what == "give-back" {
            return swap.give_back().unwrap();
        }
        swap.take_over(&new).unwrap();
        println!("done after {} writes", writes());
    }

    /// While somebody else had a partition open, the kernel kept the small one. Windows stayed as small as
    /// it was, and the way back was deleted all the same.
    #[test]
    fn windows_only_grows_into_a_partition_that_the_kernel_knows() {
        let table = json!({ "partitiontable": { "partitions": [{ "node": "/dev/sda1", "start": 2048, "size": 9 }, { "node": "/dev/sda2", "start": 104_448, "size": 1000 }] } });
        assert_eq!(begin_of(&table, "/dev/sda2", 512, 512_000), Ok(104_448 * 512));
        assert!(begin_of(&table, "/dev/sda2", 512, 51_200).unwrap_err().contains("Go Back to Windows again"));
        assert!(begin_of(&table, "/dev/sda2", 4096, 512_000).is_err());
        assert!(begin_of(&table, "/dev/sda3", 512, 512_000).is_err());
    }

    #[test]
    fn only_our_entry_of_this_disk_leaves_the_firmware() {
        let text = "BootCurrent: 0003\nBootOrder: 0003,0000,0004\nBoot0000* Windows Boot Manager\tHD(1,GPT,aaaa1111-0000-0000-0000-000000000001,0x800,0x32000)/File(\\EFI\\Microsoft\\Boot\\bootmgfw.efi)\n\
                    Boot0003* Universal OS\tHD(1,GPT,AAAA1111-0000-0000-0000-000000000001,0x800,0x32000)/File(\\EFI\\debian\\shimx64.efi)\n\
                    Boot0004* Universal OS\tHD(1,GPT,bbbb2222-0000-0000-0000-000000000002,0x800,0x32000)/File(\\EFI\\debian\\shimx64.efi)\n";
        assert_eq!(entries(text, &["aaaa1111-0000-0000-0000-000000000001".into()]), ["0003"]);
        assert!(entries(text, &[]).is_empty());
    }
}
