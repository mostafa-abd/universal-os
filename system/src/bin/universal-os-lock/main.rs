//! Locks the screen of an installed system. The bridge starts it and starts it again when it ends
//! too early. See docs/architecture.md, "Password and lock".
//!
//! universal-os-lock <picture> <words>: the wallpaper as the shell has written it, see look.rs, and
//! what stands here in the language of the user, see words.rs
//!
//! It asks the compositor to lock (ext-session-lock-v1). From then on the compositor shows only
//! the surfaces of this program and gives keys only to them. It goes on hiding everything when
//! this program dies. The keeper alone decides whether a password is right, and removes the file
//! that says that the screen is locked. This program only brings the compositor in line with it.
//!
//! For the bridge it writes "locked" as soon as the compositor hides the desktop, and "shown" when all displays
//! show the lock. It ends with 0 only after unlocking. The bridge writes how many messages wait, a
//! line with a number each time, and "words" when the file with the words is new. 1000 is no number:
//! an alarm rings, and "later" is written when Escape was pressed then.
//!
//! When the computer has several accounts, their people stand above the form. The password then goes
//! to the keeper with the name of the chosen one, and the keeper shows the desktop of that person.
//! This desktop stays locked meanwhile. See crowd.rs.
//!
//! Who forgot the PIN presses "Forgot PIN?", types the password and then a new PIN, or leaves that for
//! later. See forgot.rs.
//!
//! universal-os-lock --keyboard: shows the keyboard on the desktop instead, see keyboard.rs. The
//! locked screen has the same one, so both are in one program.

mod board;
#[path = "../../crash.rs"]
mod crash;
mod crowd;
mod forgot;
mod keyboard;
mod keymap;
mod letters;
mod look;
mod paint;
#[allow(dead_code)]
#[path = "../../people.rs"]
mod people;
#[path = "../../pin_rule.rs"]
mod pin_rule;
mod screen;
mod secret;
#[allow(dead_code)]
#[path = "../../wayland.rs"]
mod wayland;
mod words;

use board::{Board, Place, BACKSPACE};
use crowd::{Crowd, Face};
use forgot::{Forgot, Step};
use keymap::{is_shortcut, Keymap, Sign};
use letters::Fonts;
use look::Form;
use screen::{now, wait, Buffer, Minutes, Offers, Screen};
use secret::{wipe, Secret};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::net::UnixStream;
use std::process::exit;
use std::time::{Duration, Instant};
use wayland::Arg::{New, Number};
use wayland::{number, read_text, Wayland, REGISTRY};
use words::Words;

const KEEPER: &str = "/run/universal-os-keeper.sock";
/// The keeper itself waits up to 20 seconds for the program that compares passwords.
const PATIENCE: Duration = Duration::from_secs(30);
const LETTER_U: u32 = 22;
/// With Alt the eye of the field, as in the shell and in Windows.
const F8: u32 = 66;
const TAB: u32 = 15;
const ARROWS: [u32; 2] = [105, 106];
const UP: u32 = 103;
const DOWN: u32 = 108;
const DISPLAY: u32 = 1;

#[derive(Clone, Copy, PartialEq)]
enum Ask {
    /// Who the computer belongs to.
    State,
    /// To open the screen with what was typed.
    Open,
    /// Whether what was typed is the password.
    Check,
    /// To show the locked screen of the first account.
    First,
}

/// A question that the keeper has not answered yet.
struct Question {
    stream: UnixStream,
    answer: Vec<u8>,
    until: Instant,
    ask: Ask,
}

struct Lock {
    wayland: Wayland,
    offers: Offers,
    /// Displays that were there before everything else was known.
    outputs: Vec<(u32, u32)>,
    screens: Vec<Screen>,
    picture: Option<Buffer>,
    fonts: Fonts,
    words: Words,
    lock: u32,
    is_locked: bool,
    is_shown: bool,
    /// The answer to this says that the compositor has done all that was asked before.
    sync: u32,
    is_open: bool,

    keyboard: u32,
    pointer: u32,
    /// Asks the compositor for the arrow of the pointer.
    shape: u32,
    touch: u32,
    /// The surface below the pointer or the finger, and where on it.
    under: Option<(u32, [f32; 2])>,
    keymap: Keymap,
    mods: u32,
    layout: usize,
    /// How long until Backspace deletes again while it is held, and how often then.
    repeat: Option<(Duration, Duration)>,
    next_repeat: Option<Instant>,

    /// How many messages came meanwhile.
    messages: u32,
    secret: Secret,
    /// Whether the letters of the password are shown.
    is_shown_secret: bool,
    question: Option<Question>,
    crowd: Crowd,
    forgot: Forgot,
    /// Whether this is the screen of the first account.
    is_first: bool,
    /// After too many wrong passwords this screen takes none for a while. On the one of the first
    /// account everybody can sign in all the same.
    is_held: bool,
    /// Whether Enter presses the words below the field.
    is_on_link: bool,
    /// What the user wants to be read here.
    note: String,
    message: String,
    /// The keyboard on the screen, and whether it is shown.
    board: Board,
    has_board: bool,
}

