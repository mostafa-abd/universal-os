//! Whether an app may sleep. Every doubt is a no: an app that stays awake costs a little, and one
//! that sleeps at the wrong time loses a call, a download or a message.

use super::Rules;
use crate::{cgroup, printing, sound, uses};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::time::Instant;

/// Apps that wait for others: messages, mail, alarms, copies. Parts of their names are enough.
const WAITING: &[&str] = &[
    "alarm", "anydesk", "armcord", "backup", "betterbird", "calendar", "calls", "caprine", "chat", "clock", "deltachat", "dino", "discord",
    "dropbox", "element", "evolution", "ferdium", "fractal", "gajim", "geary", "jami", "kdeconnect", "linphone", "mail", "matrix",
    "mattermost", "messenger", "mumble", "nheko", "obsproject", "polari", "rambox", "riot", "rustdesk", "session", "signal", "skype", "slack",
    "sync", "teams", "telegram", "thunderbird", "timer", "torrent", "vesktop", "viber", "webcord", "wechat", "whatsapp", "zapzap", "zoom",
];

/// "flatpak:org.telegram.desktop" waits for messages.
pub fn waits(app: &str) -> bool {
    let name = app.split_once(':').map_or("", |(_, name)| name).to_lowercase();
    WAITING.iter().any(|part| name.contains(part))
}

/// What an app has used until now.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Use {
    /// Microseconds of the processor.
    pub time: u64,
    /// Bytes from and to the disk.
    pub moved: u64,
}

pub fn used(groups: &[String]) -> Use {
    groups.iter().fold(Use::default(), |sum, path| {
        let stat = cgroup::read(path, "cpu.stat");
        let time = stat.lines().find_map(|line| line.strip_prefix("usage_usec ")?.parse::<u64>().ok()).unwrap_or(0);
        let (read, written) = cgroup::moved(path).unwrap_or_default();
        Use { time: sum.time + time, moved: sum.moved + read + written }
    })
}

/// The part of one core that an app used between two looks.
pub fn busy(before: (Instant, Use), now: (Instant, Use)) -> f64 {
    let took = now.0.saturating_duration_since(before.0).as_micros().max(1) as f64;
    now.1.time.saturating_sub(before.1.time) as f64 / took
}

fn works(before: (Instant, Use), now: (Instant, Use), rules: &Rules) -> bool {
    busy(before, now) > rules.busy || now.1.moved.saturating_sub(before.1.moved) > rules.moved
}

/* ---------- What a program in a terminal does ---------- */

const SHELLS: [&str; 8] = ["bash", "zsh", "fish", "sh", "dash", "ksh", "nu", "elvish"];

struct Stat<'a> {
    name: &'a str,
    group: i64,
    session: u32,
    terminal: i64,
    /// The group of processes that has the terminal now.
    front: i64,
}

fn read_stat(text: &str) -> Option<Stat<'_>> {
    let (_, rest) = text.split_once(" (")?;
    let (name, rest) = rest.rsplit_once(") ")?;
    let fields: Vec<&str> = rest.split(' ').collect();
    let number = |at: usize| fields.get(at)?.parse::<i64>().ok();
    Some(Stat { name, group: number(2)?, session: number(3)? as u32, terminal: number(4)?, front: number(5)? })
}

/// Something runs in a terminal, unless it is only a shell that waits for the next command.
fn runs(number: u32, stat: &str) -> bool {
    let waits = |stat: &Stat| stat.session == number && stat.group == stat.front && SHELLS.contains(&stat.name.trim_start_matches('-'));
    read_stat(stat).is_some_and(|stat| stat.terminal != 0 && !waits(&stat))
}

/* ---------- Connections ---------- */

/// An address as the kernel writes it, "0100007F:1F90" for 127.0.0.1.
fn is_here(address: &str) -> bool {
    let host = address.split(':').next().unwrap_or_default();
    match host.len() {
        8 => host.ends_with("7F") || host == "00000000",
        _ => host == "00000000000000000000000001000000" || (host.starts_with("0000000000000000FFFF0000") && host.ends_with("7F")) || host.bytes().all(|digit| digit == b'0'),
    }
}

