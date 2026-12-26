//! Android on the disk: downloading it through Waydroid, its settings, and removing it.

use crate::android_facts::{installed, sizes, with_settings, Computer, CONFIG, ICONS, UNFINISHED, WORK};
use crate::folder::Folder;
use crate::{frames, icons};
use crate::run::{run, Answer};
use crate::session::{self, STORE};
use serde_json::{json, Value};
use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

const WAYDROID: &str = "waydroid";

/* ---------- What Waydroid tells while it works ---------- */

/// "[Downloading]  12.34 MB/847.45 MB    1.2 MB/s(approx.)" as megabytes.
fn megabytes(line: &str) -> Option<(f64, f64)> {
    let (now, all) = line.trim().strip_prefix("[Downloading]")?.split_once(" MB/")?;
    let (now, all) = (now.trim().parse().ok()?, all.split_whitespace().next()?.parse().ok()?);
    (all > 0.0).then_some((now, all))
}

/// Makes one line from 0 to 100 out of two downloads and what comes after them.
#[derive(Default)]
struct Steps {
    has_system: bool,
    /// From here on the Android that was there before is gone.
    unpacks: bool,
    reason: Option<String>,
}

impl Steps {
    fn read(&mut self, line: &str) -> Option<f64> {
        // Messages begin with the time: "[12:30:01] Validating system image".
        let message = line.split_once("] ").map_or(line, |(_, message)| message).trim();
        if let Some((now, all)) = megabytes(line) {
            let part = (now / all).min(1.0);
            return Some(if self.has_system { 82.0 + part * 14.0 } else { part * 74.0 });
        }
        if let Some(reason) = message.strip_prefix("ERROR: ") {
            self.reason = Some(plain_reason(reason));
        } else if message == "Validating system image" {
            self.has_system = true;
            return Some(75.0);
        } else if message == "Validating vendor image" {
            return Some(97.0);
        } else if message.starts_with("Extracting to ") {
            self.unpacks = true;
        }
        None
    }
}

fn plain_reason(reason: &str) -> String {
    let has = |words: &[&str]| words.iter().any(|word| reason.contains(word));
    if has(&["OTA channel", "urlopen error", "Connection", "timed out", "HTTP Error", "IncompleteRead"]) {
        return "The servers of Waydroid cannot be reached. Check the internet connection and try again".into();
    }
    if has(&["hash doesn't match"]) {
        return "The download was damaged. Try again".into();
    }
    if has(&["No space left"]) {
        return "There is not enough free space".into();
    }
    if has(&["Binder", "binder"]) {
        return "The kernel of this computer does not support a function that Android requires (binder)".into();
    }
    format!("Waydroid could not prepare Android: {}", reason.chars().filter(|letter| !letter.is_control()).take(200).collect::<String>())
}

/* ---------- Setting up ---------- */

/// Sends what a program writes, cut at the ends of lines. A line that is written again and again
/// ends with a return.
fn send_lines(pipe: Option<impl Read + Send + 'static>, lines: Sender<String>) {
    std::thread::spawn(move || {
        let Some(mut pipe) = pipe else { return };
        let (mut bytes, mut text) = ([0; 1024], Vec::new());
        while let Ok(size @ 1..) = pipe.read(&mut bytes) {
            text.extend_from_slice(&bytes[..size]);
            // The progress has its return in front, so a whole one also ends where the text ends.
            let whole = text.ends_with(b"(approx.) ");
            for line in text.split_inclusive(|byte| b"\r\n".contains(byte)) {
                if whole || line.ends_with(b"\n") || line.ends_with(b"\r") {
                    let _ = lines.send(String::from_utf8_lossy(line).into_owned());
                }
            }
            let rest = text.iter().rposition(|byte| b"\r\n".contains(byte)).map_or(0, |at| at + 1);
            text.drain(..rest);
            if whole || text.len() > 10_000 {
                text.clear();
            }
        }
    });
}

/// Without a bigger number for this long, the connection is gone.
const PATIENCE: Duration = Duration::from_secs(120);

