//! The displays: which are on, where they stand, their resolution and size of text, turning
//! them off when nobody is there, and a brighter or warmer picture. The compositor offers a protocol for each.
//! It tells by itself when a display is connected, so nothing here looks again and again.

use crate::displays_plan::{is_in_place, key, plan, view, Arrangement, Choice, Head, Mode, Place};
use crate::files::home;
use crate::run::{run, Answer};
use crate::session;
use crate::tone::{Profile, Tone};
use crate::wayland::Arg::{New, Number};
use crate::wayland::{number, read_text, text, Wayland, REGISTRY};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::os::fd::FromRawFd;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// So long a new picture stays unless somebody who can see it says that it is good.
const TRY: Duration = Duration::from_secs(15);
const GONE: &str = "The displays cannot be managed here";

#[derive(Clone, Copy, PartialEq)]
enum Outcome {
    Done,
    Refused,
    /// Something changed in between.
    TooLate,
}

/// The colours of a display that is on.
#[derive(Default)]
struct Light {
    output: u32,
    control: u32,
    steps: u32,
    /// Whether the graphics card was asked for its table, and said no.
    tried: bool,
    refused: bool,
}

#[derive(Default)]
struct State {
    manager: u32,
    power: u32,
    gamma: u32,
    serial: u32,
    heads: BTreeMap<u32, Head>,
    /// By the names that the registry gave.
    lights: BTreeMap<u32, Light>,
    request: u32,
    outcome: Option<Outcome>,
    /// Which displays `choice` is for.
    key: String,
    choice: Option<Choice>,
    /// The choice to go back to, and when.
    before: Option<(Choice, Instant)>,
    asleep: bool,
    tone: Tone,
    profile: Option<Profile>,
}

impl State {
    fn heads(&self) -> Vec<Head> {
        self.heads.values().cloned().collect()
    }

    /// Without tables the picture is as the display makes it, and no program can change that.
    fn cannot_warm(&self) -> bool {
        self.gamma == 0 || (!self.lights.is_empty() && self.lights.values().all(|light| light.refused))
    }

    /// The picture that is tried stays. When it cannot be saved, the way back is still there.
    fn keep(&mut self, save: impl FnOnce(&str, &Choice) -> std::io::Result<()>) -> Answer<()> {
        if self.before.is_none() {
            return Err("The displays returned to their previous settings".into());
        }
        save(&self.key, self.choice.as_ref().ok_or(GONE)?).map_err(|error| format!("The choice was not saved: {error}"))?;
        self.before = None;
        Ok(())
    }

    fn is_plain(&self) -> bool {
        self.tone == Tone::default() && self.profile.is_none()
    }
}

pub struct Displays {
    wayland: Wayland,
    state: Mutex<State>,
    news: Condvar,
    /// Only one change at a time.
    changing: Mutex<()>,
    tell: OnceLock<Box<dyn Fn(Value) + Send + Sync>>,
}

fn file() -> PathBuf {
    home().join(".config/universal-os/displays.json")
}

/// A copy of the colour profile that was chosen.
fn profile_file() -> PathBuf {
    home().join(".config/universal-os/display.icc")
}

const MOST_PROFILE: u64 = 8 << 20;

/// The colour profiles in the folders where people keep them. Only those are named that would
/// change something: `[{ name, path }]`.
pub fn profiles() -> Value {
    let folders = ["Downloads", "Documents", "Desktop", "Pictures"];
    let files = folders.iter().flat_map(|folder| {
        let entries = fs::read_dir(home().join(folder)).into_iter().flatten().flatten();
        entries.filter_map(move |entry| Some((folder, entry.file_name().into_string().ok()?, entry.path())))
    });
    let mut found: Vec<(String, String)> = files
        .filter_map(|(folder, name, path)| {
            let (title, ending) = name.rsplit_once('.')?;
            let is_profile = ["icc", "icm"].contains(&ending.to_lowercase().as_str())
                && fs::metadata(&path).is_ok_and(|about| about.is_file() && about.len() <= MOST_PROFILE)
                && Profile::read(&fs::read(&path).ok()?).is_ok();
            is_profile.then(|| (title.to_owned(), format!("{folder}/{name}")))
        })
        .collect();
    found.sort();
    found.into_iter().map(|(name, path)| json!({ "name": name, "path": path })).collect()
}

fn saved() -> Value {
    fs::read_to_string(file()).ok().and_then(|text| serde_json::from_str(&text).ok()).filter(Value::is_object).unwrap_or(json!({}))
}

