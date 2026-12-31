//! Small pictures of the windows of real apps, for the app switcher and the preview over the dock.
//!
//! labwc 0.8 copies only whole displays and does not tell where a window is. So two windows of our
//! own help: "below" lies right behind the window in front, and "above" right in front of it. Both
//! fill the display and are nearly clear. The display is copied twice, once while the one below is
//! a trace of blue and the one above a trace of red, and once while both are black. What got only
//! the red lies between them, so it is the window. What got both is behind it, and what got nothing
//! lies above, such as a message. The rest of the time the two lie behind the shell.
//!
//! So a picture shows how a window looked when it was in front the last time, and where it was.
//! Pictures are small, few, and only in memory. The page says which windows may have one.

use crate::picture::{shrink, write_png, Picture};
use crate::run::Answer;
use crate::wayland::Arg::{New, Number, Text};
use crate::wayland::{number, read_text, Wayland, REGISTRY};
use crate::windows::{Front, Windows};
use crate::{capture, files, overlay, owner, placing};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::Write;
use std::os::fd::{AsRawFd, FromRawFd};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The settings of the compositor know the two windows by this name and one more word.
pub const NAME: &str = "universal-os-tint";
/// How much colour they add, out of 255. The eye does not see it.
const TRACE: u32 = 3;
/// The most dots of a small picture.
const SMALL: [usize; 2] = [440, 300];
/// The most pictures, and the most memory of all of them.
const MOST: usize = 16;
const MOST_BYTES: usize = 3 << 20;
/// A window that came to the front gets a picture when it had the time to draw itself.
const SETTLED: Duration = Duration::from_millis(900);
/// So long nobody touched anything, so the window shows what somebody did in it.
const PAUSE: u32 = 2000;
/// Pictures that are made on the side are not renewed sooner, and those the page asks for are.
const OFTEN: Duration = Duration::from_secs(15);
const NOW: Duration = Duration::from_millis(700);
/// For everything that the compositor has to answer.
const PATIENCE: Duration = Duration::from_secs(1);
/// So long the page waits at most.
const HURRY: Duration = Duration::from_millis(400);

/* ---------- The connection ---------- */

/// One of the two helpers.
#[derive(Default)]
struct Tint {
    surface: u32,
    view: u32,
    shape: u32,
    window: u32,
    size: [u32; 2],
    is_ready: bool,
}

/// A copy of a display that is on its way.
#[derive(Default)]
struct Copy {
    frame: u32,
    /// Format, width, height, bytes of a row.
    about: Option<[u32; 4]>,
    is_turned: bool,
    is_good: Option<bool>,
}

struct Output {
    id: u32,
    global: u32,
    /// As it is mounted: quarters to the right, and from 4 on also mirrored.
    turn: u32,
}

#[derive(Default)]
struct Offers {
    compositor: u32,
    shm: u32,
    viewporter: u32,
    shells: u32,
    seat: u32,
    keyboards: u32,
    copier: u32,
    notifier: u32,
}

#[derive(Default)]
struct State {
    offers: Offers,
    outputs: Vec<Output>,
    tints: [Tint; 2],
    /// Blue, red, black.
    colors: [u32; 3],
    /// The display that the helpers fill.
    place: u32,
    keyboard: u32,
    pause: u32,
    /// Nobody touches anything.
    is_quiet: bool,
    copy: Copy,
    synced: u32,
    /// The compositor gave one of the helpers the keys, which belong to somebody else.
    has_keys: bool,
}

struct Link {
    wayland: Wayland,
    state: Mutex<State>,
    news: Condvar,
    start: Instant,
}

impl Link {
    fn connect() -> std::io::Result<Arc<Self>> {
        let link = Arc::new(Link { wayland: Wayland::connect()?, state: Mutex::default(), news: Condvar::new(), start: Instant::now() });
        let listener = Arc::clone(&link);
        std::thread::spawn(move || listener.wayland.listen(|object, opcode, args| listener.handle(object, opcode, args)));
        // Once for what the registry offers, and once for what these things tell.
        link.sync();
        link.sync();
        Ok(link)
    }

    fn send(&self, object: u32, opcode: u16, args: &[u32]) {
        let args: Vec<_> = args.iter().map(|value| Number(*value)).collect();
        self.wayland.send(object, opcode, &args);
    }

    /// Waits until this is so, but not for ever.
    fn until(&self, is_so: impl Fn(&State) -> bool) -> bool {
        let state = self.state.lock().unwrap();
        !self.news.wait_timeout_while(state, PATIENCE, |state| !is_so(state)).unwrap().1.timed_out()
    }

    fn sync(&self) -> bool {
        let done = self.wayland.send(1, 0, &[New]);
        self.until(|state| state.synced >= done)
    }

    fn handle(&self, object: u32, opcode: u16, args: &[u8]) {
        let mut state = self.state.lock().unwrap();
        match (object, opcode) {
            (REGISTRY, 0) => self.offered(&mut state, number(args, 0), &read_text(args, 4)),
            (REGISTRY, 1) => state.outputs.retain(|output| output.global != number(args, 0)),
            _ if object == state.offers.shells => self.send(object, 3, &[number(args, 0)]),
            _ if object == state.pause && object != 0 => {
                state.is_quiet = opcode == 0;
                if state.is_quiet {
                    tell(News::Quiet);
                }
            }
            _ if object == state.copy.frame && object != 0 => match opcode {
                0 => state.copy.about = Some([0, 4, 8, 12].map(|at| number(args, at))),
                1 => state.copy.is_turned = number(args, 0) & 1 != 0,
                2 | 3 => state.copy.is_good = Some(opcode == 2),
                _ => {}
            },
            _ => {
                if let Some(output) = state.outputs.iter_mut().find(|output| output.id == object) {
                    if opcode == 0 {
                        // After four numbers and one more there are two texts, and then this.
                        let skip = |at: usize| at + 4 + number(args, at).next_multiple_of(4) as usize;
                        output.turn = number(args, skip(skip(20)));
                    }
                } else if !self.tint_event(&mut state, object, opcode, args) && opcode == 0 && object > state.synced && args.len() == 4 {
                    state.synced = object;
                }
            }
        }
        self.news.notify_all();
    }

