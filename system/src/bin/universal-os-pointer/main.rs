//! Tells the start-up screen where the mouse is while it asks for the password of the disk. Plymouth
//! draws the screen, but knows no mouse. The file "unlock" starts this in the start image, and it
//! ends by itself as soon as the disk is open. Without it everything works, only without an arrow.
//!
//! A click on "Forgot your password?" types a Tab and an Enter, as a person without a mouse would do it.
//! So Plymouth and "unlock" need no other way to hear about it. A click on the eye only shows the letters,
//! which the theme does by itself. This also turns on Num Lock.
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
/// Written by "unlock": "password" or "key".
const ASKING: &str = "/run/universal-os/asking";
/// Where the line under the field begins, below the middle of the screen, on each of the two pages. How
/// far it reaches to both sides, and up and down. The theme has the same numbers.
const LINK: [i32; 2] = [110, 158];
const REACH: i32 = 130;
const ABOVE: i32 = 6;
const BELOW: i32 = 28;
/// The eye in the field: from the middle of the screen to its own middle, how far it reaches to both sides,
/// where the field begins, and how high it is. In a language that is written from right to left it is on the
/// left, and then there is this file: see the script "universal-os-language".
const EYE: i32 = 117;
const EYE_REACH: i32 = 18;
const FIELD: i32 = 62;
const FIELD_HEIGHT: i32 = 34;
const FROM_RIGHT: &str = "/run/universal-os/start-language-ar.png";
/// The second click of a double click must not lead back.
const REST: Duration = Duration::from_millis(700);
/// The numbers of the kernel for the keys Tab, Enter and A.
const TAB: u16 = 15;
const ENTER: u16 = 28;
const LETTER_A: u16 = 30;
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
    is_down: bool,
}

impl Place {
    /// The kernel counts from the middle as well.
    fn new(size: (i32, i32)) -> Self {
        Self { size, at: (size.0 / 2, size.1 / 2), is_down: false }
    }

    /// Three bytes: buttons and signs, to the right, up. Says whether the left button went down.
    fn moved(&mut self, packet: [u8; 3]) -> bool {
        let (right, up) = (i32::from(packet[1] as i8), i32::from(packet[2] as i8));
        self.at.0 = (self.at.0 + right).clamp(0, self.size.0 - 1);
        self.at.1 = (self.at.1 - up).clamp(0, self.size.1 - 1);
        let was_down = std::mem::replace(&mut self.is_down, packet[0] & 1 == 1);
        self.is_down && !was_down
    }

    fn is_on_link(&self, page: usize) -> bool {
        let down = self.at.1 - self.size.1 / 2 - LINK[page];
        (self.at.0 - self.size.0 / 2).abs() <= REACH && (-ABOVE..=BELOW).contains(&down)
    }

