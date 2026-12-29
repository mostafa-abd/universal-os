//! Which disks there are, what is on them, and which ones may be used. Only reads.

use crate::replace;
use crate::run::{run, Answer};
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::Path;

pub const SMALLEST: u64 = 16_000_000_000;
/// The name of the small partition with the start menu and the kernels.
pub const START_LABEL: &str = "start";
/// Partitions begin and end at full megabytes, which suits every kind of disk.
pub const STEP: u64 = 1024 * 1024;
/// NAME is what makes lsblk put partitions into their disks.
const COLUMNS: &str = "NAME,KNAME,PATH,TYPE,MAJ:MIN,SIZE,RO,RM,HOTPLUG,TRAN,MODEL,SERIAL,WWN,ID-LINK,LOG-SEC,PTTYPE,PTUUID,FSTYPE,LABEL,UUID,PARTTYPE,PARTUUID,MOUNTPOINTS";

const EFI: &str = "c12a7328-f81f-11d2-ba4b-00a0c93ec93b";
const WINDOWS_RESERVED: &str = "e3c9e316-0b5c-4db8-817d-f92df00215ae";
const WINDOWS_RECOVERY: &str = "de94bba4-06d1-4d40-a16a-bfd50179d6ac";

#[derive(Clone, Debug, PartialEq)]
pub struct Part {
    pub path: String,
    pub size: u64,
    /// The file system, such as "ntfs". Empty when nothing is known.
    pub format: String,
    pub label: String,
    /// The type in the partition table, in small letters.
    pub kind: String,
    pub uuid: String,
}

/// A place without a partition, in sectors.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gap {
    pub start: u64,
    pub size: u64,
}

#[derive(Clone, Debug)]
pub struct Disk {
    pub path: String,
    /// The same at every start, and also when the disk is on another plug.
    pub id: String,
    pub size: u64,
    /// Changes with anything in the partition table, so an old answer cannot be used later.
    pub state: String,
    pub model: String,
    pub sector: u64,
    /// "gpt", "dos" or empty.
    pub table: String,
    pub removable: bool,
    pub parts: Vec<Part>,
    /// Why this disk cannot be used at all.
    pub problem: Option<String>,
    /// The largest free place, or why there is none to use.
    pub beside: Answer<Gap>,
    /// Why Universal OS cannot take the place of Windows here. The partitions are looked at later.
    pub replace: Answer<()>,
}

/// What lsblk does not say about a disk.
#[derive(Default, Clone)]
pub struct Extra {
    /// Where it is plugged in, for disks without a number of their own.
    pub place: String,
    /// Memory soldered to the computer. It counts as removable for lsblk, like an SD card.
    pub soldered: bool,
}

fn text(node: &Value, key: &str) -> String {
    node[key].as_str().unwrap_or_default().trim().to_owned()
}

fn children(node: &Value) -> &[Value] {
    node["children"].as_array().map_or(&[], Vec::as_slice)
}

fn any(node: &Value, test: &dyn Fn(&Value) -> bool) -> bool {
    test(node) || children(node).iter().any(|child| any(child, test))
}

fn is_used(node: &Value) -> bool {
    let mounted = node["mountpoints"].as_array().is_some_and(|places| places.iter().any(|place| !place.is_null()));
    // An opened encrypted disk, a volume or a RAID on top of a partition.
    let kind = text(node, "type");
    mounted || !["disk", "part"].contains(&kind.as_str())
}

/// Disks that are something else: memory, files, and the start areas of an eMMC chip.
fn is_real(name: &str) -> bool {
    !["loop", "ram", "zram", "fd", "nbd", "md", "dm-", "sr"].iter().any(|start| name.starts_with(start))
        && !(name.starts_with("mmcblk") && (name.contains("boot") || name.contains("rpmb")))
}

fn part(node: &Value) -> Part {
    Part {
        path: text(node, "path"),
        size: node["size"].as_u64().unwrap_or(0),
        format: text(node, "fstype"),
        label: text(node, "label"),
        kind: text(node, "parttype").to_lowercase(),
        uuid: text(node, "uuid"),
    }
}

fn state_of(node: &Value) -> String {
    let mut state = DefaultHasher::new();
    for item in std::iter::once(node).chain(children(node)) {
        for key in ["kname", "ptuuid", "pttype", "fstype", "uuid", "partuuid", "parttype"] {
            text(item, key).hash(&mut state);
        }
        item["size"].as_u64().hash(&mut state);
    }
    format!("{:016x}", state.finish())
}

