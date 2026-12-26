//! Starts the program that locks the screen (bin/universal-os-lock), and starts it again when it
//! ends too early. The compositor hides everything meanwhile, so nothing can be seen or used.

use crate::base64::read as from_base64;
use crate::files::home;
use crate::people;
use crate::run::Answer;
use serde_json::Value;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

const PROGRAM: &str = "/usr/libexec/universal-os/lock";
/// The keeper makes and takes away the files that lock a desktop, one for each person.
const LOCKED_FOLDER: &str = "/run/universal-os";
/// A program that ends at once is started again a little later each time.
const PAUSES: [Duration; 2] = [Duration::from_millis(50), Duration::from_secs(2)];

/// How far the lock is.
#[derive(Clone, Copy, Debug, Default, PartialEq, PartialOrd)]
pub enum Step {
    #[default]
    Open,
    Starting,
    /// The compositor shows nothing of the desktop any more, and gives it no keys.
    Hidden,
    /// Every display that is on shows the lock.
    Shown,
}

#[derive(Default)]
struct State {
    step: Step,
    /// The number of the running program.
    program: Option<u32>,
}

static STATE: Mutex<State> = Mutex::new(State { step: Step::Open, program: None });
static NEWS: Condvar = Condvar::new();

pub fn is_there() -> bool {
    fs::exists(PROGRAM).unwrap_or(false)
}

/// When in doubt, it is locked.
pub fn is_wanted() -> bool {
    fs::exists(people::locked_file(unsafe { libc::getuid() })).unwrap_or(true)
}

