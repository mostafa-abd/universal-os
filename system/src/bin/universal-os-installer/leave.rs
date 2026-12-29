//! The end of the live system. People take the medium away as soon as the screen is black, and the end is
//! not over by then. Whatever is not in memory can no longer be read, and then nothing goes on. This part
//! is in memory as a whole. It waits, and turns the computer off or starts it again when nobody else can.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::process::Command;
use std::os::fd::AsRawFd;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::{SocketAddr, UnixDatagram};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

const MEDIUM: &str = "/run/live/medium";
/// How long the usual end may still take without the medium.
const PATIENCE: Duration = Duration::from_secs(6);
/// Other disks can have much to write. When nothing gets less for a while, nothing is written any more.
const WRITING: Duration = Duration::from_secs(120);
const STANDSTILL: Duration = Duration::from_secs(8);
/// How long the usual way to turn off may take before the one that asks no driver.
const LAST_WAY: Duration = Duration::from_secs(10);
const DRIVE_STATUS: libc::c_ulong = 0x5326;
const NO_DISC: i32 = 1;
const OPEN: i32 = 2;

/// What is read past every memory has to begin and end at such a place.
#[repr(align(4096))]
struct Block([u8; 4096]);

/// The drive with the medium, held open so that nothing has to be looked up later.
struct Medium {
    drive: File,
    /// Its place in the list of the kernel. A stick that was pulled out has none.
    place: PathBuf,
}

/// What "/proc/self/mounts" says is mounted there.
fn mounted_at<'a>(mounts: &'a str, place: &str) -> Option<&'a str> {
    let mut parts = mounts.lines().map(|line| line.split(' '));
    parts.find_map(|mut line| Some((line.next()?, line.next()?)).filter(|(_, at)| *at == place)).map(|(from, _)| from)
}

