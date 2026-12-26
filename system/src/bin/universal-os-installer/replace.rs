//! Universal OS in the place of Windows, worked out before anything is written. The partition of
//! Windows gets smaller, and the new system goes behind it. All others keep their place. An old
//! table (MBR) has only four places, so it becomes a GPT. Like the plan, this runs no program.

use crate::disks::{Gap, STEP};
use crate::ntfs::Volume;
use crate::plan::{self, NewPart, Role};
use crate::run::Answer;
use serde_json::Value;

const MB: u64 = STEP;
const GB: u64 = 1_000_000_000;
/// The new partitions together, at the least.
pub const LEAST: u64 = 16 * GB;
/// The new system itself, with room for updates. What moves comes on top.
const SYSTEM: u64 = 12 * GB;
/// More than this is only taken for files that move. Less to push aside is quicker and safer.
const ENOUGH: u64 = 40 * GB;
/// What stays free for Windows, so that it still starts when somebody goes back.
pub const RESERVE: u64 = 2 * GB;
/// Between the end of the files of Windows and the end of its partition.
const SLACK: u64 = MB;
/// One copy of a GPT with 128 places, in sectors of 512 bytes. The first one has the MBR before it.
const COPY: u64 = 33;

const DATA: &str = "EBD0A0A2-B9E5-4433-87C0-68B6B72699C7";
const RECOVERY: &str = "DE94BBA4-06D1-4D40-A16A-BFD50179D6AC";
/// Disks that Windows has joined to one, and those of Storage Spaces.
const JOINED: [&str; 3] =
    ["5808C8AA-7E8F-42E0-85D2-E1E90434CFB3", "AF9B60A0-1431-4F62-BC68-3311714A69AD", "E75CAF8F-F680-4CEE-AFA3-B001E56EFC2D"];

/// A partition as it is now, in sectors.
#[derive(Clone, Debug, PartialEq)]
pub struct Old {
    pub number: u32,
    pub start: u64,
    pub size: u64,
    pub kind: String,
    /// Only a GPT has them.
    pub uuid: String,
    pub bootable: bool,
}

/// The table of a disk that may be changed in this way.
#[derive(Clone, Debug)]
pub struct Map {
    pub gpt: bool,
    pub sector: u64,
    /// All sectors of the disk.
    pub total: u64,
    pub parts: Vec<Old>,
    /// The first sector behind the last one that a partition may use.
    end: u64,
}

fn kind_of(old: &str) -> Option<(&'static str, &'static str)> {
    let hidden = "GUID:62";
    Some(match old {
        "1" | "4" | "6" | "7" | "b" | "c" | "e" => (DATA, ""),
        "11" | "12" | "14" | "16" | "17" | "1b" | "1c" | "1e" => (DATA, hidden),
        "27" => (RECOVERY, "RequiredPartition GUID:63"),
        "82" => ("0657FD6D-A4AB-43C4-84E5-0933C84B4F4F", ""),
        "83" => ("0FC63DAF-8483-4772-8E79-3D69D8477DE4", ""),
        _ => return None,
    })
}

