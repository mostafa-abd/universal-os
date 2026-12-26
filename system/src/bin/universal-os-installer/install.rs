//! Does the installation. This is the only file here that changes a disk, and it does so only
//! with commands from `plan` and `target`, after `check` has looked at the disk once more.

use crate::disks::{self, Disk};
use crate::luks;
use crate::networks;
use crate::plan::{self, Command, Efi, Ids, NewPart, Role};
use crate::request::{Mode, Request};
use crate::run::{run, run_with, Answer};
use crate::stage::Stage;
use crate::{has_windows, joined, swap, target, updates};
use serde_json::Value;
use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::{symlink, OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

/// Made by systemd for this service, and gone with it. Its mounts are seen by nobody else.
pub const FOLDER: &str = "/run/universal-os-installer";
pub const TARGET: &str = "/run/universal-os-installer/target";
const MEDIUM: &str = "/run/live/medium/live";
const SECURE_BOOT: &str = "/sys/firmware/efi/efivars/SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c";
const INITRAMFS_CONF: &str = "etc/initramfs-tools/update-initramfs.conf";
/// The signed programs, GRUB and room for their next version.
const EFI_ROOM: u64 = 24 * 1024 * 1024;

/// Hears the name of a step and how much is done in all, in percent.
pub type Tell<'a> = &'a dyn Fn(&'static str, u8);

pub fn go(command: &Command, input: Option<&str>, minutes: u64, problem: &str) -> Answer<String> {
    let args: Vec<&str> = command[1..].iter().map(String::as_str).collect();
    run_with(&command[0], &args, input, minutes * 60).map_err(|reason| {
        // The journal gets the reason, and never the input.
        eprintln!("{} failed: {reason}", command[0]);
        format!("{problem} ({}: {reason})", command[0])
    })
}

fn inside(command: &Command, input: Option<&str>, minutes: u64, problem: &str) -> Answer<String> {
    let mut whole = vec!["chroot".to_owned(), TARGET.to_owned()];
    whole.extend(command.iter().cloned());
    go(&whole, input, minutes, problem)
}

fn why(problem: &str) -> impl Fn(std::io::Error) -> String + '_ {
    move |error| format!("{problem} ({error})")
}

pub fn new_uuid() -> String {
    // The kernel makes a new one for every reading.
    fs::read_to_string("/proc/sys/kernel/random/uuid").expect("the kernel gives numbers").trim().to_owned()
}

/// "1234-ABCD", from the start of a longer number.
fn short_id(uuid: &str) -> String {
    format!("{}-{}", &uuid[..4], &uuid[4..8]).to_uppercase()
}

/* ---------- Before anything changes ---------- */

fn chosen(request: &Request) -> Answer<Disk> {
    let disks = disks::now()?;
    disks::choose(&disks, &request.disk, request.size, &request.state, request.removable).cloned()
}

/// The disk that is written is the one that was looked at, or none.
fn still(before: &Disk, now: Disk) -> Answer<Disk> {
    if now.path == before.path { Ok(now) } else { Err(disks::CHANGED.into()) }
}

/// Asks the kernel for the disk alone. It says no while anything on it is mounted or open.
fn is_free(disk: &str) -> Answer<()> {
    let opened = fs::OpenOptions::new().read(true).custom_flags(libc::O_EXCL | libc::O_CLOEXEC).open(disk);
    opened.map(drop).map_err(|_| "This disk is in use right now".into())
}

/// EFI/debian belongs to somebody else, unless it is left from a Universal OS that is gone.
fn is_taken(folder_exists: bool, mark: Option<&str>, disk: &Disk) -> bool {
    let left_over = mark.is_some_and(|boot| !disk.parts.iter().any(|part| part.uuid == boot.trim()));
    folder_exists && !left_over
}

fn free_bytes(place: &str) -> u64 {
    let path = std::ffi::CString::new(place).unwrap_or_default();
    let mut about = unsafe { std::mem::zeroed::<libc::statvfs>() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut about) } != 0 {
        return 0;
    }
    about.f_bavail * about.f_frsize
}