/// Reads the answer of lsblk. `mediums` are the device numbers that the live system runs from.
pub fn parse(list: &Value, mediums: &[String], extra: &dyn Fn(&str) -> Extra) -> Vec<Disk> {
    let nodes = list["blockdevices"].as_array().map_or(&[][..], Vec::as_slice);
    let mut disks = Vec::new();
    for node in nodes.iter().filter(|node| node["type"] == "disk" && is_real(&text(node, "kname"))) {
        let extra = extra(&text(node, "kname"));
        let flag = |key: &str| node[key].as_bool().unwrap_or(false);
        let size = node["size"].as_u64().unwrap_or(0);
        let mut parts: Vec<Part> = children(node).iter().filter(|child| child["type"] == "part").map(part).collect();
        // A disk can hold files, or an encrypted system, without any partition. It is not empty.
        if parts.is_empty() && !text(node, "fstype").is_empty() {
            parts.push(part(node));
        }
        let names = [("id", "id-link"), ("wwn", "wwn"), ("serial", "serial")];
        let id = names.iter().map(|(kind, key)| (kind, text(node, key))).find(|(_, name)| !name.is_empty());
        let group = |format: &str| format.ends_with("raid_member");
        let problem = if any(node, &|item| mediums.contains(&text(item, "maj:min"))) {
            Some("Universal OS is running from this disk")
        } else if flag("ro") {
            Some("This disk is read-only")
        } else if size < SMALLEST {
            Some("This disk is too small. At least 16 GB are required")
        } else if any(node, &|item| group(&text(item, "fstype"))) {
            Some("This disk belongs to a group of disks (RAID)")
        } else if any(node, &is_used) {
            Some("This disk is in use right now")
        } else {
            None
        };
        disks.push(Disk {
            path: text(node, "path"),
            id: id.map_or_else(|| format!("place:{}", extra.place), |(kind, name)| format!("{kind}:{name}")),
            size,
            state: state_of(node),
            model: Some(text(node, "model")).filter(|name| !name.is_empty()).unwrap_or_else(|| "Disk".into()),
            sector: node["log-sec"].as_u64().unwrap_or(512).max(512),
            table: text(node, "pttype"),
            removable: !extra.soldered && (flag("rm") || flag("hotplug") || node["tran"] == "usb"),
            parts,
            problem: problem.map(str::to_owned),
            beside: Err("Not looked for".into()),
            replace: Err("Not looked for".into()),
        });
    }
    // Cheap adapters give every disk the same number.
    let ids: Vec<String> = disks.iter().map(|disk| disk.id.clone()).collect();
    for disk in &mut disks {
        if disk.problem.is_none() && (disk.id == "place:" || ids.iter().filter(|id| **id == disk.id).count() > 1) {
            disk.problem = Some("This disk cannot be distinguished from another one".into());
        }
    }
    disks
}

/// What a short look into the partitions of a disk has shown, see moving.rs.
#[derive(Default)]
pub struct Glance {
    /// By path: whether it is a Windows or starts one. What could not be opened is missing.
    pub windows: HashMap<String, bool>,
    /// Windows can get its place back.
    pub back: bool,
    /// The time zone and the country of a Windows, see programs.rs. Empty when it does not say.
    pub region: (String, String),
    /// The language of the Universal OS on this disk, when its installation came to the end. Empty when
    /// it did not write one down.
    pub installed: Option<String>,
}

/// Only a guess. The names depend on the language of Windows, and an old table has no such types.
fn is_of_windows(part: &Part) -> bool {
    [WINDOWS_RESERVED, WINDOWS_RECOVERY].contains(&part.kind.as_str())
        || ["windows", "system reserved", "system-reserviert"].contains(&part.label.to_lowercase().as_str())
}

/// Whether a Windows is still in this computer afterwards. `erased` is the path of the disk that
/// loses everything. Disks that can be pulled out do not count. `holds` looks into a partition.
pub fn windows_stays(disks: &[Disk], erased: Option<&str>, holds: &dyn Fn(&Part) -> bool) -> bool {
    disks.iter().filter(|disk| !disk.removable && erased != Some(disk.path.as_str())).any(|disk| disk.parts.iter().any(holds))
}

