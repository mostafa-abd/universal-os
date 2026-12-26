//! The session around the shell: the settings of the compositor, the keys it passes on,
//! and the picture behind menus.

use crate::access;
use crate::keyboard::Written;
use crate::office_place::{self, Place};
use crate::placing;
use crate::pointer::Pointer;
use crate::run::{run, Answer};
use serde_json::Value;
use std::fs;
use std::os::unix::net::UnixDatagram;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

const TEMPLATE: &str = "/etc/xdg/labwc/rc.xml";
/// Stands in the template where the name of the main display belongs.
const NO_DISPLAY: &str = r#"output="none""#;
/// Between these two are the standard keys, which Settings can change.
const KEYS_START: &str = "<!-- Standard keys -->";
const KEYS_END: &str = "<!-- End of the standard keys -->";
/// Stands where the extra buttons of the mouse belong.
const NO_BUTTONS: &str = "<!-- Extra buttons";
/// Our own rules come last. For what more than one says, the last one counts.
const RULES_END: &str = "</windowRules>";

/// The display with the menu bar and the dock, when there are several.
#[derive(Clone, PartialEq)]
pub struct MainDisplay {
    pub name: String,
    /// The others show more of the desktop, not the same.
    pub has_neighbours: bool,
    /// Where it begins in the row of displays.
    pub left: u32,
}

/// What the shell changes in the settings of the compositor.
struct Look {
    top: u64,
    bottom: u64,
    dark: bool,
    display: Option<MainDisplay>,
    pointer: Option<Pointer>,
    /// Shortcuts, buttons of the mouse and the keymap. Without it those of the image are used.
    input: Option<Written>,
    /// Where the next document of Office opens.
    document: Option<Place>,
    /// The zoom and the pointer.
    access: Option<access::Written>,
    /// The language of the shell is written from right to left, so the buttons of windows are there.
    turned: bool,
}

static LOOK: Mutex<Look> =
    Mutex::new(Look { top: 28, bottom: 76, dark: false, display: None, pointer: None, input: None, document: None, access: None, turned: false });

/// The folder of this session in memory. Only this user can read it.
pub fn folder() -> PathBuf {
    PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR").unwrap_or_else(|| "/tmp".into())).join("universal-os")
}