/// Looks into the EFI partition that is already there, without changing it.
fn look_at_efi(disk: &Disk) -> Answer<Efi> {
    let part = disks::efi_part(disk).ok_or("This disk has no EFI partition for starting the computer")?;
    let place = format!("{FOLDER}/efi");
    fs::create_dir_all(&place).map_err(why("The EFI partition could not be read"))?;
    let mount = plan::mount("vfat", "ro,nosuid,nodev,noexec", &part.path, &place);
    go(&mount, None, 1, "The EFI partition could not be read")?;
    let mark = fs::read_to_string(format!("{place}/{MARK}")).ok();
    let taken = is_taken(Path::new(&place).join("EFI/debian").exists(), mark.as_deref(), disk);
    let room = free_bytes(&place);
    run("umount", &[&place], 60)?;
    if room < EFI_ROOM {
        return Err("The EFI partition of this disk is full".into());
    }
    // Four bytes of attributes come before the value.
    let secure_boot = fs::read(SECURE_BOOT).is_ok_and(|bytes| bytes.get(4) == Some(&1));
    plan::efi(Mode::Beside, taken, secure_boot)
}

/// Says which system the folder belongs to: the number of its /boot.
const MARK: &str = "EFI/debian/universal-os";

struct Plan {
    disk: Disk,
    /// The partition table as it was. Empty when the disk is erased.
    before: Value,
    parts: Vec<NewPart>,
    efi: Efi,
    ids: Ids,
    squashfs: String,
    /// Whether a Windows stays in this computer.
    windows: bool,
    /// Only in `Mode::Replace`.
    swap: Option<swap::Swap>,
}

impl Plan {
    /// The disk has no EFI partition of another system to share.
    fn has_own_start(&self) -> bool {
        self.parts.iter().any(|part| part.role == Role::Efi)
    }
}

/// Works out everything and finds every reason not to start. Changes nothing.
fn check(request: &Request) -> Answer<Plan> {
    let squashfs = format!("{MEDIUM}/filesystem.squashfs");
    if !Path::new(&squashfs).is_file() {
        return Err("The installation medium was not found".into());
    }
    if !Path::new("/usr/share/zoneinfo").join(&request.zone).is_file() {
        return Err("Unknown time zone".into());
    }
    let disk = chosen(request)?;
    is_free(&disk.path)?;
    let luks = if request.encrypt { new_uuid() } else { String::new() };
    let mut ids = Ids { root: new_uuid(), luks, boot: new_uuid(), efi: short_id(&new_uuid()) };
    let mut swap = None;
    let (before, parts, efi) = match request.mode {
        Mode::Whole => {
            (Value::Null, plan::whole(disk.size, disk.sector, &mut new_uuid)?, plan::efi(Mode::Whole, false, false)?)
        }
        Mode::Beside => {
            let gap = disk.beside.clone()?;
            ids.efi = disks::efi_part(&disk).map(|part| part.uuid.clone()).unwrap_or_default();
            (disks::table_of(&disk.path)?, plan::beside(gap, disk.sector, &mut new_uuid)?, look_at_efi(&disk)?)
        }
        Mode::Replace => {
            let looked = swap::check(request, &disk, &disks::now()?)?;
            let shares = looked.shares_efi();
            let efi = if shares { look_at_efi(&disk)? } else { plan::efi(Mode::Whole, false, false)? };
            if shares {
                ids.efi = disks::efi_part(&disk).map(|part| part.uuid.clone()).unwrap_or_default();
            }
            let parts = looked.parts().to_vec();
            swap = Some(looked);
            (Value::Null, parts, efi)
        }
    };
    let erased = (request.mode == Mode::Whole).then_some(disk.path.as_str());
    let windows = disks::windows_stays(&disks::now()?, erased, &|part| has_windows::holds(&part.path, &part.format, Path::new(FOLDER)) != Some(false));
    // Time has passed. The disk that is written is the one that the user saw, or none.
    let disk = still(&disk, chosen(request)?)?;
    is_free(&disk.path)?;
    Ok(Plan { disk, before, parts, efi, ids, squashfs, windows, swap })
}

