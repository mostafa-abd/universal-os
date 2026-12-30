//! Everything of the shell that lies above the windows of apps: messages, the small picture after
//! a screenshot, and the tools to choose what a picture or a recording shows. The page of the
//! shell cannot do that, because the compositor draws the windows of apps above it.
//!
//! The bridge starts it when there is something to show and ends it when nothing is left, see
//! overlay.rs there. Each line it gets is a request in JSON, "bytes" says how many bytes of a
//! picture follow it. Each line it writes is news in JSON. See docs/architecture.md.

mod cards;
#[path = "../../crash.rs"]
mod crash;
mod edges;
mod glass;
#[allow(dead_code)]
#[path = "../universal-os-lock/letters.rs"]
mod letters;
mod memory;
#[allow(dead_code)]
#[path = "../universal-os-lock/paint.rs"]
mod paint;
#[path = "../../picture.rs"]
mod picture;
mod pictures;
mod stage;
#[allow(dead_code)]
#[path = "../../wayland.rs"]
mod wayland;

use cards::{Act, Card, Column, Place};
use edges::Edges;
use letters::Fonts;
use memory::{Buffer, Link, Offers, Output};
use picture::Picture;
use serde_json::{json, Value};
use stage::{Mode, Stage};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::net::UnixStream;
use std::time::{Duration, Instant};
use wayland::Arg::{New, Number, Text};
use wayland::{number, read_text, Wayland, REGISTRY};

const DISPLAY: u32 = 1;
/// The window that lies behind another one for a moment. The bridge knows it by this name.
const BACKDROP: &str = "universal-os-backdrop";
/// The shell is a window too. The settings of the compositor know it by the same name.
const SHELL: &str = "title_universal_os_";
/// No mouse has this button. The settings of the compositor bring the window under it forward.
const TASK_BUTTON: u32 = 0x117;
const LEFT_BUTTON: u32 = 0x110;
/// Nothing was shown for so long, so the bridge may end the program.
const QUIET: Duration = Duration::from_secs(8);
/// No message with its picture is larger.
const LARGEST: usize = 64 << 20;

/// Tells the bridge. If it is gone, nobody has to know.
pub fn tell(news: &Value) {
    let mut output = std::io::stdout().lock();
    let _ = writeln!(output, "{news}").and_then(|()| output.flush());
}

/* ---------- What comes in ---------- */

/// Messages of the compositor, with the files that some of them pass.
struct Inbox {
    socket: UnixStream,
    bytes: Vec<u8>,
    end: usize,
    files: VecDeque<File>,
}

impl Inbox {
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

    /// Takes the whole messages that are there.
    fn take(&mut self) -> Vec<(u32, u16, Vec<u8>)> {
        let (mut at, mut list) = (0, Vec::new());
        while self.end - at >= 8 {
            let word = number(&self.bytes, at + 4);
            let size = (word >> 16).max(8) as usize;
            if self.end - at < size {
                break;
            }
            list.push((number(&self.bytes, at), word as u16, self.bytes[at + 8..at + size].to_vec()));
            at += size;
        }
        self.bytes.copy_within(at..self.end, 0);
        self.end -= at;
        list
    }
}

/// Requests of the bridge.
#[derive(Default)]
struct Requests {
    bytes: Vec<u8>,
    is_over: bool,
}

impl Requests {
    fn fill(&mut self) {
        let mut part = [0; 64 * 1024];
        match std::io::stdin().lock().read(&mut part) {
            Ok(0) => self.is_over = true,
            Ok(size) => self.bytes.extend_from_slice(&part[..size]),
            Err(error) => self.is_over = error.kind() != ErrorKind::Interrupted,
        }
    }

    /// The next whole request with its picture.
    fn take(&mut self) -> Option<(Value, Vec<u8>)> {
        let line = self.bytes.iter().position(|byte| *byte == b'\n')?;
        let request: Value = serde_json::from_slice(&self.bytes[..line]).unwrap_or(Value::Null);
        let size = (request["bytes"].as_u64().unwrap_or(0) as usize).min(LARGEST);
        if self.bytes.len() < line + 1 + size {
            return None;
        }
        let picture = self.bytes[line + 1..line + 1 + size].to_vec();
        self.bytes.drain(..line + 1 + size);
        Some((request, picture))
    }
}

/// Makes the picture that the page drew into one for the compositor: red, green, blue and how much
/// is seen, one byte each.
fn read_words(request: &Value, bytes: &[u8]) -> Option<Picture> {
    let side = |name: &str| request[name].as_u64().filter(|side| (1..=4096).contains(side)).map(|side| side as usize);
    let (width, height) = (side("wide")?, side("high")?);
    if bytes.len() != width * height * 4 {
        return None;
    }
    let pixels = bytes.chunks_exact(4).map(|dot| {
        let alpha = u32::from(dot[3]);
        let part = |at: usize| (u32::from(dot[at]) * alpha + 127) / 255;
        alpha << 24 | part(0) << 16 | part(1) << 8 | part(2)
    });
    Some(Picture { width, height, pixels: pixels.collect() })
}

/* ---------- The program ---------- */

/// A copy of a part of the screen that the compositor is making.
struct Glance {
    frame: u32,
    buffer: Option<Buffer>,
    /// The order of the colours is the other way round.
    is_swapped: bool,
    is_turned: bool,
    is_over: bool,
    is_good: bool,
}

#[derive(Default)]
struct Window {
    id: u32,
    title: String,
    app: String,
    is_active: bool,
}

#[derive(Default)]
struct Hand {
    pointer: u32,
    keyboard: u32,
    shape: u32,
    surface: u32,
    serial: u32,
    /// The number of the last press, which a drag needs.
    press: u32,
    place: [f32; 2],
    shown: Option<Option<u32>>,
}

