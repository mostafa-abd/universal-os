//! Starts other programs. Arguments are always passed one by one, never through a shell.

use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub type Answer<T> = Result<T, String>;

/// Runs a program to its end and returns what it wrote. It is stopped when it takes too long.
pub fn run(program: &str, args: &[&str], seconds: u64) -> Answer<String> {
    run_with(program, args, None, seconds)
}

pub fn run_with(program: &str, args: &[&str], input: Option<&str>, seconds: u64) -> Answer<String> {
    let (is_good, output, errors) = finish(program, args, input, seconds)?;
    if is_good {
        return Ok(output);
    }
    Err(last_reason(&errors).or_else(|| last_reason(&output)).unwrap_or("It failed for an unknown reason").to_owned())
}

/// Most programs end with the reason. nmcli adds a line about where a person could read more.
fn last_reason(text: &str) -> Option<&str> {
    text.lines().rev().map(str::trim).find(|line| !line.is_empty() && !line.starts_with("Hint: "))
}

/// What a program wrote, also when it says that it did not do its work.
pub fn words_of(program: &str, args: &[&str], seconds: u64) -> String {
    finish(program, args, None, seconds).map_or_else(|_| String::new(), |(_, output, _)| output)
}

/// Whether the program succeeded, what it wrote, and its errors.
fn finish(program: &str, args: &[&str], input: Option<&str>, seconds: u64) -> Answer<(bool, String, String)> {
    let mut child = Command::new(program)
        .args(args)
        .env("LC_ALL", "C.UTF-8")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("{program} did not start: {error}"))?;

    if let (Some(text), Some(mut pipe)) = (input, child.stdin.take()) {
        let text = text.to_owned();
        std::thread::spawn(move || pipe.write_all(text.as_bytes()));
    }
    let output = reader(child.stdout.take());
    let errors = reader(child.stderr.take());

    let end = Instant::now() + Duration::from_secs(seconds);
    let status = loop {
        match child.try_wait().map_err(|error| error.to_string())? {
            Some(status) => break status,
            None if Instant::now() > end => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{program} took too long"));
            }
            None => std::thread::sleep(Duration::from_millis(15)),
        }
    };
    Ok((status.success(), output.join().unwrap_or_default(), if status.success() { String::new() } else { errors.join().unwrap_or_default() }))
}

fn reader(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut bytes);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    })
}

/// The language and the formats of apps, as region.rs has made them.
static WORDS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

pub fn set_words(words: Vec<(String, String)>) {
    *WORDS.lock().unwrap() = words;
}

/// Gives a new app a group of its own, see rest/scopes.rs.
static CATCH: OnceLock<fn(u32)> = OnceLock::new();

#[allow(dead_code)]
pub fn catch_apps(catch: fn(u32)) {
    let _ = CATCH.set(catch);
}

/// An app waits this long at most. Then it starts without a group. That takes some milliseconds, and only a
/// computer that has too much to do needs longer, which is when the groups matter most.
const CAUGHT: i32 = 3000;

/// Two pipes: a new process says its number in one, and hears in the other that it may go on.
/// Command::spawn itself only returns when the app has begun, so somebody else has to do it.
fn gate(catch: fn(u32)) -> Option<[OwnedFd; 4]> {
    let pipe = || {
        let mut ends = [0; 2];
        let is_made = unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) } == 0;
        is_made.then(|| ends.map(|end| unsafe { OwnedFd::from_raw_fd(end) }))
    };
    let ([hears, says], [waits, opens]) = (pipe()?, pipe()?);
    let (mut from, mut to) = (File::from(hears.try_clone().ok()?), File::from(opens.try_clone().ok()?));
    std::thread::spawn(move || {
        let mut number = [0; 4];
        if from.read_exact(&mut number).is_ok() {
            catch(u32::from_ne_bytes(number));
        }
        let _ = to.write_all(b"1");
    });
    Some([hears, says, waits, opens])
}