/* ---------- The disk ---------- */

pub fn settle() {
    let _ = run("udevadm", &["settle", "--timeout=20"], 30);
}

/// A partition that was just made can need a moment.
pub fn wait_for(path: &str) -> Answer<()> {
    for _ in 0..100 {
        if Path::new(path).exists() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("A new partition did not appear".into())
}

struct Paths {
    efi: String,
    boot: String,
    root: String,
}

fn divide(plan: &Plan, mode: Mode) -> Answer<Paths> {
    let problem = "The disk could not be divided";
    go(&plan::write_table(mode, &plan.disk.path), Some(&plan::script(mode, &plan.parts)), 3, problem)?;
    settle();
    let after = disks::table_of(&plan.disk.path)?;
    if mode == Mode::Beside && !plan::untouched(&plan.before, &after) {
        return Err("The new partition table is not as planned".into());
    }
    let path = |role: Role| -> Answer<String> {
        let part = plan.parts.iter().find(|part| part.role == role).ok_or("A partition is missing in the plan")?;
        let path = plan::path_of(&after, part)?;
        wait_for(&path).map(|()| path)
    };
    let efi = match mode {
        Mode::Whole => path(Role::Efi)?,
        _ => disks::efi_part(&plan.disk).map(|part| part.path.clone()).ok_or("The EFI partition is no longer available")?,
    };
    Ok(Paths { efi, boot: path(Role::Boot)?, root: path(Role::Root)? })
}

/// The same with the new table on the disk that is put together. The real one keeps its own.
fn divide_stage(plan: &Plan, swap: &swap::Swap, stage: &Stage) -> Answer<Paths> {
    let after = swap.divide(&stage.disk)?;
    let path = |role: Role| -> Answer<String> {
        let part = plan.parts.iter().find(|part| part.role == role).ok_or("A partition is missing in the plan")?;
        let path = plan::path_of(&after, part)?;
        wait_for(&path)?;
        go(&plan::clear(&path), None, 2, "The disk could not be prepared")?;
        Ok(path)
    };
    let efi = if plan.has_own_start() {
        path(Role::Efi)?
    } else {
        let old = disks::efi_part(&plan.disk).ok_or("The EFI partition is no longer available")?;
        swap.on_stage(&old.path, &plan.disk.path, &stage.disk)?
    };
    Ok(Paths { efi, boot: path(Role::Boot)?, root: path(Role::Root)? })
}

fn format(plan: &Plan, paths: &Paths, request: &Request, tell: Tell) -> Answer<String> {
    let device = if request.encrypt {
        tell("encrypt", 4);
        let problem = "The disk could not be encrypted";
        go(&plan::encrypt(&paths.root, &plan.ids.luks), Some(&request.password), 5, problem)?;
        if let Some(key) = &request.key {
            let day = run("date", &["+%F"], 5)?;
            luks::set_recovery_key(&paths.root, &request.password, key, day.trim())
                .map_err(|reason| format!("{problem}. {reason}"))?;
        }
        go(&plan::open(&paths.root), Some(&request.password), 5, problem)?;
        format!("/dev/mapper/{}", plan::OPENED)
    } else {
        paths.root.clone()
    };
    tell("format", 7);
    let problem = "The disk could not be prepared";
    if plan.has_own_start() {
        go(&plan::format_efi(&paths.efi, &plan.ids.efi), None, 5, problem)?;
    }
    go(&plan::format_boot(&paths.boot, &plan.ids.boot), None, 5, problem)?;
    go(&plan::format_root(&device, &plan.ids.root), None, 5, problem)?;
    if plan.swap.is_some() && request.encrypt {
        joined::prepare(&device)?;
    }
    settle();
    Ok(device)
}

fn mount_all(device: &str, paths: &Paths) -> Answer<()> {
    let problem = "The new disk could not be opened";
    let folder = |path: &str| fs::create_dir_all(format!("{TARGET}/{path}")).map_err(why(problem));
    let mount = |kind: &str, options: &str, device: &str, path: &str| {
        folder(path)?;
        go(&plan::mount(kind, options, device, &format!("{TARGET}/{path}")), None, 2, problem).map(drop)
    };
    mount("btrfs", plan::ROOT_OPTIONS, device, "")?;
    for name in ["@", "@home", "@snapshots"] {
        run("btrfs", &["subvolume", "create", &format!("{TARGET}/{name}")], 60).map_err(|reason| format!("{problem} ({reason})"))?;
    }
    run("umount", &[TARGET], 60)?;
    mount("btrfs", &format!("{},subvol=@", plan::ROOT_OPTIONS), device, "")?;
    mount("btrfs", &format!("{},subvol=@home", plan::ROOT_OPTIONS), device, "home")?;
    mount("ext4", "noatime", &paths.boot, "boot")?;
    mount("vfat", "umask=0077", &paths.efi, "boot/efi")
}

/* ---------- The system ---------- */

const COPY_FROM: u8 = 9;
const COPY_TO: u8 = 58;

fn copy(squashfs: &str, tell: Tell) -> Answer<()> {
    let problem = "The system could not be copied";
    let command = plan::unpack(squashfs, TARGET);
    let mut child = std::process::Command::new(&command[0])
        .args(&command[1..])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        // Goes to the journal.
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(why(problem))?;
    if let Some(output) = child.stdout.take() {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Ok(percent) = line.trim().parse::<u32>() {
                tell("copy", COPY_FROM + (percent.min(100) * u32::from(COPY_TO - COPY_FROM) / 100) as u8);
            }
        }
    }
    let status = child.wait().map_err(why(problem))?;
    if status.success() { Ok(()) } else { Err(format!("{problem}. The medium may be damaged")) }
}