/// What the bridge writes instead of a number while an alarm rings.
const ALARM: u32 = 1000;

/// Whether the keeper takes no password on this screen for a while.
fn is_wait(reason: &str) -> bool {
    reason.starts_with("Wait ")
}

/// Tells the bridge. If it is gone, nobody has to know.
fn tell(word: &str) {
    let mut output = std::io::stdout();
    let _ = writeln!(output, "{word}").and_then(|()| output.flush());
}

fn fail(reason: &str) -> ! {
    eprintln!("The lock ended: {reason}");
    exit(1);
}

impl Lock {
    /* ---------- The keeper ---------- */

    fn ask(&mut self, ask: Ask) {
        let user = self.crowd.chosen().user.clone();
        self.forgot.until = None;
        let send = |secret: &mut Secret, forgot: &mut Forgot| -> std::io::Result<UnixStream> {
            let mut stream = UnixStream::connect(KEEPER)?;
            match ask {
                Ask::State => stream.write_all(b"{\"ask\":\"state\"}\n")?,
                Ask::First => stream.write_all(b"{\"ask\":\"first-screen\"}\n")?,
                Ask::Check => {
                    secret.check(&mut stream, &user)?;
                    forgot.password = secret.take();
                }
                Ask::Open if forgot.step == Step::None => secret.send(&mut stream, &user, &Secret::new())?,
                Ask::Open => forgot.password.send(&mut stream, &user, &forgot.pin)?,
            }
            stream.set_nonblocking(true)?;
            Ok(stream)
        };
        match send(&mut self.secret, &mut self.forgot) {
            Ok(stream) => {
                self.question = Some(Question { stream, answer: Vec::new(), until: Instant::now() + PATIENCE, ask });
            }
            Err(error) => {
                eprintln!("The keeper cannot be asked: {error}");
                self.secret.clear();
                self.forgot.end();
                if ask != Ask::State {
                    self.say("The password cannot be checked at the moment. Try again");
                } else {
                    self.greet(&json!({ "name": "Universal OS" }));
                }
            }
        }
    }

    /// Reads what the keeper answered so far.
    fn hear(&mut self) {
        let Some(question) = &mut self.question else { return };
        let mut part = [0; 1024];
        let is_done = match question.stream.read(&mut part) {
            Ok(0) => true,
            Ok(size) => {
                question.answer.extend(&part[..size]);
                question.answer.contains(&b'\n') || question.answer.len() > 64 * 1024
            }
            Err(error) => error.kind() != ErrorKind::WouldBlock && error.kind() != ErrorKind::Interrupted,
        };
        if !is_done && question.until > Instant::now() {
            return;
        }
        let Some(Question { answer, ask, .. }) = self.question.take() else { return };
        let answer = read_answer(&answer);
        match (ask, answer) {
            (Ask::Open, Ok(Value::Null)) => self.open(),
            // Another desktop is shown. Here the own person is asked for again.
            (Ask::Open | Ask::First, Ok(_)) => self.ask(Ask::State),
            (Ask::Open | Ask::First, Err(reason)) => {
                self.forgot.end();
                self.is_held = !self.is_first && is_wait(&reason);
                self.say(&reason);
            }
            (Ask::Check, Ok(_)) => self.forgot.password_is_right(),
            (Ask::Check, Err(reason)) => {
                self.forgot.password.clear();
                self.is_held = !self.is_first && is_wait(&reason);
                if self.is_held {
                    self.forgot.end();
                }
                self.say(&reason);
            }
            (Ask::State, Ok(state)) => self.greet(&state),
            (Ask::State, Err(reason)) => {
                eprintln!("The name of the user is not known: {reason}");
                self.greet(&json!({ "name": "Universal OS" }));
            }
        }
        self.form_changed();
    }

    /// Shows who the computer belongs to.
    fn greet(&mut self, state: &Value) {
        let (fonts, words) = (&mut self.fonts, &self.words);
        self.crowd = Crowd::read(state, |about| {
            let text = |key: &str| about[key].as_str().unwrap_or_default();
            let is_written = |fonts: &mut Fonts, text: &str| fonts.line(text, letters::Style::Bold, 15.0, 0.0).is_some();
            let uid = about["uid"].as_u64().unwrap_or(u64::from(people::FIRST)) as u32;
            // Only the guest has a name that is a word.
            let name = if uid == people::GUEST { words.say(text("name")) } else { text("name").to_owned() };
            let initials = letters::arrange(&letters::initials(&name)).filter(|name| is_written(fonts, name));
            let name = letters::arrange(&name).filter(|name| is_written(fonts, name));
            let mut face = Face::new(
                text("user"),
                name.unwrap_or_else(|| text("user").to_owned()),
                initials.unwrap_or_else(|| letters::initials(text("user"))),
                uid,
            );
            face.has_pin = about["pin"] == true;
            face
        });
        self.forgot.end();
        (self.is_first, self.is_held) = (state["first"] != false, false);
        self.people_changed();
        let note = std::env::var("UNIVERSAL_OS_NOTE").unwrap_or_default();
        self.note = letters::arrange(note.trim()).unwrap_or_default();
    }

