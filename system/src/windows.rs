//! Follows the windows of real apps through the "foreign toplevel" protocol of the compositor,
//! so the dock can show, bring forward and close them. It speaks the few messages it needs.

use crate::wayland::{message, number, open, read_events, read_text, text, REGISTRY};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Write;
use std::os::unix::net::UnixStream;
use std::sync::{Arc, Mutex};

const SEAT: u32 = 3;
const MANAGER: u32 = 4;

#[derive(Default, Clone)]
struct Window {
    title: String,
    app: String,
    maximized: bool,
    minimized: bool,
    active: bool,
    full: bool,
    /// The window that it belongs to, as a question does, or 0.
    parent: u32,
    /// The displays it is on.
    outputs: Vec<u32>,
}

/// Displays that were offered, and the number of the newest object of this connection. Numbers have
/// to follow each other, so the displays come after the rest.
#[derive(Default)]
struct Outputs {
    waiting: Vec<u32>,
    last: u32,
    /// Each of them by its number here, with the one that is the same for every program.
    known: Vec<(u32, u32)>,
}

#[derive(Default)]
struct State {
    windows: BTreeMap<u32, Window>,
    /// From the back to the front, as far as the focus tells.
    order: Vec<u32>,
}

/// The window of an app that has the keys.
pub struct Front {
    pub id: u32,
    /// The window that it belongs to, or 0.
    pub parent: u32,
    pub title: String,
    pub is_full: bool,
    /// The global numbers of its displays.
    pub outputs: Vec<u32>,
}

/// What Show Desktop took off the displays, see `clear`.
#[derive(Default)]
struct Cleared {
    /// The windows that were put away, from the back to the front.
    away: Vec<u32>,
    /// The window that had the keys, if it was not the shell.
    front: Option<u32>,
}

pub struct Windows {
    socket: Mutex<UnixStream>,
    state: Arc<Mutex<State>>,
    /// The name of the window that holds the shell.
    shell: Mutex<Option<u32>>,
    outputs: Mutex<Outputs>,
    /// Kept here, so that nothing stays away when the page starts again.
    cleared: Mutex<Option<Cleared>>,
}

impl Windows {
    pub fn connect() -> std::io::Result<Self> {
        Ok(Windows { socket: Mutex::new(open()?), state: Arc::default(), shell: Mutex::new(None), outputs: Mutex::default(), cleared: Mutex::default() })
    }

    fn send(&self, object: u32, opcode: u16, args: &[u8]) {
        let _ = self.socket.lock().unwrap().write_all(&message(object, opcode, args));
    }

    /// Reads events until the compositor ends, and tells `on_change` when a window changed.
    pub fn listen(&self, mut on_change: impl FnMut(Value)) {
        let Ok(socket) = self.socket.lock().unwrap().try_clone() else { return };
        read_events(socket, |object, opcode, args| {
            if self.handle(object, opcode, args) {
                on_change(self.list());
            }
        });
    }

    /// Returns true when there is something new to tell.
    fn handle(&self, object: u32, opcode: u16, args: &[u8]) -> bool {
        match (object, opcode) {
            (1, 0) => eprintln!("Wayland: {}", read_text(args, 8)),
            (REGISTRY, 0) => self.offered(number(args, 0), &read_text(args, 4), number(args, 8 + number(args, 4).div_ceil(4) as usize * 4)),
            (MANAGER, 0) => {
                let mut state = self.state.lock().unwrap();
                let id = number(args, 0);
                state.windows.insert(id, Window::default());
                state.order.push(id);
            }
            _ => return self.window_event(object, opcode, args),
        }
        false
    }