/// Writes a file of the new system. A link in its place is replaced, because it could lead out.
fn write(path: &str, text: &str, mode: u32) -> Answer<()> {
    let problem = "The settings could not be written";
    let full = Path::new(TARGET).join(path);
    if let Some(folder) = full.parent() {
        fs::create_dir_all(folder).map_err(why(problem))?;
    }
    if full.is_symlink() {
        fs::remove_file(&full).map_err(why(problem))?;
    }
    fs::write(&full, text).map_err(why(problem))?;
    fs::set_permissions(&full, fs::Permissions::from_mode(mode)).map_err(why(problem))
}

fn remove(path: &str) -> Answer<()> {
    let full = Path::new(TARGET).join(path);
    let result = match full.symlink_metadata() {
        Err(_) => return Ok(()),
        Ok(about) if about.is_dir() => fs::remove_dir_all(&full),
        Ok(_) => fs::remove_file(&full),
    };
    result.map_err(why("The settings could not be written"))
}

fn configure(plan: &Plan, request: &Request) -> Answer<()> {
    let day = run("date", &["+%F"], 5)?;
    let machine = new_uuid().replace('-', "");
    for path in target::UNWANTED {
        remove(path)?;
    }
    remove("var/lib/dbus/machine-id")?;
    for file in target::files(request, &plan.ids, Some(&plan.efi), plan.windows, &machine, day.trim()) {
        write(file.path, &file.text, 0o644)?;
    }
    remove("etc/localtime")?;
    symlink(format!("/usr/share/zoneinfo/{}", request.zone), format!("{TARGET}/etc/localtime"))
        .map_err(why("The settings could not be written"))?;
    // A network that is not known there can be joined again. That is no reason to stop.
    for (name, text) in networks::known(&Path::new("/").join(networks::FOLDER)) {
        if let Err(reason) = write(&format!("{}/{name}", networks::FOLDER), &text, 0o600) {
            eprintln!("A network was not kept: {reason}");
        }
    }
    keep_kernels()
}