/// The picture that is being dragged into an app.
struct Drag {
    source: u32,
    icon: u32,
    view: u32,
    buffer: Option<Buffer>,
    file: String,
    card: u64,
}

struct App {
    link: Link,
    inbox: Inbox,
    requests: Requests,
    fonts: Fonts,
    columns: Vec<Column>,
    stage: Option<Stage>,
    edges: Option<Edges>,
    windows: Vec<Window>,
    hand: Hand,
    copy: Option<Glance>,
    drag: Option<Drag>,
    data: u32,
    /// The answers to these say that the compositor has done all that was asked before.
    synced: u32,
    /// The window behind another one: its surface, its two roles, its size, and whether it is there.
    backdrop: Option<(u32, u32, u32, u32)>,
    /// Was the stage closed by the user? Then with a choice or without one.
    choice: Option<bool>,
    has_ended: bool,
    seen: u64,
    quiet: Option<Instant>,
}

impl App {
    /* ---------- Waiting ---------- */

    /// Handles what the compositor says until it did everything that was asked before.
    fn sync(&mut self) {
        let done = self.link.make(DISPLAY, 0);
        self.until(Duration::from_secs(3), |app| app.synced == done);
    }

    fn until(&mut self, limit: Duration, is_done: impl Fn(&App) -> bool) -> bool {
        let end = Instant::now() + limit;
        while !is_done(self) {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() || self.has_ended {
                return false;
            }
            self.wait(left, false);
        }
        true
    }

    /// Waits for news and handles those of the compositor.
    fn wait(&mut self, limit: Duration, with_requests: bool) {
        let requests = if with_requests { 0 } else { -1 };
        let mut files = [self.inbox.socket.as_raw_fd(), requests].map(|fd| libc::pollfd { fd, events: libc::POLLIN, revents: 0 });
        let limit = limit.as_millis().min(60_000) as i32;
        unsafe { libc::poll(files.as_mut_ptr(), 2, limit) };
        if files[0].revents != 0 {
            self.has_ended |= !self.inbox.fill();
            for (object, opcode, args) in self.inbox.take() {
                self.handle(object, opcode, &args);
            }
        }
        if files[1].revents != 0 {
            self.requests.fill();
        }
    }

    /* ---------- News of the compositor ---------- */

    fn handle(&mut self, object: u32, opcode: u16, args: &[u8]) {
        let first = number(args, 0);
        let offers = &self.link.offers;
        match (object, opcode) {
            (DISPLAY, 0) => {
                eprintln!("Wayland: {}", read_text(args, 8));
                self.has_ended = true;
            }
            (DISPLAY, _) => {}
            (REGISTRY, 0) => self.offered(first, &read_text(args, 4), number(args, args.len() - 4)),
            (REGISTRY, 1) => self.link.outputs.retain(|output| output.global != first),
            _ if object == offers.windows && opcode == 0 => self.windows.push(Window { id: first, ..Window::default() }),
            _ if object == offers.shells => self.link.send(object, 3, &[first]),
            _ if object == offers.seat => {
                if opcode == 0 {
                    self.find_hands(first);
                }
            }
            _ if object == self.hand.pointer => self.pointed(opcode, args),
            _ if object == self.hand.keyboard => self.pressed(opcode, args),
            _ if object == self.data => {}
            _ if self.copy.as_ref().is_some_and(|copy| copy.frame == object) => self.copied(opcode, args),
            _ if self.windows.iter().any(|window| window.id == object) => self.window(object, opcode, args),
            _ if self.drag.as_ref().is_some_and(|drag| drag.source == object) => self.dragged(opcode),
            _ if self.backdrop.is_some_and(|(_, role, ..)| role == object) => {
                self.link.send(object, 4, &[first]);
                if let Some(backdrop) = &mut self.backdrop {
                    backdrop.3 = 1;
                }
            }
            _ => self.other(object, opcode, args),
        }
    }

    /// A computer can start without a mouse or a keyboard. Asking for what never was there would
    /// end the connection.
    fn find_hands(&mut self, abilities: u32) {
        let Offers { seat, shapes, .. } = self.link.offers;
        if abilities & 1 != 0 && self.hand.pointer == 0 {
            self.hand.pointer = self.link.make(seat, 0);
            if shapes != 0 {
                self.hand.shape = self.link.wayland.send(shapes, 1, &[New, Number(self.hand.pointer)]);
            }
        }
        if abilities & 2 != 0 && self.hand.keyboard == 0 {
            self.hand.keyboard = self.link.make(seat, 1);
        }
    }

    fn other(&mut self, object: u32, opcode: u16, args: &[u8]) {
        let first = number(args, 0);
        // Made by the compositor, such as what is offered for pasting.
        if object >= 0xff00_0000 {
            return;
        }
        if let Some(output) = self.link.outputs.iter_mut().find(|output| output.id == object) {
            match opcode {
                0 => output.turn = number(args, args.len() - 4),
                // Only the mode that is used now.
                1 if first & 1 == 1 => output.mode = [number(args, 4) as i32, number(args, 8) as i32],
                4 => output.name = read_text(args, 0),
                _ => {}
            }
            return;
        }
        if let Some(output) = self.link.outputs.iter_mut().find(|output| output.place_id == object) {
            let pair = [first as i32, number(args, 4) as i32];
            match opcode {
                0 => output.place = pair,
                1 => output.size = pair,
                _ => {}
            }
            return;
        }
        for at in 0..self.columns.len() {
            let sheet = &mut self.columns[at].sheet;
            if sheet.layer == object {
                if opcode == 0 {
                    sheet.configured(&self.link, first);
                } else {
                    // The display is gone, and the cards on it with it.
                    let column = self.columns.remove(at);
                    column.cards.iter().for_each(|card| tell(&json!({ "event": "gone", "id": card.id, "why": "time" })));
                    column.end(&self.link);
                }
                return;
            }
            if sheet.frame == object {
                sheet.frame = 0;
                return;
            }
        }
        if let Some(stage) = &mut self.stage {
            if opcode == 0 && stage.configured(&self.link, object, first) {
                return;
            }
        }
        if let Some(edges) = self.edges.as_mut().filter(|edges| edges.has(object)) {
            if opcode == 0 {
                edges.configured(&self.link, object, first);
            } else {
                self.end_edges();
            }
            return;
        }
        if opcode != 0 {
            return;
        }
        // A buffer has no arguments when it is free again, and an answer has a number.
        if args.is_empty() {
            self.columns.iter_mut().for_each(|column| column.release(object));
            if let Some(stage) = &mut self.stage {
                stage.release(object);
            }
        } else {
            self.synced = self.synced.max(object);
        }
    }

