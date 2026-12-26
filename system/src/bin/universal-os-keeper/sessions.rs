//! Whose desktop is open. Each person has a desktop of their own on a console of their own, and
//! systemd runs it. Several can be open at the same time. Only one is shown, and the others are
//! locked. The first account has "universal-os.service", which also starts with the computer.

use crate::{family, safe, slow_keys};
use crate::people::{self, Person, FIRST, GUEST};
use crate::run::{run, Answer};
use std::fs;
use std::os::fd::AsRawFd;
use std::path::Path;

const FOLDER: &str = "/run/universal-os";
const VT_ACTIVATE: libc::c_ulong = 0x5606;

fn unit(person: &Person) -> String {
    if person.uid == FIRST { "universal-os.service".into() } else { format!("universal-os-user@{}.service", person.user) }
}

/// The second console is for text, see logind.conf.
fn console(uid: u32) -> u32 {
    if uid == FIRST { 1 } else { uid - FIRST + 2 }
}

pub fn is_on(person: &Person) -> bool {
    run("systemctl", &["is-active", "--quiet", &unit(person)], 10).is_ok()
}

/* ---------- Lock ---------- */

pub fn is_locked(uid: u32) -> bool {
    fs::exists(people::locked_file(uid)).unwrap_or(true)
}

/// While this file is there, somebody has used the desktop since it started, and may have left
/// open work in it.
fn used_file(uid: u32) -> String {
    format!("{FOLDER}/used-{uid}")
}

fn write(path: &str) -> Answer<()> {
    fs::create_dir_all(FOLDER).and_then(|()| fs::write(path, "")).map_err(|error| error.to_string())
}

fn remove(path: &str) -> Answer<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    }
}

/// The bridge of this person sees the file and covers the desktop.
pub fn lock(uid: u32) -> Answer<()> {
    // A screen that waits for its first password can be locked again, and nobody has used it by that.
    if !is_locked(uid) {
        write(&used_file(uid))?;
    }
    write(&people::locked_file(uid))
}

/// Whether the person was here since the computer has started, or since they have logged out.
pub fn was_used(uid: u32) -> bool {
    Path::new(&used_file(uid)).exists()
}

pub fn open(uid: u32) -> Answer<()> {
    write(&used_file(uid))?;
    remove(&people::locked_file(uid))
}

/// The programs that cover the desktop of this person. There is one, or none.
fn covers(uid: u32) -> Vec<i32> {
    let folders = fs::read_dir("/proc").into_iter().flatten().flatten().map(|entry| entry.path());
    let found = folders.filter_map(|folder| {
        let read = |name: &str| fs::read_to_string(folder.join(name)).unwrap_or_default();
        let number = folder.file_name()?.to_str()?.parse::<i32>().ok()?;
        (read("comm").trim() == "lock" && owner_in(&read("status")) == Some(uid)).then_some(number)
    });
    found.collect()
}

pub fn is_covered(uid: u32) -> bool {
    !covers(uid).is_empty()
}

/// The program that covers the desktop is started again, sees that it is open, and ends.
fn end_cover(uid: u32) {
    for number in covers(uid) {
        unsafe { libc::kill(number, libc::SIGTERM) };
    }
}

/// "Uid:	1001	1001	1001	1001" in /proc/<number>/status.
fn owner_in(status: &str) -> Option<u32> {
    status.lines().find_map(|line| line.strip_prefix("Uid:"))?.split_whitespace().next()?.parse().ok()
}

/* ---------- Changing the person ---------- */

fn show_console(number: u32) -> Answer<()> {
    let console = fs::File::open("/dev/tty0").map_err(|error| error.to_string())?;
    let done = unsafe { libc::ioctl(console.as_raw_fd(), VT_ACTIVATE, libc::c_ulong::from(number)) };
    if done == 0 { Ok(()) } else { Err(format!("The display did not change ({})", std::io::Error::last_os_error())) }
}

/// Whether the desktop of this person is the one on the displays.
pub fn is_shown(uid: u32) -> bool {
    fs::read_to_string("/sys/class/tty/tty0/active").is_ok_and(|name| name.trim() == format!("tty{}", console(uid)))
}

fn follow_keys(uid: u32) {
    if let Err(reason) = slow_keys::follow(uid) {
        eprintln!("The keys are still the ones of somebody else: {reason}");
    }
}

/// What the unit of a person says beyond the common one.
fn settings_of(person: &Person) -> String {
    let number = console(person.uid);
    let more = if person.uid == GUEST { "[Unit]\nRequires=home-guest.mount\nAfter=home-guest.mount\n\n" } else { "" };
    format!("{more}[Service]\nTTYPath=/dev/tty{number}\nUtmpIdentifier=tty{number}\n{}", family::unit_line(person))
}