/// What a person would call the things on this disk.
pub fn contents(disk: &Disk, glance: &Glance) -> Vec<String> {
    let mut names = Vec::new();
    let mut add = |name: &str| {
        if !names.iter().any(|other| other == name) {
            names.push(name.to_owned());
        }
    };
    let has_windows = disk.parts.iter().any(is_of_windows);
    for part in &disk.parts {
        match part.format.as_str() {
            _ if part.kind == EFI || part.kind == WINDOWS_RESERVED || part.kind == WINDOWS_RECOVERY => {}
            "BitLocker" => add("Windows, encrypted with BitLocker"),
            "ntfs" if glance.windows.get(&part.path).copied().unwrap_or(has_windows) => add("Windows"),
            "ntfs" | "vfat" | "exfat" => add("Files"),
            "ext4" if glance.installed.is_some() && part.label == START_LABEL => add("Universal OS"),
            "crypto_LUKS" | "btrfs" if glance.installed.is_some() => add("Universal OS"),
            "crypto_LUKS" => add("An encrypted Linux system"),
            "ext2" | "ext3" | "ext4" | "btrfs" | "xfs" | "f2fs" | "LVM2_member" => add("Linux"),
            "apfs" | "hfsplus" => add("macOS"),
            "swap" | "" => {}
            _ => add("Other data"),
        }
    }
    if names.is_empty() {
        // A partition without a known format can still hold something.
        names.push(if disk.parts.is_empty() { "Empty" } else { "Partitions without a known name" }.to_owned());
    }
    names
}

/// The free places of a GPT disk, from the answer of "sfdisk --json", in full megabytes.
pub fn gaps(table: &Value) -> Vec<Gap> {
    let table = &table["partitiontable"];
    let number = |value: &Value| value.as_u64();
    let (Some(first), Some(last)) = (number(&table["firstlba"]), number(&table["lastlba"])) else { return Vec::new() };
    if table["label"] != "gpt" {
        return Vec::new();
    }
    let step = STEP / table["sectorsize"].as_u64().unwrap_or(512).max(1);
    let mut used: Vec<(u64, u64)> = Vec::new();
    for part in table["partitions"].as_array().into_iter().flatten() {
        // A partition that cannot be read makes the whole map worthless.
        let (Some(start), Some(size)) = (number(&part["start"]), number(&part["size"])) else { return Vec::new() };
        used.push((start, start + size));
    }
    used.push((last + 1, last + 1));
    used.sort_unstable();
    let mut free = first;
    let mut found = Vec::new();
    for (start, end) in used {
        let (from, to) = (free.div_ceil(step) * step, start / step * step);
        if to > from {
            found.push(Gap { start: from, size: to - from });
        }
        free = free.max(end);
    }
    found
}

const MAKE_ROOM: &str = "There are no 16 GB of free space on this disk. In Windows, right-click the Start button, open Disk Management, right-click drive C and choose Shrink Volume. Leave the new space empty, and then start this installer again";

/// Whether Universal OS fits next to what is there. `uefi` tells how the live system started.
pub fn beside(disk: &Disk, table: &Value, uefi: bool) -> Answer<Gap> {
    if disk.table.is_empty() && disk.parts.is_empty() {
        return Err("This disk contains nothing to keep".into());
    }
    if disk.table != "gpt" {
        return Err("This disk has an old type of partition table. It can only be erased completely".into());
    }
    if !uefi {
        return Err("The computer was started in the old way (BIOS). Start it again, and choose the UEFI entry of the installation medium".into());
    }
    if efi_part(disk).is_none() {
        return Err("This disk has no EFI partition for starting the computer".into());
    }
    let largest = gaps(table).into_iter().max_by_key(|gap| gap.size);
    largest.filter(|gap| gap.size * disk.sector >= SMALLEST).ok_or_else(|| MAKE_ROOM.into())
}

pub fn efi_part(disk: &Disk) -> Option<&Part> {
    disk.parts.iter().find(|part| part.kind == EFI && part.format == "vfat" && !part.uuid.is_empty())
}

/// Parts of Windows that hold no files of a person, and the one that starts the computer.
pub fn part_of_windows(part: &Part) -> Option<&'static str> {
    match part.kind.as_str() {
        EFI => Some("efi"),
        WINDOWS_RESERVED => Some("reserved"),
        WINDOWS_RECOVERY | "0x27" => Some("recovery"),
        _ => None,
    }
}

