//! What a key means. The compositor sends the keyboard layouts as a text, always written by
//! libxkbcommon in the same form, so this reads that form and not all that people may write.
//!
//! A password has only the signs of ASCII (see the installer), so all other letters are one kind
//! here: they are typed and shown as a dot, and the password is then not right.

use std::borrow::Cow;
use std::collections::HashMap;

pub const LOCK: u32 = 1 << 1;
pub const CONTROL: u32 = 1 << 2;
pub const ALT: u32 = 1 << 3;
const SUPER: u32 = 1 << 6;
const REAL: [&str; 8] = ["Shift", "Lock", "Control", "Mod1", "Mod2", "Mod3", "Mod4", "Mod5"];
/// Used where the text does not say which key makes them.
const USUAL: [(&str, u32); 5] = [("Alt", ALT), ("NumLock", 1 << 4), ("LevelFive", 1 << 5), ("Super", SUPER), ("LevelThree", 1 << 7)];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Sign {
    Letter(u8),
    /// A letter that no password has.
    Foreign,
    /// Waits for the next letter. Before a space it is this sign itself.
    Dead(Option<u8>),
    Enter,
    Backspace,
    Escape,
    /// Shift, arrows and all else that writes nothing.
    Nothing,
}

/* ---------- Words of the text ---------- */

