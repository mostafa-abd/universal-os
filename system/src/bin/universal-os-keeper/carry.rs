//! What belongs to the computer and its people, whatever version of the system runs: users and
//! passwords, networks, paired devices, printers, the clock and the keyboard. Files of the home
//! folder are in a subvolume of their own and need none of this. Whoever goes back to an older
//! version takes these along. The full list is in docs/data.md.

use crate::run::{run, Answer};
use crate::{safe, trial, update};
use serde_json::Value;
use std::ffi::CString;
use std::fs;
use std::io::ErrorKind;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{chown, MetadataExt, PermissionsExt};
use std::path::Path;

/// Files, and folders as a whole.
const CARRIED: [&str; 17] = [
    "etc/NetworkManager/system-connections",
    "var/lib/bluetooth",
    "etc/default/keyboard",
    "etc/default/locale",
    "etc/locale.conf",
    "etc/localtime",
    "etc/timezone",
    "etc/adjtime",
    "etc/hostname",
    "etc/hosts",
    "etc/cups/printers.conf",
    "etc/cups/classes.conf",
    "etc/cups/ppd",
    // The passwords for sharing folders.
    "var/lib/samba/private/passdb.tdb",
    // Or a PIN that was taken away would open the screen again.
    "var/lib/universal-os/pin.json",
    // The keys of saved passwords. Without them the files in the home folders stay closed.
    "var/lib/universal-os/secrets.json",
    // How far the old Windows is. Notes from before its removal would offer the way back to it.
    "var/lib/universal-os/windows",
];

/// What the warden wrote. For these it also counts when there is nothing: the usual firewall has no
/// file, so an older one with an open door would come back.
const OF_THE_WARDEN: [&str; 5] = [
    "var/lib/universal-os/choices.json",
    "etc/universal-os/firewall.d/choices.nft",
    "etc/samba/smb.conf",
    "etc/systemd/resolved.conf.d/universal-os-private.conf",
    "etc/apt/apt.conf.d/70universal-os-proxy",
];
const WARDEN: &str = "usr/libexec/universal-os/warden";

/// Who may do what, and what the locked screen shows. A limit that was taken away, or a start that
/// does not ask who is there, is no file at all, so here too it counts when there is nothing.
const OF_PEOPLE: [&str; 5] = [
    "etc/universal-os/family.json",
    "etc/universal-os/family",
    "var/lib/universal-os/family",
    "var/lib/universal-os/faces",
    "etc/tmpfiles.d/universal-os-locked.conf",
];

/// Takes the settings of `from` to another version. Both are the root folders of a system.
pub fn carry(from: &Path, to: &Path) -> Answer<()> {
    for path in CARRIED {
        take(&from.join(path), &to.join(path)).map_err(|reason| format!("{path}: {reason}"))?;
    }
    // A version without a warden cannot say that something was closed.
    if is_there(&from.join(WARDEN)) {
        OF_THE_WARDEN.iter().try_for_each(|path| take_or_remove(from, to, path))?;
    }
    OF_PEOPLE.iter().try_for_each(|path| take_or_remove(from, to, path))?;
    carry_people(from, to)
}

fn take_or_remove(from: &Path, to: &Path, path: &str) -> Answer<()> {
    let (old, new) = (from.join(path), to.join(path));
    let done = if is_there(&old) { take(&old, &new) } else { remove(&new).map_err(|error| error.to_string()) };
    done.map_err(|reason| format!("{path}: {reason}"))
}