/// Whether Universal OS could take the place of Windows, as far as the table tells. `start` is the
/// first sector of the disk.
pub fn can_replace(disk: &Disk, table: &Value, start: &[u8], uefi: bool) -> Answer<()> {
    let has = |format: &str| disk.parts.iter().any(|part| part.format == format);
    if !has("ntfs") {
        return Err(if has("BitLocker") { LOCKED } else { "There is no Windows on this disk" }.into());
    }
    replace::map(&disk.path, disk.size, table, start, uefi)?;
    if disk.table == "gpt" && efi_part(disk).is_none() {
        return Err("This disk has no EFI partition for starting the computer".into());
    }
    Ok(())
}

pub const TAKEN: &str = "Universal OS has already taken the place of Windows on this disk. To install again, choose Go Back to Windows, start Windows once so that it checks its drive, shut it down, and start this installer again";
pub const CHANGED: &str = "The chosen disk has changed. Open the list of disks again";
pub const LOCKED: &str = "Windows on this disk is encrypted with BitLocker. Turn off BitLocker or Device Encryption in the settings of Windows, wait until this is complete, and shut down Windows";

/// What the page shows about a disk.
pub fn describe(disk: &Disk, glance: &Glance) -> Value {
    json!({
        "id": disk.id, "size": disk.size, "state": disk.state, "model": disk.model,
        "name": disk.path.trim_start_matches("/dev/"), "removable": disk.removable,
        "contents": contents(disk, glance), "problem": disk.problem,
        "bitlocker": disk.parts.iter().any(|part| part.format == "BitLocker"),
        "beside": match &disk.beside {
            Ok(gap) => json!({ "free": gap.size * disk.sector }),
            Err(reason) => json!({ "problem": reason }),
        },
        "replace": { "problem": disk.replace.as_ref().err(), "back": glance.back },
        "installed": glance.installed,
        "region": { "zone": glance.region.0, "country": glance.region.1 },
    })
}

/// The disk that was chosen, if it is still exactly the same one.
pub fn choose<'a>(disks: &'a [Disk], id: &str, size: u64, state: &str, removable: bool) -> Answer<&'a Disk> {
    let mut same = disks.iter().filter(|disk| disk.id == id);
    let (Some(disk), None) = (same.next(), same.next()) else {
        return Err("The chosen disk is no longer available".into());
    };
    if let Some(problem) = &disk.problem {
        return Err(problem.clone());
    }
    if disk.size != size || disk.state != state {
        return Err(CHANGED.into());
    }
    if disk.removable && !removable {
        return Err("This disk is removable, and this was not confirmed".into());
    }
    Ok(disk)
}

/* ---------- This computer ---------- */

pub fn started_with_uefi() -> bool {
    #[cfg(test)]
    if std::env::var("UOS_UEFI").is_ok() {
        return true;
    }
    fs::exists("/sys/firmware/efi").unwrap_or(false)
}

/// Device numbers of everything mounted for the live system itself.
pub fn mediums(mounts: &str) -> Vec<String> {
    let fields = mounts.lines().map(|line| line.split(' ').collect::<Vec<_>>());
    fields
        .filter(|line| line.len() > 4 && (line[4] == "/run/live" || line[4].starts_with("/run/live/")))
        .map(|line| line[2].to_owned())
        .collect()
}

fn extra(name: &str) -> Extra {
    let folder = format!("/sys/class/block/{name}");
    let place = fs::canonicalize(&folder).map(|path| path.to_string_lossy().into_owned()).unwrap_or_default();
    let kind = fs::read_to_string(format!("{folder}/device/type")).unwrap_or_default();
    Extra { place, soldered: name.starts_with("mmcblk") && kind.trim() == "MMC" }
}

pub fn table_of(path: &str) -> Answer<Value> {
    serde_json::from_str(&run("sfdisk", &["--json", path], 20)?).map_err(|error| error.to_string())
}

/// The first sector of a disk, or nothing when it cannot be read.
pub fn first_sector(path: &str) -> Vec<u8> {
    let mut start = Vec::new();
    let read = fs::File::open(path).and_then(|disk| disk.take(512).read_to_end(&mut start));
    read.map(|_| start).unwrap_or_default()
}

