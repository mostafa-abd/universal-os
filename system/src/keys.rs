//! The keys that shortcuts can have, as the shell writes them, and their names for the compositor.
//! shell/src/data/keys.js has the same signs. What is not in these tables is refused, so no text
//! of the page can end up in the settings of the compositor.

pub const CONTROL: u8 = 1;
pub const OPTION: u8 = 2;
pub const SHIFT: u8 = 4;
pub const COMMAND: u8 = 8;
const HELD: [(char, u8); 4] = [('⌃', CONTROL), ('⌥', OPTION), ('⇧', SHIFT), ('⌘', COMMAND)];

/// A key by its place: the name in browsers, the name in XKB and the number in Linux.
pub struct Place {
    pub code: &'static str,
    pub name: &'static str,
    pub number: u32,
}

const fn at(code: &'static str, name: &'static str, number: u32) -> Place {
    Place { code, name, number }
}

pub const PLACES: &[Place] = &[
    at("Escape", "ESC", 1), at("Digit1", "AE01", 2), at("Digit2", "AE02", 3), at("Digit3", "AE03", 4),
    at("Digit4", "AE04", 5), at("Digit5", "AE05", 6), at("Digit6", "AE06", 7), at("Digit7", "AE07", 8),
    at("Digit8", "AE08", 9), at("Digit9", "AE09", 10), at("Digit0", "AE10", 11), at("Minus", "AE11", 12),
    at("Equal", "AE12", 13), at("Backspace", "BKSP", 14), at("Tab", "TAB", 15), at("KeyQ", "AD01", 16),
    at("KeyW", "AD02", 17), at("KeyE", "AD03", 18), at("KeyR", "AD04", 19), at("KeyT", "AD05", 20),
    at("KeyY", "AD06", 21), at("KeyU", "AD07", 22), at("KeyI", "AD08", 23), at("KeyO", "AD09", 24),
    at("KeyP", "AD10", 25), at("BracketLeft", "AD11", 26), at("BracketRight", "AD12", 27), at("Enter", "RTRN", 28),
    at("ControlLeft", "LCTL", 29), at("KeyA", "AC01", 30), at("KeyS", "AC02", 31), at("KeyD", "AC03", 32),
    at("KeyF", "AC04", 33), at("KeyG", "AC05", 34), at("KeyH", "AC06", 35), at("KeyJ", "AC07", 36),
    at("KeyK", "AC08", 37), at("KeyL", "AC09", 38), at("Semicolon", "AC10", 39), at("Quote", "AC11", 40),
    at("Backquote", "TLDE", 41), at("ShiftLeft", "LFSH", 42), at("Backslash", "BKSL", 43), at("KeyZ", "AB01", 44),
    at("KeyX", "AB02", 45), at("KeyC", "AB03", 46), at("KeyV", "AB04", 47), at("KeyB", "AB05", 48),
    at("KeyN", "AB06", 49), at("KeyM", "AB07", 50), at("Comma", "AB08", 51), at("Period", "AB09", 52),
    at("Slash", "AB10", 53), at("ShiftRight", "RTSH", 54), at("NumpadMultiply", "KPMU", 55), at("AltLeft", "LALT", 56),
    at("Space", "SPCE", 57), at("CapsLock", "CAPS", 58), at("F1", "FK01", 59), at("F2", "FK02", 60),
    at("F3", "FK03", 61), at("F4", "FK04", 62), at("F5", "FK05", 63), at("F6", "FK06", 64),
    at("F7", "FK07", 65), at("F8", "FK08", 66), at("F9", "FK09", 67), at("F10", "FK10", 68),
    at("NumLock", "NMLK", 69), at("ScrollLock", "SCLK", 70), at("Numpad7", "KP7", 71), at("Numpad8", "KP8", 72),
    at("Numpad9", "KP9", 73), at("NumpadSubtract", "KPSU", 74), at("Numpad4", "KP4", 75), at("Numpad5", "KP5", 76),
    at("Numpad6", "KP6", 77), at("NumpadAdd", "KPAD", 78), at("Numpad1", "KP1", 79), at("Numpad2", "KP2", 80),
    at("Numpad3", "KP3", 81), at("Numpad0", "KP0", 82), at("NumpadDecimal", "KPDL", 83), at("IntlBackslash", "LSGT", 86),
    at("F11", "FK11", 87), at("F12", "FK12", 88), at("NumpadEnter", "KPEN", 96), at("ControlRight", "RCTL", 97),
    at("NumpadDivide", "KPDV", 98), at("PrintScreen", "PRSC", 99), at("AltRight", "RALT", 100), at("Home", "HOME", 102),
    at("ArrowUp", "UP", 103), at("PageUp", "PGUP", 104), at("ArrowLeft", "LEFT", 105), at("ArrowRight", "RGHT", 106),
    at("End", "END", 107), at("ArrowDown", "DOWN", 108), at("PageDown", "PGDN", 109), at("Insert", "INS", 110),
    at("Delete", "DELE", 111), at("AudioVolumeMute", "MUTE", 113), at("AudioVolumeDown", "VOL-", 114),
    at("AudioVolumeUp", "VOL+", 115), at("Pause", "PAUS", 119), at("MetaLeft", "LWIN", 125), at("MetaRight", "RWIN", 126),
    at("ContextMenu", "COMP", 127), at("MediaTrackNext", "I171", 163), at("MediaPlayPause", "I172", 164),
    at("MediaTrackPrevious", "I173", 165), at("F13", "FK13", 183), at("F14", "FK14", 184), at("F15", "FK15", 185),
    at("F16", "FK16", 186), at("F17", "FK17", 187), at("BrightnessDown", "I232", 224), at("BrightnessUp", "I233", 225),
    // Browsers have no name for these, so they can be used and not chosen for something else.
    at("KeyLight", "I236", 228), at("KeyLightDown", "I237", 229), at("KeyLightUp", "I238", 230),
    at("BluetoothKey", "I245", 237), at("WiFiKey", "I246", 238), at("AirplaneKey", "I255", 247),
    // The keys of a keyboard that open an app.
    at("LaunchApp2", "I148", 140), at("LaunchApp1", "I152", 144), at("LaunchMail", "I163", 155),
    at("ComputerKey", "I165", 157), at("BrowserHome", "I180", 172), at("BrowserSearch", "I225", 217),
    at("MusicKey", "I234", 226),
];

