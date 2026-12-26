//! The clipboard of all apps: what was copied lately, for the history (Windows key and V), and
//! words that the shell puts into the app in front, such as an emoji. It speaks the protocol
//! "data control" of the compositor, so nothing runs and nothing is asked again and again.
//!
//! The history lives in memory and ends with the session. Only pinned things are kept, in
//! ~/.local/share/universal-os/clipboard. What a password manager marks as secret is left out.

use crate::files::home;
use crate::run::{run, Answer};
use crate::safe;
use crate::session;
use crate::virtual_keyboard;
use crate::wayland::Arg::{New, Number, Text};
use crate::wayland::{number, read_text, Wayland, REGISTRY};
use crate::windows::Windows;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

const TEXTS: [&str; 4] = ["text/plain;charset=utf-8", "UTF8_STRING", "text/plain", "STRING"];
const HTML: &str = "text/html";
const FILES: &str = "text/uri-list";
const GNOME_FILES: &str = "x-special/gnome-copied-files";
const PICTURE: &str = "image/png";
/// Its content is "secret" when a password manager copied a password.
const SECRET: &str = "x-kde-passwordManagerHint";

/// Longer texts and larger pictures work as always, but stay out of the history.
const LONGEST: usize = 1 << 20;
const LARGEST: usize = 16 << 20;
/// How much stays: things that are not pinned, pictures among them, and pinned things.
const MOST: usize = 25;
const MOST_PICTURES: usize = 6;
const MOST_PINNED: usize = 50;

#[derive(Clone, Debug, Default, PartialEq)]
struct Thing {
    id: u32,
    text: Option<String>,
    html: Option<String>,
    /// Addresses of files, one per line.
    files: Option<String>,
    picture: Option<PathBuf>,
    pinned: bool,
}

impl Thing {
    fn of_text(text: &str) -> Self {
        Thing { text: Some(text.to_owned()), ..Thing::default() }
    }

    fn is_empty(&self) -> bool {
        self.text.is_none() && self.files.is_none() && self.picture.is_none()
    }

    /// The kinds that other apps can ask for.
    fn kinds(&self) -> Vec<&'static str> {
        let mut kinds = Vec::new();
        if self.files.is_some() {
            kinds.extend([FILES, GNOME_FILES]);
        }
        if self.picture.is_some() {
            kinds.push(PICTURE);
        }
        if self.html.is_some() {
            kinds.push(HTML);
        }
        if self.text.is_some() || self.files.is_some() {
            kinds.extend(TEXTS);
        }
        kinds
    }

    fn content(&self, kind: &str) -> Vec<u8> {
        let files = || self.files.as_deref().unwrap_or_default();
        match kind {
            FILES => files().as_bytes().to_vec(),
            GNOME_FILES => format!("copy\n{}", files().lines().collect::<Vec<_>>().join("\n")).into_bytes(),
            HTML => self.html.clone().unwrap_or_default().into_bytes(),
            PICTURE => self.picture.as_ref().and_then(|path| fs::read(path).ok()).unwrap_or_default(),
            _ => self.text.clone().unwrap_or_else(|| names(files()).join("\n")).into_bytes(),
        }
    }

    fn is_same(&self, other: &Thing) -> bool {
        match (&self.picture, &other.picture) {
            (Some(one), Some(two)) => {
                let size = |path: &Path| fs::metadata(path).map(|data| data.len()).ok();
                size(one) == size(two) && fs::read(one).ok() == fs::read(two).ok()
            }
            (None, None) => self.text == other.text && self.files == other.files,
            _ => false,
        }
    }

    fn view(&self) -> Value {
        let text = self.text.as_deref().unwrap_or_default();
        let short: String = text.trim().chars().take(400).collect();
        json!({
            "id": self.id,
            "kind": if self.files.is_some() { "files" } else if self.picture.is_some() { "picture" } else { "text" },
            "text": short,
            "length": text.chars().count(),
            "names": self.files.as_deref().map(names).unwrap_or_default(),
            "path": self.picture.as_ref().map(|path| path.to_string_lossy()),
            "styled": self.html.is_some(),
            "pinned": self.pinned,
        })
    }
}