    fn offered(&self, name: u32, interface: &str, version: u32) {
        let mut outputs = self.outputs.lock().unwrap();
        match interface {
            "wl_seat" => self.bind(name, interface, 1, SEAT),
            "zwlr_foreign_toplevel_manager_v1" => {
                // Version 3 tells which window another one belongs to.
                self.bind(name, interface, version.clamp(2, 3), MANAGER);
                outputs.last = MANAGER;
            }
            "wl_output" => outputs.waiting.push(name),
            _ => return,
        }
        while outputs.last >= MANAGER && !outputs.waiting.is_empty() {
            outputs.last += 1;
            let name = outputs.waiting.remove(0);
            let id = outputs.last;
            outputs.known.push((id, name));
            self.bind(name, "wl_output", 1, id);
        }
    }

    fn bind(&self, name: u32, interface: &str, version: u32, id: u32) {
        let mut args = name.to_ne_bytes().to_vec();
        args.extend(text(interface));
        args.extend(version.to_ne_bytes());
        args.extend(id.to_ne_bytes());
        self.send(REGISTRY, 0, &args);
    }

    fn window_event(&self, id: u32, opcode: u16, args: &[u8]) -> bool {
        let mut state = self.state.lock().unwrap();
        if opcode == 6 {
            state.windows.remove(&id);
            state.order.retain(|other| *other != id);
            drop(state);
            crate::placing::forget(id);
            self.send(id, 7, &[]);
            return true;
        }
        let Some(window) = state.windows.get_mut(&id) else { return false };
        match opcode {
            0 => window.title = read_text(args, 0),
            1 => window.app = read_text(args, 0),
            2 => window.outputs.push(number(args, 0)),
            3 => window.outputs.retain(|output| *output != number(args, 0)),
            4 => {
                let has = |state: u32| (4..args.len()).step_by(4).any(|at| number(args, at) == state);
                window.maximized = has(0);
                window.minimized = has(1);
                window.active = has(2);
                window.full = has(3);
            }
            7 => window.parent = number(args, 0),
            5 => {
                let (active, app) = (window.active, window.app.clone());
                if active {
                    state.order.retain(|other| *other != id);
                    state.order.push(id);
                }
                let mut shell = self.shell.lock().unwrap();
                // The first window of all is the shell itself.
                if shell.is_none() && !app.is_empty() {
                    *shell = Some(id);
                }
                return true;
            }
            _ => {}
        }
        false
    }

    /// Every window but the shell, from the back to the front.
    pub fn list(&self) -> Value {
        let shell = *self.shell.lock().unwrap();
        let state = self.state.lock().unwrap();
        let known = state.order.iter().filter(|id| Some(**id) != shell);
        let here = shell.and_then(|id| state.windows.get(&id)).map(|window| window.outputs.clone()).unwrap_or_default();
        known
            .filter_map(|id| state.windows.get(id).map(|window| (id, window)))
            .filter(|(_, window)| !window.app.is_empty() || !window.title.is_empty())
            .filter(|(_, window)| !is_helper(window))
            .map(|(id, window)| {
                json!({
                    "id": id, "app": window.app, "title": window.title, "active": window.active,
                    "minimized": window.minimized, "maximized": window.maximized, "full": window.full,
                    "part": window.parent != 0, "elsewhere": is_elsewhere(&window.outputs, &here), "top": crate::placing::is_on_top(*id),
                })
            })
            .collect()
    }

    fn known(&self, id: u32) -> bool {
        self.state.lock().unwrap().windows.contains_key(&id)
    }

    fn activate(&self, id: u32) {
        self.send(id, 4, &SEAT.to_ne_bytes());
    }