fn settings_folder(user: &str) -> String {
    format!("/etc/systemd/system/universal-os-user@{user}.service.d")
}

fn prepare(person: &Person) -> Answer<()> {
    if person.uid == FIRST {
        return Ok(());
    }
    family::write_policy(person)?;
    let folder = settings_folder(&person.user);
    let file = Path::new(&folder).join("account.conf");
    let text = settings_of(person);
    if fs::read_to_string(&file).is_ok_and(|old| old == text) {
        return Ok(());
    }
    fs::create_dir_all(&folder).and_then(|()| safe::write(&file, text.as_bytes(), 0o644)).map_err(|error| error.to_string())?;
    run("systemctl", &["daemon-reload"], 60).map(drop)
}

fn start(person: &Person) -> Answer<()> {
    prepare(person)?;
    let _ = run("systemctl", &["reset-failed", &unit(person)], 10);
    run("systemctl", &["start", "--no-block", &unit(person)], 20).map(drop)
}

/// Locks what others have open. A desktop that nobody has used only takes memory, so it ends.
fn cover_others(person: &Person) -> Answer<Vec<Person>> {
    let mut unused = Vec::new();
    for other in people::all().into_iter().filter(|other| other.uid != person.uid) {
        if !is_on(&other) {
            continue;
        }
        if !is_locked(other.uid) {
            lock(other.uid)?;
        } else if !was_used(other.uid) {
            unused.push(other);
        }
    }
    Ok(unused)
}

/// The person has given their password on the screen of `from`. Returns whether that is another one.
pub fn enter(person: &Person, from: u32) -> Answer<bool> {
    let unused = cover_others(person)?;
    open(person.uid)?;
    family::follow(person);
    if person.uid == from {
        return Ok(false);
    }
    if is_on(person) {
        end_cover(person.uid);
    } else {
        start(person)?;
    }
    show_console(console(person.uid))?;
    follow_keys(person.uid);
    for other in unused {
        let _ = run("systemctl", &["stop", "--no-block", &unit(&other)], 20);
    }
    eprintln!("The desktop of number {} is shown", person.uid);
    Ok(true)
}

/// Shows the locked screen of the first account, where everybody can sign in. A program of the person
/// in front of `from` can send wrong passwords all the time, and then nobody gets past that screen.
/// Nothing ends and nothing opens by that.
pub fn show_first(from: u32) -> Answer<()> {
    if from == FIRST || !is_locked(from) {
        return Err("Unknown request".into());
    }
    show_first_locked()
}

fn show_first_locked() -> Answer<()> {
    let first = people::by_number(FIRST).ok_or("There is no first account")?;
    if is_on(&first) {
        if !is_locked(FIRST) {
            lock(FIRST)?;
        }
    } else {
        write(&people::locked_file(FIRST))?;
        remove(&used_file(FIRST))?;
        start(&first)?;
    }
    show_console(1)?;
    follow_keys(FIRST);
    Ok(())
}

/// Each start counts for the limit in the unit, also this one, which somebody wants. After a few in a
/// minute the desktop would not come back.
fn begin_again(unit: &str, systemctl: impl Fn(&[&str]) -> Answer<()>) -> Answer<()> {
    let _ = systemctl(&["reset-failed", unit]);
    systemctl(&["restart", "--no-block", unit])
}

/// Ends the desktop of a person with all apps in it, and asks who is next.
pub fn leave(person: &Person) -> Answer<()> {
    if person.uid == FIRST {
        write(&people::locked_file(FIRST))?;
        remove(&used_file(FIRST))?;
        return begin_again(&unit(person), |args| run("systemctl", args, 20).map(drop));
    }
    show_first_locked()?;
    end(person)
}

/// The desktop of this person does not start, and systemd has given up. Nobody is left in front of
/// a black display.
pub fn come_back(user: &str) {
    let Some(person) = people::all().into_iter().find(|person| person.user == user) else { return };
    eprintln!("The desktop of number {} did not start", person.uid);
    if person.uid != FIRST && is_shown(person.uid) {
        if let Err(reason) = leave(&person) {
            eprintln!("The desktop of the first account is not shown: {reason}");
        }
    }
}

/// Where universal-os-shares puts folders of other computers, one place for each person.
const SERVERS: &str = "/run/universal-os-shares";