/// The names of the files behind addresses such as file:///home/a/My%20file.txt
fn names(files: &str) -> Vec<String> {
    let lines = files.lines().filter(|line| !line.starts_with('#') && !line.trim().is_empty());
    lines.map(|line| decoded(line.trim().trim_end_matches('/').rsplit('/').next().unwrap_or_default())).take(100).collect()
}

fn decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let (mut out, mut at) = (Vec::with_capacity(bytes.len()), 0);
    while at < bytes.len() {
        let two = bytes.get(at + 1..at + 3).and_then(|two| std::str::from_utf8(two).ok());
        match two.and_then(|two| u8::from_str_radix(two, 16).ok()).filter(|_| bytes[at] == b'%') {
            Some(byte) => {
                out.push(byte);
                at += 3;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/* ---------- What is kept ---------- */

#[derive(Default)]
struct History {
    /// The newest is the first.
    things: Vec<Thing>,
    last: u32,
}

fn forget_picture(thing: &Thing) {
    if let Some(path) = &thing.picture {
        let _ = fs::remove_file(path);
    }
}

impl History {
    fn next(&mut self) -> u32 {
        self.last += 1;
        self.last
    }

    /// The same thing again only moves to the front.
    fn add(&mut self, mut thing: Thing) {
        if let Some(at) = self.things.iter().position(|old| old.is_same(&thing)) {
            forget_picture(&thing);
            let mut old = self.things.remove(at);
            old.html = thing.html.or(old.html);
            self.things.insert(0, old);
            return;
        }
        if thing.id == 0 {
            thing.id = self.next();
        }
        self.things.insert(0, thing);
        let (mut all, mut pictures) = (0, 0);
        self.things.retain(|thing| {
            if thing.pinned {
                return true;
            }
            all += 1;
            pictures += usize::from(thing.picture.is_some());
            let stays = all <= MOST && (thing.picture.is_none() || pictures <= MOST_PICTURES);
            if !stays {
                forget_picture(thing);
            }
            stays
        });
    }

    fn find(&self, id: u32) -> Answer<&Thing> {
        self.things.iter().find(|thing| thing.id == id).ok_or_else(|| "It no longer exists".into())
    }

    fn clear(&mut self) {
        self.things.retain(|thing| {
            if !thing.pinned {
                forget_picture(thing);
            }
            thing.pinned
        });
    }

    fn view(&self) -> Value {
        self.things.iter().map(Thing::view).collect()
    }
}

/* ---------- Pinned things, on the disk ---------- */

fn shelf() -> PathBuf {
    home().join(".local/share/universal-os/clipboard")
}

fn write_pinned(folder: &Path, history: &History) -> std::io::Result<()> {
    let pinned: Vec<Value> = history.things.iter().filter(|thing| thing.pinned).map(|thing| {
        let picture = thing.picture.as_ref().and_then(|path| path.file_name()).map(|name| name.to_string_lossy());
        json!({ "text": thing.text, "html": thing.html, "files": thing.files, "picture": picture })
    }).collect();
    let file = folder.join("pinned.json");
    if pinned.is_empty() && !file.exists() {
        return Ok(());
    }
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder)?;
    safe::write(&file, Value::from(pinned).to_string().as_bytes(), 0o600)
}

fn read_pinned(folder: &Path, history: &mut History) {
    let list = safe::json(&folder.join("pinned.json")).unwrap_or_default();
    for one in list.as_array().into_iter().flatten().take(MOST_PINNED) {
        let part = |name: &str| one[name].as_str().map(str::to_owned);
        // Only a name, so the file cannot lead anywhere else.
        let picture = part("picture").filter(|name| !name.contains('/') && !name.starts_with('.'));
        let picture = picture.map(|name| folder.join(name)).filter(|path| path.is_file());
        let thing = Thing { id: 0, text: part("text"), html: part("html"), files: part("files"), picture, pinned: true };
        if !thing.is_empty() {
            let id = history.next();
            history.things.push(Thing { id, ..thing });
        }
    }
}

/// Copies the picture of a thing between memory and the disk. It is there for good before anybody
/// counts on it.
fn copy_picture(old: &Path, to: &Path) -> std::io::Result<PathBuf> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(to)?;
    let new = to.join(format!("{}-{}.png", std::process::id(), stamp()));
    let done = fs::copy(old, &new).and_then(|_| fs::File::open(&new)?.sync_all());
    if done.is_err() {
        let _ = fs::remove_file(&new);
    }
    done.map(|()| new)
}

/// Pins a thing or lets it go. When that cannot be written down, everything stays as it was.
fn set_pinned(history: &mut History, id: u32, is_on: bool, shelf: &Path, memory: &Path) -> std::io::Result<()> {
    let Some(at) = history.things.iter().position(|thing| thing.id == id && thing.pinned != is_on) else { return Ok(()) };
    let old = history.things[at].picture.clone();
    let new = old.as_ref().map(|old| copy_picture(old, if is_on { shelf } else { memory })).transpose()?;
    history.things[at].picture = new.clone();
    history.things[at].pinned = is_on;
    let done = write_pinned(shelf, history);
    let useless = if done.is_ok() {
        old
    } else {
        history.things[at].picture = old;
        history.things[at].pinned = !is_on;
        new
    };
    let _ = useless.map(fs::remove_file);
    done
}

fn not_done(is_on: bool, error: std::io::Error) -> String {
    let what = if is_on { "It was not pinned" } else { "It is still pinned" };
    format!("{what}: {}", crate::files::why(error))
}

/// Takes a thing away. A pinned one leaves the list on the disk first: otherwise it would come back
/// without its picture at the next start.
fn take_away(history: &mut History, id: u32, shelf: &Path) -> std::io::Result<()> {
    let Some(at) = history.things.iter().position(|thing| thing.id == id) else { return Ok(()) };
    let thing = history.things.remove(at);
    if thing.pinned {
        if let Err(error) = write_pinned(shelf, history) {
            history.things.insert(at, thing);
            return Err(error);
        }
    }
    forget_picture(&thing);
    Ok(())
}

fn stamp() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_micros())
}