    fn offered(&mut self, name: u32, interface: &str, version: u32) {
        let wayland = &self.link.wayland;
        let offers = &mut self.link.offers;
        let place = match interface {
            "wl_output" => {
                let id = wayland.bind(name, interface, version.min(4));
                self.link.outputs.push(Output { global: name, id, ..Output::default() });
                return self.place_outputs();
            }
            "wl_compositor" => (&mut offers.compositor, 4),
            "wl_subcompositor" => (&mut offers.subcompositor, 1),
            "wl_shm" => (&mut offers.shm, 1),
            "wp_viewporter" => (&mut offers.viewporter, 1),
            "zwlr_layer_shell_v1" => (&mut offers.layers, 1),
            "wl_seat" if offers.seat == 0 => (&mut offers.seat, 1),
            "zxdg_output_manager_v1" => (&mut offers.places, 1),
            "zwlr_screencopy_manager_v1" => (&mut offers.copier, 1),
            "wp_cursor_shape_manager_v1" => (&mut offers.shapes, 1),
            "zwlr_virtual_pointer_manager_v1" => (&mut offers.hands, 1),
            "zwlr_foreign_toplevel_manager_v1" => (&mut offers.windows, 1),
            "xdg_wm_base" => (&mut offers.shells, 1),
            "wl_data_device_manager" => (&mut offers.data, 3),
            _ => return,
        };
        *place.0 = wayland.bind(name, interface, version.min(place.1));
        self.place_outputs();
    }

    fn place_outputs(&mut self) {
        let places = self.link.offers.places;
        if places == 0 {
            return;
        }
        for output in self.link.outputs.iter_mut().filter(|output| output.place_id == 0) {
            output.place_id = self.link.wayland.send(places, 1, &[New, Number(output.id)]);
        }
    }

    fn window(&mut self, id: u32, opcode: u16, args: &[u8]) {
        if opcode == 6 {
            self.windows.retain(|window| window.id != id);
            return self.link.send(id, 7, &[]);
        }
        let Some(window) = self.windows.iter_mut().find(|window| window.id == id) else { return };
        match opcode {
            0 => window.title = read_text(args, 0),
            1 => window.app = read_text(args, 0),
            4 => window.is_active = (4..args.len()).step_by(4).any(|at| number(args, at) == 2),
            _ => {}
        }
    }

    /* ---------- The hand and the keys ---------- */

    fn pointed(&mut self, opcode: u16, args: &[u8]) {
        let place = |at: usize| [at, at + 4].map(|at| number(args, at) as i32 as f32 / 256.0);
        match opcode {
            0 => {
                (self.hand.serial, self.hand.surface, self.hand.place) = (number(args, 0), number(args, 4), place(8));
                self.hand.shown = None;
            }
            1 => {
                let left = std::mem::take(&mut self.hand.surface);
                self.columns.iter_mut().filter(|column| column.sheet.surface == left).for_each(|column| drop(column.point(None)));
                if let Some(edges) = &mut self.edges {
                    edges.point(0, Instant::now());
                }
                return;
            }
            2 => self.hand.place = place(4),
            3 => {
                if number(args, 8) != LEFT_BUTTON {
                    return;
                }
                let is_down = number(args, 12) == 1;
                if is_down {
                    self.hand.press = number(args, 0);
                }
                let surface = self.hand.surface;
                if let Some(column) = self.columns.iter_mut().find(|column| column.sheet.surface == surface) {
                    column.click(is_down);
                } else if let Some(stage) = &mut self.stage {
                    if stage.click(&self.link, surface, is_down) {
                        self.choice = Some(true);
                    }
                }
            }
            4 => {
                let (axis, amount) = (number(args, 4), number(args, 8) as i32 as f32 / 256.0);
                let surface = self.hand.surface;
                self.columns.iter_mut().filter(|column| column.sheet.surface == surface).for_each(|column| column.scroll(axis, amount));
                return;
            }
            _ => return,
        }
        let (surface, place) = (self.hand.surface, self.hand.place);
        if let Some(edges) = &mut self.edges {
            edges.point(surface, Instant::now());
            if opcode == 3 {
                edges.click();
            }
        }
        let mut act = Act::None;
        if let Some(column) = self.columns.iter_mut().find(|column| column.sheet.surface == surface) {
            act = column.point(Some(place));
        } else if let Some(stage) = &mut self.stage {
            stage.point(&self.link, surface, place);
        }
        if let Act::Carry(id) = act {
            self.carry(id);
        }
        self.shape();
    }