#[derive(Clone, Copy, Debug, PartialEq)]
enum Token<'a> {
    Word(&'a str),
    Text(&'a str),
    Key(&'a str),
    Mark(u8),
}

use Token::{Key as KeyName, Mark, Text, Word};

fn tokens(text: &str) -> Vec<Token<'_>> {
    let bytes = text.as_bytes();
    let mut found = Vec::new();
    let mut at = 0;
    let until = |from: usize, end: u8| bytes[from..].iter().position(|byte| *byte == end).map_or(bytes.len(), |length| from + length);
    while at < bytes.len() {
        let byte = bytes[at];
        let is_word = |byte: &u8| byte.is_ascii_alphanumeric() || *byte == b'_';
        match byte {
            b'"' | b'<' => {
                let end = until(at + 1, if byte == b'"' { b'"' } else { b'>' });
                let part = text.get(at + 1..end).unwrap_or_default();
                found.push(if byte == b'"' { Text(part) } else { KeyName(part) });
                at = end;
            }
            b'/' if bytes.get(at + 1) == Some(&b'/') => at = until(at, b'\n'),
            _ if is_word(&byte) => {
                let length = bytes[at..].iter().take_while(|byte| is_word(byte)).count();
                found.push(Word(&text[at..at + length]));
                at += length - 1;
            }
            _ if byte.is_ascii_punctuation() => found.push(Mark(byte)),
            _ => {}
        }
        at += 1;
    }
    found
}

/// Cuts at a sign, but not inside of brackets.
fn split<'a, 'b>(tokens: &'b [Token<'a>], sign: u8) -> Vec<&'b [Token<'a>]> {
    let mut depth = 0;
    let mut start = 0;
    let mut parts = Vec::new();
    for (at, token) in tokens.iter().enumerate() {
        match token {
            Mark(b'{' | b'[' | b'(') => depth += 1,
            Mark(b'}' | b']' | b')') => depth -= 1,
            Mark(mark) if *mark == sign && depth == 0 => {
                parts.push(&tokens[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(&tokens[start..]);
    parts.retain(|part| !part.is_empty());
    parts
}

/// What stands between the first bracket of this kind and the last one.
fn inside<'a, 'b>(tokens: &'b [Token<'a>], open: u8, close: u8) -> &'b [Token<'a>] {
    let start = tokens.iter().position(|token| *token == Mark(open));
    let end = tokens.iter().rposition(|token| *token == Mark(close));
    match (start, end) {
        (Some(start), Some(end)) if start < end => &tokens[start + 1..end],
        _ => &[],
    }
}

/* ---------- Names of signs ---------- */

const NAMES: [(&str, u8); 37] = [
    ("space", b' '), ("exclam", b'!'), ("quotedbl", b'"'), ("numbersign", b'#'), ("dollar", b'$'), ("percent", b'%'),
    ("ampersand", b'&'), ("apostrophe", b'\''), ("quoteright", b'\''), ("parenleft", b'('), ("parenright", b')'),
    ("asterisk", b'*'), ("plus", b'+'), ("comma", b','), ("minus", b'-'), ("period", b'.'), ("slash", b'/'), ("colon", b':'),
    ("semicolon", b';'), ("less", b'<'), ("equal", b'='), ("greater", b'>'), ("question", b'?'), ("at", b'@'),
    ("bracketleft", b'['), ("backslash", b'\\'), ("bracketright", b']'), ("asciicircum", b'^'), ("underscore", b'_'),
    ("grave", b'`'), ("quoteleft", b'`'), ("braceleft", b'{'), ("bar", b'|'), ("braceright", b'}'), ("asciitilde", b'~'),
    ("KP_Space", b' '), ("KP_Equal", b'='),
];
const PAD: [(&str, u8); 6] =
    [("Multiply", b'*'), ("Add", b'+'), ("Separator", b','), ("Subtract", b'-'), ("Decimal", b'.'), ("Divide", b'/')];
const DEAD: [(&str, u8); 7] = [
    ("grave", b'`'), ("acute", b'\''), ("circumflex", b'^'), ("tilde", b'~'), ("perispomeni", b'~'), ("diaeresis", b'"'),
    ("apostrophe", b'\''),
];
/// Keys that write nothing. Where a name ends with "_", all that begin with it are meant. Those of
/// braille are pressed by the desktop itself, see placing.rs, and no keyboard has them.
const SILENT: [&str; 65] = [
    "braille_",
    "NoSymbol", "VoidSymbol", "Shift_", "Control_", "Alt_", "Meta_", "Super_", "Hyper_", "Caps_Lock", "Shift_Lock", "Num_Lock",
    "Scroll_Lock", "Mode_switch", "Multi_key", "ISO_", "KP_", "Pointer_", "Tab", "Linefeed", "Clear", "Pause", "Sys_Req",
    "Delete", "Home", "Left", "Up", "Right", "Down", "Prior", "Page_Up", "Next", "Page_Down", "End", "Begin", "Select", "Print",
    "Execute", "Insert", "Undo", "Redo", "Menu", "Find", "Cancel", "Help", "Break", "script_switch", "Codeinput",
    "SingleCandidate", "MultipleCandidate", "PreviousCandidate", "Kanji", "Muhenkan", "Henkan_Mode", "Henkan", "Romaji",
    "Hiragana", "Katakana", "Hiragana_Katakana", "Zenkaku", "Hankaku", "Zenkaku_Hankaku", "Eisu_toggle", "Hangul", "Hangul_",
];

/// Newer versions of libxkbcommon write numbers instead of names. These are the ones that matter.
const NUMBERS: [(u32, &str); 37] = [
    (0, "NoSymbol"), (0xfe34, "ISO_Enter"), (0xff08, "BackSpace"), (0xff0d, "Return"), (0xff1b, "Escape"), (0xff8d, "KP_Enter"),
    (0xfe50, "dead_grave"), (0xfe51, "dead_acute"), (0xfe52, "dead_circumflex"), (0xfe53, "dead_tilde"),
    (0xfe57, "dead_diaeresis"), (0xff80, "KP_Space"), (0xffbd, "KP_Equal"), (0xffaa, "KP_Multiply"), (0xffab, "KP_Add"),
    (0xffac, "KP_Separator"), (0xffad, "KP_Subtract"), (0xffae, "KP_Decimal"), (0xffaf, "KP_Divide"),
    (0xfe03, "ISO_Level3_Shift"), (0xfe04, "ISO_Level3_Latch"), (0xfe05, "ISO_Level3_Lock"), (0xfe11, "ISO_Level5_Shift"),
    (0xfe12, "ISO_Level5_Latch"), (0xfe13, "ISO_Level5_Lock"), (0xff7f, "Num_Lock"), (0xff7e, "Mode_switch"),
    (0xff14, "Scroll_Lock"), (0xffe9, "Alt_L"), (0xffea, "Alt_R"), (0xffe7, "Meta_L"), (0xffe8, "Meta_R"), (0xffeb, "Super_L"),
    (0xffec, "Super_R"), (0xffed, "Hyper_L"), (0xffee, "Hyper_R"), (0xffff, "Delete"),
];

/// The name of a sign that may be written as a number.
fn name_of(word: &str) -> Cow<'_, str> {
    let Some(number) = word.strip_prefix("0x").and_then(|digits| u32::from_str_radix(digits, 16).ok()) else { return word.into() };
    if let Some((_, name)) = NUMBERS.iter().find(|(other, _)| *other == number) {
        return (*name).into();
    }
    match number {
        0x20..=0xff => format!("U{number:04X}").into(),
        0x100_0100..=0x110_ffff => format!("U{:04X}", number - 0x100_0000).into(),
        0xffb0..=0xffb9 => format!("KP_{}", number - 0xffb0).into(),
        0xfe50..=0xfe93 => "dead_other".into(),
        // Keys that write nothing have the highest numbers.
        0xfe00.. => "VoidSymbol".into(),
        _ => "foreign".into(),
    }
}

fn find(list: &[(&str, u8)], name: &str) -> Option<u8> {
    list.iter().find(|(other, _)| *other == name).map(|(_, sign)| *sign)
}

/// The number behind names such as "U20AC".
fn unicode(name: &str) -> Option<char> {
    let digits = name.strip_prefix('U').filter(|digits| digits.len() >= 4)?;
    char::from_u32(u32::from_str_radix(digits, 16).ok()?)
}

fn sign_of(name: &str) -> Sign {
    if let &[letter] = name.as_bytes() {
        return Sign::Letter(letter);
    }
    if let Some(letter) = find(&NAMES, name) {
        return Sign::Letter(letter);
    }
    if let Some(letter) = unicode(name) {
        if ('\u{2800}'..='\u{28ff}').contains(&letter) {
            return Sign::Nothing;
        }
        return if (' '..='~').contains(&letter) { Sign::Letter(letter as u8) } else { Sign::Foreign };
    }
    if let Some(accent) = name.strip_prefix("dead_") {
        return Sign::Dead(find(&DEAD, accent));
    }
    match name {
        "Return" | "KP_Enter" | "ISO_Enter" => return Sign::Enter,
        "BackSpace" => return Sign::Backspace,
        "Escape" => return Sign::Escape,
        _ => {}
    }
    if let Some(part) = name.strip_prefix("KP_") {
        if let &[digit @ b'0'..=b'9'] = part.as_bytes() {
            return Sign::Letter(digit);
        }
        if let Some(letter) = find(&PAD, part) {
            return Sign::Letter(letter);
        }
    }
    let is_function = |name: &str| name.len() < 4 && name[1..].bytes().all(|digit| digit.is_ascii_digit());
    let is_silent = |silent: &&str| if silent.ends_with('_') { name.starts_with(*silent) } else { name == *silent };
    if name.starts_with("XF86") || name.starts_with("Sun") || (name.starts_with(['F', 'L', 'R']) && is_function(name)) || SILENT.iter().any(|silent| is_silent(&silent)) {
        return Sign::Nothing;
    }
    Sign::Foreign
}

/// Whether a name means a small letter or a capital one, such as "adiaeresis" and "Cyrillic_A".
fn case(name: &str) -> (bool, bool) {
    if let Some(letter) = unicode(name) {
        return (letter.is_lowercase(), letter.is_uppercase());
    }
    let is_letter = matches!(sign_of(name), Sign::Foreign) || (name.len() == 1 && name.as_bytes()[0].is_ascii_alphabetic());
    let letter = name.split_once('_').map_or(name, |(_, letter)| letter);
    let first = letter.chars().next().filter(|_| is_letter);
    (first.is_some_and(|first| first.is_ascii_lowercase()), first.is_some_and(|first| first.is_ascii_uppercase()))
}

/// The rule for keys whose type is not in the text.
fn usual_type(names: &[Cow<str>]) -> &'static str {
    let is_pair = |at: usize| names.len() > at + 1 && case(&names[at]).0 && case(&names[at + 1]).1;
    let is_pad = names.iter().take(2).any(|name| name.starts_with("KP_"));
    match names.len() {
        0 | 1 => "ONE_LEVEL",
        2 if is_pair(0) => "ALPHABETIC",
        2 if is_pad => "KEYPAD",
        2 => "TWO_LEVEL",
        _ if is_pair(0) && is_pair(2) => "FOUR_LEVEL_ALPHABETIC",
        _ if is_pair(0) => "FOUR_LEVEL_SEMIALPHABETIC",
        _ if is_pad => "FOUR_LEVEL_KEYPAD",
        _ => "FOUR_LEVEL",
    }
}

/* ---------- The keymap ---------- */

/// Which modifiers choose which level of a key.
#[derive(Default)]
struct Type {
    mods: u32,
    levels: Vec<(u32, usize)>,
}

struct Group {
    kind: usize,
    signs: Vec<Sign>,
}

#[derive(Default)]
pub struct Keymap {
    types: Vec<Type>,
    keys: HashMap<u32, Vec<Group>>,
    /// The names of the layouts, such as "English (US)".
    pub names: Vec<String>,
}

/// Which modifier a key makes, by the name of its sign.
fn virtual_name(sign: &str) -> Option<&'static str> {
    Some(match sign {
        "ISO_Level3_Shift" | "ISO_Level3_Latch" | "ISO_Level3_Lock" => "LevelThree",
        "ISO_Level5_Shift" | "ISO_Level5_Latch" | "ISO_Level5_Lock" => "LevelFive",
        "Num_Lock" => "NumLock",
        "Alt_L" | "Alt_R" => "Alt",
        "Meta_L" | "Meta_R" => "Meta",
        "Super_L" | "Super_R" => "Super",
        "Hyper_L" | "Hyper_R" => "Hyper",
        "Scroll_Lock" => "ScrollLock",
        "Mode_switch" => "AltGr",
        _ => return None,
    })
}