    fn say(&mut self, message: &str) {
        message.clone_into(&mut self.message);
        self.form_changed();
    }

    /* ---------- Typing ---------- */

    fn is_busy(&self) -> bool {
        self.question.as_ref().is_some_and(|question| question.ask != Ask::State)
    }

    fn press(&mut self, key: u32) {
        // These keys write nothing, so they come before the signs.
        if self.crowd.is_several() && !self.is_busy() && (key == TAB || ARROWS.contains(&key)) {
            let back = key == ARROWS[0] || (key == TAB && self.mods & 1 != 0);
            return self.choose(self.crowd.next(back));
        }
        let has_link = !self.link().is_empty() && !self.is_busy();
        if [TAB, UP, DOWN].contains(&key) {
            self.is_on_link = has_link && if key == TAB { !self.is_on_link } else { key == DOWN };
            return self.form_changed();
        }
        if key == F8 && self.mods & keymap::ALT != 0 {
            return self.press_eye();
        }
        let sign = self.keymap.sign(key, self.mods, self.keymap.english(self.layout));
        if is_shortcut(self.mods) && sign != Sign::Nothing && !self.is_busy() {
            // As in every text field: Ctrl U, and Ctrl or Alt with Backspace, delete all of it.
            if (key == LETTER_U && self.mods & keymap::CONTROL != 0) || sign == Sign::Backspace {
                self.secret.clear();
                self.form_changed();
            }
            return;
        }
        self.typed(sign);
    }

    fn typed(&mut self, sign: Sign) {
        if sign == Sign::Nothing || self.is_busy() {
            return;
        }
        let was_on_link = std::mem::take(&mut self.is_on_link);
        match sign {
            Sign::Enter if was_on_link => return self.press_link(),
            Sign::Enter if self.crowd.chosen().is_guest() => {
                self.message.clear();
                self.secret.clear();
                self.ask(Ask::Open);
            }
            Sign::Enter if [Step::New, Step::Again].contains(&self.forgot.step) => {
                self.message.clear();
                match self.forgot.typed(&mut self.secret) {
                    Ok(true) => self.ask(Ask::Open),
                    Ok(false) => {}
                    Err(problem) => self.message = problem,
                }
            }
            Sign::Enter if self.secret.len() == 0 => return,
            Sign::Enter if !self.secret.is_possible() => {
                self.secret.clear();
                self.message = "The password can only contain English letters".into();
            }
            Sign::Enter => {
                self.message.clear();
                self.ask(if self.forgot.step == Step::Password { Ask::Check } else { Ask::Open });
            }
            Sign::Escape if self.messages != ALARM && self.secret.len() == 0 && self.forgot.step != Step::None => return self.press_link(),
            Sign::Escape => {
                if self.messages == ALARM {
                    tell("later");
                }
                self.secret.clear();
                self.is_shown_secret = false;
            }
            sign => {
                self.message.clear();
                self.secret.press(sign);
            }
        }
        self.form_changed();
    }

    fn press_eye(&mut self) {
        self.is_shown_secret = !self.is_shown_secret;
        self.form_changed();
    }

