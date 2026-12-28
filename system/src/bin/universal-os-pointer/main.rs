//! Tells the start-up screen where the mouse is while it asks for the password of the disk. Plymouth
//! draws the screen, but knows no mouse. The file "unlock" starts this in the start image, and it
//! ends by itself as soon as the disk is open. Without it everything works, only without an arrow.
//!
//! The place goes to Plymouth as "status", because its page of text does not show those. Plymouth
//! remembers every new one, so there are only a few: see `words`. The theme puts them together
//! again: scripts/boot-theme.mjs.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::net::{SocketAddr, UnixStream};
use std::path::Path;
use std::thread::sleep;
use std::time::{Duration, Instant};

/// All mice together, as the kernel offers them. It gives distances also for those that name a place.
const MICE: &str = "/dev/input/mice";
/// What the kernel takes for the size of the screen when a mouse names a place.
const SIZES: &str = "/sys/module/mousedev/parameters";
const SCREEN: &str = "/sys/class/graphics/fb0/virtual_size";
const PLYMOUTH: &str = "/org/freedesktop/plymouthd";
/// The disk under this name is open: `OPENED` of the installer.
const OPENED: &str = "/dev/mapper/system";
/// One is enough, however often the password is asked.
const MARK: &str = "/run/universal-os/pointer";
/// The screen is drawn fifty times in a second.
const PAUSE: Duration = Duration::from_millis(20);
/// Nobody needs an arrow for longer, and a start that went wrong must not keep this forever.
const LONGEST: Duration = Duration::from_secs(4 * 3600);

/// The arrow, in points of the screen.
#[derive(Debug, PartialEq)]
struct Place {
    size: (i32, i32),
    at: (i32, i32),
}

impl Place {
    /// The kernel counts from the middle as well.
    fn new(size: (i32, i32)) -> Self {
        Self { size, at: (size.0 / 2, size.1 / 2) }
    }

    /// Three bytes: buttons and signs, to the right, up.
    fn moved(&mut self, packet: [u8; 3]) {
        let (right, up) = (i32::from(packet[1] as i8), i32::from(packet[2] as i8));
        self.at.0 = (self.at.0 + right).clamp(0, self.size.0 - 1);
        self.at.1 = (self.at.1 - up).clamp(0, self.size.1 - 1);
    }

    /// Across and down from 0 to 4095, each as two numbers below 64.
    fn words(&self) -> [String; 4] {
        let part = |at: i32, size: i32| at * 4095 / (size - 1);
        let (across, down) = (part(self.at.0, self.size.0), part(self.at.1, self.size.1));
        [
            format!("mouse-a{}", across / 64),
            format!("mouse-b{}", across % 64),
            format!("mouse-c{}", down / 64),
            format!("mouse-d{}", down % 64),
        ]
    }
}

/// "1920,1080"
fn screen_size(text: &str) -> Option<(i32, i32)> {
    let (width, height) = text.trim().split_once(',')?;
    let size = (width.parse().ok()?, height.parse().ok()?);
    ((2..=16384).contains(&size.0) && (2..=16384).contains(&size.1)).then_some(size)
}

/// "U": a new status. A byte 2 says that a text follows, then come its length and its end.
fn request(word: &str) -> Vec<u8> {
    let mut bytes = vec![b'U', 2, word.len() as u8 + 1];
    bytes.extend(word.as_bytes());
    bytes.push(0);
    bytes
}

struct Screen<S> {
    door: S,
    last: [String; 4],
    /// How often each word was sent.
    sent: BTreeMap<String, u32>,
}

impl<S: Read + Write> Screen<S> {
    fn new(door: S) -> Self {
        Self { door, last: Default::default(), sent: BTreeMap::new() }
    }

    fn send(&mut self, word: &str) -> io::Result<()> {
        self.door.write_all(&request(word))?;
        self.door.read_exact(&mut [0])?;
        *self.sent.entry(word.to_owned()).or_default() += 1;
        Ok(())
    }

    /// The theme moves the arrow at the last word, so that one always comes.
    fn show(&mut self, place: &Place) -> io::Result<()> {
        let words = place.words();
        if words == self.last {
            return Ok(());
        }
        for (i, word) in words.iter().enumerate() {
            if i == 3 || *word != self.last[i] {
                self.send(word)?;
            }
        }
        self.last = words;
        Ok(())
    }

    /// Plymouth learns from each status that came once how long a start takes. These say nothing
    /// about it. It leaves out what came twice.
    fn forget(&mut self) -> io::Result<()> {
        let once: Vec<String> = self.sent.iter().filter(|(_, &times)| times == 1).map(|(word, _)| word.clone()).collect();
        once.iter().try_for_each(|word| self.send(word))
    }
}