fn save(key: &str, choice: &Choice) -> std::io::Result<()> {
    let mut all = saved();
    all[key] = choice.write();
    let file = file();
    fs::create_dir_all(file.parent().unwrap_or(&file))?;
    crate::safe::write(&file, all.to_string().as_bytes(), 0o644)
}

impl Displays {
    /// Connects and waits until all displays are known, so they can be set up before the desktop.
    pub fn connect() -> std::io::Result<Arc<Self>> {
        let displays = Arc::new(Displays {
            wayland: Wayland::connect()?,
            state: Mutex::new(State { profile: fs::read(profile_file()).ok().and_then(|file| Profile::read(&file).ok()), ..State::default() }),
            news: Condvar::new(),
            changing: Mutex::new(()),
            tell: OnceLock::new(),
        });
        let listener = Arc::clone(&displays);
        std::thread::spawn(move || listener.wayland.listen(|object, opcode, args| Self::handle(&listener, object, opcode, args)));
        let state = displays.state.lock().unwrap();
        drop(displays.news.wait_timeout_while(state, Duration::from_secs(2), |state| state.serial == 0));
        Ok(displays)
    }

    /// `tell` hears about every change.
    pub fn listen(&self, tell: impl Fn(Value) + Send + Sync + 'static) {
        let _ = self.tell.set(Box::new(tell));
    }

    fn announce(&self) {
        if let Some(tell) = self.tell.get() {
            tell(self.view());
        }
    }

    pub fn view(&self) -> Value {
        let state = self.state.lock().unwrap();
        let Some(choice) = &state.choice else { return Value::Null };
        let mut view = view(&state.heads(), choice);
        view["left"] = state.before.as_ref().map(|(_, end)| end.saturating_duration_since(Instant::now()).as_secs()).into();
        view["cannotWarm"] = state.cannot_warm().into();
        view
    }

    /* ---------- News from the compositor ---------- */

    fn handle(self: &Arc<Self>, object: u32, opcode: u16, args: &[u8]) {
        let mut state = self.state.lock().unwrap();
        let state = &mut *state;
        if object == REGISTRY {
            return self.offered(state, opcode, args);
        }
        if object == state.manager {
            match opcode {
                0 => drop(state.heads.insert(number(args, 0), Head { scale: 256, ..Head::default() })),
                1 => {
                    state.serial = number(args, 0);
                    self.news.notify_all();
                    if !state.asleep && key(&state.heads()) != state.key {
                        self.settle_soon();
                    }
                }
                _ => {}
            }
        } else if object == state.request && state.outcome.is_none() {
            state.outcome = [Outcome::Done, Outcome::Refused, Outcome::TooLate].get(usize::from(opcode)).copied();
            self.news.notify_all();
        } else if state.heads.contains_key(&object) {
            head_event(&mut state.heads, object, opcode, args);
        } else if let Some(light) = state.lights.values_mut().find(|light| light.control == object) {
            if opcode == 0 {
                light.steps = number(args, 0);
            } else {
                self.wayland.send(light.control, 1, &[]);
                (light.control, light.steps, light.refused) = (0, 0, true);
                let displays = Arc::clone(self);
                std::thread::spawn(move || displays.announce());
            }
            self.paint(state);
        } else {
            mode_event(&mut state.heads, object, opcode, args);
        }
    }

    fn offered(&self, state: &mut State, opcode: u16, args: &[u8]) {
        let name = number(args, 0);
        if opcode == 1 {
            state.lights.remove(&name);
            return;
        }
        let interface = read_text(args, 4);
        let version = number(args, 4 + text(&interface).len());
        match interface.as_str() {
            // Version 4 can also let the display wait for each picture (variable refresh rate).
            "zwlr_output_manager_v1" => state.manager = self.wayland.bind(name, &interface, version.min(4)),
            "zwlr_output_power_manager_v1" => state.power = self.wayland.bind(name, &interface, 1),
            "zwlr_gamma_control_manager_v1" => {
                state.gamma = self.wayland.bind(name, &interface, 1);
                self.paint(state);
            }
            "wl_output" => {
                let output = self.wayland.bind(name, &interface, 1);
                state.lights.insert(name, Light { output, ..Light::default() });
                self.paint(state);
            }
            _ => {}
        }
    }

    /* ---------- Where they stand ---------- */

    fn settle_soon(self: &Arc<Self>) {
        let displays = Arc::clone(self);
        std::thread::spawn(move || {
            // A display that was just connected often comes and goes once.
            std::thread::sleep(Duration::from_millis(400));
            displays.settle();
            crate::ddc::look();
            displays.announce();
        });
    }