    /// The words below the field. While this screen takes no password, they lead to another one.
    fn link(&self) -> &'static str {
        if self.is_held { "Sign in on the main screen" } else { self.forgot.link(self.crowd.chosen().has_pin) }
    }

    /// The words below the field: "Forgot PIN?", and then the way back or "Later", which opens the
    /// screen with the password that was right and leaves the PIN as it is.
    fn press_link(&mut self) {
        self.is_on_link = false;
        self.secret.clear();
        self.message.clear();
        if self.is_held {
            self.ask(Ask::First);
            return self.form_changed();
        }
        match self.forgot.step {
            Step::None if self.crowd.chosen().has_pin => self.forgot.begin(),
            Step::None => {}
            Step::Password => self.forgot.end(),
            Step::New | Step::Again => {
                self.forgot.pin.clear();
                self.ask(Ask::Open);
            }
        }
        self.form_changed();
    }

    /* ---------- Several people ---------- */

    fn choose(&mut self, at: usize) {
        self.crowd.choose(at);
        self.forgot.end();
        (self.is_on_link, self.is_shown_secret) = (false, false);
        self.secret.clear();
        self.message.clear();
        self.people_changed();
        self.form_changed();
    }

    fn people_changed(&mut self) {
        self.screens.iter_mut().for_each(|screen| screen.people.stale = self.crowd.is_several());
    }

    fn pointer_event(&mut self, opcode: u16, args: &[u8]) {
        match opcode {
            0 => {
                let (serial, surface) = (number(args, 0), number(args, 4));
                self.under = Some((surface, point(args, 8)));
                if self.offers.shapes != 0 {
                    if self.shape == 0 {
                        self.shape = self.wayland.send(self.offers.shapes, 1, &[New, Number(self.pointer)]);
                    }
                    // 1 is the usual arrow.
                    self.wayland.send(self.shape, 1, &[Number(serial), Number(1)]);
                } else {
                    self.wayland.send(self.pointer, 0, &[serial, 0, 0, 0].map(Number));
                }
            }
            1 => {
                self.under = None;
                self.next_repeat = None;
            }
            2 => self.under = self.under.map(|(surface, _)| (surface, point(args, 4))),
            3 if number(args, 12) == 1 => self.click(),
            3 => self.let_go(),
            _ => {}
        }
    }

    /// One finger does the same as the pointer. The compositor sends the end to where it began.
    fn touch_event(&mut self, opcode: u16, args: &[u8]) {
        match opcode {
            0 => {
                self.under = Some((number(args, 8), point(args, 16)));
                self.click();
            }
            1 | 4 => self.let_go(),
            _ => {}
        }
    }

    fn click(&mut self) {
        let Some((surface, place)) = self.under.filter(|_| !self.is_busy()) else { return };
        let Some(screen) = self.screens.iter().find(|screen| [&screen.people, &screen.board, &screen.button, &screen.form].iter().any(|part| part.surface == surface))
        else {
            return;
        };
        if surface == screen.button.surface {
            self.has_board = !self.has_board;
            self.board_changed();
        } else if surface == screen.form.surface {
            if look::is_on_link(place) {
                self.press_link();
            } else if look::is_on_eye(place, self.words.is_from_right()) {
                self.press_eye();
            }
        } else if surface == screen.people.surface {
            if let Some(at) = self.crowd.at(place[0]) {
                self.choose(at);
            }
        } else if let Place::Key(code) = self.board.at(place, screen.board.size.map(|side| side as f32)) {
            if self.board.press(code) {
                self.typed(self.board.sign(code));
            }
            if code == BACKSPACE {
                self.next_repeat = self.repeat.map(|(first, _)| Instant::now() + first);
            }
            self.screens.iter_mut().for_each(|screen| screen.board.stale = true);
        }
    }

    fn let_go(&mut self) {
        self.next_repeat = None;
        if self.has_board && self.board.mods() != 0 {
            self.screens.iter_mut().for_each(|screen| screen.board.stale = true);
        }
        self.board.release();
    }

    /// Shows the keyboard, or hides it.
    fn board_changed(&mut self) {
        let has_board = self.has_board;
        for screen in self.screens.iter_mut().filter(|screen| screen.size[0] > 0) {
            screen.arrange(&self.wayland, has_board.then(|| self.board.size(screen.size)));
            (screen.board.stale, screen.button.stale) = (has_board, true);
            if !has_board {
                screen.board.hide(&self.wayland);
            }
            screen.show(&self.wayland);
        }
    }

    fn keyboard_event(&mut self, opcode: u16, args: &[u8], file: Option<File>) {
        match opcode {
            0 => {
                let size = u64::from(number(args, 4));
                if let Some(text) = file.and_then(|file| read_shared(&file, size)) {
                    self.keymap = Keymap::read(&text);
                }
            }
            // The keyboard goes somewhere else, or comes back with nothing held.
            1 | 2 => self.next_repeat = None,
            3 => {
                let (key, is_down) = (number(args, 8), number(args, 12) == 1);
                self.next_repeat = None;
                if is_down {
                    self.press(key);
                    if key == BACKSPACE {
                        self.next_repeat = self.repeat.map(|(first, _)| Instant::now() + first);
                    }
                }
            }
            4 => {
                self.mods = number(args, 4) | number(args, 8) | number(args, 12);
                self.layout = number(args, 16) as usize;
            }
            5 => {
                let (rate, delay) = (u64::from(number(args, 0)), u64::from(number(args, 4)));
                self.repeat = (1..=1000).contains(&rate).then(|| (Duration::from_millis(delay), Duration::from_millis(1000 / rate)));
            }
            _ => {}
        }
        if matches!(opcode, 0 | 4) {
            self.form_changed();
        }
    }

    /* ---------- The compositor ---------- */

    fn offered(&mut self, args: &[u8]) {
        let (name, interface) = (number(args, 0), read_text(args, 4));
        let version = number(args, 8 + (number(args, 4) as usize).next_multiple_of(4));
        let bind = |most: u32| self.wayland.bind(name, &interface, version.min(most));
        match interface.as_str() {
            "wl_compositor" => self.offers.compositor = bind(4),
            "wl_subcompositor" => self.offers.subcompositor = bind(1),
            "wl_shm" => self.offers.shm = bind(1),
            "wp_viewporter" => self.offers.viewporter = bind(1),
            "wp_fractional_scale_manager_v1" => self.offers.scales = bind(1),
            "wp_cursor_shape_manager_v1" => self.offers.shapes = bind(1),
            "ext_session_lock_manager_v1" => self.offers.locker = bind(1),
            "wl_seat" if self.offers.seat == 0 => self.offers.seat = bind(4),
            "wl_output" => {
                let output = bind(1);
                if self.lock == 0 {
                    self.outputs.push((name, output));
                } else {
                    self.screens.push(Screen::new(&self.wayland, &self.offers, self.lock, name, output));
                }
            }
            _ => {}
        }
    }

    /// Everything the compositor offers is known.
    fn begin(&mut self, picture: &(usize, usize, Vec<u32>)) {
        if !self.offers.is_enough() {
            fail("the compositor cannot lock");
        }
        // First of all, so the desktop is hidden as early as possible.
        self.lock = self.wayland.send(self.offers.locker, 1, &[New]);
        match Buffer::picture(&self.wayland, self.offers.shm, picture) {
            Ok(buffer) => self.picture = Some(buffer),
            Err(error) => fail(&error.to_string()),
        }
        for (name, output) in std::mem::take(&mut self.outputs) {
            self.screens.push(Screen::new(&self.wayland, &self.offers, self.lock, name, output));
        }
    }

    fn seat_event(&mut self, abilities: u32) {
        let seat = self.offers.seat;
        if abilities & 1 != 0 && self.pointer == 0 {
            self.pointer = self.wayland.send(seat, 0, &[New]);
        }
        if abilities & 4 != 0 && self.touch == 0 {
            self.touch = self.wayland.send(seat, 2, &[New]);
        }
        // Without this the keyboard is asked for again when the first one is plugged in later.
        if abilities & 2 != 0 && self.keyboard == 0 {
            self.keyboard = self.wayland.send(seat, 1, &[New]);
        } else if abilities & 2 == 0 && self.keyboard != 0 {
            self.wayland.send(self.keyboard, 0, &[]);
            self.keyboard = 0;
        }
    }

    /// The password was right. The compositor has to know before this program ends.
    fn open(&mut self) {
        self.is_open = true;
        self.wayland.send(self.lock, 2, &[]);
        self.sync = self.wayland.send(DISPLAY, 0, &[New]);
    }

    fn event(&mut self, object: u32, opcode: u16, args: &[u8], files: &mut VecDeque<File>, picture: &(usize, usize, Vec<u32>)) {
        match (object, opcode) {
            (DISPLAY, 0) => fail(&read_text(args, 8)),
            (REGISTRY, 0) => self.offered(args),
            (REGISTRY, 1) => {
                let name = number(args, 0);
                self.outputs.retain(|(other, _)| *other != name);
                if let Some(at) = self.screens.iter().position(|screen| screen.name == name) {
                    self.screens.remove(at).end(&self.wayland);
                    self.look_whether_shown();
                }
            }
            _ if object == self.sync && self.is_open => {
                tell("open");
                exit(0);
            }
            _ if object == self.sync => {
                self.sync = 0;
                self.begin(picture);
            }
            _ if object == self.lock && opcode == 0 => {
                self.is_locked = true;
                tell("locked");
                // The last lock program died after the right password and before it could say so.
                if !std::fs::exists(people::locked_file(unsafe { libc::getuid() })).unwrap_or(true) {
                    return self.open();
                }
                self.look_whether_shown();
            }
            _ if object == self.lock => fail("another program has locked the screen"),
            _ if object == self.offers.seat && opcode == 0 => self.seat_event(number(args, 0)),
            _ if object == self.keyboard => {
                // Only the keymap comes with a file.
                let file = if opcode == 0 { files.pop_front() } else { None };
                self.keyboard_event(opcode, args, file);
            }
            _ if object == self.pointer && object != 0 => self.pointer_event(opcode, args),
            _ if object == self.touch && object != 0 => self.touch_event(opcode, args),
            _ => self.screen_event(object, args),
        }
    }

    fn screen_event(&mut self, object: u32, args: &[u8]) {
        for screen in &mut self.screens {
            if object == screen.cover {
                let size = [number(args, 4) as i32, number(args, 8) as i32];
                if let Some(picture) = &self.picture {
                    let board = self.has_board.then(|| self.board.size(size));
                    screen.resize(&self.wayland, number(args, 0), size, picture, board);
                    screen.people.stale = self.crowd.is_several();
                    screen.board.stale = self.has_board;
                }
            } else if object == screen.scaler {
                screen.scale = number(args, 0).clamp(60, 480);
                (screen.clock.stale, screen.form.stale, screen.button.stale) = (true, true, true);
                screen.people.stale = self.crowd.is_several();
                screen.board.stale = self.has_board;
            } else if object == screen.frame {
                screen.is_seen = true;
            } else {
                screen.release(object);
            }
        }
        self.look_whether_shown();
    }

    fn look_whether_shown(&mut self) {
        if self.is_locked && !self.is_shown && self.screens.iter().all(|screen| screen.is_seen) {
            self.is_shown = true;
            tell("shown");
        }
    }

    /* ---------- Drawing ---------- */

    fn form_changed(&mut self) {
        self.screens.iter_mut().for_each(|screen| screen.form.stale = true);
    }

    fn draw(&mut self) {
        let is_old = |screen: &Screen| {
            [screen.clock.stale, screen.people.stale, screen.form.stale, screen.board.stale, screen.button.stale].contains(&true)
        };
        if self.is_open || !self.screens.iter().any(is_old) {
            return;
        }
        let caps = self.mods & keymap::LOCK != 0;
        let said = if self.message.is_empty() && self.secret.len() == 0 { self.forgot.help() } else { &self.message };
        let message = match (caps, said) {
            (true, "") => "Caps Lock is on".to_owned(),
            (true, message) => format!("{message} · Caps Lock is on"),
            (false, message) => message.to_owned(),
        };
        let layout = self.keymap.name_for_password(self.layout);
        let chosen = self.crowd.chosen();
        let message = turned(&self.words, &mut self.fonts, &message);
        let layout = turned(&self.words, &mut self.fonts, layout);
        let placeholder = turned(&self.words, &mut self.fonts, if chosen.is_guest() { "Press Enter" } else { self.forgot.placeholder() });
        let link = if self.is_busy() { "" } else { self.link() };
        let link = turned(&self.words, &mut self.fonts, link);
        let mut shown = if self.is_shown_secret { self.secret.shown() } else { String::new() };
        let form = Form {
            face: chosen,
            placeholder: &placeholder,
            letters: self.secret.len(),
            shown: self.is_shown_secret.then_some(shown.as_str()),
            from_right: self.words.is_from_right(),
            busy: self.is_busy(),
            message: &message,
            layout: &layout,
            link: &link,
            is_on_link: self.is_on_link,
        };
        for screen in &mut self.screens {
            if screen.size[0] == 0 {
                continue;
            }
            let (factor, width) = (screen.factor(), screen.size[0]);
            if screen.clock.stale {
                let (time, day) = now(&self.words);
                let day = letters::arrange(&day).unwrap_or(day);
                let news = match self.messages {
                    0 => String::new(),
                    1 => "1 new message".to_owned(),
                    ALARM => "An alarm is ringing. Press Esc to silence it".to_owned(),
                    count => format!("{count} new messages"),
                };
                let news = turned(&self.words, &mut self.fonts, &news);
                let paint = |canvas: &mut paint::Canvas| look::draw_clock(canvas, &mut self.fonts, factor, width, [&time, &day, &news, &self.note]);
                screen.clock.draw(&self.wayland, self.offers.shm, factor, paint);
            }
            if screen.people.stale {
                let paint = |canvas: &mut paint::Canvas| self.crowd.draw(canvas, &mut self.fonts, factor);
                screen.people.draw(&self.wayland, self.offers.shm, factor, paint);
            }
            if screen.form.stale {
                let paint = |canvas: &mut paint::Canvas| look::draw_form(canvas, &mut self.fonts, factor, &form);
                screen.form.draw(&self.wayland, self.offers.shm, factor, paint);
            }
            if screen.board.stale {
                let paint = |canvas: &mut paint::Canvas| self.board.draw(canvas, &mut self.fonts, factor);
                screen.board.draw(&self.wayland, self.offers.shm, factor, paint);
            }
            if screen.button.stale {
                let paint = |canvas: &mut paint::Canvas| board::draw_button(canvas, factor, self.has_board);
                screen.button.draw(&self.wayland, self.offers.shm, factor, paint);
            }
        }
        wipe(unsafe { shown.as_bytes_mut() });
    }

    /// How long nothing has to be done, in milliseconds.
    fn pause(&self) -> i32 {
        let next = [self.next_repeat, self.question.as_ref().map(|question| question.until), self.forgot.until].into_iter().flatten().min();
        next.map_or(-1, |next| next.saturating_duration_since(Instant::now()).as_millis() as i32 + 1)
    }
}

