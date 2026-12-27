//! Listens to the buttons of a mouse that the compositor has no name for, while somebody has given
//! work to one of them, or looks for one in System Settings. Only the number of such a button is
//! told: no other button, no key and no movement. The mouse stays free for everybody else.

use crate::mouse::{name_of, Device};
use crate::password;
use crate::run::Answer;
use crate::socket::Caller;
use serde_json::Value;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::time::{Duration, Instant};

const DEVICES: &str = "/dev/input";
const SEAT: &str = "/run/systemd/seats/seat0";
/// An event is the time in 16 bytes, its kind, its code and its value.
const EVENT: usize = 24;
const EV_KEY: u16 = 1;
const EV_REL: u32 = 2;
const EV_ABS: u32 = 3;
const EV_MSC: u32 = 4;

/// What the kernel leaves out for us, as linux/input.h has it.
#[repr(C)]
struct Mask {
    kind: u32,
    size: u32,
    codes: u64,
}
const SET_MASK: libc::Ioctl = (1_u64 << 30 | (size_of::<Mask>() as u64) << 16 | (b'E' as u64) << 8 | 0x93) as libc::Ioctl;

/// Without the movements, nothing here wakes up while the mouse only moves.
fn leave_out_moves(file: &File) {
    for kind in [EV_REL, EV_ABS, EV_MSC] {
        let mask = Mask { kind, size: 0, codes: 0 };
        // An older kernel sends them all. They are left out below, too.
        unsafe { libc::ioctl(file.as_raw_fd(), SET_MASK, &mask) };
    }
}

/// The names of the buttons that went down.
fn pressed(bytes: &[u8]) -> Vec<String> {
    let two = |event: &[u8], at: usize| u16::from_ne_bytes([event[at], event[at + 1]]);
    let is_down = |event: &[u8]| two(event, 16) == EV_KEY && event[20..24] == 1_i32.to_ne_bytes();
    bytes.chunks_exact(EVENT).filter(|event| is_down(event)).filter_map(|event| name_of(two(event, 18))).collect()
}

struct Mouse {
    name: String,
    file: File,
}

impl Mouse {
    fn open(name: &str) -> Option<Self> {
        if !Device::read(&Path::new("/sys/class/input").join(name).join("device")).has_more() {
            return None;
        }
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(Path::new(DEVICES).join(name)).ok()?;
        leave_out_moves(&file);
        Some(Mouse { name: name.to_owned(), file })
    }

    /// None when the mouse is gone.
    fn read(&mut self) -> Option<Vec<String>> {
        let mut bytes = [0; EVENT * 32];
        match self.file.read(&mut bytes) {
            Ok(0) => None,
            Ok(size) => Some(pressed(&bytes[..size])),
            Err(error) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => Some(Vec::new()),
            Err(_) => None,
        }
    }
}

fn find_new(mice: &mut Vec<Mouse>) {
    for entry in fs::read_dir(DEVICES).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("event") && !mice.iter().any(|mouse| mouse.name == name) {
            mice.extend(Mouse::open(&name));
        }
    }
}

/// Says when a mouse comes.
fn watch() -> std::io::Result<File> {
    let number = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
    if number < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let file = unsafe { File::from_raw_fd(number) };
    unsafe { libc::inotify_add_watch(number, c"/dev/input".as_ptr(), libc::IN_CREATE | libc::IN_ATTRIB) };
    Ok(file)
}

fn is_active(seat: &str, uid: u32) -> bool {
    seat.lines().any(|line| line.strip_prefix("ACTIVE_UID=") == Some(uid.to_string().as_str()))
}

/// The mouse belongs to the desktop that is on the displays, unless its screen is locked.
fn may_hear(uid: u32) -> bool {
    !password::is_locked(uid) && fs::read_to_string(SEAT).is_ok_and(|seat| is_active(&seat, uid))
}

/// Tells about each press until the caller leaves, or for so many seconds.
pub fn follow(caller: &mut Caller, seconds: Option<u64>) -> Answer<Value> {
    let end = seconds.map(|seconds| Instant::now() + Duration::from_secs(seconds.min(60)));
    let mut news = watch().map_err(|error| error.to_string())?;
    let mut mice = Vec::new();
    find_new(&mut mice);
    loop {
        let left = end.map(|end| end.saturating_duration_since(Instant::now()).as_millis() as i32);
        if left == Some(0) {
            return Ok(Value::Null);
        }
        let numbers = [caller.number(), news.as_raw_fd()].into_iter().chain(mice.iter().map(|mouse| mouse.file.as_raw_fd()));
        let mut asked: Vec<libc::pollfd> = numbers.map(|fd| libc::pollfd { fd, events: libc::POLLIN, revents: 0 }).collect();
        unsafe { libc::poll(asked.as_mut_ptr(), asked.len() as libc::nfds_t, left.unwrap_or(-1)) };
        // Nothing more is said after the request, so this is the end of the line.
        if asked[0].revents != 0 {
            return Ok(Value::Null);
        }
        let mut heard = Vec::new();
        mice.retain_mut(|mouse| mouse.read().map(|names| heard.extend(names)).is_some());
        if !heard.is_empty() && may_hear(caller.uid) && !heard.into_iter().all(|name| caller.tell(name.into())) {
            return Ok(Value::Null);
        }
        let mut names = [0; 4096];
        if news.read(&mut names).is_ok() {
            find_new(&mut mice);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(kind: u16, code: u16, value: i32) -> Vec<u8> {
        [&[0; 16][..], &kind.to_ne_bytes(), &code.to_ne_bytes(), &value.to_ne_bytes()].concat()
    }

    #[test]
    fn only_unusual_buttons_that_go_down_are_told() {
        // Left, a movement, two unusual ones, one that is let go, and a letter.
        let all = [event(1, 0x110, 1), event(2, 0, 5), event(1, 0x118, 1), event(1, 0x11a, 1), event(1, 0x118, 0), event(1, 30, 1), event(0, 0, 0)];
        assert_eq!(pressed(&all.concat()), ["button-9", "button-11"]);
        assert!(pressed(&[0; 7]).is_empty());
    }

    #[test]
    fn the_mouse_belongs_to_the_desktop_on_the_displays() {
        let seat = "# private\nIS_SEAT0=1\nACTIVE=c2\nACTIVE_UID=1001\nSESSIONS=c1 c2\nUIDS=1000 1001\n";
        assert!(is_active(seat, 1001) && !is_active(seat, 1000) && !is_active("", 1000));
    }

    #[test]
    fn the_number_of_the_kernel_is_right() {
        assert_eq!(SET_MASK as u32, 0x4010_4593);
    }
}