    /// Presses keys for the app in front, for its menu in the menu bar. The page can only name
    /// one of these, it cannot type.
    pub fn press(name: &str) -> Result<(), String> {
        let (held, key): (&[&str], &str) = match name {
            "undo" => (&["ctrl"], "z"),
            "redo" => (&["ctrl", "shift"], "z"),
            "cut" => (&["ctrl"], "x"),
            "copy" => (&["ctrl"], "c"),
            "paste" => (&["ctrl"], "v"),
            "select-all" => (&["ctrl"], "a"),
            "find" => (&["ctrl"], "f"),
            "print" => (&["ctrl"], "p"),
            "save" => (&["ctrl"], "s"),
            "zoom-in" => (&["ctrl"], "KP_Add"),
            "zoom-out" => (&["ctrl"], "minus"),
            "zoom-reset" => (&["ctrl"], "0"),
            "new-tab" => (&["ctrl"], "t"),
            "reopen-tab" => (&["ctrl", "shift"], "t"),
            "close-tab" => (&["ctrl"], "w"),
            "new-window" => (&["ctrl"], "n"),
            "new-private-window" => (&["ctrl", "shift"], "n"),
            "reload" => (&["ctrl"], "r"),
            "back" => (&["alt"], "Left"),
            "forward" => (&["alt"], "Right"),
            "history" => (&["ctrl"], "h"),
            "bookmark" => (&["ctrl"], "d"),
            "bookmarks" => (&["ctrl", "shift"], "o"),
            "terminal-copy" => (&["ctrl", "shift"], "c"),
            "terminal-paste" => (&["ctrl", "shift"], "v"),
            "terminal-find" => (&["ctrl", "shift"], "r"),
            "terminal-new-tab" => (&["ctrl", "shift"], "t"),
            "terminal-close-tab" => (&["ctrl", "shift"], "w"),
            "terminal-next-tab" => (&["ctrl"], "Page_Down"),
            "terminal-last-tab" => (&["ctrl"], "Page_Up"),
            "terminal-new-window" => (&["ctrl", "shift"], "n"),
            _ => return Err("Unknown request".into()),
        };
        if name == "new-private-window" {
            crate::window_pictures::private_next();
        }
        crate::keyboard::press(held, key)
    }

    pub fn act(&self, id: u32, what: &str) -> Result<(), String> {
        if !self.known(id) || *self.shell.lock().unwrap() == Some(id) {
            return Err("This window is no longer open".into());
        }
        match what {
            "show" => {
                self.send(id, 3, &[]);
                self.activate(id);
            }
            "minimize" => self.send(id, 2, &[]),
            "close" => self.send(id, 5, &[]),
            // On the display it is on.
            "full" => self.send(id, 8, &[0; 4]),
            "window" => self.send(id, 9, &[]),
            _ => return Err("Unknown request".into()),
        }
        Ok(())
    }

    /// Gives a window the focus and waits until it has it, because keys work on that one.
    pub fn bring(&self, id: u32) -> Result<(), String> {
        let is_active = || self.state.lock().unwrap().windows.get(&id).is_some_and(|window| window.active);
        if !self.known(id) || *self.shell.lock().unwrap() == Some(id) {
            return Err("This window is no longer open".into());
        }
        if is_active() {
            return Ok(());
        }
        self.activate(id);
        for _ in 0..80 {
            std::thread::sleep(std::time::Duration::from_millis(5));
            if is_active() {
                return Ok(());
            }
        }
        Err("This window does not respond".into())
    }

    pub fn has_shell(&self) -> bool {
        self.shell.lock().unwrap().is_some()
    }

    pub fn in_front(&self) -> Option<Front> {
        let shell = *self.shell.lock().unwrap();
        let state = self.state.lock().unwrap();
        let (id, window) = state.windows.iter().find(|(id, window)| window.active && Some(**id) != shell && !is_helper(window))?;
        Some(Front { id: *id, parent: window.parent, title: window.title.clone(), is_full: window.full, outputs: self.globals(window) })
    }

    /// The global numbers of the displays that a window is on.
    fn globals(&self, window: &Window) -> Vec<u32> {
        let outputs = self.outputs.lock().unwrap();
        outputs.known.iter().filter(|(id, _)| window.outputs.contains(id)).map(|(_, name)| *name).collect()
    }

    /// The global number of the display of the shell.
    pub fn home(&self) -> Option<u32> {
        let shell = (*self.shell.lock().unwrap())?;
        self.state.lock().unwrap().windows.get(&shell).and_then(|window| self.globals(window).first().copied())
    }