    fn tint_event(&self, state: &mut State, object: u32, opcode: u16, args: &[u8]) -> bool {
        let State { tints, has_keys, colors, .. } = state;
        for (tint, color) in tints.iter_mut().zip(colors) {
            if object == tint.window {
                if opcode == 0 {
                    tint.size = [number(args, 0), number(args, 4)];
                    // State 4 is the one that has the keys.
                    *has_keys |= (12..args.len()).step_by(4).any(|at| number(args, at) == 4);
                }
                return true;
            }
            if object == tint.shape {
                self.send(object, 4, &[number(args, 0)]);
                if tint.size.iter().all(|side| *side > 0) {
                    self.send(tint.view, 2, &tint.size);
                    self.send(tint.surface, 1, &[*color, 0, 0]);
                    tint.is_ready = true;
                }
                self.send(tint.surface, 6, &[]);
                return true;
            }
        }
        false
    }

    fn offered(&self, state: &mut State, name: u32, interface: &str) {
        let offers = &mut state.offers;
        let (place, version) = match interface {
            "wl_compositor" => (&mut offers.compositor, 4),
            "wl_shm" => (&mut offers.shm, 1),
            "wp_viewporter" => (&mut offers.viewporter, 1),
            "xdg_wm_base" => (&mut offers.shells, 1),
            "wl_seat" => (&mut offers.seat, 1),
            "zwp_virtual_keyboard_manager_v1" => (&mut offers.keyboards, 1),
            "zwlr_screencopy_manager_v1" => (&mut offers.copier, 1),
            "ext_idle_notifier_v1" => (&mut offers.notifier, 1),
            "wl_output" => {
                let id = self.wayland.bind(name, interface, 1);
                state.outputs.push(Output { id, global: name, turn: 0 });
                return;
            }
            _ => return,
        };
        *place = self.wayland.bind(name, interface, version);
    }

    /* ---------- The helpers ---------- */

    /// Makes the two windows and the keyboard. The compositor gives new windows the keys, so this is
    /// done once, before anybody works.
    fn prepare(&self) -> Answer<()> {
        let mut state = self.state.lock().unwrap();
        let Offers { compositor, shm, viewporter, shells, seat, keyboards, copier, notifier } = state.offers;
        if [compositor, shm, viewporter, shells, seat, keyboards, copier].contains(&0) {
            return Err("The compositor gives no pictures of the displays".into());
        }
        for (at, color) in [TRACE, TRACE << 16, 0].into_iter().enumerate() {
            let mut paper = Paper::new(self, shm, [8, 8], 0).map_err(|error| error.to_string())?;
            paper.dots().fill(TRACE << 24 | color);
            state.colors[at] = paper.id;
        }
        for (at, word) in ["below", "above"].into_iter().enumerate() {
            let surface = self.wayland.send(compositor, 0, &[New]);
            let view = self.wayland.send(viewporter, 1, &[New, Number(surface)]);
            // The compositor stretches the middle of it over the display. At its edges it would mix it
            // with nothing. These numbers count in parts of 256.
            self.send(view, 1, &[3 * 256, 3 * 256, 2 * 256, 2 * 256]);
            let shape = self.wayland.send(shells, 2, &[New, Number(surface)]);
            let window = self.wayland.send(shape, 1, &[New]);
            self.wayland.send(window, 3, &[Text(&format!("{NAME}-{word}"))]);
            self.send(window, 11, &[0]);
            // Everything that is pressed goes through it.
            let nothing = self.wayland.send(compositor, 1, &[New]);
            self.send(surface, 5, &[nothing]);
            self.send(nothing, 0, &[]);
            self.send(surface, 6, &[]);
            state.tints[at] = Tint { surface, view, shape, window, ..Tint::default() };
        }
        state.keyboard = self.wayland.send(keyboards, 0, &[Number(seat), New]);
        let keymap = placing::keymap();
        let file = memory(keymap.as_bytes()).map_err(|error| error.to_string())?;
        self.wayland.send_file(state.keyboard, 0, &[Number(1), Number(keymap.len() as u32)], &file);
        if notifier != 0 {
            state.pause = self.wayland.send(notifier, 1, &[New, Number(PAUSE), Number(seat)]);
        }
        drop(state);
        if self.until(|state| state.tints.iter().all(|tint| tint.is_ready)) { Ok(()) } else { Err("The helpers did not appear".into()) }
    }

    fn press(&self, key: u32) {
        let keyboard = self.state.lock().unwrap().keyboard;
        let time = self.start.elapsed().as_millis() as u32;
        self.send(keyboard, 1, &[time, key, 1]);
        self.send(keyboard, 1, &[time, key, 0]);
    }

    /// Both helpers fill this display.
    fn go_to(&self, output: u32) {
        let mut state = self.state.lock().unwrap();
        if state.place == output {
            return;
        }
        state.place = output;
        for tint in &state.tints {
            // The compositor does not take another display for one that fills a display already.
            self.send(tint.window, 12, &[]);
            self.send(tint.window, 11, &[output]);
        }
        drop(state);
        self.sync();
        // The compositor tells the new size when it has nothing else to do.
        std::thread::sleep(Duration::from_millis(40));
    }

    fn paint(&self, is_colored: bool) {
        let state = self.state.lock().unwrap();
        for (at, tint) in state.tints.iter().enumerate() {
            self.send(tint.surface, 1, &[state.colors[if is_colored { at } else { 2 }], 0, 0]);
            self.send(tint.surface, 2, &[0, 0, i32::MAX as u32, i32::MAX as u32]);
            self.send(tint.surface, 6, &[]);
        }
    }

    /// Copies a display with everything that was asked for before.
    fn copy(&self, output: u32) -> Answer<Picture> {
        let (frame, shm) = {
            let mut state = self.state.lock().unwrap();
            let frame = self.wayland.send(state.offers.copier, 0, &[New, Number(0), Number(output)]);
            state.copy = Copy { frame, ..Copy::default() };
            (frame, state.offers.shm)
        };
        let failed = || "The display could not be copied".to_string();
        self.until(|state| state.copy.about.is_some() || state.copy.is_good.is_some());
        let about = self.state.lock().unwrap().copy.about;
        let result = about.ok_or_else(failed).and_then(|[format, width, height, row]| {
            // Four bytes for a dot, as wl_shm has them: ARGB, XRGB, ABGR, XBGR.
            let is_swapped = match format {
                0 | 1 => false,
                0x3432_4241 | 0x3432_4258 => true,
                _ => return Err(failed()),
            };
            if row != width * 4 || width * height == 0 || width.max(height) > 16_384 {
                return Err(failed());
            }
            let mut paper = Paper::new(self, shm, [width, height], format).map_err(|error| error.to_string())?;
            self.send(frame, 0, &[paper.id]);
            self.until(|state| state.copy.is_good.is_some());
            let state = self.state.lock().unwrap();
            let picture = (state.copy.is_good == Some(true)).then(|| paper.read(is_swapped, state.copy.is_turned));
            drop(state);
            self.send(paper.id, 0, &[]);
            picture.ok_or_else(failed)
        });
        self.send(frame, 1, &[]);
        result
    }