    /// Gives the pointer its shape over the surfaces of this program.
    fn shape(&mut self) {
        let surface = self.hand.surface;
        let shape = match &self.stage {
            Some(stage) if stage.owns(surface) => stage.shape(),
            _ => Some(stage::ARROW),
        };
        if surface == 0 || self.hand.shown == Some(shape) {
            return;
        }
        self.hand.shown = Some(shape);
        match (shape, &self.stage) {
            (None, Some(stage)) => {
                let camera = stage.camera(&self.link);
                self.link.send(self.hand.pointer, 0, &[self.hand.serial, camera, 15, 15]);
            }
            (Some(shape), _) if self.hand.shape != 0 => self.link.send(self.hand.shape, 1, &[self.hand.serial, shape]),
            _ => {}
        }
    }

    fn pressed(&mut self, opcode: u16, args: &[u8]) {
        // Each layout of keys comes with a file, which nobody needs here.
        self.inbox.files.clear();
        let Some(stage) = &mut self.stage else { return };
        match opcode {
            2 => stage.leave(),
            3 if stage.key(number(args, 8), number(args, 12) == 1) => self.choice = Some(false),
            _ => {}
        }
        self.shape();
    }

    /* ---------- Dragging a picture into an app ---------- */

    fn carry(&mut self, id: u64) {
        let Some(card) = self.columns.iter().flat_map(|column| &column.cards).find(|card| card.id == id) else { return };
        let Some(file) = card.file.clone().filter(|_| self.data != 0 && self.drag.is_none()) else { return };
        let link = &self.link;
        let source = link.make(link.offers.data, 0);
        for kind in ["text/uri-list", "text/plain;charset=utf-8"] {
            link.wayland.send(source, 0, &[Text(kind)]);
        }
        // Copying is the only thing to do with it.
        link.send(source, 2, &[1]);
        let icon = link.make(link.offers.compositor, 0);
        let view = link.wayland.send(link.offers.viewporter, 1, &[New, Number(icon)]);
        let origin = self.hand.surface;
        link.send(self.data, 0, &[source, origin, icon, self.hand.press]);
        let words = card.words();
        let buffer = Buffer::new(link, words.width, words.height, memory::CLEAR).ok().map(|mut buffer| {
            // A little of what is below can be seen while it moves.
            for (dot, word) in buffer.pixels().iter_mut().zip(&words.pixels) {
                *dot = u32::from_be_bytes(word.to_be_bytes().map(|part| (u32::from(part) * 4 / 5) as u8));
            }
            let [width, height] = card.size().map(|side| (side * 0.7) as u32);
            link.send(view, 2, &[width.max(1), height.max(1)]);
            link.send(icon, 1, &[buffer.id, 0, 0]);
            link.send(icon, 9, &[0, 0, 4096, 4096]);
            link.send(icon, 6, &[]);
            buffer
        });
        self.drag = Some(Drag { source, icon, view, buffer, file, card: id });
    }

    fn dragged(&mut self, opcode: u16) {
        let Some(drag) = &self.drag else { return };
        match opcode {
            // An app wants to know which file it is.
            1 => {
                let address = file_address(&drag.file);
                if let Some(mut pipe) = self.inbox.files.pop_front() {
                    std::thread::spawn(move || pipe.write_all(address.as_bytes()));
                }
            }
            // It was dropped where nobody wants it, or taken.
            2 | 4 => {
                let Some(drag) = self.drag.take() else { return };
                for object in [drag.view, drag.icon] {
                    self.link.send(object, 0, &[]);
                }
                self.link.send(drag.source, 1, &[]);
                if let Some(buffer) = drag.buffer {
                    buffer.end(&self.link);
                }
                if opcode == 4 {
                    self.columns.iter_mut().for_each(|column| column.close(drag.card, "closed"));
                }
            }
            _ => {}
        }
    }

    /* ---------- Copies of the screen ---------- */

    fn copied(&mut self, opcode: u16, args: &[u8]) {
        let Some(copy) = &mut self.copy else { return };
        match opcode {
            0 => {
                let [format, width, height, row] = [0, 4, 8, 12].map(|at| number(args, at));
                copy.is_swapped = match format {
                    memory::CLEAR | memory::SOLID => false,
                    // The same with red and blue the other way round, "XB24" and "AB24".
                    0x3432_4258 | 0x3432_4241 => true,
                    _ => return copy.is_over = true,
                };
                if row != width * 4 || width == 0 || height == 0 {
                    return copy.is_over = true;
                }
                match Buffer::new(&self.link, width as usize, height as usize, format) {
                    Ok(buffer) => {
                        self.link.send(copy.frame, 0, &[buffer.id]);
                        copy.buffer = Some(buffer);
                    }
                    Err(_) => copy.is_over = true,
                }
            }
            1 => copy.is_turned = number(args, 0) & 1 == 1,
            2 => (copy.is_over, copy.is_good) = (true, true),
            3 => copy.is_over = true,
            _ => {}
        }
    }

    /// Copies a part of a display, given in points of that display. Nothing when the display is
    /// off or cannot be copied.
    fn look(&mut self, global: u32, [x, y, width, height]: [i32; 4], limit: Duration) -> Option<Picture> {
        let output = self.link.outputs.iter().find(|output| output.global == global).filter(|output| output.turn == 0)?;
        let copier = Some(self.link.offers.copier).filter(|copier| *copier != 0)?;
        let numbers = [0, output.id, x as u32, y as u32, width as u32, height as u32].map(Number);
        let args: Vec<_> = std::iter::once(New).chain(numbers).collect();
        let frame = self.link.wayland.send(copier, 1, &args);
        self.copy = Some(Glance { frame, buffer: None, is_swapped: false, is_turned: false, is_over: false, is_good: false });
        self.until(limit, |app| app.copy.as_ref().is_none_or(|copy| copy.is_over));
        let copy = self.copy.take()?;
        self.link.send(copy.frame, 1, &[]);
        let mut buffer = copy.buffer?;
        let (width, height) = (buffer.width, buffer.height);
        let picture = copy.is_good.then(|| {
            let is_swapped = copy.is_swapped;
            let change = |pixel: &u32| {
                let pixel = if is_swapped { (pixel & 0xff00) | (pixel & 0xff) << 16 | (pixel >> 16 & 0xff) } else { *pixel };
                pixel | 0xff00_0000
            };
            let rows = buffer.pixels().chunks_exact(width);
            let pixels = if copy.is_turned { rows.rev().flatten().map(change).collect() } else { rows.flatten().map(change).collect() };
            Picture { width, height, pixels }
        });
        buffer.end(&self.link);
        picture
    }

