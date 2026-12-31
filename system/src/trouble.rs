//! What the journal knows about the services of the system: which of them stopped by themselves,
//! and what they wrote last. The same for the computer itself, when it was not shut down. The keeper
//! reads it for those who manage the computer. In the live system everybody may read it.

use crate::run::{run, Answer};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

/// systemd writes this when the process of a service ends. See systemd.catalog, "Unit process exited".
const ENDED: &str = "MESSAGE_ID=98e322203f7a4ed290d09fe03c09fe15";
/// Signals that a program only gets when something in it went wrong. SIGKILL and SIGTERM come
/// from others, for example at shutdown or when the memory is full.
const FALLS: [(&str, &str); 7] =
    [("4", "ILL"), ("5", "TRAP"), ("6", "ABRT"), ("7", "BUS"), ("8", "FPE"), ("11", "SEGV"), ("31", "SYS")];
pub const LINES: usize = 60;

/// What the computer itself is called here.
pub const COMPUTER: &str = "computer";
/// systemd writes these when it shuts down, when a unit has started, and when the computer goes to sleep and
/// is awake again.
const ENDS: &str = "98268866d1d54a499c4e98921d93bc40";
const STARTED: &str = "39f53479d3a045ac8e11786248231fbf";
const SLEEPS: &str = "6bbd95ee977941e497c48be27c254128";
const WAKES: &str = "8811e6df2a8e40f58a94cea26f8ebf14";

/// Only units of ours, and nothing that could be an option.
pub fn is_unit(name: &str) -> bool {
    name.starts_with("universal-os-") && name.ends_with(".service") && name.len() < 80 && name.bytes().all(|letter| letter.is_ascii_alphanumeric() || b"-.@".contains(&letter))
}

/// [{ program, time, what }] of the last days, the oldest first.
pub fn services(days: u32) -> Answer<Value> {
    let since = format!("--since=-{days}d");
    let text = run("journalctl", &["_PID=1", ENDED, "--output=json", "--lines=200", "--quiet", "--no-pager", &since], 20)?;
    let mut all = falls_in(&text);
    match stops(days) {
        Ok(stops) => all.extend(stops),
        Err(reason) => eprintln!("Nobody knows whether the computer stopped by itself: {reason}"),
    }
    all.sort_by_key(|one| one["time"].as_u64());
    Ok(all.into())
}

/// All starts of the computer that the journal knows, the oldest first.
fn starts() -> Answer<String> {
    run("journalctl", &["--system", "--list-boots", "--output=json", "--quiet", "--no-pager"], 20)
}

/// When the computer stopped and nobody had shut it down: it froze, or it lost its power.
fn stops(days: u32) -> Answer<Vec<Value>> {
    let ids = [STARTED, ENDS, SLEEPS, WAKES].map(|id| format!("MESSAGE_ID={id}"));
    let marks: [&str; 12] = ["--system", "_PID=1", &ids[0], "UNIT=shutdown.target", "+", &ids[1], &ids[2], &ids[3], "--output=json", "--output-fields=MESSAGE_ID", "--quiet", "--no-pager"];
    let marks = run("journalctl", &marks, 20)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    Ok(stops_in(&starts()?, &marks, now.saturating_sub(u64::from(days) * 86400)))
}

fn stops_in(starts: &str, marks: &str, first: u64) -> Vec<Value> {
    // The last thing that each start of the computer said about its end.
    let mut last: HashMap<String, String> = HashMap::new();
    for entry in marks.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()) {
        if let (Some(start), Some(mark)) = (entry["_BOOT_ID"].as_str(), entry["MESSAGE_ID"].as_str()) {
            last.insert(start.to_owned(), mark.to_owned());
        }
    }
    let stop = |start: &(String, u64)| {
        // A battery can run out while the computer sleeps, and that is no fault.
        let is_known = last.get(&start.0).is_some_and(|mark| [STARTED, ENDS, SLEEPS].contains(&mark.as_str()));
        (!is_known && start.1 >= first).then(|| json!({ "program": COMPUTER, "time": start.1, "what": "The computer stopped without being shut down" }))
    };
    ended(starts).iter().filter_map(stop).collect()
}

/// The starts before this one, with the second of the last line of each.
fn ended(starts: &str) -> Vec<(String, u64)> {
    let list: Value = serde_json::from_str(starts).unwrap_or_default();
    let ended = |start: &Value| {
        let id = start["boot_id"].as_str().filter(|id| id.len() == 32 && id.bytes().all(|letter| letter.is_ascii_hexdigit()))?;
        (start["index"].as_i64()? < 0).then_some((id.to_owned(), start["last_entry"].as_u64()? / 1_000_000))
    };
    list.as_array().into_iter().flatten().filter_map(ended).collect()
}

