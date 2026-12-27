//! What will be written to the disk, worked out before anything is written. Nothing here runs a
//! program: every command is only built.

use crate::disks::{Gap, START_LABEL, STEP};
use crate::luks::GUESS_MEMORY;
use crate::request::Mode;
use crate::run::Answer;
use serde_json::Value;

/// The opened encrypted disk is /dev/mapper/<this>, in the installer and in the installed system.
pub const OPENED: &str = "system";

const MB: u64 = STEP;
const BIOS_SIZE: u64 = MB;
const EFI_SIZE: u64 = 512 * MB;
const BOOT_SIZE: u64 = 1024 * MB;

const BIOS_KIND: &str = "21686148-6449-6E6F-744E-656564454649";
const EFI_KIND: &str = "C12A7328-F81F-11D2-BA4B-00A0C93EC93B";
const LINUX_KIND: &str = "0FC63DAF-8483-4772-8E79-3D69D8477DE4";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Role {
    Bios,
    Efi,
    Boot,
    Root,
}

#[derive(Clone, Debug, PartialEq)]
pub struct NewPart {
    pub role: Role,
    /// In sectors.
    pub start: u64,
    pub size: u64,
    /// Chosen here, so that the partition can be found again without a doubt.
    pub uuid: String,
}

/// One program with its arguments, never a line for a shell.
pub type Command = Vec<String>;

fn command(parts: &[&str]) -> Command {
    parts.iter().map(|part| (*part).to_owned()).collect()
}

fn row(place: Gap, sector: u64, roles: &[(Role, u64)], uuid: &mut dyn FnMut() -> String) -> Answer<Vec<NewPart>> {
    let mut start = place.start;
    let end = place.start + place.size;
    let mut parts = Vec::new();
    for (role, size) in roles {
        // The last one takes what is left.
        let size = if *size == 0 { end.saturating_sub(start) } else { size / sector };
        if size == 0 || start + size > end {
            return Err("There is not enough space on this disk".into());
        }
        parts.push(NewPart { role: *role, start, size, uuid: uuid() });
        start += size;
    }
    Ok(parts)
}

/// The partitions of a disk that is erased. It can start with a BIOS and with UEFI.
pub fn whole(size: u64, sector: u64, uuid: &mut dyn FnMut() -> String) -> Answer<Vec<NewPart>> {
    // The first and the last megabyte belong to the partition table.
    let all = Gap { start: MB / sector, size: (size / MB).saturating_sub(2) * MB / sector };
    let roles = [(Role::Bios, BIOS_SIZE), (Role::Efi, EFI_SIZE), (Role::Boot, BOOT_SIZE), (Role::Root, 0)];
    row(all, sector, &roles, uuid)
}

/// The partitions in a free place. The EFI partition is already there.
pub fn beside(gap: Gap, sector: u64, uuid: &mut dyn FnMut() -> String) -> Answer<Vec<NewPart>> {
    row(gap, sector, &[(Role::Boot, BOOT_SIZE), (Role::Root, 0)], uuid)
}

/// The partitions in a free place of a disk that never started with UEFI. The part for a BIOS lies
/// elsewhere, see replace.rs.
pub fn own_start(gap: Gap, sector: u64, uuid: &mut dyn FnMut() -> String) -> Answer<Vec<NewPart>> {
    row(gap, sector, &[(Role::Efi, EFI_SIZE), (Role::Boot, BOOT_SIZE), (Role::Root, 0)], uuid)
}

/// What sfdisk reads. Without a "label" line it keeps the table that is there.
pub fn script(mode: Mode, parts: &[NewPart]) -> String {
    let mut text = if mode == Mode::Whole { "label: gpt\nunit: sectors\n\n".to_owned() } else { String::new() };
    for part in parts {
        let (kind, name) = match part.role {
            Role::Bios => (BIOS_KIND, "BIOS start"),
            Role::Efi => (EFI_KIND, "EFI"),
            Role::Boot => (LINUX_KIND, "Universal OS start"),
            Role::Root => (LINUX_KIND, "Universal OS"),
        };
        text += &format!("start={}, size={}, type={kind}, uuid={}, name=\"{name}\"\n", part.start, part.size, part.uuid);
    }
    text
}

/// Writes the partition table. In `Beside`, partitions are only added. In `Replace` the table is
/// written as a whole, and nothing that lies in a partition is touched.
pub fn write_table(mode: Mode, disk: &str) -> Command {
    match mode {
        Mode::Whole => command(&["sfdisk", "--lock=yes", "--wipe", "always", "--wipe-partitions", "always", disk]),
        Mode::Beside => {
            command(&["sfdisk", "--lock=yes", "--append", "--wipe", "never", "--wipe-partitions", "always", disk])
        }
        Mode::Replace => command(&["sfdisk", "--lock=yes", "--wipe", "never", "--wipe-partitions", "never", disk]),
    }
}

