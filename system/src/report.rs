//! Reports of problems: which programs of ours stopped by themselves, and the text that somebody
//! may send about it. Nothing is sent from here. The page shows the whole text first, and the
//! person decides what happens with it. What is private is taken out in clean.rs.

use crate::clean::{clean, Known};
use crate::{crash, device, owner, people, trouble};
use crate::run::{words_of, Answer};
use serde_json::{json, Value};
use std::fs;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The programs of the desktop, which leave notes, see crash.rs.
const PROGRAMS: [(&str, &str); 7] = [
    ("desktop", "The desktop"), ("lock", "The screen lock"), ("overlay", "The notifications on the screen"),
    ("mail", "umails"), ("phone", "Phone"), ("player", "Player"), (trouble::COMPUTER, "The computer"),
];
const DAYS: u32 = 14;
const LINES: usize = 40;
const LONGEST: usize = 300;
/// The address of a page on GitHub cannot be longer than about 8000 letters.
const LOG: usize = 3000;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO).as_secs()
}

/// What stopped in the last days, the newest first: [{ program, time }].
pub fn trouble() -> Answer<Value> {
    let found = found();
    Ok(found.iter().map(|note| json!({ "program": note["program"], "time": note["time"] })).collect())
}

fn found() -> Vec<Value> {
    let notes = crash::notes_file().and_then(|file| fs::read_to_string(file).ok()).unwrap_or_default();
    // Whoever does not manage this computer hears only about the own desktop.
    let services = if owner::is_installed() { owner::trouble() } else { trouble::services(DAYS) };
    let services = services.ok().and_then(|list| list.as_array().cloned()).unwrap_or_default();
    newest(crash::read(&notes).into_iter().chain(services).collect(), now())
}

fn newest(mut notes: Vec<Value>, now: u64) -> Vec<Value> {
    let time = |note: &Value| note["time"].as_u64().unwrap_or(0);
    let since = now.saturating_sub(u64::from(DAYS) * 86400);
    notes.retain(|note| (since..=now + 60).contains(&time(note)) && note["program"].as_str().is_some_and(is_ours));
    notes.sort_by_key(|note| std::cmp::Reverse(time(note)));
    notes.truncate(20);
    notes
}

fn is_ours(program: &str) -> bool {
    PROGRAMS.iter().any(|(name, _)| *name == program) || trouble::is_unit(program)
}

/// The text of a report about a program that stopped at `time`, or without a program about
/// anything else.
pub fn make(program: &str, time: u64) -> Answer<Value> {
    if !program.is_empty() && !is_ours(program) {
        return Err("Unknown request".into());
    }
    let note = found().into_iter().find(|note| note["program"] == program && note["time"] == time);
    let until = (!program.is_empty()).then_some(time);
    let log = if trouble::is_unit(program) || program == trouble::COMPUTER {
        let lines = if owner::is_installed() { owner::trouble_log(program, until) } else { trouble::lines(program, until) };
        lines.ok().and_then(|text| text.as_str().map(str::to_owned)).unwrap_or_default()
    } else {
        // Everything of the desktop writes to the same place, see libexec/universal-os/shell.
        trouble::read("--identifier=universal-os-shell", until).unwrap_or_default()
    };
    Ok(json!({ "text": write(program, note.as_ref(), &device::about()?, &log, &known()) }))
}

fn write(program: &str, note: Option<&Value>, about: &Value, log: &str, known: &Known) -> String {
    let word = |key: &str| about[key].as_str().unwrap_or("not known");
    let mut lines = Vec::new();
    if !program.is_empty() {
        let name = PROGRAMS.iter().find(|(key, _)| *key == program).map_or(program, |(_, name)| name);
        lines.push(format!("Stopped unexpectedly: {name}"));
    }
    if let Some(note) = note {
        lines.push(format!("When: {}", moment(note["time"].as_u64().unwrap_or(0))));
        lines.push(format!("Reason: {}", shorten(&clean(note["what"].as_str().unwrap_or_default(), known))));
        if let Some(version) = note["version"].as_str().filter(|version| !version.is_empty() && *version != word("version")) {
            lines.push(format!("Version at that time: {version}"));
        }
    }
    lines.push(format!("Version: {}", word("version")));
    lines.push(format!("Base: {}, Linux {}", word("base"), word("kernel")));
    lines.push(format!("Computer: {} {}", about["maker"].as_str().unwrap_or(""), word("model")).replace("  ", " "));
    lines.push(format!("Processor: {}, {} cores", word("processor"), about["cores"]));
    lines.push(format!("Memory: {:.1} GB", about["memoryKb"].as_u64().unwrap_or(0) as f64 / 1_048_576.0));
    lines.push(format!("Graphics: {}", word("graphics")));
    lines.push(format!("System: {}", if about["installed"] == true { "installed on the disk" } else { "live, from a USB stick or a disc" }));
    let log = tidy(log, known);
    if !log.is_empty() {
        lines.push(format!("\nLast messages:\n```\n{log}\n```"));
    }
    lines.join("\n")
}

/// The last lines, cleaned, each one that repeats only once.
fn tidy(log: &str, known: &Known) -> String {
    let mut lines: Vec<(String, usize)> = Vec::new();
    for line in log.lines().filter(|line| !line.trim().is_empty() && !is_browser(line)) {
        // Three of these signs would end the block that the lines stand in.
        let line = shorten(clean(line, known).replace("```", "").trim_end());
        match lines.last_mut() {
            Some((last, times)) if *last == line => *times += 1,
            _ => lines.push((line, 1)),
        }
    }
    let mut room = LOG;
    let fits = |line: &String| {
        let used = line.len() + 1;
        let fits = used <= room;
        room = room.saturating_sub(if fits { used } else { room });
        fits
    };
    let mut lines: Vec<String> = lines
        .into_iter()
        .rev()
        .take(LINES)
        .map(|(line, times)| if times > 1 { format!("{line} ({times} times)") } else { line })
        .take_while(fits)
        .collect();
    lines.reverse();
    lines.join("\n")
}

