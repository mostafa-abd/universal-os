//! What needs more rights than the user has: installing on a disk, the password, the lock of the
//! screen and updates. The bridge only passes the question on to a helper that runs as root, and
//! that one decides. See socket.rs. lock.rs shows the locked screen.

use crate::lock::{self, Step};
use crate::run::Answer;
use crate::socket::ask;
use crate::waking;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Duration;

const INSTALLER: &str = "/run/universal-os-installer.sock";
pub const KEEPER: &str = "/run/universal-os-keeper.sock";

pub fn is_installed() -> bool {
    fs::exists("/etc/universal-os/installed.json").unwrap_or(false)
}

/// Whether this desktop is the one on the displays. Each person has one on a console of their own.
pub fn is_shown() -> bool {
    let shown = fs::read_to_string("/sys/class/tty/tty0/active").unwrap_or_default();
    is_console(&std::env::var("XDG_VTNR").unwrap_or_default(), &shown)
}

fn is_console(own: &str, shown: &str) -> bool {
    own.is_empty() || shown.is_empty() || shown.trim().strip_prefix("tty") == Some(own)
}

/* ---------- Installing ---------- */

pub fn disks() -> Answer<Value> {
    ask(INSTALLER, &json!({ "ask": "disks" }), |_| ())
}

/// About the Windows on a disk: its partitions, its folders, or the way back to it.
pub fn ask_installer(what: &str, question: Option<&Value>) -> Answer<Value> {
    ask(INSTALLER, &with(what, question), |_| ())
}

/// About the Windows that waits on the disk after this system has taken its place.
pub fn old_windows(what: &str, question: Option<&Value>) -> Answer<Value> {
    // Most computers never had one, so nobody has to wake the keeper for that.
    if what == "windows" && !std::path::Path::new("/var/lib/universal-os/windows/windows.json").exists() {
        return Ok(json!({ "state": "none" }));
    }
    ask(KEEPER, &with(what, question), |_| ())
}

fn with(what: &str, question: Option<&Value>) -> Value {
    let mut request = question.filter(|question| question.is_object()).cloned().unwrap_or_else(|| json!({}));
    request["ask"] = what.into();
    request
}

/// A recovery key for the page to show before anything is installed. It goes back with the answers.
pub fn install_key() -> Answer<Value> {
    ask(INSTALLER, &json!({ "ask": "key" }), |_| ())
}

/// The answers of the user, with the password, go on as they are. The installer checks them.
pub fn install(answers: &Value, on_step: impl FnMut(Value)) -> Answer<Value> {
    let mut request = answers.clone();
    if !request.is_object() {
        return Err("Unknown request".into());
    }
    request["ask"] = "start".into();
    ask(INSTALLER, &request, on_step)
}

pub fn watch_install(on_step: impl FnMut(Value)) -> Answer<Value> {
    ask(INSTALLER, &json!({ "ask": "watch" }), on_step)
}

/// The updates come after the first start instead.
pub fn skip_updates() -> Answer<Value> {
    ask(INSTALLER, &json!({ "ask": "skip" }), |_| ())
}

/* ---------- Starting again ---------- */

pub fn reset_state() -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "start-over-state" }), |_| ())
}

/// It is done at the next start of the computer.
pub fn reset(what: &str, password: &str) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "start-over", "what": what, "password": password }), |_| ())
}

/* ---------- Lock ---------- */

static LOCKED: Mutex<bool> = Mutex::new(false);
static UNLOCKED: Condvar = Condvar::new();
static TELL: OnceLock<Box<dyn Fn(bool) + Send + Sync>> = OnceLock::new();

/// `tell` hears each time the screen is locked or unlocked.
pub fn listen(tell: impl Fn(bool) + Send + Sync + 'static) {
    let _ = TELL.set(Box::new(tell));
}

/// The desktop can start with a locked screen. Nothing of it is shown before the lock is.
pub fn prepare() {
    if !is_installed() || !lock::is_wanted() {
        return;
    }
    *LOCKED.lock().unwrap() = true;
    lock::cover(opened);
    while !lock::wait_for(Step::Hidden, Duration::from_secs(10)) {
        eprintln!("The desktop waits for the lock of the screen");
    }
}

pub fn is_locked() -> bool {
    *LOCKED.lock().unwrap()
}

