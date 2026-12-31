//! When an app takes all the memory, systemd-oomd closes it before the whole computer stands still.
//! It knows only groups of processes, so here the group gets back the name of its app.

use super::{checks, listen, scopes};
use crate::{attributes, cgroup, processes};
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::CString;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::OpenOptionsExt;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The groups that apps had, also a moment after they are gone.
static GROUPS: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());
/// Far more than there are apps open at the same time.
const MOST: usize = 500;

pub fn remember(app: &str, groups: &[String]) {
    let mut known = GROUPS.lock().unwrap();
    if known.len() > MOST {
        known.retain(|path, _| cgroup::folder(path).exists());
    }
    known.extend(groups.iter().map(|path| (path.clone(), app.to_owned())));
}

/// The group in a line of "gdbus monitor", when it says that one was closed.
fn closed(line: &str) -> Option<&str> {
    let path = line.split_once("org.freedesktop.oom1.Manager.Killed ('")?.1.split_once('\'')?.0;
    Some(path.trim_start_matches('/'))
}

/// The app of a group of this user. Empty when only the group is known.
fn app_of(path: &str, user: u32, known: &BTreeMap<String, String>) -> Option<String> {
    if !path.contains(&format!("/user@{user}.service/")) {
        return None;
    }
    let unit = path.rsplit('/').next().unwrap_or_default();
    Some(known.get(&format!("/{path}")).cloned().or_else(|| listen::app_in(unit)).unwrap_or_default())
}

/// systemd-oomd reads this at a group. While apps only wait for memory, it never closes one that has it.
/// When swap is full, it counts only at groups of root.
const NEVER: &str = "user.oomd_omit";

/// The group of the desktop among those of the apps. The browser that shows it moves itself there, soon
/// after it starts. `parents` are the processes with the one that started each of them.
fn group_of_desktop(desktop: u32, parents: impl IntoIterator<Item = (u32, u32)>, group: impl Fn(u32) -> String) -> Option<String> {
    let is_there = |path: &String| path.contains("/app.slice/") && !scopes::is_given(path);
    let own = Some(group(desktop)).filter(is_there);
    own.or_else(|| parents.into_iter().filter(|(_, parent)| *parent == desktop).map(|(number, _)| group(number)).find(is_there))
}

fn parents() -> impl Iterator<Item = (u32, u32)> {
    let numbers = fs::read_dir("/proc").into_iter().flatten().flatten().filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok());
    numbers.filter_map(|number| {
        let about = fs::read_to_string(format!("/proc/{number}/stat")).ok()?;
        // The name before it can contain anything.
        Some((number, about.rsplit_once(')')?.1.split_whitespace().nth(1)?.parse().ok()?))
    })
}

/// The desktop must not be closed as one of the apps, so it goes to a place where systemd-oomd does not
/// look. Where that is not possible it gets the mark, which can go when systemd changes something.
pub fn keep_open(desktop: u32) {
    // A process that begins or ends just then stays behind, so an earlier place is looked at again.
    let mut places = BTreeSet::new();
    let mut last = String::new();
    for round in 0u32.. {
        places.extend(group_of_desktop(desktop, parents(), cgroup::path_of));
        places.retain(|path| !cgroup::numbers(path).is_empty());
        for path in &places {
            let Err(reason) = scopes::take_out(path) else { continue };
            let folder = cgroup::folder(path);
            let is_marked = attributes::read(&folder, NEVER).as_deref() == Some("1") || attributes::write(&folder, NEVER, "1").is_ok();
            if *path != last {
                eprintln!("The desktop stays among the apps for now, {}: {reason}", if is_marked { "with a mark" } else { "without a mark" });
                last.clone_from(path);
            }
        }
        std::thread::sleep(Duration::from_secs(if round < 60 { 1 } else { 30 }));
    }
}