    /// A display by its global number: its number here, and how it is mounted.
    fn output(&self, global: u32) -> Option<(u32, u32)> {
        let state = self.state.lock().unwrap();
        state.outputs.iter().find(|output| output.global == global).map(|output| (output.id, output.turn))
    }

    /// The window in front, and its place. If it lies on several displays, the largest part of it.
    fn shoot(&self, front: &Front, is_alone: bool) -> Option<(Picture, Option<Place>)> {
        let is_simple = front.is_full && is_alone && front.outputs.len() == 1;
        let parts = front.outputs.iter().filter_map(|global| {
            let (output, turn) = self.output(*global)?;
            let (picture, place) = if is_simple { self.copy(output).map(|all| (all, ALL)) } else { self.part(output, is_alone) }.ok()?;
            let mut little = small(&picture);
            if !is_simple {
                lighten(&mut little);
            }
            // On a display that is turned, the place would be one of the display and not of the page.
            Some((picture.pixels.len(), turned(&little, turn), (turn == 0 && front.outputs.len() == 1).then_some(place)))
        });
        parts.max_by_key(|(size, ..)| *size).map(|(_, picture, place)| (picture, place))
    }

    /// The window in front, cut out of this display.
    fn part(&self, output: u32, is_alone: bool) -> Answer<(Picture, Place)> {
        self.go_to(output);
        self.paint(true);
        self.press(placing::TINTS_IN);
        let colored = self.copy(output);
        self.paint(false);
        let plain = colored.and_then(|colored| Ok((colored, self.copy(output)?)));
        self.press(placing::TINTS_OUT);
        let (colored, plain) = plain?;
        let (picture, corner) = cut(&colored, &plain, is_alone).ok_or("The window could not be told from the rest")?;
        let place = place(corner, &picture, &plain);
        Ok((picture, place))
    }
}

fn memory(bytes: &[u8]) -> std::io::Result<File> {
    let id = unsafe { libc::memfd_create(c"pictures".as_ptr(), libc::MFD_CLOEXEC) };
    if id < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let mut file = unsafe { File::from_raw_fd(id) };
    file.write_all(bytes)?;
    Ok(file)
}

/// Memory that the compositor reads or writes.
struct Paper {
    id: u32,
    width: usize,
    count: usize,
    memory: *mut u32,
}

impl Paper {
    fn new(link: &Link, shm: u32, [width, height]: [u32; 2], format: u32) -> std::io::Result<Self> {
        let (file, bytes) = (memory(&[])?, width * height * 4);
        file.set_len(bytes.into())?;
        let access = libc::PROT_READ | libc::PROT_WRITE;
        let place = unsafe { libc::mmap(std::ptr::null_mut(), bytes as usize, access, libc::MAP_SHARED, file.as_raw_fd(), 0) };
        if place == libc::MAP_FAILED {
            return Err(std::io::Error::last_os_error());
        }
        let pool = link.wayland.send_file(shm, 0, &[New, Number(bytes)], &file);
        let id = link.wayland.send(pool, 0, &[New, Number(0), Number(width), Number(height), Number(width * 4), Number(format)]);
        link.send(pool, 1, &[]);
        Ok(Paper { id, width: width as usize, count: (width * height) as usize, memory: place.cast() })
    }

    fn dots(&mut self) -> &mut [u32] {
        unsafe { std::slice::from_raw_parts_mut(self.memory, self.count) }
    }

    fn read(&mut self, is_swapped: bool, is_turned: bool) -> Picture {
        let width = self.width;
        let mut pixels = Vec::with_capacity(self.count);
        let mut take = |row: &[u32]| {
            if is_swapped {
                pixels.extend(row.iter().map(|dot| 0xff00_0000 | (dot & 0xff00) | (dot & 0xff) << 16 | (dot >> 16 & 0xff)));
            } else {
                pixels.extend(row.iter().map(|dot| 0xff00_0000 | dot));
            }
        };
        let rows = self.dots().chunks_exact(width);
        if is_turned { rows.rev().for_each(&mut take) } else { rows.for_each(&mut take) }
        Picture { width, height: pixels.len() / width, pixels }
    }
}

impl Drop for Paper {
    fn drop(&mut self) {
        unsafe { libc::munmap(self.memory.cast(), self.count * 4) };
    }
}

/* ---------- Telling the window from the rest ---------- */

/// What the two copies say about one dot.
#[derive(Clone, Copy, PartialEq)]
enum Dot {
    /// Between the helpers.
    Window,
    /// Behind both of them.
    Behind,
    /// In front of both of them.
    Above,
    /// It changed by itself between the copies, as in a film.
    Moving,
}

/// Dots are also looked at in squares, because in a film some of them always stay as they are.
const SQUARE: usize = 8;
/// Fewer squares than this next to each other are no window.
const LEAST: usize = 12;
/// So many dots of a square have to say the same.
const SOME: usize = 8;

/// How much more blue and red the first copy has.
fn change(colored: u32, plain: u32) -> [i32; 2] {
    [0, 16].map(|shift| (colored >> shift & 0xff) as i32 - (plain >> shift & 0xff) as i32)
}

fn kind([blue, red]: [i32; 2], green: i32) -> Dot {
    let trace = TRACE as i32;
    let (is_none, is_all) = (|part: i32| part.abs() < 2, |part: i32| (part - trace).abs() < 2);
    match () {
        // The helpers never change green.
        () if green.abs() > 1 => Dot::Moving,
        // Without any blue: in the shadow around the window there is a little of it.
        () if is_all(red) && blue == 0 => Dot::Window,
        () if is_all(red) && is_all(blue) => Dot::Behind,
        () if is_none(red) && is_none(blue) => Dot::Above,
        () => Dot::Moving,
    }
}

/// The same for a dot of both copies. Nearly all of them stand still and are known at once.
fn compare(colored: u32, plain: u32) -> Dot {
    const WINDOW: u32 = TRACE << 16;
    const BEHIND: u32 = TRACE << 16 | TRACE;
    match colored.wrapping_sub(plain) {
        WINDOW => Dot::Window,
        BEHIND => Dot::Behind,
        0 => Dot::Above,
        _ => kind(change(colored, plain), (colored >> 8 & 0xff) as i32 - (plain >> 8 & 0xff) as i32),
    }
}