pub fn place(code: &str) -> Option<&'static Place> {
    PLACES.iter().find(|place| place.code == code)
}

/// The sign in shortcuts, the name of what the key gives without Shift, and its place.
type Key = (&'static str, &'static str, &'static str);
const KEYS: &[Key] = &[
    ("A", "a", "KeyA"), ("B", "b", "KeyB"), ("C", "c", "KeyC"), ("D", "d", "KeyD"), ("E", "e", "KeyE"), ("F", "f", "KeyF"),
    ("G", "g", "KeyG"), ("H", "h", "KeyH"), ("I", "i", "KeyI"), ("J", "j", "KeyJ"), ("K", "k", "KeyK"), ("L", "l", "KeyL"),
    ("M", "m", "KeyM"), ("N", "n", "KeyN"), ("O", "o", "KeyO"), ("P", "p", "KeyP"), ("Q", "q", "KeyQ"), ("R", "r", "KeyR"),
    ("S", "s", "KeyS"), ("T", "t", "KeyT"), ("U", "u", "KeyU"), ("V", "v", "KeyV"), ("W", "w", "KeyW"), ("X", "x", "KeyX"),
    ("Y", "y", "KeyY"), ("Z", "z", "KeyZ"),
    ("0", "0", "Digit0"), ("1", "1", "Digit1"), ("2", "2", "Digit2"), ("3", "3", "Digit3"), ("4", "4", "Digit4"),
    ("5", "5", "Digit5"), ("6", "6", "Digit6"), ("7", "7", "Digit7"), ("8", "8", "Digit8"), ("9", "9", "Digit9"),
    ("F1", "F1", "F1"), ("F2", "F2", "F2"), ("F3", "F3", "F3"), ("F4", "F4", "F4"), ("F5", "F5", "F5"), ("F6", "F6", "F6"),
    ("F7", "F7", "F7"), ("F8", "F8", "F8"), ("F9", "F9", "F9"), ("F10", "F10", "F10"), ("F11", "F11", "F11"), ("F12", "F12", "F12"),
    // XKB has other names for these.
    ("F13", "XF86Tools", "F13"), ("F14", "XF86Launch5", "F14"), ("F15", "XF86Launch6", "F15"), ("F16", "XF86Launch7", "F16"),
    ("F17", "XF86Launch8", "F17"),
    (",", "comma", "Comma"), (".", "period", "Period"), ("/", "slash", "Slash"), ("\\", "backslash", "Backslash"),
    ("[", "bracketleft", "BracketLeft"), ("]", "bracketright", "BracketRight"), (";", "semicolon", "Semicolon"),
    ("'", "apostrophe", "Quote"), ("-", "minus", "Minus"), ("+", "equal", "Equal"), ("`", "grave", "Backquote"),
    ("↑", "Up", "ArrowUp"), ("↓", "Down", "ArrowDown"), ("←", "Left", "ArrowLeft"), ("→", "Right", "ArrowRight"),
    ("⌫", "BackSpace", "Backspace"), ("⌦", "Delete", "Delete"), ("↩", "Return", "Enter"), ("⇥", "Tab", "Tab"),
    ("Space", "space", "Space"), ("⎋", "Escape", "Escape"), ("↖", "Home", "Home"), ("↘", "End", "End"),
    ("⇞", "Prior", "PageUp"), ("⇟", "Next", "PageDown"), ("Insert", "Insert", "Insert"), ("Print", "Print", "PrintScreen"),
    ("ScrollLock", "Scroll_Lock", "ScrollLock"), ("Pause", "Pause", "Pause"), ("Menu", "Menu", "ContextMenu"),
    ("Num0", "KP_Insert", "Numpad0"), ("Num1", "KP_End", "Numpad1"), ("Num2", "KP_Down", "Numpad2"), ("Num3", "KP_Next", "Numpad3"),
    ("Num4", "KP_Left", "Numpad4"), ("Num5", "KP_Begin", "Numpad5"), ("Num6", "KP_Right", "Numpad6"), ("Num7", "KP_Home", "Numpad7"),
    ("Num8", "KP_Up", "Numpad8"), ("Num9", "KP_Prior", "Numpad9"), ("Num.", "KP_Delete", "NumpadDecimal"),
    ("Num/", "KP_Divide", "NumpadDivide"), ("Num*", "KP_Multiply", "NumpadMultiply"), ("Num-", "KP_Subtract", "NumpadSubtract"),
    ("Num+", "KP_Add", "NumpadAdd"), ("NumEnter", "KP_Enter", "NumpadEnter"),
    ("VolumeUp", "XF86AudioRaiseVolume", "AudioVolumeUp"), ("VolumeDown", "XF86AudioLowerVolume", "AudioVolumeDown"),
    ("Mute", "XF86AudioMute", "AudioVolumeMute"), ("BrightnessUp", "XF86MonBrightnessUp", "BrightnessUp"),
    ("BrightnessDown", "XF86MonBrightnessDown", "BrightnessDown"), ("Play", "XF86AudioPlay", "MediaPlayPause"),
    ("NextTrack", "XF86AudioNext", "MediaTrackNext"), ("LastTrack", "XF86AudioPrev", "MediaTrackPrevious"),
    ("BluetoothKey", "XF86Bluetooth", "BluetoothKey"), ("WiFiKey", "XF86WLAN", "WiFiKey"),
    ("AirplaneKey", "XF86RFKill", "AirplaneKey"), ("KeyLight", "XF86KbdLightOnOff", "KeyLight"),
    ("KeyLightUp", "XF86KbdBrightnessUp", "KeyLightUp"), ("KeyLightDown", "XF86KbdBrightnessDown", "KeyLightDown"),
    ("CalculatorKey", "XF86Calculator", "LaunchApp2"), ("FilesKey", "XF86Explorer", "LaunchApp1"), ("MailKey", "XF86Mail", "LaunchMail"),
    ("ComputerKey", "XF86MyComputer", "ComputerKey"), ("HomeKey", "XF86HomePage", "BrowserHome"), ("SearchKey", "XF86Search", "BrowserSearch"),
    ("MusicKey", "XF86AudioMedia", "MusicKey"),
];

/// The number of the key that gives this without Shift, on an English keyboard.
pub fn number_of(name: &str) -> Option<u32> {
    KEYS.iter().find(|(_, other, _)| *other == name).and_then(|(.., code)| place(code)).map(|place| place.number)
}

/// The numbers above the letters give other signs without Shift on a French keyboard.
const FRENCH: [&str; 10] =
    ["agrave", "ampersand", "eacute", "quotedbl", "apostrophe", "parenleft", "minus", "egrave", "underscore", "ccedilla"];
/// The key of one sign works without another one held, because nobody types with it.
const FREE: [&str; 26] = [
    "Print", "ScrollLock", "Pause", "Menu", "VolumeUp", "VolumeDown", "Mute", "BrightnessUp", "BrightnessDown", "Play",
    "NextTrack", "LastTrack", "BluetoothKey", "WiFiKey", "AirplaneKey",
    "KeyLight", "KeyLightUp", "KeyLightDown", "",
    "CalculatorKey", "FilesKey", "MailKey", "ComputerKey", "HomeKey", "SearchKey", "MusicKey",
];

/// What the keys beside the space bar and Ctrl are for the apps.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Style {
    /// As printed. ⌃ is Ctrl.
    #[default]
    Windows,
    /// ⌘ is Ctrl for the apps. On a PC it is the key Alt, next to the space bar.
    Mac,
    /// The same on a keyboard of Apple, where that key is ⌘ itself.
    Apple,
}