/// Reads the answer of "sfdisk --json", or says why this disk cannot be changed safely.
/// `start` is the first sector of the disk, and `uefi` tells how the live system started.
pub fn map(disk: &str, size: u64, table: &Value, start: &[u8], uefi: bool) -> Answer<Map> {
    let table = &table["partitiontable"];
    let sector = table["sectorsize"].as_u64().unwrap_or(512).max(512);
    let total = size / sector;
    let gpt = match table["label"].as_str() {
        Some("gpt") => true,
        Some("dos") => false,
        _ => return Err("This disk has an unknown type of partition table".into()),
    };
    let unclear = "The partitions of this disk could not be read reliably";
    let mut parts = Vec::new();
    for entry in table["partitions"].as_array().into_iter().flatten() {
        let text = |key: &str| entry[key].as_str().unwrap_or_default().to_owned();
        let number = plan::number_of(&text("node"), disk).and_then(|number| number.parse().ok()).ok_or(unclear)?;
        let (start, size) = (entry["start"].as_u64().ok_or(unclear)?, entry["size"].as_u64().ok_or(unclear)?);
        let kind = if gpt { text("type").to_uppercase() } else { text("type").to_lowercase() };
        parts.push(Old { number, start, size, kind, uuid: text("uuid"), bootable: entry["bootable"] == true });
    }
    parts.sort_by_key(|part| part.start);
    let kinds: Vec<&str> = parts.iter().map(|part| part.kind.as_str()).collect();
    if kinds.iter().any(|kind| JOINED.contains(kind) || !gpt && *kind == "42") {
        return Err("Windows has combined this disk with others (a dynamic disk). It cannot be changed safely".into());
    }
    let end = if gpt {
        table["lastlba"].as_u64().ok_or(unclear)? + 1
    } else {
        if kinds.iter().any(|kind| ["5", "f", "85"].contains(kind)) {
            return Err("This disk has an extended partition that contains other partitions. It cannot be changed safely yet".into());
        }
        if sector != 512 || kinds.iter().any(|kind| kind_of(kind).is_none()) {
            return Err("This disk has partitions of a type that cannot be kept safely".into());
        }
        // Another system can have its start program in the sectors where the new table goes.
        if start.get(..440).is_none_or(|code| code.windows(4).any(|word| word == b"GRUB")) {
            return Err("A system other than Windows starts from this disk".into());
        }
        total.saturating_sub(COPY)
    };
    let first = parts.first().ok_or("This disk contains nothing to keep")?.start;
    let last = parts.iter().map(|part| part.start + part.size).max().unwrap_or(0);
    if parts.windows(2).any(|two| two[0].start + two[0].size > two[1].start) || last > total {
        return Err(unclear.into());
    }
    if first < MB / sector {
        return Err("The first partition begins too early on this disk, so there is no space for the new start files of the computer".into());
    }
    // It was copied from a smaller disk with its table, and no change of a partition helps.
    if last <= end && end < total && (total - end) * sector > MB {
        return Err("The partition table of this disk ends before the disk does, as after a copy from a smaller disk. It cannot be changed safely".into());
    }
    if last > end || end >= total {
        return Err("The last partition extends to the end of this disk, so there is no space for the second copy of the new partition table. In Windows, open Disk Management and make the last partition 1 MB smaller".into());
    }
    if gpt && !uefi {
        return Err("The computer was started in the old way (BIOS). Start it again, and choose the UEFI entry of the installation medium".into());
    }
    Ok(Map { gpt, sector, total, parts, end })
}

impl Map {
    pub fn part(&self, number: u32) -> Answer<&Old> {
        self.parts.iter().find(|part| part.number == number).ok_or_else(|| "The partition of Windows is no longer available".into())
    }

    /// The sectors before the first partition and behind the last one. Only these are written when
    /// the new table takes over, and no partition is in them.
    pub fn ends(&self) -> (u64, u64) {
        let first = self.parts.first().map_or(0, |part| part.start);
        (first.min(MB / self.sector), self.total - self.end)
    }

    /// The small partition that only starts Windows. `is_start` has looked into it.
    pub fn start_part(&self, windows: u32, is_start: impl Fn(&Old) -> bool) -> Option<&Old> {
        let small = |part: &&Old| part.bootable && part.number != windows && part.size * self.sector <= 2 * GB;
        self.parts.iter().filter(|_| !self.gpt).find(small).filter(|part| is_start(part))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Replace {
    /// The number of the partition of Windows.
    pub windows: u32,
    /// What stays of it, in sectors.
    pub keeps: Gap,
    /// How large its file system becomes, in bytes.
    pub volume: u64,
    pub parts: Vec<NewPart>,
    /// The number of each partition from before, and its name in the new table.
    pub names: Vec<(u32, String)>,
}

pub fn gigabytes(bytes: u64) -> u64 {
    bytes.div_ceil(GB)
}

/// How much of the partition of Windows can be used, in bytes. `freed` are its page files.
pub fn most(part: u64, volume: Volume, freed: u64) -> u64 {
    part.saturating_sub(volume.smallest.saturating_sub(freed) + RESERVE + SLACK)
}

/// What the new system needs, and what the partition of Windows can give, in bytes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Room {
    pub required: u64,
    pub available: u64,
}

impl Room {
    /// The rule is in docs/architecture.md, and the program for Windows has the same one. `moving` is
    /// everything that the new system takes over, and `freed` what the page files take.
    pub fn new(part: u64, volume: Volume, freed: u64, moving: u64) -> Self {
        // The new partitions begin and end at full megabytes.
        Room { required: LEAST.max(SYSTEM + moving + moving / 50), available: most(part, volume, freed).saturating_sub(2 * MB) }
    }