    /// The windows of apps: number, app, title.
    pub fn titles(&self) -> Vec<(u32, String, String)> {
        let shell = *self.shell.lock().unwrap();
        let state = self.state.lock().unwrap();
        let of_apps = state.windows.iter().filter(|(id, _)| Some(**id) != shell);
        of_apps.map(|(id, window)| (*id, window.app.clone(), window.title.clone())).collect()
    }

    /// Gives the keys to the window that had them last, or to the shell.
    pub fn next(&self) {
        let shell = *self.shell.lock().unwrap();
        let state = self.state.lock().unwrap();
        let is_open = |id: &&u32| state.windows.get(id).is_some_and(|window| !window.minimized && !is_helper(window));
        if let Some(id) = state.order.iter().rev().find(is_open).copied().or(shell) {
            self.activate(id);
        }
    }

    /// The name by which its app calls itself.
    pub fn app_of(&self, id: u32) -> String {
        self.state.lock().unwrap().windows.get(&id).map(|window| window.app.clone()).unwrap_or_default()
    }

    /// How many windows of apps are not put away.
    pub fn count_open(&self) -> usize {
        let shell = *self.shell.lock().unwrap();
        self.state.lock().unwrap().windows.iter().filter(|(id, window)| Some(**id) != shell && !window.minimized).count()
    }

    pub fn is_maximized(&self, id: u32) -> bool {
        self.state.lock().unwrap().windows.get(&id).is_some_and(|window| window.maximized)
    }

    /// Puts the shell in front of all apps, for example to show a menu or a search.
    pub fn front(&self) {
        if let Some(shell) = *self.shell.lock().unwrap() {
            self.activate(shell);
        }
    }

    /// Gives the shell the size of its display again. The compositor tells the size only when it
    /// changes, so the shell leaves the full screen and comes back before anything is drawn.
    pub fn fit(&self) {
        if let Some(shell) = *self.shell.lock().unwrap() {
            self.send(shell, 9, &[]);
            self.send(shell, 8, &[0; 4]);
        }
    }

    /// Puts the apps in front of the shell again, in the order they had. `alone` leaves all others
    /// behind the shell, those of another desktop.
    pub fn back(&self, order: &[u32], alone: bool) {
        if alone {
            self.front();
        }
        for id in order {
            if self.state.lock().unwrap().windows.get(id).is_some_and(|window| !window.minimized) {
                self.activate(*id);
            }
        }
    }

    /// Shows the desktop. The shell hides what is on its own display. Windows on another display, and
    /// those that stay on top of everything, are put away.
    pub fn clear(&self) {
        let Some(shell) = *self.shell.lock().unwrap() else { return };
        let last = self.in_front().map(|front| front.id);
        // First, or the next window of an app would get the keys.
        self.front();
        let mut cleared = self.cleared.lock().unwrap();
        let Cleared { away, front } = cleared.get_or_insert_with(Cleared::default);
        *front = last.or(*front);
        let state = self.state.lock().unwrap();
        let here = state.windows.get(&shell).map(|window| window.outputs.clone()).unwrap_or_default();
        for id in state.order.iter().filter(|id| **id != shell) {
            let Some(window) = state.windows.get(id) else { continue };
            if window.minimized || !(is_elsewhere(&window.outputs, &here) || crate::placing::is_on_top(*id)) {
                continue;
            }
            away.retain(|other| other != id);
            away.push(*id);
            self.send(*id, 2, &[]);
        }
    }

    /// Brings back what `clear` put away and is still there. Tells nothing if the desktop was not
    /// shown, and otherwise which window had the keys.
    pub fn uncover(&self) -> Value {
        let Some(Cleared { away, front }) = self.cleared.lock().unwrap().take() else { return Value::Null };
        let state = self.state.lock().unwrap();
        let is_away = |id: &u32| state.windows.get(id).is_some_and(|window| window.minimized);
        away.iter().filter(|id| is_away(id)).for_each(|id| self.send(*id, 3, &[]));
        json!({ "front": front.filter(|id| state.windows.contains_key(id)) })
    }
}