/// The start files of the live system are on the medium, and may be missing in its copy.
fn keep_kernels() -> Answer<()> {
    let folders = fs::read_dir(format!("{TARGET}/usr/lib/modules")).map_err(why("The system has no kernel"))?;
    let mut found = 0;
    for version in folders.flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()) {
        let kernel = format!("{TARGET}/boot/vmlinuz-{version}");
        if !Path::new(&kernel).exists() {
            let on_medium = [format!("{MEDIUM}/vmlinuz-{version}"), format!("{MEDIUM}/vmlinuz")];
            let source = on_medium.iter().find(|path| Path::new(path).is_file()).ok_or("The system has no kernel")?;
            fs::copy(source, &kernel).map_err(why("The kernel could not be copied"))?;
        }
        found += 1;
    }
    if found == 0 { Err("The system has no kernel".into()) } else { Ok(()) }
}

/// Programs inside the new system need to see the disks and the kernel.
fn enter() -> Answer<()> {
    let problem = "The new system could not be opened";
    let commands: [&[&str]; 5] = [
        // "slave", so that taking them away again does not reach the originals.
        &["mount", "--rbind", "--make-rslave", "/dev", "/dev"],
        &["mount", "--rbind", "--make-rslave", "/sys", "/sys"],
        &["mount", "-t", "proc", "proc", "/proc"],
        &["mount", "-t", "tmpfs", "tmpfs", "/run"],
        &["mount", "--rbind", "--make-rslave", "/run/udev", "/run/udev"],
    ];
    for command in commands {
        let (place, start) = command.split_last().unwrap();
        let place = format!("{TARGET}{place}");
        fs::create_dir_all(&place).map_err(why(problem))?;
        let mut command: Command = start.iter().map(|part| (*part).to_owned()).collect();
        command.push(place);
        go(&command, None, 1, problem)?;
    }
    Ok(())
}

fn set_up(request: &Request, tell: Tell) -> Answer<()> {
    let problem = "The new system could not be set up";
    let conf = format!("{TARGET}/{INITRAMFS_CONF}");
    let normal = fs::read_to_string(&conf).map_err(why(problem))?;
    // Removing packages would build the start image, which is built once at the end.
    write(INITRAMFS_CONF, "update_initramfs=no\n", 0o644)?;
    for command in target::settle(request) {
        inside(&command, None, 10, problem)?;
    }
    write(INITRAMFS_CONF, &normal, 0o644)?;
    inside(&vec!["chpasswd".to_owned()], Some(&target::password_line(request)), 2, "The password was not accepted")?;
    tell("start", 62);
    let build = ["update-initramfs", "-c", "-k", "all"].map(str::to_owned).to_vec();
    inside(&build, None, 40, "The start image could not be built").map(drop)
}

/// `disk` is the real one, or the one that is put together.
fn make_startable(plan: &Plan, disk: &str) -> Answer<()> {
    let problem = "The start of the computer could not be set up";
    if plan.has_own_start() {
        inside(&plan::grub_for_bios(disk), None, 10, problem)?;
    }
    inside(&plan::grub_for_uefi(&plan.efi), None, 10, problem)?;
    if plan.efi.signed {
        write(&format!("boot/efi/{MARK}"), &format!("{}\n", plan.ids.boot), 0o644)?;
    }
    inside(&vec!["update-grub".to_owned()], None, 10, problem).map(drop)
}

/// The start menu of the firmware, on the real disk.
fn tell_firmware(plan: &Plan, efi: &str, disk: &str) -> Answer<()> {
    if !disks::started_with_uefi() {
        return Ok(());
    }
    let number = plan::number_of(efi, disk).ok_or("The start of the computer could not be set up")?;
    let entry = go(&plan::firmware_entry(&plan.disk.path, &number, &plan.efi), None, 2, "The firmware did not add the new system to its start menu");
    // Its own EFI partition also has the place that every firmware tries.
    if plan.has_own_start() { Ok(()) } else { entry.map(drop) }
}

