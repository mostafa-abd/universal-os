//! Gives every app a group of processes of its own. Apps from Flathub bring one. All others are
//! moved into one that systemd makes for the user, whichever way they were started. Without a group
//! nothing about an app can be changed, so everything else here begins with this.

use crate::cgroup;
use crate::processes::{self, Process};
use crate::run::{run, Answer};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

/// Not "app-…": the portals would look for an app of that name, and ask other questions than now.
const NAME: &str = "uos-app-";
const SERVICE: [&str; 4] = ["call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager"];
/// More processes than this go in several steps.
const MOST: usize = 200;
/// How often and how long is looked whether they have moved. Most of the time the first look is enough.
const ROUNDS: u32 = 100;
const ROUND: Duration = Duration::from_millis(20);

fn unit(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or_default()
}

/// Whether systemd made this group for one app.
fn is_own(path: &str) -> bool {
    path.contains("/user@") && path.contains("/app.slice/") && unit(path).ends_with(".scope")
}

fn ask(method: &str, words: &[String]) -> Answer<String> {
    let all: Vec<&str> = ["--user", "--timeout=3"].into_iter().chain(SERVICE).chain([method]).chain(words.iter().map(String::as_str)).collect();
    run("busctl", &all, 5)
}

/// Moves processes of the user into a new group, and returns when they are there. The group goes with
/// the last one of them.
fn make(numbers: &[u32]) -> Answer<()> {
    make_in("app.slice", NAME, numbers)
}

fn make_in(slice: &str, kind: &str, numbers: &[u32]) -> Answer<()> {
    static LAST: AtomicU32 = AtomicU32::new(0);
    let first = numbers.first().ok_or("There is nothing to move")?;
    let name = format!("{kind}{first}-{}-{}.scope", std::process::id(), LAST.fetch_add(1, Ordering::Relaxed));
    let mut words: Vec<String> = ["ssa(sv)a(sa(sv))", &name, "fail", "8", "PIDs", "au", &numbers.len().to_string()].map(str::to_owned).into();
    words.extend(numbers.iter().map(u32::to_string));
    // Delegate: the bridge changes the group itself, which systemd then leaves as it is.
    let more = format!("Slice s {slice} Delegate b true CollectMode s inactive-or-failed CPUWeight t 100 IOWeight t 100 IOAccounting b true MemoryAccounting b true 0");
    words.extend(more.split(' ').map(str::to_owned));
    ask("StartTransientUnit", &words)?;
    if arrive(&name, numbers, cgroup::path_of) { Ok(()) } else { Err("The computer took too long to make a group".into()) }
}

/// systemd answers before it has moved anything. What a program starts until then would stay behind, in the
/// group of the desktop: nobody would close it when the memory is full, and it could never sleep.
fn arrive(name: &str, numbers: &[u32], place: impl Fn(u32) -> String) -> bool {
    let is_there = |number: &u32| {
        let path = place(*number);
        // One that has ended is nowhere.
        path.is_empty() || unit(&path) == name
    };
    for _ in 0..ROUNDS {
        if numbers.iter().all(is_there) {
            return true;
        }
        std::thread::sleep(ROUND);
    }
    false
}

/// Whether an app was moved here, and it did not come by itself.
pub fn is_given(path: &str) -> bool {
    unit(path).starts_with(NAME)
}

/// Moves the desktop out of the apps. systemd-oomd closes the ones there when swap is full.
pub fn take_out(path: &str) -> Answer<()> {
    cgroup::numbers(path).chunks(MOST).try_for_each(|numbers| make_in("session.slice", "uos-desktop-", numbers))
}

/// The kernel only shows what somebody asked for. Apps from Flathub did not ask.
fn complete(path: &str) {
    let folder = cgroup::folder(path);
    if folder.join("cpu.weight").exists() && folder.join("io.stat").exists() {
        return;
    }
    let words = ["sba(sv)", unit(path), "true", "3", "CPUWeight", "t", "100", "IOAccounting", "b", "true", "MemoryAccounting", "b", "true"].map(str::to_owned);
    if let Err(reason) = ask("SetUnitProperties", &words) {
        eprintln!("The group {} is not complete: {reason}", unit(path));
    }
}

/// Called with an app that waits until it is in its group, so everything it does counts there.
pub fn catch(number: u32) {
    if let Err(reason) = make(&[number]) {
        eprintln!("An app starts without a group of its own: {reason}");
    }
}

/// The program that opens Windows apps belongs to the app that it opens.
fn is_part(one: &str, app: &str) -> bool {
    one == app || (one == "wine" && app.starts_with("wine:"))
}

struct Sorted {
    /// Groups with nothing but this app in them.
    whole: Vec<String>,
    /// Its processes that are in a place with others.
    strays: Vec<u32>,
    /// Groups in which it works together with a program of the system, such as "sudo" in a terminal.
    mixed: Vec<String>,
}