/// The bits of "Shift+LevelThree". Nothing for a modifier that no key makes.
fn bits(tokens: &[Token], made: &HashMap<&str, u32>) -> Option<u32> {
    let mut all = 0;
    let mut is_known = true;
    for token in tokens {
        let Word(name) = token else { continue };
        let real = REAL.iter().position(|real| real == name).map(|at| 1 << at);
        let bits = real.or_else(|| made.get(name).copied()).unwrap_or(0);
        is_known &= bits != 0 || name.eq_ignore_ascii_case("none");
        all |= bits;
    }
    is_known.then_some(all)
}

fn number(token: Option<&Token>) -> Option<usize> {
    let Some(Word(word)) = token else { return None };
    word.trim_start_matches("Level").trim_start_matches("Group").parse().ok()
}

/// The names of the signs of a key, layout by layout, and the names of the types.
#[derive(Default)]
struct KeyText<'a> {
    groups: Vec<Vec<Cow<'a, str>>>,
    kind: Option<&'a str>,
    kinds: Vec<(usize, &'a str)>,
}

fn read_key<'a>(body: &[Token<'a>]) -> KeyText<'a> {
    let mut key = KeyText::default();
    // A level with several signs at once is in brackets of its own, and no password has one.
    let signs = |list: &[Token<'a>]| {
        let name = |level: &&[Token<'a>]| if let [Word(name)] = level { name_of(name) } else { "several".into() };
        split(list, b',').iter().map(name).collect::<Vec<_>>()
    };
    for part in split(body, b',') {
        match part {
            [Mark(b'['), list @ .., Mark(b']')] => key.groups.push(signs(list)),
            [Word("symbols"), Mark(b'['), group, Mark(b']'), Mark(b'='), Mark(b'['), list @ .., Mark(b']')] => {
                let at = number(Some(group)).unwrap_or(1).clamp(1, 32);
                key.groups.resize(key.groups.len().max(at), Vec::new());
                key.groups[at - 1] = signs(list);
            }
            [Word("type"), Mark(b'='), Text(name)] => key.kind = Some(name),
            [Word("type"), Mark(b'['), group, Mark(b']'), Mark(b'='), Text(name)] => {
                key.kinds.extend(number(Some(group)).map(|group| (group, *name)));
            }
            _ => {}
        }
    }
    key
}