/// What the compositor reads before it moves the window of an app, see system/motion/motion.c:
/// whether anything moves at all, and then for each app where its icon is in the Dock. The places
/// come as parts of the page, left, top, width and height, and are written in ten thousandths.
fn spots_text(moving: bool, spots: &Value) -> String {
    let mut text = String::from(if moving { "moving\n" } else { "still\n" });
    for (app, place) in spots.as_object().into_iter().flatten().take(100) {
        let parts: Vec<i64> = place.as_array().into_iter().flatten().filter_map(Value::as_f64).map(|part| (part.clamp(-1.0, 2.0) * 10000.0).round() as i64).collect();
        if parts.len() == 4 && !app.is_empty() && app.len() <= 100 && !app.contains('\n') {
            text.push_str(&format!("{} {} {} {} {app}\n", parts[0], parts[1], parts[2], parts[3]));
        }
    }
    text
}

/// Writes it in one step, so that the compositor never reads half of it.
pub fn spots(moving: bool, spots: &Value) -> Result<(), String> {
    let place = crate::session::folder().join("spots");
    let new = place.with_extension("new");
    std::fs::write(&new, spots_text(moving, spots)).and_then(|()| std::fs::rename(&new, &place)).map_err(|error| error.to_string())
}

/// Not a window for the user, see bin/universal-os-overlay and window_pictures.rs.
fn is_helper(window: &Window) -> bool {
    window.app == "universal-os-backdrop" || window.app.starts_with(crate::window_pictures::NAME)
}