/// The folders of servers that a person has connected. The next one with the same number, such as the
/// next guest, would be let in with the password of this one.
pub fn leave_servers(uid: u32) {
    for place in fs::read_dir(Path::new(SERVERS).join(uid.to_string())).into_iter().flatten().flatten().map(|entry| entry.path()) {
        // The keeper has a view of its own of what is mounted, and here the one of everybody counts.
        let done = run("umount", &["--namespace", "1", "--lazy", "--no-canonicalize", &place.to_string_lossy()], 20);
        if let Err(reason) = done.and_then(|_| fs::remove_dir(&place).map_err(|error| error.to_string())) {
            eprintln!("A folder of a server is still connected for number {uid}: {reason}");
        }
    }
}

/// Ends the desktop of a person, wherever it is shown.
pub fn end(person: &Person) -> Answer<()> {
    run("systemctl", &["stop", &unit(person)], 100).map(drop)?;
    let _ = run("loginctl", &["terminate-user", &person.user], 20);
    leave_servers(person.uid);
    remove(&used_file(person.uid))?;
    remove(&people::locked_file(person.uid))
}

pub fn forget(person: &Person) {
    let _ = fs::remove_dir_all(settings_folder(&person.user));
    let _ = run("systemctl", &["daemon-reload"], 60);
}

/// Whether a program of this person runs.
pub fn has_programs(uid: u32) -> bool {
    let folders = fs::read_dir("/proc").into_iter().flatten().flatten().map(|entry| entry.path().join("status"));
    folders.filter_map(|file| fs::read_to_string(file).ok()).any(|status| owner_in(&status) == Some(uid))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person(user: &str, uid: u32) -> Person {
        Person { user: user.into(), name: user.into(), uid, gid: uid, home: format!("/home/{user}") }
    }

    #[test]
    fn everybody_has_a_console_of_their_own() {
        assert_eq!((console(FIRST), console(1001), console(GUEST)), (1, 3, 52));
        assert_eq!((unit(&person("mona", FIRST)), unit(&person("lina-2", 1001))), ("universal-os.service".into(), "universal-os-user@lina-2.service".into()));
        assert_eq!(settings_of(&person("lina", 1001)), "[Service]\nTTYPath=/dev/tty3\nUtmpIdentifier=tty3\nBindReadOnlyPaths=-/etc/universal-os/family/lina.json:/etc/brave/policies/managed/family.json\n");
        assert!(settings_of(&person("guest", GUEST)).starts_with("[Unit]\nRequires=home-guest.mount\n"));
    }

    #[test]
    fn signing_out_is_no_failure() {
        // As systemd counts: "reset-failed" begins anew, and the sixth start in a minute is refused.
        let starts = std::cell::Cell::new(1);
        let systemctl = |args: &[&str]| {
            starts.set(if args[0] == "reset-failed" { 0 } else { starts.get() + 1 });
            if starts.get() > 5 { Err("start-limit-hit".into()) } else { Ok(()) }
        };
        assert!((0..20).all(|_| begin_again("universal-os.service", systemctl).is_ok()));
    }

    #[test]
    fn the_first_screen_is_shown_only_from_another_locked_one() {
        assert!(show_first(FIRST).is_err());
        assert!(show_first(4_000_000).is_err(), "a screen that is not locked");
    }

    #[test]
    fn the_common_unit_is_there() {
        let units = Path::new(env!("CARGO_MANIFEST_DIR")).join("../image/config/includes.chroot/etc/systemd/system");
        let ours = fs::read_to_string(units.join("universal-os-user@.service")).unwrap();
        assert!(ours.contains("\nUser=%i\n"));
        assert!(ours.contains("\nOnFailure=universal-os-back@%i.service\n") && units.join("universal-os-back@.service").exists());
        let mount = fs::read_to_string(units.join("home-guest.mount")).unwrap();
        assert!(mount.contains(&format!("uid={GUEST},gid={GUEST}")));
        // Both start the desktop in the same way.
        let first = fs::read_to_string(units.join("universal-os.service")).unwrap();
        for line in first.lines().filter(|line| ["PAMName", "Environment", "WorkingDirectory", "Exec", "Restart", "NoNew", "TTYR", "TTYV", "Standard", "StartLimit"].iter().any(|word| line.starts_with(word))) {
            assert!(ours.lines().any(|other| other == line), "{line}");
        }
    }

    #[test]
    fn owners_of_programs_are_read() {
        assert_eq!(owner_in("Name:\tlock\nUid:\t1001\t1001\t1001\t1001\nGid:\t5\n"), Some(1001));
        assert_eq!(owner_in("Name:\tlock\n"), None);
    }
}