/// Brave writes "[120:120:1226/010203.123456:ERROR:…]". That is about pages, and no program of ours.
fn is_browser(line: &str) -> bool {
    line.strip_prefix('[').and_then(|rest| rest.split_once(':')).is_some_and(|(number, rest)| {
        !number.is_empty() && number.bytes().all(|letter| letter.is_ascii_digit()) && [":ERROR:", ":WARNING:", ":INFO:", ":FATAL:", ":VERBOSE"].iter().any(|kind| rest.contains(kind))
    })
}

fn shorten(line: &str) -> String {
    match line.char_indices().nth(LONGEST) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line.to_owned(),
    }
}

/// In the time of the world, which says nothing about where the computer is.
fn moment(time: u64) -> String {
    let mut parts: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::gmtime_r(&(time as libc::time_t), &mut parts) };
    format!("{:04}-{:02}-{:02} {:02}:{:02} UTC", parts.tm_year + 1900, parts.tm_mon + 1, parts.tm_mday, parts.tm_hour, parts.tm_min)
}

/// The names that belong to this computer and its people.
fn known() -> Known {
    let mut known = Known::default();
    for person in people::all() {
        if !["live", "guest", "root"].contains(&person.user.as_str()) {
            known.add(&person.user, "[user]");
            known.add(&person.name, "[name]");
            person.name.split_whitespace().filter(|part| part.chars().count() > 2).for_each(|part| known.add(part, "[name]"));
        }
    }
    let mut name = [0u8; 65];
    unsafe { libc::gethostname(name.as_mut_ptr().cast(), 64) };
    let name = String::from_utf8_lossy(&name).trim_end_matches('\0').to_owned();
    if !["universal-os", "localhost", "debian"].contains(&name.as_str()) {
        known.add(&name, "[computer]");
    }
    for line in words_of("nmcli", &["--terse", "--fields", "NAME,TYPE", "connection", "show"], 5).lines() {
        let parts = device::fields(line);
        if parts.get(1).is_some_and(|kind| kind != "loopback") {
            known.add(&parts[0], "[network]");
        }
    }
    known
}

#[cfg(test)]
mod tests {
    use super::*;

    fn about() -> Value {
        json!({
            "maker": "LENOVO", "model": "20XW004QUS", "processor": "Intel(R) Core(TM) i5", "cores": 4, "memoryKb": 3_900_000,
            "graphics": "hardware", "version": "0.2.0", "base": "Debian GNU/Linux 13 (trixie)", "kernel": "6.12.57+deb13-amd64", "installed": true, "user": "mona",
        })
    }

    #[test]
    fn a_report_says_what_happened_and_not_to_whom() {
        let mut known = Known::default();
        known.add("mona", "[user]");
        let note = json!({ "program": "mail", "time": 1_798_239_375, "what": "src/mail/x.rs:5:1: no letter of mona", "version": "0.1.0" });
        let log = "[12:12:1226/010203.1:ERROR:x.cc(1)] https://example.com\nReading /home/mona/a.txt\n\nWaiting\nWaiting\nWaiting\nDone\n";
        let text = write("mail", Some(&note), &about(), log, &known);
        let expected = "Stopped unexpectedly: umails\nWhen: 2026-12-25 22:56 UTC\nReason: src/mail/x.rs:5:1: no letter of [user]\nVersion at that time: 0.1.0\nVersion: 0.2.0\n\
            Base: Debian GNU/Linux 13 (trixie), Linux 6.12.57+deb13-amd64\nComputer: LENOVO 20XW004QUS\nProcessor: Intel(R) Core(TM) i5, 4 cores\nMemory: 3.7 GB\n\
            Graphics: hardware\nSystem: installed on the disk\n\nLast messages:\n```\nReading [path]\nWaiting (3 times)\nDone\n```";
        assert_eq!(text, expected);
        assert!(!write("", None, &about(), "", &known).contains("Last messages"));
        assert!(!text.contains("mona"));
    }

    #[test]
    fn the_last_lines_are_kept_when_there_are_many() {
        let log: String = (0..200).map(|line| format!("line {line} {}\n", "word ".repeat(100))).collect();
        let text = tidy(&log, &Known::default());
        assert!(text.len() <= LOG && text.lines().all(|line| line.chars().count() <= LONGEST + 1));
        assert!(text.lines().last().unwrap().starts_with("line 199 "));
        let short: String = (0..200).map(|line| format!("line {line}\n")).collect();
        assert_eq!(tidy(&short, &Known::default()).lines().count(), LINES);
    }

    #[test]
    fn old_and_strange_notes_are_left_out() {
        let day = 86400;
        let note = |program: &str, time: u64| json!({ "program": program, "time": time });
        let now = 100 * day;
        let list = newest(vec![note("mail", 99 * day), note("mail", 80 * day), note("/bin/x", 99 * day), note("universal-os-keeper.service", 98 * day), note("lock", now), note("desktop", 101 * day)], now);
        let names: Vec<&str> = list.iter().map(|note| note["program"].as_str().unwrap()).collect();
        assert_eq!(names, ["lock", "mail", "universal-os-keeper.service"]);
        assert!(make("cups.service", 0).is_err() && make("../x", 0).is_err());
    }
}