impl Medium {
    fn find() -> Option<Self> {
        let mounts = fs::read_to_string("/proc/self/mounts").ok()?;
        let drive = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK | libc::O_DIRECT).open(mounted_at(&mounts, MEDIUM)?).ok()?;
        let number = drive.metadata().ok()?.rdev();
        let place = PathBuf::from(format!("/sys/dev/block/{}:{}", libc::major(number), libc::minor(number)));
        place.exists().then_some(Medium { drive, place })
    }

    fn is_gone(&self) -> bool {
        // Only drives for discs answer this. All others say that they do not know the question.
        let status = unsafe { libc::ioctl(self.drive.as_raw_fd(), DRIVE_STATUS, 0) };
        if status >= 0 {
            return status == NO_DISC || status == OPEN;
        }
        // A card can leave its reader, and the reader stays.
        fs::symlink_metadata(&self.place).is_err() || self.drive.read_at(&mut Block([0; 4096]).0, 0).is_err()
    }

    /// Once can be an accident.
    fn wait_until_gone(&self) {
        let mut missed = 0;
        while missed < 3 {
            missed = if self.is_gone() { missed + 1 } else { 0 };
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

/// Tells systemd that the last steps can come.
fn ready() -> std::io::Result<()> {
    let Ok(name) = std::env::var("NOTIFY_SOCKET") else { return Ok(()) };
    let address = match name.strip_prefix('@') {
        Some(name) => SocketAddr::from_abstract_name(name)?,
        None => SocketAddr::from_pathname(name)?,
    };
    UnixDatagram::unbound()?.send_to_addr(b"READY=1", &address).map(drop)
}

/// How much waits to be written, from "/proc/meminfo".
fn unwritten(text: &str) -> u64 {
    let lines = text.lines().filter(|line| line.starts_with("Dirty:") || line.starts_with("Writeback:"));
    lines.filter_map(|line| line.split_whitespace().nth(1)?.parse::<u64>().ok()).sum()
}

/// Until everything is written, or until nothing gets on.
fn wait_for_writing(written: &mpsc::Receiver<()>) {
    let now = || unwritten(&fs::read_to_string("/proc/meminfo").unwrap_or_default());
    let (began, mut least, mut since) = (Instant::now(), u64::MAX, Instant::now());
    while began.elapsed() < WRITING && since.elapsed() < STANDSTILL {
        if written.recv_timeout(Duration::from_secs(1)).is_ok() {
            return;
        }
        let left = now();
        if left < least {
            (least, since) = (left, Instant::now());
        }
    }
}

/// Before the screen turns black, because people take the medium away then. Without `what` nothing ends.
pub fn prepare(what: Option<&str>) -> Result<(), String> {
    if !matches!(what, None | Some("restart" | "off")) {
        return Err("Unknown request".into());
    }
    let unit = |what: &str| format!("universal-os-leave-{what}.service");
    let ask = |order: &str, what: &str| match Command::new("systemctl").args([order, &unit(what)]).status() {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!("systemctl: {status}")),
        Err(error) => Err(error.to_string()),
    };
    for other in ["restart", "off"].into_iter().filter(|other| Some(*other) != what) {
        ask("stop", other)?;
    }
    what.map_or(Ok(()), |what| ask("start", what))
}

pub fn run(what: &str) -> Result<(), String> {
    let last = match what {
        "restart" => libc::RB_AUTOBOOT,
        "off" => libc::RB_POWER_OFF,
        _ => return Err("Unknown request".into()),
    };
    if unsafe { libc::mlockall(libc::MCL_CURRENT | libc::MCL_FUTURE) } != 0 {
        eprintln!("The end is not held in memory: {}", std::io::Error::last_os_error());
    }
    // Messages about what cannot be read any more help nobody who looks at the screen.
    if let Ok(mut level) = OpenOptions::new().write(true).open("/proc/sys/kernel/printk") {
        let _ = level.write_all(b"1");
    }
    let medium = Medium::find();
    // These threads have their own memory from here on, and nothing has to be read for them later.
    let (begin, wait) = mpsc::channel::<()>();
    let (tell, written) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        if wait.recv().is_ok() {
            unsafe { libc::sync() };
            let _ = tell.send(());
        }
    });
    // Asks no driver, so none that waits for the medium can hold it up.
    let by_force = OpenOptions::new().write(true).open("/proc/sysrq-trigger");
    let (end, wait) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        if wait.recv().is_ok() {
            std::thread::sleep(LAST_WAY);
            let _ = by_force.map(|mut file| file.write_all(if last == libc::RB_AUTOBOOT { b"b" } else { b"o" }));
        }
    });
    // A medium that is missing already is no reason to hurry the others.
    let Some(medium) = medium else { return ready().map_err(|error| error.to_string()) };
    let _ = medium.is_gone();
    ready().map_err(|error| error.to_string())?;
    medium.wait_until_gone();
    std::thread::sleep(PATIENCE);
    let _ = begin.send(());
    wait_for_writing(&written);
    let _ = end.send(());
    unsafe { libc::reboot(last) };
    Err(std::io::Error::last_os_error().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_drive_of_the_medium_is_found() {
        let mounts = "sysfs /sys sysfs rw 0 0\n/dev/sr0 /run/live/medium iso9660 ro 0 0\n/dev/loop0 /run/live/rootfs/filesystem.squashfs squashfs ro 0 0\n";
        assert_eq!(mounted_at(mounts, MEDIUM), Some("/dev/sr0"));
        assert_eq!(mounted_at("/dev/sdb1 /run/live/medium2 vfat rw 0 0\n", MEDIUM), None);
        assert_eq!(mounted_at("", MEDIUM), None);
    }

    #[test]
    fn a_stick_that_was_pulled_out_is_missed() {
        let file = |path: &str| File::open(path).unwrap();
        assert!(!Medium { drive: file("/dev/zero"), place: "/sys".into() }.is_gone());
        assert!(Medium { drive: file("/dev/zero"), place: "/sys/dev/block/999:999".into() }.is_gone());
        // A folder cannot be read, like a reader without its card.
        assert!(Medium { drive: file("/sys"), place: "/sys".into() }.is_gone());
    }

    #[test]
    fn only_two_ways_to_end() {
        assert!(run("").is_err() && run("stop").is_err());
        assert!(prepare(Some("")).is_err() && prepare(Some("off.service ssh")).is_err());
    }

    #[test]
    fn writing_ends_when_everything_is_written() {
        assert_eq!(unwritten("MemFree: 5 kB\nDirty:   120 kB\nWriteback:  4 kB\nWritebackTmp: 9 kB\n"), 124);
        assert_eq!(unwritten(""), 0);
        let (tell, written) = mpsc::channel();
        tell.send(()).unwrap();
        let began = Instant::now();
        wait_for_writing(&written);
        assert!(began.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn each_end_has_its_unit() {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../image/config/includes.chroot/etc/systemd/system");
        for (what, target) in [("restart", "reboot"), ("off", "poweroff")] {
            let unit = fs::read_to_string(format!("{folder}/universal-os-leave-{what}.service")).unwrap();
            // Anywhere else, systemd passes over it and ends the guard too early.
            assert!(unit.split("[Service]").next().unwrap().contains("\nSurviveFinalKillSignal=yes\n"), "{what}");
            assert!(unit.contains(&format!("installer leave {what}\n")) && unit.contains(&format!("WantedBy={target}.target\n")), "{what}");
        }
    }
}