/// Returns when nothing of the desktop can be seen or used any more.
pub fn lock() -> Answer<Value> {
    // Better no lock than one that nobody can open.
    if !lock::is_there() {
        return Err("The program that locks the screen is missing".into());
    }
    // Before the keeper makes its file, or `follow_keeper` would do the same at the same time.
    let is_new = !std::mem::replace(&mut *LOCKED.lock().unwrap(), true);
    if let Err(reason) = ask(KEEPER, &json!({ "ask": "lock" }), |_| ()) {
        if is_new && !lock::is_wanted() {
            *LOCKED.lock().unwrap() = false;
            UNLOCKED.notify_all();
        }
        return Err(reason);
    }
    lock::cover(opened);
    // An unlocking that was just being finished may have said the opposite.
    *LOCKED.lock().unwrap() = true;
    let is_hidden = lock::wait_for(Step::Hidden, Duration::from_secs(4));
    if is_new {
        if let Some(tell) = TELL.get() {
            tell(is_locked());
        }
    }
    if is_hidden { Ok(Value::Null) } else { Err("The screen is not locked yet. The system keeps trying".into()) }
}

/// Covers the desktop when the keeper has locked it for another person.
pub fn follow_keeper() {
    let cover = || {
        if !lock::is_wanted() || std::mem::replace(&mut *LOCKED.lock().unwrap(), true) {
            return;
        }
        lock::cover(opened);
        lock::wait_for(Step::Hidden, Duration::from_secs(4));
        if let Some(tell) = TELL.get() {
            tell(is_locked());
        }
    };
    if let Err(error) = lock::watch(cover) {
        eprintln!("The files of the lock are not watched: {error}");
    }
}

/// Locks before the computer sleeps. The lock is the first thing to see when it wakes.
pub fn lock_for_sleep() -> Answer<()> {
    lock()?;
    // A display that is off never shows it.
    lock::wait_for(Step::Shown, Duration::from_millis(1500));
    Ok(())
}

/// The keeper has taken the lock away, and the compositor shows the desktop again.
fn opened() {
    *LOCKED.lock().unwrap() = false;
    UNLOCKED.notify_all();
    std::thread::spawn(|| {
        if let Some(tell) = TELL.get().filter(|_| !is_locked()) {
            tell(false);
        }
    });
}

/// What the page may still ask while the screen is locked.
#[derive(Debug, PartialEq)]
pub enum Gate {
    Open,
    /// Is done after unlocking. The page asks for files and apps by itself when it starts.
    Later,
    /// Would show or change windows behind the locked screen.
    Never,
}

pub fn gate(name: &str) -> Gate {
    match name {
        "account.recover" => Gate::Open,
        "about" | "status" | "account.state" | "windows.list" | "windows.front"
        | "display.brightness" | "sound.volume" => Gate::Open,
        _ if name.starts_with("power.") => Gate::Open,
        "session.lock" | "session.margins" | "session.dark" | "session.wallpaper" | "session.words" => Gate::Open,
        _ if name.starts_with("keyboard.") => Gate::Open,
        // Nothing waits: a power cut can come on a locked screen too.
        _ if name.starts_with("saved.") => Gate::Open,
        // The page that comes knows whether the screen is locked.
        "page.again" | "page.shown" => Gate::Open,
        // The words of a language, also for the lock.
        "region.language" => Gate::Open,
        // Apps go on telling something, and the page keeps it for later.
        _ if name.starts_with("notices.") => Gate::Open,
        "cards.hide" | "capture.end" | "capture.stop" | "capture.state" => Gate::Open,
        _ if name.starts_with("cards.") || name.starts_with("capture.") => Gate::Never,
        // A recording that was going on can still end. A new one waits for nobody behind the lock.
        "takes.part" | "takes.end" | "takes.close" => Gate::Open,
        "takes.allow" | "takes.start" | "takes.picture" => Gate::Never,
        // Shows nothing, and an app may have to be awake behind the lock.
        _ if name.starts_with("rest.") => Gate::Open,
        // An alarm rings on a locked screen too.
        "clock.next" | "clock.ring" => Gate::Open,
        "sharing.stop" | "pointer.set" | "idle.set" | "buttons.set" | "display.tone" => Gate::Open,
        "paste" | "screen.picture" => Gate::Never,
        // It only says which windows may have a picture, and none is made or given while locked.
        "windows.pictured" => Gate::Open,
        // Where the icons of the Dock are. Nothing is shown for it.
        "windows.spots" => Gate::Open,
        // What Show Desktop put away comes back after unlocking, also for a page that starts again.
        "windows.desktop" => Gate::Later,
        _ if name.starts_with("windows.") || name.starts_with("drag.") => Gate::Never,
        _ => Gate::Later,
    }
}