    fn is_on_eye(&self, from_right: bool) -> bool {
        let across = self.at.0 - self.size.0 / 2 - if from_right { -EYE } else { EYE };
        across.abs() <= EYE_REACH && (0..=FIELD_HEIGHT).contains(&(self.at.1 - self.size.1 / 2 - FIELD))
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

/// Everything that the mice have done since the last time, up to a click.
fn read_mice(mice: &mut File, place: &mut Place) -> io::Result<bool> {
    let mut packet = [0; 3];
    loop {
        match mice.read(&mut packet) {
            Ok(3) if place.moved(packet) => return Ok(true),
            Ok(3) => {}
            Ok(_) => return Ok(false),
            Err(error) if error.kind() == ErrorKind::WouldBlock => return Ok(false),
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
}

/// Whether the kernel names all of these keys: words of 64 bits, the lowest at the end.
fn has_keys(text: &str, keys: &[u16]) -> bool {
    let words: Vec<u64> = text.split_whitespace().rev().map_while(|word| u64::from_str_radix(word, 16).ok()).collect();
    keys.iter().all(|key| words.get(usize::from(key / 64)).is_some_and(|word| word >> (key % 64) & 1 == 1))
}

fn keyboard() -> Option<File> {
    let mut names: Vec<_> = fs::read_dir("/sys/class/input").ok()?.flatten().map(|entry| entry.file_name()).collect();
    names.sort();
    names.iter().filter_map(|name| name.to_str()).filter(|name| name.starts_with("event")).find_map(|name| {
        let keys = fs::read_to_string(format!("/sys/class/input/{name}/device/capabilities/key")).ok()?;
        has_keys(&keys, &[TAB, ENTER, LETTER_A]).then(|| OpenOptions::new().write(true).open(format!("/dev/input/{name}")).ok())?
    })
}

/// What a keyboard reports: a key goes down or up, and that was all.
fn events(key: u16, is_down: bool) -> [libc::input_event; 2] {
    let event = |type_, code, value| libc::input_event { time: libc::timeval { tv_sec: 0, tv_usec: 0 }, type_, code, value };
    [event(1, key, i32::from(is_down)), event(0, 0, 0)]
}

/// Types a key on the first keyboard. Where the kernel does not show the keyboards, Plymouth reads the
/// text console, and the letter goes there.
fn type_key(key: u16, letter: u8) -> io::Result<()> {
    if let Some(mut keyboard) = keyboard() {
        for is_down in [true, false] {
            let events = events(key, is_down);
            // SAFETY: plain numbers without gaps, read as the bytes that they are.
            let bytes = unsafe { std::slice::from_raw_parts(events.as_ptr().cast::<u8>(), std::mem::size_of_val(&events)) };
            keyboard.write_all(bytes)?;
            sleep(PAUSE);
        }
        return Ok(());
    }
    let console = OpenOptions::new().read(true).open("/dev/tty0")?;
    // SAFETY: the kernel reads one letter.
    if unsafe { libc::ioctl(console.as_raw_fd(), libc::TIOCSTI, &letter) } != 0 {
        return Err(io::Error::last_os_error());
    }
    sleep(PAUSE);
    Ok(())
}

/// The number pad writes numbers here in any case, see the hook for the start-up image. This is for the lamp on
/// the keyboard, and for the keys / * - + and Enter of the pad.
fn lock_numbers() -> io::Result<()> {
    const NUM_LOCK: libc::c_ulong = 2;
    // The numbers of the kernel for the state of the locks, see linux/kd.h.
    const KDGKBLED: u64 = 0x4b64;
    const KDSKBLED: u64 = 0x4b65;
    let console = OpenOptions::new().read(true).open("/dev/tty0")?;
    let mut locks: libc::c_char = 0;
    // SAFETY: the kernel writes one byte, and takes a number.
    let is_done = unsafe {
        libc::ioctl(console.as_raw_fd(), KDGKBLED as _, &mut locks) == 0
            && libc::ioctl(console.as_raw_fd(), KDSKBLED as _, (locks as libc::c_ulong & 7) | NUM_LOCK) == 0
    };
    if is_done { Ok(()) } else { Err(io::Error::last_os_error()) }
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
    let mut last_click: Option<Instant> = None;
    while !Path::new(OPENED).exists() && start.elapsed() < LONGEST {
        wait_for(&mice);
        let before = place.at;
        let is_click = read_mice(&mut mice, &mut place)?;
        if place.at != before {
            screen.show(&place)?;
            sleep(PAUSE);
        }
        let page = usize::from(fs::read_to_string(ASKING).is_ok_and(|page| page.trim() == "key"));
        if is_click && page == 0 && place.is_on_eye(fs::symlink_metadata(FROM_RIGHT).is_ok()) {
            screen.send("mouse-eye")?;
        }
        if is_click && place.is_on_link(page) && last_click.is_none_or(|last| last.elapsed() > REST) {
            last_click = Some(Instant::now());
            screen.send("mouse-click")?;
            type_key(TAB, b'\t')?;
            type_key(ENTER, b'\r')?;
        }
    }
    screen.forget()
}

fn main() {
    let _ = fs::create_dir_all("/run/universal-os");
    if OpenOptions::new().write(true).create_new(true).open(MARK).is_err() {
        return;
    }
    if let Err(error) = lock_numbers() {
        eprintln!("Num Lock stays as it is: {error}");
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
        assert!(theme.contains("for (i = 0; i < 64; i++) {") && theme.contains("status == \"mouse-click\""));
        assert!(theme.contains(&format!("LINK_Y[0] = {};\nLINK_Y[1] = {};\nLINK_REACH = {REACH};\n", LINK[0], LINK[1])));
        assert!(theme.contains(&format!("from_top >= -{ABOVE} && from_top <= {BELOW};")));
        assert!(theme.contains(&format!("\nEYE_X = {EYE};\nif (language == \"ar\") EYE_X = -EYE_X;\nEYE_REACH = {EYE_REACH};\n")));
        assert_eq!(theme.matches("EYE_X = -EYE_X").count(), 1);
        assert!(theme.contains(&format!("from_top >= 0 && from_top <= {FIELD_HEIGHT};")) && theme.contains(&format!("\nFIELD_Y = {FIELD};\n")));
        assert!(theme.contains("status == \"mouse-eye\""));
        assert!(theme.contains("\nunder = word_y + WORD_HEIGHT;\n") && theme.contains("word_y = Math.Int(Window.GetHeight() / 2 - WORD_HEIGHT);"));
        for word in ["mouse-a", "mouse-b", "mouse-c", "mouse-d"] {
            assert!(theme.contains(&format!("[\"{word}\" + i] = i;")), "{word}");
        }
    }

    #[test]
    fn a_click_counts_once_and_only_on_the_line() {
        let mut place = Place::new((1024, 768));
        assert!(place.moved([0x09, 0, 0]) && !place.moved([0x09, 1, 0]) && !place.moved([0x08, 0, 0]));
        assert!(place.moved([0x09, 0, 0]));
        let mut on = |x, y| {
            place.at = (x, y);
            [place.is_on_link(0), place.is_on_link(1)]
        };
        assert_eq!(on(512, 384), [false, false]);
        assert_eq!(on(512, 384 + 120), [true, false]);
        assert_eq!(on(400, 384 + 170), [false, true]);
        assert_eq!(on(300, 384 + 120), [false, false]);
        let mut on = |x, y| {
            place.at = (x, y);
            [place.is_on_eye(false), place.is_on_eye(true)]
        };
        assert_eq!([on(629, 384 + 79), on(395, 384 + 79), on(512, 384 + 79), on(629, 384 + 110)], [[true, false], [false, true], [false, false], [false, false]]);
    }

    #[test]
    fn a_keyboard_is_known_by_its_keys() {
        let keys = [TAB, ENTER, LETTER_A];
        assert!(has_keys("402000000 3803078f800d001 feffffdfffefffff fffffffffffffffe\n", &keys));
        for other in ["", "0", "1f0000 0 0 0 0", "10000000000000 0", "nonsense"] {
            assert!(!has_keys(other, &keys), "{other}");
        }
        assert_eq!(std::mem::size_of_val(&events(TAB, true)), 48);
        assert_eq!(events(TAB, true).map(|event| (event.type_, event.code, event.value)), [(1, 15, 1), (0, 0, 0)]);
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
