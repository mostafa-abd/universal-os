//! What the lock says in the language of the user, and how the time and the date are written there.
//! The shell writes it into a file (shell/src/data/lock-words.js), because the lock can start
//! before the shell. Without the file, or when it is broken, the lock speaks English.

use serde_json::Value;

#[derive(Default)]
pub struct Words(Value);

impl Words {
    pub fn read(bytes: &[u8]) -> Self {
        Words(serde_json::from_slice(bytes).unwrap_or_default())
    }

    /// Sentence by sentence. What is not in the list stays in English.
    pub fn say(&self, text: &str) -> String {
        let sentences = |part: &str| {
            let own = part.split(". ").map(|text| self.sentence(text).unwrap_or_else(|| text.to_owned()));
            own.collect::<Vec<_>>().join(". ")
        };
        text.split(" · ").map(sentences).collect::<Vec<_>>().join(" · ")
    }

    /// "{}" in the list stands for a number.
    fn sentence(&self, text: &str) -> Option<String> {
        let words = self.0["words"].as_object()?;
        if let Some(own) = words.get(text) {
            return own.as_str().map(str::to_owned);
        }
        words.iter().find_map(|(english, own)| {
            let (before, after) = english.split_once("{}")?;
            let hole = text.strip_prefix(before)?.strip_suffix(after)?;
            Some(own.as_str()?.replace("{}", hole))
        })
    }

    /// Whether the language is written from right to left.
    pub fn is_from_right(&self) -> bool {
        self.say("Enter Password").chars().next().is_some_and(|first| ('\u{590}'..='\u{8ff}').contains(&first))
    }

    pub fn has_24_hours(&self) -> bool {
        self.0["hours24"] == true
    }

    /// Such as "Fri 25 Dec". The first day is Sunday, and the first month has the number 0.
    pub fn date(&self, weekday: usize, day: i32, month: usize) -> Option<String> {
        let date = &self.0["date"];
        let name = |list: &str, at: usize| date[list][at].as_str();
        let shape = date["shape"].as_str()?.replace("{d}", &day.to_string());
        Some(shape.replace("{w}", name("weekdays", weekday)?).replace("{m}", name("months", month)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = r#"{ "hours24": true, "date": { "shape": "{w} {d} {m}", "weekdays": ["So", "Mo"], "months": ["Jan", "Feb"] },
        "words": { "Try again": "Noch einmal", "Wait {} seconds": "{} Sekunden warten", "Caps Lock is on": "Feststelltaste" } }"#;

    #[test]
    fn sentences_are_turned_one_by_one() {
        let words = Words::read(FILE.as_bytes());
        assert_eq!(words.say("Try again"), "Noch einmal");
        assert_eq!(words.say("Wait 30 seconds. Try again · Caps Lock is on"), "30 Sekunden warten. Noch einmal · Feststelltaste");
        assert_eq!(words.say("Something new. Try again"), "Something new. Noch einmal");
        assert_eq!(words.say(""), "");
    }

    #[test]
    fn the_date_and_the_clock_follow_the_region() {
        let words = Words::read(FILE.as_bytes());
        assert!(words.has_24_hours());
        assert_eq!(words.date(1, 25, 1).as_deref(), Some("Mo 25 Feb"));
        assert_eq!(words.date(6, 25, 1), None);
    }

    #[test]
    fn the_side_of_the_eye_follows_the_language() {
        assert!(!Words::read(FILE.as_bytes()).is_from_right() && !Words::default().is_from_right());
        assert!(Words::read(r#"{ "words": { "Enter Password": "أدخل كلمة السر" } }"#.as_bytes()).is_from_right());
    }

    #[test]
    fn a_broken_file_changes_nothing() {
        for file in ["", "{", "[]", "7", r#"{ "words": [], "date": 1, "hours24": "yes" }"#, r#"{ "words": { "Try again": 1 } }"#] {
            let words = Words::read(file.as_bytes());
            assert_eq!(words.say("Try again"), "Try again", "{file}");
            assert!(words.date(0, 1, 0).is_none() && !words.has_24_hours());
        }
    }
}