/// Where a partition begins, in bytes.
pub fn start_of(part: &str) -> u64 {
    let name = Path::new(part).file_name().unwrap_or_default().to_string_lossy().into_owned();
    // The kernel counts in 512 bytes, whatever the sectors of the disk are.
    fs::read_to_string(format!("/sys/class/block/{name}/start")).ok().and_then(|start| start.trim().parse::<u64>().ok()).unwrap_or(0) * 512
}

/// The number of a partition in its table, which is not that of its file system.
pub fn number_of(part: &str) -> String {
    let own = fs::canonicalize(part).ok();
    let all = fs::read_dir("/dev/disk/by-partuuid").into_iter().flatten().flatten();
    all.filter(|entry| own.is_some() && entry.path().canonicalize().ok() == own).map(|entry| entry.file_name().to_string_lossy().into_owned()).next().unwrap_or_default()
}

pub fn now() -> Answer<Vec<Disk>> {
    let list = run("lsblk", &["--json", "--tree", "--bytes", "--output", COLUMNS], 20)?;
    let list = serde_json::from_str(&list).map_err(|error| error.to_string())?;
    let mounts = fs::read_to_string("/proc/self/mountinfo").map_err(|error| error.to_string())?;
    Ok(look(&list, &mediums(&mounts)))
}

fn look(list: &Value, mediums: &[String]) -> Vec<Disk> {
    let uefi = started_with_uefi();
    let mut disks = parse(list, mediums, &extra);
    for disk in &mut disks {
        let known = ["gpt", "dos"].contains(&disk.table.as_str());
        let table = if known { table_of(&disk.path).unwrap_or_default() } else { Value::Null };
        disk.beside = beside(disk, &table, uefi);
        disk.replace = can_replace(disk, &table, &first_sector(&disk.path), uefi);
    }
    disks
}

