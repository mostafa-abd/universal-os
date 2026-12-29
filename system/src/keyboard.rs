//! The keyboard and the extra buttons of the mouse, as chosen in Settings: shortcuts that work in
//! every app, layouts and how to change between them, keys with another meaning, and how fast a
//! key repeats. The compositor does most of it. This writes its settings and its keymap, and does
//! what it cannot do: choosing a layout, and pressing keys for the app in front.
//!
//! The last choice is kept in a file, so that it holds from the first moment of the next session,
//! also on the locked screen. The page sends its own each time it starts.

use crate::access;
use crate::files::home;
use crate::keys::{self, Chord, Style};
use crate::mouse;
use crate::run::Answer;
use crate::screen_keyboard;
use crate::session;
use crate::socket;
use crate::virtual_keyboard::{self, News};
use crate::xkb::{self, Gives};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// So long a new meaning of keys stays unless somebody says that it is good.
const TRY: Duration = Duration::from_secs(15);
/// Settings waits for a key or a button. Then shortcuts work again by themselves.
const LISTEN: Duration = Duration::from_secs(20);
const BRIDGE: &str = "/usr/libexec/universal-os/bridge";
/// The compositor does what these are for. The warden tells about all others, which have a number.
/// "Task" is one of those: the overlay presses it to find out which window is under the pointer.
const BUTTONS: [&str; 5] = ["middle", "side", "extra", "forward", "back"];
const TILTS: [&str; 2] = ["tilt-left", "tilt-right"];
/// These also work while the screen is locked, and only these.
const WHILE_LOCKED: [&str; 15] = [
    "louder", "quieter", "mute", "brighter", "darker", "input-next", "play", "next-track", "last-track", "zoom", "zoom-in", "zoom-out",
    "key-light", "key-light-up", "key-light-down",
];
/// Signs that no real key gives. Keys that do something get one each, and the compositor passes
/// it on like a shortcut.
const SPARE: std::ops::RangeInclusive<u32> = 25..=35;
const WARDEN: &str = "/run/universal-os-warden.sock";
/// The number pad always writes numbers. Num Lock is on as well, for the few layouts with a pad of their
/// own and for programs that ask for it: see rc.xml.
const NUMBERS: &str = "numpad:mac";
const LAYOUT_LIST: &str = "/usr/share/X11/xkb/rules/base.lst";

#[derive(Clone, Debug, PartialEq)]
struct Layout {
    name: String,
    variant: String,
}

impl Layout {
    /// "us" or "us(dvorak)".
    fn read(id: &str) -> Option<Self> {
        let (name, variant) = match id.split_once('(') {
            Some((name, rest)) => (name, rest.strip_suffix(')').filter(|variant| !variant.is_empty())?),
            None => (id, ""),
        };
        let good = |text: &str, most: usize| {
            text.len() <= most && text.bytes().all(|letter| letter.is_ascii_alphanumeric() || letter == b'_' || letter == b'-')
        };
        let is_good = name.len() > 1 && good(name, 12) && good(variant, 40);
        is_good.then(|| Layout { name: name.into(), variant: variant.into() })
    }

    fn id(&self) -> String {
        if self.variant.is_empty() { self.name.clone() } else { format!("{}({})", self.name, self.variant) }
    }
}

/// What a button or a key does.
#[derive(Clone, Debug, PartialEq)]
enum Act {
    /// Something that the bridge or the shell knows by this name.
    Name(String),
    Press(Chord),
}

impl Act {
    fn read(text: &str) -> Option<Self> {
        if let Some(keys) = text.strip_prefix("press:") {
            return Chord::read(keys).filter(Chord::has_key).map(Act::Press);
        }
        let good = (1..=40).contains(&text.len()) && text.bytes().all(|letter| letter.is_ascii_alphanumeric() || letter == b'-');
        good.then(|| Act::Name(text.into()))
    }

