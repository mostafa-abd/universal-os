//! Places the windows of real apps: on a half or a third of the screen, on another display, or on
//! top of the others. Their desktops are the work of the page.
//!
//! No program can ask labwc for that, only keys can. So its settings get keys that no keyboard has,
//! signs of braille with several dots, and the bridge presses them. The page chooses among names.

use crate::run::Answer;
use crate::virtual_keyboard;
use crate::window_pictures;
use crate::windows::Windows;
use serde_json::Value;
use std::collections::BTreeSet;
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// These lines of rc.xml get what this module writes.
pub const KEYS_LINE: &str = "<!-- Keys that place windows";
pub const ZONES_LINE: &str = "<!-- Zones of the screen";
/// Parts of the free area in percent: x, y, width, height. The names are those of shell/tiling.js.
const ZONES: &[(&str, [u8; 4])] = &[
    ("left", [0, 0, 50, 100]),
    ("right", [50, 0, 50, 100]),
    ("top", [0, 0, 100, 50]),
    ("bottom", [0, 50, 100, 50]),
    ("topLeft", [0, 0, 50, 50]),
    ("topRight", [50, 0, 50, 50]),
    ("bottomLeft", [0, 50, 50, 50]),
    ("bottomRight", [50, 50, 50, 50]),
    ("leftThird", [0, 0, 33, 100]),
    ("middleThird", [33, 0, 34, 100]),
    ("rightThird", [67, 0, 33, 100]),
    ("leftTwoThirds", [0, 0, 67, 100]),
    ("rightTwoThirds", [33, 0, 67, 100]),
];

