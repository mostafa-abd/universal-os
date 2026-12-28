//! The recovery key of an encrypted disk: how it is made, written and read. It opens the disk when
//! the password is forgotten. luks.rs puts it on the disk.
//!
//! It has 8 groups of 5 letters. In each group, 4 letters are random and the last one checks them:
//! 32 letters with 4 bits each are 128 bits. The 16 letters are on the same keys, without Shift, on
//! every keyboard that the installer offers, because at the start of the computer nobody can see
//! what was typed. Letters that look like another one in handwriting are left out.

use crate::run::Answer;

const LETTERS: &[u8; 16] = b"bcdefhjklnprstux";
const GROUPS: usize = 8;
const GROUP: usize = 5;

/// The key as the disk knows it: 40 small letters without dashes. It has no `Debug` that could
/// bring it into a log.
#[derive(Clone)]
pub struct Key(String);

/// Multiplies two numbers below 16, so that no result is lost: the field with 16 elements.
fn times(mut one: u8, mut other: u8) -> u8 {
    let mut result = 0;
    while other > 0 {
        if other & 1 == 1 {
            result ^= one;
        }
        one <<= 1;
        if one & 16 != 0 {
            one ^= 0b1_0011;
        }
        other >>= 1;
    }
    result
}

/// The check of a group. It finds every wrong letter, two letters in the wrong order, and, because
/// the place of the group counts too, two groups in the wrong order.
fn check(place: usize, letters: &[u8]) -> u8 {
    letters.iter().zip(2..).fold(place as u8, |sum, (letter, weight)| sum ^ times(*letter, weight))
}

fn number_of(letter: u8) -> Option<u8> {
    LETTERS.iter().position(|other| *other == letter).map(|place| place as u8)
}

/// What the question at the start makes of a text that has the form of a key, whatever its dashes
/// and capitals. The same rule is in image/, usr/lib/universal-os/unlock.
fn plain(text: &str) -> Option<String> {
    let letters: String =
        text.chars().filter(char::is_ascii_alphabetic).map(|letter| letter.to_ascii_lowercase()).collect();
    (letters.len() == GROUPS * GROUP && letters.bytes().all(|letter| number_of(letter).is_some())).then_some(letters)
}

/// A password in this form would be changed at the start, and could not open the disk.
pub fn looks_like_one(password: &str) -> bool {
    plain(password).is_some()
}

impl Key {
    pub fn new() -> Answer<Self> {
        let mut random = [0u8; 16];
        let size = unsafe { libc::getrandom(random.as_mut_ptr().cast(), random.len(), 0) };
        if size != random.len() as isize {
            return Err("The system has no random numbers for a recovery key".into());
        }
        Ok(Self::from(random))
    }

    fn from(random: [u8; 16]) -> Self {
        let numbers: Vec<u8> = random.iter().flat_map(|byte| [byte >> 4, byte & 15]).collect();
        let mut text = String::new();
        for (place, group) in numbers.chunks(GROUP - 1).enumerate() {
            for number in group.iter().copied().chain([check(place, group)]) {
                text.push(LETTERS[number as usize] as char);
            }
        }
        Key(text)
    }

    /// Reads what somebody typed, and says which group has a mistake.
    pub fn read(text: &str) -> Answer<Self> {
        let letters: Vec<u8> =
            text.bytes().filter(u8::is_ascii_alphabetic).map(|letter| letter.to_ascii_lowercase()).collect();
        if letters.len() != GROUPS * GROUP {
            return Err(format!("A recovery key has {GROUPS} groups of {GROUP} letters. This one has {} letters", letters.len()));
        }
        for (place, group) in letters.chunks(GROUP).enumerate() {
            let numbers: Option<Vec<u8>> = group.iter().map(|letter| number_of(*letter)).collect();
            if numbers.is_none_or(|numbers| check(place, &numbers[..GROUP - 1]) != numbers[GROUP - 1]) {
                return Err(format!("There is an error in group {} of the recovery key", place + 1));
            }
        }
        plain(text).map(Key).ok_or_else(|| "This is not a recovery key".into())
    }

    /// For the disk. Never for a person or a message.
    pub fn passphrase(&self) -> &str {
        &self.0
    }