    /// Shows the displays that are connected as they were chosen the last time.
    pub fn settle(&self) {
        let (choice, known) = {
            let mut state = self.state.lock().unwrap();
            let heads = state.heads();
            let now = key(&heads);
            if now != state.key || state.choice.is_none() {
                state.before = None;
                let saved = Choice::read(&saved()[&now]).filter(|choice| plan(&heads, choice).is_ok());
                state.choice = saved.or_else(|| Choice::first(&heads));
                state.key = now;
            }
            (state.choice.clone(), heads.len())
        };
        let Some(choice) = choice else { return };
        if let Err(reason) = self.show(&choice) {
            eprintln!("The {known} displays were not set up: {reason}");
        }
    }

    fn show(&self, choice: &Choice) -> Answer<()> {
        let _one = self.changing.lock().unwrap();
        let choice = choice.clone();
        for _ in 0..4 {
            let state = self.state.lock().unwrap();
            let heads = state.heads();
            let places = plan(&heads, &choice)?;
            let moved = !is_in_place(&heads, &places);
            if moved {
                match self.request(state, &places)? {
                    Outcome::Done if places.iter().any(|place| place.vrr) => {
                        // The compositor says yes, and tells a moment later whether the display did it.
                        std::thread::sleep(Duration::from_millis(400));
                        if !is_in_place(&self.state.lock().unwrap().heads(), &places) {
                            return Err("This display cannot change its refresh rate automatically".into());
                        }
                    }
                    Outcome::Done => {}
                    Outcome::Refused => return Err("This display does not support these settings".into()),
                    Outcome::TooLate => {
                        std::thread::sleep(Duration::from_millis(200));
                        continue;
                    }
                }
            } else {
                drop(state);
            }
            let several = heads.len() > 1 && choice.arrangement != Arrangement::One;
            let left = places.iter().find(|place| place.name == choice.main).map_or(0, |place| place.x);
            let main = session::MainDisplay { name: choice.main, has_neighbours: choice.arrangement != Arrangement::Mirror, left };
            let changed = session::set_main_display(several.then_some(main))?;
            // Before the shell is there, a rule in rc.xml opens it at the right place.
            if several && (moved || changed) && self.tell.get().is_some() {
                move_shell();
            }
            return Ok(());
        }
        Err("The displays keep changing. Try again".into())
    }

    fn request(&self, mut state: MutexGuard<State>, places: &[Place]) -> Answer<Outcome> {
        if state.manager == 0 {
            return Err(GONE.into());
        }
        let send = |object, opcode, args: &[_]| self.wayland.send(object, opcode, args);
        state.request = send(state.manager, 0, &[New, Number(state.serial)]);
        state.outcome = None;
        let request = state.request;
        for (id, head) in &state.heads {
            let Some(place) = places.iter().find(|place| place.name == head.name) else { continue };
            let Some(mode) = place.mode else {
                send(request, 1, &[Number(*id)]);
                continue;
            };
            let part = send(request, 0, &[New, Number(*id)]);
            match head.modes.iter().find(|(_, other)| *other == mode) {
                Some((mode, _)) => send(part, 0, &[Number(*mode)]),
                None => send(part, 1, &[Number(mode.width), Number(mode.height), Number(mode.refresh)]),
            };
            send(part, 2, &[Number(place.x), Number(0)]);
            send(part, 4, &[Number(place.scale)]);
            if head.vrr.is_some() {
                send(part, 5, &[Number(u32::from(place.vrr))]);
            }
        }
        send(request, 2, &[]);
        let wait = Duration::from_secs(8);
        let (mut state, _) = self.news.wait_timeout_while(state, wait, |state| state.outcome.is_none()).unwrap();
        send(request, 4, &[]);
        state.request = 0;
        state.outcome.ok_or_else(|| "The displays did not respond".into())
    }

    /// Shows what the user chose. It goes back by itself unless `keep` comes in time.
    pub fn try_out(self: &Arc<Self>, choice: &Value) -> Answer<Value> {
        let choice = Choice::read(choice).ok_or("Unknown request")?;
        let before = {
            let state = self.state.lock().unwrap();
            plan(&state.heads(), &choice)?;
            let now = state.choice.clone().ok_or(GONE)?;
            state.before.as_ref().map_or(now, |(before, _)| before.clone())
        };
        if let Err(reason) = self.show(&choice) {
            // The compositor may have changed one display before it refused another.
            let _ = self.show(&before);
            return Err(reason);
        }
        let end = Instant::now() + TRY;
        {
            let mut state = self.state.lock().unwrap();
            state.choice = Some(choice);
            state.before = Some((before, end));
        }
        let displays = Arc::clone(self);
        std::thread::spawn(move || {
            std::thread::sleep(TRY);
            let is_waiting = displays.state.lock().unwrap().before.as_ref().is_some_and(|(_, other)| *other == end);
            if is_waiting {
                let _ = displays.go_back();
            }
        });
        self.announce();
        Ok(self.view())
    }