impl Keymap {
    pub fn read(text: &str) -> Self {
        let tokens = tokens(text);
        let sections = split(inside(&tokens, b'{', b'}'), b';');
        let section = |name: &str| {
            let found = sections.iter().find(|section| section.first() == Some(&Word(name)));
            found.map(|section| split(inside(section, b'{', b'}'), b';')).unwrap_or_default()
        };

        let mut codes: HashMap<&str, u32> = HashMap::new();
        for line in section("xkb_keycodes") {
            if let [KeyName(name), Mark(b'='), Word(code)] = line {
                codes.extend(code.parse().ok().map(|code| (*name, code)));
            }
        }

        let mut names = Vec::new();
        let mut keys: Vec<(u32, KeyText)> = Vec::new();
        let mut made: HashMap<&str, u32> = HashMap::new();
        let symbols = section("xkb_symbols");
        for line in &symbols {
            match line {
                [Word("name"), Mark(b'['), _, Mark(b']'), Mark(b'='), Text(name)] => names.push((*name).to_owned()),
                [Word("key"), KeyName(name), body @ ..] => {
                    keys.extend(codes.get(name).map(|code| (*code, read_key(inside(body, b'{', b'}')))));
                }
                _ => {}
            }
        }
        for line in &symbols {
            let [Word("modifier_map"), Word(real), body @ ..] = line else { continue };
            let Some(bit) = REAL.iter().position(|name| name == real).map(|at| 1 << at) else { continue };
            for token in body {
                let KeyName(name) = token else { continue };
                let Some((_, key)) = codes.get(name).and_then(|code| keys.iter().find(|(other, _)| other == code)) else { continue };
                let first = key.groups.first().and_then(|group| group.first()).and_then(|sign| virtual_name(sign));
                for name in key.groups.iter().flatten().filter_map(|sign| virtual_name(sign)) {
                    // These two count only when the key means nothing else.
                    if first == Some(name) || !name.starts_with("Level") {
                        *made.entry(name).or_default() |= bit;
                    }
                }
            }
        }
        for (name, bit) in USUAL {
            made.entry(name).or_insert(bit);
        }

        let mut types = vec![Type::default()];
        let mut type_names = HashMap::from([("ONE_LEVEL", 0)]);
        for line in section("xkb_types") {
            let [Word("type"), Text(name), body @ ..] = line else { continue };
            let mut kind = Type::default();
            for line in split(inside(body, b'{', b'}'), b';') {
                match line {
                    [Word("modifiers"), Mark(b'='), mods @ ..] => {
                        // A modifier that no key makes does not hide the others.
                        kind.mods = mods.iter().filter_map(|word| bits(&[*word], &made)).fold(0, |all, bit| all | bit);
                    }
                    [Word("map"), Mark(b'['), mods @ .., Mark(b']'), Mark(b'='), level] => {
                        kind.levels.extend(bits(mods, &made).zip(number(Some(level))).map(|(mods, level)| (mods, level.max(1) - 1)));
                    }
                    _ => {}
                }
            }
            type_names.insert(*name, types.len());
            types.push(kind);
        }

        let find_group = |key: &KeyText, at: usize, signs: &Vec<Cow<str>>| {
            let own = key.kinds.iter().find(|(group, _)| *group == at + 1).map(|(_, name)| *name);
            let name = own.or(key.kind).unwrap_or_else(|| usual_type(signs));
            Group {
                kind: type_names.get(name).copied().unwrap_or(0),
                signs: signs.iter().map(|sign| sign_of(sign)).collect(),
            }
        };
        let keys = keys
            .iter()
            .map(|(code, key)| (*code, key.groups.iter().enumerate().map(|(at, signs)| find_group(key, at, signs)).collect()))
            .collect();
        Keymap { types, keys, names }
    }