/* ---------- All of it ---------- */

fn clean_up() {
    if run("umount", &["--recursive", TARGET], 120).is_err() {
        let _ = run("umount", &["--recursive", "--lazy", TARGET], 60);
    }
    let close = plan::close();
    if !Path::new("/dev/mapper").join(plan::OPENED).exists() {
        return;
    }
    for _ in 0..10 {
        if go(&close, None, 1, "").is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

/// Everything on the new partitions. `disk` is the real one, or the one that is put together.
fn fill(plan: &Plan, disk: &str, paths: &Paths, request: &Request, tell: Tell) -> Answer<()> {
    let device = format(plan, paths, request, tell)?;
    mount_all(&device, paths)?;
    tell("copy", COPY_FROM);
    copy(&plan.squashfs, tell)?;
    tell("settle", COPY_TO);
    configure(plan, request)?;
    enter()?;
    set_up(request, tell)?;
    tell("start", 70);
    make_startable(plan, disk)
}

fn change(plan: &Plan, request: &Request, tell: Tell) -> Answer<&'static str> {
    tell("divide", 2);
    let paths = divide(plan, request.mode)?;
    fill(plan, &plan.disk.path, &paths, request, tell)?;
    tell_firmware(plan, &paths.efi, &plan.disk.path)?;
    unsafe { libc::sync() };
    // From here on, the new system starts, whatever happens to the network or the power.
    let news = if request.updates { updates::bring(TARGET, tell) } else { "off" };
    tell("finish", 98);
    unsafe { libc::sync() };
    Ok(news)
}

/// Windows starts as before until the new table takes over, which is the last thing that happens.
fn change_windows(plan: &Plan, swap: &swap::Swap, request: &Request, tell: Tell) -> Answer<&'static str> {
    swap.make_room(tell)?;
    tell("divide", 3);
    let stage = Stage::build(&plan.disk.path, &swap.ends, Path::new(FOLDER))?;
    let filled = divide_stage(plan, swap, &stage).and_then(|paths| {
        fill(plan, &stage.disk, &paths, request, tell)?;
        let news = if request.updates { updates::bring(TARGET, tell) } else { "off" };
        tell("finish", 98);
        swap.leave_notes(Path::new(TARGET))?;
        let efi = plan::number_of(&paths.efi, &stage.disk).ok_or("The EFI partition is no longer available")?;
        Ok((news, efi))
    });
    // Also after an error, and before the stage goes: with something open on it, it stays and holds the
    // disk, and Windows cannot get its space back.
    clean_up();
    let (news, efi) = filled?;
    let new = stage.finish(&swap.ends)?;
    swap.take_over(&new)?;
    tell_firmware(plan, &crate::replace::node(&plan.disk.path, efi.parse().unwrap_or(0)), &plan.disk.path)?;
    unsafe { libc::sync() };
    Ok(news)
}

/// Keeps the computer awake and on for as long as this is not dropped.
struct Awake(Option<std::process::Child>);