/// Lets a request through, now or after unlocking.
pub fn pass(name: &str) -> Answer<()> {
    let locked = LOCKED.lock().unwrap();
    if !*locked {
        return Ok(());
    }
    match gate(name) {
        Gate::Open => Ok(()),
        Gate::Never => Err("The screen is locked".into()),
        Gate::Later => {
            drop(UNLOCKED.wait_while(locked, |locked| *locked).unwrap());
            Ok(())
        }
    }
}

/// Waits for the unlocking when the screen is locked.
pub fn wait_until_open() {
    drop(UNLOCKED.wait_while(LOCKED.lock().unwrap(), |locked| *locked).unwrap());
}

#[cfg(test)]
pub fn set_locked(locked: bool) {
    *LOCKED.lock().unwrap() = locked;
    UNLOCKED.notify_all();
}

/// Keys that work in every app, and also on a locked screen.
pub fn key_works(name: &str) -> bool {
    !is_locked() || ["louder", "quieter", "mute", "brighter", "darker"].contains(&name)
}

/// Locks the screen before the computer sleeps, also when only its lid was closed. The computer
/// waits for this as long as "systemd-inhibit" holds it. `woke` hears when it is awake again.
pub fn lock_before_sleep(woke: impl Fn() + Clone + Send + 'static) {
    let command = [
        "--what=sleep", "--mode=delay", "--who=Universal OS", "--why=The screen is being locked", "gdbus", "monitor",
        "--system", "--dest", "org.freedesktop.login1", "--object-path", "/org/freedesktop/login1",
    ];
    loop {
        let child = Command::new("systemd-inhibit")
            .args(command)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn();
        if let Ok(mut child) = child {
            if let Some(output) = child.stdout.take() {
                let mut lines = BufReader::new(output).lines().map_while(Result::ok);
                if lines.any(|line| is_going_to_sleep(&line)) {
                    waking::before_sleep();
                    crate::rest::hold(Duration::from_secs(60));
                    if let Err(reason) = lock_for_sleep() {
                        eprintln!("The screen was not locked before sleeping: {reason}");
                    }
                    crate::vault::close_for_lock();
                }
            }
            // From here on the computer may sleep, and it may already be awake again a moment later.
            let before = time_asleep();
            let woke = woke.clone();
            std::thread::spawn(move || after_sleep(before, time_asleep, || std::thread::sleep(Duration::from_millis(500)), woke));
            let _ = child.kill();
            let _ = child.wait();
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

/// How long the computer slept since it was turned on. One of the two clocks stands still then.
fn time_asleep() -> Duration {
    let read = |clock| {
        let mut time = unsafe { std::mem::zeroed::<libc::timespec>() };
        unsafe { libc::clock_gettime(clock, &mut time) };
        Duration::new(time.tv_sec as u64, time.tv_nsec as u32)
    };
    // In this order the difference is never too large.
    let boot = read(libc::CLOCK_BOOTTIME);
    boot.saturating_sub(read(libc::CLOCK_MONOTONIC))
}

/// Tells once that the computer slept. After a minute awake it will not sleep any more: something
/// else held it back.
fn after_sleep(before: Duration, asleep: impl Fn() -> Duration, rest: impl Fn(), tell: impl FnOnce()) {
    for _ in 0..120 {
        rest();
        if asleep() > before + Duration::from_secs(1) {
            return tell();
        }
    }
}

fn is_going_to_sleep(line: &str) -> bool {
    line.contains("Manager.PrepareForSleep (true")
}

/* ---------- Password and updates ---------- */

pub fn account() -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "state" }), |_| ())
}

pub fn change_password(old: &str, new: &str) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "password", "old": old, "new": new }), |_| ())
}

/// A number that opens the locked screen, next to the password.
pub fn set_pin(password: &str, pin: &str) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "pin", "password": password, "pin": pin }), |_| ())
}

pub fn remove_pin() -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "no-pin" }), |_| ())
}