/// The numbers of the sockets that are connected to another computer, or wait for one.
fn sockets(table: &str, found: &mut HashMap<u64, u32>) {
    const CONNECTED: &str = "01";
    const WAITS: &str = "0A";
    for line in table.lines().skip(1) {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let (Some(own), Some(other), Some(state)) = (fields.get(1), fields.get(2), fields.get(3)) else { continue };
        // A server for this computer alone says so in its own address.
        let is_open = match *state {
            CONNECTED => !is_here(other),
            WAITS => own.starts_with("0000000") || !is_here(own),
            _ => false,
        };
        let number = |at: usize| fields.get(at).and_then(|text| text.parse::<u64>().ok());
        if let (true, Some(user), Some(socket)) = (is_open, number(7), number(9)) {
            found.insert(socket, user as u32);
        }
    }
}

/// Everything that is the same for all apps of one round.
pub struct Round {
    /// Apps with sound, a camera or a microphone. None when a stream belongs to nobody we know.
    streams: Option<BTreeSet<String>>,
    /// Connections that no app was found for. Some programs do not let us look.
    lost: bool,
    holders: HashSet<u32>,
    prints: bool,
}

impl Round {
    pub fn look() -> Self {
        let streams = sound::dump().ok().and_then(|dump| uses::streaming(&dump));
        let mut open = HashMap::new();
        for table in ["tcp", "tcp6", "udp", "udp6"] {
            sockets(&fs::read_to_string(format!("/proc/net/{table}")).unwrap_or_default(), &mut open);
        }
        let own = unsafe { libc::getuid() };
        open.retain(|_, user| *user == own);
        let mut holders = HashSet::new();
        if !open.is_empty() {
            for number in fs::read_dir("/proc").into_iter().flatten().flatten().filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok()) {
                for entry in fs::read_dir(format!("/proc/{number}/fd")).into_iter().flatten().flatten() {
                    let place = fs::read_link(entry.path()).unwrap_or_default();
                    let socket = place.to_str().and_then(|place| place.strip_prefix("socket:[")?.strip_suffix(']')?.parse::<u64>().ok());
                    if socket.is_some_and(|socket| open.remove(&socket).is_some()) {
                        holders.insert(number);
                    }
                }
            }
        }
        Round { streams, lost: !open.is_empty(), holders, prints: printing::prints() }
    }

    /// Why this app has to stay awake, or None.
    pub fn reason(&self, app: &str, groups: &[String], before: (Instant, Use), now: (Instant, Use), rules: &Rules) -> Option<&'static str> {
        match &self.streams {
            None => return Some("sound"),
            Some(apps) if apps.contains(app) || (app.starts_with("wine") && apps.contains("wine")) => return Some("sound"),
            _ => {}
        }
        if works(before, now, rules) {
            return Some("busy");
        }
        if self.prints {
            return Some("prints");
        }
        if app == "android" {
            return android_is_connected(groups).then_some("connected");
        }
        let own = unsafe { libc::getuid() };
        for number in groups.iter().flat_map(|path| cgroup::numbers(path)) {
            let folder = format!("/proc/{number}");
            let is_ours = fs::metadata(&folder).is_ok_and(|about| std::os::unix::fs::MetadataExt::uid(&about) == own);
            // Of a program that hides, only a connection that nobody else has could be meant.
            let hides = fs::read_dir(format!("{folder}/fd")).is_err();
            if self.holders.contains(&number) || (hides && self.lost) {
                return Some("connected");
            }
            if runs(number, &fs::read_to_string(format!("{folder}/stat")).unwrap_or_default()) {
                return Some("terminal");
            }
            // The folder of a program that hides belongs to root, although the program does not.
            if !is_ours && !is_status_ours(&folder, own) {
                return Some("system");
            }
        }
        None
    }
}

fn is_status_ours(folder: &str, own: u32) -> bool {
    let status = fs::read_to_string(format!("{folder}/status")).unwrap_or_default();
    // One that has just ended has no lines any more.
    status.is_empty() || crate::processes::value(&status, "Uid") == u64::from(own)
}