fn settings(template: &str, look: &Look) -> String {
    let theme = if look.dark { "Universal-OS-dark" } else { "Universal-OS" };
    let display = look.display.as_ref().filter(|display| display.has_neighbours);
    let display = display.map(|display| format!(r#"output="{}" "#, display.name)).unwrap_or_default();
    let margin = format!(r#"<margin top="{}" bottom="{}" left="0" right="0" {display}/>"#, look.top, look.bottom);
    let pointer = look.pointer.as_ref().map(Pointer::settings);
    let input = look.input.as_ref();
    let mut in_standard_keys = false;
    let change = |line: &str| match line.trim_start() {
        text if input.is_some() && text.starts_with(KEYS_START) => {
            in_standard_keys = true;
            format!("{line}\n{}", input.map_or("", |input| &input.keybinds).trim_end())
        }
        text if in_standard_keys && !text.starts_with(KEYS_END) => String::new(),
        text if text.starts_with(KEYS_END) => {
            in_standard_keys = false;
            line.to_owned()
        }
        text if text.starts_with(NO_BUTTONS) => input.map_or(line.to_owned(), |input| {
            format!("    <context name=\"All\">\n{}    </context>", input.mousebinds)
        }),
        text if text.starts_with("<repeatDelay>") => input.map_or(line.to_owned(), |input| format!("    <repeatDelay>{}</repeatDelay>", input.delay)),
        text if text.starts_with("<repeatRate>") => input.map_or(line.to_owned(), |input| format!("    <repeatRate>{}</repeatRate>", input.rate)),
        text if text.starts_with("<magnifier>") => look.access.as_ref().map_or(line.to_owned(), |access| access.magnifier.clone()),
        text if look.turned && text.starts_with("<layout>") => "      <layout>:max,iconify,close</layout>".into(),
        text if text.starts_with(placing::KEYS_LINE) => placing::keybinds().trim_end().to_owned(),
        text if text.starts_with(placing::ZONES_LINE) => placing::zones().trim_end().to_owned(),
        text if text.starts_with("<margin ") => format!("  {margin}"),
        text if text.starts_with("<libinput />") => pointer.clone().unwrap_or_else(|| line.to_owned()),
        text if text.contains(NO_DISPLAY) => match &look.display {
            Some(display) => line.replace(NO_DISPLAY, &format!(r#"output="{}""#, display.name)),
            None => line.to_owned(),
        },
        text if text.starts_with(RULES_END) => {
            let left = look.display.as_ref().map_or(0, |display| display.left);
            look.document.map(|place| place.rules(left)).unwrap_or_default() + line
        }
        text if text.starts_with("<name>Universal-OS") => format!("    <name>{theme}</name>"),
        _ => line.to_owned(),
    };
    template.lines().map(change).collect::<Vec<_>>().join("\n") + "\n"
}

fn apply(look: &Look) -> Answer<Value> {
    let template = fs::read_to_string(TEMPLATE).map_err(|error| error.to_string())?;
    fs::write(folder().join("rc.xml"), settings(&template, look)).map_err(|error| error.to_string())?;
    fs::write(folder().join(office_place::FILE), office_place::note(look.dark, look.document)).map_err(|error| error.to_string())?;
    let input = look.input.as_ref().map_or("", |input| &input.environment);
    let access = look.access.as_ref().map_or("", |access| &access.environment);
    if !input.is_empty() || !access.is_empty() {
        fs::write(folder().join("environment"), format!("{input}{access}")).map_err(|error| error.to_string())?;
    }
    if let Some(compositor) = std::env::var("LABWC_PID").ok().and_then(|id| id.parse::<i32>().ok()).filter(|id| *id > 1) {
        unsafe { libc::kill(compositor, libc::SIGHUP) };
    }
    Ok(Value::Null)
}

/// The space at the edges that belongs to the menu bar and the dock.
pub fn set_margins(top: u64, bottom: u64) -> Answer<Value> {
    let mut look = LOOK.lock().unwrap();
    let (top, bottom) = (top.min(200), bottom.min(300));
    if (look.top, look.bottom) == (top, bottom) {
        return Ok(Value::Null);
    }
    (look.top, look.bottom) = (top, bottom);
    apply(&look)
}

/// Light or dark, for the frames of windows and for apps that ask.
pub fn set_dark(dark: bool) -> Answer<Value> {
    let scheme = if dark { "prefer-dark" } else { "prefer-light" };
    let _ = run("gsettings", &["set", "org.gnome.desktop.interface", "color-scheme", scheme], 5);
    let mut look = LOOK.lock().unwrap();
    if look.dark == dark {
        return Ok(Value::Null);
    }
    look.dark = dark;
    apply(&look)
}

/// Where the next document of Office opens, or wherever its program wants.
pub fn set_document_place(place: Option<Place>) -> Answer<Value> {
    let mut look = LOOK.lock().unwrap();
    if look.document == place {
        return Ok(Value::Null);
    }
    look.document = place;
    apply(&look)
}

/// Shortcuts, layouts, keys and extra buttons. keyboard.rs has checked them.
pub fn set_input(input: Written) -> Answer<()> {
    let mut look = LOOK.lock().unwrap();
    if look.input.as_ref() == Some(&input) {
        return Ok(());
    }
    look.input = Some(input);
    apply(&look).map(drop)
}

/// The same when the compositor has started with it.
pub fn know_input(input: Written) {
    LOOK.lock().unwrap().input = Some(input);
}

/// The zoom and the pointer. access.rs has checked them.
pub fn set_access(access: access::Written) -> Answer<Value> {
    let mut look = LOOK.lock().unwrap();
    if look.access.as_ref() == Some(&access) {
        return Ok(Value::Null);
    }
    look.access = Some(access);
    apply(&look)
}

pub fn know_access(access: access::Written) {
    LOOK.lock().unwrap().access = Some(access);
}

pub fn set_turned(turned: bool) -> Answer<Value> {
    let mut look = LOOK.lock().unwrap();
    if look.turned == turned {
        return Ok(Value::Null);
    }
    look.turned = turned;
    apply(&look)
}

/// Speed, direction and buttons of the mouse and the touchpad.
pub fn set_pointer(pointer: Pointer) -> Answer<Value> {
    let mut look = LOOK.lock().unwrap();
    if look.pointer.as_ref() == Some(&pointer) {
        return Ok(Value::Null);
    }
    look.pointer = Some(pointer);
    apply(&look)
}

/// Returns true when it was another one before.
pub fn set_main_display(display: Option<MainDisplay>) -> Answer<bool> {
    let good = |name: &str| name.len() <= 40 && name.bytes().all(|letter| letter.is_ascii_alphanumeric() || letter == b'-');
    if display.as_ref().is_some_and(|display| !good(&display.name)) {
        return Err("Unknown display".into());
    }
    let mut look = LOOK.lock().unwrap();
    if look.display == display {
        return Ok(false);
    }
    look.display = display;
    apply(&look).map(|_| true)
}

/* ---------- Keys ---------- */

fn socket() -> PathBuf {
    folder().join("keys")
}

/// The compositor starts "bridge --key <name>" for keys that work in every app.
pub fn send_key(name: &str) -> std::io::Result<()> {
    UnixDatagram::unbound()?.send_to(name.as_bytes(), socket()).map(drop)
}

/// Waits for these keys. The names only choose among what the shell offers for keys anyway.
pub fn listen_for_keys(on_key: impl Fn(&str)) -> std::io::Result<()> {
    let _ = fs::remove_file(socket());
    let keys = UnixDatagram::bind(socket())?;
    let mut bytes = [0; 64];
    loop {
        let size = keys.recv(&mut bytes)?;
        if let Ok(name) = std::str::from_utf8(&bytes[..size]) {
            on_key(name);
        }
    }
}

/* ---------- Pictures of the screen ---------- */

/// The name of the display that the page is on, when there are several.
pub fn main_display() -> Option<String> {
    LOOK.lock().unwrap().display.as_ref().map(|display| display.name.clone())
}

/// Where that display begins, in points of the whole desktop.
pub fn main_left() -> u32 {
    LOOK.lock().unwrap().display.as_ref().map_or(0, |display| display.left)
}

/// Takes a picture of the screen for the shell itself and returns its place in memory. Those for
/// the user are in capture.rs.
pub fn picture() -> Answer<Value> {
    static LAST: AtomicU32 = AtomicU32::new(0);
    let number = LAST.fetch_add(1, Ordering::Relaxed);
    let file = |number: u32| folder().join(format!("screen-{number}.png"));
    // Not compressed: it only stays in memory for a moment, and speed counts.
    let path = file(number).to_string_lossy().into_owned();
    let mut args = vec!["-t", "png", "-l", "0"];
    let display = LOOK.lock().unwrap().display.clone();
    if let Some(display) = &display {
        args.extend(["-o", &display.name]);
    }
    args.push(&path);
    run("grim", &args, 5)?;
    // The one before may still be on the screen.
    let _ = fs::remove_file(file(number.wrapping_sub(2)));
    Ok(path.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_marked_lines_change() {
        let look = Look { top: 28, bottom: 90, dark: true, display: None, pointer: None, input: None, document: None, access: None, turned: false };
        let text = "<a>\n  <margin top=\"1\" />\n  <theme>\n    <name>Universal-OS</name>\n    <name>Noto</name>\n";
        assert_eq!(
            settings(text, &look),
            "<a>\n  <margin top=\"28\" bottom=\"90\" left=\"0\" right=\"0\" />\n  <theme>\n    <name>Universal-OS-dark</name>\n    <name>Noto</name>\n"
        );
    }

    #[test]
    fn the_real_template_takes_every_change() {
        let template = include_str!("../../image/config/includes.chroot/etc/xdg/labwc/rc.xml");
        let mut look = Look { top: 28, bottom: 90, dark: false, display: None, pointer: None, input: None, document: None, access: None, turned: false };
        let plain = settings(template, &look);
        assert!(plain.contains(NO_DISPLAY) && plain.contains("<libinput />"));
        assert!(plain.contains("<layout>close,iconify,max:</layout>"));
        look.turned = true;
        assert!(settings(template, &look).contains("<layout>:max,iconify,close</layout>"));
        look.display = Some(MainDisplay { name: "HDMI-A-1".into(), has_neighbours: true, left: 1920 });
        look.pointer = Some(Pointer::default());
        let changed = settings(template, &look);
        assert!(!changed.contains(NO_DISPLAY));
        assert_eq!(changed.matches(r#"output="HDMI-A-1""#).count(), 3);
        assert_eq!(changed.matches("<libinput>").count(), 1);
        // The keys and the buttons of the image stay.
        for part in ["<mousebind ", "<windowRule "] {
            assert_eq!(changed.matches(part).count(), template.matches(part).count(), "{part}");
        }
        let placing = placing::keybinds();
        let is_placed = |text: &str| text.contains(&placing) && text.contains(&placing::zones());
        assert!(is_placed(&plain) && is_placed(&changed));
        let keys = placing.matches("<keybind ").count();
        assert_eq!(changed.matches("<keybind ").count(), template.matches("<keybind ").count() + keys);
        look.document = office_place::read(&[0, 28, 900, 600].map(Value::from)).unwrap();
        let placed = settings(template, &look);
        assert_eq!(placed.matches("<windowRule ").count(), template.matches("<windowRule ").count() + 4);
        assert!(placed.contains(r#"<action name="MoveTo" x="1920" y="28" />"#));
        look.document = None;

        let written = Written {
            keybinds: "    <keybind key=\"W-x\"><action name=\"None\" /></keybind>\n".into(),
            mousebinds: "      <mousebind button=\"Side\" action=\"Press\" />\n".into(),
            delay: 300, rate: 40, environment: String::new(),
        };
        look.input = Some(written);
        look.access = Some(access::Written { magnifier: "  <magnifier><width>640</width></magnifier>".into(), environment: String::new() });
        let changed = settings(template, &look);
        assert!(plain.contains("<width>-1</width>") && changed.contains("<width>640</width>") && !changed.contains("<width>-1</width>"));
        // The way out of a desktop that hangs, the power button, and those that only programs press.
        let kept = ["C-A-BackSpace", "XF86AudioPause", "XF86AudioStop", "XF86PowerOff", "XF86Launch9", "XF86Launch8", "XF86Launch7", "XF86Launch6", "XF86LaunchF", "W-x"];
        assert_eq!(changed.matches("<keybind ").count(), kept.len() + keys, "{changed}");
        for key in kept {
            assert!(changed.contains(&format!("key=\"{key}\"")), "{key}");
        }
        assert_eq!(changed.matches("<mousebind ").count(), template.matches("<mousebind ").count() + 1);
        assert!(changed.contains("<repeatDelay>300<") && changed.contains("<repeatRate>40<"));
        // One is for the overlay.
        assert_eq!(changed.matches("<context name=\"All\">").count(), 2);
        assert!(set_main_display(Some(MainDisplay { name: "a\" /><x".into(), has_neighbours: true, left: 0 })).is_err());
    }
}