/* ---------- The compositor ---------- */

#[derive(Default)]
struct State {
    history: History,
    /// What other apps offer, and the kinds of it.
    offers: HashMap<u32, Vec<String>>,
    /// The offer that is on the clipboard now, or 0.
    current: u32,
    is_secret: bool,
    /// What we put there ourselves, until another app copies something.
    own: Option<(u32, Thing)>,
    /// How often an app took what we offer.
    taken: u32,
    keeps: bool,
}

struct Board {
    wayland: Wayland,
    manager: u32,
    device: u32,
    state: Mutex<State>,
    news: Condvar,
}

static BOARD: OnceLock<Board> = OnceLock::new();
static TELL: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

fn memory() -> PathBuf {
    session::folder().join("clipboard")
}

/// `tell` hears when the history has changed.
pub fn listen(tell: impl Fn() + Send + Sync + 'static) {
    let _ = TELL.set(Box::new(tell));
}

fn tell() {
    if let Some(tell) = TELL.get() {
        tell();
    }
}

/// Connects when the clipboard is needed for the first time.
fn board() -> Answer<&'static Board> {
    static ONE_BY_ONE: Mutex<()> = Mutex::new(());
    let _turn = ONE_BY_ONE.lock().unwrap();
    if let Some(board) = BOARD.get() {
        return Ok(board);
    }
    let failed = |error: std::io::Error| format!("The clipboard is not known: {error}");
    let _ = fs::remove_dir_all(memory());
    fs::DirBuilder::new().recursive(true).mode(0o700).create(memory()).map_err(failed)?;

    let wayland = Wayland::connect().map_err(failed)?;
    let mut socket = wayland.socket().map_err(failed)?;
    let done = wayland.send(1, 0, &[New]);
    let (mut seat, mut manager) = (None, None);
    let mut head = [0; 8];
    loop {
        socket.read_exact(&mut head).map_err(failed)?;
        let (object, word) = (number(&head, 0), number(&head, 4));
        let mut args = vec![0; (word >> 16).saturating_sub(8) as usize];
        socket.read_exact(&mut args).map_err(failed)?;
        if object == done {
            break;
        }
        if (object, word as u16) == (REGISTRY, 0) {
            match read_text(&args, 4).as_str() {
                "wl_seat" => seat = seat.or(Some(number(&args, 0))),
                "zwlr_data_control_manager_v1" => manager = Some(number(&args, 0)),
                _ => {}
            }
        }
    }
    let (Some(seat), Some(manager)) = (seat, manager) else { return Err("The clipboard cannot be read here".into()) };
    let seat = wayland.bind(seat, "wl_seat", 1);
    // Version 1 has no second clipboard, the one of the middle mouse button.
    let manager = wayland.bind(manager, "zwlr_data_control_manager_v1", 1);
    let device = wayland.send(manager, 1, &[New, Number(seat)]);
    let mut state = State::default();
    read_pinned(&shelf(), &mut state.history);
    let _ = BOARD.set(Board { wayland, manager, device, state: Mutex::new(state), news: Condvar::new() });
    let board = BOARD.get().expect("it was set above");
    std::thread::spawn(move || {
        virtual_keyboard::read(&socket, |object, opcode, args, files| board.heard(object, opcode, args, files.pop_front()));
    });
    Ok(board)
}