/// A place on a surface, from an event of the pointer or of a finger.
fn point(args: &[u8], at: usize) -> [f32; 2] {
    [at, at + 4].map(|at| number(args, at) as i32 as f32 / 256.0)
}

/// In the language of the user, and in the order of the screen. It stays in English when no font
/// has the letters.
fn turned(words: &Words, fonts: &mut Fonts, text: &str) -> String {
    let own = letters::arrange(&words.say(text));
    own.filter(|own| fonts.line(own, letters::Style::Regular, 12.0, 0.0).is_some()).unwrap_or_else(|| text.to_owned())
}

fn read_words() -> Words {
    let file = std::env::args_os().nth(2).and_then(|path| std::fs::read(path).ok());
    Words::read(&file.unwrap_or_default())
}

/// What the bridge has written: the last number, and whether the words are new. Nothing when it is
/// gone.
fn read_news() -> Option<(Option<u32>, bool)> {
    let mut bytes = [0u8; 256];
    let size = unsafe { libc::read(0, bytes.as_mut_ptr().cast(), bytes.len()) };
    let bytes = usize::try_from(size).ok().filter(|size| *size > 0).map(|size| &bytes[..size])?;
    let text = std::str::from_utf8(bytes).ok()?;
    Some((text.lines().rev().find_map(|line| line.parse().ok()), text.lines().any(|line| line == "words")))
}