    /// Whether most of the keys in the three rows of letters write English ones.
    fn has_english(&self, layout: usize) -> bool {
        let signs = (16..=25).chain(30..=38).chain(44..=50).map(|key| self.sign(key, 0, layout));
        let (all, english) = signs.filter(|sign| *sign != Sign::Nothing).fold((0, 0), |(all, english), sign| {
            (all + 1, english + i32::from(matches!(sign, Sign::Letter(letter) if letter.is_ascii_alphabetic())))
        });
        english * 2 > all
    }

    /// The layout for a password: the one that is on, or the first with English letters when that one has
    /// none, because no password has others.
    pub fn english(&self, layout: usize) -> usize {
        if self.has_english(layout) { layout } else { (0..self.names.len()).find(|at| self.has_english(*at)).unwrap_or(layout) }
    }

    /// The name of the layout that writes the password, when there is another one with English letters.
    pub fn name_for_password(&self, layout: usize) -> &str {
        let count = (0..self.names.len()).filter(|at| self.has_english(*at)).count();
        if count > 1 { &self.names[self.english(layout % self.names.len())] } else { "" }
    }

    /// `code` is the number of the kernel. `mods` are all modifiers that count now.
    pub fn sign(&self, code: u32, mods: u32, layout: usize) -> Sign {
        let Some(groups) = self.keys.get(&(code + 8)).filter(|groups| !groups.is_empty()) else { return Sign::Nothing };
        let group = &groups[layout % groups.len()];
        let kind = &self.types[group.kind];
        let level = kind.levels.iter().find(|(other, _)| *other == mods & kind.mods).map_or(0, |(_, level)| *level);
        let sign = group.signs.get(level).copied().unwrap_or(Sign::Nothing);
        match sign {
            Sign::Letter(letter) if mods & LOCK != 0 && kind.mods & LOCK == 0 => Sign::Letter(letter.to_ascii_uppercase()),
            _ => sign,
        }
    }
}

