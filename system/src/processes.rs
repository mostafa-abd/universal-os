//! What runs on this computer, for the app Activity: read from /proc, one look for each question
//! of the page. Nothing here looks by itself, so it costs nothing while the window is closed.

use crate::apps;
use crate::files::home;
use crate::office;
use crate::run::Answer;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Who a process belongs to, such as "flatpak:org.gimp.GIMP". These have fixed names.
const DESKTOP: &str = "desktop";
const SYSTEM: &str = "system";
const OTHER: &str = "other";

pub struct Process {
    pub number: u32,
    pub name: String,
    parent: u32,
    /// Processor time since its start, in the unit of /proc/stat.
    time: u64,
    /// When it started. The number of a process can be used again, but not with the same start.
    start: u64,
    pub user: u32,
    /// What only this process has, in KB.
    pub memory: u64,
    pub group: String,
}

impl Process {
    pub fn view(&self) -> Value {
        json!({
            "id": self.number, "start": self.start, "name": self.name, "group": self.group, "time": self.time,
            "memory": self.memory * 1024,
        })
    }
}

/// Reads "12 (name) S 1 …". The name can hold spaces and brackets, so the last one counts.
fn read_stat(text: &str) -> Option<Process> {
    let (number, rest) = text.split_once(" (")?;
    let (name, rest) = rest.rsplit_once(") ")?;
    let fields: Vec<&str> = rest.split(' ').collect();
    let field = |at: usize| fields.get(at)?.trim().parse::<u64>().ok();
    Some(Process {
        number: number.parse().ok()?,
        name: name.to_owned(),
        parent: field(1)? as u32,
        time: field(11)? + field(12)?,
        start: field(19)?,
        user: 0,
        memory: 0,
        group: String::new(),
    })
}

/// "VmSwap:     120 kB" is 120.
pub fn value(text: &str, key: &str) -> u64 {
    let line = text.lines().find_map(|line| line.strip_prefix(key)?.strip_prefix(':'));
    line.and_then(|line| line.split_whitespace().next()?.parse().ok()).unwrap_or(0)
}

/// The memory that comes back when a process ends: its own pages, also those that zram holds.
/// Files and libraries that are in use by many are left out, or they would count for each one.
/// The kernel also knows a fair share of them (PSS), but it walks through all pages for that, which
/// takes more time than everything else here together.
fn own_memory(status: &str) -> u64 {
    value(status, "RssAnon") + value(status, "VmSwap")
}

/// Everything about /proc that the tests replace: its place, the user, and this program.
struct Place {
    proc: PathBuf,
    user: u32,
    bridge: u32,
    spaces: PathBuf,
}

impl Place {
    fn real() -> Self {
        Place {
            proc: "/proc".into(),
            user: unsafe { libc::getuid() },
            bridge: std::process::id(),
            spaces: home().join(".local/share/universal-os/windows"),
        }
    }

    fn read(&self, number: u32, file: &str) -> String {
        fs::read(self.proc.join(number.to_string()).join(file)).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default()
    }

