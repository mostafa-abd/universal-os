//! What Accessibility in Settings changes outside of the page: the zoom of the whole screen, the
//! pointer, the look of apps, help with the keyboard, and sound in one channel. Nothing of it runs
//! while it is off. The keyboard on the screen is in screen_keyboard.rs.
//!
//! The last choice is kept in a file, so that it holds from the first moment of the next session,
//! also on the locked screen. The page sends its own each time it starts.

use crate::files::home;
use crate::keys::Style;
use crate::owner::KEEPER;
use crate::run::{run, Answer};
use crate::safe;
use crate::socket::ask;
use crate::{hand, keyboard, pointer_look, screen_keyboard, session};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

const UNKNOWN: &str = "Unknown request";
/// The bridge presses it for a button that turns the zoom on or off. No keyboard has it.
const ZOOM_KEY: &str = "XF86LaunchF";
/// The pointer of the image.
const POINTER: u64 = 24;
/// So large, and so long, when somebody looks for it.
const FOUND: u64 = 96;
const SHOWN: Duration = Duration::from_millis(1600);
/// The name of our sound output that mixes both sides into one.
pub const MONO: &str = "universal-os-mono";

#[derive(Clone, Debug, PartialEq)]
struct Choice {
    /// Only a part around the pointer, not the whole screen.
    lens: bool,
    /// The first step of the zoom, in percent.
    zoom: u64,
    pointer: u64,
    colour: Option<[u8; 3]>,
    /// The size of text in apps, in percent.
    text: u64,
    bold: bool,
    contrast: bool,
    /// Nothing moves without need.
    still: bool,
    /// ⇧, ⌃, ⌥ and ⌘ one after the other.
    sticky: bool,
    /// The number keys move the pointer.
    numpad: bool,
    mono: bool,
    /// The keyboard is on the screen. The locked screen shows it, too.
    keyboard: bool,
    /// Milliseconds until a key counts, and until it counts again. The keeper sees to it.
    slow: u64,
    bounce: u64,
}

impl Default for Choice {
    fn default() -> Self {
        Choice {
            lens: false, zoom: 200, pointer: POINTER, colour: None, text: 100, bold: false, contrast: false, still: false, sticky: false,
            numpad: false, mono: false, keyboard: false, slow: 0, bounce: 0,
        }
    }
}

/// "#0a7aff" as red, green and blue.
fn colour(text: &str) -> Option<[u8; 3]> {
    let digits = text.strip_prefix('#').filter(|digits| digits.len() == 6 && digits.bytes().all(|digit| digit.is_ascii_hexdigit()))?;
    let part = |at: usize| u8::from_str_radix(&digits[at..at + 2], 16).ok();
    Some([part(0)?, part(2)?, part(4)?])
}

impl Choice {
    /// None when something is missing or too large.
    fn read(value: &Value) -> Option<Self> {
        let number = |key: &str, least: u64, most: u64| value[key].as_u64().filter(|number| (least..=most).contains(number));
        let flag = |key: &str| value[key].as_bool();
        Some(Choice {
            lens: flag("lens")?,
            zoom: number("zoom", 125, 800)?,
            pointer: number("pointer", 16, FOUND)?,
            colour: match value["colour"].as_str()? {
                "" => None,
                text => Some(colour(text)?),
            },
            text: number("text", 80, 200)?,
            bold: flag("bold")?,
            contrast: flag("contrast")?,
            still: flag("still")?,
            sticky: flag("sticky")?,
            numpad: flag("numpad")?,
            mono: flag("mono")?,
            // Older versions did not write it.
            keyboard: flag("keyboard").unwrap_or(false),
            slow: number("slow", 0, 2000).unwrap_or(0),
            bounce: number("bounce", 0, 2000).unwrap_or(0),
        })
    }

    /// The line for the settings of the compositor. A size of -1 is the whole screen.
    fn magnifier(&self) -> String {
        let (width, height) = if self.lens { (640, 400) } else { (-1, -1) };
        let scale = self.zoom as f64 / 100.0;
        format!(
            "  <magnifier><width>{width}</width><height>{height}</height><initScale>{scale}</initScale><increment>0.25</increment>\
             <useFilter>yes</useFilter></magnifier>"
        )
    }

    fn written(&self) -> Written {
        let theme = if self.colour.is_some() { pointer_look::NAME } else { pointer_look::STANDARD };
        Written { magnifier: self.magnifier(), environment: environment(theme, self.pointer) }
    }
}

fn environment(theme: &str, size: u64) -> String {
    format!("XCURSOR_THEME={theme}\nXCURSOR_SIZE={size}\n")
}

/// What session.rs writes into the settings of the compositor.
#[derive(Clone, Debug, PartialEq)]
pub struct Written {
    pub magnifier: String,
    pub environment: String,
}

static NOW: Mutex<Option<Choice>> = Mutex::new(None);

fn now() -> Choice {
    NOW.lock().unwrap().clone().unwrap_or_default()
}

fn file() -> PathBuf {
    home().join(".config/universal-os/access.json")
}

fn load() -> Option<Choice> {
    Choice::read(&serde_json::from_str(&fs::read_to_string(file()).ok()?).ok()?)
}