impl Awake {
    fn start() -> Self {
        let why = ["--who=Universal OS", "--why=The system is being installed", "--mode=block"];
        // "cat" ends as soon as nothing holds its input any more.
        let child = std::process::Command::new("systemd-inhibit")
            .arg("--what=shutdown:sleep:idle:handle-lid-switch")
            .args(why)
            .arg("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn();
        Awake(child.ok())
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        if let Some(child) = &mut self.0 {
            // Waiting closes the input first.
            let _ = child.wait();
        }
    }
}

/// Answers what became of the updates.
pub fn install(request: &Request, tell: Tell) -> Answer<&'static str> {
    let _awake = Awake::start();
    tell("check", 0);
    let plan = check(request).map_err(|reason| format!("{reason}. Nothing was changed on the disk"))?;
    eprintln!("Installing on {} ({}, {:?})", plan.disk.path, plan.disk.id, request.mode);
    let result = match &plan.swap {
        Some(swap) => change_windows(&plan, swap, request, tell),
        None => change(&plan, request, tell),
    };
    clean_up();
    result.map_err(|reason| match request.mode {
        Mode::Replace => {
            let undone = plan.swap.as_ref().is_some_and(|swap| swap.give_back().is_ok());
            let end = if undone { "Windows and all files are unchanged" } else { "Windows still starts, but its drive is smaller. Choose Go Back to Windows on the page about the disks" };
            format!("{reason}. {end}")
        }
        Mode::Whole => format!("{reason}. The disk is already erased. You can try again"),
        Mode::Beside => {
            let table = disks::table_of(&plan.disk.path).unwrap_or_default();
            let undone = match plan::undo(&plan.disk.path, &table, &plan.parts) {
                Some(undo) => go(&undo, None, 2, "").is_ok(),
                None => true,
            };
            let end = if undone { "The space on the disk is free again" } else { "The new partitions are still there" };
            format!("{reason}. {end}, and everything else is as it was")
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::disks::{parse, Extra};
    use serde_json::json;

    #[test]
    fn a_folder_of_another_debian_is_left_alone() {
        let list = json!({ "blockdevices": [{ "kname": "sda", "type": "disk", "size": 1, "children": [
            { "type": "part", "uuid": "1111" },
        ] }] });
        let disk = &parse(&list, &[], &|_| Extra::default())[0];
        assert!(!is_taken(false, None, disk));
        assert!(is_taken(true, None, disk));
        assert!(is_taken(true, Some("1111\n"), disk), "this Universal OS is still there");
        assert!(!is_taken(true, Some("2222\n"), disk), "that one is gone");
    }

    /// What was found on it names its partitions, and another disk can have that name by now.
    #[test]
    fn a_disk_that_got_another_name_while_it_was_looked_at_is_not_written() {
        let named = |name: &str| parse(&json!({ "blockdevices": [{ "kname": name, "path": format!("/dev/{name}"), "type": "disk", "size": 1 }] }), &[], &|_| Extra::default()).remove(0);
        assert_eq!(still(&named("sdb"), named("sdb")).unwrap().path, named("sdb").path);
        assert_eq!(still(&named("sdb"), named("sdc")).unwrap_err(), disks::CHANGED);
    }

    #[test]
    fn numbers_have_the_right_form() {
        assert_eq!(short_id("12ab34cd-0000-0000-0000-000000000000"), "12AB-34CD");
        let (first, second) = (new_uuid(), new_uuid());
        assert!(first != second && first.len() == 36);
    }

    /// The installation fails while its partitions are open. UOS_DISK is a disk that a script has made.
    #[test]
    #[ignore = "changes the disk that UOS_DISK names"]
    fn trial_of_a_failure() {
        fs::create_dir_all(FOLDER).unwrap();
        let path = std::env::var("UOS_DISK").unwrap();
        assert!(path.starts_with("/dev/loop"), "never a real disk");
        let disk = disks::made_up(&path).unwrap();
        let mut value = crate::request::tests::sample();
        (value["mode"], value["windows"], value["encrypt"]) = ("replace".into(), 2.into(), true.into());
        value["moving"] = json!({ "files": [] });
        let request = Request::read(&value, &[]).unwrap();
        let looked = swap::check(&request, &disk, &[]).unwrap();
        let ids = Ids { root: new_uuid(), luks: new_uuid(), boot: new_uuid(), efi: short_id(&new_uuid()) };
        let (parts, efi) = (looked.parts().to_vec(), plan::efi(Mode::Whole, false, false).unwrap());
        // There is no system to copy.
        let plan = Plan { disk, before: Value::Null, parts, efi, ids, squashfs: "/none".into(), windows: true, swap: Some(looked) };
        let swap = plan.swap.as_ref().unwrap();
        println!("{}", change_windows(&plan, swap, &request, &|step, _| println!("{step}")).unwrap_err());
        clean_up();
        swap.give_back().unwrap();
    }
}