/// A new password with the recovery key. It works on a locked screen too, and unlocks it.
pub fn recover(key: &str, new: &str) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "recover", "key": key, "new": new }), |_| ())?;
    lock::look_again();
    Ok(Value::Null)
}

/// A new recovery key for the page to show. It opens nothing until `use_key`.
pub fn new_key() -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "key" }), |_| ())
}

pub fn use_key(key: &str, password: &str) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "use-key", "key": key, "password": password }), |_| ())
}

pub fn updates() -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "updates" }), |_| ())
}

/// The next big version of Debian: what is known, and "load", "start" or "cancel".
pub fn base(what: &str) -> Answer<Value> {
    let asks = [("", "base"), ("load", "base-load"), ("start", "base-start"), ("cancel", "base-cancel")];
    let (_, asked) = asks.iter().find(|(word, _)| *word == what).ok_or("Unknown request")?;
    ask(KEEPER, &json!({ "ask": asked }), |_| ())
}

/// The services of the system that stopped by themselves. Only for who manages this computer.
pub fn trouble() -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "trouble" }), |_| ())
}

/// What one of them wrote last, before it stopped at `until`.
pub fn trouble_log(unit: &str, until: Option<u64>) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "trouble-log", "unit": unit, "until": until }), |_| ())
}

pub fn update() -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "update" }), |_| ())
}

/// "night", "later", a number of days, or "" to go on.
pub fn wait_with_updates(choice: &str) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "updates-wait", "for": choice }), |_| ())
}

pub fn set_updates(what: &str, on: bool) -> Answer<Value> {
    if !["automatic", "metered"].contains(&what) {
        return Err("Unknown request".into());
    }
    ask(KEEPER, &json!({ "ask": "updates-set", what: on }), |_| ())
}

/// The list of changes that came with the version on the disk.
pub fn news() -> Answer<Value> {
    fs::read_to_string("/usr/share/universal-os/changelog.md").map(Value::from).map_err(|_| "This version has no list of changes".into())
}

pub fn go_back(version: &str, password: &str) -> Answer<Value> {
    ask(KEEPER, &json!({ "ask": "back", "version": version, "password": password }), |_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_desktop_knows_whether_it_is_shown() {
        assert!(is_console("1", "tty1\n") && !is_console("1", "tty3\n") && !is_console("1", "tty12\n"));
        assert!(is_console("", "tty1\n"), "without a console of its own there is only one desktop");
    }

    #[test]
    fn a_locked_screen_lets_only_harmless_requests_through() {
        for name in ["status", "session.wallpaper", "session.words", "region.language", "account.recover", "power.sleep", "windows.front", "session.lock", "idle.set", "rest.windows", "notices.forget", "capture.stop", "windows.pictured", "windows.spots"] {
            assert_eq!(gate(name), Gate::Open, "{name}");
        }
        for name in ["windows.act", "windows.back", "windows.press", "windows.pictures", "windows.renew", "paste", "screen.picture", "capture.take", "capture.record", "cards.show"] {
            assert_eq!(gate(name), Gate::Never, "{name}");
        }
        for name in ["files.list", "files.text", "apps.launch", "account.password", "account.useKey", "updates.back", "windows.desktop", "new"] {
            assert_eq!(gate(name), Gate::Later, "{name}");
        }
    }

    #[test]
    fn waking_is_told_once_and_only_after_sleep() {
        let (rests, told) = (std::cell::Cell::new(0), std::cell::Cell::new(0));
        let after = |slept_at: u32| {
            rests.set(0);
            let asleep = || Duration::from_secs(if rests.get() >= slept_at { 3700 } else { 100 });
            after_sleep(Duration::from_secs(100), asleep, || rests.set(rests.get() + 1), || told.set(told.get() + 1));
            (rests.get(), told.get())
        };
        assert_eq!(after(3), (3, 1));
        assert_eq!(after(1000), (120, 1), "it did not sleep");
    }

    #[test]
    fn sleep_is_heard_before_it_begins() {
        let start = "/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForSleep";
        assert!(is_going_to_sleep(&format!("{start} (true,)")));
        assert!(!is_going_to_sleep(&format!("{start} (false,)")));
        assert!(!is_going_to_sleep("The name org.freedesktop.login1 is owned by :1.2"));
    }
}