/// Calls `on_change` each time the keeper makes a file that locks somebody. It does that by itself
/// when another person comes to the computer. Nothing runs in between.
pub fn watch(on_change: impl Fn()) -> std::io::Result<()> {
    let mut events = unsafe {
        let number = libc::inotify_init1(libc::IN_CLOEXEC);
        if number < 0 {
            return Err(std::io::Error::last_os_error());
        }
        fs::File::from_raw_fd(number)
    };
    fs::create_dir_all(LOCKED_FOLDER).or_else(|error| if Path::new(LOCKED_FOLDER).is_dir() { Ok(()) } else { Err(error) })?;
    let folder = std::ffi::CString::new(LOCKED_FOLDER)?;
    if unsafe { libc::inotify_add_watch(events.as_raw_fd(), folder.as_ptr(), libc::IN_CREATE | libc::IN_MOVED_TO) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let mut room = [0; 4096];
    loop {
        if events.read(&mut room)? == 0 {
            return Ok(());
        }
        on_change();
    }
}

/// Locks, and calls `on_open` after the keeper has accepted a password. That may not take long.
pub fn cover(on_open: impl FnOnce() + Send + 'static) {
    let mut state = STATE.lock().unwrap();
    if state.step == Step::Open {
        state.step = Step::Starting;
        std::thread::spawn(move || {
            guard(run_program, is_wanted, on_open);
        });
    }
}

/// Waits until the lock is so far. Returns false when that takes too long.
pub fn wait_for(step: Step, patience: Duration) -> bool {
    let state = STATE.lock().unwrap();
    NEWS.wait_timeout_while(state, patience, |state| state.step < step).unwrap().0.step >= step
}

/// The keeper has unlocked without the program. It is started again, sees that, and ends.
pub fn look_again() {
    if let Some(program) = STATE.lock().unwrap().program {
        unsafe { libc::kill(program as i32, libc::SIGTERM) };
    }
}

fn reach(step: Step) {
    STATE.lock().unwrap().step = step;
    NEWS.notify_all();
}

/// How many messages wait, and the way to tell it to the running program.
static MESSAGES: Mutex<(u64, Option<ChildStdin>)> = Mutex::new((0, None));

/// Says on the lock how many messages came, but not what is in them.
pub fn count_messages(count: u64) {
    let mut messages = MESSAGES.lock().unwrap();
    messages.0 = count.min(999);
    say_messages(&mut messages);
}

/// While an alarm rings, the lock says that instead of the number. Escape lets it ring later.
static RINGS: Mutex<bool> = Mutex::new(false);
static LATER: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
/// More messages are never told, see bin/universal-os-lock.
const ALARM: u64 = 1000;

pub fn tell_alarm(rings: bool) {
    *RINGS.lock().unwrap() = rings;
    say_messages(&mut MESSAGES.lock().unwrap());
}

/// Hears that Escape was pressed on the lock while an alarm rang.
pub fn on_later(listener: impl Fn() + Send + Sync + 'static) {
    let _ = LATER.set(Box::new(listener));
}

fn say_messages(messages: &mut (u64, Option<ChildStdin>)) {
    let count = if *RINGS.lock().unwrap() { ALARM } else { messages.0 };
    tell(&mut messages.1, &count.to_string());
}

fn tell(program: &mut Option<ChildStdin>, line: &str) {
    if program.as_mut().is_some_and(|program| writeln!(program, "{line}").is_err()) {
        *program = None;
    }
}

/// Runs the program until it has unlocked and the keeper agrees.
fn guard(run: impl Fn() -> bool, is_wanted: impl Fn() -> bool, on_open: impl FnOnce()) {
    let mut pause = PAUSES[0];
    loop {
        let start = Instant::now();
        let has_unlocked = run();
        // Locked again in the meantime counts too, so both are asked in one step.
        let mut state = STATE.lock().unwrap();
        if has_unlocked && !is_wanted() {
            state.step = Step::Open;
            return on_open();
        }
        state.step = Step::Starting;
        drop(state);
        if has_unlocked || start.elapsed() > Duration::from_secs(10) {
            pause = PAUSES[0];
        }
        std::thread::sleep(pause);
        pause = (pause * 2).min(PAUSES[1]);
    }
}

fn picture() -> PathBuf {
    home().join(".config/universal-os/lock-picture")
}

fn words() -> PathBuf {
    home().join(".config/universal-os/lock-words")
}

/// What the user wants to be read on the lock, such as whom to call when the computer is found.
fn note() -> PathBuf {
    home().join(".config/universal-os/lock-note")
}

const LONGEST_NOTE: usize = 120;

pub fn keep_note(text: &str) -> Answer<Value> {
    keep_note_in(&note(), text).map(|()| Value::Null).map_err(|error| format!("The message was not saved: {error}"))
}

fn keep_note_in(path: &Path, text: &str) -> std::io::Result<()> {
    let text: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(LONGEST_NOTE).collect();
    match text.is_empty() {
        true => fs::remove_file(path).or_else(|error| if path.exists() { Err(error) } else { Ok(()) }),
        false => write(path, text.as_bytes()),
    }
}

/// Returns true when it ended because the screen was unlocked.
fn run_program() -> bool {
    // The message about a wrong layout names the keys that change it.
    let mut command = Command::new(PROGRAM);
    command.arg(picture()).arg(words()).env("UNIVERSAL_OS_SWITCH", crate::keyboard::switch_words()).env("UNIVERSAL_OS_NOTE", fs::read_to_string(note()).unwrap_or_default()).stdin(Stdio::piped()).stdout(Stdio::piped());
    if crate::access::has_keyboard() {
        command.env("UNIVERSAL_OS_KEYBOARD", "1");
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            eprintln!("The lock of the screen did not start: {error}");
            return false;
        }
    };
    STATE.lock().unwrap().program = Some(child.id());
    {
        let mut messages = MESSAGES.lock().unwrap();
        messages.1 = child.stdin.take();
        say_messages(&mut messages);
    }
    for line in child.stdout.take().into_iter().flat_map(|output| BufReader::new(output).lines()).map_while(Result::ok) {
        match line.as_str() {
            "locked" => reach(Step::Hidden),
            "shown" => reach(Step::Shown),
            "later" => LATER.get().into_iter().for_each(|tell| tell()),
            _ => {}
        }
    }
    // Before its number can belong to another program.
    STATE.lock().unwrap().program = None;
    MESSAGES.lock().unwrap().1 = None;
    let status = child.wait();
    let is_done = status.as_ref().is_ok_and(|status| status.success());
    if !is_done {
        eprintln!("The lock of the screen ended too early ({status:?}). It is started again");
    }
    is_done
}

/* ---------- The wallpaper behind the lock ---------- */

/// A million points as text.
const LONGEST_PICTURE: usize = 4_100_000;