/// Android has a network of its own, and any of its apps can wait for a message in it.
fn android_is_connected(groups: &[String]) -> bool {
    let Some(number) = groups.iter().flat_map(|path| cgroup::numbers(path)).next() else { return true };
    let mut open = HashMap::new();
    for table in ["tcp", "tcp6", "udp", "udp6"] {
        let Ok(text) = fs::read_to_string(format!("/proc/{number}/net/{table}")) else { return true };
        // Android itself waits for the desktop on some ports. Only real connections count.
        let connected: String = text.lines().enumerate().filter(|(i, line)| *i == 0 || line.split_whitespace().nth(3) == Some("01")).map(|(_, line)| format!("{line}\n")).collect();
        sockets(&connected, &mut open);
    }
    !open.is_empty()
}

/* ---------- Memory ---------- */

/// Bytes that a group holds, in memory and in swap.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Held {
    pub memory: u64,
    pub swap: u64,
}

pub fn held(groups: &[String]) -> Held {
    let number = |path: &str, file: &str| cgroup::read(path, file).trim().parse::<u64>().unwrap_or(0);
    groups.iter().fold(Held::default(), |sum, path| Held { memory: sum.memory + number(path, "memory.current"), swap: sum.swap + number(path, "memory.swap.current") })
}

/// What is really free now. Swap is in memory too, only smaller.
pub fn saved(before: Held, now: Held, squeeze: f64) -> u64 {
    let given = before.memory.saturating_sub(now.memory) as f64;
    let swapped = now.swap.saturating_sub(before.swap) as f64;
    (given - swapped * squeeze).max(0.0) as u64
}

/// The size of what is in zram, compared with what it was before.
pub fn squeeze() -> f64 {
    let text = fs::read_to_string("/sys/block/zram0/mm_stat").unwrap_or_default();
    squeeze_in(&text)
}

fn squeeze_in(text: &str) -> f64 {
    let numbers: Vec<f64> = text.split_whitespace().filter_map(|number| number.parse().ok()).collect();
    match numbers[..] {
        [before, _, now, ..] if before > 0.0 => (now / before).min(1.0),
        // Until something is there, a third is what most memory shrinks to.
        _ => 0.34,
    }
}

/// Whether the computer has too little memory, or has had to wait for some.
pub fn is_short() -> bool {
    is_below(15)
}

/// Whether memory begins to run out. It has to become clearly more again before that ends.
pub fn is_low(was: bool) -> bool {
    is_below(if was { 35 } else { 25 })
}

fn is_below(percent: u64) -> bool {
    let read = |file: &str| fs::read_to_string(file).unwrap_or_default();
    is_below_in(percent, &read("/proc/meminfo"), &read("/proc/pressure/memory"))
}

fn is_below_in(percent: u64, memory: &str, pressure: &str) -> bool {
    let value = |key: &str| crate::processes::value(memory, key);
    let waits = pressure.lines().find_map(|line| line.strip_prefix("some ")?.split(' ').find_map(|part| part.strip_prefix("avg60=")?.parse::<f64>().ok()));
    value("MemAvailable") * 100 < value("MemTotal") * percent || waits.is_some_and(|waits| waits > 5.0)
}

/// Whether memory is about to run out: little of it is free, or swap has almost no room.
pub fn is_tight() -> bool {
    is_tight_in(&fs::read_to_string("/proc/meminfo").unwrap_or_default())
}

fn is_tight_in(memory: &str) -> bool {
    let value = |key: &str| crate::processes::value(memory, key);
    value("MemAvailable") * 100 < value("MemTotal") * 15 || value("SwapFree") * 100 < value("SwapTotal") * 20
}