    pub fn go_back(&self) -> Answer<Value> {
        let before = {
            let mut state = self.state.lock().unwrap();
            let Some((before, _)) = state.before.take() else { return Ok(Value::Null) };
            state.choice = Some(before.clone());
            before
        };
        let shown = self.show(&before);
        self.announce();
        shown.map(|()| Value::Null)
    }

    pub fn keep(&self) -> Answer<Value> {
        let kept = self.state.lock().unwrap().keep(save);
        if let Err(reason) = kept {
            // It would be gone after the next start, so nobody shall count on it.
            let _ = self.go_back();
            return Err(reason);
        }
        self.announce();
        Ok(Value::Null)
    }

    /* ---------- Off and on ---------- */

    pub fn sleep(&self, asleep: bool) {
        {
            let mut state = self.state.lock().unwrap();
            state.asleep = asleep;
            if state.power != 0 {
                for light in state.lights.values() {
                    let power = self.wayland.send(state.power, 0, &[New, Number(light.output)]);
                    self.wayland.send(power, 0, &[Number(u32::from(!asleep))]);
                    self.wayland.send(power, 1, &[]);
                }
            }
        }
        if !asleep {
            // Some displays look disconnected while they are off.
            self.settle();
            let mut state = self.state.lock().unwrap();
            state.lights.values_mut().for_each(|light| light.refused = false);
            self.paint(&mut state);
        }
    }

    /* ---------- Brighter, warmer, clearer ---------- */

    pub fn set_tone(&self, tone: &Value) -> Answer<Value> {
        let tone = Tone::read(tone).ok_or("Unknown request")?;
        let mut state = self.state.lock().unwrap();
        state.tone = tone;
        self.paint(&mut state);
        if state.cannot_warm() && !state.is_plain() { Err("This display does not support it".into()) } else { Ok(Value::Null) }
    }

    /// Every display turns dark and bright once, for people who do not hear a sound. False where the
    /// graphics cannot do it.
    pub fn flash(&self) -> bool {
        let turn = || {
            let mut state = self.state.lock().unwrap();
            state.tone.invert = !state.tone.invert;
            self.paint(&mut state);
            !state.cannot_warm()
        };
        let can = turn();
        std::thread::sleep(Duration::from_millis(130));
        turn();
        can
    }

    /// Uses the calibration in a colour profile. Without a file it goes away again.
    pub fn set_profile(&self, path: &str) -> Answer<Value> {
        let profile = if path.is_empty() {
            let _ = fs::remove_file(profile_file());
            None
        } else {
            let path = PathBuf::from(crate::files::full_path(path)?);
            if fs::metadata(&path).map_or(true, |about| !about.is_file() || about.len() > MOST_PROFILE) {
                return Err("This file is not a color profile".into());
            }
            let file = fs::read(&path).map_err(|error| error.to_string())?;
            let profile = Profile::read(&file)?;
            crate::safe::write(&profile_file(), &file, 0o644).map_err(|error| format!("The profile was not saved: {error}"))?;
            Some(profile)
        };
        let mut state = self.state.lock().unwrap();
        state.profile = profile;
        self.paint(&mut state);
        Ok(Value::Null)
    }

    /// Gives every display its table. Each one is asked once if it takes one at all, so that
    /// System Settings knows it before somebody moves a slider.
    fn paint(&self, state: &mut State) {
        if state.gamma == 0 {
            return;
        }
        let is_plain = state.is_plain();
        for light in state.lights.values_mut().filter(|light| !light.refused) {
            match light.control {
                0 if is_plain && light.tried => {}
                0 => {
                    light.control = self.wayland.send(state.gamma, 0, &[New, Number(light.output)]);
                    light.tried = true;
                }
                // It has no steps until the compositor has answered.
                _ if light.steps == 0 => {}
                control if is_plain => {
                    self.wayland.send(control, 1, &[]);
                    (light.control, light.steps) = (0, 0);
                }
                control => self.send_table(control, &state.tone.table(light.steps, state.profile.as_ref())),
            }
        }
    }