/// The dots of both copies, compared.
struct Dots<'a> {
    colored: &'a Picture,
    plain: &'a Picture,
}

impl Dots<'_> {
    /// A part of a row, in both copies.
    fn row(&self, y: usize, from: usize, to: usize) -> impl Iterator<Item = (u32, u32)> + '_ {
        let place = y * self.plain.width + from..y * self.plain.width + to;
        self.colored.pixels[place.clone()].iter().copied().zip(self.plain.pixels[place].iter().copied())
    }

    /// What the dots of a square say: how many are in the window, behind it and above it.
    fn votes(&self, column: usize, row: usize) -> [usize; 3] {
        let mut votes = [0; 3];
        for y in row * SQUARE..(row + 1) * SQUARE {
            for (colored, plain) in self.row(y, column * SQUARE, (column + 1) * SQUARE) {
                match compare(colored, plain) {
                    Dot::Window => votes[0] += 1,
                    Dot::Behind => votes[1] += 1,
                    Dot::Above => votes[2] += 1,
                    Dot::Moving => {}
                }
            }
        }
        votes
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Square {
    /// All of it is a part of the window.
    Whole,
    Window,
    /// Everything in it moves, as far as one can tell.
    Unsure,
    /// Something lies above the window there, such as a menu.
    Above,
    Other,
}

struct Squares {
    wide: usize,
    all: Vec<Square>,
}

impl Squares {
    fn new(dots: &Dots) -> Self {
        let (wide, high) = (dots.plain.width / SQUARE, dots.plain.height / SQUARE);
        let square = |at: usize| match dots.votes(at % wide, at / wide) {
            [window, ..] if window == SQUARE * SQUARE => Square::Whole,
            [window, behind, above] if window >= SOME && window > 2 * (behind + above) => Square::Window,
            [_, _, above] if above * 4 >= SQUARE * SQUARE * 3 => Square::Above,
            [_, behind, _] if behind >= SOME => Square::Other,
            _ => Square::Unsure,
        };
        Squares { wide, all: (0..wide * high).map(square).collect() }
    }

    fn at(&self, column: usize, row: usize) -> Square {
        if column < self.wide { self.all.get(row * self.wide + column).copied().unwrap_or(Square::Other) } else { Square::Other }
    }

    fn is_window(&self, column: usize, row: usize) -> bool {
        matches!(self.at(column, row), Square::Whole | Square::Window)
    }

    /// Around everything that is large enough: left, top, right, bottom.
    fn extent(&self) -> Option<[usize; 4]> {
        let mut left_over: Vec<bool> = self.all.iter().map(|square| matches!(square, Square::Whole | Square::Window)).collect();
        let mut whole: Option<[usize; 4]> = None;
        for start in 0..left_over.len() {
            if !std::mem::take(&mut left_over[start]) {
                continue;
            }
            let (mut open, mut count, mut area) = (vec![start], 0, [usize::MAX, usize::MAX, 0, 0]);
            while let Some(at) = open.pop() {
                count += 1;
                let (x, y) = (at % self.wide, at / self.wide);
                area = [area[0].min(x), area[1].min(y), area[2].max(x + 1), area[3].max(y + 1)];
                let next = [(x > 0).then(|| at - 1), (x + 1 < self.wide).then_some(at + 1), at.checked_sub(self.wide), Some(at + self.wide)];
                open.extend(next.into_iter().flatten().filter(|at| left_over.get_mut(*at).is_some_and(std::mem::take)));
            }
            if count >= LEAST {
                let [left, top, right, bottom] = whole.unwrap_or(area);
                whole = Some([left.min(area[0]), top.min(area[1]), right.max(area[2]), bottom.max(area[3])]);
            }
        }
        whole
    }

    /// Whether what moves there belongs to the window: it has the window on three sides. The empty
    /// corner next to a dialog has it only on two. Around something that lies above, its shadow
    /// looks as if it moved.
    fn is_inside(&self, column: usize, row: usize, [left, top, right, bottom]: [usize; 4]) -> bool {
        let around = |at: usize| at.saturating_sub(1)..=at + 1;
        if around(row).any(|y| around(column).any(|x| self.at(x, y) == Square::Above)) {
            return false;
        }
        match self.at(column, row) {
            Square::Whole | Square::Window => true,
            Square::Above | Square::Other => false,
            Square::Unsure => {
                let sides = [
                    (left..column).any(|x| self.is_window(x, row)),
                    (column + 1..right).any(|x| self.is_window(x, row)),
                    (top..row).any(|y| self.is_window(column, y)),
                    (row + 1..bottom).any(|y| self.is_window(column, y)),
                ];
                sides.into_iter().filter(|side| *side).count() >= 3
            }
        }
    }
}

/// Left, top, width and height, as parts of the display. The page does not count in the same dots.
type Place = [f32; 4];
const ALL: Place = [0.0, 0.0, 1.0, 1.0];

fn place([left, top]: [usize; 2], picture: &Picture, display: &Picture) -> Place {
    let [wide, high] = [display.width.max(1), display.height.max(1)].map(|side| side as f32);
    [left as f32 / wide, top as f32 / high, picture.width as f32 / wide, picture.height as f32 / high]
}

/// Cuts the window out of the second copy, and tells where its left upper corner is. What is not
/// surely a part of it stays empty. When something can lie above it, that also goes for what moves.
fn cut(colored: &Picture, plain: &Picture, is_alone: bool) -> Option<(Picture, [usize; 2])> {
    let (width, height) = (plain.width, plain.height);
    if (colored.width, colored.height) != (width, height) || width < SQUARE {
        return None;
    }
    let dots = Dots { colored, plain };
    let squares = Squares::new(&dots);
    let area = squares.extent()?;
    // A window can end inside of a square, so the squares around it are looked at too.
    let [left, top] = [area[0], area[1]].map(|side| side.saturating_sub(1) * SQUARE);
    let [right, bottom] = [((area[2] + 1) * SQUARE).min(width), ((area[3] + 1) * SQUARE).min(height)];
    let mut pixels = Vec::with_capacity((right - left) * (bottom - top));
    // For each square of the row: all of it, what moves too, or only what is proven.
    let mut parts: Vec<(bool, bool)> = Vec::new();
    for y in top..bottom {
        if y % SQUARE == 0 {
            let part = |column: usize| (squares.at(column, y / SQUARE) == Square::Whole, is_alone && squares.is_inside(column, y / SQUARE, area));
            parts = (left / SQUARE..right.div_ceil(SQUARE)).map(part).collect();
        }
        for (at, (is_whole, moves_too)) in parts.iter().enumerate() {
            let from = left + at * SQUARE;
            let row = dots.row(y, from, (from + SQUARE).min(right));
            if *is_whole {
                pixels.extend(row.map(|(_, plain)| plain));
                continue;
            }
            pixels.extend(row.map(|(colored, plain)| match compare(colored, plain) {
                Dot::Window => plain,
                Dot::Moving | Dot::Above if *moves_too => plain,
                _ => 0,
            }));
        }
    }
    // Mostly covered: the older picture says more than what is left of it.
    let full = pixels.iter().filter(|dot| **dot != 0).count();
    let whole = (area[2] - area[0]) * (area[3] - area[1]) * SQUARE * SQUARE;
    (full * 4 > whole * 3).then(|| {
        let (picture, [x, y]) = trimmed(Picture { width: right - left, height: bottom - top, pixels });
        (picture, [left + x, top + y])
    })
}

/// The black one above the window took a little of the light.
fn lighten(picture: &mut Picture) {
    let light = |part: u8| ((u32::from(part) * 255 + 126) / (255 - TRACE)).min(255) as u8;
    for dot in &mut picture.pixels {
        let [alpha, red, green, blue] = dot.to_be_bytes();
        // No colour is more than what it covers.
        *dot = u32::from_be_bytes([alpha, light(red).min(alpha), light(green).min(alpha), light(blue).min(alpha)]);
    }
}

/// Without the empty rows and columns around it. Also tells how many are gone at the left and above.
fn trimmed(picture: Picture) -> (Picture, [usize; 2]) {
    let Picture { width, height, pixels } = &picture;
    // A few dots alone are no edge.
    let is_edge = |count: usize, of: usize| count * 8 >= of;
    let rows: Vec<usize> = pixels.chunks_exact(*width).map(|row| row.iter().filter(|dot| **dot != 0).count()).collect();
    let mut columns = vec![0; *width];
    pixels.chunks_exact(*width).for_each(|row| row.iter().zip(&mut columns).for_each(|(dot, count)| *count += usize::from(*dot != 0)));
    let ends = |counts: &[usize]| {
        let most = counts.iter().copied().max().unwrap_or(0).max(1);
        let first = counts.iter().position(|count| is_edge(*count, most)).unwrap_or(0);
        let last = counts.iter().rposition(|count| is_edge(*count, most)).unwrap_or(0);
        (first, last + 1)
    };
    let ((left, right), (top, bottom)) = (ends(&columns), ends(&rows));
    debug_assert!(bottom <= *height);
    let pixels = (top..bottom).flat_map(|y| pixels[y * width + left..y * width + right].iter().copied()).collect();
    (Picture { width: right - left, height: bottom - top, pixels }, [left, top])
}

fn small(picture: &Picture) -> Picture {
    let scale = SMALL.iter().zip([picture.width, picture.height]).map(|(most, side)| *most as f32 / side.max(1) as f32).fold(1.0, f32::min);
    shrink(picture, (picture.width as f32 * scale) as usize, (picture.height as f32 * scale) as usize)
}

/// As the person sees it, when the display stands on its side or on its head.
fn turned(picture: &Picture, turn: u32) -> Picture {
    let (wide, high) = (picture.width, picture.height);
    let (width, height) = if turn % 2 == 1 { (high, wide) } else { (wide, high) };
    let mut pixels = Vec::with_capacity(picture.pixels.len());
    for y in 0..height {
        for x in 0..width {
            let x = if turn >= 4 { width - 1 - x } else { x };
            let (from_x, from_y) = match turn % 4 {
                0 => (x, y),
                1 => (wide - 1 - y, x),
                2 => (wide - 1 - x, high - 1 - y),
                _ => (y, high - 1 - x),
            };
            pixels.push(picture.pixels[from_y * wide + from_x]);
        }
    }
    Picture { width, height, pixels }
}

/* ---------- Which pictures there are ---------- */

struct Kept {
    window: u32,
    /// The window that this one belongs to, or 0. The picture shows both.
    parent: u32,
    time: Instant,
    file: Arc<Vec<u8>>,
    place: Option<Place>,
}

#[derive(Default)]
struct Store {
    /// The newest one last.
    pictures: Vec<Kept>,
    /// Windows that may have one. The page knows which apps have a password.
    allowed: BTreeSet<u32>,
    /// What is known of every window that is open.
    secrets: BTreeMap<u32, Secret>,
    /// Somebody just asked here for a private window of a browser.
    private_until: Option<Instant>,
    /// Whether windows open while this is watching, and were not there before.
    is_watching: bool,
    /// The last window that was tried, also without success. The key for the helpers counts as a
    /// sign of life, so one try after the other would keep the display awake.
    tried: Option<(u32, Instant)>,
}

impl Store {
    fn is_open(&self, window: u32) -> bool {
        self.allowed.contains(&window) && self.secrets.get(&window) == Some(&Secret::No)
    }

    fn may(&self, front: &Front) -> bool {
        self.is_open(front.id) && (front.parent == 0 || self.is_open(front.parent))
    }

    /// Whether the last picture of this window, or the last try, is older than that.
    fn is_due(&self, window: u32, age: Duration) -> bool {
        let made = self.pictures.iter().find(|kept| kept.window == window).map(|kept| kept.time);
        let tried = self.tried.filter(|(last, _)| *last == window).map(|(_, time)| time);
        made.max(tried).is_none_or(|time| time.elapsed() > age)
    }

    fn keep(&mut self, front: &Front, file: Vec<u8>, place: Option<Place>) {
        self.pictures.retain(|kept| kept.window != front.id);
        self.pictures.push(Kept { window: front.id, parent: front.parent, time: Instant::now(), file: Arc::new(file), place });
        let size = |pictures: &[Kept]| pictures.iter().map(|kept| kept.file.len()).sum::<usize>();
        while self.pictures.len() > MOST || size(&self.pictures) > MOST_BYTES {
            self.pictures.remove(0);
        }
    }

    /// The newest picture that shows this window.
    fn find(&self, window: u32) -> Option<&Kept> {
        self.pictures.iter().rev().find(|kept| kept.window == window || kept.parent == window)
    }

    fn tidy(&mut self) {
        let mut pictures = std::mem::take(&mut self.pictures);
        pictures.retain(|kept| self.is_open(kept.window) && (kept.parent == 0 || self.is_open(kept.parent)));
        self.pictures = pictures;
    }

    /// Goes through the windows that are open: number, app, title.
    fn see(&mut self, windows: &[(u32, String, String)]) {
        let is_asked = self.private_until.is_some_and(|until| Instant::now() < until);
        let mut secrets = BTreeMap::new();
        for (id, app, title) in windows {
            let is_only = || !windows.iter().any(|(other, name, _)| other != id && name == app);
            let secret = match self.secrets.get(id) {
                Some(Secret::Yes) => Secret::Yes,
                _ if is_private(title) => Secret::Yes,
                Some(Secret::No) => Secret::No,
                _ if !is_browser(app) => Secret::No,
                None if is_asked => {
                    self.private_until = None;
                    Secret::Yes
                }
                _ if is_new_page(title) => Secret::No,
                None if self.is_watching && is_only() => Secret::No,
                _ => Secret::Unsure,
            };
            secrets.insert(*id, secret);
        }
        self.secrets = secrets;
        self.is_watching = true;
        self.allowed.retain(|id| self.secrets.contains_key(id));
        // The next window can get the number of one that closed.
        self.tried = self.tried.filter(|(id, _)| self.secrets.contains_key(id));
        self.tidy();
    }
}

/// Whether a window is a private one of a browser. It stays what it is, whatever it shows next.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Secret {
    No,
    /// Brave and its relatives write it only into the title of the first page. A window that opened
    /// with another page, from a link or a tab of a window before it, says nothing.
    Unsure,
    Yes,
}