    /* ---------- Requests of the bridge ---------- */

    fn request(&mut self, request: &Value, bytes: &[u8]) {
        self.seen += 1;
        match request["do"].as_str().unwrap_or_default() {
            "card" => match read_words(request, bytes) {
                Some(words) => self.show_card(request, words),
                None => eprintln!("A card had no picture"),
            },
            "close" => {
                let id = request["id"].as_u64().unwrap_or(0);
                self.columns.iter_mut().for_each(|column| column.close(id, "asked"));
            }
            "drop" => {
                self.drop_columns(request["place"].as_str().and_then(Place::read));
                self.sync();
                tell(&json!({ "event": "dropped", "ask": request["ask"] }));
            }
            "clear" => {
                // The frame around what is being recorded stays.
                if self.stage.as_ref().is_some_and(|stage| stage.mode != Mode::Frame) {
                    self.end_stage();
                }
                self.drop_columns(Some(Place::Bottom));
                self.drop_columns(Some(Place::Corner));
                self.sync();
                tell(&json!({ "event": "dropped", "ask": request["ask"] }));
            }
            "stage" => self.show_stage(request),
            "unstage" => {
                self.end_stage();
                self.sync();
                tell(&json!({ "event": "dropped", "ask": request["ask"] }));
            }
            "picture" => self.keep_picture(request),
            "edges" => self.watch_edges(request),
            "arrange" => self.arrange(),
            _ => eprintln!("Unknown request: {request}"),
        }
    }

    fn show_card(&mut self, request: &Value, words: Picture) {
        let Some(place) = request["place"].as_str().and_then(Place::read) else { return };
        let Some(card) = Card::read(request, words) else { return };
        let name = request["display"].as_str().unwrap_or_default();
        let Some(output) = self.link.output(name).filter(|output| output.size[0] > 0) else { return };
        let (global, room) = (output.global, cards::room(place, output, request));
        // What another display, another size or another place needs is a new surface.
        let at = self.columns.iter().position(|column| {
            let [x, y, width, height] = room;
            let sheet = &column.sheet;
            let fits = [sheet.place, sheet.size] == [[x, y], [width, height]]
                || !column.is_empty() && sheet.size[0] >= width && place != Place::Corner;
            column.place == place && sheet.output == global && fits
        });
        let at = match at {
            Some(at) => at,
            None => {
                self.drop_columns(Some(place));
                // Copied before the first card is there, so no card is behind its own glass.
                let behind = self.look(global, room, Duration::from_millis(350));
                let Some(output) = self.link.outputs.iter().find(|output| output.global == global) else { return };
                let top = request["top"].as_f64().unwrap_or(34.0).clamp(0.0, 400.0) as f32;
                self.columns.push(Column::new(&self.link, output, place, room, top, behind.as_ref()));
                if let Some(behind) = behind.filter(|_| place != Place::Bottom) {
                    keep_behind(&behind, output, room);
                }
                self.columns.len() - 1
            }
        };
        self.columns[at].add(card);
    }

    /// Takes cards away at once, all or those at one place.
    fn drop_columns(&mut self, place: Option<Place>) {
        let (gone, kept) = std::mem::take(&mut self.columns).into_iter().partition(|column: &Column| place.is_none_or(|place| column.place == place));
        self.columns = kept;
        for column in gone {
            column.cards.iter().for_each(|card| tell(&json!({ "event": "gone", "id": card.id, "why": "asked" })));
            column.end(&self.link);
        }
    }

    fn show_stage(&mut self, request: &Value) {
        let Some(mode) = request["mode"].as_str().and_then(Mode::read) else { return };
        let list: Vec<i32> = request["area"].as_array().into_iter().flatten().map(|side| side.as_f64().unwrap_or(0.0) as i32).collect();
        let area = <[i32; 4]>::try_from(list).ok().filter(|[_, _, width, height]| *width > 0 && *height > 0);
        let is_same = self.stage.as_ref().is_some_and(|stage| (stage.mode == Mode::Frame) == (mode == Mode::Frame));
        if is_same {
            if let Some(stage) = &mut self.stage {
                stage.set(&self.link, mode, area);
            }
            self.hand.shown = None;
            return self.shape();
        }
        self.end_stage();
        match Stage::new(&self.link, mode, area) {
            Ok(stage) => self.stage = Some(stage),
            Err(error) => eprintln!("Nothing can be chosen: {error}"),
        }
        // The tools were there first, and have to be above it.
        self.choice = None;
    }

    fn end_stage(&mut self) {
        if let Some(stage) = self.stage.take() {
            stage.end(&self.link);
        }
    }

