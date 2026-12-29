//! The end of the live system. People take the medium away as soon as the screen is black, and the end is
//! not over by then. Whatever is not in memory can no longer be read, and then nothing goes on. This part
//! is in memory as a whole. It waits, and turns the computer off or starts it again when nobody else can.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::os::fd::AsRawFd;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::os::unix::net::{SocketAddr, UnixDatagram};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

const MEDIUM: &str = "/run/live/medium";
/// How long the usual end may still take without the medium.
const PATIENCE: Duration = Duration::from_secs(6);
/// Other disks can have much to write.
const WRITING: Duration = Duration::from_secs(120);
const DRIVE_STATUS: libc::c_ulong = 0x5326;
const NO_DISC: i32 = 1;
const OPEN: i32 = 2;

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
        let drive = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(mounted_at(&mounts, MEDIUM)?).ok()?;
        let number = drive.metadata().ok()?.rdev();
        let place = PathBuf::from(format!("/sys/dev/block/{}:{}", libc::major(number), libc::minor(number)));
        place.exists().then_some(Medium { drive, place })
    }

    fn is_gone(&self) -> bool {
        // Only drives for discs answer this. All others say that they do not know the question.
        let status = unsafe { libc::ioctl(self.drive.as_raw_fd(), DRIVE_STATUS, 0) };
        status == NO_DISC || status == OPEN || fs::symlink_metadata(&self.place).is_err()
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
    // This thread has its own memory from here on, and nothing has to be read for it later.
    let (begin, wait) = mpsc::channel::<()>();
    let (tell, written) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        if wait.recv().is_ok() {
            unsafe { libc::sync() };
            let _ = tell.send(());
        }
    });
    // A medium that is missing already is no reason to hurry the others.
    let Some(medium) = medium else { return ready().map_err(|error| error.to_string()) };
    let _ = medium.is_gone();
    ready().map_err(|error| error.to_string())?;
    while !medium.is_gone() {
        std::thread::sleep(Duration::from_millis(200));
    }
    std::thread::sleep(PATIENCE);
    let _ = begin.send(());
    let _ = written.recv_timeout(WRITING);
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
        let file = || File::open("/dev/null").unwrap();
        assert!(!Medium { drive: file(), place: "/sys".into() }.is_gone());
        assert!(Medium { drive: file(), place: "/sys/dev/block/999:999".into() }.is_gone());
    }

    #[test]
    fn only_two_ways_to_end() {
        assert!(run("").is_err() && run("stop").is_err());
    }

    #[test]
    fn each_end_has_its_unit() {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../image/config/includes.chroot/etc/systemd/system");
        for (what, target) in [("restart", "reboot"), ("off", "poweroff")] {
            let unit = fs::read_to_string(format!("{folder}/universal-os-leave-{what}.service")).unwrap();
            assert!(unit.contains(&format!("installer leave {what}\n")) && unit.contains(&format!("WantedBy={target}.target\n")), "{what}");
        }
    }
}