/// What else can be done with the window in front, in the words of labwc.
const ACTS: &[(&str, &str)] = &[
    ("fill", r#"<action name="Maximize" />"#),
    ("restore", r#"<action name="UnSnap" />"#),
    ("center", r#"<action name="UnSnap" /><action name="AutoPlace" policy="center" />"#),
    ("on-top", r#"<action name="ToggleAlwaysOnTop" />"#),
    ("display-left", r#"<action name="MoveToOutput" direction="left" wrap="yes" />"#),
    ("display-right", r#"<action name="MoveToOutput" direction="right" wrap="yes" />"#),
    ("display-up", r#"<action name="MoveToOutput" direction="up" wrap="yes" />"#),
    ("display-down", r#"<action name="MoveToOutput" direction="down" wrap="yes" />"#),
    // Smaller, if it is larger than the free area. One that is not stays as it is.
    ("fit", r#"<action name="FitToOutput" />"#),
];

/// Asks for the zones of all windows at once. No window comes to the front for that.
const EVERYWHERE: u32 = 254;
/// Gives the shell the keys while the apps stay above it.
const SHELL: u32 = 253;
const IS_SHELL: &str = r#"<query identifier="*title_universal_os_*" />"#;

/// The two helpers of window_pictures.rs, right behind and right above the window in front, and
/// back again behind everything. These are keys of a keyboard that only that module has.
const TINTS: [(u32, u32); 2] = [(TINTS_IN, 252), (TINTS_OUT, 251)];
pub const TINTS_IN: u32 = 246;
pub const TINTS_OUT: u32 = 247;

/// Sides where labwc puts a window that was dragged to the edge.
const EDGES: [(&str, &str); 4] = [("left", "left"), ("right", "right"), ("up", "top"), ("down", "bottom")];

/// The name of the key with this number, from 1 to 255.
fn sign(number: u32) -> String {
    let dots = (0..8).filter(|bit| number >> bit & 1 != 0).map(|bit| char::from(b'1' + bit));
    format!("braille_dots_{}", dots.collect::<String>())
}

/// Every key in one row: asking, the zones, the acts.
fn number_of(name: &str) -> Option<u32> {
    if name == "where" {
        return Some(1);
    }
    let names = ZONES.iter().map(|(name, _)| *name).chain(ACTS.iter().map(|(name, _)| *name));
    names.zip(2..).find(|(other, _)| *other == name).map(|(_, number)| number)
}

fn keybind(number: u32, actions: &str) -> String {
    // The helpers go behind everything at the start of the desktop, when the locked screen is often
    // there already. A key that does nothing would go on to its field for the password.
    let locked = if number == TINTS[1].1 { r#" allowWhenLocked="yes""# } else { "" };
    format!("    <keybind key=\"{}\"{locked}>{actions}</keybind>\n", sign(number))
}

/// Tells a zone with one more key for the bridge.
fn tell(zone: &str) -> String {
    format!(r#"<action name="Execute" command="/usr/libexec/universal-os/bridge --key zone-{zone}" />"#)
}

/// Tells in which zone the window in front is.
fn where_actions() -> String {
    let when = |query: String, zone: &str| format!(r#"<action name="If"><query {query} /><then>{}</then></action>"#, tell(zone));
    let mut actions: String = ZONES.iter().map(|(name, _)| when(format!(r#"tiled_region="{name}""#), name)).collect();
    actions.extend(EDGES.iter().map(|(edge, zone)| when(format!(r#"tiled="{edge}""#), zone)));
    let edges: String = EDGES.iter().map(|(edge, _)| format!(r#"<query tiled="{edge}" />"#)).collect();
    actions + &format!(r#"<action name="If"><query tiled_region="*" />{edges}<else>{}</else></action>"#, tell("none"))
}

/// The same for every window that is not put away. labwc 0.8 allows no condition inside another,
/// so it goes through the windows once for each zone.
fn everywhere_actions() -> String {
    let each = |query: String, zone: &str| {
        format!(r#"<action name="ForEach"><query {query} iconified="no" /><then>{}</then></action>"#, tell(zone))
    };
    let mut actions: String = ZONES.iter().map(|(name, _)| each(format!(r#"tiled_region="{name}""#), name)).collect();
    actions.extend(EDGES.iter().map(|(edge, zone)| each(format!(r#"tiled="{edge}""#), zone)));
    let edges: String = EDGES.iter().map(|(edge, _)| format!(r#"<query tiled="{edge}" />"#)).collect();
    let known = format!(r#"{IS_SHELL}<query identifier="{}-*" /><query iconified="yes" /><query tiled_region="*" />{edges}"#, window_pictures::NAME);
    actions + &format!(r#"<action name="ForEach">{known}<else>{}</else></action>"#, tell("none"))
}

fn tint_actions(key: u32) -> String {
    let each = |word: &str, act: &str| {
        let name = window_pictures::NAME;
        format!(r#"<action name="ForEach"><query identifier="{name}-{word}" /><then><action name="{act}" /></then></action>"#)
    };
    match key {
        TINTS_IN => each("below", "Raise") + r#"<action name="Raise" />"# + &each("above", "Raise"),
        _ => each("above", "Lower") + &each("below", "Lower"),
    }
}

/// The keymap of the keyboard with these two keys. In a keymap, 8 more is the same key.
pub fn keymap() -> String {
    let codes: String = TINTS.iter().map(|(key, _)| format!("<K{key}> = {}; ", key + 8)).collect();
    let signs: String = TINTS.iter().map(|(key, number)| format!("key <K{key}> {{ [ {} ] }}; ", sign(*number))).collect();
    format!(
        "xkb_keymap {{\nxkb_keycodes \"own\" {{ minimum = 8; maximum = 255; {codes}}};\nxkb_types \"own\" {{ include \"complete\" }};\n\
         xkb_compatibility \"own\" {{ include \"complete\" }};\nxkb_symbols \"own\" {{ {signs}}};\n}};\n\0"
    )
}

pub fn keybinds() -> String {
    let mut lines = keybind(1, &where_actions());
    for (name, _) in ZONES {
        lines += &keybind(number_of(name).unwrap_or(0), &format!(r#"<action name="SnapToRegion" region="{name}" />"#));
    }
    for (name, action) in ACTS {
        lines += &keybind(number_of(name).unwrap_or(0), action);
    }
    lines += &keybind(EVERYWHERE, &everywhere_actions());
    TINTS.iter().for_each(|(key, number)| lines += &keybind(*number, &tint_actions(*key)));
    lines += &keybind(SHELL, &format!(r#"<action name="ForEach">{IS_SHELL}<then><action name="Focus" /></then></action>"#));
    lines
}

pub fn zones() -> String {
    let zone = |(name, [x, y, width, height]): &(&str, [u8; 4])| {
        format!("    <region name=\"{name}\" x=\"{x}%\" y=\"{y}%\" width=\"{width}%\" height=\"{height}%\" />\n")
    };
    format!("  <regions>\n{}  </regions>\n", ZONES.iter().map(zone).collect::<String>())
}

/* ---------- What is known ---------- */

static ON_TOP: Mutex<BTreeSet<u32>> = Mutex::new(BTreeSet::new());
/// Who waits for the answer of the compositor.
static ASKED: Mutex<Option<Sender<String>>> = Mutex::new(None);
static ONE_BY_ONE: Mutex<()> = Mutex::new(());

pub fn is_on_top(window: u32) -> bool {
    ON_TOP.lock().unwrap().contains(&window)
}

pub fn is_any_on_top() -> bool {
    !ON_TOP.lock().unwrap().is_empty()
}

pub fn forget(window: u32) {
    ON_TOP.lock().unwrap().remove(&window);
}

/* ---------- What the page asks for ---------- */

fn press(number: u32) -> Answer<()> {
    virtual_keyboard::press_named(&[], &sign(number))
}

/// The answer comes as a key named "zone-…". Returns whether the name was one.
pub fn heard(name: &str) -> bool {
    let Some(zone) = name.strip_prefix("zone-") else { return false };
    if let Some(asked) = ASKED.lock().unwrap().as_ref() {
        let _ = asked.send(zone.to_owned());
    }
    true
}

/// The zone of a window: one of the names above, "fill", or "none".
pub fn zone(windows: &Windows, window: u32) -> Answer<Value> {
    let _turn = ONE_BY_ONE.lock().unwrap();
    windows.bring(window)?;
    if windows.is_maximized(window) {
        return Ok("fill".into());
    }
    let (sender, receiver) = channel();
    *ASKED.lock().unwrap() = Some(sender);
    press(1)?;
    let zone = receiver.recv_timeout(Duration::from_millis(700));
    *ASKED.lock().unwrap() = None;
    Ok(zone.unwrap_or_else(|_| "none".into()).into())
}

/// The zones of all windows that are not put away, in no order.
pub fn all(windows: &Windows) -> Answer<Value> {
    let _turn = ONE_BY_ONE.lock().unwrap();
    let count = windows.count_open();
    let (sender, receiver) = channel();
    *ASKED.lock().unwrap() = Some(sender);
    let pressed = if count > 0 { press(EVERYWHERE) } else { Ok(()) };
    let end = Instant::now() + Duration::from_millis(600);
    let mut zones: Vec<Value> = Vec::new();
    while pressed.is_ok() && zones.len() < count {
        let Ok(zone) = receiver.recv_timeout(end.saturating_duration_since(Instant::now())) else { break };
        zones.push(zone.into());
    }
    *ASKED.lock().unwrap() = None;
    pressed?;
    // One that did not answer may be anywhere.
    zones.resize(count, "none".into());
    Ok(zones.into())
}

/// Puts these apps above the shell, as `back` does, and gives the shell the keys all the same.
pub fn beside(windows: &Windows, order: &[u32], alone: bool) -> Answer<Value> {
    let _turn = ONE_BY_ONE.lock().unwrap();
    if let Some(last) = order.last() {
        windows.back(order, alone);
        // The key takes another way to the compositor, and must not be there first.
        std::thread::sleep(Duration::from_millis(30));
        windows.bring(*last).ok();
    }
    press(SHELL)?;
    Ok(Value::Null)
}

/// Puts a window into a zone, or does one of the acts with it.
pub fn place(windows: &Windows, window: u32, name: &str) -> Answer<Value> {
    let number = number_of(name).filter(|number| *number > 1).ok_or("Unknown request")?;
    let _turn = ONE_BY_ONE.lock().unwrap();
    windows.bring(window)?;
    press(number)?;
    if name == "on-top" {
        let mut on_top = ON_TOP.lock().unwrap();
        if !on_top.remove(&window) {
            on_top.insert(window);
        }
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_is_there_once() {
        let text = keybinds();
        let keys: Vec<_> = text.lines().filter_map(|line| line.split('"').nth(1)).collect();
        assert_eq!(keys.len(), 3 + TINTS.len() + ZONES.len() + ACTS.len());
        assert!(number_of(ACTS[ACTS.len() - 1].0).unwrap() < TINTS[1].1);
        assert_eq!(keys.iter().collect::<BTreeSet<_>>().len(), keys.len());
        assert_eq!((sign(1).as_str(), sign(6).as_str(), sign(255).as_str()), ("braille_dots_1", "braille_dots_23", "braille_dots_12345678"));
        assert_eq!(number_of("where"), Some(1));
        assert!(number_of("left; reboot").is_none());
        // On a locked screen, nothing but the helpers moves.
        assert_eq!(text.matches("allowWhenLocked").count(), 1);
        assert!(text.contains(r#"key="braille_dots_1245678" allowWhenLocked="yes"><action name="ForEach"><query identifier="universal-os-tint-above"#));
    }

    #[test]
    fn no_condition_is_inside_another() {
        for line in keybinds().lines() {
            for branch in line.split("<then>").skip(1).chain(line.split("<else>").skip(1)) {
                let inside = branch.split("</").next().unwrap();
                assert!(!inside.contains(r#"name="If""#) && !inside.contains(r#"name="ForEach""#), "{line}");
            }
        }
    }

    #[test]
    fn zones_stay_on_the_screen() {
        for (name, [x, y, width, height]) in ZONES {
            assert!(x + width <= 100 && y + height <= 100 && *width > 0 && *height > 0, "{name}");
        }
        assert_eq!(zones().matches("<region ").count(), ZONES.len());
    }

    #[test]
    fn only_answers_are_heard() {
        assert!(!heard("left") && heard("zone-left"));
    }
}
