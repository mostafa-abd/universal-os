//! A changed system has to show the desktop before the version from before is given up. The notes
//! about that lie in /boot, where every version and the start menu can read them. The menu counts
//! the starts in "uos_trial" (/etc/grub.d/09_universal-os):
//!
//! 0  updates were installed: this start and one more may fail
//! 1  a driver was installed, or it is the second start after updates
//! 2  the next start takes the version from before
//!
//! While an update is being installed it is 2, so a power cut in the middle leads to the version
//! from before, and never into half of the new one.

use crate::repair;
use crate::run::{run, Answer};
use crate::{base, carry, safe, update};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

const NOTES: &str = "/boot/universal-os/trial";
/// Read by the start menu.
const MENU_NOTES: &str = "/boot/grub/grubenv";
/// So long a changed system may need to show the desktop. A slow computer needs about one minute.
const PATIENCE: Duration = Duration::from_secs(4 * 60);

/// What was changed and has not shown the desktop yet:
/// { "before": the version to go back to, "boot": the start in which it was changed,
///   "fix": drivers, "update": "unfinished" or "new" if there were updates,
///   "base": the name of the next Debian, if it was more than an update, see base.rs }
pub fn pending() -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(NOTES).ok()?).ok()
}

/// The program reads all notes and writes them again. An update runs in a process of its own, and two
/// at once would lose the notes of one of them.
fn note(change: &[&str]) -> Answer<()> {
    let _one = update::locked("/run/universal-os-menu", libc::LOCK_EX);
    if !Path::new(MENU_NOTES).exists() {
        run("grub-editenv", &[MENU_NOTES, "create"], 20)?;
    }
    run("grub-editenv", &[&[MENU_NOTES], change].concat(), 20).map(drop)
}

fn is_language(id: &str) -> bool {
    (2..=8).contains(&id.len()) && id.bytes().all(|letter| letter.is_ascii_lowercase() || letter == b'-')
}

/// The password of the disk is asked before the system can read any choice of a person.
pub fn set_language(id: &str) -> Answer<()> {
    if !is_language(id) {
        return Err("Unknown language".into());
    }
    let line = format!("uos_language={id}");
    if fs::read_to_string(MENU_NOTES).is_ok_and(|notes| notes.lines().any(|known| known == line)) {
        return Ok(());
    }
    note(&["set", &line])?;
    settle();
    Ok(())
}

fn tell_menu(trial: u8, before: &str) -> Answer<()> {
    note(&["set", &format!("uos_trial={trial}"), &format!("uos_before={before}")])?;
    settle();
    Ok(())
}

/// The menu and the system are on two file systems. What one says about the other has to be on the
/// disk in the right order.
fn settle() {
    unsafe { libc::sync() };
}

fn write(notes: &Value) -> Answer<()> {
    safe::write(Path::new(NOTES), notes.to_string().as_bytes(), 0o644).map_err(|error| error.to_string())
}

fn end() {
    let _ = note(&["unset", "uos_trial", "uos_before"]);
    let _ = fs::remove_file(NOTES);
    settle();
}

/// Drivers may come with an update that waits for its first start, but not on top of others.
pub fn allows_drivers() -> bool {
    pending().is_none_or(|notes| notes["update"] == "new" && repair::words(&notes["fix"]).is_empty())
}

/// The version to go back to. Something that was changed since the last start has not proved that
/// it works, so the one from before that change counts on.
pub fn keep_before() -> Answer<String> {
    let known = pending().and_then(|notes| notes["before"].as_str().map(str::to_owned));
    match known.filter(|name| update::is_kept(name)) {
        Some(name) => Ok(name),
        None => update::keep_now(),
    }
}

/// New notes on top of those that wait already.
fn joined(before: &str, boot: &str, fix: &[String], update: Option<&str>, old: Option<Value>) -> Value {
    let old = old.unwrap_or_default();
    let mut all = repair::words(&old["fix"]);
    all.extend(fix.iter().filter(|word| !all.contains(word)).cloned().collect::<Vec<_>>());
    let mut notes = json!({ "before": before, "boot": boot, "fix": all, "update": update.map_or_else(|| old["update"].clone(), Value::from) });
    if old["base"].is_string() {
        notes["base"] = old["base"].clone();
    }
    notes
}

/// The next start shows whether the computer still reaches the desktop.
pub fn begin_drivers(before: &str, fix: &[String]) -> Answer<()> {
    write(&joined(before, &update::boot_id(), fix, None, pending()))?;
    run("update-grub", &[], 300)?;
    tell_menu(1, before)?;
    carry::watch();
    Ok(())
}

/// Before the first file of an update changes. The menu needs the entry of that version first.
pub fn begin_update(before: &str) -> Answer<()> {
    run("update-grub", &[], 300)?;
    write(&joined(before, &update::boot_id(), &[], Some("unfinished"), pending()))?;
    tell_menu(2, before)
}