    /// As a person writes it down.
    pub fn shown(&self) -> String {
        let letters: Vec<char> = self.0.to_ascii_uppercase().chars().collect();
        letters.chunks(GROUP).map(|group| group.iter().collect::<String>()).collect::<Vec<_>>().join("-")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn a_key_holds_all_of_its_random_numbers() {
        let mut random = [0u8; 16];
        for (place, byte) in random.iter_mut().enumerate() {
            *byte = (place * 37 + 11) as u8;
        }
        let key = Key::from(random);
        assert_eq!((key.shown().len(), key.passphrase().len()), (47, 40));
        let numbers: Vec<u8> = key.0.bytes().map(|letter| number_of(letter).unwrap()).collect();
        let back: Vec<u8> = numbers.chunks(5).flat_map(|group| [group[0] << 4 | group[1], group[2] << 4 | group[3]]).collect();
        assert_eq!(back, random);
        let many: HashSet<String> = (0..500).map(|_| Key::new().ok().unwrap().0).collect();
        assert_eq!(many.len(), 500);
    }

    #[test]
    fn dashes_and_capitals_do_not_matter() {
        let key = Key::new().ok().unwrap();
        let shown = key.shown();
        for text in [&shown, &shown.to_lowercase(), &shown.replace('-', ""), &shown.replace('-', " "), &format!(" {shown}\n")] {
            assert_eq!(Key::read(text).ok().unwrap().0, key.0);
            assert_eq!(plain(text).unwrap(), key.0);
            assert!(looks_like_one(text));
        }
    }

    #[test]
    fn every_small_mistake_is_found_in_its_group() {
        let key = Key::new().ok().unwrap().0;
        for at in 0..key.len() {
            let wrong = |text: &[u8]| Key::read(std::str::from_utf8(text).unwrap()).err();
            let expected = Some(format!("There is an error in group {} of the recovery key", at / GROUP + 1));
            for other in b'a'..=b'z' {
                let mut text = key.clone().into_bytes();
                if text[at] != other {
                    text[at] = other;
                    assert_eq!(wrong(&text), expected);
                }
            }
            for second in (at + 1)..(at / GROUP + 1) * GROUP {
                let mut text = key.clone().into_bytes();
                if text[at] != text[second] {
                    text.swap(at, second);
                    assert_eq!(wrong(&text), expected);
                }
            }
        }
        for (one, other) in [(0, 1), (2, 7), (5, 6)] {
            let mut groups: Vec<&[u8]> = key.as_bytes().chunks(GROUP).collect();
            groups.swap(one, other);
            assert!(Key::read(std::str::from_utf8(&groups.concat()).unwrap()).is_err());
        }
        for text in ["", "BCDEF", &key[1..], &format!("{key}b"), "كلمة سر"] {
            assert!(Key::read(text).err().unwrap().contains("8 groups of 5 letters"));
        }
    }

    #[test]
    fn a_mistake_is_told_without_the_key() {
        let mut text = Key::new().ok().unwrap().shown();
        text.replace_range(0..1, if text.starts_with('B') { "C" } else { "B" });
        let error = Key::read(&text).err().unwrap();
        assert!(text.split('-').all(|group| !error.to_uppercase().contains(group)));
    }

    /// Runs the question at the start itself, with a stand-in for the program that asks.
    #[test]
    fn the_question_at_the_start_reads_a_key_in_the_same_way() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/../image/config/includes.chroot/usr/lib/universal-os/unlock");
        let script = std::fs::read_to_string(script).unwrap().replace('\r', "");
        let folder = std::env::temp_dir().join(format!("uos-unlock-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let mark = folder.join("run/started-with-key");
        assert!(script.contains("/lib/cryptsetup/askpass \"") && script.contains("/run/universal-os/started-with-key"));
        // The arrow of the mouse stays while the disk is checked, and nobody waits for it.
        let (arrow, came) = (folder.join("pointer"), folder.join("came"));
        std::fs::write(&arrow, format!("#!/bin/sh\necho not the password\ntouch {}\nexec sleep 20\n", came.display())).unwrap();
        std::fs::set_permissions(&arrow, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        assert!(script.contains("=/usr/libexec/universal-os/pointer\n"));
        let began = std::time::Instant::now();
        let script = script
            .replace("/lib/cryptsetup/askpass", "cat; :")
            .replace("/run/universal-os/started-with-key", mark.to_str().unwrap())
            .replace("/run/universal-os/asking", folder.join("run/asking").to_str().unwrap())
            .replace("/usr/libexec/universal-os/pointer", arrow.to_str().unwrap());
        let ask = |typed: &str| {
            let mut child =
                Command::new("sh").args(["-c", &script]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
            child.stdin.take().unwrap().write_all(typed.as_bytes()).unwrap();
            let output = child.wait_with_output().unwrap();
            assert!(output.status.success());
            (String::from_utf8(output.stdout).unwrap(), mark.exists())
        };
        let key = Key::new().ok().unwrap();
        let shown = key.shown();
        for typed in [&shown, &shown.to_lowercase(), &shown.replace('-', ""), &shown.replace('-', "/"), &shown.replace('-', " ")] {
            assert_eq!(ask(typed), (key.0.clone(), true));
        }
        let almost = &shown[1..];
        for password in ["correct horse", " a: b\\\"'$#!%s\\n ", "-n", "*", almost, &format!("{shown}B"), &shown.replacen(&shown[..1], "A", 1)] {
            assert_eq!(ask(password), (password.to_owned(), false), "a password goes on as it was typed");
            assert!(!looks_like_one(password));
        }

        // The line under the field sends a Tab, and leads to the other page.
        let pages = folder.join("pages");
        let turns = script.replace("cat; :", "next word; :").replacen(
            "page=password\n",
            &format!(
                "next() {{ echo \"$1 $(cat {}/run/asking)\" >> {}; IFS= read -r line; printf %s \"$line\"; }}\n\
                 plymouth() {{ [ \"$1\" = --ping ] || next key; }}\npage=password\n",
                folder.display(),
                pages.display()
            ),
            1,
        );
        let go = |typed: &str| {
            let _ = std::fs::remove_file(&pages);
            let mut child =
                Command::new("sh").args(["-c", &turns]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
            child.stdin.take().unwrap().write_all(typed.as_bytes()).unwrap();
            let answer = String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap();
            (answer, std::fs::read_to_string(&pages).unwrap().replace('\n', ","))
        };
        assert_eq!(go(&format!("half\t\n{shown}\n")), (key.0.clone(), "word password,key key,".into()));
        // That key was wrong, so the key is asked first. The way back goes to the password.
        assert_eq!(go("\t\nsecret\n"), ("secret".into(), "key key,word password,".into()));
        assert_eq!(go("two\t\t words\n"), ("two words".into(), "word password,".into()), "Tab went there and back");
        assert!(began.elapsed().as_secs() < 15 && came.exists());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