/// Keys that are pressed together, such as ⇧⌘3. Without a key it is only what is held, as in ⌥⇧.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Chord {
    pub held: u8,
    key: Option<&'static Key>,
}

impl Chord {
    /// Only the signs of the tables, in the order ⌃⌥⇧⌘ and each once.
    pub fn read(text: &str) -> Option<Self> {
        let (mut held, mut rest) = (0, text);
        for (sign, bit) in HELD {
            if let Some(more) = rest.strip_prefix(sign) {
                held |= bit;
                rest = more;
            }
        }
        let key = if rest.is_empty() { None } else { Some(KEYS.iter().find(|(sign, ..)| *sign == rest)?) };
        (key.is_some() || held != 0).then_some(Chord { held, key })
    }

    pub fn has_key(&self) -> bool {
        self.key.is_some()
    }

    pub fn sign(&self) -> &'static str {
        self.key.map_or("", |(sign, ..)| sign)
    }

    /// Keys that would take typing away, or the ways out of a desktop that hangs, are no shortcut.
    pub fn is_allowed(&self) -> bool {
        let Some((sign, ..)) = self.key else { return self.held == COMMAND };
        let is_function = sign.len() > 1 && sign.starts_with('F');
        if self.held == CONTROL | OPTION && (*sign == "⌫" || (is_function && !["F13", "F14", "F15", "F16", "F17"].contains(sign))) {
            return false;
        }
        self.held & (CONTROL | OPTION | COMMAND) != 0 || is_function || FREE.contains(sign)
    }

    /// The same for the compositor, such as "W-S-3". `french` adds the other names of the numbers.
    pub fn names(&self, style: Style, french: bool) -> Vec<String> {
        let letters = [(CONTROL, 'C'), (OPTION, 'A'), (COMMAND, 'W'), (SHIFT, 'S')];
        let held = self.real(style);
        let head: String = letters.iter().filter(|(bit, _)| held & bit != 0).flat_map(|(_, letter)| [*letter, '-']).collect();
        let Some((sign, name, _)) = self.key else { return Vec::new() };
        let mut names = vec![format!("{head}{name}")];
        if let Some(digit) = sign.parse::<usize>().ok().filter(|_| french) {
            names.push(format!("{head}{}", FRENCH[digit]));
        }
        names
    }

    /// What is held for the apps and the compositor.
    fn real(&self, style: Style) -> u8 {
        if style == Style::Windows {
            return self.held;
        }
        let swapped = [(CONTROL, COMMAND), (COMMAND, CONTROL)].iter().filter(|(bit, _)| self.held & bit != 0);
        swapped.fold(self.held & (OPTION | SHIFT), |held, (_, other)| held | other)
    }

    /// What is held, and the number of the key in Linux.
    pub fn press(&self, style: Style) -> Option<(u8, u32)> {
        Some((self.real(style), place(self.key?.2)?.number))
    }

    /// The option of XKB that changes the layout with these keys.
    pub fn switch(&self, style: Style) -> Option<&'static str> {
        const BOTH: u8 = OPTION | SHIFT;
        match (self.real(style), self.sign()) {
            (BOTH, "") => Some("grp:alt_shift_toggle"),
            (held, "") if held == CONTROL | SHIFT => Some("grp:ctrl_shift_toggle"),
            (held, "") if held == CONTROL | OPTION => Some("grp:ctrl_alt_toggle"),
            (CONTROL, "Space") => Some("grp:ctrl_space_toggle"),
            (OPTION, "Space") => Some("grp:alt_space_toggle"),
            (COMMAND, "Space") => Some("grp:win_space_toggle"),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(keys: &str, style: Style) -> String {
        Chord::read(keys).unwrap().names(style, false).join(" ")
    }

    #[test]
    fn keys_get_the_names_of_the_compositor() {
        assert_eq!(name("⇧⌘3", Style::Windows), "W-S-3");
        assert_eq!(name("⌃⌥⇧⌘T", Style::Windows), "C-A-W-S-t");
        assert_eq!(name("⌥⇥", Style::Windows), "A-Tab");
        assert_eq!(name("Print", Style::Windows), "Print");
        assert_eq!(name("⌘Space", Style::Mac), "C-space");
        assert_eq!(name("⌃⌥←", Style::Apple), "A-W-Left");
        assert_eq!(Chord::read("⇧⌘3").unwrap().names(Style::Windows, true), ["W-S-3", "W-S-quotedbl"]);
    }

    #[test]
    fn nothing_but_known_keys_is_read() {
        for text in ["", "⌘\"/><x", "⌘⌃A", "⌘⌘A", "a", "⌘a", "⌘F99", "W-a", "⌘ A", "⌘A ", "⌘&amp;", "⌘\n"] {
            assert!(Chord::read(text).is_none(), "{text}");
        }
    }

    #[test]
    fn nobody_can_lock_themselves_out() {
        for keys in ["A", "⇧A", "Space", "↩", "⌃⌥⌫", "⌃⌥F1", "⌃⌥F12", "⌥⇧", "⇧⇥", "Num5"] {
            assert!(!Chord::read(keys).unwrap().is_allowed(), "{keys}");
        }
        for keys in ["⌘", "F5", "⇧F5", "Print", "⌃A", "⌃⌥T", "⌥F4", "VolumeUp", "CalculatorKey", "MailKey", "⌃⌥⇧F1", "⌘⌫"] {
            assert!(Chord::read(keys).unwrap().is_allowed(), "{keys}");
        }
    }

    #[test]
    fn every_key_has_a_place_and_no_name_can_break_the_settings() {
        for (sign, name, code) in KEYS {
            assert!(place(code).is_some(), "{sign}");
            assert!(name.bytes().all(|letter| letter.is_ascii_alphanumeric() || letter == b'_'), "{name}");
        }
        assert_eq!(Chord::read("⌘C").unwrap().press(Style::Mac), Some((CONTROL, 46)));
        assert_eq!(Chord::read("⌃⇞").unwrap().press(Style::Windows), Some((CONTROL, 104)));
    }

    #[test]
    fn some_keys_change_the_layout_without_the_bridge() {
        let option = |keys: &str, style| Chord::read(keys).unwrap().switch(style);
        assert_eq!(option("⌥⇧", Style::Windows), Some("grp:alt_shift_toggle"));
        assert_eq!(option("⌘Space", Style::Mac), Some("grp:ctrl_space_toggle"));
        assert_eq!(option("⌃⌥T", Style::Windows), None);
    }
}