fn pipe() -> Option<(File, File)> {
    let mut ends = [0; 2];
    let is_made = unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) } == 0;
    is_made.then(|| unsafe { (File::from_raw_fd(ends[0]), File::from_raw_fd(ends[1])) })
}

/// Reads to the end. An app that is slow, or that has more than `most`, gives nothing.
fn read_all(mut file: File, most: usize, limit: Duration) -> Option<Vec<u8>> {
    let end = Instant::now() + limit;
    let (mut bytes, mut room) = (Vec::new(), vec![0; 64 * 1024]);
    loop {
        let left = end.saturating_duration_since(Instant::now()).as_millis() as i32;
        let mut wait = libc::pollfd { fd: file.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        if unsafe { libc::poll(&mut wait, 1, left) } < 1 {
            return None;
        }
        match file.read(&mut room).ok()? {
            0 => return Some(bytes),
            size => bytes.extend(&room[..size]),
        }
        if bytes.len() > most {
            return None;
        }
    }
}

impl Board {
    fn heard(&'static self, object: u32, opcode: u16, args: &[u8], file: Option<File>) {
        let mut state = self.state.lock().unwrap();
        if object == self.device {
            match opcode {
                0 => drop(state.offers.insert(number(args, 0), Vec::new())),
                1 => {
                    let offer = number(args, 0);
                    let old: Vec<u32> = state.offers.keys().copied().filter(|one| *one != offer).collect();
                    for one in old {
                        state.offers.remove(&one);
                        self.wayland.send(one, 1, &[]);
                    }
                    state.current = offer;
                    state.is_secret = false;
                    if offer != 0 && state.own.is_none() {
                        drop(state);
                        self.copied(offer);
                    }
                }
                _ => {}
            }
        } else if let Some(kinds) = state.offers.get_mut(&object) {
            if opcode == 0 && kinds.len() < 100 {
                kinds.push(read_text(args, 0));
            }
        } else if state.own.as_ref().is_some_and(|(source, _)| *source == object) {
            if opcode == 0 {
                let (thing, kind) = (state.own.as_ref().expect("it was checked").1.clone(), read_text(args, 0));
                state.taken += 1;
                self.news.notify_all();
                // The other app reads as slowly as it likes.
                std::thread::spawn(move || file.map(|mut file| file.write_all(&thing.content(&kind))));
            } else {
                state.own = None;
                self.wayland.send(object, 1, &[]);
            }
        }
    }

    fn receive(&self, offer: u32, kind: &str, most: usize) -> Option<Vec<u8>> {
        let (from, to) = pipe()?;
        self.wayland.send_file(offer, 0, &[Text(kind)], &to);
        drop(to);
        read_all(from, most, Duration::from_secs(2))
    }

    /// Reads what an app offers. None when it is a secret, too large or of another kind.
    fn read(&self, offer: u32) -> Option<Thing> {
        let kinds = self.state.lock().unwrap().offers.get(&offer)?.clone();
        let has = |kind: &str| kinds.iter().any(|one| one == kind);
        let text_of = |kind: &str, most| self.receive(offer, kind, most).and_then(|bytes| String::from_utf8(bytes).ok());
        if has(SECRET) && text_of(SECRET, 100).is_some_and(|hint| hint.trim_matches(['\0', '\n']) == "secret") {
            self.state.lock().unwrap().is_secret = true;
            return None;
        }
        let mut thing = Thing::default();
        if has(FILES) {
            thing.files = text_of(FILES, LONGEST).filter(|files| files.lines().any(|line| line.starts_with("file://")));
        }
        if thing.files.is_none() {
            let text = TEXTS.iter().find(|kind| has(kind)).and_then(|kind| text_of(kind, LONGEST));
            thing.text = text.filter(|text| !text.is_empty());
            if thing.text.is_some() && has(HTML) {
                thing.html = text_of(HTML, LONGEST);
            }
        }
        if thing.is_empty() && has(PICTURE) {
            let bytes = self.receive(offer, PICTURE, LARGEST).filter(|bytes| bytes.starts_with(b"\x89PNG"))?;
            let path = memory().join(format!("{}.png", stamp()));
            fs::write(&path, bytes).ok()?;
            thing.picture = Some(path);
        }
        (!thing.is_empty()).then_some(thing)
    }

    fn copied(&self, offer: u32) {
        if !self.state.lock().unwrap().keeps {
            return;
        }
        if let Some(thing) = self.read(offer) {
            // Spaces alone are nothing to come back to.
            if thing.text.as_deref().is_none_or(|text| !text.trim().is_empty()) {
                self.state.lock().unwrap().history.add(thing);
                tell();
            }
        }
    }

    fn put(&self, thing: Thing) {
        let mut state = self.state.lock().unwrap();
        let source = self.wayland.send(self.manager, 0, &[New]);
        for kind in thing.kinds() {
            self.wayland.send(source, 0, &[Text(kind)]);
        }
        // The one before is cancelled by the compositor, and `heard` no longer knows it then.
        if let Some((old, _)) = state.own.replace((source, thing)) {
            self.wayland.send(self.device, 0, &[Number(source)]);
            self.wayland.send(old, 1, &[]);
        } else {
            self.wayland.send(self.device, 0, &[Number(source)]);
        }
        state.taken = 0;
    }

    /// Waits until an app took what we offer.
    fn was_taken(&self) -> bool {
        let state = self.state.lock().unwrap();
        let (state, _) = self.news.wait_timeout_while(state, Duration::from_millis(900), |state| state.taken == 0).unwrap();
        state.taken > 0
    }

    /// What is on the clipboard now.
    fn now(&self) -> Option<Thing> {
        let (own, offer, is_secret) = {
            let state = self.state.lock().unwrap();
            (state.own.as_ref().map(|(_, thing)| thing.clone()), state.current, state.is_secret)
        };
        own.or_else(|| (offer != 0 && !is_secret).then(|| self.read(offer)).flatten())
    }

    fn is_filled(&self) -> bool {
        let state = self.state.lock().unwrap();
        state.own.is_some() || state.current != 0
    }
}

/* ---------- What the page asks for ---------- */

/// Programs that paste with Shift.
const TERMINALS: [&str; 7] = ["universal-os-terminal", "foot", "footclient", "org.gnome.Terminal", "org.kde.konsole", "Alacritty", "kitty"];

fn press_paste(windows: &Windows, window: u32) -> Answer<()> {
    windows.bring(window)?;
    let is_terminal = TERMINALS.contains(&windows.app_of(window).as_str());
    Windows::press(if is_terminal { "terminal-paste" } else { "paste" })
}

/// Turns the history on or off. Without it nothing is kept, only pinned things stay.
pub fn keep(is_on: bool) -> Answer<Value> {
    if !is_on && BOARD.get().is_none() {
        return Ok(Value::Null);
    }
    let board = board()?;
    let mut state = board.state.lock().unwrap();
    state.keeps = is_on;
    if !is_on {
        state.history.clear();
    }
    Ok(Value::Null)
}

pub fn list() -> Answer<Value> {
    Ok(board()?.state.lock().unwrap().history.view())
}

/// Puts a thing of the history on the clipboard, and into a window of a real app when one is named.
pub fn paste(id: u32, windows: Option<(&Windows, u32)>, plain: bool) -> Answer<Value> {
    let board = board()?;
    let mut thing = board.state.lock().unwrap().history.find(id)?.clone();
    if plain && thing.text.is_some() {
        thing.html = None;
    }
    board.put(thing);
    if let Some((windows, window)) = windows {
        press_paste(windows, window)?;
    }
    Ok(Value::Null)
}

/// Writes words into the app in front. The clipboard is the same as before afterwards.
pub fn write(text: &str, windows: &Windows, window: u32) -> Answer<Value> {
    if text.is_empty() || text.len() > 20_000 {
        return Err("There is nothing to write".into());
    }
    let board = board()?;
    let before = board.now();
    if before.is_none() && board.is_filled() {
        // A password or a large picture could not be put back, so the words are typed.
        windows.bring(window)?;
        return run("wtype", &["--", text], 10).map(|_| Value::Null);
    }
    put_for_a_moment(board, Thing::of_text(text), before, || press_paste(windows, window))
}

/// Puts a password there. What we put there ourselves never gets into the history.
pub fn put_secret(text: &str) -> Answer<()> {
    board()?.put(Thing::of_text(text));
    Ok(())
}

/// Pastes only the letters of what is on the clipboard, without fonts and colours.
pub fn paste_plain(windows: Option<(&Windows, u32)>) -> Answer<Value> {
    let board = board()?;
    let before = board.now();
    let text = before.as_ref().map(|thing| String::from_utf8_lossy(&thing.content(TEXTS[0])).into_owned());
    let text = text.filter(|text| !text.is_empty()).ok_or("There is no text on the clipboard")?;
    match windows {
        Some((windows, window)) => put_for_a_moment(board, Thing::of_text(&text), before, || press_paste(windows, window)),
        // The page writes it itself.
        None => Ok(text.into()),
    }
}

fn put_for_a_moment(board: &Board, thing: Thing, before: Option<Thing>, press: impl FnOnce() -> Answer<()>) -> Answer<Value> {
    board.put(thing);
    let pressed = press();
    if pressed.is_ok() && board.was_taken() {
        // Browsers ask for several kinds, one after the other.
        std::thread::sleep(Duration::from_millis(250));
    }
    if let Some(before) = before {
        board.put(before);
    }
    pressed.map(|()| Value::Null)
}

pub fn pin(id: u32, is_on: bool) -> Answer<Value> {
    let mut state = board()?.state.lock().unwrap();
    let history = &mut state.history;
    if is_on && history.things.iter().filter(|thing| thing.pinned).count() >= MOST_PINNED {
        return Err("There are too many pinned items".into());
    }
    history.find(id)?;
    set_pinned(history, id, is_on, &shelf(), &memory()).map_err(|error| not_done(is_on, error))?;
    Ok(history.view())
}

pub fn remove(id: u32) -> Answer<Value> {
    let mut state = board()?.state.lock().unwrap();
    take_away(&mut state.history, id, &shelf()).map_err(|error| error.to_string())?;
    Ok(state.history.view())
}

/// Forgets everything that is not pinned.
pub fn clear() -> Answer<Value> {
    let mut state = board()?.state.lock().unwrap();
    state.history.clear();
    Ok(state.history.view())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("uos-clipboard-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn texts(history: &History) -> Vec<&str> {
        history.things.iter().map(|thing| thing.text.as_deref().unwrap_or("-")).collect()
    }

    #[test]
    fn the_newest_is_first_and_nothing_is_there_twice() {
        let mut history = History::default();
        for text in ["one", "two", "one"] {
            history.add(Thing::of_text(text));
        }
        assert_eq!(texts(&history), ["one", "two"]);
        assert_eq!(history.things[0].id, 1, "it keeps its number, or a click would miss it");
    }

    #[test]
    fn old_things_go_and_pinned_things_stay() {
        let mut history = History::default();
        history.add(Thing::of_text("pinned"));
        history.things[0].pinned = true;
        for number in 0..40 {
            history.add(Thing::of_text(&number.to_string()));
        }
        assert_eq!(history.things.len(), MOST + 1);
        assert_eq!(texts(&history).last(), Some(&"pinned"));
        history.clear();
        assert_eq!(texts(&history), ["pinned"]);
    }

    #[test]
    fn only_a_few_pictures_take_memory() {
        let folder = folder("pictures");
        let mut history = History::default();
        for number in 0..MOST_PICTURES + 2 {
            let path = folder.join(format!("{number}.png"));
            fs::write(&path, vec![1; number + 1]).unwrap();
            history.add(Thing { picture: Some(path), ..Thing::default() });
        }
        assert_eq!(history.things.len(), MOST_PICTURES);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), MOST_PICTURES, "the files of the others are gone");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn files_are_offered_in_every_way_that_apps_ask_for() {
        let files = Thing { files: Some("file:///home/a/My%20file.txt\r\nfile:///home/a/Music/\r\n".into()), ..Thing::default() };
        assert_eq!(files.view()["names"], json!(["My file.txt", "Music"]));
        assert_eq!(files.content(GNOME_FILES), b"copy\nfile:///home/a/My%20file.txt\nfile:///home/a/Music/");
        assert_eq!(files.content(TEXTS[0]), b"My file.txt\nMusic");
        assert!(files.kinds().contains(&FILES) && !files.kinds().contains(&HTML));
        assert_eq!(decoded("100%"), "100%");
        assert_eq!(decoded("%D8%A3"), "أ");
    }

    #[test]
    fn long_texts_are_shown_short_and_pasted_whole() {
        let thing = Thing::of_text(&"é".repeat(1000));
        assert_eq!(thing.view()["text"].as_str().unwrap().chars().count(), 400);
        assert_eq!(thing.view()["length"], 1000);
        assert_eq!(thing.content("text/plain").len(), 2000);
    }

    #[test]
    fn pinned_things_are_there_again_after_a_start() {
        let folder = folder("pinned");
        let mut history = History::default();
        history.add(Thing::of_text("lost"));
        history.add(Thing { html: Some("<b>kept</b>".into()), ..Thing::of_text("kept") });
        history.things[0].pinned = true;
        let picture = folder.join("one.png");
        fs::write(&picture, b"\x89PNG").unwrap();
        history.add(Thing { picture: Some(picture.clone()), pinned: true, ..Thing::default() });
        write_pinned(&folder, &history).unwrap();

        let mut again = History::default();
        read_pinned(&folder, &mut again);
        assert_eq!(texts(&again), ["-", "kept"]);
        assert_eq!(again.things[0].picture, Some(picture));
        assert_eq!(again.things[1].html.as_deref(), Some("<b>kept</b>"));

        fs::write(folder.join("pinned.json"), r#"[{"picture":"../../etc/passwd"},{"text":5},7]"#).unwrap();
        let mut bad = History::default();
        read_pinned(&folder, &mut bad);
        assert!(bad.things.is_empty(), "a broken file brings nothing");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_thing_that_could_not_be_pinned_stays_as_it_was() {
        let top = folder("refused");
        let (shelf, memory) = (top.join("shelf"), top.join("memory"));
        fs::create_dir_all(&memory).unwrap();
        let picture = memory.join("one.png");
        fs::write(&picture, b"\x89PNG").unwrap();
        let mut history = History::default();
        history.add(Thing { picture: Some(picture.clone()), ..Thing::default() });
        let id = history.things[0].id;
        // Nothing can be written under this name.
        fs::create_dir_all(shelf.join("pinned.json/full")).unwrap();
        assert!(set_pinned(&mut history, id, true, &shelf, &memory).is_err());
        assert_eq!((history.things[0].pinned, history.things[0].picture.as_ref()), (false, Some(&picture)));
        assert!(picture.is_file());
        assert_eq!(fs::read_dir(&shelf).unwrap().count(), 1, "no picture stays that belongs to nothing");

        fs::remove_dir_all(shelf.join("pinned.json")).unwrap();
        set_pinned(&mut history, id, true, &shelf, &memory).unwrap();
        let kept = history.things[0].picture.clone().unwrap();
        assert!(history.things[0].pinned && kept.starts_with(&shelf) && kept.is_file() && !picture.exists());
        // The same fault says something else when a pin should go: the thing is still there.
        fs::remove_file(shelf.join("pinned.json")).unwrap();
        fs::create_dir_all(shelf.join("pinned.json/full")).unwrap();
        let error = set_pinned(&mut history, id, false, &shelf, &memory).unwrap_err();
        assert!(history.things[0].pinned && not_done(false, error).starts_with("It is still pinned: "));
        assert_eq!(not_done(true, std::io::ErrorKind::StorageFull.into()), "It was not pinned: The disk is full");
        fs::remove_dir_all(shelf.join("pinned.json")).unwrap();
        set_pinned(&mut history, id, false, &shelf, &memory).unwrap();
        assert!(!history.things[0].pinned && !kept.exists());
        assert!(history.things[0].picture.as_ref().is_some_and(|now| now.starts_with(&memory) && now.is_file()));
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_pinned_thing_is_only_gone_when_the_list_knows_it() {
        let shelf = folder("removed");
        let picture = shelf.join("one.png");
        fs::write(&picture, b"\x89PNG").unwrap();
        let mut history = History::default();
        history.add(Thing { picture: Some(picture.clone()), pinned: true, ..Thing::default() });
        history.add(Thing::of_text("two"));
        // Nothing can be written under this name.
        fs::create_dir_all(shelf.join("pinned.json/full")).unwrap();
        assert!(take_away(&mut history, 1, &shelf).is_err());
        assert!(history.things.len() == 2 && history.things[1].pinned && picture.is_file());
        take_away(&mut history, 2, &shelf).unwrap();
        assert_eq!(history.things.len(), 1, "what is not pinned needs no list");
        fs::remove_dir_all(shelf.join("pinned.json")).unwrap();
        write_pinned(&shelf, &history).unwrap();
        take_away(&mut history, 1, &shelf).unwrap();
        assert!(history.things.is_empty() && !picture.exists());
        assert_eq!(fs::read_to_string(shelf.join("pinned.json")).unwrap(), "[]");
        fs::remove_dir_all(shelf).unwrap();
    }

    #[test]
    fn a_slow_or_endless_app_does_not_hold_us_up() {
        let (from, to) = pipe().unwrap();
        assert_eq!(read_all(from, 10, Duration::from_millis(30)), None);
        drop(to);
        let (from, mut to) = pipe().unwrap();
        to.write_all(b"words").unwrap();
        drop(to);
        assert_eq!(read_all(from, 10, Duration::from_secs(1)).as_deref(), Some(&b"words"[..]));
        let (from, mut to) = pipe().unwrap();
        to.write_all(b"more than ten letters").unwrap();
        assert_eq!(read_all(from, 10, Duration::from_secs(1)), None);
    }
}