fn is_browser(app: &str) -> bool {
    const NAMES: [&str; 16] = [
        "brave", "chrom", "edge", "vivaldi", "opera", "thorium", "firefox", "librewolf", "waterfox", "floorp", "zen-browser", "zen_browser", "mullvad", "epiphany",
        "falkon", "konqueror",
    ];
    let app = app.to_lowercase();
    // An app from the web has the name of its page in it, and is never private.
    !app.contains("__") && NAMES.iter().any(|name| app.contains(name))
}

/// The first page of a usual window. A private one has another name for it.
fn is_new_page(title: &str) -> bool {
    let page = title.split(" - ").next().unwrap_or_default().trim();
    ["New Tab", "علامة تبويب جديدة", "Mozilla Firefox", "Firefox", "LibreWolf"].contains(&page)
}

/// Browsers write it into the title of such a window, some only of its first page.
fn is_private(title: &str) -> bool {
    let title = title.to_lowercase();
    ["private browsing", "private window", "private tab", "inprivate", "incognito", "(private)", "tor browser"].iter().any(|word| title.contains(word))
}

/* ---------- When a picture is made ---------- */

enum News {
    /// Another window has the keys, or one changed.
    Windows,
    /// Nobody touched anything for a moment.
    Quiet,
    /// The page wants the newest one now, and waits.
    Asked(Sender<()>),
}