    /// Every process but the threads of the kernel, which use no memory of their own.
    fn processes(&self) -> Vec<Process> {
        let entries = fs::read_dir(&self.proc).into_iter().flatten().flatten();
        let numbers = entries.filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok());
        numbers.filter_map(|number| {
            const KERNEL: u32 = 2;
            let mut one = read_stat(&self.read(number, "stat")).filter(|one| one.parent != KERNEL && one.number != KERNEL)?;
            // One that ends right now has no more lines here.
            let status = self.read(number, "status");
            one.user = status.lines().find_map(|line| line.strip_prefix("Uid:")?.split_whitespace().next()?.parse().ok())?;
            one.memory = own_memory(&status);
            Some(one)
        }).collect()
    }

    /// What a process says about itself. Most say nothing and belong to the one that started them.
    fn look_at(&self, one: &Process) -> Option<String> {
        let place = self.read(one.number, "cgroup");
        if place.contains("waydroid") {
            return Some("android".into());
        }
        if one.user != self.user {
            return Some(SYSTEM.into());
        }
        let app = flatpak_of(&place).or_else(|| {
            let about = self.read(one.number, "root/.flatpak-info");
            about.lines().find_map(|line| line.strip_prefix("name=")).map(str::to_owned)
        });
        if app.as_deref() == Some("org.winehq.Wine") {
            let space = self.read(one.number, "environ").split('\0').find_map(|part| {
                let folder = Path::new(part.strip_prefix("WINEPREFIX=")?).strip_prefix(&self.spaces).ok()?;
                folder.components().next()?.as_os_str().to_str().map(str::to_owned)
            });
            return Some(space.map_or("wine".into(), |space| format!("wine:{space}")));
        }
        if let Some(app) = app {
            return Some(format!("flatpak:{app}"));
        }
        let program = fs::read_link(self.proc.join(one.number.to_string()).join("exe")).unwrap_or_default();
        match program.to_str().unwrap_or_default() {
            "/usr/bin/mpv" => return Some("player".into()),
            "/usr/bin/labwc" => return Some(DESKTOP.into()),
            _ if office::app_of(&program).is_some() => return office::app_of(&program).map(str::to_owned),
            _ if apps::is_of("browser", &program, &self.read(one.number, "cmdline")) => return Some("browser".into()),
            _ if apps::is_of("terminal", &program, &self.read(one.number, "cmdline")) => return Some("terminal".into()),
            _ => {}
        }
        is_service(&place).then(|| DESKTOP.into()).or_else(|| crate::other_apps::group_of(&program))
    }

    /// Gives every process its group. `known` holds what earlier looks found out.
    fn sort(&self, all: &mut [Process], known: &mut Known) {
        let parents: HashMap<u32, u32> = all.iter().map(|one| (one.number, one.parent)).collect();
        // This program and what it was started by: the compositor, the session.
        let mut desktop = HashSet::new();
        let mut number = self.bridge;
        while desktop.insert(number) {
            let Some(parent) = parents.get(&number) else { break };
            number = *parent;
        }
        let youngest = all.iter().map(|one| one.start).max().unwrap_or(0);
        let mut own = HashMap::new();
        let there: HashSet<_> = all.iter().map(|one| (one.number, one.start)).collect();
        known.retain(|key, _| there.contains(key));
        for one in all.iter() {
            let key = (one.number, one.start);
            let group = match known.get(&key) {
                Some((name, group)) if *name == one.name => group.clone(),
                _ => {
                    let found = self.look_at(one);
                    // A program can still start another one in its own place, and becomes that one.
                    if youngest.saturating_sub(one.start) > SETTLED {
                        known.insert(key, (one.name.clone(), found.clone()));
                    }
                    found
                }
            };
            let is_ours = one.user == self.user && desktop.contains(&one.number);
            own.insert(one.number, if is_ours { Some(DESKTOP.to_owned()) } else { group });
        }
        for one in all {
            one.group = group_of(one.number, &own, &parents);
        }
    }
}

/// By number and start: the name at that time, and what the process said about itself.
type Known = HashMap<(u32, u64), (String, Option<String>)>;
static KNOWN: Mutex<Option<Known>> = Mutex::new(None);
/// Ten seconds, in the unit in which /proc tells the start.
const SETTLED: u64 = 1000;

/// The group of a process, or of the nearest one above it that has one.
fn group_of(number: u32, own: &HashMap<u32, Option<String>>, parents: &HashMap<u32, u32>) -> String {
    let mut at = number;
    // Processes can end while they are read, so what is written there can be a circle.
    for _ in 0..64 {
        match own.get(&at) {
            Some(Some(group)) if group == SYSTEM && at != number => break,
            Some(Some(group)) => return group.clone(),
            Some(None) => at = parents.get(&at).copied().unwrap_or(0),
            None => break,
        }
    }
    OTHER.into()
}

/// The last part of the line that systemd made for a process: "app-flatpak-org.gimp.GIMP-812.scope".
fn unit(place: &str) -> &str {
    place.trim().rsplit('/').next().unwrap_or_default()
}