/// Whether the keys mean a shortcut and not a letter. AltGr is another modifier.
pub fn is_shortcut(mods: u32) -> bool {
    mods & (CONTROL | ALT | SUPER) != 0
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = include_str!("keymap-sample.txt");
    const SHIFT: u32 = 1;
    const ALT_GR: u32 = 1 << 7;
    const NUM: u32 = 1 << 4;

    #[test]
    fn letters_follow_shift_caps_lock_and_the_layout() {
        let map = Keymap::read(SAMPLE);
        assert_eq!(map.names, ["English (US)", "Arabic", "German"]);
        // The key right of Tab.
        assert_eq!(map.sign(16, 0, 0), Sign::Letter(b'q'));
        assert_eq!(map.sign(16, SHIFT, 0), Sign::Letter(b'Q'));
        assert_eq!(map.sign(16, LOCK, 0), Sign::Letter(b'Q'));
        assert_eq!(map.sign(16, LOCK | SHIFT, 0), Sign::Letter(b'q'));
        assert_eq!(map.sign(16, 0, 1), Sign::Foreign);
        assert_eq!(map.sign(16, ALT_GR, 2), Sign::Letter(b'@'));
        // Caps Lock does not change a number.
        assert_eq!((map.sign(2, LOCK, 0), map.sign(2, SHIFT, 0)), (Sign::Letter(b'1'), Sign::Letter(b'!')));
        // The third layout has "y" where others have "z".
        assert_eq!((map.sign(21, 0, 0), map.sign(21, 0, 2)), (Sign::Letter(b'y'), Sign::Letter(b'z')));
        assert_eq!(map.sign(41, 0, 2), Sign::Dead(Some(b'^')));
    }

    #[test]
    fn other_keys_do_what_they_say() {
        let map = Keymap::read(SAMPLE);
        for layout in 0..3 {
            assert_eq!(map.sign(28, 0, layout), Sign::Enter);
            assert_eq!(map.sign(14, 0, layout), Sign::Backspace);
            assert_eq!(map.sign(1, 0, layout), Sign::Escape);
            assert_eq!(map.sign(42, 0, layout), Sign::Nothing);
            assert_eq!(map.sign(57, 0, layout), Sign::Letter(b' '));
        }
        // The letters come from a layout that has English ones.
        assert_eq!([0, 1, 2].map(|layout| map.english(layout)), [0, 0, 2]);
        assert_eq!([0, 1, 2].map(|layout| map.name_for_password(layout)), ["English (US)", "English (US)", "German"]);
        // The numbers on the right need Num Lock, unless the desktop has asked for numbers only.
        assert_eq!((map.sign(79, NUM, 0), map.sign(79, 0, 0)), (Sign::Letter(b'1'), Sign::Nothing));
        let usual = "modifiers= Shift+NumLock;\n\t\tmap[NumLock]= 2;\n\t\tlevel_name[1]= \"Base\";";
        assert!(SAMPLE.contains(usual));
        let only = Keymap::read(&SAMPLE.replace(usual, "modifiers= none;\n\t\tmap[none]= 2;"));
        for mods in [0, NUM, SHIFT, LOCK] {
            assert_eq!((only.sign(79, mods, 0), only.sign(79, mods, 1)), (Sign::Letter(b'1'), Sign::Letter(b'1')));
        }
        assert_eq!(map.sign(999, 0, 0), Sign::Nothing);
    }

    #[test]
    fn names_of_signs_are_known() {
        for (name, sign) in [
            ("a", Sign::Letter(b'a')), ("7", Sign::Letter(b'7')), ("U0040", Sign::Letter(b'@')), ("U0634", Sign::Foreign),
            ("Arabic_sheen", Sign::Foreign), ("EuroSign", Sign::Foreign), ("KP_5", Sign::Letter(b'5')), ("KP_Home", Sign::Nothing),
            ("F12", Sign::Nothing), ("XF86AudioMute", Sign::Nothing), ("dead_tilde", Sign::Dead(Some(b'~'))),
            ("dead_caron", Sign::Dead(None)), ("Left", Sign::Nothing), ("0x1008ff30", Sign::Nothing),
            ("0x41", Sign::Letter(b'A')), ("0xff0d", Sign::Enter), ("0xffb7", Sign::Letter(b'7')), ("0x5d4", Sign::Foreign),
            ("0xfe52", Sign::Dead(Some(b'^'))), ("0x100017f", Sign::Foreign), ("0x0", Sign::Nothing),
            ("braille_dots_124", Sign::Nothing), ("0x10028fb", Sign::Nothing), ("U28FB", Sign::Nothing),
        ] {
            assert_eq!(sign_of(&name_of(name)), sign, "{name}");
        }
    }

    #[test]
    fn broken_texts_do_no_harm() {
        for end in (0..SAMPLE.len()).step_by(97) {
            let map = Keymap::read(SAMPLE.get(..end).unwrap_or_default());
            map.sign(16, SHIFT, 3);
        }
        for text in ["", "{", "}", "xkb_keymap { xkb_symbols { key <A> { [ ] }; }; };", "\"", "<", "[[[["] {
            assert_eq!(Keymap::read(text).sign(16, 0, 0), Sign::Nothing);
        }
    }

    #[test]
    fn shortcuts_are_not_letters() {
        assert!(is_shortcut(CONTROL) && is_shortcut(ALT) && is_shortcut(SUPER | SHIFT));
        assert!(!is_shortcut(SHIFT | LOCK | NUM | ALT_GR));
    }
}