/// On another display than the shell, whose desktops do not change what is seen there.
fn is_elsewhere(outputs: &[u32], here: &[u32]) -> bool {
    !outputs.is_empty() && !here.is_empty() && !outputs.iter().any(|output| here.contains(output))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    /// What the compositor gets, and a connection that can be told news.
    fn windows() -> (Windows, UnixStream) {
        let (ours, theirs) = UnixStream::pair().unwrap();
        theirs.set_nonblocking(true).unwrap();
        (Windows { socket: Mutex::new(ours), state: Arc::default(), shell: Mutex::new(None), outputs: Mutex::default(), cleared: Mutex::default() }, theirs)
    }

    fn asked(socket: &mut UnixStream) -> Vec<(u32, u16, Vec<u8>)> {
        let (mut bytes, mut list, mut at) = (Vec::new(), Vec::new(), 0);
        let _ = socket.read_to_end(&mut bytes);
        while at < bytes.len() {
            let word = number(&bytes, at + 4);
            list.push((number(&bytes, at), word as u16, bytes[at + 8..at + (word >> 16) as usize].to_vec()));
            at += (word >> 16) as usize;
        }
        list
    }

    fn open(windows: &Windows, id: u32, app: &str, output: u32) {
        windows.handle(MANAGER, 0, &id.to_ne_bytes());
        windows.handle(id, 1, &text(app));
        windows.handle(id, 2, &output.to_ne_bytes());
        windows.handle(id, 5, &[]);
    }

    fn offer(windows: &Windows, name: u32, interface: &str) {
        let mut args = name.to_ne_bytes().to_vec();
        args.extend(text(interface));
        args.extend(3u32.to_ne_bytes());
        windows.handle(REGISTRY, 0, &args);
    }

    #[test]
    fn the_compositor_reads_where_the_icons_are() {
        let spots = json!({ "foot": [0.5, 0.925, 0.04, 0.0711], "org.mozilla.firefox": [0.25, 1.5, 0.04, 0.07], "half": [0.1, 0.2], "two\nlines": [0, 0, 1, 1] });
        assert_eq!(spots_text(true, &spots), "moving\n5000 9250 400 711 foot\n2500 15000 400 700 org.mozilla.firefox\n");
        assert_eq!(spots_text(false, &Value::Null), "still\n");
    }

    #[test]
    fn displays_get_the_numbers_after_the_rest() {
        let (windows, mut socket) = windows();
        for (name, interface) in [(1, "wl_output"), (2, "wl_seat"), (3, "zwlr_foreign_toplevel_manager_v1"), (4, "wl_output"), (5, "wl_shm")] {
            offer(&windows, name, interface);
        }
        let ids: Vec<u32> = asked(&mut socket).iter().map(|(_, _, args)| number(args, args.len() - 4)).collect();
        assert_eq!(ids, [SEAT, MANAGER, MANAGER + 1, MANAGER + 2]);
    }

    #[test]
    fn a_window_knows_its_display_and_fills_it() {
        let (windows, mut socket) = windows();
        open(&windows, 100, "shell", 5);
        open(&windows, 101, "foot", 5);
        open(&windows, 102, "foot", 6);
        let list = windows.list();
        assert_eq!([&list[0]["elsewhere"], &list[1]["elsewhere"]], [false, true]);
        windows.handle(102, 3, &6u32.to_ne_bytes());
        windows.handle(102, 2, &5u32.to_ne_bytes());
        assert_eq!(windows.list()[1]["elsewhere"], false);

        windows.act(101, "full").unwrap();
        windows.act(101, "window").unwrap();
        assert_eq!(asked(&mut socket), [(101, 8, vec![0; 4]), (101, 9, vec![])]);
        assert!(windows.act(100, "full").is_err(), "the shell stays as it is");
        assert!(windows.act(101, "resize").is_err());
        windows.handle(101, 4, &[4u32, 3].map(u32::to_ne_bytes).concat());
        assert_eq!(windows.list()[0]["full"], true);
        // A question of the first window.
        windows.handle(102, 7, &101u32.to_ne_bytes());
        assert_eq!([&windows.list()[0]["part"], &windows.list()[1]["part"]], [false, true]);
    }

    #[test]
    fn the_desktop_is_cleared_and_everything_comes_back() {
        let (windows, mut socket) = windows();
        let seat = SEAT.to_ne_bytes().to_vec();
        let state = |id: u32, states: &[u32]| windows.handle(id, 4, &[&[states.len() as u32 * 4], states].concat().iter().flat_map(|part| part.to_ne_bytes()).collect::<Vec<_>>());
        for (id, output) in [(100, 5), (101, 5), (102, 6), (103, 6), (104, 6), (105, 6)] {
            open(&windows, id, "foot", output);
        }
        assert_eq!(windows.uncover(), Value::Null, "nothing was cleared");
        state(103, &[1]);
        state(104, &[2]);
        windows.handle(104, 5, &[]);
        windows.clear();
        // The shell covers its own display. What was put away before stays as it is.
        assert_eq!(asked(&mut socket), [(100, 4, seat.clone()), (102, 2, vec![]), (105, 2, vec![]), (104, 2, vec![])]);

        // One closes, and a page that starts again may ask once more.
        [102, 104, 105].iter().for_each(|id| { state(*id, &[1]); });
        windows.handle(105, 6, &[]);
        windows.clear();
        assert_eq!(asked(&mut socket), [(105, 7, vec![]), (100, 4, seat)]);
        assert_eq!(windows.uncover(), json!({ "front": 104 }));
        assert_eq!(asked(&mut socket), [(102, 3, vec![]), (104, 3, vec![])]);
        assert_eq!(windows.uncover(), Value::Null);
    }

    #[test]
    fn windows_of_another_desktop_stay_behind_the_shell() {
        let (windows, mut socket) = windows();
        open(&windows, 100, "shell", 5);
        open(&windows, 101, "foot", 5);
        let seat = SEAT.to_ne_bytes().to_vec();
        windows.back(&[101], false);
        assert_eq!(asked(&mut socket), [(101, 4, seat.clone())]);
        windows.back(&[101, 999], true);
        assert_eq!(asked(&mut socket), [(100, 4, seat.clone()), (101, 4, seat)]);
    }
}