fn remove(path: &Path) -> std::io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(about) if about.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn is_there(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

fn take(from: &Path, to: &Path) -> Answer<()> {
    // Without its folder, the other version has no program for it.
    if !is_there(from) || !to.parent().is_some_and(is_there) {
        return Ok(());
    }
    let new = to.with_file_name("universal-os.new");
    let say = |error: std::io::Error| error.to_string();
    remove(&new).map_err(say)?;
    run("cp", &["--archive", "-T", &from.to_string_lossy(), &new.to_string_lossy()], 60)?;
    settle(&new).map_err(say)?;
    // What was deleted since then has to be gone there too, so nothing is mixed. The power can go here,
    // and that version starts next, so there is always one of the two.
    swap(&new, to).map_err(say)?;
    remove(&new).map_err(say)
}

/// Puts `new` in the place of `to`. What was there has the name of `new` then.
fn swap(new: &Path, to: &Path) -> std::io::Result<()> {
    if !is_there(to) {
        return fs::rename(new, to);
    }
    let name = |path: &Path| CString::new(path.as_os_str().as_bytes());
    let (new, to) = (name(new)?, name(to)?);
    match unsafe { libc::renameat2(libc::AT_FDCWD, new.as_ptr(), libc::AT_FDCWD, to.as_ptr(), libc::RENAME_EXCHANGE) } {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

/// Everything in there is on the disk after this.
fn settle(path: &Path) -> std::io::Result<()> {
    let kind = fs::symlink_metadata(path)?.file_type();
    if kind.is_dir() {
        fs::read_dir(path)?.try_for_each(|entry| settle(&entry?.path()))?;
    }
    if kind.is_dir() || kind.is_file() { fs::File::open(path)?.sync_all() } else { Ok(()) }
}

/* ---------- People ---------- */

fn name_of(line: &str) -> &str {
    line.split(':').next().unwrap_or_default()
}

fn field(line: &str, at: usize) -> &str {
    line.split(':').nth(at).unwrap_or_default()
}

/// The numbers that Debian gives to people and their groups. All others belong to programs.
fn is_of_people(line: &str) -> bool {
    field(line, 2).parse::<u32>().is_ok_and(|number| (1000..60000).contains(&number))
}

fn people(lines: &str) -> Vec<&str> {
    lines.lines().filter(|line| is_of_people(line)).map(name_of).collect()
}

/// `old` with the lines of `names` as they are in `new`. Who is not there any more is taken out.
fn with_lines(old: &str, new: &str, names: &[&str]) -> String {
    let line_of = |name: &str| new.lines().find(|line| name_of(line) == name);
    let mut lines: Vec<&str> = Vec::new();
    for line in old.lines() {
        let name = name_of(line);
        lines.extend(if names.contains(&name) { line_of(name) } else { Some(line) });
    }
    let added = names.iter().filter(|name| !old.lines().any(|line| name_of(line) == **name)).filter_map(|name| line_of(name));
    lines.extend(added.collect::<Vec<_>>());
    lines.iter().map(|line| format!("{line}\n")).collect()
}

/// The groups of programs stay as the version has them, but with the people of now in them. In both
/// files the members are the fourth part of a line.
fn with_members(groups: &str, new: &str, before: &[&str], now: &[&str]) -> String {
    let with = |line: &str| {
        let Some(other) = new.lines().find(|other| name_of(other) == name_of(line)) else { return line.to_owned() };
        let of = |line: &str| -> Vec<String> { field(line, 3).split(',').filter(|name| !name.is_empty()).map(str::to_owned).collect() };
        let mut members = of(line);
        members.retain(|name| !before.contains(&name.as_str()) && !now.contains(&name.as_str()));
        members.extend(of(other).into_iter().filter(|name| now.contains(&name.as_str())));
        let head: Vec<&str> = line.split(':').take(3).collect();
        format!("{}:{}", head.join(":"), members.join(","))
    };
    groups.lines().map(|line| with(line) + "\n").collect()
}

/// The six files about users and groups, in the order of `PEOPLE`.
type Files = [String; 6];
const PEOPLE: [&str; 6] = ["passwd", "shadow", "group", "gshadow", "subuid", "subgid"];

fn merge(old: &Files, new: &Files) -> Files {
    let (before, now) = (people(&old[0]), people(&new[0]));
    let both = |one: &[&'static str], a: &[&str], b: &[&str]| -> Vec<String> {
        let mut all: Vec<String> = Vec::new();
        for name in a.iter().chain(b).chain(one) {
            if !all.iter().any(|known| known == name) {
                all.push((*name).to_owned());
            }
        }
        all
    };
    let users = both(&[], &before, &now);
    let users: Vec<&str> = users.iter().map(String::as_str).collect();
    let secrets = both(&["root"], &before, &now);
    let secrets: Vec<&str> = secrets.iter().map(String::as_str).collect();
    let groups = both(&[], &people(&old[2]), &people(&new[2]));
    let groups: Vec<&str> = groups.iter().map(String::as_str).collect();
    let group = |at: usize| with_members(&with_lines(&old[at], &new[at], &groups), &new[at], &before, &now);
    [
        with_lines(&old[0], &new[0], &users),
        with_lines(&old[1], &new[1], &secrets),
        group(2),
        group(3),
        with_lines(&old[4], &new[4], &users),
        with_lines(&old[5], &new[5], &users),
    ]
}

fn carry_people(from: &Path, to: &Path) -> Answer<()> {
    let read = |root: &Path| PEOPLE.map(|name| fs::read_to_string(root.join("etc").join(name)).unwrap_or_default());
    let (old, new) = (read(to), read(from));
    // Never write files about users that nobody can sign in with.
    if people(&new[0]).is_empty() || new[1].is_empty() || old[0].is_empty() || old[1].is_empty() {
        return Err("The users could not be read".into());
    }
    for ((name, text), old) in PEOPLE.iter().zip(merge(&old, &new)).zip(&old) {
        let file = to.join("etc").join(name);
        if text == *old {
            continue;
        }
        let Ok(about) = fs::symlink_metadata(&file) else { continue };
        safe::write(&file, text.as_bytes(), 0o600)
            .and_then(|()| chown(&file, Some(about.uid()), Some(about.gid())))
            .and_then(|()| fs::set_permissions(&file, fs::Permissions::from_mode(about.mode() & 0o7777)))
            .map_err(|error| format!("{name}: {error}"))?;
    }
    Ok(())
}

/* ---------- Until the restart ---------- */

const UNIT: &str = "universal-os-carry.service";

/// After going back, the version of now runs until the restart, and somebody may still add a
/// network or change a password. The service takes the last state along when the computer turns off.
/// The same after an update or a new driver: if the desktop does not come, the version from before
/// goes on, and the one of now is deleted with everything that only it knows.
pub fn watch() {
    if let Err(reason) = run("systemctl", &["start", UNIT], 20) {
        eprintln!("What changes until the restart is not taken along: {reason}");
    }
}

/// The version that takes the settings along: the normal one when an older one runs until the restart,
/// and the one from before when what was changed has not shown the desktop yet.
fn goes_to(is_old: bool, waits: Option<&Value>, is_kept: impl Fn(&str) -> bool) -> Option<String> {
    if is_old {
        return Some("@".into());
    }
    let before = waits?["before"].as_str().filter(|name| is_kept(name))?;
    Some(format!("@snapshots/{before}"))
}

/// The work of that service, while the computer turns off.
pub fn last() -> bool {
    let work = |version: &str| -> Answer<()> {
        let top = update::Top::open()?;
        carry(Path::new("/"), &top.folder.join(version))
    };
    let Some(version) = goes_to(update::on_old_version(), trial::pending().as_ref(), update::is_kept) else { return true };
    let result = work(&version);
    if let Err(reason) = &result {
        eprintln!("The last settings were not taken along: {reason}");
    }
    result.is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(all: [&str; 6]) -> Files {
        all.map(|text| text.trim_start().lines().map(|line| format!("{}\n", line.trim())).collect())
    }

    /// A version from before there were several accounts gets the group of the standard ones too.
    #[test]
    fn a_standard_account_stays_one() {
        let mut new = now();
        new[2] += "uos-standard:x:1060:ali\n";
        new[3] += "uos-standard:!::ali\n";
        let [_, _, group, gshadow, ..] = merge(&before(), &new);
        assert!(group.contains("uos-standard:x:1060:ali\n") && gshadow.contains("uos-standard:!::ali\n"));
    }

    /// Mona was there from the beginning. Ali came and Old left, and an update brought "newd".
    fn before() -> Files {
        files([
            "root:x:0:0:root:/root:/bin/bash
             lp:x:7:7::/:/x
             mona:x:1000:1000:Mona:/home/mona:/bin/bash
             old:x:1001:1001:Old:/home/old:/bin/bash
             nobody:x:65534:65534::/:/x",
            "root:!:1::
             lp:*:1::
             mona:$old$:1::
             old:$old$:1::",
            "root:x:0:
             video:x:44:mona,old
             kvm:x:104:lp
             mona:x:1000:
             old:x:1001:",
            "video:*::mona,old
             kvm:!::lp
             mona:!::",
            "mona:100000:65536
             old:165536:65536",
            "mona:100000:65536",
        ])
    }

    fn now() -> Files {
        files([
            "root:x:0:0:root:/root:/bin/bash
             lp:x:7:7::/:/x
             mona:x:1000:1000:Mona Adel:/home/mona:/bin/bash
             newd:x:990:990::/:/x
             ali:x:1002:1002:Ali:/home/ali:/bin/bash
             nobody:x:65534:65534::/:/x",
            "root:!:1::
             lp:*:1::
             mona:$new$:2::
             newd:!:2::
             ali:$ali$:2::",
            "root:x:0:
             video:x:44:mona,ali
             kvm:x:104:mona
             newd:x:990:mona
             mona:x:1000:
             ali:x:1002:",
            "video:*::mona,ali
             kvm:!::mona
             mona:!::
             ali:!::",
            "mona:100000:65536
             ali:231072:65536",
            "mona:100000:65536
             ali:231072:65536",
        ])
    }

    #[test]
    fn people_come_along_and_programs_stay() {
        let [passwd, shadow, group, gshadow, subuid, subgid] = merge(&before(), &now());
        let names = |text: &str| text.lines().map(|line| name_of(line).to_owned()).collect::<Vec<_>>();
        assert_eq!(names(&passwd), ["root", "lp", "mona", "nobody", "ali"]);
        assert!(passwd.contains(":Mona Adel:"));
        assert_eq!(names(&shadow), ["root", "lp", "mona", "ali"]);
        assert!(shadow.contains("mona:$new$:2::\n") && !shadow.contains("$old$"));
        assert_eq!(group, "root:x:0:\nvideo:x:44:mona,ali\nkvm:x:104:lp,mona\nmona:x:1000:\nali:x:1002:\n");
        assert_eq!(gshadow, "video:*::mona,ali\nkvm:!::lp,mona\nmona:!::\nali:!::\n");
        assert_eq!(names(&subuid), ["mona", "ali"]);
        assert_eq!(names(&subgid), ["mona", "ali"]);
        // The same people: nothing changes.
        assert_eq!(merge(&now(), &now()), now());
    }

    #[test]
    fn the_version_that_can_start_next_takes_the_settings() {
        let waits = serde_json::json!({ "before": "2026-12-27-1", "update": "new" });
        let to = |is_old, waits| goes_to(is_old, waits, |name| name == "2026-12-27-1");
        assert_eq!(to(false, Some(&waits)).as_deref(), Some("@snapshots/2026-12-27-1"));
        assert_eq!(to(true, Some(&waits)).as_deref(), Some("@"));
        assert_eq!(to(true, None).as_deref(), Some("@"));
        assert_eq!(to(false, None), None);
        assert_eq!(to(false, Some(&serde_json::json!({ "before": "../x" }))), None);
    }

    /// The one who looks stands for the power: whenever it goes, the networks are there.
    #[test]
    fn there_are_networks_at_every_moment() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let base = std::env::temp_dir().join(format!("uos-carry-cut-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (from, to) = (base.join("now/networks"), base.join("then/networks"));
        for folder in [&from, &to] {
            fs::create_dir_all(folder).unwrap();
            (0..300).for_each(|number| fs::write(folder.join(format!("{number}")), "x").unwrap());
        }
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let look = scope.spawn(|| {
                let mut missing = 0;
                while !done.load(Ordering::Relaxed) {
                    missing += usize::from(!to.join("0").exists());
                }
                missing
            });
            (0..10).for_each(|_| take(&from, &to).unwrap());
            done.store(true, Ordering::Relaxed);
            assert_eq!(look.join().unwrap(), 0);
        });
        assert_eq!(fs::read_dir(base.join("then")).unwrap().count(), 1);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn settings_take_the_place_of_the_old_ones() {
        let base = std::env::temp_dir().join(format!("uos-carry-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (from, to) = (base.join("now"), base.join("then"));
        for (root, files) in [(&from, now()), (&to, before())] {
            for folder in ["etc/NetworkManager/system-connections", "etc/default", "var/lib"] {
                fs::create_dir_all(root.join(folder)).unwrap();
            }
            for (name, text) in PEOPLE.iter().zip(files) {
                fs::write(root.join("etc").join(name), text).unwrap();
            }
        }
        let network = "etc/NetworkManager/system-connections";
        fs::write(from.join(network).join("Home"), "new").unwrap();
        fs::set_permissions(from.join(network).join("Home"), fs::Permissions::from_mode(0o600)).unwrap();
        fs::write(to.join(network).join("Home"), "old").unwrap();
        fs::write(to.join(network).join("Forgotten"), "old").unwrap();
        std::os::unix::fs::symlink("/usr/share/zoneinfo/Africa/Cairo", from.join("etc/localtime")).unwrap();
        std::os::unix::fs::symlink("/usr/share/zoneinfo/Etc/UTC", to.join("etc/localtime")).unwrap();
        fs::create_dir_all(from.join("etc/cups/ppd")).unwrap();
        fs::write(from.join("etc/cups/printers.conf"), "x").unwrap();
        fs::write(to.join("etc/hostname"), "stays").unwrap();
        fs::set_permissions(to.join("etc/shadow"), fs::Permissions::from_mode(0o640)).unwrap();

        carry(&from, &to).unwrap();
        // Twice, as when the computer turns off after going back.
        carry(&from, &to).unwrap();
        assert_eq!(fs::read_to_string(to.join(network).join("Home")).unwrap(), "new");
        assert_eq!(fs::metadata(to.join(network).join("Home")).unwrap().mode() & 0o777, 0o600);
        assert_eq!(fs::read_dir(to.join(network)).unwrap().count(), 1);
        assert_eq!(fs::read_link(to.join("etc/localtime")).unwrap(), Path::new("/usr/share/zoneinfo/Africa/Cairo"));
        // This version has no program for printers.
        assert!(!to.join("etc/cups").exists());
        assert_eq!(fs::read_to_string(to.join("etc/hostname")).unwrap(), "stays");
        assert!(fs::read_to_string(to.join("etc/shadow")).unwrap().contains("ali:$ali$"));
        assert_eq!(fs::metadata(to.join("etc/shadow")).unwrap().mode() & 0o777, 0o640);

        // A door that is open there and closed here is closed there too, and choices come along.
        let (doors, choices) = ("etc/universal-os/firewall.d/choices.nft", "var/lib/universal-os/choices.json");
        for root in [&from, &to] {
            fs::create_dir_all(root.join("etc/universal-os/firewall.d")).unwrap();
            fs::create_dir_all(root.join("var/lib/universal-os")).unwrap();
        }
        fs::write(to.join(doors), "open").unwrap();
        fs::write(from.join(choices), "{}").unwrap();
        carry(&from, &to).unwrap();
        assert!(to.join(doors).exists() && !to.join(choices).exists(), "a version without a warden says nothing");
        fs::create_dir_all(from.join(WARDEN)).unwrap();
        carry(&from, &to).unwrap();
        assert!(!to.join(doors).exists() && to.join(choices).exists());

        // The limits of a child and its picture come along. A start without a question stays one.
        let (rules, asks) = ("etc/universal-os/family.json", "etc/tmpfiles.d/universal-os-locked.conf");
        for root in [&from, &to] {
            fs::create_dir_all(root.join("etc/tmpfiles.d")).unwrap();
        }
        fs::create_dir_all(from.join("var/lib/universal-os/faces")).unwrap();
        fs::write(from.join("var/lib/universal-os/faces/ali"), "face").unwrap();
        fs::write(from.join(rules), "new").unwrap();
        fs::write(to.join(rules), "old").unwrap();
        fs::write(to.join(asks), "asks").unwrap();
        carry(&from, &to).unwrap();
        assert_eq!(fs::read_to_string(to.join(rules)).unwrap(), "new");
        assert!(to.join("var/lib/universal-os/faces/ali").exists() && !to.join(asks).exists());

        // Whether the old Windows is still whole does not depend on the version that runs.
        let windows = "var/lib/universal-os/windows";
        for (root, state) in [(&from, "erasing"), (&to, "waiting")] {
            fs::create_dir_all(root.join(windows)).unwrap();
            fs::write(root.join(windows).join("windows.json"), state).unwrap();
        }
        fs::create_dir_all(to.join(windows).join("undo")).unwrap();
        carry(&from, &to).unwrap();
        assert_eq!(fs::read_to_string(to.join(windows).join("windows.json")).unwrap(), "erasing");
        assert!(!to.join(windows).join("undo").exists(), "what is erased cannot come back");

        fs::write(from.join("etc/passwd"), "").unwrap();
        assert!(carry(&from, &to).is_err());
        fs::remove_dir_all(base).unwrap();
    }
}