static NEWS: OnceLock<Sender<News>> = OnceLock::new();
static STORE: Mutex<Store> = Mutex::new(Store { pictures: Vec::new(), allowed: BTreeSet::new(), secrets: BTreeMap::new(), private_until: None, is_watching: false, tried: None });

fn tell(news: News) {
    if let Some(sender) = NEWS.get() {
        let _ = sender.send(news);
    }
}

/// After every change of the windows.
pub fn seen(windows: &Windows) {
    STORE.lock().unwrap().see(&windows.titles());
    tell(News::Windows);
}

/// The next window of a browser is a private one, as somebody asked for it here.
pub fn private_next() {
    STORE.lock().unwrap().private_until = Some(Instant::now() + Duration::from_secs(15));
}

/// Makes pictures as long as the compositor runs. It sleeps until something happens. `is_resting`
/// tells whether the displays are dark because nobody is here.
pub fn keep(windows: &Windows, is_resting: impl Fn() -> bool) {
    let (sender, news) = channel();
    let link = match Link::connect() {
        Ok(link) => link,
        Err(error) => return eprintln!("There are no pictures of windows: {error}"),
    };
    let _ = NEWS.set(sender);
    // The first window of all has to be the shell, see windows.rs.
    while !windows.has_shell() {
        let _ = news.recv_timeout(Duration::from_secs(1));
    }
    if let Err(error) = link.prepare() {
        return eprintln!("There are no pictures of windows: {error}");
    }
    link.press(placing::TINTS_OUT);
    windows.next();
    link.state.lock().unwrap().has_keys = false;
    follow(&link, windows, &news, is_resting);
}