    fn watch_edges(&mut self, request: &Value) {
        self.end_edges();
        let sides: Vec<String> = request["sides"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        let wait = Duration::from_millis(request["wait"].as_u64().unwrap_or(0).min(2000));
        let Some(output) = self.link.output(request["display"].as_str().unwrap_or_default()).filter(|_| !sides.is_empty()) else { return };
        let deep = request["deep"].as_i64().unwrap_or(1).clamp(1, 8) as i32;
        match Edges::new(&self.link, output, &sides, wait, deep) {
            Ok(edges) => self.edges = Some(edges),
            Err(error) => eprintln!("The edges are not watched: {error}"),
        }
    }

    /// The compositor reads new margins at once, but gives the windows their new room only when
    /// something comes to an edge. So a line comes and goes that nobody sees.
    fn arrange(&mut self) {
        let Some(output) = self.link.output("") else { return };
        if let Ok(line) = Edges::new(&self.link, output, &["top".into()], Duration::ZERO, 1) {
            self.sync();
            line.end(&self.link);
            self.sync();
        }
    }

    fn end_edges(&mut self) {
        if let Some(edges) = self.edges.take() {
            edges.end(&self.link);
        }
    }

    /// The user has chosen, or has given up.
    fn choose(&mut self, is_good: bool) {
        let Some(stage) = &self.stage else { return };
        let (mode, mut choice, hand) = (stage.mode, stage.choice(&self.link), stage.hand());
        self.end_stage();
        self.drop_columns(Some(Place::Bottom));
        self.sync();
        if !is_good {
            return tell(&json!({ "event": "given-up" }));
        }
        choice["event"] = "chosen".into();
        choice["mode"] = match mode {
            Mode::Window => {
                self.point_out(hand, &mut choice);
                "window"
            }
            Mode::Screen => "screen",
            _ => "area",
        }
        .into();
        tell(&choice);
    }

    /* ---------- The picture of one window ---------- */

    /// Finds out which window is under a point: the settings of the compositor bring it forward
    /// when a button is pressed there that no mouse has.
    fn point_out(&mut self, hand: [i32; 2], choice: &mut Value) {
        let hands = self.link.offers.hands;
        if hands == 0 || self.link.offers.windows == 0 {
            return;
        }
        let finger = self.link.wayland.send(hands, 0, &[Number(self.link.offers.seat), New]);
        for state in [1, 0] {
            self.link.send(finger, 2, &[0, TASK_BUTTON, state]);
            self.link.send(finger, 4, &[]);
        }
        self.sync();
        self.link.send(finger, 8, &[]);
        // The window that is active now is the one.
        self.pause(60);
        let Some(window) = self.windows.iter().find(|window| window.is_active) else { return };
        choice["app"] = window.app.clone().into();
        choice["title"] = window.title.clone().into();
        choice["shell"] = is_shell(&window.app).into();
        choice["id"] = window.id.into();
        choice["at"] = json!(hand);
    }

    fn pause(&mut self, milliseconds: u64) {
        self.until(Duration::from_millis(milliseconds), |_| false);
    }

    /// The window with its shadow and with nothing behind it.
    fn lift_window(&mut self, id: u32, hand: [i32; 2]) -> Option<(Picture, f32)> {
        // It can have been closed since it was chosen.
        self.windows.iter().find(|window| window.id == id)?;
        self.link.output_at(hand[0], hand[1]).filter(|_| self.link.offers.shells != 0)?;
        let output = self.link.output_at(hand[0], hand[1])?;
        let (global, screen, scale) = (output.global, output.id, output.scale());
        let [left, top] = output.place;
        let [width, height] = output.size;
        let link = &self.link;
        let (black, white) = (Buffer::plain(link, 0xff00_0000).ok()?, Buffer::plain(link, 0xffff_ffff).ok()?);
        let surface = link.make(link.offers.compositor, 0);
        let view = link.wayland.send(link.offers.viewporter, 1, &[New, Number(surface)]);
        let role = link.wayland.send(link.offers.shells, 2, &[New, Number(surface)]);
        let window = link.make(role, 1);
        link.wayland.send(window, 2, &[Text(BACKDROP)]);
        link.wayland.send(window, 3, &[Text(BACKDROP)]);
        link.send(window, 11, &[screen]);
        link.send(surface, 6, &[]);
        self.backdrop = Some((surface, role, window, 0));
        self.until(Duration::from_millis(700), |app| app.backdrop.is_some_and(|backdrop| backdrop.3 == 1));
        let paint = |link: &Link, buffer: &Buffer| {
            link.send(view, 1, &[2 * 256, 2 * 256, 4 * 256, 4 * 256]);
            link.send(view, 2, &[width as u32, height as u32]);
            link.send(surface, 1, &[buffer.id, 0, 0]);
            link.send(surface, 9, &[0, 0, 8, 8]);
            link.send(surface, 6, &[]);
        };
        paint(&self.link, &black);
        self.sync();
        // The backdrop came to the front as every new window. The chosen one goes above it.
        self.link.send(id, 4, &[self.link.offers.seat]);
        self.sync();
        let limit = Duration::from_millis(900);
        let first = self.look(global, [0, 0, width, height], limit);
        paint(&self.link, &white);
        self.sync();
        let second = self.look(global, [0, 0, width, height], limit);
        for object in [window, role, view, surface] {
            self.link.send(object, 0, &[]);
        }
        self.backdrop = None;
        black.end(&self.link);
        white.end(&self.link);
        self.sync();
        let at = [hand[0] - left, hand[1] - top].map(|side| (side.max(0) as f32 * scale) as usize);
        Some((pictures::lift(&first?, &second?, at, scale)?, scale))
    }

    /* ---------- Pictures ---------- */

    /// Writes a picture as PNG, and shows a small one of it in the corner.
    fn keep_picture(&mut self, request: &Value) {
        let ask = request["ask"].clone();
        let fail = |reason: &str| tell(&json!({ "event": "kept", "ask": ask, "error": reason }));
        let number = |value: &Value| value.as_i64().unwrap_or(0) as i32;
        let mut dots = self.link.output(request["display"].as_str().unwrap_or_default()).map_or(1.0, Output::scale);
        let picture = if let Some(id) = request["window"].as_u64() {
            self.drop_columns(None);
            self.lift_window(id as u32, [number(&request["at"][0]), number(&request["at"][1])]).map(|(picture, scale)| {
                dots = scale;
                picture
            })
        } else {
            let bytes = request["raw"].as_str().and_then(|path| std::fs::read(path).ok()).unwrap_or_default();
            pictures::read_ppm(&bytes)
        };
        let Some(mut picture) = picture else { return fail("The picture could not be taken") };
        if let Some(points) = request["points"].as_f64().filter(|points| *points >= 1.0) {
            dots = picture.width as f32 / points as f32;
        }
        if let Some(radius) = request["round"].as_f64().filter(|radius| *radius > 0.0) {
            pictures::round_corners(&mut picture, radius as f32 * dots);
        }
        let Some(path) = request["path"].as_str().map(str::to_owned) else {
            // A recording has no picture to write, only one to show.
            self.show_small(request, &picture);
            return tell(&json!({ "event": "kept", "ask": ask }));
        };
        self.show_small(request, &picture);
        std::thread::spawn(move || {
            let bytes = picture::write_png(&picture, dots);
            // Under another name first, so nobody opens half a picture.
            let part = format!("{path}.part");
            let written = std::fs::write(&part, bytes).and_then(|()| std::fs::rename(&part, &path));
            tell(&match written {
                Ok(()) => json!({ "event": "kept", "ask": ask }),
                Err(error) => {
                    let _ = std::fs::remove_file(&part);
                    json!({ "event": "kept", "ask": ask, "error": error.to_string() })
                }
            });
        });
    }

    fn show_small(&mut self, request: &Value, picture: &Picture) {
        let card = &request["card"];
        let display = card["display"].as_str().unwrap_or_default();
        let Some(scale) = self.link.output(display).map(Output::scale).filter(|_| card.is_object()) else { return };
        let (width, height) = (picture.width as f32, picture.height as f32);
        // Whole pictures of a screen are wide, and narrow areas should not get tiny.
        let factor = (200.0 / width).min(150.0 / height).min(1.0 / scale);
        let size = [width * factor, height * factor].map(|side| side.round().clamp(48.0, 220.0));
        let dots = size.map(|side| (side * scale).round() as usize);
        let small = picture::shrink(picture, dots[0].min(picture.width), dots[1].min(picture.height));
        let mut words = Picture { width: dots[0], height: dots[1], pixels: vec![if picture.pixels[0] >> 24 == 0 { 0 } else { 0xff80_8080 }; dots[0] * dots[1]] };
        let (left, top) = ((dots[0] - small.width) / 2, (dots[1] - small.height) / 2);
        for (row, line) in small.pixels.chunks_exact(small.width).enumerate() {
            let start = (row + top) * dots[0] + left;
            words.pixels[start..start + small.width].copy_from_slice(line);
        }
        if card["play"] == true {
            draw_play(&mut words, scale);
        }
        let mut card = card.clone();
        // A button that shows the file in its folder.
        if card["folder"] == true {
            let place = [size[0] - 32.0, size[1] - 32.0, 26.0, 26.0];
            draw_folder(&mut words, place, scale);
            card["hot"] = json!([[place[0], place[1], place[2], place[3], 13.0, "folder"]]);
        }
        card["place"] = "corner".into();
        (card["width"], card["height"]) = (size[0].into(), size[1].into());
        card["radius"] = 10.into();
        card["cover"] = 0.75.into();
        self.show_card(&card, words);
    }

    /* ---------- The loop ---------- */

    fn run(&mut self) {
        while !self.has_ended && !(self.requests.is_over && self.requests.bytes.is_empty()) {
            while let Some((request, bytes)) = self.requests.take() {
                self.request(&request, &bytes);
                self.quiet = None;
            }
            if self.requests.is_over {
                return;
            }
            if let Some(is_good) = self.choice.take() {
                self.choose(is_good);
            }
            if let Some(stage) = self.stage.as_mut().filter(|stage| stage.is_stale()) {
                stage.draw(&self.link, &mut self.fonts);
            }
            let mut limit = Duration::from_secs(60);
            if let Some(side) = self.edges.as_ref().and_then(|edges| edges.asked(Instant::now())) {
                tell(&json!({ "event": "edge", "side": side }));
                self.end_edges();
            }
            if let Some(left) = self.edges.as_ref().and_then(|edges| edges.left(Instant::now())) {
                limit = limit.min(left + Duration::from_millis(1));
            }
            for column in &mut self.columns {
                if let Some(time) = column.check_time() {
                    limit = limit.min(time + Duration::from_millis(5));
                }
                if column.is_moving() {
                    // Without the answer of the compositor the display is off or hidden.
                    let is_late = column.age() > Duration::from_millis(100);
                    if column.sheet.frame == 0 || is_late {
                        column.draw(&self.link);
                    }
                    limit = limit.min(Duration::from_millis(100));
                }
            }
            let (gone, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.columns).into_iter().partition(Column::is_empty);
            self.columns = kept;
            gone.into_iter().for_each(|column| column.end(&self.link));
            if self.columns.is_empty() && self.stage.is_none() && self.drag.is_none() && self.edges.is_none() {
                let since = *self.quiet.get_or_insert_with(Instant::now);
                if since.elapsed() >= QUIET {
                    // The bridge compares the number with what it has sent, so nothing is lost.
                    tell(&json!({ "event": "quiet", "seen": self.seen }));
                    self.quiet = Some(Instant::now() + Duration::from_secs(60));
                }
                limit = limit.min(QUIET);
            } else {
                self.quiet = None;
            }
            self.wait(limit, true);
        }
    }
}

/// The shell shows a still picture of the apps behind its menus. A card would stay on it after it
/// has gone, so the shell gets what was there before.
fn keep_behind(behind: &Picture, output: &Output, [x, y, width, height]: [i32; 4]) {
    let folder = std::env::var("XDG_RUNTIME_DIR").unwrap_or_else(|_| "/tmp".into());
    let path = format!("{folder}/universal-os/behind-{}.png", if y == 0 { "top" } else { "corner" });
    if std::fs::write(&path, picture::write_png(behind, 1.0)).is_ok() {
        tell(&json!({ "event": "behind", "path": path, "area": [output.place[0] + x, output.place[1] + y, width, height] }));
    }
}

fn is_shell(app: &str) -> bool {
    app.to_ascii_lowercase().contains(SHELL)
}

/// The sign for a video in the middle of its small picture.
fn draw_play(picture: &mut Picture, scale: f32) {
    let (width, height) = (picture.width, picture.height);
    let mut canvas = paint::Canvas { width, height, pixels: &mut picture.pixels };
    let size = 38.0 * scale;
    let (left, top) = ((width as f32 - size) / 2.0, (height as f32 - size) / 2.0);
    canvas.round([left, top, size, size], size / 2.0, None, |_| [0.0, 0.0, 0.0, 0.55]);
    let mut mask = paint::Mask::new(width, height);
    let (from, tall) = (left + size * 0.39, size * 0.42);
    for y in 0..height as i32 {
        let away = ((y as f32 + 0.5 - top - size / 2.0) / (tall / 2.0)).abs();
        if away < 1.0 {
            let long = tall * 0.86 * (1.0 - away);
            for x in from as i32..=(from + long) as i32 {
                mask.add(x, y, (from + long - x as f32).clamp(0.0, 1.0));
            }
        }
    }
    canvas.fill(&mask, |_| paint::white(0.95));
}

/// A small folder in a circle.
fn draw_folder(picture: &mut Picture, place: [f32; 4], scale: f32) {
    let (width, height) = (picture.width, picture.height);
    let mut canvas = paint::Canvas { width, height, pixels: &mut picture.pixels };
    let [x, y, side, _] = place.map(|side| side * scale);
    let mut part = |[left, top, wide, high]: [f32; 4], radius: f32, line: Option<f32>, color: paint::Color| {
        canvas.round([x + left * side, y + top * side, wide * side, high * side], radius * side, line, |_| color);
    };
    part([0.0, 0.0, 1.0, 1.0], 0.5, None, [0.0, 0.0, 0.0, 0.55]);
    part([0.25, 0.28, 0.24, 0.16], 0.05, None, paint::white(0.95));
    part([0.25, 0.35, 0.5, 0.36], 0.06, None, paint::white(0.95));
}

/// The address of a file as apps exchange it.
fn file_address(path: &str) -> String {
    let good = |byte: u8| byte.is_ascii_alphanumeric() || b"/-_.~".contains(&byte);
    let path: String = path.bytes().map(|byte| if good(byte) { (byte as char).to_string() } else { format!("%{byte:02X}") }).collect();
    format!("file://{path}\r\n")
}

fn main() {
    crash::watch("overlay");
    let wayland = match Wayland::connect() {
        Ok(wayland) => wayland,
        Err(error) => {
            eprintln!("There is no compositor: {error}");
            std::process::exit(1);
        }
    };
    let socket = wayland.socket().expect("the compositor just answered");
    let mut app = App {
        link: Link { wayland, offers: Offers::default(), outputs: Vec::new() },
        inbox: Inbox { socket, bytes: vec![0; 256 * 1024], end: 0, files: VecDeque::new() },
        requests: Requests::default(),
        fonts: Fonts::new(),
        columns: Vec::new(),
        stage: None,
        edges: None,
        windows: Vec::new(),
        hand: Hand::default(),
        copy: None,
        drag: None,
        data: 0,
        synced: 0,
        backdrop: None,
        choice: None,
        has_ended: false,
        seen: 0,
        quiet: None,
    };
    app.sync();
    // Once more, now for what was taken in the first round.
    app.sync();
    if !app.link.offers.is_enough() {
        eprintln!("The compositor cannot show anything above the windows");
        std::process::exit(1);
    }
    let Offers { seat, data, .. } = app.link.offers;
    if data != 0 {
        app.data = app.link.wayland.send(data, 1, &[New, Number(seat)]);
    }
    app.run();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_come_with_their_pictures() {
        let mut requests = Requests { bytes: b"{\"do\":\"card\",\"bytes\":3}\nabc{\"do\":\"drop\"}\n{\"bytes\":9}\nabc".to_vec(), is_over: false };
        assert_eq!(requests.take().unwrap(), (json!({ "do": "card", "bytes": 3 }), b"abc".to_vec()));
        assert_eq!(requests.take().unwrap().0["do"], "drop");
        assert!(requests.take().is_none(), "the rest of the picture is still on its way");
        requests.bytes.extend(b"defghi");
        assert_eq!(requests.take().unwrap().1.len(), 9);
    }

    #[test]
    fn words_become_dots_for_the_compositor() {
        let size = json!({ "wide": 2, "high": 1 });
        let words = read_words(&size, &[255, 0, 0, 128, 10, 20, 30, 255]).unwrap();
        assert_eq!(words.pixels, [0x8080_0000, 0xff0a_141e]);
        assert!(read_words(&size, &[0; 7]).is_none());
        assert!(read_words(&json!({ "wide": 99_999, "high": 1 }), &[]).is_none());
    }

    #[test]
    fn files_have_addresses_that_apps_can_read() {
        assert_eq!(file_address("/home/user/A b.png"), "file:///home/user/A%20b.png\r\n");
        assert!(is_shell("title_Universal_OS_-Default") && !is_shell("foot"));
    }
}