fn save(value: &Value) -> std::io::Result<()> {
    fs::create_dir_all(home().join(".config/universal-os"))?;
    safe::write(&file(), value.to_string().as_bytes(), 0o644)
}

/// Writes the settings before the compositor starts. False means that nothing was chosen yet.
pub fn prepare() -> bool {
    let Some(choice) = load() else { return false };
    if let Some(colour) = choice.colour {
        // It is there from the last time, unless somebody cleaned up.
        let _ = pointer_look::make(colour, choice.pointer);
    }
    let written = choice.written();
    *NOW.lock().unwrap() = Some(choice);
    session::set_access(written).is_ok()
}

/// The compositor has started with the same, see `prepare`.
pub fn start() {
    let Some(choice) = load() else { return };
    session::know_access(choice.written());
    if (choice.slow, choice.bounce) != (0, 0) {
        let choice = choice.clone();
        std::thread::spawn(move || use_slow_keys(&choice));
    }
    let mono = choice.mono;
    *NOW.lock().unwrap() = Some(choice);
    if mono {
        std::thread::spawn(|| mix(true));
    }
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let flag = |at: usize| args.get(at).and_then(Value::as_bool).unwrap_or(false);
    match name {
        "access.state" => Ok(json!({ "keyboard": screen_keyboard::is_there(), "mono": program("pw-loopback"), "slow": Path::new(KEEPER).exists() })),
        "access.set" => set(args.first().unwrap_or(&Value::Null)),
        "access.zoom" => run("wtype", &["-k", ZOOM_KEY], 5).map(|_| Value::Null),
        "access.find" => find_pointer(),
        "access.dwell" => hand::wait(args.first().and_then(Value::as_u64), args.get(1).and_then(Value::as_str).unwrap_or("left")),
        "access.keyboard" => screen_keyboard::show(flag(0), flag(1)),
        _ => Err(UNKNOWN.into()),
    }
}

/// Every choice of the page, used at once.
fn set(value: &Value) -> Answer<Value> {
    let choice = Choice::read(value).ok_or(UNKNOWN)?;
    let before = now();
    if choice == before {
        return Ok(Value::Null);
    }
    if let Some(colour) = choice.colour.filter(|_| (choice.colour, choice.pointer) != (before.colour, before.pointer)) {
        pointer_look::make(colour, choice.pointer)?;
    }
    *NOW.lock().unwrap() = Some(choice.clone());
    session::set_access(choice.written())?;
    if (choice.sticky, choice.numpad) != (before.sticky, before.numpad) {
        keyboard::use_again()?;
    }
    tell_apps(&before, &choice);
    if choice.mono != before.mono {
        mix(choice.mono)?;
    }
    if (choice.slow, choice.bounce) != (before.slow, before.bounce) {
        use_slow_keys(&choice)?;
    }
    save(value).map_err(|error| format!("The choice was not saved: {error}"))?;
    Ok(Value::Null)
}

/* ---------- Apps ---------- */

/// Most apps ask GNOME's settings, also those of Flatpak, through the portal.
fn tell_apps(before: &Choice, choice: &Choice) {
    const LOOK: &str = "org.gnome.desktop.interface";
    let set = |place: &str, key: &str, value: &str| drop(run("gsettings", &["set", place, key, value], 5));
    if before.text != choice.text {
        set(LOOK, "text-scaling-factor", &(choice.text as f64 / 100.0).to_string());
    }
    if before.bold != choice.bold {
        if choice.bold {
            set(LOOK, "font-name", "'Noto Sans Semi-Bold 10'");
        } else {
            let _ = run("gsettings", &["reset", LOOK, "font-name"], 5);
        }
    }
    if before.contrast != choice.contrast {
        set("org.gnome.desktop.a11y.interface", "high-contrast", &choice.contrast.to_string());
    }
    if before.still != choice.still {
        set(LOOK, "enable-animations", &(!choice.still).to_string());
    }
    if (before.pointer, before.colour) != (choice.pointer, choice.colour) {
        set(LOOK, "cursor-size", &choice.pointer.to_string());
        set(LOOK, "cursor-theme", if choice.colour.is_some() { pointer_look::NAME } else { pointer_look::STANDARD });
    }
}

/* ---------- The pointer ---------- */

/// Shows it very large for a moment.
fn find_pointer() -> Answer<Value> {
    static ONE: Mutex<()> = Mutex::new(());
    let Ok(_one) = ONE.try_lock() else { return Ok(Value::Null) };
    let choice = now().written();
    let large = Written { environment: environment(pointer_look::STANDARD, FOUND), ..choice.clone() };
    session::set_access(large)?;
    std::thread::sleep(SHOWN);
    session::set_access(choice)
}

/* ---------- The keyboard ---------- */

/// For lock.rs.
pub fn has_keyboard() -> bool {
    now().keyboard
}

/// For keyboard.rs, which makes the keymap.
pub fn is_sticky() -> bool {
    now().sticky
}

fn use_slow_keys(choice: &Choice) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "keys", "slow": choice.slow, "bounce": choice.bounce }), |_| ())
}