fn follow(link: &Link, windows: &Windows, news: &Receiver<News>, is_resting: impl Fn() -> bool) {
    let (mut last, mut due): (Option<(u32, String, bool)>, Option<Instant>) = (None, None);
    loop {
        let next = match due {
            Some(due) => news.recv_timeout(due.saturating_duration_since(Instant::now())),
            None => news.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        match next {
            Ok(News::Windows) => {
                let front = windows.in_front().map(|front| (front.id, front.title, front.is_full));
                if front != last {
                    due = front.is_some().then(|| Instant::now() + SETTLED);
                    last = front;
                }
            }
            Ok(News::Quiet) => take(link, windows, OFTEN),
            Ok(News::Asked(answer)) => {
                take(link, windows, NOW);
                let _ = answer.send(());
            }
            Err(RecvTimeoutError::Timeout) => {
                due = None;
                // The key for the helpers counts as a sign of life, and would light a dark display. So
                // while nobody does anything, only a window without a picture gets one, and just once.
                let is_quiet = link.state.lock().unwrap().is_quiet;
                if !is_quiet || !is_resting() {
                    take(link, windows, if is_quiet { Duration::MAX } else { OFTEN });
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
        if std::mem::take(&mut link.state.lock().unwrap().has_keys) {
            windows.next();
        }
    }
}

fn take(link: &Link, windows: &Windows, age: Duration) {
    let Some(front) = windows.in_front() else { return };
    // One that stays on top is above both helpers.
    if owner::is_locked() || !capture::state().is_null() || placing::is_on_top(front.id) {
        return;
    }
    let mut store = STORE.lock().unwrap();
    if !store.may(&front) || !store.is_due(front.id, age) {
        return;
    }
    store.tried = Some((front.id, Instant::now()));
    drop(store);
    // The small window of the player also stays on top.
    let has_player = windows.titles().iter().any(|(id, app, _)| app == "universal-os-player" && *id != front.id);
    let is_alone = !placing::is_any_on_top() && !overlay::is_running() && !has_player;
    let picture = link.shoot(&front, is_alone);
    // They wait behind the shell. On another display nothing would cover them.
    if let Some((home, _)) = windows.home().and_then(|global| link.output(global)) {
        link.go_to(home);
    }
    let Some((picture, place)) = picture else { return };
    let file = write_png(&picture, 1.0);
    // It took a moment, and somebody can have gone on in that time.
    let is_same = windows.in_front().is_some_and(|now| now.id == front.id && now.is_full == front.is_full && !is_private(&now.title));
    let mut store = STORE.lock().unwrap();
    if is_same && !owner::is_locked() && store.may(&front) {
        store.keep(&front, file, place);
    }
}

/* ---------- What the page asks ---------- */

fn ids(value: &Value) -> impl Iterator<Item = u32> + '_ {
    value.as_array().into_iter().flatten().filter_map(|id| u32::try_from(id.as_u64()?).ok())
}

/// Only these windows may have a picture. Those of the others are gone at once.
pub fn allow(windows: &Value) {
    let mut store = STORE.lock().unwrap();
    store.allowed = ids(windows).collect();
    store.tidy();
}

/// Renews the picture of the window in front, before something comes above it.
pub fn renew() {
    let (sender, answer) = channel();
    tell(News::Asked(sender));
    let _ = answer.recv_timeout(HURRY);
}

/// The pictures of these windows, as far as there are some, by their numbers.
pub fn list(windows: &Value) -> Value {
    let store = STORE.lock().unwrap();
    let found = ids(windows).filter_map(|id| Some((id.to_string(), Arc::clone(&store.find(id)?.file))));
    let found: Vec<_> = found.collect();
    drop(store);
    found.into_iter().map(|(id, file)| (id, format!("data:image/png;base64,{}", files::base64(&file)).into())).collect::<Map<_, _>>().into()
}

/// Where these windows were when their picture was made: left, top, width and height, as parts of
/// the display. A window that was moved after that is somewhere else.
pub fn places(windows: &Value) -> Value {
    let store = STORE.lock().unwrap();
    ids(windows).filter_map(|id| Some((id.to_string(), store.find(id)?.place?.to_vec().into()))).collect::<Map<_, _>>().into()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: [usize; 2] = [320, 240];
    /// The window that is looked for.
    const PLACE: [usize; 4] = [40, 32, 280, 208];

    fn is_in([left, top, right, bottom]: [usize; 4], x: usize, y: usize) -> bool {
        (left..right).contains(&x) && (top..bottom).contains(&y)
    }

    /// The two copies of a display, as the compositor makes them. `look` gives for a dot what is
    /// there in the first and in the second one, without the helpers, and where it lies.
    fn copies(look: impl Fn(usize, usize) -> (u32, u32, Dot)) -> [Picture; 2] {
        let mix = |color: u32, tint: u32| {
            let part = |shift: u32| (((color >> shift & 0xff) * (255 - TRACE) + 127) / 255 + (tint >> shift & 0xff)).min(255) << shift;
            part(0) | part(8) | part(16)
        };
        let copy = |is_colored: bool| {
            let [below, above] = if is_colored { [TRACE, TRACE << 16] } else { [0, 0] };
            let dots = (0..SIZE[0] * SIZE[1]).map(|at| {
                let (first, second, dot) = look(at % SIZE[0], at / SIZE[0]);
                let color = if is_colored { first } else { second };
                let seen = match dot {
                    Dot::Behind => mix(mix(color, below), above),
                    Dot::Above => color,
                    _ => mix(color, above),
                };
                0xff00_0000 | seen
            });
            Picture { width: SIZE[0], height: SIZE[1], pixels: dots.collect() }
        };
        [copy(true), copy(false)]
    }

    fn noise(x: usize, y: usize, time: usize) -> u32 {
        ((x * 7919 + y * 104_729 + time * 1_299_709).wrapping_mul(2_654_435_761) >> 7) as u32 & 0xff_ffff
    }

    const DESKTOP: (u32, u32, Dot) = (0x33_5577, 0x33_5577, Dot::Behind);

    #[test]
    fn a_window_is_cut_out_of_the_display() {
        for color in [0x00_0000, 0xff_ffff, 0x80_4020, 0x01_0203] {
            let [colored, plain] = copies(|x, y| if is_in(PLACE, x, y) { (color, color, Dot::Window) } else { DESKTOP });
            let (mut picture, corner) = cut(&colored, &plain, true).unwrap();
            lighten(&mut picture);
            assert_eq!(([picture.width, picture.height], corner), ([240, 176], [40, 32]));
            assert_eq!(place(corner, &picture, &plain), [0.125, 32.0 / 240.0, 0.75, 176.0 / 240.0]);
            let is_near = |dot: &u32| [0, 8, 16].iter().all(|shift| (dot >> shift & 0xff).abs_diff(color >> shift & 0xff) < 2) && dot >> 24 == 255;
            assert!(picture.pixels.iter().all(is_near), "{color:06x}");
        }
        let [colored, plain] = copies(|_, _| DESKTOP);
        assert!(cut(&colored, &plain, true).is_none());
    }

    #[test]
    fn what_moves_in_a_window_belongs_to_it_and_what_moves_behind_it_does_not() {
        let film = [64, 56, 250, 190];
        let look = |x, y| match () {
            () if is_in(film, x, y) => (noise(x, y, 1), noise(x, y, 2), Dot::Window),
            () if is_in(PLACE, x, y) => (0xee_eeee, 0xee_eeee, Dot::Window),
            () => (noise(x, y, 3), noise(x, y, 4), Dot::Behind),
        };
        let [colored, plain] = copies(look);
        let (picture, _) = cut(&colored, &plain, true).unwrap();
        assert!(picture.width.abs_diff(240) <= 2 * SQUARE && picture.height.abs_diff(176) <= 2 * SQUARE, "{}x{}", picture.width, picture.height);
        let full = picture.pixels.iter().filter(|dot| **dot != 0).count();
        assert!(full * 100 > 240 * 176 * 95);
        // As soon as something can lie above, nothing of what moves is sure.
        assert!(cut(&colored, &plain, false).is_none());
    }

    #[test]
    fn nothing_that_lies_above_a_window_gets_into_its_picture() {
        const SECRET: u32 = 0x12_ff34;
        let menu = [100, 80, 170, 120];
        let is_secret = |dot: &&u32| [0, 8, 16].iter().all(|shift| (*dot >> shift & 0xff).abs_diff(SECRET >> shift & 0xff) < 5);
        for is_alone in [true, false] {
            for is_film in [true, false] {
                let look = |x, y| match () {
                    () if is_in(menu, x, y) => (SECRET, SECRET, Dot::Above),
                    () if is_film && is_in([60, 60, 200, 150], x, y) => (noise(x, y, 1), noise(x, y, 2), Dot::Window),
                    () if is_in(PLACE, x, y) => (0xee_eeee, 0xee_eeee, Dot::Window),
                    () => DESKTOP,
                };
                let [colored, plain] = copies(look);
                let Some((mut picture, _)) = cut(&colored, &plain, is_alone) else {
                    assert!(is_film, "one that stands still has a picture");
                    continue;
                };
                lighten(&mut picture);
                assert_eq!(picture.pixels.iter().filter(is_secret).count(), 0, "{is_alone} {is_film}");
            }
        }
        // With another window over most of it, there is no picture.
        let look = |x, y| match () {
            () if is_in([60, 60, 320, 240], x, y) => (SECRET, SECRET, Dot::Above),
            () if is_in(PLACE, x, y) => (0xee_eeee, 0xee_eeee, Dot::Window),
            () => DESKTOP,
        };
        let [colored, plain] = copies(look);
        assert!(cut(&colored, &plain, true).is_none() && cut(&colored, &plain, false).is_none());
    }

    #[test]
    fn a_picture_stands_upright() {
        // a b c
        // d e f
        let look = |turn| {
            let Picture { width, height, pixels } = turned(&Picture { width: 3, height: 2, pixels: (*b"abcdef").map(u32::from).to_vec() }, turn);
            assert_eq!(width * height, 6);
            (width, pixels.iter().map(|dot| *dot as u8 as char).collect::<String>())
        };
        assert_eq!(look(0), (3, "abcdef".into()));
        assert_eq!(look(1), (2, "cfbead".into()));
        assert_eq!(look(2), (3, "fedcba".into()));
        assert_eq!(look(3), (2, "daebfc".into()));
        assert_eq!(look(4), (3, "cbafed".into()));
    }

    fn windows(all: &[(u32, &str, &str)]) -> Vec<(u32, String, String)> {
        all.iter().map(|(id, app, title)| (*id, (*app).into(), (*title).into())).collect()
    }

    fn front(id: u32, parent: u32) -> Front {
        Front { id, parent, title: String::new(), is_full: false, outputs: vec![1] }
    }

    #[test]
    fn private_windows_of_browsers_have_no_picture() {
        let mut store = Store::default();
        store.see(&[]);
        let known = |store: &Store, id| store.secrets[&id];
        // The first window, also with a page of the last time.
        let first = (1, "brave-browser", "News - Brave");
        store.see(&windows(&[first]));
        assert_eq!(known(&store, 1), Secret::No);
        // Of a second one with a page nobody knows how it opened.
        store.see(&windows(&[first, (2, "brave-browser", "Bank - Brave"), (3, "brave-browser", "New Tab - Brave"), (4, "brave-browser", "New Private Tab - Brave")]));
        assert_eq!([2, 3, 4].map(|id| known(&store, id)), [Secret::Unsure, Secret::No, Secret::Yes]);
        // It stays private with any page.
        store.see(&windows(&[(4, "brave-browser", "Bank - Brave"), (5, "firefox", "Mozilla Firefox"), (6, "firefox", "Bank — Mozilla Firefox Private Browsing")]));
        assert_eq!([4, 5, 6].map(|id| known(&store, id)), [Secret::Yes, Secret::No, Secret::Yes]);
        // One that was asked for here, in any language.
        store.private_until = Some(Instant::now() + Duration::from_secs(9));
        store.see(&windows(&[(7, "org.gimp.GIMP", "GIMP"), (8, "chromium", "x")]));
        store.see(&windows(&[(7, "org.gimp.GIMP", "GIMP"), (8, "chromium", "x"), (9, "vivaldi-stable", "y")]));
        assert_eq!([7, 8, 9].map(|id| known(&store, id)), [Secret::No, Secret::Yes, Secret::No]);
        assert!(!is_browser("brave-discord.com__app-Default") && is_browser("com.brave.Browser") && !is_browser("org.gnome.Zenity"));
        // Nobody saw how these opened.
        let mut late = Store::default();
        late.see(&windows(&[first]));
        assert_eq!(known(&late, 1), Secret::Unsure);
    }

    #[test]
    fn pictures_go_with_their_window_and_when_they_are_not_allowed_any_more() {
        let mut store = Store::default();
        let all = |ids: std::ops::Range<u32>| ids.map(|id| (id, "app".to_string(), "title".to_string())).collect::<Vec<_>>();
        store.see(&all(1..40));
        assert!(!store.may(&front(1, 0)), "not before the page said so");
        store.allowed = (1..40).filter(|id| *id != 7).collect();
        assert!(store.may(&front(1, 0)) && !store.may(&front(7, 0)));
        assert!(!store.may(&front(8, 7)), "a dialog of a locked app is a part of it");
        for id in 1..40 {
            store.keep(&front(id, 0), vec![0; 1000], None);
        }
        assert_eq!(store.pictures.len(), MOST);
        store.keep(&front(20, 21), vec![1; MOST_BYTES - 1500], Some(ALL));
        assert_eq!(store.pictures.len(), 2, "all of them together stay small");
        assert_eq!(store.find(21).unwrap().file.len(), MOST_BYTES - 1500, "a window with its dialog");
        store.allowed.remove(&21);
        store.tidy();
        assert!(store.find(20).is_none() && store.find(39).is_some());
        store.see(&all(1..30));
        assert!(store.pictures.is_empty() && !store.allowed.contains(&39));
    }

    #[test]
    fn the_same_window_is_not_tried_again_and_again() {
        let mut store = Store::default();
        assert!(store.is_due(1, OFTEN));
        store.tried = Some((1, Instant::now()));
        assert!(!store.is_due(1, OFTEN) && store.is_due(2, OFTEN));
        // While nobody does anything, only one that was never tried is due.
        assert!(!store.is_due(1, Duration::MAX) && store.is_due(2, Duration::MAX));
        store.see(&windows(&[(1, "foot", "one")]));
        assert!(!store.is_due(1, OFTEN));
        store.see(&windows(&[]));
        store.see(&windows(&[(1, "foot", "another one with this number")]));
        assert!(store.is_due(1, OFTEN));
    }
}