fn listed(table: &Value) -> impl Iterator<Item = &Value> {
    table["partitiontable"]["partitions"].as_array().into_iter().flatten()
}

fn has_uuid(entry: &Value, uuid: &str) -> bool {
    entry["uuid"].as_str().is_some_and(|other| other.eq_ignore_ascii_case(uuid))
}

/// The path of a partition that was just made, from "sfdisk --json". It has to be where it was
/// planned, or nothing goes on.
pub fn path_of(table: &Value, part: &NewPart) -> Answer<String> {
    let mut found = listed(table).filter(|entry| has_uuid(entry, &part.uuid));
    match (found.next(), found.next()) {
        (Some(entry), None) if entry["start"] == part.start && entry["size"] == part.size => {
            entry["node"].as_str().map(str::to_owned).ok_or_else(|| "The new partition has no name".into())
        }
        _ => Err("The new partitions are not where they should be".into()),
    }
}

/// True when every partition from before is still there, exactly as it was.
pub fn untouched(before: &Value, after: &Value) -> bool {
    listed(before).all(|old| {
        listed(after).any(|new| ["node", "start", "size", "type", "uuid", "name", "attrs"].iter().all(|key| old[key] == new[key]))
    })
}

/// Takes only the partitions of this plan out of the table again.
pub fn undo(disk: &str, table: &Value, parts: &[NewPart]) -> Option<Command> {
    let numbers: Vec<String> = listed(table)
        .filter(|entry| parts.iter().any(|part| has_uuid(entry, &part.uuid) && entry["start"] == part.start))
        .filter_map(|entry| number_of(entry["node"].as_str()?, disk))
        .collect();
    if numbers.is_empty() {
        return None;
    }
    let mut undo = command(&["sfdisk", "--lock=yes", "--delete", disk]);
    undo.extend(numbers);
    Some(undo)
}

/// "3" for /dev/sda3 on /dev/sda and for /dev/nvme0n1p3 on /dev/nvme0n1.
pub fn number_of(part: &str, disk: &str) -> Option<String> {
    let end = part.strip_prefix(disk)?;
    let ends_with_number = disk.ends_with(|letter: char| letter.is_ascii_digit());
    let number = if ends_with_number { end.strip_prefix('p')? } else { end };
    (!number.is_empty() && number.bytes().all(|letter| letter.is_ascii_digit())).then(|| number.to_owned())
}

/// Takes away what was in this place before, so that nothing old is found in a new partition.
pub fn clear(part: &str) -> Command {
    command(&["wipefs", "--all", "--force", "--quiet", part])
}

/* ---------- Encryption and file systems ---------- */

/// The password comes through stdin.
pub fn encrypt(part: &str, uuid: &str) -> Command {
    command(&[
        "cryptsetup", "luksFormat", "--batch-mode", "--type", "luks2", "--cipher", "aes-xts-plain64", "--key-size", "512",
        "--pbkdf", "argon2id", "--pbkdf-memory", GUESS_MEMORY, "--iter-time", "2000", "--uuid", uuid, "--key-file=-", part,
    ])
}

pub fn open(part: &str) -> Command {
    command(&["cryptsetup", "open", "--type", "luks2", "--allow-discards", "--key-file=-", part, OPENED])
}

pub fn close() -> Command {
    command(&["cryptsetup", "close", OPENED])
}

/// The numbers of the file systems, chosen before they exist, so every file can be written.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ids {
    pub root: String,
    /// Empty without encryption.
    pub luks: String,
    pub boot: String,
    /// "1234-ABCD"
    pub efi: String,
}

pub fn format_efi(part: &str, id: &str) -> Command {
    command(&["mkfs.fat", "-F", "32", "-n", "EFI", "-i", &id.replace('-', ""), part])
}

pub fn format_boot(part: &str, uuid: &str) -> Command {
    command(&["mkfs.ext4", "-q", "-F", "-L", START_LABEL, "-U", uuid, part])
}

pub fn format_root(device: &str, uuid: &str) -> Command {
    command(&["mkfs.btrfs", "--quiet", "--force", "--label", "universal-os", "--uuid", uuid, device])
}

pub const ROOT_OPTIONS: &str = "noatime,compress=zstd:1";

pub fn mount(kind: &str, options: &str, device: &str, place: &str) -> Command {
    command(&["mount", "-t", kind, "-o", options, device, place])
}

pub fn unpack(squashfs: &str, target: &str) -> Command {
    // Small queues: by default this takes 512 MB of memory.
    command(&["unsquashfs", "-force", "-percentage", "-data-queue", "32", "-frag-queue", "32", "-dest", target, squashfs])
}

/* ---------- Start of the computer ---------- */