/// The answer of the keeper is one line, as in socket.rs.
fn read_answer(bytes: &[u8]) -> Result<Value, String> {
    let line = bytes.split(|byte| *byte == b'\n').next().unwrap_or_default();
    let Ok(mut message) = serde_json::from_slice::<Value>(line) else { return Err("The system no longer responds".into()) };
    match message["error"].as_str() {
        Some(reason) => Err(reason.to_owned()),
        None if message.get("answer").is_some() => Ok(message["answer"].take()),
        None => Err("The system no longer responds".into()),
    }
}

/// Reads a file without moving the place that others share.
fn read_shared(file: &File, size: u64) -> Option<String> {
    let mut bytes = vec![0; size.min(4 * 1024 * 1024) as usize];
    std::os::unix::fs::FileExt::read_exact_at(file, &mut bytes, 0).ok()?;
    let end = bytes.iter().position(|byte| *byte == 0).unwrap_or(bytes.len());
    bytes.truncate(end);
    String::from_utf8(bytes).ok()
}

/// What came from the compositor and is not read yet, with the open files in it.
struct Inbox {
    socket: UnixStream,
    bytes: Vec<u8>,
    end: usize,
    files: VecDeque<File>,
}

impl Inbox {
    fn new(socket: UnixStream) -> Self {
        // No message is longer than what fits into this twice.
        Inbox { socket, bytes: vec![0; 128 * 1024], end: 0, files: VecDeque::new() }
    }