/// The number keys as a mouse, as in other systems: 5 clicks, + clicks twice, 0 holds and the
/// point lets go, / and - choose the button. They have two names, with and without Num Lock.
const HAND: &[(&str, &str)] = &[
    ("KP_End", "hand-down-left"), ("KP_1", "hand-down-left"), ("KP_Down", "hand-down"), ("KP_2", "hand-down"),
    ("KP_Next", "hand-down-right"), ("KP_3", "hand-down-right"), ("KP_Left", "hand-left"), ("KP_4", "hand-left"),
    ("KP_Right", "hand-right"), ("KP_6", "hand-right"), ("KP_Home", "hand-up-left"), ("KP_7", "hand-up-left"),
    ("KP_Up", "hand-up"), ("KP_8", "hand-up"), ("KP_Prior", "hand-up-right"), ("KP_9", "hand-up-right"),
    ("KP_Begin", "hand-click"), ("KP_5", "hand-click"), ("KP_Add", "hand-double"), ("KP_Insert", "hand-hold"),
    ("KP_0", "hand-hold"), ("KP_Delete", "hand-drop"), ("KP_Decimal", "hand-drop"), ("KP_Separator", "hand-drop"),
    ("KP_Divide", "hand-use-left"), ("KP_Multiply", "hand-use-middle"), ("KP_Subtract", "hand-use-right"),
];

/// More keys for the compositor: [name of the keys, what they do].
pub fn keybinds(style: Style) -> Vec<(&'static str, &'static str)> {
    // As in Windows. With the keys of a Mac these belong to the apps.
    let windows = [("W-equal", "zoom-in"), ("W-KP_Add", "zoom-in"), ("W-minus", "zoom-out"), ("W-KP_Subtract", "zoom-out"), ("W-u", "access")];
    let mut keys: Vec<_> = if style == Style::Windows { windows.to_vec() } else { Vec::new() };
    if now().numpad {
        keys.extend(HAND);
    }
    keys
}

/// Does what the bridge does by itself for a name from the compositor.
pub fn act(name: &str) -> bool {
    if name == "find-pointer" {
        std::thread::spawn(find_pointer);
        return true;
    }
    let Some(what) = name.strip_prefix("hand-") else { return false };
    if let Err(reason) = hand::act(what) {
        eprintln!("The number keys do not move the pointer: {reason}");
    }
    true
}

/* ---------- Sound in one channel ---------- */

fn program(name: &str) -> bool {
    Path::new("/usr/bin").join(name).exists()
}

/// WirePlumber puts a "smart" filter between every app and the output that is in use, whichever
/// that is, and takes it out again when it ends.
fn mix(on: bool) -> Answer<Value> {
    static MIXER: Mutex<Option<Child>> = Mutex::new(None);
    let mut mixer = MIXER.lock().unwrap();
    if let Some(mut child) = mixer.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if on {
        let input = format!(
            "{{ media.class = Audio/Sink node.name = {MONO} node.description = \"Mono\" audio.position = [ MONO ] \
             filter.smart = true filter.smart.name = {MONO} }}"
        );
        let output = format!("{{ node.name = {MONO}-out node.passive = true audio.position = [ MONO ] }}");
        let mut command = Command::new("pw-loopback");
        command.args(["--name", MONO, "--channels", "1", "--channel-map", "[ MONO ]", "--capture-props", &input, "--playback-props", &output]);
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        *mixer = Some(command.spawn().map_err(|_| "Sound in one channel does not work here")?);
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked() -> Value {
        json!({
            "lens": true, "zoom": 250, "pointer": 48, "colour": "#ff3b30", "text": 125, "bold": false, "contrast": true, "still": false,
            "sticky": true, "numpad": true, "mono": false,
        })
    }

    #[test]
    fn only_good_choices_are_read() {
        let choice = Choice::read(&asked()).unwrap();
        assert_eq!((choice.colour, choice.pointer, choice.zoom), (Some([255, 59, 48]), 48, 250));
        // The file of an older version says nothing about the keyboard on the screen.
        assert_eq!((choice.keyboard, choice.slow, choice.bounce), (false, 0, 0));
        for (key, bad) in [
            ("zoom", json!(9000)), ("pointer", json!(500)), ("colour", json!("red")), ("colour", json!("#ff3b3")), ("text", json!(10)),
            ("lens", json!("yes")), ("mono", Value::Null), ("colour", json!("#\"/><x>")),
        ] {
            let mut value = asked();
            value[key] = bad;
            assert!(Choice::read(&value).is_none(), "{key}");
        }
    }

    #[test]
    fn the_compositor_gets_the_zoom_and_the_pointer() {
        let written = Choice::read(&asked()).unwrap().written();
        assert!(written.magnifier.contains("<initScale>2.5</initScale>") && written.magnifier.contains("<width>640</width>"));
        assert_eq!(written.environment, "XCURSOR_THEME=Universal-Pointer\nXCURSOR_SIZE=48\n");
        let plain = Choice::default().written();
        assert!(plain.magnifier.contains("<width>-1</width>") && plain.environment.contains("XCURSOR_THEME=Adwaita"));
    }
}