/// Where the files for UEFI go.
#[derive(Clone, Debug, PartialEq)]
pub struct Efi {
    /// The folder in EFI/ on the EFI partition.
    pub folder: &'static str,
    /// Starts also with Secure Boot, through the signed programs of Debian.
    pub signed: bool,
    /// Also the place that every firmware tries by itself.
    pub fallback: bool,
}

/// The signed GRUB of Debian looks for its settings only in EFI/debian, so the folder has that
/// name. If another system owns it already, an unsigned GRUB goes to a folder of its own.
pub fn efi(mode: Mode, debian_is_there: bool, secure_boot: bool) -> Answer<Efi> {
    // `Replace` asks with one of the other two, by whether there is an EFI partition to share.
    match (mode, debian_is_there) {
        (Mode::Whole, _) => Ok(Efi { folder: "debian", signed: true, fallback: true }),
        (_, false) => Ok(Efi { folder: "debian", signed: true, fallback: false }),
        (_, true) if secure_boot => Err(
            "Another Debian system on this disk uses the only location that Secure Boot allows. Turn off Secure Boot in the firmware settings of the computer first".into(),
        ),
        (_, true) => Ok(Efi { folder: "universal-os", signed: false, fallback: false }),
    }
}

pub fn grub_for_bios(disk: &str) -> Command {
    command(&["grub-install", "--target=i386-pc", disk])
}

pub fn grub_for_uefi(efi: &Efi) -> Command {
    let mut grub = command(&["grub-install", "--target=x86_64-efi", "--efi-directory=/boot/efi", "--no-nvram"]);
    grub.push(format!("--bootloader-id={}", efi.folder));
    grub.push(if efi.signed { "--uefi-secure-boot" } else { "--no-uefi-secure-boot" }.into());
    if efi.fallback {
        grub.push("--force-extra-removable".into());
    }
    grub
}