/// The same before the whole base changes. Nothing else waits for its first start then.
pub fn begin_base(before: &str, base: &str) -> Answer<()> {
    run("update-grub", &[], 300)?;
    write(&json!({ "before": before, "boot": update::boot_id(), "fix": [], "update": "unfinished", "base": base }))?;
    tell_menu(2, before)
}

/// All of the update is there.
pub fn end_update(before: &str) -> Answer<()> {
    settle();
    let notes = joined(before, &update::boot_id(), &[], Some("new"), pending());
    write(&notes)?;
    tell_menu(0, before)?;
    // Nobody works while the whole base changes, and the restart comes at once.
    if notes["base"].is_null() {
        carry::watch();
    }
    Ok(())
}

/// The update has changed nothing. What waited before it goes on waiting.
pub fn forget_update(old: Option<Value>) {
    match old {
        Some(old) => {
            let before = old["before"].as_str().unwrap_or_default().to_owned();
            let count = if old["update"] == "new" { 0 } else { 1 };
            let _ = write(&old).and_then(|()| tell_menu(count, &before));
        }
        None => end(),
    }
}

/// The desktop is there: the page asked for the user. If this is the first time since the change,
/// it is good. If the version from before had to start, it becomes the normal one.
pub fn desktop_is_there() {
    let Some(notes) = pending().filter(|notes| notes["boot"] != update::boot_id().as_str()) else { return };
    let unit = match (update::on_old_version(), notes["update"] == "unfinished") {
        (true, _) => repair::UNIT,
        // Somebody chose the half in the menu. The rest of the update makes it whole.
        (false, true) => update::UNIT,
        (false, false) => {
            end();
            println!("The changes work: {notes}");
            return;
        }
    };
    let _ = run("systemctl", &["start", "--no-block", unit], 20);
}

/// Runs in the first start after a change, and starts again when no desktop comes.
pub fn watch() {
    let Some(before) = pending().and_then(|notes| notes["before"].as_str().map(str::to_owned)) else { return };
    let end = Instant::now() + PATIENCE;
    while Instant::now() < end {
        std::thread::sleep(Duration::from_secs(5));
        if !Path::new(NOTES).exists() || update::on_old_version() {
            return;
        }
    }
    eprintln!("The desktop did not come after the change. The version from before starts now");
    let _ = tell_menu(2, &before);
    let _ = run("systemctl", &["reboot"], 60);
}

/// Runs in the version from before, which the menu had to start. Makes it the normal one.
pub fn give_back(notes: &Value) -> Answer<()> {
    let before = notes["before"].as_str().unwrap_or_default();
    repair::remember_failed(&repair::words(&notes["fix"]))?;
    let base = notes["base"].as_str();
    let reason = match notes["update"].as_str() {
        // Updates go on. It was not them that did not work.
        None => {
            update::back_to(before, false)?;
            end();
            return Ok(());
        }
        Some("unfinished") if base.is_some() => "The upgrade to the new Debian was interrupted, so the previous version is running. None of your data is lost",
        Some(_) if base.is_some() => "The desktop did not start with the new Debian, so the previous version is running. None of your data is lost",
        Some("unfinished") => "The last update was interrupted, so the previous version is running. The update will be tried again",
        Some(_) => "The desktop did not start after the last update, so the previous version is running. Updates wait for a week",
    };
    let top = update::Top::open()?;
    if update::root_name()? == format!("/@snapshots/{before}") {
        update::stay_on(&top, before, end)?;
    } else {
        // Another one was chosen in the menu.
        drop(top);
        update::back_to(before, false)?;
        end();
    }
    if let Some(base) = base {
        base::failed(base);
    }
    // The usual updates of the old base go on. Only one that did not work waits.
    update::undone(reason, notes["update"] != "unfinished" && base.is_none());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_before_a_restart_are_one_trial() {
        let words = |list: &[&str]| list.iter().map(|word| (*word).to_owned()).collect::<Vec<_>>();
        let drivers = joined("a", "1", &words(&["kernel"]), None, None);
        assert_eq!(drivers, json!({ "before": "a", "boot": "1", "fix": ["kernel"], "update": null }));
        let both = joined("a", "1", &[], Some("unfinished"), Some(drivers));
        assert_eq!(both, json!({ "before": "a", "boot": "1", "fix": ["kernel"], "update": "unfinished" }));
        let more = joined("a", "1", &words(&["kernel", "nvidia"]), None, Some(joined("a", "1", &[], Some("new"), Some(both))));
        assert_eq!(more, json!({ "before": "a", "boot": "1", "fix": ["kernel", "nvidia"], "update": "new" }));
        // The end of a new base is still about the base.
        let base = json!({ "before": "a", "boot": "1", "fix": [], "update": "unfinished", "base": "forky" });
        assert_eq!(joined("a", "1", &[], Some("new"), Some(base))["base"], "forky");
    }
}