    /// False when the compositor has ended.
    fn fill(&mut self) -> bool {
        let mut space = [0u64; 32];
        unsafe {
            let room = &mut self.bytes[self.end..];
            let mut part = libc::iovec { iov_base: room.as_mut_ptr().cast(), iov_len: room.len() };
            let mut head: libc::msghdr = std::mem::zeroed();
            head.msg_iov = &mut part;
            head.msg_iovlen = 1;
            head.msg_control = space.as_mut_ptr().cast();
            head.msg_controllen = std::mem::size_of_val(&space) as _;
            let size = libc::recvmsg(self.socket.as_raw_fd(), &mut head, libc::MSG_CMSG_CLOEXEC);
            if size < 1 {
                return size < 0 && std::io::Error::last_os_error().kind() == ErrorKind::Interrupted;
            }
            self.end += size as usize;
            let mut control = libc::CMSG_FIRSTHDR(&head);
            while let Some(message) = control.as_ref() {
                if (message.cmsg_level, message.cmsg_type) == (libc::SOL_SOCKET, libc::SCM_RIGHTS) {
                    let count = (message.cmsg_len as usize - libc::CMSG_LEN(0) as usize) / 4;
                    let first = libc::CMSG_DATA(control).cast::<libc::c_int>();
                    self.files.extend((0..count).map(|at| File::from_raw_fd(first.add(at).read_unaligned())));
                }
                control = libc::CMSG_NXTHDR(&head, control);
            }
        }
        true
    }

    /// Takes the whole messages that are there. Keys tell the password, so nothing of them stays.
    fn take(&mut self, mut handle: impl FnMut(u32, u16, &[u8], &mut VecDeque<File>)) {
        let mut at = 0;
        while self.end - at >= 8 {
            let word = number(&self.bytes, at + 4);
            let size = (word >> 16).max(8) as usize;
            if self.end - at < size {
                break;
            }
            handle(number(&self.bytes, at), word as u16, &self.bytes[at + 8..at + size], &mut self.files);
            at += size;
        }
        self.bytes.copy_within(at..self.end, 0);
        wipe(&mut self.bytes[self.end - at..self.end]);
        self.end -= at;
    }
}