/// A file that a script has made to a disk, for a trial.
#[cfg(test)]
pub fn made_up(path: &str) -> Option<Disk> {
    let list = run("lsblk", &["--json", "--tree", "--bytes", "--output", COLUMNS, path], 20).ok()?;
    let mut list: Value = serde_json::from_str(&list).ok()?;
    let node = &mut list["blockdevices"][0];
    (node["type"], node["kname"], node["serial"]) = ("disk".into(), "trial".into(), "trial".into());
    look(&list, &[]).pop()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1_000_000_000;

    fn part(name: &str, format: &str, kind: &str) -> Value {
        json!({ "kname": name, "path": format!("/dev/{name}"), "type": "part", "size": 100 * GB, "fstype": format,
            "parttype": kind, "uuid": format!("uuid-{name}"), "mountpoints": [null] })
    }

    fn disk(name: &str, size: u64, parts: Vec<Value>) -> Value {
        json!({ "kname": name, "path": format!("/dev/{name}"), "type": "disk", "maj:min": format!("8:{}", name.len()),
            "size": size, "ro": false, "rm": false, "hotplug": false, "tran": "sata", "model": "Sample",
            "serial": format!("S-{name}"), "id-link": format!("ata-{name}"), "log-sec": 512, "pttype": "gpt",
            "ptuuid": "t", "fstype": null, "mountpoints": [null], "children": parts })
    }

    fn read(nodes: Vec<Value>) -> Vec<Disk> {
        parse(&json!({ "blockdevices": nodes }), &["8:99".into()], &|_| Extra::default())
    }

    fn problem(node: Value) -> String {
        read(vec![node])[0].problem.clone().unwrap_or_default()
    }

    fn windows() -> Value {
        disk("sda", 500 * GB, vec![part("sda1", "vfat", EFI), part("sda2", "", WINDOWS_RESERVED), part("sda3", "ntfs", "x")])
    }

    #[test]
    fn a_normal_disk_can_be_used() {
        let disks = read(vec![windows()]);
        assert_eq!(disks[0].problem, None);
        assert_eq!(disks[0].id, "id:ata-sda");
        assert!(!disks[0].removable);
        assert_eq!(contents(&disks[0], &Glance::default()), ["Windows"]);
    }

    #[test]
    fn an_installed_system_has_its_name() {
        let mut boot = part("sda3", "ext4", "x");
        boot["label"] = START_LABEL.into();
        let found = &read(vec![disk("sda", 500 * GB, vec![part("sda1", "", "x"), part("sda2", "vfat", EFI), boot, part("sda4", "crypto_LUKS", "x")])])[0];
        let about = describe(found, &Glance { installed: Some("ar".into()), ..Glance::default() });
        assert_eq!((&about["contents"], &about["installed"]), (&json!(["Universal OS"]), &json!("ar")));
        // One that was not finished is not called so.
        assert_eq!(contents(found, &Glance::default()), ["Linux", "An encrypted Linux system"]);
    }

    /// An old table without any names, as many computers have it.
    #[test]
    fn a_windows_without_a_name_is_not_only_files() {
        let mut node = disk("sda", 256 * GB, vec![part("sda1", "ntfs", "0x7"), part("sda2", "ntfs", "0x7"), part("sda3", "ntfs", "0x7")]);
        node["pttype"] = "dos".into();
        let found = &read(vec![node])[0];
        assert_eq!(contents(found, &Glance::default()), ["Files"]);
        let looked = HashMap::from([("/dev/sda1".to_owned(), true), ("/dev/sda2".to_owned(), true), ("/dev/sda3".to_owned(), false)]);
        let about = describe(found, &Glance { windows: looked, back: true, ..Glance::default() });
        assert_eq!(about["contents"], json!(["Windows", "Files"]));
        assert_eq!(about["replace"]["back"], true, "also when the table is our own and cannot be replaced again");
        // The names say Windows, but only files are left there.
        let old = &read(vec![windows()])[0];
        assert_eq!(contents(old, &Glance { windows: HashMap::from([("/dev/sda3".to_owned(), false)]), ..Glance::default() }), ["Files"]);
    }

    #[test]
    fn a_windows_that_stays_is_known() {
        // With an old table, nothing but its files says that the second one is a Windows.
        let old = || {
            let mut node = disk("sda", 256 * GB, vec![part("sda1", "ntfs", "0x7"), part("sda2", "ntfs", "0x7"), part("sda3", "ntfs", "0x7"), part("sda4", "ntfs", "0x7")]);
            node["pttype"] = "dos".into();
            node
        };
        let linux = || disk("sdb", 500 * GB, vec![part("sdb1", "ext4", "x"), part("sdb2", "ntfs", "x")]);
        // Its recovery is still there on a disk whose Windows is gone.
        let rest = || disk("sdc", 500 * GB, vec![part("sdc1", "", WINDOWS_RESERVED), part("sdc2", "ntfs", WINDOWS_RECOVERY)]);
        let holds = |part: &Part| part.path == "/dev/sda2";
        let stays = |nodes: Vec<Value>, erased: Option<&str>| windows_stays(&read(nodes), erased, &holds);
        assert!(read(vec![old()])[0].parts.iter().all(|part| !is_of_windows(part)));
        assert!(stays(vec![old()], None) && stays(vec![linux(), old()], Some("/dev/sdb")));
        assert!(!stays(vec![old(), linux()], Some("/dev/sda")) && !stays(vec![linux(), rest()], None));
        let mut stick = old();
        stick["rm"] = true.into();
        assert!(!stays(vec![stick], None));
    }

    #[test]
    fn disks_that_must_not_be_touched_say_why() {
        let change = |change: &dyn Fn(&mut Value)| {
            let mut node = windows();
            change(&mut node);
            problem(node)
        };
        assert!(change(&|node| node["ro"] = true.into()).contains("read-only"));
        assert!(change(&|node| node["size"] = (15 * GB).into()).contains("too small"));
        assert!(change(&|node| node["mountpoints"] = json!(["/data"])).contains("in use"));
        assert!(change(&|node| node["children"][2]["mountpoints"] = json!([null, "/data"])).contains("in use"));
        assert!(change(&|node| node["children"][2]["mountpoints"] = json!(["[SWAP]"])).contains("in use"));
        assert!(change(&|node| node["children"][2]["children"] = json!([{ "type": "crypt" }])).contains("in use"));
        assert!(change(&|node| node["children"][2]["children"] = json!([{ "type": "lvm" }])).contains("in use"));
        assert!(change(&|node| node["children"][0]["fstype"] = "linux_raid_member".into()).contains("RAID"));
        assert!(change(&|node| node["fstype"] = "isw_raid_member".into()).contains("RAID"));
    }

    #[test]
    fn the_medium_of_the_live_system_is_never_free() {
        let mut stick = windows();
        stick["children"][1]["maj:min"] = "8:99".into();
        assert!(problem(stick).contains("running from this disk"));
        let mut stick = windows();
        // The medium can also be a file inside of something on the disk.
        stick["children"][1]["children"] = json!([{ "type": "dm", "maj:min": "8:99" }]);
        assert!(problem(stick).contains("running from this disk"));
        let mounts = "22 1 0:20 / /sys rw - sysfs sysfs rw\n31 1 8:17 / /run/live/medium ro - iso9660 /dev/sdb1 ro\n32 1 8:3 / /run/lively rw - ext4 x rw\n";
        assert_eq!(mediums(mounts), ["8:17"]);
    }

    #[test]
    fn memory_and_files_are_no_disks() {
        for name in ["loop0", "zram0", "ram1", "sr0", "md0", "mmcblk0boot0", "mmcblk0rpmb"] {
            assert!(read(vec![disk(name, 500 * GB, vec![])]).is_empty(), "{name}");
        }
        assert_eq!(read(vec![disk("mmcblk0", 32 * GB, vec![]), disk("nvme0n1", 500 * GB, vec![])]).len(), 2);
    }

    #[test]
    fn removable_disks_are_marked() {
        let mut stick = disk("sdb", 64 * GB, vec![]);
        stick["tran"] = "usb".into();
        assert!(read(vec![stick])[0].removable);
        let mut card = disk("mmcblk0", 64 * GB, vec![]);
        card["hotplug"] = true.into();
        assert!(read(vec![card.clone()])[0].removable);
        let list = json!({ "blockdevices": [card] });
        let soldered = parse(&list, &[], &|_| Extra { soldered: true, ..Extra::default() });
        assert!(!soldered[0].removable);
    }

    #[test]
    fn disks_need_a_name_of_their_own() {
        let same = || {
            let mut node = disk("sda", 64 * GB, vec![]);
            node["id-link"] = Value::Null;
            node["serial"] = "0123456789".into();
            node
        };
        assert!(read(vec![same(), same()]).iter().all(|disk| disk.problem.is_some()));
        let mut nameless = same();
        nameless["serial"] = Value::Null;
        assert!(problem(nameless.clone()).contains("distinguished"));
        let list = json!({ "blockdevices": [nameless] });
        let placed = parse(&list, &[], &|_| Extra { place: "/sys/devices/virtio1".into(), ..Extra::default() });
        assert_eq!((placed[0].id.as_str(), &placed[0].problem), ("place:/sys/devices/virtio1", &None));
    }

    #[test]
    fn only_the_same_unchanged_disk_is_chosen() {
        let disks = read(vec![windows()]);
        let (size, state) = (disks[0].size, disks[0].state.clone());
        assert!(choose(&disks, "id:ata-sda", size, &state, false).is_ok());
        assert!(choose(&disks, "id:ata-sdb", size, &state, false).is_err());
        assert!(choose(&disks, "id:ata-sda", size - 1, &state, false).is_err());
        assert!(choose(&disks, "id:ata-sda", size, "", false).is_err());

        let mut changed = windows();
        changed["children"][2]["size"] = (50 * GB).into();
        assert!(choose(&read(vec![changed]), "id:ata-sda", size, &state, false).is_err());

        let mut stick = windows();
        stick["tran"] = "usb".into();
        let sticks = read(vec![stick]);
        assert!(choose(&sticks, "id:ata-sda", size, &sticks[0].state, false).is_err());
        assert!(choose(&sticks, "id:ata-sda", size, &sticks[0].state, true).is_ok());
    }

    #[test]
    fn contents_have_clear_names() {
        let of = |parts: Vec<Value>| contents(&read(vec![disk("sda", 500 * GB, parts)])[0], &Glance::default());
        assert_eq!(of(vec![]), ["Empty"]);
        assert_eq!(of(vec![part("a", "ntfs", "x")]), ["Files"]);
        assert_eq!(of(vec![part("a", "BitLocker", "x"), part("b", "ext4", "x")]), ["Windows, encrypted with BitLocker", "Linux"]);
        assert_eq!(of(vec![part("a", "crypto_LUKS", "x"), part("b", "ext4", "x")]), ["An encrypted Linux system", "Linux"]);
        assert_eq!(of(vec![part("a", "", "x")]), ["Partitions without a known name"]);
        let mut whole = disk("sda", 500 * GB, vec![]);
        whole["pttype"] = Value::Null;
        assert!(beside(&read(vec![whole.clone()])[0], &Value::Null, true).unwrap_err().contains("nothing to keep"));
        whole["fstype"] = "crypto_LUKS".into();
        let whole = &read(vec![whole])[0];
        assert_eq!(contents(whole, &Glance::default()), ["An encrypted Linux system"]);
        assert!(beside(whole, &Value::Null, true).unwrap_err().contains("erased completely"));
    }

    fn table(parts: &[(u64, u64)]) -> Value {
        let parts: Vec<Value> = parts.iter().map(|(start, size)| json!({ "start": start, "size": size })).collect();
        json!({ "partitiontable": { "label": "gpt", "firstlba": 34, "lastlba": 100_000_000, "sectorsize": 512, "partitions": parts } })
    }

    #[test]
    fn free_places_are_found_between_partitions() {
        // Not in order, and not at full megabytes.
        let found = gaps(&table(&[(50_000_001, 1000), (2048, 2048)]));
        assert_eq!(found, [Gap { start: 4096, size: 49_999_872 - 4096 }, Gap { start: 50_001_920, size: 99_999_744 - 50_001_920 }]);
        assert!(gaps(&table(&[(34, 99_999_967)])).is_empty());
        assert!(gaps(&json!({ "partitiontable": { "label": "dos", "firstlba": 1, "lastlba": 9_000_000 } })).is_empty());
        let mut broken = table(&[(2048, 2048)]);
        broken["partitiontable"]["partitions"][0]["size"] = Value::Null;
        assert!(gaps(&broken).is_empty(), "a map with a hole is not trusted");
    }

    #[test]
    fn windows_is_replaced_only_where_it_can_be_done_safely() {
        let mut table = json!({ "partitiontable": { "label": "gpt", "firstlba": 34, "lastlba": 976_773_134u64, "sectorsize": 512, "partitions": [
            { "node": "/dev/sda1", "start": 2048, "size": 200_000, "type": EFI, "uuid": "1" },
            { "node": "/dev/sda3", "start": 300_000, "size": 900_000_000u64, "type": "x", "uuid": "3" },
        ] } });
        let mut node = windows();
        node["size"] = (976_773_168u64 * 512).into();
        let can = |node: &Value, table: &Value, uefi| can_replace(&read(vec![node.clone()])[0], table, &[0; 512], uefi);
        assert_eq!(can(&node, &table, true), Ok(()));
        assert!(can(&node, &table, false).unwrap_err().contains("BIOS"));
        assert!(can(&node, &Value::Null, true).is_err());
        let mut locked = node.clone();
        locked["children"][2]["fstype"] = "BitLocker".into();
        assert!(can(&locked, &table, true).unwrap_err().contains("BitLocker"));
        locked["children"][2]["fstype"] = "ext4".into();
        assert!(can(&locked, &table, true).unwrap_err().contains("no Windows"));
        node["children"][0]["fstype"] = "ntfs".into();
        assert!(can(&node, &table, true).unwrap_err().contains("EFI"));
        table["partitiontable"]["partitions"][1]["type"] = "5808C8AA-7E8F-42E0-85D2-E1E90434CFB3".into();
        assert!(can(&windows(), &table, true).is_err());
    }

    #[test]
    fn beside_needs_uefi_a_gpt_an_efi_partition_and_space() {
        let good = &read(vec![windows()])[0];
        let roomy = table(&[(2048, 2048)]);
        assert_eq!(beside(good, &roomy, true).map(|gap| gap.start), Ok(4096));
        assert!(beside(good, &roomy, false).unwrap_err().contains("BIOS"));
        assert!(beside(good, &table(&[(2048, 90_000_000)]), true).unwrap_err().contains("Shrink Volume"));
        assert!(beside(good, &Value::Null, true).is_err());
        let mut old = windows();
        old["pttype"] = "dos".into();
        assert!(beside(&read(vec![old])[0], &roomy, true).unwrap_err().contains("erased completely"));
        let mut no_efi = windows();
        no_efi["children"][0]["fstype"] = "ntfs".into();
        assert!(beside(&read(vec![no_efi])[0], &roomy, true).unwrap_err().contains("EFI"));
    }
}