fn flatpak_of(place: &str) -> Option<String> {
    let name = unit(place).strip_prefix("app-flatpak-")?.strip_suffix(".scope")?;
    Some(name.rsplit_once('-')?.0.replace("\\x2d", "-"))
}

/// Parts of the desktop that systemd starts for the user: sound, the portals, the messages.
fn is_service(place: &str) -> bool {
    place.contains("/user@") && (unit(place).ends_with(".service") || unit(place) == "init.scope")
}

/* ---------- The whole computer ---------- */

/// Processor time since the start: used, and all there was. Waiting for a disk is not work.
pub fn processor(stat: &str) -> (u64, u64) {
    let line = stat.lines().next().unwrap_or_default();
    // user nice system idle iowait irq softirq steal. The rest is in "user" already.
    let times: Vec<u64> = line.split_whitespace().skip(1).take(8).filter_map(|time| time.parse().ok()).collect();
    let all: u64 = times.iter().sum();
    (all - times.iter().skip(3).take(2).sum::<u64>(), all)
}

/// Bytes that were read and written since the start, of the disks that `is_real` knows.
pub fn disk_bytes(stats: &str, is_real: impl Fn(&str) -> bool) -> (u64, u64) {
    let lines = stats.lines().map(|line| line.split_whitespace().collect::<Vec<_>>());
    lines.filter(|line| line.len() > 9 && is_real(line[2])).fold((0, 0), |(read, written), line| {
        let bytes = |at: usize| line[at].parse::<u64>().unwrap_or(0) * 512;
        (read + bytes(5), written + bytes(9))
    })
}

/// Bytes that came in and went out since the start.
pub fn network_bytes(stats: &str, is_real: impl Fn(&str) -> bool) -> (u64, u64) {
    let lines = stats.lines().filter_map(|line| line.split_once(':'));
    lines.filter(|(name, _)| is_real(name.trim())).fold((0, 0), |(come, gone), (_, line)| {
        let line: Vec<u64> = line.split_whitespace().filter_map(|number| number.parse().ok()).collect();
        (come + line.first().unwrap_or(&0), gone + line.get(8).unwrap_or(&0))
    })
}

/// The memory that zram takes for what it holds. The third number of its line is the total.
fn squeezed() -> Option<u64> {
    fs::read_to_string("/sys/block/zram0/mm_stat").ok()?.split_whitespace().nth(2)?.parse().ok()
}

/// Everything that runs, each with its group.
pub fn all() -> Vec<Process> {
    let place = Place::real();
    let mut all = place.processes();
    place.sort(&mut all, KNOWN.lock().unwrap().get_or_insert_with(HashMap::new));
    all
}

/// The groups that these processes belong to. The desktop's own ones are "desktop".
pub fn groups(numbers: &[u32]) -> HashSet<String> {
    if numbers.is_empty() {
        return HashSet::new();
    }
    all().into_iter().filter(|one| numbers.contains(&one.number)).map(|one| one.group).collect()
}

/// Everything at this moment. Times and bytes only grow, so the page compares two looks.
pub fn list() -> Answer<Value> {
    Ok(whole(&all()))
}

/// The whole computer, and these processes.
pub fn whole(all: &[Process]) -> Value {
    let read = |file: &str| fs::read_to_string(file).unwrap_or_default();
    let is_device = |kind: &'static str| move |name: &str| Path::new("/sys").join(kind).join(name).join("device").exists();
    let (busy, time) = processor(&read("/proc/stat"));
    let memory = read("/proc/meminfo");
    let bytes = |key: &str| value(&memory, key) * 1024;
    let (read_bytes, written) = disk_bytes(&read("/proc/diskstats"), is_device("block"));
    let (come, gone) = network_bytes(&read("/proc/net/dev"), is_device("class/net"));
    let mut now = unsafe { std::mem::zeroed::<libc::timespec>() };
    unsafe { libc::clock_gettime(libc::CLOCK_BOOTTIME, &mut now) };

    let processes: Vec<Value> = all.iter().map(Process::view).collect();
    json!({
        "at": now.tv_sec * 1000 + now.tv_nsec / 1_000_000,
        "busy": busy, "time": time,
        "memory": bytes("MemTotal"), "free": bytes("MemAvailable"),
        "swap": bytes("SwapTotal"), "swapFree": bytes("SwapFree"), "squeezed": squeezed(),
        "read": read_bytes, "written": written, "come": come, "gone": gone,
        "processes": processes,
    })
}