/// Whether swap can still take something.
pub fn has_swap() -> bool {
    let memory = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let value = |key: &str| crate::processes::value(&memory, key);
    value("SwapFree") * 10 > value("SwapTotal")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn apps_that_wait_for_others_are_known() {
        for app in ["flatpak:org.telegram.desktop", "flatpak:com.discordapp.Discord", "flatpak:org.mozilla.Thunderbird", "flatpak:org.gnome.clocks", "wine:whatsapp", "flatpak:org.qbittorrent.qBittorrent"] {
            assert!(waits(app), "{app}");
        }
        for app in ["flatpak:org.gimp.GIMP", "browser", "terminal", "writer", "flatpak:org.inkscape.Inkscape", "wine:npp"] {
            assert!(!waits(app), "{app}");
        }
    }

    #[test]
    fn a_shell_that_waits_is_not_work() {
        let stat = |name: &str, number: u32, session: u32, terminal: u32| format!("{number} ({name}) S 1 {number} {session} {terminal} 50 0 0");
        assert!(!runs(50, &stat("bash", 50, 50, 34816)) && !runs(50, &stat("-zsh", 50, 50, 34816)));
        assert!(runs(51, &stat("cargo", 51, 50, 34816)), "started from the shell");
        assert!(runs(50, &stat("htop", 50, 50, 34816)), "in the place of a shell");
        assert!(runs(50, "50 (bash) S 1 50 50 34816 77 0 0"), "something else has the terminal, such as sudo");
        assert!(!runs(40, &stat("foot", 40, 40, 0)) && !runs(40, ""));
    }

    #[test]
    fn only_connections_to_others_count() {
        let line = |own: &str, other: &str, state: &str, socket: u32| format!("   0: {own} {other} {state} 00000000:00000000 00:00000000 00000000  1000        0 {socket} 1 0 100 0 0 10 0\n");
        let table = "  sl  local_address rem_address   st\n".to_owned()
            + &line("0100007F:1F90", "0100007F:A000", "01", 1)
            + &line("0500000A:A000", "22D8B85D:01BB", "01", 2)
            + &line("0100007F:0277", "00000000:0000", "0A", 3)
            + &line("00000000:0016", "00000000:0000", "0A", 4)
            + &line("0500000A:A001", "22D8B85D:01BB", "06", 5)
            + &line("00000000000000000000000001000000:1", "00000000000000000000000001000000:2", "01", 6)
            + &line("0000000000000000FFFF00000100007F:1", "0000000000000000FFFF00000100007F:2", "01", 7)
            + &line("000080FE000000000000000000000001:1", "B80D01200000000000000000 01000000".replace(' ', "").as_str(), "01", 8);
        let mut found = HashMap::new();
        sockets(&table, &mut found);
        let mut numbers: Vec<u64> = found.keys().copied().collect();
        numbers.sort();
        assert_eq!(numbers, [2, 4, 8]);
    }

    #[test]
    fn work_is_compared_with_the_look_before() {
        let start = Instant::now();
        let later = start + Duration::from_secs(60);
        let rules = super::super::Level::Balanced.rules().unwrap();
        let quiet = Use { time: 1_000_000, moved: 0 };
        assert!(!works((start, Use::default()), (later, quiet), &rules));
        assert!(works((start, Use::default()), (later, Use { time: 20_000_000, moved: 0 }), &rules));
        assert!(works((start, Use::default()), (later, Use { time: 0, moved: 50_000_000 }), &rules));
    }

    #[test]
    fn it_is_tight_when_memory_or_swap_is_almost_used_up() {
        let memory = |free: u32, swap: u32, of: u32| format!("MemTotal: 8000 kB\nMemAvailable: {free} kB\nSwapTotal: {of} kB\nSwapFree: {swap} kB\n");
        assert!(!is_tight_in(&memory(3000, 2000, 4000)));
        assert!(is_tight_in(&memory(1000, 2000, 4000)));
        assert!(is_tight_in(&memory(3000, 500, 4000)));
        assert!(!is_tight_in(&memory(3000, 0, 0)), "there is no swap");
    }

    #[test]
    fn memory_counts_as_free_only_when_it_is() {
        assert_eq!(saved(Held { memory: 1000, swap: 0 }, Held { memory: 400, swap: 500 }, 0.4), 400);
        assert_eq!(saved(Held { memory: 100, swap: 0 }, Held { memory: 200, swap: 0 }, 0.4), 0);
        assert_eq!((squeeze_in("1000 200 250 0 0 0"), squeeze_in("0 0 0"), squeeze_in("")), (0.25, 0.34, 0.34));
        let memory = |free: u64| format!("MemTotal: 1000 kB\nMemAvailable: {free} kB\n");
        let calm = "some avg10=0.00 avg60=0.10 avg300=0.00 total=5\nfull avg10=0.00 avg60=9.00 avg300=0.00 total=5\n";
        assert!(!is_below_in(15, &memory(500), calm) && is_below_in(15, &memory(100), calm));
        assert!(is_below_in(15, &memory(500), "some avg10=0.00 avg60=7.50 avg300=0.00 total=5\n") && !is_below_in(15, &memory(500), ""));
        assert!(is_below_in(25, &memory(200), calm) && !is_below_in(25, &memory(300), calm) && is_below_in(35, &memory(300), calm));
    }
}