/// `tell` gets the name of each app that was closed because the memory was full.
pub fn listen(tell: impl Fn(&str) + Send + Sync + 'static) {
    let tell = std::sync::Arc::new(move |path: &str| {
        // The kernel and systemd-oomd can both have closed it.
        static LAST: Mutex<Option<(String, Instant)>> = Mutex::new(None);
        let mut last = LAST.lock().unwrap();
        if last.as_ref().is_some_and(|(before, at)| before == path && at.elapsed() < Duration::from_secs(30)) {
            return;
        }
        if let Some(app) = app_of(path, unsafe { libc::getuid() }, &GROUPS.lock().unwrap()) {
            eprintln!("The memory was full, so this app was closed: {}", if app.is_empty() { path } else { &app });
            tell(&app);
        }
        *last = Some((path.to_owned(), Instant::now()));
    });
    let other = std::sync::Arc::clone(&tell);
    std::thread::spawn(move || listen_to_kernel(&*other));
    loop {
        let child = Command::new("gdbus")
            .args(["monitor", "--system", "--dest", "org.freedesktop.oom1", "--object-path", "/org/freedesktop/oom1"])
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
        if let Ok(mut child) = child {
            for line in child.stdout.take().into_iter().flat_map(|output| BufReader::new(output).lines().map_while(Result::ok)) {
                if let Some(path) = closed(&line) {
                    tell(path);
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        std::thread::sleep(Duration::from_secs(10));
    }
}

/* ---------- When the kernel was faster ---------- */

/// How many processes the kernel has ended for memory in a group and those below it.
fn kills_in(text: &str) -> u64 {
    text.lines().find_map(|line| line.strip_prefix("oom_kill ")?.trim().parse().ok()).unwrap_or(0)
}

/// The groups that are gone since `before`. One that only lost a part of it, such as a page of the
/// browser, is still there.
fn gone(before: &BTreeSet<String>, now: &BTreeSet<String>) -> Vec<String> {
    before.difference(now).cloned().collect()
}

/// An app can take the last memory within seconds. Then the kernel ends it before systemd-oomd looks.
/// Nothing runs here until a group comes or goes, or the kernel has counted something.
fn listen_to_kernel(tell: &dyn Fn(&str)) {
    let user = unsafe { libc::getuid() };
    let apps = format!("user.slice/user-{user}.slice/user@{user}.service/app.slice");
    let folder = cgroup::folder(&apps);
    let open = || {
        let all = fs::read_dir(&folder).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok());
        // systemd takes an empty group away a moment later.
        all.filter(|name| name.ends_with(".scope") && cgroup::read(&format!("{apps}/{name}"), "cgroup.events").contains("populated 1")).collect::<BTreeSet<_>>()
    };
    let kills = || kills_in(&cgroup::read(&apps, "memory.events"));
    let file = unsafe { libc::inotify_init1(libc::IN_CLOEXEC) };
    if file < 0 {
        return;
    }
    let mut news = unsafe { File::from_raw_fd(file) };
    for (path, signs) in [(folder.clone(), libc::IN_CREATE | libc::IN_DELETE), (folder.join("memory.events"), libc::IN_MODIFY)] {
        let Ok(path) = CString::new(path.as_os_str().as_bytes()) else { return };
        if unsafe { libc::inotify_add_watch(file, path.as_ptr(), signs) } < 0 {
            return eprintln!("What the kernel closes is not known: {}", std::io::Error::last_os_error());
        }
    }
    let (mut before, mut count) = (open(), kills());
    let mut room = [0; 4096];
    while let Ok(1..) = news.read(&mut room) {
        if kills() == count {
            // A new group is empty at first.
            std::thread::sleep(Duration::from_millis(300));
            if kills() == count {
                before = open();
                continue;
            }
        }
        std::thread::sleep(Duration::from_secs(1));
        let now = open();
        for name in gone(&before, &now) {
            tell(&format!("{apps}/{name}"));
        }
        (before, count) = (now, kills());
    }
}

/* ---------- Before it is full ---------- */

/// The kernel tells when programs have waited for memory for 0.3 of 2 seconds. Nothing runs here until then.
const WAITS: &[u8] = b"some 300000 2000000\0";
/// An app that wakes up waits for a moment too. So it counts only when the kernel says it this often in that time.
const TIMES: usize = 3;
const WITHIN: Duration = Duration::from_secs(10);
/// How long nothing more is said after a warning.
const QUIET: Duration = Duration::from_secs(5 * 60);

/// Whether the waiting goes on. `before` holds when the kernel said it lately.
fn goes_on(before: &mut Vec<Instant>, now: Instant) -> bool {
    before.retain(|at| now - *at < WITHIN);
    before.push(now);
    before.len() >= TIMES
}

/// The app that has most of the memory, also in zram. `all` are the groups of processes and their bytes.
fn biggest(all: impl IntoIterator<Item = (String, u64)>) -> Option<(String, u64)> {
    let mut apps = BTreeMap::new();
    for (app, bytes) in all {
        // Nobody can quit these.
        if !["desktop", "system", "other"].contains(&app.as_str()) {
            *apps.entry(app).or_insert(0) += bytes;
        }
    }
    apps.into_iter().max_by_key(|(_, bytes)| *bytes)
}

/// While memory runs out, `tell` hears which app has most of it and how many bytes. Then the person can
/// close something and save it before, and systemd-oomd does not have to choose.
pub fn warn(tell: impl Fn(&str, u64)) {
    let file = fs::OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open("/proc/pressure/memory");
    let file = match file.and_then(|mut file| file.write_all(WAITS).map(|()| file)) {
        Ok(file) => file,
        Err(error) => return eprintln!("Nobody is warned before the memory is full: {error}"),
    };
    let mut before = Vec::new();
    loop {
        let mut one = libc::pollfd { fd: file.as_raw_fd(), events: libc::POLLPRI, revents: 0 };
        if unsafe { libc::poll(&mut one, 1, -1) } < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return;
        }
        if one.revents & libc::POLLERR != 0 {
            return;
        }
        if !goes_on(&mut before, Instant::now()) || !checks::is_tight() {
            continue;
        }
        let (app, bytes) = biggest(processes::all().into_iter().map(|one| (one.group, one.memory * 1024))).unwrap_or_default();
        eprintln!("The memory is almost full. Most of it has: {}, {} MB", if app.is_empty() { "nobody we know" } else { app.as_str() }, bytes >> 20);
        tell(&app, bytes);
        std::thread::sleep(QUIET);
        before.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_wait_is_no_reason_to_warn() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut before = Vec::new();
        assert!(!goes_on(&mut before, at(0)) && !goes_on(&mut before, at(2)));
        assert!(!goes_on(&mut before, at(11)), "the first one is long ago");
        assert!(goes_on(&mut before, at(11)));
    }

    #[test]
    fn the_app_with_most_of_the_memory_is_named() {
        let some = |name: &str, bytes| (name.to_owned(), bytes);
        let all = [some("desktop", 5000), some("flatpak:com.microsoft.Edge", 900), some("browser", 1000), some("flatpak:com.microsoft.Edge", 400), some("system", 9000), some("other", 9000)];
        assert_eq!(biggest(all), Some(some("flatpak:com.microsoft.Edge", 1300)));
        assert_eq!(biggest([some("system", 5)]), None);
    }

    #[test]
    fn the_app_that_was_closed_has_a_name() {
        let apps = "user.slice/user-1000.slice/user@1000.service/app.slice";
        let known = BTreeMap::from([(format!("/{apps}/uos-app-7-1-0.scope"), "browser".to_owned())]);
        let app = |unit: &str, start: &str| {
            let line = format!("/org/freedesktop/oom1: org.freedesktop.oom1.Manager.Killed ('{start}{apps}/{unit}', 'memory-pressure')");
            app_of(closed(&line).unwrap(), 1000, &known)
        };
        assert_eq!(app("uos-app-7-1-0.scope", "/").as_deref(), Some("browser"));
        assert_eq!(app("uos-app-7-1-0.scope", "").as_deref(), Some("browser"));
        assert_eq!(app("app-flatpak-org.gimp.GIMP-812.scope", "/").as_deref(), Some("flatpak:org.gimp.GIMP"));
        assert_eq!(app("uos-app-9-1-0.scope", "/").as_deref(), Some(""), "it was closed before it was known");
        assert_eq!(app_of("user.slice/user-1001.slice/user@1001.service/app.slice/uos-app-7-1-0.scope", 1000, &known), None, "the app of somebody else");
        assert_eq!(closed("The name org.freedesktop.oom1 is owned by :1.4"), None);
        assert_eq!(closed("/org/freedesktop/oom1: org.freedesktop.DBus.Properties.PropertiesChanged ('x', {}, [])"), None);
    }

    #[test]
    fn the_desktop_is_found_between_the_apps() {
        let group = |number: u32| if number == 7 { "/user.slice/app.slice/app-x-7.scope".to_owned() } else { "/user.slice/session-1.scope".to_owned() };
        assert_eq!(group_of_desktop(7, [], group), Some(group(7)));
        assert_eq!(group_of_desktop(3, [(5, 3), (7, 3)], group), Some(group(7)));
        assert_eq!(group_of_desktop(3, [(7, 4)], group), None, "the browser of the person");
        assert_eq!(group_of_desktop(3, [(7, 3)], |_| "/user.slice/app.slice/uos-app-7-1-0.scope".to_owned()), None, "an app that the page has started");
        assert!(parents().any(|(number, _)| number == std::process::id()));
    }

    #[test]
    fn an_app_that_the_kernel_ended_is_known() {
        assert_eq!(kills_in("low 0\nmax 0\noom 0\noom_kill 3\noom_group_kill 1\n"), 3);
        assert_eq!(kills_in(""), 0);
        let set = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect::<BTreeSet<_>>();
        assert_eq!(gone(&set(&["a.scope", "b.scope"]), &set(&["b.scope", "c.scope"])), ["a.scope"]);
        assert!(gone(&set(&["b.scope"]), &set(&["b.scope"])).is_empty(), "only a page of it");
    }
}