fn main() {
    crash::watch("lock");
    unsafe {
        // Other programs of the user cannot look into its memory, and a crash leaves no picture of it.
        libc::prctl(libc::PR_SET_DUMPABLE, 0);
    }
    if std::env::args().nth(1).as_deref() == Some("--keyboard") {
        return keyboard::main();
    }
    let picture = std::env::args_os().nth(1).and_then(|path| std::fs::read(path).ok());
    let picture = picture.and_then(|bytes| look::read_picture(&bytes)).unwrap_or_else(look::plain_picture);
    let wayland = Wayland::connect().unwrap_or_else(|error| fail(&error.to_string()));
    let socket = wayland.socket().unwrap_or_else(|error| fail(&error.to_string()));
    let minutes = Minutes::new().unwrap_or_else(|error| fail(&error.to_string()));
    let sync = wayland.send(DISPLAY, 0, &[New]);
    let mut lock = Lock {
        wayland, sync, offers: Offers::default(), outputs: Vec::new(), screens: Vec::new(), picture: None, fonts: Fonts::new(),
        words: read_words(), lock: 0, is_locked: false, is_shown: false, is_open: false, keyboard: 0, pointer: 0, keymap: Keymap::default(), mods: 0,
        layout: 0, messages: 0, repeat: None, next_repeat: None, secret: Secret::new(), question: None, is_shown_secret: false, crowd: Crowd::default(),
        forgot: Forgot::default(), is_first: true, is_held: false, is_on_link: false,
        note: String::new(), message: String::new(), shape: 0, under: None, touch: 0, board: Board::of_lock(),
        // The bridge says whether it was there on the desktop.
        has_board: std::env::var_os("UNIVERSAL_OS_KEYBOARD").is_some(),
    };
    let mut inbox = Inbox::new(socket);
    lock.ask(Ask::State);
    // Below zero it is not listened to.
    let mut bridge = 0;
    loop {
        let keeper = lock.question.as_ref().map_or(-1, |question| question.stream.as_raw_fd());
        let [compositor, clock, _, news] = wait([inbox.socket.as_raw_fd(), minutes.number(), keeper, bridge], lock.pause());
        if compositor {
            if !inbox.fill() {
                fail("the compositor is gone");
            }
            inbox.take(|object, opcode, args, files| lock.event(object, opcode, args, files, &picture));
        }
        if clock {
            minutes.wind();
            lock.screens.iter_mut().for_each(|screen| screen.clock.stale = true);
        }
        if news {
            match read_news() {
                Some((count, has_words)) => {
                    lock.messages = count.unwrap_or(lock.messages);
                    if has_words {
                        lock.words = read_words();
                        lock.form_changed();
                    }
                    lock.screens.iter_mut().for_each(|screen| screen.clock.stale = true);
                }
                None => bridge = -1,
            }
        }
        lock.hear();
        if lock.forgot.is_over() && !lock.is_busy() {
            lock.secret.clear();
            lock.message.clear();
            lock.forgot.end();
            lock.form_changed();
        }
        if lock.next_repeat.is_some_and(|next| next <= Instant::now()) {
            lock.press(BACKSPACE);
            lock.next_repeat = lock.repeat.map(|(_, then)| Instant::now() + then);
        }
        lock.draw();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wayland::{message, text};

    #[test]
    fn a_screen_that_takes_no_password_is_known_by_the_words_of_the_keeper() {
        // The same words as in account.rs of the keeper.
        assert!(include_str!("../universal-os-keeper/account.rs").contains("\"Wait {wait} seconds"));
        assert!(is_wait("Wait 60 seconds before you try again") && !is_wait("The password is not correct"));
    }

    #[test]
    fn answers_of_the_keeper_are_understood() {
        assert_eq!(read_answer(b"{\"answer\":null}\n"), Ok(Value::Null));
        assert_eq!(read_answer(b"{\"error\":\"The password is not correct\"}\n"), Err("The password is not correct".into()));
        // Everything else keeps the screen locked.
        for text in ["", "{}\n", "{\"answer\"", "[]\n", "true\n", "{\"event\":1}\n"] {
            assert!(read_answer(text.as_bytes()).is_err(), "{text}");
        }
    }

    #[test]
    fn messages_are_cut_out_whole_and_leave_nothing() {
        let (mut compositor, socket) = UnixStream::pair().unwrap();
        let mut inbox = Inbox::new(socket);
        let bytes = [message(7, 3, &[1, 2, 3, 4]), message(9, 0, &text("eDP-1"))].concat();
        let mut seen = Vec::new();
        for part in [&bytes[..17], &bytes[17..]] {
            compositor.write_all(part).unwrap();
            assert!(inbox.fill());
            inbox.take(|object, opcode, args, _| seen.push((object, opcode, args.to_vec())));
        }
        assert_eq!(seen, [(7, 3, vec![1, 2, 3, 4]), (9, 0, text("eDP-1"))]);
        assert!(inbox.end == 0 && inbox.bytes.iter().all(|byte| *byte == 0));
        drop(compositor);
        assert!(!inbox.fill());
    }

    #[test]
    fn the_keymap_is_read_from_a_shared_file() {
        let (compositor, socket) = UnixStream::pair().unwrap();
        let wayland = Wayland::on(compositor);
        let path = std::env::temp_dir().join(format!("uos-keymap-{}", std::process::id()));
        std::fs::write(&path, "xkb_keymap {}\0\0").unwrap();
        wayland.send_file(5, 0, &[Number(1), Number(15)], &File::open(&path).unwrap());
        let _ = std::fs::remove_file(path);
        let mut inbox = Inbox::new(socket);
        assert!(inbox.fill());
        let mut read = None;
        inbox.take(|_, _, args, files| read = read_shared(&files.pop_front().unwrap(), number(args, 4).into()));
        assert_eq!(read.as_deref(), Some("xkb_keymap {}"));
    }
}