fn download(kind: &str, steps: &mut Steps, mut tell: impl FnMut(f64)) -> Answer<()> {
    let mut child = Command::new(WAYDROID)
        .args(["init", "-f", "-s", kind])
        .env("LC_ALL", "C.UTF-8")
        .env("PYTHONUNBUFFERED", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Waydroid did not start: {error}"))?;
    let (sender, lines) = channel();
    send_lines(child.stdout.take(), sender.clone());
    send_lines(child.stderr.take(), sender);

    let mut last = (0.0, Instant::now());
    let mut is_loading = false;
    loop {
        match lines.recv_timeout(Duration::from_secs(10)) {
            Ok(line) => {
                if line.trim().is_empty() {
                    continue;
                }
                is_loading = megabytes(&line).is_some();
                if let Some(percent) = steps.read(&line).filter(|percent| *percent != last.0) {
                    last = (percent, Instant::now());
                    tell(percent);
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        // Checking and unpacking say nothing for minutes on an old disk.
        if last.1.elapsed() > if is_loading { PATIENCE } else { PATIENCE * 20 } {
            let _ = child.kill();
            steps.reason = Some("The download stopped. Check the internet connection and try again".into());
        }
    }
    let status = child.wait().map_err(|error| error.to_string())?;
    match steps.reason.take() {
        Some(reason) => Err(reason),
        None if status.success() => Ok(()),
        None => Err("Waydroid could not prepare Android".into()),
    }
}

/// Files of a download that did not end. Waydroid would never use them again.
fn forget_downloads() {
    let _ = fs::remove_dir_all(Path::new(WORK).join("cache_http"));
}

/// Downloads only what is newer than the Android that is there, so it is also the update.
pub fn setup(google: bool, mut tell: impl FnMut(Value)) -> Answer<()> {
    let computer = Computer::look();
    if let Some(reason) = computer.problem() {
        return Err(reason);
    }
    let before = installed();
    session::stop()?;
    forget_downloads();
    if let Some(reason) = computer.no_room(google) {
        return Err(reason);
    }
    fs::create_dir_all(WORK).map_err(|error| error.to_string())?;
    let old = fs::read(CONFIG).unwrap_or_default();
    fs::write(UNFINISHED, "").map_err(|error| error.to_string())?;

    let mut steps = Steps::default();
    let size = sizes(google).download;
    let result = download(if google { "GAPPS" } else { "VANILLA" }, &mut steps, |percent| {
        tell(json!({ "percent": percent as u32, "download": size }));
    });
    forget_downloads();
    if let Err(reason) = result {
        // The Android from before still works if nothing of the new one replaced it.
        if before.is_some() && !steps.unpacks && put(&old).is_ok() {
            let _ = fs::remove_file(UNFINISHED);
        }
        return Err(reason);
    }
    apply_settings(computer.hardware)?;
    fs::remove_file(UNFINISHED).map_err(|error| error.to_string())?;
    icons::copy()?;
    installed().map(|_| ()).ok_or_else(|| "Waydroid could not prepare Android".into())
}

/// Half of the settings after a power cut would be an Android that does not start.
fn put(config: &[u8]) -> std::io::Result<()> {
    let new = format!("{CONFIG}.new");
    fs::write(&new, config).and_then(|()| fs::File::open(&new)?.sync_all()).and_then(|()| fs::rename(&new, CONFIG))
}

/// Writes our settings, and lets Waydroid make its own files out of them. Without the network.
fn apply_settings(hardware: bool) -> Answer<()> {
    let config = fs::read_to_string(CONFIG).map_err(|error| error.to_string())?;
    let wanted = with_settings(&config, hardware);
    if wanted == config {
        return Ok(());
    }
    put(wanted.as_bytes()).map_err(|error| error.to_string())?;
    run(WAYDROID, &["upgrade", "-o"], 120).map(|_| ()).map_err(|reason| plain_reason(&reason))
}

/// The graphics card can be another one than last time, or the user started in safe mode.
pub fn prepare() -> Answer<()> {
    let computer = Computer::look();
    match computer.problem() {
        Some(reason) => Err(reason),
        None => {
            frames::copy();
            apply_settings(computer.hardware)
        }
    }
}

/* ---------- Removing ---------- */

fn uses(mounts: &str, folder: &str) -> bool {
    mounts.lines().filter_map(|line| line.split(' ').nth(1)).any(|place| {
        place.strip_prefix(folder).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

fn gone(result: std::io::Result<()>) -> Answer<()> {
    match result {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!("Android was not removed completely: {error}")),
        _ => Ok(()),
    }
}

/// The apps keep their data under users of their own, so the user cannot delete it alone.
pub fn remove() -> Answer<()> {
    session::stop()?;
    let mounts = fs::read_to_string("/proc/self/mounts").unwrap_or_default();
    if uses(&mounts, WORK) {
        return Err("Android is still in use. Restart the computer and try again".into());
    }
    // From now on it does not count as installed, whatever happens.
    let _ = fs::write(UNFINISHED, "");
    gone(fs::remove_dir_all(STORE))?;
    gone(fs::remove_dir_all(ICONS))?;
    // The part of Waydroid that runs as the user keeps some notes there.
    if let Some(folder) = session::user().ok().and_then(|user| Folder::open(&user.home, ".local/share")) {
        gone(fs::remove_dir_all(folder.path("waydroid")))?;
    }
    for entry in fs::read_dir(WORK).into_iter().flatten().flatten() {
        if entry.path() == Path::new(UNFINISHED) {
            continue;
        }
        let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
        gone(if is_folder { fs::remove_dir_all(entry.path()) } else { fs::remove_file(entry.path()) })?;
    }
    gone(fs::remove_file(UNFINISHED))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_progress_of_waydroid_becomes_one_line() {
        let mut steps = Steps::default();
        let lines = [
            ("[12:30:01] Downloading https://example.org/system.zip", None),
            ("\r[Downloading]    0.0 MB/847.45 MB       0.0 kB/s(approx.) ", Some(0.0)),
            ("\r[Downloading] 847.45 MB/847.45 MB       1.2 MB/s(approx.) ", Some(74.0)),
            ("[12:40:01] Validating system image", Some(75.0)),
            ("[12:40:09] Extracting to /var/lib/waydroid/images", None),
            ("\r[Downloading]  94.91 MB/189.82 MB       1.2 MB/s(approx.) ", Some(89.0)),
            ("[12:45:01] Validating vendor image", Some(97.0)),
        ];
        for (line, percent) in lines {
            assert_eq!(steps.read(line), percent, "{line}");
        }
        assert!(steps.unpacks && steps.reason.is_none());
    }

    #[test]
    fn failures_get_plain_reasons() {
        let mut steps = Steps::default();
        steps.read("[12:30:01] ERROR: Failed to get system OTA channel: https://ota.waydro.id/a.json, error: -2");
        assert!(steps.reason.unwrap().contains("internet connection"));
        assert!(plain_reason("Downloaded system image hash doesn't match, expected: 12").contains("damaged"));
        assert!(plain_reason("[Errno 28] No space left on device").contains("free space"));
        assert!(plain_reason("odd\u{1b}[31m thing").ends_with("odd[31m thing"));
    }

    #[test]
    fn half_lines_wait_for_their_end() {
        let (sender, lines) = channel();
        send_lines(Some(&b"[1] one\n[2] two\n\r[Downloading] 1.0 MB/2.0 MB 1 MB/s(approx.) "[..]), sender);
        let lines: Vec<String> = lines.iter().filter(|line| !line.trim().is_empty()).collect();
        assert_eq!(lines, ["[1] one\n", "[2] two\n", "[Downloading] 1.0 MB/2.0 MB 1 MB/s(approx.) "]);
    }

    #[test]
    fn a_running_android_is_noticed() {
        let mounts = "/dev/loop0 /var/lib/waydroid/rootfs ext4 ro 0 0\n";
        assert!(uses(mounts, WORK));
        assert!(!uses("/dev/sda1 /var/lib/waydroid-other ext4 rw 0 0\n", WORK));
    }
}