/// Starts an app that goes on by itself. An app that fails at once is reported.
pub fn start(program: &str, args: &[&str]) -> Answer<()> {
    start_with(program, args, &[])
}

/// The same, with words for its environment that only this app gets.
pub fn start_with(program: &str, args: &[&str], words: &[(&str, String)]) -> Answer<()> {
    let mut command = Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    command.envs(WORDS.lock().unwrap().iter().cloned()).envs(words.iter().map(|(name, value)| (name, value)));
    // Flatpak makes the group of an app itself.
    let gate = CATCH.get().filter(|_| program != "flatpak").and_then(|catch| gate(*catch));
    let ends = gate.as_ref().map(|[_, says, waits, _]| (says.as_raw_fd(), waits.as_raw_fd()));
    // A session of its own, so the app does not end together with the shell.
    unsafe {
        command.pre_exec(move || {
            libc::setsid();
            if let Some((says, waits)) = ends {
                let number = libc::getpid().to_ne_bytes();
                libc::write(says, number.as_ptr().cast(), number.len());
                let mut one = libc::pollfd { fd: waits, events: libc::POLLIN, revents: 0 };
                libc::poll(&mut one, 1, CAUGHT);
            }
            Ok(())
        });
    }
    let started = command.spawn();
    // Without these the other side does not wait for a process that never came.
    drop(gate);
    let mut child = started.map_err(|error| format!("{program} did not start: {error}"))?;
    let end = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < end {
        if let Ok(Some(status)) = child.try_wait() {
            return if status.success() { Ok(()) } else { Err("The app closed immediately after it started".into()) };
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(test)]
mod gate_tests {
    use super::*;
    use std::sync::Mutex;

    static CAUGHT_APPS: Mutex<Vec<u32>> = Mutex::new(Vec::new());

    fn slowly(number: u32) {
        std::thread::sleep(Duration::from_millis(150));
        CAUGHT_APPS.lock().unwrap().push(number);
    }

    #[test]
    fn a_hint_for_the_terminal_is_not_the_reason() {
        let said = "Error: Connection activation failed: Secrets were required, but not provided\nHint: use 'journalctl -xe' to get more details.\n\n";
        assert_eq!(last_reason(said), Some("Error: Connection activation failed: Secrets were required, but not provided"));
        assert_eq!(last_reason("Hint: nothing else\n"), None);
    }

    #[test]
    fn an_app_begins_after_it_was_caught() {
        let [hears, says, waits, opens] = gate(slowly).unwrap();
        let (mut hears, mut says, mut waits) = (File::from(hears), File::from(says), File::from(waits));
        says.write_all(&4_000_000_u32.to_ne_bytes()).unwrap();
        // Whatever comes through the second pipe comes after the work.
        waits.read_exact(&mut [0]).unwrap();
        assert!(CAUGHT_APPS.lock().unwrap().contains(&4_000_000));
        drop((opens, says));
        assert_eq!(hears.read(&mut [0]).unwrap(), 0);
        // One that never says a number keeps nobody waiting.
        let [_, says, waits, opens] = gate(slowly).unwrap();
        drop((says, opens));
        File::from(waits).read_exact(&mut [0]).unwrap();
    }

    #[test]
    fn a_started_app_says_its_own_number() {
        let file = std::env::temp_dir().join(format!("uos-gate-{}", std::process::id()));
        let line = format!("echo $$ > '{0}.new'; mv '{0}.new' '{0}'; sleep 1", file.display());
        catch_apps(slowly);
        start("sh", &["-c", &line]).unwrap();
        let number = (0..40).find_map(|_| {
            std::thread::sleep(Duration::from_millis(50));
            std::fs::read_to_string(&file).ok()?.trim().parse::<u32>().ok()
        });
        let _ = std::fs::remove_file(&file);
        assert!(CAUGHT_APPS.lock().unwrap().contains(&number.unwrap()));
    }
}