/// The last words of the kernel before the computer stopped at this second, and those of the guard of
/// the memory. Each has the seconds since the start, so the time between them can be seen.
fn last_words(time: u64) -> Answer<Value> {
    let starts = ended(&starts()?);
    let (id, _) = starts.iter().find(|(_, end)| *end == time).ok_or("Unknown request")?;
    let (start, count) = (format!("--boot={id}"), format!("--lines={LINES}"));
    let read = |what: &[&str], more: &[&str]| run("journalctl", &[&["--system", start.as_str(), "--output=short-monotonic", "--no-hostname", "--quiet", "--no-pager"][..], more, what].concat(), 20);
    let words = read(&["_TRANSPORT=kernel", "+", "_SYSTEMD_UNIT=systemd-oomd.service"], &["--priority=notice", &count])?;
    // How long it still ran after that.
    let end = read(&[], &["--lines=1"])?;
    let end = end.trim().split_once(']').map_or("", |(time, _)| time.trim_start_matches(['[', ' ']));
    Ok(format!("{words}\nThe journal ends {end} seconds after the start").into())
}

fn falls_in(text: &str) -> Vec<Value> {
    let fall = |line: &str| {
        let entry: Value = serde_json::from_str(line).ok()?;
        let word = |key: &str| entry[key].as_str().unwrap_or_default();
        let (_, name) = FALLS.iter().find(|(number, name)| [*number, *name].contains(&word("EXIT_STATUS")))?;
        let is_fall = ["killed", "dumped"].contains(&word("EXIT_CODE")) && is_unit(word("UNIT"));
        let time = word("__REALTIME_TIMESTAMP").parse::<u64>().ok()? / 1_000_000;
        is_fall.then(|| json!({ "program": word("UNIT"), "time": time, "what": format!("The service was stopped by SIG{name}") }))
    };
    text.lines().filter_map(fall).collect()
}

/// What a service wrote last, until a moment when one is given.
pub fn lines(unit: &str, until: Option<u64>) -> Answer<Value> {
    if unit == COMPUTER {
        return last_words(until.ok_or("Unknown request")?);
    }
    if !is_unit(unit) {
        return Err("Unknown request".into());
    }
    read(&format!("--unit={unit}"), until).map(Value::from)
}

pub fn read(whose: &str, until: Option<u64>) -> Answer<String> {
    // What the program wrote and what systemd says about its end come a moment after each other.
    let until = until.map(|time| format!("--until=@{}", time.saturating_add(5)));
    let count = format!("--lines={LINES}");
    let mut args = vec![whose, "--output=cat", &count, "--quiet", "--no-pager"];
    args.extend(until.as_deref());
    run("journalctl", &args, 20)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_falls_of_our_services_count() {
        // As journalctl writes them, with fewer fields.
        let entry = |unit: &str, code: &str, status: &str| {
            json!({ "UNIT": unit, "EXIT_CODE": code, "EXIT_STATUS": status, "__REALTIME_TIMESTAMP": "1798239375746420", "MESSAGE": "Main process exited" }).to_string()
        };
        let text = [
            entry("universal-os-keeper.service", "killed", "6"),
            entry("universal-os-keeper.service", "killed", "9"),
            entry("universal-os-keeper.service", "exited", "6"),
            entry("cups.service", "dumped", "11"),
            entry("universal-os-user@1001.service", "dumped", "SEGV"),
            "{ half".to_owned(),
        ];
        let falls = falls_in(&text.join("\n"));
        assert_eq!(falls.len(), 2);
        assert_eq!(falls[0], json!({ "program": "universal-os-keeper.service", "time": 1798239375, "what": "The service was stopped by SIGABRT" }));
        assert_eq!(falls[1]["what"], "The service was stopped by SIGSEGV");
    }

    #[test]
    fn a_computer_that_was_not_shut_down_is_noticed() {
        let id = |letter: &str| letter.repeat(32);
        let start = |index: i32, letter: &str, end: u64| json!({ "index": index, "boot_id": id(letter), "first_entry": 1, "last_entry": end * 1_000_000 + 5 });
        let starts = json!([start(-5, "a", 100), start(-4, "b", 900), start(-3, "c", 1000), start(-2, "d", 1100), start(-1, "e", 1200), start(0, "f", 1300)]).to_string();
        let mark = |letter: &str, mark: &str| json!({ "_BOOT_ID": id(letter), "MESSAGE_ID": mark }).to_string();
        // It froze in "a" and "b", was shut down in "c", ran out of power asleep in "d" and awake in "e".
        let marks = [mark("c", SLEEPS), mark("c", WAKES), mark("c", STARTED), mark("d", SLEEPS), mark("e", SLEEPS), mark("e", WAKES), "{ half".to_owned()].join("\n");
        let times = |first| stops_in(&starts, &marks, first).iter().map(|stop| stop["time"].as_u64().unwrap()).collect::<Vec<_>>();
        assert_eq!(times(0), [100, 900, 1200], "the start of now is not over");
        assert_eq!(times(500), [900, 1200], "too long ago");
        assert_eq!(stops_in(&starts, &marks, 0)[0]["program"], COMPUTER);
        assert!(ended("[{\"index\":-1,\"boot_id\":\"--file=/etc/shadow\",\"last_entry\":1}]").is_empty());
        assert!(ended("").is_empty() && lines(COMPUTER, None).is_err());
    }

    #[test]
    fn only_units_of_ours_are_read() {
        assert!(is_unit("universal-os-keeper.service") && is_unit("universal-os-user@1001.service"));
        for name in ["", "cups.service", "--file=/x.service", "universal-os-a b.service", "universal-os-*.service", "universal-os-x/../y.service"] {
            assert!(lines(name, None).is_err(), "{name}");
        }
    }
}