    pub fn is_enough(&self) -> bool {
        self.available >= self.required
    }
}

/// `moving` is how many bytes the new system will take over, see `moving::Load`.
pub fn work_out(map: &Map, windows: u32, volume: Volume, freed: u64, moving: u64, uuid: &mut dyn FnMut() -> String) -> Answer<Replace> {
    let old = map.part(windows)?;
    let step = MB / map.sector;
    let most = most(old.size * map.sector, volume, freed);
    let room = Room::new(old.size * map.sector, volume, freed, moving);
    let least = room.required + 2 * MB;
    if !room.is_enough() {
        let files = if moving < GB { String::new() } else { format!(", of which {} GB are for the files and programs that you keep", gigabytes(moving)) };
        return Err(format!(
            "There is too little free space on the drive of Windows. {} GB are required{files}, and {} GB can be made available. Delete {} GB there, move them to another drive, or keep fewer files and programs",
            gigabytes(room.required), room.available / GB, gigabytes(room.required - room.available)
        ));
    }
    let wanted = (ENOUGH + moving).clamp(least, most);
    // Full megabytes on both sides.
    let end = (old.start + old.size) / step * step;
    let from = (old.start + old.size - wanted / map.sector).div_ceil(step) * step;
    let keeps = Gap { start: old.start, size: from - old.start };
    let new = Gap { start: from, size: end.saturating_sub(from) };
    let parts = if map.gpt {
        plan::beside(new, map.sector, uuid)?
    } else {
        // Before the first partition is room for the start with a BIOS, behind the first table.
        let bios = NewPart { role: Role::Bios, start: COPY + 1, size: step - COPY - 1, uuid: uuid() };
        let mut all = vec![bios];
        all.extend(plan::own_start(new, map.sector, uuid)?);
        all
    };
    let highest = map.parts.iter().map(|part| part.number).max().unwrap_or(0);
    if highest as usize + parts.len() > 128 {
        return Err("There are too many partitions on this disk".into());
    }
    let names = map.parts.iter().map(|part| (part.number, if map.gpt { part.uuid.clone() } else { uuid() })).collect();
    Ok(Replace { windows, keeps, volume: keeps.size * map.sector - SLACK, parts, names })
}

/// "/dev/sda3", "/dev/nvme0n1p3".
pub fn node(disk: &str, number: u32) -> String {
    let gap = if disk.ends_with(|letter: char| letter.is_ascii_digit()) { "p" } else { "" };
    format!("{disk}{gap}{number}")
}

/// The whole new table, for sfdisk. `dump` is what "sfdisk --dump" says about the disk of now. Lines
/// of a GPT go on as they are, with their names and marks.
pub fn script(map: &Map, replace: &Replace, dump: &str, disk: &str, id: &str) -> Answer<String> {
    let mut lines: Vec<String> = Vec::new();
    if map.gpt {
        for line in dump.lines() {
            let number = line.split_once(" : ").and_then(|(device, _)| {
                let digits = device.trim_end().rsplit(|letter: char| !letter.is_ascii_digit()).next()?;
                digits.parse::<u32>().ok()
            });
            match number {
                Some(number) if number == replace.windows => {
                    let old = map.part(number)?.size;
                    let changed = line.split(',').map(|field| {
                        let size = field.trim().strip_prefix("size=").and_then(|size| size.trim().parse::<u64>().ok());
                        if size == Some(old) { format!(" size={}", replace.keeps.size) } else { field.to_owned() }
                    });
                    lines.push(changed.collect::<Vec<_>>().join(","));
                }
                _ => lines.push(line.to_owned()),
            }
        }
    } else {
        lines.extend(["label: gpt".into(), format!("label-id: {id}"), "unit: sectors".into(), format!("first-lba: {}", COPY + 1), String::new()]);
        for part in &map.parts {
            let (kind, marks) = kind_of(&part.kind).ok_or("This disk has partitions of a type that cannot be kept safely")?;
            let size = if part.number == replace.windows { replace.keeps.size } else { part.size };
            let name = replace.names.iter().find(|(number, _)| *number == part.number).map(|(_, name)| name.as_str()).unwrap_or_default();
            let marks = if marks.is_empty() { String::new() } else { format!(", attrs=\"{marks}\"") };
            lines.push(format!("{} : start={}, size={size}, type={kind}, uuid={name}{marks}", node(disk, part.number), part.start));
        }
    }
    let highest = map.parts.iter().map(|part| part.number).max().unwrap_or(0);
    let new = plan::script(crate::request::Mode::Replace, &replace.parts);
    for (number, line) in (highest + 1..).zip(new.lines()) {
        lines.push(format!("{} : {line}", node(disk, number)));
    }
    Ok(lines.join("\n") + "\n")
}

/// True when the new table has every partition from before at its place, and only the one of Windows
/// is smaller. `before` is the map of the disk, and `after` what sfdisk says about the new table.
pub fn is_kept(map: &Map, replace: &Replace, after: &Value, disk: &str) -> bool {
    let entries = || after["partitiontable"]["partitions"].as_array().into_iter().flatten();
    let find = |number: u32| entries().find(|entry| entry["node"] == node(disk, number).as_str());
    let old = map.parts.iter().all(|part| {
        let size = if part.number == replace.windows { replace.keeps.size } else { part.size };
        let name = replace.names.iter().find(|(number, _)| *number == part.number).map(|(_, name)| name);
        let kind = if map.gpt { part.kind.as_str() } else { kind_of(&part.kind).map_or("", |(kind, _)| kind) };
        find(part.number).is_some_and(|entry| {
            let same = |key: &str, text: &str| entry[key].as_str().is_some_and(|other| other.eq_ignore_ascii_case(text));
            entry["start"] == part.start && entry["size"] == size && same("type", kind) && name.is_some_and(|name| same("uuid", name))
        })
    });
    old && entries().count() == map.parts.len() + replace.parts.len() && after["partitiontable"]["label"] == "gpt"
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use serde_json::json;

    /// The disk of a real laptop: 256 GB, four main partitions without a gap.
    const DISK: u64 = 256_060_514_304;

    pub fn laptop() -> Value {
        json!({ "partitiontable": { "label": "dos", "id": "0x1234abcd", "device": "/dev/sda", "unit": "sectors", "sectorsize": 512, "partitions": [
            { "node": "/dev/sda1", "start": 2048, "size": 102_400, "type": "7", "bootable": true },
            { "node": "/dev/sda2", "start": 104_448, "size": 266_137_600, "type": "7" },
            { "node": "/dev/sda3", "start": 266_242_048, "size": 86_016_000, "type": "7" },
            { "node": "/dev/sda4", "start": 352_258_048, "size": 147_857_408, "type": "7" },
        ] } })
    }

    fn modern() -> Value {
        json!({ "partitiontable": { "label": "gpt", "id": "T", "device": "/dev/nvme0n1", "unit": "sectors", "firstlba": 34, "lastlba": 1_000_215_182u64, "sectorsize": 512, "partitions": [
            { "node": "/dev/nvme0n1p1", "start": 2048, "size": 204_800, "type": "C12A7328-F81F-11D2-BA4B-00A0C93EC93B", "uuid": "P-1" },
            { "node": "/dev/nvme0n1p2", "start": 206_848, "size": 32_768, "type": "E3C9E316-0B5C-4DB8-817D-F92DF00215AE", "uuid": "P-2" },
            { "node": "/dev/nvme0n1p3", "start": 239_616, "size": 998_000_000, "type": DATA, "uuid": "P-3", "name": "Basic data, partition" },
            { "node": "/dev/nvme0n1p4", "start": 998_240_256, "size": 1_900_000, "type": RECOVERY, "uuid": "P-4", "attrs": "RequiredPartition GUID:63" },
        ] } })
    }
    const MODERN: u64 = 512_110_190_592;

    fn ids() -> impl FnMut() -> String {
        let mut last = 0;
        move || {
            last += 1;
            format!("ID-{last}")
        }
    }

    fn read(table: &Value) -> Answer<Map> {
        map("/dev/sda", DISK, table, &[0; 512], false)
    }

    fn volume() -> Volume {
        Volume { size: 136_262_447_616, smallest: 121_200_000_000 }
    }

    #[test]
    fn the_disk_of_a_real_laptop_gets_a_new_table_and_keeps_its_partitions() {
        let map = read(&laptop()).unwrap();
        assert_eq!(map.ends(), (2048, 33));
        let freed = 10_300_000_000;
        let new = work_out(&map, 2, volume(), freed, 0, &mut ids()).unwrap();
        assert_eq!(new.parts.iter().map(|part| part.role).collect::<Vec<_>>(), [Role::Bios, Role::Efi, Role::Boot, Role::Root]);
        assert_eq!((new.parts[0].start, new.parts[0].size), (34, 2014), "between the first table and the first partition");
        assert_eq!(new.keeps.start, 104_448);
        assert_eq!(new.parts[1].start, 104_448 + new.keeps.size);
        let last = &new.parts[3];
        assert_eq!(last.start + last.size, 266_242_048, "up to the next partition, and not into it");
        assert!(new.parts[1..].iter().all(|part| part.start % 2048 == 0));
        assert!(new.volume < new.keeps.size * 512 && new.volume >= volume().smallest - freed + RESERVE);

        let text = script(&map, &new, "", "/dev/loop7", "NEW").unwrap();
        assert!(text.starts_with("label: gpt\nlabel-id: NEW\nunit: sectors\nfirst-lba: 34\n\n"));
        assert!(text.contains(&format!("/dev/loop7p1 : start=2048, size=102400, type={DATA}, uuid=ID-")), "{text}");
        assert!(text.contains(&format!("/dev/loop7p2 : start=104448, size={}, ", new.keeps.size)));
        assert!(text.contains("/dev/loop7p4 : start=352258048, size=147857408, "));
        assert!(text.contains("/dev/loop7p5 : start=34, size=2014, "));
        assert_eq!(text.lines().filter(|line| line.contains(" : start=")).count(), 8);
    }

    #[test]
    fn a_gpt_goes_on_as_it_is() {
        let map = map("/dev/nvme0n1", MODERN, &modern(), &[0; 512], true).unwrap();
        assert_eq!(map.ends(), (2048, 1_000_215_216 - 1_000_215_183));
        let volume = Volume { size: 998_000_000 * 512, smallest: 90 * GB };
        let new = work_out(&map, 3, volume, 0, 5 * GB, &mut ids()).unwrap();
        assert_eq!(new.parts.iter().map(|part| part.role).collect::<Vec<_>>(), [Role::Boot, Role::Root]);
        let taken = (998_000_000 - new.keeps.size) * 512;
        assert!((44 * GB..=45 * GB).contains(&taken), "not more than is needed: {taken}");
        assert_eq!(new.names[2], (3, "P-3".to_owned()));

        let dump = "label: gpt\nlabel-id: T\ndevice: /dev/nvme0n1\nunit: sectors\nfirst-lba: 34\n\n\
                    /dev/nvme0n1p1 : start=        2048, size=      204800, type=C12A, uuid=P-1\n\
                    /dev/nvme0n1p3 : start=      239616, size=   998000000, type=EBD0, uuid=P-3, name=\"Basic data, partition\"\n\
                    /dev/nvme0n1p4 : start=   998240256, size=     1900000, type=DE94, uuid=P-4, attrs=\"RequiredPartition GUID:63\"\n";
        let text = script(&map, &new, dump, "/dev/loop3", "unused").unwrap();
        assert!(text.contains(&format!("start=      239616, size={}, type=EBD0, uuid=P-3, name=\"Basic data, partition\"\n", new.keeps.size)), "{text}");
        assert!(text.contains("size=     1900000, type=DE94, uuid=P-4, attrs=\"RequiredPartition GUID:63\"\n"));
        assert!(text.contains("label-id: T\n") && text.contains("/dev/loop3p5 : start=") && text.contains("/dev/loop3p6 : start="));
    }

    #[test]
    fn what_cannot_be_changed_safely_is_refused_with_its_reason() {
        let with = |change: &dyn Fn(&mut Value)| {
            let mut table = laptop();
            change(&mut table["partitiontable"]);
            read(&table).unwrap_err()
        };
        for kind in ["5", "f", "85"] {
            assert!(with(&|table| table["partitions"][3]["type"] = kind.into()).contains("extended"));
        }
        assert!(with(&|table| table["partitions"][2]["type"] = "42".into()).contains("dynamic"));
        for kind in ["ee", "a5", "8e", "fd", "0"] {
            assert!(with(&|table| table["partitions"][2]["type"] = kind.into()).contains("kept safely"), "{kind}");
        }
        assert!(with(&|table| table["label"] = "sun".into()).contains("unknown type"));
        assert!(with(&|table| table["sectorsize"] = 4096.into()).contains("kept safely"));
        assert!(with(&|table| table["partitions"] = json!([])).contains("nothing"));
        assert!(with(&|table| table["partitions"][0]["start"] = 63.into()).contains("too early"));
        assert!(with(&|table| table["partitions"][3]["size"] = Value::Null).contains("reliably"));
        assert!(with(&|table| table["partitions"][1]["size"] = 266_137_601u64.into()).contains("reliably"), "two in one place");
        // 33 sectors are needed at the end.
        let sectors = DISK / 512;
        let up_to = |end: u64| {
            let mut table = laptop();
            table["partitiontable"]["partitions"][3]["size"] = (end - 352_258_048).into();
            read(&table)
        };
        assert!(up_to(sectors - 33).is_ok());
        assert!(up_to(sectors - 32).unwrap_err().contains("second copy"));
        assert!(up_to(sectors + 1).unwrap_err().contains("reliably"));

        let mut start = [0; 512];
        start[384..389].copy_from_slice(b"GRUB ");
        assert!(map("/dev/sda", DISK, &laptop(), &start, false).unwrap_err().contains("A system other than Windows"));
        assert!(map("/dev/sda", DISK, &laptop(), &[], false).is_err());
        assert!(map("/dev/nvme0n1", MODERN, &modern(), &[0; 512], false).unwrap_err().contains("BIOS"));
        assert!(map("/dev/nvme0n1", 2 * MODERN, &modern(), &[0; 512], true).unwrap_err().contains("copy from a smaller disk"));
        let mut joined = modern();
        joined["partitiontable"]["partitions"][2]["type"] = JOINED[0].to_lowercase().into();
        assert!(map("/dev/nvme0n1", MODERN, &joined, &[0; 512], true).unwrap_err().contains("dynamic"));
    }

    #[test]
    fn too_little_room_says_how_much_is_missing() {
        let map = read(&laptop()).unwrap();
        let reason = work_out(&map, 2, volume(), 0, 0, &mut ids()).unwrap_err();
        assert!(reason.contains("16 GB are required,") && reason.contains("13 GB can be made available") && reason.contains("Delete 3 GB"), "{reason}");
        assert!(work_out(&map, 9, volume(), 0, 0, &mut ids()).is_err());
        let full = Volume { size: volume().size, smallest: volume().size };
        assert!(work_out(&map, 2, full, 0, 0, &mut ids()).unwrap_err().contains(" 0 GB can be made available"));
    }

    #[test]
    fn the_page_and_the_installation_agree_about_the_room() {
        let map = read(&laptop()).unwrap();
        let part = map.part(2).unwrap().size * 512;
        let mut answers = [0, 0];
        for moving in (0..40 * GB).step_by(500_000_000) {
            for freed in [0, 10 * GB, 30 * GB] {
                let room = Room::new(part, volume(), freed, moving);
                assert_eq!(room.is_enough(), work_out(&map, 2, volume(), freed, moving, &mut ids()).is_ok(), "{moving} {freed}");
                answers[usize::from(room.is_enough())] += 1;
            }
        }
        assert!(answers.iter().all(|number| *number > 0));
        assert_eq!(Room::new(part, volume(), 0, 0).required, 16 * GB);
        assert_eq!(Room::new(part, volume(), 0, 10 * GB).required, 22_200_000_000);
    }

    #[test]
    fn files_that_move_get_more_room_when_there_is_some() {
        let map = map("/dev/nvme0n1", MODERN, &modern(), &[0; 512], true).unwrap();
        let volume = Volume { size: 998_000_000 * 512, smallest: 90 * GB };
        let size = |moving| (998_000_000 - work_out(&map, 3, volume, 0, moving, &mut ids()).unwrap().keeps.size) * 512;
        assert!(size(100 * GB) > size(0) + 99 * GB);
        assert!(size(390 * GB) <= most(998_000_000 * 512, volume, 0), "Windows keeps what it needs");
        let reason = work_out(&map, 3, volume, 0, 500 * GB, &mut ids()).unwrap_err();
        assert!(reason.contains("522 GB are required, of which 500 GB are for the files and programs that you keep"), "{reason}");
    }

    #[test]
    fn the_new_table_is_compared_with_the_old_one() {
        let map = read(&laptop()).unwrap();
        let new = work_out(&map, 2, volume(), 10 * GB, 0, &mut ids()).unwrap();
        let mut entries: Vec<Value> = map.parts.iter().zip(&new.names).map(|(part, (_, name))| {
            let size = if part.number == 2 { new.keeps.size } else { part.size };
            json!({ "node": node("/dev/loop0", part.number), "start": part.start, "size": size, "type": DATA, "uuid": name.to_lowercase() })
        }).collect();
        entries.extend(new.parts.iter().enumerate().map(|(at, part)| json!({ "node": node("/dev/loop0", 5 + at as u32), "start": part.start, "size": part.size })));
        let good = json!({ "partitiontable": { "label": "gpt", "partitions": entries } });
        assert!(is_kept(&map, &new, &good, "/dev/loop0"));
        for (key, value) in [("start", json!(1)), ("size", json!(1)), ("type", json!("X")), ("uuid", json!("X")), ("node", json!("/dev/loop0p9"))] {
            for at in 0..4 {
                let mut bad = good.clone();
                bad["partitiontable"]["partitions"][at][key] = value.clone();
                assert!(!is_kept(&map, &new, &bad, "/dev/loop0"), "{key} {at}");
            }
        }
        let mut more = good.clone();
        more["partitiontable"]["partitions"].as_array_mut().unwrap().push(json!({}));
        assert!(!is_kept(&map, &new, &more, "/dev/loop0"));
    }

    #[test]
    fn only_a_small_active_partition_starts_windows() {
        let map = read(&laptop()).unwrap();
        assert_eq!(map.start_part(2, |_| true).map(|part| part.number), Some(1));
        assert_eq!(map.start_part(2, |_| false), None, "there is something else in it");
        assert_eq!(map.start_part(1, |_| true), None);
        let mut table = laptop();
        table["partitiontable"]["partitions"][0]["bootable"] = Value::Null;
        table["partitiontable"]["partitions"][2]["bootable"] = true.into();
        assert_eq!(read(&table).unwrap().start_part(2, |_| true), None, "a large one holds files");
    }
}