/* ---------- Ending ---------- */

/// Sends a signal to exactly this process. A handle keeps meaning the same one, so nothing can
/// take its number between the comparison and the signal.
fn signal(number: u32, start: u64, signal: i32) -> Answer<()> {
    const GONE: &str = "This process is no longer running";
    let handle = unsafe { libc::syscall(libc::SYS_pidfd_open, number as libc::pid_t, 0) } as i32;
    if handle < 0 {
        return Err(GONE.into());
    }
    let handle = unsafe { OwnedFd::from_raw_fd(handle) };
    let stat = fs::read_to_string(format!("/proc/{number}/stat")).unwrap_or_default();
    if read_stat(&stat).is_none_or(|now| now.start != start) {
        return Err(GONE.into());
    }
    let sent = unsafe { libc::syscall(libc::SYS_pidfd_send_signal, handle.as_raw_fd(), signal, std::ptr::null::<libc::siginfo_t>(), 0) };
    if sent == 0 { Ok(()) } else { Err("This process cannot be ended".into()) }
}

/// Ends a process of the user. It is asked to end, or with `force` it ends at once and loses what
/// was not saved. The desktop itself and what belongs to the system cannot be ended here.
pub fn end(number: u64, start: u64, force: bool) -> Answer<Value> {
    let place = Place::real();
    let mut all = place.processes();
    // Nothing from an earlier look counts here.
    place.sort(&mut all, &mut HashMap::new());
    let one = all.iter().find(|one| u64::from(one.number) == number && one.start == start);
    let one = one.ok_or("This process is no longer running")?;
    if one.group == DESKTOP {
        return Err("This is a part of the desktop, which would close with everything in it".into());
    }
    if one.user != place.user {
        return Err("This belongs to the system, not to you".into());
    }
    signal(one.number, start, if force { libc::SIGKILL } else { libc::SIGTERM })?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::process::{Command, Stdio};

    const SESSION: &str = "0::/user.slice/user-1000.slice/session-1.scope\n";
    const BRAVE: &str = "/opt/brave.com/brave/brave";

    struct Fake(Place);

    impl Fake {
        fn new() -> Self {
            static LAST: Mutex<u32> = Mutex::new(0);
            let mut last = LAST.lock().unwrap();
            *last += 1;
            let proc = std::env::temp_dir().join(format!("uos-proc-{}-{last}", std::process::id()));
            Fake(Place { proc, user: 1000, bridge: 20, spaces: "/home/a/.local/share/universal-os/windows".into() })
        }

        fn add(&self, number: u32, parent: u32, name: &str, user: u32, more: &[(&str, &str)]) -> &Self {
            let folder = self.0.proc.join(number.to_string());
            fs::create_dir_all(folder.join("root")).unwrap();
            // The start grows with the number, and the last one is far behind all others.
            let stat = format!("{number} ({name}) S {parent} 1 1 0 -1 0 0 0 0 0 30 12 0 0 20 0 1 0 {} 0\n", number * 10);
            fs::write(folder.join("stat"), stat).unwrap();
            fs::write(folder.join("status"), format!("Name:\t{name}\nUid:\t{user}\t{user}\t{user}\t{user}\nRssAnon:\t 100 kB\nRssFile:\t 900 kB\nVmSwap:\t  20 kB\n")).unwrap();
            fs::write(folder.join("cgroup"), SESSION).unwrap();
            for (file, text) in more {
                if *file == "exe" { symlink(text, folder.join(file)).unwrap() } else { fs::write(folder.join(file), text).unwrap() }
            }
            self
        }

        fn groups(&self, known: &mut Known) -> HashMap<u32, String> {
            let mut all = self.0.processes();
            self.0.sort(&mut all, known);
            all.into_iter().map(|one| (one.number, one.group)).collect()
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0.proc);
        }
    }

    #[test]
    fn every_process_has_its_place() {
        let fake = Fake::new();
        let scope = |name: &str| format!("0::/user.slice/user-1000.slice/user@1000.service/app.slice/{name}\n");
        let gimp = scope("app-flatpak-org.gimp.GIMP-55.scope");
        let odd = scope("app-flatpak-org.a\\x2db.C-56.scope");
        let wine = scope("app-flatpak-org.winehq.Wine-60.scope");
        let space = "A=b\0WINEPREFIX=/home/a/.local/share/universal-os/windows/npp/wine\0";
        fake.add(1, 0, "systemd", 0, &[]).add(2, 0, "kthreadd", 0, &[]).add(3, 2, "kworker/0:1", 0, &[]).add(5, 1, "sshd) S 9 (x", 0, &[])
            .add(10, 1, "labwc", 1000, &[("exe", "/usr/bin/labwc")]).add(11, 10, "Xwayland", 1000, &[]).add(12, 10, "sh", 1000, &[])
            .add(20, 12, "universal-os-br", 1000, &[]).add(21, 20, "nmcli", 1000, &[])
            .add(30, 20, "brave", 1000, &[("exe", BRAVE), ("cmdline", "brave\0--user-data-dir=/home/a/x\0--kiosk\0")])
            .add(31, 30, "brave", 1000, &[("exe", BRAVE), ("cmdline", "brave --type=renderer --user-data-dir=/home/a/x\0\0")])
            .add(40, 20, "brave", 1000, &[("exe", BRAVE), ("cmdline", "brave\0--app=https://x.y/\0")])
            .add(41, 40, "brave", 1000, &[("exe", BRAVE), ("cmdline", "brave\0--type=zygote\0")])
            .add(42, 41, "brave", 1000, &[("exe", BRAVE), ("cmdline", "brave\0--type=renderer\0")])
            .add(50, 20, "foot", 1000, &[("exe", "/usr/bin/foot")]).add(51, 50, "bash", 1000, &[]).add(52, 51, "python3", 1000, &[])
            .add(55, 20, "bwrap", 1000, &[("cgroup", &gimp)]).add(56, 20, "b", 1000, &[("cgroup", &odd)])
            .add(57, 20, "c", 1000, &[("root/.flatpak-info", "[Application]\nname=org.d.E\n")])
            .add(60, 20, "bwrap", 1000, &[("cgroup", &wine)]).add(61, 60, "npp.exe", 1000, &[("cgroup", &wine), ("environ", space)])
            .add(70, 1, "init", 0, &[("cgroup", "0::/lxc.payload.waydroid\n")]).add(71, 70, "zygote64", 10_052, &[("cgroup", "0::/lxc.payload.waydroid\n")])
            .add(65, 20, "terminal", 1000, &[("exe", "/usr/bin/python3.13"), ("cmdline", "/usr/bin/python3\0-I\0/usr/libexec/universal-os/terminal\0")]).add(66, 65, "bash", 1000, &[])
            .add(80, 1, "pipewire", 1000, &[("cgroup", &scope("pipewire.service"))])
            .add(90, 1, "left-over", 1000, &[]).add(91, 1, "nobody", 65_534, &[]).add(9999, 90, "last", 1000, &[]);

        let mut known = Known::new();
        for _ in 0..2 {
            let groups = fake.groups(&mut known);
            for (numbers, group) in [
                (&[1, 5, 91][..], SYSTEM), (&[10, 11, 12, 20, 21, 30, 31, 80], DESKTOP), (&[40, 41, 42], "browser"), (&[50, 51, 52, 65, 66], "terminal"),
                (&[55], "flatpak:org.gimp.GIMP"), (&[56], "flatpak:org.a-b.C"), (&[57], "flatpak:org.d.E"), (&[60], "wine"),
                (&[61], "wine:npp"), (&[70, 71], "android"), (&[90, 9999], OTHER),
            ] {
                for number in numbers {
                    assert_eq!(groups[number], group, "{number}");
                }
            }
            assert!(!groups.contains_key(&2) && !groups.contains_key(&3), "threads of the kernel are left out");
        }
        assert!(known.contains_key(&(50, 500)) && !known.contains_key(&(9999, 99_990)), "a young process is looked at again");

        // The same number, but another process: what was known about the old one does not count.
        fs::remove_dir_all(fake.0.proc.join("50")).unwrap();
        fake.add(50, 1, "foot", 1000, &[]);
        let stat = fs::read_to_string(fake.0.proc.join("50/stat")).unwrap().replace(" 500 0", " 700 0");
        fs::write(fake.0.proc.join("50/stat"), stat).unwrap();
        assert_eq!(fake.groups(&mut known)[&50], OTHER);
        assert!(!known.contains_key(&(50, 500)));
    }

    #[test]
    fn numbers_are_read_as_they_are_written() {
        let one = read_stat("812 (a) b (c) R 7 1 1 0 -1 0 0 0 0 0 30 12 5 6 20 0 1 0 4711 0\n").unwrap();
        assert_eq!((one.number, &*one.name, one.parent, one.time, one.start), (812, "a) b (c", 7, 42, 4711));
        assert!(read_stat("").is_none() && read_stat("812 (a) R 7").is_none());
        assert_eq!(own_memory("RssAnon:\t     100 kB\nRssFile:\t 900 kB\nVmSwap:\t 20 kB\n"), 120);

        assert_eq!(processor("cpu  10 1 5 100 20 2 3 4 9 9\ncpu0 1 1\n"), (25, 145));
        assert_eq!(processor(""), (0, 0));
        let disks = "   8  0 sda 5 0 100 0 7 0 200 0 0\n   8  1 sda1 5 0 90 0 7 0 90 0 0\n 252 0 zram0 1 0 50 0 1 0 50 0 0\n";
        assert_eq!(disk_bytes(disks, |name| name == "sda"), (51_200, 102_400));
        let network = "Inter-|   Receive\n face |bytes\n    lo: 9 1 0 0 0 0 0 0 9 1 0\n  eth0:1000 1 0 0 0 0 0 0 200 1 0\n";
        assert_eq!(network_bytes(network, |name| name == "eth0"), (1000, 200));
    }

    #[test]
    fn only_exactly_this_process_is_ended() {
        let mut child = Command::new("sleep").arg("60").stdout(Stdio::null()).spawn().unwrap();
        let number = child.id();
        let start = read_stat(&fs::read_to_string(format!("/proc/{number}/stat")).unwrap()).unwrap().start;
        assert!(signal(number, start + 1, libc::SIGKILL).is_err(), "a process that got the number later");
        // Everything this program starts is a part of the desktop, unless it is an app.
        assert!(end(number.into(), start, true).unwrap_err().contains("desktop"));
        assert!(end(std::process::id().into(), 0, true).is_err() && end(u64::from(number) + (1 << 32), start, true).is_err());
        assert!(child.try_wait().unwrap().is_none(), "it still runs");
        signal(number, start, libc::SIGTERM).unwrap();
        assert!(!child.wait().unwrap().success());
        assert!(signal(number, start, libc::SIGKILL).is_err());
    }

    #[test]
    fn a_look_at_this_computer_costs_little() {
        let first = list().unwrap();
        let me = u64::from(std::process::id());
        let mine = first["processes"].as_array().unwrap().iter().find(|one| one["id"] == me).unwrap().clone();
        assert!(mine["memory"].as_u64().unwrap() > 0 && mine["group"] == DESKTOP);
        assert!(first["memory"].as_u64() >= first["free"].as_u64() && first["time"].as_u64() >= first["busy"].as_u64());
        let time = || {
            let mut now = unsafe { std::mem::zeroed::<libc::timespec>() };
            unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut now) };
            now.tv_sec * 1_000_000 + now.tv_nsec / 1000
        };
        let before = time();
        for _ in 0..20 {
            list().unwrap();
        }
        let count = first["processes"].as_array().unwrap().len();
        eprintln!("{} µs of processor time for one look at {count} processes", (time() - before) / 20);
    }
}