    /// The name that comes back from the compositor. `place` finds the keys to press again.
    fn name(&self, place: &str) -> String {
        match self {
            Act::Name(name) => name.clone(),
            Act::Press(_) => format!("press-{place}"),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Meaning {
    Off,
    /// The next layout.
    Switch,
    Key(&'static str),
    Act(Act),
}

/// Everything that the page chooses.
#[derive(Clone, Debug, Default, PartialEq)]
struct Input {
    shortcuts: Vec<(Chord, Act)>,
    switch: Vec<Chord>,
    layouts: Vec<Layout>,
    buttons: Vec<(String, Act)>,
    style: Style,
    remap: Vec<(&'static str, Meaning)>,
    delay: u64,
    rate: u64,
    /// ⌃ and a click is a right click.
    control_menu: bool,
}

const UNKNOWN: &str = "Unknown request";

impl Input {
    fn read(value: &Value) -> Answer<Self> {
        let list = |key: &str| value[key].as_array().ok_or(UNKNOWN);
        let table = |key: &str| value[key].as_object().ok_or(UNKNOWN);
        let number = |key: &str, least: u64, most: u64| value[key].as_u64().filter(|number| (least..=most).contains(number)).ok_or(UNKNOWN);

        let mut input = Input { delay: number("delay", 100, 2000)?, rate: number("rate", 1, 100)?, ..Input::default() };
        input.style = match value["style"].as_str() {
            Some("windows") => Style::Windows,
            Some("mac") => Style::Mac,
            Some("apple") => Style::Apple,
            _ => return Err(UNKNOWN.into()),
        };
        // Missing in what was saved before there was such a choice.
        input.control_menu = value["controlMenu"].as_bool().unwrap_or_default();
        for pair in list("shortcuts")?.iter().take(200) {
            let chord = pair["on"].as_str().and_then(Chord::read).filter(Chord::is_allowed);
            let chord = chord.ok_or("These keys cannot be a shortcut")?;
            let act = pair["do"].as_str().and_then(Act::read).ok_or(UNKNOWN)?;
            // The compositor would do both.
            if !input.shortcuts.iter().any(|(other, _)| *other == chord) {
                input.shortcuts.push((chord, act));
            }
        }
        // Keys that press keys that press others could go round for ever.
        let pressing: Vec<Chord> = input.shortcuts.iter().filter(|(_, act)| matches!(act, Act::Press(_))).map(|(on, _)| *on).collect();
        input.shortcuts.retain(|(_, act)| !matches!(act, Act::Press(chord) if pressing.contains(chord)));
        for keys in list("switch")?.iter().take(4) {
            let chord = keys.as_str().and_then(Chord::read).ok_or(UNKNOWN)?;
            if !chord.is_allowed() && chord.switch(input.style).is_none() {
                return Err("These keys cannot change the input source".into());
            }
            input.switch.push(chord);
        }
        for id in list("layouts")? {
            let layout = id.as_str().and_then(Layout::read).ok_or("Unknown keyboard layout")?;
            if !input.layouts.contains(&layout) {
                input.layouts.push(layout);
            }
        }
        if input.layouts.is_empty() || input.layouts.len() > 4 {
            return Err("One to four keyboard layouts can be used at the same time".into());
        }
        for (button, act) in table("buttons")? {
            if !BUTTONS.iter().chain(&TILTS).any(|known| known == button) && !mouse::is_numbered(button) {
                return Err(UNKNOWN.into());
            }
            input.buttons.push((button.clone(), act.as_str().and_then(Act::read).ok_or(UNKNOWN)?));
        }
        for (code, meaning) in table("remap")? {
            let place = keys::place(code).ok_or("This key cannot be changed")?;
            let meaning = match meaning.as_str().ok_or(UNKNOWN)? {
                "off" => Meaning::Off,
                "switch" => Meaning::Switch,
                text => match text.strip_prefix("do:") {
                    Some(act) => Meaning::Act(Act::read(act).ok_or(UNKNOWN)?),
                    None => Meaning::Key(keys::place(text).ok_or("This key cannot be changed")?.code),
                },
            };
            input.remap.push((place.code, meaning));
        }
        let acts = input.remap.iter().filter(|(_, meaning)| matches!(meaning, Meaning::Act(_))).count();
        if acts > SPARE.count() {
            return Err(format!("Up to {} keys can be assigned to another key", SPARE.count()));
        }
        Ok(input)
    }

    /// Before Settings has chosen anything: the layouts that the session started with.
    fn first() -> Self {
        let from = |name: &str| std::env::var(name).unwrap_or_default();
        let (names, variants) = (from("XKB_DEFAULT_LAYOUT"), from("XKB_DEFAULT_VARIANT"));
        let mut variants = variants.split(',');
        let layouts = names.split(',').filter_map(|name| {
            let variant = variants.next().unwrap_or_default();
            Layout::read(&if variant.is_empty() { name.to_owned() } else { format!("{name}({variant})") })
        });
        let mut input = Input { layouts: layouts.collect(), switch: vec![Chord::read("⌥⇧").expect("it is in the table")], ..Input::default() };
        if input.layouts.is_empty() {
            input.layouts.push(Layout { name: "us".into(), variant: String::new() });
        }
        input
    }

    /* ---------- The keymap ---------- */

    /// The layouts, beginning with the one that is on first, and the variants in the same order.
    fn names(&self, turn: usize) -> (String, String) {
        let mut layouts = self.layouts.clone();
        layouts.rotate_left(turn % self.layouts.len().max(1));
        let join = |part: fn(&Layout) -> &str| layouts.iter().map(part).collect::<Vec<_>>().join(",");
        let variants = join(|layout| &layout.variant);
        (join(|layout| &layout.name), if variants.bytes().all(|letter| letter == b',') { String::new() } else { variants })
    }

    fn options(&self) -> String {
        let switches = self.switch.iter().filter(|_| self.layouts.len() > 1).filter_map(|keys| keys.switch(self.style));
        switches.chain([NUMBERS]).collect::<Vec<_>>().join(",")
    }

    fn is_plain(&self) -> bool {
        self.style == Style::Windows && self.remap.is_empty()
    }

    /// What each key gives, first by the style and then by what the user chose for single keys.
    fn changes(&self) -> Vec<(&'static str, Gives)> {
        let name = |code: &str| keys::place(code).expect("it was checked").name;
        // Everything beside the space bar moves one place: ⌘ is Ctrl, ⌃ the Windows key.
        let mut style: Vec<(&'static str, &'static str)> = match self.style {
            Style::Windows => vec![],
            Style::Mac => vec![("LALT", "LCTL"), ("RALT", "RCTL"), ("LCTL", "LWIN"), ("RCTL", "RWIN"), ("LWIN", "LALT"), ("RWIN", "RALT")],
            Style::Apple => vec![("LWIN", "LCTL"), ("RWIN", "RCTL"), ("LCTL", "LWIN"), ("RCTL", "RWIN")],
        };
        let in_style = |key: &'static str| style.iter().find(|(from, _)| *from == key).map_or(key, |(_, to)| *to);
        let mut spare = SPARE;
        let own: Vec<(&'static str, Gives)> = self.remap.iter().map(|(code, meaning)| {
            let gives = match meaning {
                Meaning::Off => Gives::Nothing,
                Meaning::Switch => Gives::Sign("ISO_Next_Group".into()),
                Meaning::Key(other) => Gives::Key(in_style(name(other))),
                Meaning::Act(_) => Gives::Sign(format!("F{}", spare.next().expect("they were counted"))),
            };
            (name(code), gives)
        }).collect();
        style.retain(|(key, _)| !own.iter().any(|(other, _)| other == key));
        style.into_iter().map(|(key, other)| (key, Gives::Key(other))).chain(own).collect()
    }

    /// The text of the keymap, and what the compositor needs to find it.
    fn keymap(&self, turn: usize) -> Answer<(String, String)> {
        let (layout, variant) = self.names(turn);
        let options = self.options();
        let text = xkb::compile("evdev", &layout, &variant, &options)?;
        let lines = |rules: &str| {
            format!(
                "XKB_DEFAULT_RULES={rules}\nXKB_DEFAULT_MODEL=pc105\nXKB_DEFAULT_LAYOUT={layout}\n\
                 XKB_DEFAULT_VARIANT={variant}\nXKB_DEFAULT_OPTIONS={options}\n"
            )
        };
        if self.is_plain() && !access::is_sticky() {
            return Ok((text, lines("evdev")));
        }
        let mut changed = xkb::change(&text, &self.changes())?;
        if access::is_sticky() {
            changed = xkb::one_by_one(&changed)?;
        }
        xkb::write_own(&home().join(".config/xkb"), &changed)?;
        // Read back in the same way as the compositor does it.
        Ok((xkb::compile(xkb::OWN_RULES, &layout, &variant, &options)?, lines(xkb::OWN_RULES)))
    }

    /* ---------- The settings of the compositor ---------- */

    fn keybinds(&self) -> String {
        let french = self.layouts.iter().any(|layout| layout.name == "fr" || layout.name == "be");
        let bind = |key: &str, more: &str, name: &str| {
            let locked = if WHILE_LOCKED.contains(&name) { r#" allowWhenLocked="yes""# } else { "" };
            // The compositor does these by itself.
            let action = match name {
                "zoom" => "ToggleMagnify\"".into(),
                "zoom-in" => "ZoomIn\"".into(),
                "zoom-out" => "ZoomOut\"".into(),
                _ => format!("Execute\" command=\"{BRIDGE} --key {name}\""),
            };
            format!("    <keybind key=\"{key}\"{more}{locked}><action name=\"{action} /></keybind>\n")
        };
        let mut lines = String::new();
        let by_bridge = self.switch.iter().filter(|keys| self.layouts.len() > 1 && keys.switch(self.style).is_none());
        let switch = by_bridge.map(|keys| (*keys, "input-next".to_owned()));
        let own = self.shortcuts.iter().enumerate().map(|(at, (keys, act))| (*keys, act.name(&format!("keys-{at}"))));
        for (keys, name) in own.chain(switch) {
            // ⌘ alone, pressed and let go. The app does not get such a key, so it cannot be Ctrl.
            if !keys.has_key() && self.style == Style::Windows {
                lines += &bind("Super_L", r#" onRelease="yes""#, &name);
            }
            for key in keys.names(self.style, french) {
                lines += &bind(&key, "", &name);
            }
        }
        // As on a Mac, ⌃⇥ goes to the next tab. ⌃ is no Ctrl for the apps then, so the bridge
        // presses what does the same in all browsers.
        if self.style != Style::Windows {
            for (keys, name) in [("W-Tab", "tab-next"), ("W-S-Tab", "tab-last")] {
                if !lines.contains(&format!("\"{keys}\"")) {
                    lines += &bind(keys, "", name);
                }
            }
        }
        for (keys, name) in access::keybinds(self.style) {
            if !lines.contains(&format!("\"{keys}\"")) {
                lines += &bind(keys, "", name);
            }
        }
        let mut spare = SPARE;
        for (code, meaning) in &self.remap {
            if let Meaning::Act(act) = meaning {
                lines += &bind(&format!("F{}", spare.next().expect("they were counted")), "", &act.name(code));
            }
        }
        lines
    }

    fn mousebinds(&self) -> String {
        let named = self.buttons.iter().filter(|(button, _)| !mouse::is_numbered(button));
        let mut lines: String = named.map(|(button, act)| mousebind(button, &act.name(button))).collect();
        if self.control_menu {
            // With the keys of a Mac the key ⌃ is the Windows key for the compositor.
            let key = if self.style == Style::Windows { "C" } else { "W" };
            lines += &mousebind(&format!("{key}-Left"), "menu-click");
        }
        lines
    }

    /// The keys to press for a name such as "press-side".
    fn chord_for(&self, place: &str) -> Option<Chord> {
        let button = self.buttons.iter().find(|(button, _)| *button == place).map(|(_, act)| act);
        let key = self.remap.iter().find(|(code, _)| *code == place).and_then(|(_, meaning)| match meaning {
            Meaning::Act(act) => Some(act),
            _ => None,
        });
        let shortcut = || self.shortcuts.get(place.strip_prefix("keys-")?.parse::<usize>().ok()?).map(|(_, act)| act);
        match button.or(key).or_else(shortcut)? {
            Act::Press(chord) => Some(*chord),
            Act::Name(_) => None,
        }
    }
}

fn mousebind(button: &str, name: &str) -> String {
    let how = match button.strip_prefix("tilt-") {
        Some("left") => r#"direction="Left" action="Scroll""#.to_owned(),
        Some(_) => r#"direction="Right" action="Scroll""#.to_owned(),
        None => format!(r#"button="{}{}" action="Press""#, button[..1].to_uppercase(), &button[1..]),
    };
    format!("      <mousebind {how}><action name=\"Execute\" command=\"{BRIDGE} --key {name}\" /></mousebind>\n")
}

/// What Settings waits for.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Waiting {
    #[default]
    Nothing,
    /// The page wants to see the keys of a shortcut, so the compositor may not take them.
    Keys,
    /// The compositor tells which button was pressed.
    Button,
}

/// What session.rs writes into the settings of the compositor.
#[derive(Clone, Debug, PartialEq)]
pub struct Written {
    pub keybinds: String,
    pub mousebinds: String,
    pub delay: u64,
    pub rate: u64,
    pub environment: String,
}

fn written(input: &Input, waiting: Waiting, environment: String) -> Written {
    let find = || BUTTONS.iter().chain(&TILTS).map(|button| mousebind(button, &format!("found-{button}"))).collect::<String>();
    Written {
        // A button of the mouse can send keys as well, and Settings has to see them.
        keybinds: if waiting == Waiting::Nothing { input.keybinds() } else { String::new() },
        mousebinds: if waiting == Waiting::Button { find() } else { input.mousebinds() },
        delay: input.delay,
        rate: input.rate,
        environment,
    }
}

/* ---------- What is in use now ---------- */

#[derive(Default)]
struct State {
    input: Option<Input>,
    /// As the page has sent it, for the file.
    raw: Value,
    /// What to go back to, and when.
    before: Option<(Input, Value, Instant)>,
    waiting: Waiting,
    waits_until: Option<Instant>,
    /// How far the layouts are turned, so that the one on first is not always the first.
    turn: usize,
    /// The layout that is on, counted from there.
    group: usize,
    /// The keymap that the compositor has to use now.
    wanted: String,
    /// The one that it told about.
    seen: String,
}

impl State {
    fn input(&mut self) -> &mut Input {
        self.input.get_or_insert_with(Input::first)
    }

    fn current(&self) -> usize {
        let count = self.input.as_ref().map_or(1, |input| input.layouts.len());
        (self.turn + self.group) % count.max(1)
    }

    fn view(&self) -> Value {
        let layouts: Vec<String> = self.input.iter().flat_map(|input| &input.layouts).map(Layout::id).collect();
        let left = self.before.as_ref().map(|(_, _, end)| end.saturating_duration_since(Instant::now()).as_secs_f64().round());
        json!({ "current": layouts.get(self.current()), "layouts": layouts, "left": left })
    }
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static CHANGED: Condvar = Condvar::new();
static TELL: OnceLock<Box<dyn Fn(&str, Value) + Send + Sync>> = OnceLock::new();

fn with<T>(work: impl FnOnce(&mut State) -> T) -> T {
    work(STATE.lock().unwrap().get_or_insert_with(State::default))
}

fn tell(event: &str, value: Value) {
    if let Some(tell) = TELL.get() {
        tell(event, value);
    }
}

fn announce() {
    tell("keyboard", with(|state| state.view()));
    screen_keyboard::changed();
}

/// What the keyboard on the screen has to show and to press.
pub struct OnScreen {
    pub keymap: String,
    /// The layout that is on, by its place in the keymap, and by its name.
    pub group: usize,
    pub layout: String,
    pub count: usize,
    pub style: Style,
}

pub fn for_screen() -> OnScreen {
    with(|state| {
        let current = state.current();
        let (keymap, group) = (state.wanted.clone(), state.group);
        let input = state.input();
        let layout = input.layouts.get(current).map(Layout::id).unwrap_or_default();
        OnScreen { keymap, group, layout, count: input.layouts.len(), style: input.style }
    })
}

fn file() -> PathBuf {
    home().join(".config/universal-os/input.json")
}

fn save(raw: &Value) -> std::io::Result<()> {
    fs::create_dir_all(home().join(".config/universal-os"))?;
    crate::safe::write(&file(), raw.to_string().as_bytes(), 0o644)
}

fn load() -> Option<(Input, Value)> {
    let raw: Value = serde_json::from_str(&fs::read_to_string(file()).ok()?).ok()?;
    Some((Input::read(&raw).ok()?, raw))
}

/// Shortcuts and the start of the computer need a layout with English letters.
fn add_english(input: &mut Input) {
    if input.layouts.iter().any(|layout| matches!(layout.name.as_str(), "us" | "gb") && layout.variant.is_empty()) {
        return;
    }
    if xkb::compile("evdev", "us", "", "").is_ok() && !input.layouts.iter().any(has_letters) {
        input.layouts.truncate(3);
        input.layouts.push(Layout { name: "us".into(), variant: String::new() });
    }
}

/// Puts on a layout with English letters for a password, unless the one that is on has them. Answers with
/// the number of the one from before, or with nothing when all stays as it is.
pub fn english() -> Answer<Value> {
    let (layouts, current) = with(|state| (state.input().layouts.clone(), state.current()));
    let Some(to) = english_of(&layouts, current, has_letters) else { return Ok(Value::Null) };
    switch(Some(to))?;
    Ok(json!({ "before": current, "now": to }))
}

/// The first layout with English letters, if the current one has none.
fn english_of(layouts: &[Layout], current: usize, has_letters: impl Fn(&Layout) -> bool) -> Option<usize> {
    let is_plain = |layout: &Layout| matches!(layout.name.as_str(), "us" | "gb") && layout.variant.is_empty();
    let has = |layout: &Layout| is_plain(layout) || has_letters(layout);
    if layouts.len() < 2 || layouts.get(current).is_some_and(has) {
        return None;
    }
    layouts.iter().position(has)
}

fn has_letters(layout: &Layout) -> bool {
    xkb::compile("evdev", &layout.name, &layout.variant, "").is_ok_and(|text| xkb::has_english_letters(&text))
}

/// Uses what is in the state. When the keymap does not work, nothing changes.
fn apply(state: &mut State) -> Answer<()> {
    let (turn, waiting) = (state.turn, state.waiting);
    let (text, environment) = state.input().keymap(turn)?;
    if text != state.wanted {
        state.group = 0;
        state.wanted = text;
    }
    let result = session::set_input(written(state.input(), waiting, environment));
    LISTENED.notify_all();
    if ears(state.input.as_ref(), state.waiting) == Ears::Closed {
        hang_up();
    }
    result
}

/// The same choice again, after access.rs has changed what goes with it.
pub fn use_again() -> Answer<()> {
    with(apply)
}

/// Writes the settings before the compositor starts. An error means that nothing was chosen yet,
/// or that it does not work any more, and the settings of the image are used.
pub fn prepare() -> Answer<()> {
    let (input, _) = load().ok_or("Nothing was chosen in Settings")?;
    let (_, environment) = input.keymap(0)?;
    session::set_input(written(&input, Waiting::Nothing, environment))
}

/// `on_news` hears about the layout ("keyboard") and the found button ("button").
pub fn start(on_news: impl Fn(&str, Value) + Send + Sync + 'static) {
    let _ = TELL.set(Box::new(on_news));
    with(|state| {
        let saved = load();
        let is_saved = saved.is_some();
        let (input, raw) = saved.unwrap_or_else(|| (Input::first(), Value::Null));
        // The compositor has started with the same, see `prepare`.
        if let Ok((text, environment)) = input.keymap(0) {
            state.wanted = text;
            if is_saved {
                session::know_input(written(&input, Waiting::Nothing, environment));
            }
        }
        (state.input, state.raw) = (Some(input), raw);
    });
    std::thread::spawn(|| {
        if let Err(error) = virtual_keyboard::listen(on_keyboard) {
            eprintln!("The keyboard layout is not known: {error}");
        }
    });
    std::thread::spawn(follow_buttons);
}

/// Follows the key that is held while the apps are shown in a row, see app-switcher.js.
#[derive(Default)]
struct Switching {
    held: bool,
    let_go: Option<Instant>,
    waits: bool,
}

/// A quick press is over before the bridge hears of it.
const QUICK: Duration = Duration::from_millis(600);

impl Switching {
    const fn new() -> Self {
        Switching { held: false, let_go: None, waits: false }
    }

    /// What the page has to do after a step in the row.
    fn step(&mut self, now: Instant) -> Option<&'static str> {
        self.waits = self.held;
        if self.held {
            return None;
        }
        // Without a key that was held just now, it is a button of the mouse.
        let was_quick = self.let_go.is_some_and(|time| now.saturating_duration_since(time) < QUICK);
        Some(if was_quick { "switch-now" } else { "switch-later" })
    }

    fn change(&mut self, held: bool, now: Instant) -> Option<&'static str> {
        if self.held && !held {
            self.let_go = Some(now);
        }
        self.held = held;
        (!held && std::mem::take(&mut self.waits)).then_some("switch-now")
    }
}

static SWITCHING: Mutex<Switching> = Mutex::new(Switching::new());

/// The page made a step in the row of apps, and has to know when the key is let go.
pub fn follow_switch() {
    let what = SWITCHING.lock().unwrap().step(Instant::now());
    if let Some(what) = what {
        tell("key", what.into());
    }
}

fn on_keyboard(news: News) {
    if let News::Held(held) = news {
        let what = SWITCHING.lock().unwrap().change(held, Instant::now());
        return what.into_iter().for_each(|what| tell("key", what.into()));
    }
    let is_new = with(|state| {
        let before = state.current();
        match news {
            News::Keymap(text) => state.seen = text,
            // While our own keyboard presses keys, the layout is that of its keymap.
            News::Group(group) if state.seen == state.wanted || state.wanted.is_empty() => state.group = group,
            News::Group(_) | News::Held(_) => {}
        }
        state.current() != before
    });
    CHANGED.notify_all();
    if is_new {
        announce();
    }
}

/// Every choice of the page, used at once.
pub fn set(value: &Value) -> Answer<Value> {
    let input = Input::read(value)?;
    let result = change(input, value.clone(), false);
    with(|state| state.before = None);
    if result.is_ok() {
        with(|state| save(&state.raw)).map_err(|error| format!("The choice was not saved: {error}"))?;
    }
    result
}

fn change(mut input: Input, raw: Value, is_trial: bool) -> Answer<Value> {
    add_english(&mut input);
    let result = with(|state| {
        if state.input.as_ref() == Some(&input) && !state.raw.is_null() {
            state.raw = raw;
            return Ok(state.view());
        }
        // The layout stays the same one when it is still there.
        let current = state.current();
        let now = state.input().layouts.get(current).cloned();
        let old = (state.input.replace(input.clone()), state.turn, state.group);
        let old_raw = std::mem::replace(&mut state.raw, raw);
        // The compositor begins with the first layout again whenever the keymap is another one.
        if input.keymap(old.1).map_or(true, |(text, _)| text != state.wanted) {
            state.turn = input.layouts.iter().position(|layout| Some(layout) == now.as_ref()).unwrap_or(0);
            state.group = 0;
        }
        if let Err(reason) = apply(state) {
            (state.input, state.turn, state.group) = old;
            state.raw = old_raw;
            let _ = apply(state);
            return Err(reason);
        }
        if is_trial {
            let (before, _, _) = old;
            state.before = Some((before.unwrap_or_else(Input::first), old_raw, Instant::now() + TRY));
        }
        Ok(state.view())
    });
    announce();
    result
}

/// Uses a choice that could make the keyboard unusable. It goes back unless `keep` comes in time.
pub fn try_out(value: &Value) -> Answer<Value> {
    let input = Input::read(value)?;
    back()?;
    change(input, value.clone(), true)?;
    let end = with(|state| state.before.as_ref().map(|(.., end)| *end));
    std::thread::spawn(move || {
        std::thread::sleep(TRY);
        if end.is_some() && with(|state| state.before.as_ref().map(|(.., other)| *other)) == end {
            let _ = back();
        }
    });
    Ok(with(|state| state.view()))
}

pub fn keep() -> Answer<Value> {
    with(|state| {
        state.before.take().ok_or("The keys returned to their previous settings")?;
        save(&state.raw).map_err(|error| format!("The choice was not saved: {error}"))
    })?;
    announce();
    Ok(Value::Null)
}

pub fn back() -> Answer<Value> {
    let Some((input, raw, _)) = with(|state| state.before.take()) else { return Ok(Value::Null) };
    change(input, raw, false).map(|_| Value::Null)
}

/// Settings listens for "keys" or a "button", or for nothing any more.
pub fn listen(what: &str) -> Answer<Value> {
    let waiting = match what {
        "keys" => Waiting::Keys,
        "button" => Waiting::Button,
        _ => Waiting::Nothing,
    };
    let end = Instant::now() + LISTEN;
    with(|state| {
        let is_same = state.waiting == waiting;
        state.waiting = waiting;
        state.waits_until = (waiting != Waiting::Nothing).then_some(end);
        if is_same { Ok(()) } else { apply(state) }
    })?;
    if waiting != Waiting::Nothing {
        std::thread::spawn(move || {
            std::thread::sleep(LISTEN);
            if with(|state| state.waits_until) == Some(end) {
                let _ = listen("");
            }
        });
    }
    Ok(Value::Null)
}

/* ---------- Buttons with a number ---------- */

/// Told whenever something was chosen, or is looked for.
static LISTENED: Condvar = Condvar::new();

/// Whether the unusual buttons matter now: until this changes, or only for a while.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Ears {
    Closed,
    Always,
    AWhile,
}

fn ears(input: Option<&Input>, waiting: Waiting) -> Ears {
    if input.is_some_and(|input| input.buttons.iter().any(|(button, _)| mouse::is_numbered(button))) {
        Ears::Always
    } else if waiting == Waiting::Button {
        Ears::AWhile
    } else {
        Ears::Closed
    }
}

/// What a press of such a button has to do, by the name that a key of the compositor would have.
fn work_of(input: Option<&Input>, waiting: Waiting, button: &str) -> Option<String> {
    if waiting == Waiting::Button {
        return mouse::is_numbered(button).then(|| format!("found-{button}"));
    }
    input?.buttons.iter().find(|(other, _)| other == button).map(|(_, act)| act.name(button))
}

/// The open line to the warden. Whoever holds it does not wait for the state.
static LINE: Mutex<Option<UnixStream>> = Mutex::new(None);

/// Nobody needs the buttons any more, so the warden stops listening now and not at the next press.
/// Says whether a line was open.
fn hang_up() -> bool {
    let line = LINE.lock().unwrap().take();
    line.map(|line| line.shutdown(Shutdown::Both)).is_some()
}

/// Asks the warden on a line that `hang_up` can close.
fn open_line(door: &str, request: &Value) -> Answer<UnixStream> {
    let line = socket::call(door, request)?;
    *LINE.lock().unwrap() = Some(line.try_clone().map_err(|error| error.to_string())?);
    Ok(line)
}

/// Hears from the warden, which has the right to listen to a mouse, but only while it matters.
fn follow_buttons() {
    loop {
        let ears = {
            let closed = |state: &mut Option<State>| state.as_ref().is_none_or(|state| ears(state.input.as_ref(), state.waiting) == Ears::Closed);
            let state = LISTENED.wait_while(STATE.lock().unwrap(), closed).unwrap();
            state.as_ref().map_or(Ears::Closed, |state| ears(state.input.as_ref(), state.waiting))
        };
        let seconds = (ears == Ears::AWhile).then_some(LISTEN.as_secs());
        if let Err(reason) = hear_buttons(seconds) {
            eprintln!("The other buttons of the mouse are not heard: {reason}");
            std::thread::sleep(Duration::from_secs(10));
        }
    }
}

fn hear_buttons(seconds: Option<u64>) -> Answer<()> {
    let is_closed = || with(|state| ears(state.input.as_ref(), state.waiting)) == Ears::Closed;
    let line = open_line(WARDEN, &json!({ "ask": "buttons", "seconds": seconds }))?;
    // They can have become useless just before the line was there.
    if is_closed() {
        hang_up();
        return Ok(());
    }
    let ended = socket::follow_line(line, |button| {
        let button = button.as_str().unwrap_or_default();
        if let Some(name) = with(|state| work_of(state.input.as_ref(), state.waiting, button)) {
            // The same way as all other keys, so the same rules count on the locked screen.
            let _ = session::send_key(&name);
        }
        !is_closed()
    });
    // An end that came from here is no mistake.
    if hang_up() { ended } else { Ok(()) }
}

/* ---------- Layouts ---------- */

/// Puts on the layout with this number, or the next one.
pub fn switch(to: Option<usize>) -> Answer<Value> {
    let (count, current, turn, group) = with(|state| (state.input().layouts.len(), state.current(), state.turn, state.group));
    let to = to.unwrap_or(current + 1) % count.max(1);
    if to == current {
        return Ok(Value::Null);
    }
    let turn_to = |turn: usize| with(|state| {
        state.turn = turn;
        apply(state)
    });
    // The compositor goes back to the first layout only when the keymap is another one.
    if to == turn && group != 0 {
        turn_to((to + 1) % count)?;
        wait_for_keymap();
    }
    turn_to(to)?;
    announce();
    Ok(Value::Null)
}

fn wait_for_keymap() {
    let is_waiting = |state: &mut Option<State>| state.as_ref().is_some_and(|state| state.seen != state.wanted);
    drop(CHANGED.wait_timeout_while(STATE.lock().unwrap(), Duration::from_millis(400), is_waiting));
}

/// Every layout of the computer: [["us", "English (US)"], …].
fn layouts(list: &str) -> Vec<(String, String)> {
    let mut part = "";
    let mut found = Vec::new();
    for line in list.lines() {
        if let Some(name) = line.strip_prefix("! ") {
            part = name.trim();
            continue;
        }
        let Some((name, text)) = line.trim().split_once(char::is_whitespace) else { continue };
        match (part, text.trim()) {
            ("layout", text) if name != "custom" => found.push((name.to_owned(), text.to_owned())),
            ("variant", text) => {
                if let Some((layout, text)) = text.split_once(": ") {
                    found.push((format!("{layout}({name})"), text.to_owned()));
                }
            }
            _ => {}
        }
    }
    found.retain(|(id, _)| Layout::read(id).is_some());
    found
}

/* ---------- What is connected ---------- */

/// What the page needs for its settings: { layouts, buttons, apple } and what is in use.
pub fn list() -> Answer<Value> {
    let events = fs::read_dir("/sys/class/input").into_iter().flatten().flatten().map(|event| event.path().join("device"));
    let (mut buttons, mut apple) = (BTreeSet::new(), false);
    for device in events {
        let known = mouse::Device::read(&device);
        buttons.extend(known.buttons());
        // A device with the letter Q is a keyboard.
        let maker = || fs::read_to_string(device.join("id/vendor")).unwrap_or_default();
        apple |= mouse::has_bit(&known.keys, 16) && ["05ac", "004c"].contains(&maker().trim());
    }
    let mut view = with(|state| state.view());
    view["known"] = json!(layouts(&fs::read_to_string(LAYOUT_LIST).unwrap_or_default()));
    view["buttons"] = buttons.into_iter().collect::<Vec<_>>().into();
    view["apple"] = apple.into();
    Ok(view)
}

pub fn state() -> Answer<Value> {
    Ok(with(|state| state.view()))
}

/* ---------- What keys and buttons do ---------- */

/// Presses a key for the app in front. `held` are "ctrl", "shift" and "alt", `name` is that of
/// XKB. The names come from windows.rs, never from the page.
pub fn press(held: &[&str], name: &str) -> Answer<()> {
    let bits = held.iter().fold(0, |bits, key| {
        bits | match *key {
            "ctrl" => keys::CONTROL,
            "alt" => keys::OPTION,
            _ => keys::SHIFT,
        }
    });
    match keys::number_of(name).map(|key| virtual_keyboard::press(bits, key)) {
        Some(Ok(())) => Ok(()),
        _ => virtual_keyboard::press_named(held, name),
    }
}

/// Does what the bridge does by itself for a name from the compositor. Returns false for names
/// that are for the page.
pub fn act(name: &str, is_locked: bool) -> bool {
    if let Some(button) = name.strip_prefix("found-") {
        tell("button", button.into());
        let _ = listen("");
        return true;
    }
    let result = match name {
        "input-next" => switch(None).map(drop),
        "menu-click" if !is_locked => crate::hand::act("menu"),
        // Nothing is pressed behind the locked screen, and the keys for music never come here.
        _ if is_locked => return false,
        "copy" | "paste" | "cut" | "undo" | "redo" | "select-all" | "back" | "forward" => crate::windows::Windows::press(name),
        "tab-next" => press(&["ctrl"], "Next"),
        "tab-last" => press(&["ctrl"], "Prior"),
        _ => {
            let Some(place) = name.strip_prefix("press-") else { return false };
            let found = with(|state| {
                let input = state.input();
                input.chord_for(place)?.press(input.style)
            });
            found.map_or(Ok(()), |(held, key)| virtual_keyboard::press(held, key))
        }
    };
    if let Err(reason) = result {
        eprintln!("The key \"{name}\" did nothing: {reason}");
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked() -> Value {
        json!({
            "shortcuts": [{ "on": "⌘Space", "do": "search" }, { "on": "⇧⌘3", "do": "picture" }, { "on": "VolumeUp", "do": "louder" }],
            "switch": ["⌥⇧"], "layouts": ["us", "ara(mac)"], "buttons": { "side": "copy", "extra": "press:⌃⌥T", "tilt-left": "back" },
            "style": "windows", "remap": {}, "delay": 500, "rate": 30,
        })
    }

    fn with_change(key: &str, value: Value) -> Answer<Input> {
        let mut asked = asked();
        asked[key] = value;
        Input::read(&asked)
    }

    #[test]
    fn the_row_of_apps_waits_for_the_key() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut row = Switching::default();
        // Alt goes down, two steps, and it is let go.
        assert_eq!(row.change(true, at(0)), None);
        assert_eq!(row.step(at(50)), None);
        assert_eq!(row.step(at(5000)), None);
        assert_eq!(row.change(true, at(5100)), None);
        assert_eq!(row.change(false, at(9000)), Some("switch-now"));
        assert_eq!(row.change(false, at(9100)), None);
        // Let go before the step arrived.
        assert_eq!(row.step(at(9200)), Some("switch-now"));
        // A button of the mouse, while no key is held.
        assert_eq!(row.step(at(20000)), Some("switch-later"));
        assert_eq!(row.change(true, at(21000)), None);
        assert_eq!(row.change(false, at(21100)), None);
    }

    #[test]
    fn shortcuts_and_buttons_become_settings_of_the_compositor() {
        let input = Input::read(&asked()).unwrap();
        let keys = input.keybinds();
        assert!(keys.contains(r#"<keybind key="W-space"><action name="Execute" command="/usr/libexec/universal-os/bridge --key search" /></keybind>"#));
        assert!(keys.contains(r#"key="W-S-3""#) && keys.contains(r#"key="XF86AudioRaiseVolume" allowWhenLocked="yes""#));
        // Louder, and the four keys of Windows for the zoom, which the compositor does by itself.
        assert_eq!(keys.matches("allowWhenLocked").count(), 5);
        assert!(keys.contains(r#"<keybind key="W-equal" allowWhenLocked="yes"><action name="ZoomIn" /></keybind>"#));
        assert!(!keys.contains("hand-"), "the number keys are numbers");
        let mouse = input.mousebinds();
        assert!(mouse.contains(r#"<mousebind button="Side" action="Press">"#) && mouse.contains("--key copy"));
        assert!(mouse.contains(r#"<mousebind direction="Left" action="Scroll">"#) && mouse.contains("--key press-extra"));
        assert!(input.chord_for("extra").is_some() && input.chord_for("side").is_none() && input.chord_for("KeyA").is_none());
        assert_eq!(input.names(0), ("us,ara".into(), ",mac".into()));
        assert_eq!(input.names(1), ("ara,us".into(), "mac,".into()));
        assert_eq!(input.options(), "grp:alt_shift_toggle,numpad:mac");
    }

    #[test]
    fn a_button_that_the_compositor_does_not_know_works_too() {
        let input = with_change("buttons", json!({ "button-9": "press:⌃C", "button-12": "mouse-button-12", "middle": "copy" })).unwrap();
        let mouse = input.mousebinds();
        assert!(mouse.contains("Middle") && !mouse.contains("utton-"), "{mouse}");
        assert!(input.chord_for("button-9").is_some());
        let work = |waiting, button| work_of(Some(&input), waiting, button);
        assert_eq!(work(Waiting::Nothing, "button-9").as_deref(), Some("press-button-9"));
        assert_eq!(work(Waiting::Keys, "button-12").as_deref(), Some("mouse-button-12"));
        assert_eq!((work(Waiting::Nothing, "button-10"), work(Waiting::Button, "x")), (None, None));
        assert_eq!(work(Waiting::Button, "button-10").as_deref(), Some("found-button-10"));
        // Nothing listens to a mouse without a reason.
        assert_eq!(ears(Some(&input), Waiting::Nothing), Ears::Always);
        let usual = Input::read(&asked()).unwrap();
        assert_eq!([Waiting::Nothing, Waiting::Keys, Waiting::Button].map(|waiting| ears(Some(&usual), waiting)), [Ears::Closed, Ears::Closed, Ears::AWhile]);
        assert!(with_change("buttons", json!({ "button-7": "copy" })).is_err() && with_change("buttons", json!({ "button-9\"": "copy" })).is_err());
    }

    #[test]
    fn the_line_to_the_warden_ends_at_once() {
        let door = std::env::temp_dir().join(format!("uos-line-{}", std::process::id()));
        let _ = fs::remove_file(&door);
        let warden = std::os::unix::net::UnixListener::bind(&door).unwrap();
        let line = open_line(door.to_str().unwrap(), &json!({ "ask": "buttons" })).unwrap();
        let (mut other, _) = warden.accept().unwrap();
        other.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let bridge = std::thread::spawn(move || socket::follow_line(line, |_| true));
        assert!(hang_up() && !hang_up());
        assert!(bridge.join().unwrap().is_err(), "it does not wait for the next press");
        let mut said = String::new();
        std::io::Read::read_to_string(&mut other, &mut said).unwrap();
        assert!(said.contains("buttons"), "and the warden sees the end");
        fs::remove_file(door).unwrap();
    }

    #[test]
    fn control_and_a_click_is_a_right_click_if_wanted() {
        assert!(!Input::read(&asked()).unwrap().mousebinds().contains("-Left"));
        let mut asked = asked();
        asked["controlMenu"] = true.into();
        assert!(Input::read(&asked).unwrap().mousebinds().contains(r#"button="C-Left" action="Press"><action name="Execute" command="/usr/libexec/universal-os/bridge --key menu-click""#));
        asked["style"] = "mac".into();
        assert!(Input::read(&asked).unwrap().mousebinds().contains(r#"button="W-Left""#));
    }

    #[test]
    fn other_keys_change_the_layout_through_the_bridge() {
        let input = with_change("switch", json!(["⌃⌥L", "⌘Space"])).unwrap();
        assert_eq!(input.options(), "grp:win_space_toggle,numpad:mac");
        assert!(input.keybinds().contains(r#"key="C-A-l" allowWhenLocked="yes"><action name="Execute" command="/usr/libexec/universal-os/bridge --key input-next""#));
        let alone = with_change("layouts", json!(["us"])).unwrap();
        assert_eq!(alone.options(), "numpad:mac");
    }

    #[test]
    fn a_password_is_written_with_english_letters() {
        let all = |ids: &[&str]| ids.iter().map(|id| Layout::read(id).unwrap()).collect::<Vec<_>>();
        let to = |ids: &[&str], current| english_of(&all(ids), current, |layout| layout.name == "de");
        assert_eq!((to(&["us", "ara"], 1), to(&["us", "ara"], 0)), (Some(0), None));
        assert_eq!((to(&["ara", "de", "us"], 0), to(&["ara", "de", "us"], 2)), (Some(1), None));
        assert_eq!((to(&["ara"], 0), to(&["ara", "ru"], 1)), (None, None));
    }

    #[test]
    fn a_style_and_single_keys_change_what_keys_give() {
        let mut asked = asked();
        asked["style"] = "mac".into();
        asked["remap"] = json!({ "CapsLock": "ControlLeft", "AltLeft": "off", "F9": "do:play", "F10": "do:press:⌃⌥T", "ScrollLock": "switch" });
        let input = Input::read(&asked).unwrap();
        let changes = input.changes();
        let gives = |key: &str| changes.iter().filter(|(other, _)| *other == key).map(|(_, gives)| gives.clone()).collect::<Vec<_>>();
        assert_eq!(gives("LCTL"), [Gives::Key("LWIN")]);
        assert_eq!(gives("CAPS"), [Gives::Key("LWIN")], "the key does what Ctrl does in this style");
        assert_eq!(gives("LALT"), [Gives::Nothing]);
        assert_eq!(gives("SCLK"), [Gives::Sign("ISO_Next_Group".into())]);
        let keys = input.keybinds();
        assert!(keys.contains(r#"key="C-space""#) && keys.contains(r#"key="W-Tab""#) && !keys.contains("W-equal"));
        // The two signs belong to the keys in the same order.
        for (code, name, more) in [("F9", "play", r#" allowWhenLocked="yes""#), ("F10", "press-F10", "")] {
            let Gives::Sign(sign) = &gives(keys::place(code).unwrap().name)[0] else { panic!("{code}") };
            assert!(keys.contains(&format!(r#"key="{sign}"{more}><action name="Execute" command="/usr/libexec/universal-os/bridge --key {name}""#)), "{keys}");
        }
    }

    #[test]
    fn keys_of_a_mouse_can_press_others_but_never_go_round() {
        let input = with_change("shortcuts", json!([
            { "on": "⌘Space", "do": "search" }, { "on": "⌃⌥K", "do": "press:⌃C" }, { "on": "⌃⌥J", "do": "press:⌃⌥K" }, { "on": "⌃⌥L", "do": "press:⌃⌥L" },
        ])).unwrap();
        assert_eq!(input.shortcuts.len(), 2);
        assert!(input.keybinds().contains(r#"<keybind key="C-A-k"><action name="Execute" command="/usr/libexec/universal-os/bridge --key press-keys-1""#), "{}", input.keybinds());
        assert_eq!(input.chord_for("keys-1"), Chord::read("⌃C"));
        assert!(input.chord_for("keys-0").is_none() && input.chord_for("keys-9").is_none());
    }

    #[test]
    fn nothing_else_gets_into_the_settings() {
        let bad = [
            ("shortcuts", json!([{ "on": "⌘\"/><x", "do": "search" }])),
            ("shortcuts", json!([{ "on": "⌘A", "do": "x\" /><action name=\"Exit" }])),
            ("shortcuts", json!([{ "on": "⌘A", "do": "press:B\"" }])),
            ("shortcuts", json!([{ "on": "A", "do": "search" }])),
            ("shortcuts", json!([{ "on": "⌃⌥⌫", "do": "search" }])),
            ("switch", json!(["A"])),
            ("switch", json!(["⇧"])),
            ("layouts", json!([])),
            ("layouts", json!(["us\nLD_PRELOAD=x"])),
            ("layouts", json!(["us(a b)"])),
            ("layouts", json!(["us,ara"])),
            ("layouts", json!(["../us"])),
            ("layouts", json!(["us", "de", "fr", "es", "it"])),
            ("buttons", json!({ "left": "copy" })),
            ("buttons", json!({ "side": "rm -rf" })),
            ("buttons", json!({ "side": "press:A;" })),
            ("style", json!("linux")),
            ("remap", json!({ "CapsLock": "Escape> }; x" })),
            ("remap", json!({ "Caps": "Escape" })),
            ("delay", json!(5)),
            ("rate", json!("25")),
        ];
        for (key, value) in bad {
            assert!(with_change(key, value.clone()).is_err(), "{key} {value}");
        }
        assert!(Input::read(&Value::Null).is_err());
    }

    #[test]
    fn the_list_of_layouts_is_read() {
        let list = "! model\n  pc105  Generic\n\n! layout\n  custom  Own\n  us              English (US)\n  ara             Arabic\n\n! variant\n  mac             ara: Arabic (Macintosh)\n\n! option\n  grp  Switching\n";
        let found = layouts(list);
        assert_eq!(found, [("us", "English (US)"), ("ara", "Arabic"), ("ara(mac)", "Arabic (Macintosh)")].map(|(id, name)| (id.to_owned(), name.to_owned())));
        assert_eq!(Layout::read("ara(mac)").unwrap().id(), "ara(mac)");
    }
}