/// Everything that the mice have done since the last time.
fn read_mice(mice: &mut File, place: &mut Place) -> io::Result<()> {
    let mut packet = [0; 3];
    loop {
        match mice.read(&mut packet) {
            Ok(3) => place.moved(packet),
            Ok(_) => return Ok(()),
            Err(error) if error.kind() == ErrorKind::WouldBlock => return Ok(()),
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
}

fn wait_for(mice: &File) {
    let mut wait = libc::pollfd { fd: mice.as_raw_fd(), events: libc::POLLIN, revents: 0 };
    // SAFETY: one valid entry, and the call ends after a quarter of a second.
    unsafe { libc::poll(&mut wait, 1, 250) };
}

fn follow() -> io::Result<()> {
    let size = fs::read_to_string(SCREEN).ok().and_then(|text| screen_size(&text)).unwrap_or((1024, 768));
    // Has to be there before the mice are opened: they begin in the middle of it.
    fs::write(format!("{SIZES}/xres"), size.0.to_string())?;
    fs::write(format!("{SIZES}/yres"), size.1.to_string())?;
    let mut mice = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(MICE)?;
    let door = UnixStream::connect_addr(&SocketAddr::from_abstract_name(PLYMOUTH)?)?;
    door.set_read_timeout(Some(Duration::from_secs(5)))?;
    door.set_write_timeout(Some(Duration::from_secs(5)))?;
    let mut screen = Screen::new(door);
    let mut place = Place::new(size);
    let start = Instant::now();
    while !Path::new(OPENED).exists() && start.elapsed() < LONGEST {
        wait_for(&mice);
        let before = place.at;
        read_mice(&mut mice, &mut place)?;
        if place.at != before {
            screen.show(&place)?;
            sleep(PAUSE);
        }
    }
    screen.forget()
}

fn main() {
    let _ = fs::create_dir_all("/run/universal-os");
    if OpenOptions::new().write(true).create_new(true).open(MARK).is_err() {
        return;
    }
    if let Err(error) = follow() {
        eprintln!("No mouse on the start-up screen: {error}");
    }
    let _ = fs::remove_file(MARK);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_arrow_follows_the_mouse_and_stays_on_the_screen() {
        let mut place = Place::new((1920, 1080));
        assert_eq!(place.at, (960, 540));
        place.moved([0x08, 10, 5]);
        place.moved([0x38, -20_i8 as u8, -7_i8 as u8]);
        assert_eq!(place.at, (950, 542));
        for _ in 0..20 {
            place.moved([0x18, -127_i8 as u8, 127]);
        }
        assert_eq!(place.at, (0, 0));
        for _ in 0..20 {
            place.moved([0x28, 127, -127_i8 as u8]);
        }
        assert_eq!(place.at, (1919, 1079));
        assert_eq!(place.words(), ["mouse-a63", "mouse-b63", "mouse-c63", "mouse-d63"]);
    }

    #[test]
    fn the_theme_knows_every_word() {
        let theme = include_str!("../../../../image/config/includes.chroot/usr/share/plymouth/themes/universal-os/universal-os.script");
        assert!(theme.contains("for (i = 0; i < 64; i++) {"));
        for word in ["mouse-a", "mouse-b", "mouse-c", "mouse-d"] {
            assert!(theme.contains(&format!("[\"{word}\" + i] = i;")), "{word}");
        }
    }

    #[test]
    fn the_size_of_the_screen_is_read_with_care() {
        assert_eq!(screen_size("1024,768\n"), Some((1024, 768)));
        for text in ["", "1024", "0,0", "1,1", "-5,768", "99999,768", "a,b"] {
            assert_eq!(screen_size(text), None, "{text}");
        }
    }

    /// Plymouth, which says yes to everything.
    #[derive(Default)]
    struct Heard(Vec<u8>);
    impl Write for Heard {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0.extend(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    impl Read for Heard {
        fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
            bytes.fill(6);
            Ok(bytes.len())
        }
    }

    #[test]
    fn only_what_is_new_is_sent_and_nothing_stays_with_plymouth() {
        assert_eq!(request("mouse-a1"), b"U\x02\x09mouse-a1\0");
        let mut screen = Screen::new(Heard::default());
        let mut place = Place::new((4096, 4096));
        screen.show(&place).unwrap();
        assert_eq!(screen.sent.keys().collect::<Vec<_>>(), ["mouse-a32", "mouse-b0", "mouse-c32", "mouse-d0"]);
        screen.door.0.clear();
        screen.show(&place).unwrap();
        assert!(screen.door.0.is_empty());
        place.moved([0x18, -1_i8 as u8, 0]);
        screen.show(&place).unwrap();
        assert_eq!(screen.door.0, [request("mouse-a31"), request("mouse-b63"), request("mouse-d0")].concat());
        screen.forget().unwrap();
        assert!(screen.sent.values().all(|&times| times > 1));
    }
}