/// Keeps a copy of the wallpaper or of an own picture. The lock can start before the shell, so it lies
/// in a file. Its form is described in bin/universal-os-lock/look.rs, which checks it again.
pub fn keep_picture(text: &str) -> Answer<Value> {
    let bytes = Some(text).filter(|text| text.len() < LONGEST_PICTURE).and_then(from_base64);
    let side = |bytes: &[u8], at: usize| usize::from(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
    let bytes = bytes.filter(|bytes| bytes.len() > 4 && bytes.len() == 4 + side(bytes, 0) * side(bytes, 2) * 3);
    write(&picture(), &bytes.ok_or("Unknown request")?).map_err(|error| error.to_string())?;
    Ok(Value::Null)
}

/// What the lock says in the language of the user, and how the time and the date are written. The
/// program checks it by itself, see bin/universal-os-lock/words.rs.
pub fn keep_words(own: &Value) -> Answer<Value> {
    let text = own.to_string();
    if !own.is_object() || text.len() > 16 * 1024 {
        return Err("Unknown request".into());
    }
    write(&words(), text.as_bytes()).map_err(|error| error.to_string())?;
    // After a start it can be there before the shell.
    tell(&mut MESSAGES.lock().unwrap().1, "words");
    Ok(Value::Null)
}

fn write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if fs::read(path).is_ok_and(|old| old == bytes) {
        return Ok(());
    }
    fs::create_dir_all(path.parent().unwrap_or(path))?;
    crate::safe::write(path, bytes, 0o644)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn it_is_started_again_until_the_keeper_agrees() {
        // Killed twice, then it says that it unlocked while the keeper still wants the lock.
        let results = [false, false, true, true];
        let (runs, opened) = (Cell::new(0), Cell::new(false));
        let run = || {
            runs.set(runs.get() + 1);
            results[runs.get() - 1]
        };
        guard(run, || runs.get() < 4, || opened.set(true));
        assert!(opened.get() && runs.get() == 4);
        assert!(!wait_for(Step::Hidden, Duration::from_millis(1)));
        reach(Step::Shown);
        assert!(wait_for(Step::Hidden, Duration::from_millis(1)));
        reach(Step::Open);
    }

    #[test]
    fn only_a_short_list_of_words_is_kept() {
        assert!(keep_words(&Value::Null).is_err() && keep_words(&"words".into()).is_err());
        assert!(keep_words(&serde_json::json!({ "words": { "a": "b".repeat(20_000) } })).is_err());
    }

    #[test]
    fn pictures_are_read_from_text() {
        for (text, bytes) in [("Zm9vYg==", &b"foob"[..]), ("Zm9v", b"foo"), ("+/8=", &[0xfb, 0xff]), ("", b"")] {
            assert_eq!(from_base64(text).unwrap(), bytes);
        }
        assert!(from_base64("Zm9v\n").is_none() && from_base64("%").is_none());
        for bad in ["", "AAAA", "AQABAA==", "not base 64"] {
            assert!(keep_picture(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_note_is_replaced_in_one_step() {
        let folder = std::env::temp_dir().join(format!("uos-lock-note-{}", std::process::id()));
        let path = folder.join("lock-note");
        keep_note_in(&path, "Please call  Mona\n0100").unwrap();
        // The old one stays whole for whoever has it open, and on the disk until the new one is there.
        let mut old = fs::File::open(&path).unwrap();
        keep_note_in(&path, "Lina").unwrap();
        let mut text = String::new();
        old.read_to_string(&mut text).unwrap();
        assert_eq!((text.as_str(), fs::read_to_string(&path).unwrap().as_str()), ("Please call Mona 0100", "Lina"));
        for _ in 0..2 {
            keep_note_in(&path, " ").unwrap();
            assert!(!path.exists());
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_picture_is_replaced_in_one_step() {
        let folder = std::env::temp_dir().join(format!("uos-lock-{}", std::process::id()));
        let path = folder.join("deep/lock-picture");
        for bytes in [&b"one"[..], b"two", b"two"] {
            write(&path, bytes).unwrap();
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
        assert_eq!(fs::read_dir(folder.join("deep")).unwrap().count(), 1);
        fs::remove_dir_all(folder).unwrap();
    }
}