    fn send_table(&self, control: u32, table: &[u8]) {
        let file = || -> std::io::Result<File> {
            let id = unsafe { libc::memfd_create(c"light".as_ptr(), libc::MFD_CLOEXEC) };
            if id < 0 {
                return Err(std::io::Error::last_os_error());
            }
            let mut file = unsafe { File::from_raw_fd(id) };
            file.write_all(table)?;
            std::io::Seek::rewind(&mut file)?;
            Ok(file)
        };
        match file() {
            Ok(file) => drop(self.wayland.send_file(control, 0, &[], &file)),
            Err(error) => eprintln!("The colours were not changed: {error}"),
        }
    }
}

fn head_event(heads: &mut BTreeMap<u32, Head>, id: u32, opcode: u16, args: &[u8]) {
    if opcode == 9 {
        heads.remove(&id);
        return;
    }
    let Some(head) = heads.get_mut(&id) else { return };
    let value = number(args, 0);
    match opcode {
        0 => head.name = read_text(args, 0),
        2 => head.size = value,
        3 => head.modes.push((value, Mode::default())),
        4 => head.on = value != 0,
        5 => head.mode = head.modes.iter().find(|(id, _)| *id == value).map_or(head.mode, |(_, mode)| *mode),
        6 => (head.x, head.y) = (value, number(args, 4)),
        7 => head.turned = value % 2 == 1,
        8 => head.scale = value.max(1),
        10 => head.make = read_text(args, 0),
        11 => head.model = read_text(args, 0),
        12 => head.serial = read_text(args, 0),
        13 => head.vrr = Some(value == 1),
        _ => {}
    }
}

fn mode_event(heads: &mut BTreeMap<u32, Head>, id: u32, opcode: u16, args: &[u8]) {
    let Some(head) = heads.values_mut().find(|head| head.modes.iter().any(|(other, _)| *other == id)) else { return };
    let Some(at) = head.modes.iter().position(|(other, _)| *other == id) else { return };
    let mode = &mut head.modes[at].1;
    match opcode {
        0 => (mode.width, mode.height) = (number(args, 0), number(args, 4)),
        1 => mode.refresh = number(args, 0),
        2 => head.preferred = Some(id),
        _ => drop(head.modes.remove(at)),
    }
}

/// Moves the desktop to the main display. Only the compositor can move a window that fills the
/// screen, and it listens to a key for that. See rc.xml.
fn move_shell() {
    // The compositor reads its settings again first.
    std::thread::sleep(Duration::from_millis(250));
    let _ = run("wtype", &["-k", "XF86Launch9"], 5);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_that_cannot_be_saved_goes_back() {
        let choice = |main: &str| Choice::read(&json!({ "arrangement": "one", "main": main, "looks": {} })).unwrap();
        let mut state = State { choice: Some(choice("new")), before: Some((choice("old"), Instant::now())), ..State::default() };
        assert!(state.keep(|_, _| Err(std::io::ErrorKind::StorageFull.into())).is_err());
        assert_eq!(state.before.as_ref().map(|(before, _)| before.main.as_str()), Some("old"));
        assert!(state.keep(|_, choice| { assert_eq!(choice.main, "new"); Ok(()) }).is_ok());
        assert!(state.before.is_none() && state.keep(|_, _| Ok(())).is_err());
    }

    #[test]
    fn a_display_is_read_from_its_events() {
        let mut heads = BTreeMap::from([(5, Head::default())]);
        let numbers = |values: &[u32]| values.iter().flat_map(|value| value.to_ne_bytes()).collect::<Vec<u8>>();
        head_event(&mut heads, 5, 0, &text("eDP-1"));
        head_event(&mut heads, 5, 3, &numbers(&[6]));
        mode_event(&mut heads, 6, 0, &numbers(&[1366, 768]));
        mode_event(&mut heads, 6, 1, &numbers(&[60012]));
        mode_event(&mut heads, 6, 2, &[]);
        head_event(&mut heads, 5, 4, &numbers(&[1]));
        head_event(&mut heads, 5, 5, &numbers(&[6]));
        head_event(&mut heads, 5, 13, &numbers(&[0]));
        let head = &heads[&5];
        assert_eq!(head.mode, Mode { width: 1366, height: 768, refresh: 60012 });
        assert!(head.on && head.name == "eDP-1" && head.preferred == Some(6) && head.vrr == Some(false));
        head_event(&mut heads, 5, 9, &[]);
        assert!(heads.is_empty());
    }
}