/// Adds "Universal OS" to the start menu of the firmware, in first place.
pub fn firmware_entry(disk: &str, number: &str, efi: &Efi) -> Command {
    let file = if efi.signed { "shimx64.efi" } else { "grubx64.efi" };
    let loader = format!(r"\EFI\{}\{file}", efi.folder);
    command(&["efibootmgr", "--quiet", "--create", "--disk", disk, "--part", number, "--label", "Universal OS", "--loader", &loader])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ids() -> impl FnMut() -> String {
        let mut last = 0;
        move || {
            last += 1;
            format!("ID-{last}")
        }
    }

    fn check(parts: &[NewPart], from: u64, to: u64, step: u64) {
        let mut end = from;
        for part in parts {
            assert_eq!(part.start % step, 0, "{part:?} is not at a full megabyte");
            assert!(part.start >= end, "{part:?} lies on the one before");
            end = part.start + part.size;
        }
        assert!(end <= to, "the last one is too long");
    }

    #[test]
    fn a_whole_disk_gets_four_partitions() {
        for (size, sector) in [(16_000_000_000, 512), (500_107_862_016, 512), (512_110_190_592, 4096)] {
            let parts = whole(size, sector, &mut ids()).unwrap();
            assert_eq!(parts.iter().map(|part| part.role).collect::<Vec<_>>(), [Role::Bios, Role::Efi, Role::Boot, Role::Root]);
            // The second copy of the table needs 33 sectors at the end.
            check(&parts, MB / sector, size / sector - 34, MB / sector);
            assert_eq!(parts[2].size * sector, 1024 * MB);
            assert!(parts[3].size * sector > size - 1600 * MB);
        }
        assert!(whole(1_000_000_000, 512, &mut ids()).is_err());
    }

    #[test]
    fn beside_stays_in_its_gap() {
        let gap = Gap { start: 409_600, size: 40_000_000 / 2048 * 2048 };
        let parts = beside(gap, 512, &mut ids()).unwrap();
        assert_eq!(parts.iter().map(|part| part.role).collect::<Vec<_>>(), [Role::Boot, Role::Root]);
        assert_eq!(parts[0].start, gap.start);
        check(&parts, gap.start, gap.start + gap.size, 2048);
        assert_eq!(parts[1].start + parts[1].size, gap.start + gap.size);
        assert!(beside(Gap { start: 2048, size: 2048 }, 512, &mut ids()).is_err());
    }

    #[test]
    fn a_new_table_is_only_written_to_an_erased_disk() {
        let parts = whole(20_000_000_000, 512, &mut ids()).unwrap();
        let text = script(Mode::Whole, &parts);
        assert!(text.starts_with("label: gpt\n"));
        assert!(text.contains(&format!("start=2048, size=2048, type={BIOS_KIND}, uuid=ID-1, name=\"BIOS start\"\n")));
        assert_eq!(text.lines().filter(|line| line.starts_with("start=")).count(), 4);

        let text = script(Mode::Beside, &parts[2..]);
        assert!(!text.contains("label"));
        let write = write_table(Mode::Beside, "/dev/sda");
        assert!(write.contains(&"--append".to_owned()));
        assert_eq!(write[write.iter().position(|part| part == "--wipe").unwrap() + 1], "never");
        assert!(!write_table(Mode::Whole, "/dev/sda").contains(&"--append".to_owned()));
        assert!(!write_table(Mode::Replace, "/dev/sda").contains(&"always".to_owned()), "files that stay are not wiped");
    }

    fn table() -> Value {
        json!({ "partitiontable": { "partitions": [
            { "node": "/dev/sda1", "start": 2048, "size": 100, "type": "A", "uuid": "OLD-1", "name": "EFI" },
            { "node": "/dev/sda3", "start": 9000, "size": 500, "type": "B", "uuid": "OLD-2" },
        ] } })
    }

    #[test]
    fn existing_partitions_must_stay_the_same() {
        let before = table();
        let mut after = table();
        let new = NewPart { role: Role::Boot, start: 20_000, size: 700, uuid: "new-1".into() };
        after["partitiontable"]["partitions"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "node": "/dev/sda4", "start": 20_000, "size": 700, "uuid": "NEW-1" }));
        assert!(untouched(&before, &after));
        assert_eq!(path_of(&after, &new), Ok("/dev/sda4".into()));
        assert_eq!(undo("/dev/sda", &after, &[new.clone()]).unwrap(), ["sfdisk", "--lock=yes", "--delete", "/dev/sda", "4"]);
        assert_eq!(undo("/dev/sda", &before, &[new.clone()]), None, "without new partitions nothing is deleted");

        let moved = NewPart { start: 20_001, ..new };
        assert!(path_of(&after, &moved).is_err());
        assert_eq!(undo("/dev/sda", &after, &[moved]), None);
        after["partitiontable"]["partitions"][1]["size"] = 499.into();
        assert!(!untouched(&before, &after));
        after["partitiontable"]["partitions"].as_array_mut().unwrap().remove(1);
        assert!(!untouched(&before, &after));
    }

    #[test]
    fn partition_numbers_come_from_the_path() {
        assert_eq!(number_of("/dev/sda12", "/dev/sda"), Some("12".into()));
        assert_eq!(number_of("/dev/nvme0n1p3", "/dev/nvme0n1"), Some("3".into()));
        assert_eq!(number_of("/dev/mmcblk0p1", "/dev/mmcblk0"), Some("1".into()));
        assert_eq!(number_of("/dev/sdb1", "/dev/sda"), None);
        assert_eq!(number_of("/dev/nvme0n12", "/dev/nvme0n1"), None);
    }

    #[test]
    fn a_password_is_never_an_argument() {
        for command in [encrypt("/dev/sda4", "u"), open("/dev/sda4")] {
            assert!(command.contains(&"--key-file=-".to_owned()));
        }
        assert!(encrypt("/dev/sda4", "u").ends_with(&["/dev/sda4".to_owned()]));
        assert_eq!(open("/dev/sda4").last().unwrap(), OPENED);
    }

    #[test]
    fn numbers_of_file_systems_have_the_form_that_each_tool_wants() {
        assert!(format_efi("/dev/sda2", "12AB-34CD").contains(&"12AB34CD".to_owned()));
        assert_eq!(format_boot("/dev/sda3", "u").last().unwrap(), "/dev/sda3");
        assert_eq!(format_root("/dev/mapper/system", "u").last().unwrap(), "/dev/mapper/system");
    }

    #[test]
    fn the_firmware_finds_the_start_files() {
        let whole = efi(Mode::Whole, false, true).unwrap();
        assert_eq!(whole, Efi { folder: "debian", signed: true, fallback: true });
        assert!(grub_for_uefi(&whole).contains(&"--force-extra-removable".to_owned()));

        let beside = efi(Mode::Beside, false, true).unwrap();
        let grub = grub_for_uefi(&beside);
        assert!(grub.contains(&"--bootloader-id=debian".to_owned()) && grub.contains(&"--uefi-secure-boot".to_owned()));
        assert!(!grub.contains(&"--force-extra-removable".to_owned()), "the fallback place may belong to Windows");
        assert!(firmware_entry("/dev/sda", "1", &beside).contains(&r"\EFI\debian\shimx64.efi".to_owned()));

        let other = efi(Mode::Beside, true, false).unwrap();
        assert_eq!((other.folder, other.signed), ("universal-os", false));
        assert!(firmware_entry("/dev/sda", "1", &other).contains(&r"\EFI\universal-os\grubx64.efi".to_owned()));
        assert!(efi(Mode::Beside, true, true).unwrap_err().contains("Secure Boot"));
    }
}
