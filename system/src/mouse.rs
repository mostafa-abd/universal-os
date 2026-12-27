//! The buttons of a mouse, as the kernel tells about them, and the names that they have here. The
//! compositor knows eight buttons by name. A mouse can have many more, so those have a number, and
//! the warden listens to them. See buttons.rs there and keyboard.rs.

use std::fs;
use std::path::Path;

/// Left and right are not among the ones that can be chosen.
const LEFT: usize = 0x110;
/// The buttons that the compositor passes on by their names.
const NAMED: [(&str, u16); 5] = [("middle", 0x112), ("side", 0x113), ("extra", 0x114), ("forward", 0x115), ("back", 0x116)];
/// Every other button: the ones after "back", and at the end those without any meaning.
const NUMBERED: std::ops::RangeInclusive<u16> = 0x117..=0x13f;
const PLAIN: std::ops::RangeInclusive<u16> = 0x100..=0x10f;
/// The number of the first one that has only a number. Mice count from 1, where left is 1.
const FIRST: u16 = 8;

/// The name of a button that the compositor does not know, such as "button-9".
pub fn name_of(code: u16) -> Option<String> {
    let number = match code {
        code if NUMBERED.contains(&code) => code - NUMBERED.start() + FIRST,
        code if PLAIN.contains(&code) => code - PLAIN.start() + FIRST + NUMBERED.len() as u16,
        _ => return None,
    };
    Some(format!("button-{number}"))
}

/// Whether there can be a button with this name. Nothing but such names gets into any settings.
pub fn is_numbered(name: &str) -> bool {
    NUMBERED.chain(PLAIN).any(|code| name_of(code).as_deref() == Some(name))
}

/// The numbers in files such as capabilities/key: groups of 64 bits, the highest first.
pub fn has_bit(words: &str, bit: usize) -> bool {
    let word = words.split_whitespace().rev().nth(bit / 64).and_then(|word| u64::from_str_radix(word, 16).ok());
    word.is_some_and(|word| word >> (bit % 64) & 1 == 1)
}

/// What a device says about itself.
pub struct Device {
    pub keys: String,
    moves: String,
    places: String,
}

impl Device {
    /// `folder` is the one of a device below /sys/class/input.
    pub fn read(folder: &Path) -> Self {
        let read = |name: &str| fs::read_to_string(folder.join("capabilities").join(name)).unwrap_or_default();
        Device { keys: read("key"), moves: read("rel"), places: read("abs") }
    }

    /// It has a left button and a pointer that moves, or one that is put at a place, as in a virtual
    /// computer. What feels a finger or a pen is none.
    pub fn is_mouse(&self) -> bool {
        const TOUCHED: [usize; 3] = [0x140, 0x145, 0x14a];
        has_bit(&self.keys, LEFT)
            && (has_bit(&self.moves, 0) || has_bit(&self.places, 0))
            && !TOUCHED.iter().any(|part| has_bit(&self.keys, *part))
    }

    /// The buttons with a name. Many a mouse says that it has sixteen buttons and has three, so the
    /// ones with a number are only shown once they were pressed.
    pub fn buttons(&self) -> Vec<&'static str> {
        if !self.is_mouse() {
            return Vec::new();
        }
        let mut found: Vec<&str> = NAMED.iter().filter(|(_, code)| has_bit(&self.keys, *code as usize)).map(|(name, _)| *name).collect();
        if has_bit(&self.moves, 6) {
            found.extend(["tilt-left", "tilt-right"]);
        }
        found
    }

    /// Whether it could have a button with a number.
    pub fn has_more(&self) -> bool {
        self.is_mouse() && NUMBERED.chain(PLAIN).any(|code| has_bit(&self.keys, code as usize))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(keys: &str, moves: &str, places: &str) -> Device {
        Device { keys: keys.into(), moves: moves.into(), places: places.into() }
    }

    #[test]
    fn buttons_are_found_in_what_the_mouse_tells() {
        // A mouse with five buttons and a wheel that tilts, and one with three.
        assert_eq!(device("1f0000 0 0 0 0", "1943", "0").buttons(), ["middle", "side", "extra", "tilt-left", "tilt-right"]);
        assert_eq!(device("70000 0 0 0 0", "103", "0").buttons(), ["middle"]);
        // The mouse of a virtual computer says where the pointer is.
        assert_eq!(device("70000 0 0 0 0", "100", "3").buttons(), ["middle"]);
        // A keyboard, a touchpad and a tablet for drawing.
        assert!(device("1000000000007 ff9f207ac14057ff febeffdfffefffff fffffffffffffffe", "0", "0").buttons().is_empty());
        assert!(!device("e520 10000 0 0 0 0", "0", "260800000000003").is_mouse());
        assert!(!device("1c03 30000 0 0 0 0", "0", "100000f000003").is_mouse());
        assert!(has_bit("fffffffffffffffe", 16) && !has_bit("", 16));
    }

    #[test]
    fn every_other_button_has_a_number() {
        assert!(!device("1f0000 0 0 0 0", "1943", "0").has_more());
        assert!(device("ffff0000 0 0 0 0", "1943", "0").has_more());
        assert_eq!((name_of(0x117).as_deref(), name_of(0x11f).as_deref()), (Some("button-8"), Some("button-16")));
        assert_eq!((name_of(0x100).as_deref(), name_of(0x112), name_of(30)), (Some("button-49"), None, None));
        assert!(is_numbered("button-8") && is_numbered("button-64"));
        assert!(!["button-7", "button-65", "button-08", "button-", "button-9\"/>", "middle"].iter().any(|name| is_numbered(name)));
    }
}