fn sort(app: &str, all: &[(u32, &str, &str)]) -> Sorted {
    let mut places: BTreeMap<&str, Vec<(u32, &str)>> = BTreeMap::new();
    for (number, group, path) in all {
        places.entry(path).or_default().push((*number, group));
    }
    let mut sorted = Sorted { whole: Vec::new(), strays: Vec::new(), mixed: Vec::new() };
    for (path, there) in places {
        if !there.iter().any(|(_, group)| *group == app) {
            continue;
        }
        if app == "android" || (is_own(path) && there.iter().all(|(_, group)| is_part(group, app))) {
            sorted.whole.push(path.to_owned());
        } else if is_own(path) && there.iter().any(|(_, group)| ["system", "other", "desktop"].contains(group)) {
            sorted.mixed.push(path.to_owned());
        } else if !path.contains("app-flatpak-") {
            // What an app from Flathub shares its sandbox with stays together.
            sorted.strays.extend(there.iter().filter(|(_, group)| *group == app).map(|(number, _)| *number));
        }
    }
    sorted
}

fn look(app: &str) -> Sorted {
    let all: Vec<Process> = processes::all();
    let places: Vec<String> = all.iter().map(|one| cgroup::path_of(one.number)).collect();
    let all: Vec<(u32, &str, &str)> = all.iter().zip(&places).map(|(one, path)| (one.number, one.group.as_str(), path.as_str())).collect();
    sort(app, &all)
}

/// The groups that belong to this app alone, after its processes were moved there. Empty when that
/// is not possible, and then the app never sleeps.
pub fn of(app: &str) -> Vec<String> {
    let mut found = look(app);
    // Also of an app that cannot sleep, no part stays in the group of the desktop.
    if !found.strays.is_empty() {
        for numbers in found.strays.chunks(MOST) {
            if let Err(reason) = make(numbers) {
                eprintln!("{app} has no group of its own: {reason}");
                return Vec::new();
            }
        }
        found = look(app);
    }
    if !found.mixed.is_empty() {
        // When the memory is full, the notice still says which app it was.
        super::full::remember(app, &found.mixed);
        super::full::remember(app, &found.whole);
        return Vec::new();
    }
    // One that is still among others could not sleep, and the rest would wait for it.
    if !found.strays.is_empty() {
        return Vec::new();
    }
    if app != "android" {
        found.whole.iter().for_each(|path| complete(path));
    }
    found.whole
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "/user.slice/user-1000.slice/session-1.scope";

    fn scope(name: &str) -> String {
        format!("/user.slice/user-1000.slice/user@1000.service/app.slice/{name}.scope")
    }

    #[test]
    fn an_app_is_found_wherever_its_processes_are() {
        let (own, shared, gimp) = (scope("uos-app-5-1-0"), scope("uos-app-9-1-1"), scope("app-flatpak-org.gimp.GIMP-7"));
        let all = [
            (1, "desktop", SESSION), (2, "browser", SESSION), (3, "browser", SESSION), (4, "browser", own.as_str()),
            (5, "terminal", shared.as_str()), (6, "browser", shared.as_str()), (7, "flatpak:org.gimp.GIMP", gimp.as_str()),
        ];
        let browser = sort("browser", &all);
        assert_eq!((browser.whole, browser.strays), (vec![own.clone()], vec![2, 3, 6]));
        // The terminal started the browser, so its group is not its own until that has moved.
        let terminal = sort("terminal", &all);
        assert_eq!((terminal.whole.len(), terminal.strays), (0, vec![5]));
        assert_eq!(sort("flatpak:org.gimp.GIMP", &all).whole, [gimp.as_str()]);
        assert!(sort("player", &all).whole.is_empty());
        // Nothing is taken away from a program that belongs to somebody else.
        let all = [(1, "terminal", own.as_str()), (2, "system", own.as_str())];
        let terminal = sort("terminal", &all);
        assert!(terminal.whole.is_empty() && terminal.strays.is_empty());
        assert_eq!(terminal.mixed, [own.as_str()]);
        // A part of it that was left with the desktop goes out of there all the same.
        let all = [(1, "terminal", own.as_str()), (2, "system", own.as_str()), (3, "terminal", SESSION), (4, "desktop", SESSION)];
        let terminal = sort("terminal", &all);
        assert_eq!((terminal.mixed, terminal.strays), (vec![own.clone()], vec![3]));
    }

    #[test]
    fn an_app_goes_on_only_in_its_own_group() {
        let name = "uos-app-5-1-0.scope";
        let looks = std::cell::Cell::new(0);
        let place = |number: u32| {
            looks.set(looks.get() + 1);
            // The first has ended, and systemd takes a moment for the second.
            if number == 4 { String::new() } else if looks.get() < 6 { SESSION.to_owned() } else { scope("uos-app-5-1-0") }
        };
        assert!(arrive(name, &[4, 5], place));
        assert!(looks.get() >= 6);
        assert!(arrive(name, &[4], |_| String::new()));
        assert!(!arrive(name, &[5], |_| SESSION.to_owned()), "it never came");
    }

    #[test]
    fn a_windows_app_has_its_helper_with_it() {
        let (one, two) = (scope("app-flatpak-org.winehq.Wine-8"), scope("app-flatpak-org.winehq.Wine-9"));
        let all = [(1, "wine", one.as_str()), (2, "wine:npp", one.as_str()), (3, "wine:npp", two.as_str()), (4, "wine:other", two.as_str())];
        let found = sort("wine:npp", &all);
        // Two apps in one sandbox are left alone, and nothing is taken out of it.
        assert_eq!((found.whole, found.strays), (vec![one], vec![]));
    }

    #[test]
    fn android_is_one_group() {
        let all = [(1, "android", "/lxc.payload.waydroid"), (2, "android", "/lxc.payload.waydroid/a")];
        assert_eq!(sort("android", &all).whole.len(), 2);
    }
}
