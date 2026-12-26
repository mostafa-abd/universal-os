//! Runs a tool in a room of its own: no network, no rights, nothing of the computer but the
//! programs in /usr, and of the files of the user only the ones it was given. What a broken or
//! hostile archive can do to such a tool stays in there. Flatpak uses the same program for apps.

use super::why_free;
use crate::run::Answer;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const BWRAP: &str = "/usr/bin/bwrap";
/// A list of names can be long, but not endless.
const MOST_TEXT: usize = 400 << 20;
/// What stays free on every disk. A full disk stops everything else.
pub const RESERVE: u64 = 64 << 20;

pub struct Room {
    args: Vec<OsString>,
}

impl Room {
    pub fn new() -> Self {
        let mut room = Room { args: Vec::new() };
        room.add(["--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--clearenv"]);
        room.add(["--setenv", "LC_ALL", "C.UTF-8", "--setenv", "HOME", "/tmp", "--setenv", "TZ", &zone()]);
        room.add(["--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64"]);
        room.add(["--proc", "/proc", "--dev", "/dev", "--size", "16777216", "--tmpfs", "/tmp", "--dir", "/in", "--chdir", "/in"]);
        room
    }

    fn add<const N: usize>(&mut self, args: [&str; N]) {
        self.args.extend(args.map(OsString::from));
    }

    fn bind(mut self, how: &str, real: &Path, inside: &OsStr) -> Self {
        self.args.extend([how.into(), real.into(), inside.into()]);
        self
    }

    /// Lets the tool read a file or a folder.
    pub fn show(self, real: &Path, inside: impl AsRef<OsStr>) -> Self {
        self.bind("--ro-bind", real, inside.as_ref())
    }

    /// Lets the tool write into a folder.
    pub fn open(self, real: &Path, inside: &str) -> Self {
        self.bind("--bind", real, inside.as_ref())
    }

    pub fn command(self, program: &str, args: impl IntoIterator<Item = impl Into<OsString>>) -> Command {
        let mut command = Command::new(BWRAP);
        command.args(self.args).arg("--").arg(program).args(args.into_iter().map(Into::into));
        // The tool gives way to everything else, and is the first to go when the memory is full.
        unsafe {
            command.pre_exec(|| {
                libc::nice(10);
                let file = libc::open(c"/proc/self/oom_score_adj".as_ptr(), libc::O_WRONLY | libc::O_CLOEXEC);
                if file >= 0 {
                    libc::write(file, c"800".as_ptr().cast(), 3);
                    libc::close(file);
                }
                Ok(())
            });
        }
        command
    }
}

/// ZIP keeps the time of the clock on the wall, so the tool has to know where the wall is.
fn zone() -> String {
    let link = std::fs::read_link("/etc/localtime").unwrap_or_default();
    link.to_str().and_then(|link| link.split_once("zoneinfo/")).map_or_else(|| "UTC".into(), |(_, zone)| zone.to_owned())
}

/// What the first tool reads.
pub enum Input {
    Nothing,
    /// A password, or a list of names. It never shows up in the list of processes.
    Text(Vec<u8>),
    File(File),
}

/// Where the output of the last tool goes.
pub enum Output {
    Text,
    File(File),
}

/// A job that can be watched and stopped from outside.
#[derive(Default)]
pub struct Job {
    pub stop: Arc<AtomicBool>,
    /// Bytes of all there are, when the bridge itself carries them.
    pub moved: AtomicU64,
    pub all: u64,
    /// The folder that is being filled.
    pub place: Option<PathBuf>,
}

pub struct Done {
    /// Of each tool. None means that it was ended by a signal.
    pub codes: Vec<Option<i32>>,
    pub text: Vec<u8>,
    pub errors: String,
}

impl Done {
    /// Something after the end of a gzip file does not matter, and is only told by its program.
    pub fn is_good(&self) -> bool {
        let is_warning = |code| code == Some(2) && self.errors.contains("trailing garbage ignored");
        self.codes.iter().enumerate().all(|(at, code)| *code == Some(0) || at == 0 && self.codes.len() > 1 && is_warning(*code))
    }
}

struct Tools(Vec<Child>);

/// Whatever happens, no tool goes on alone.
impl Drop for Tools {
    fn drop(&mut self) {
        for tool in &mut self.0 {
            let _ = tool.kill();
            let _ = tool.wait();
        }
    }
}

/// Runs tools, each reading what the one before writes. `tell` hears how far it is, in percent.
pub fn run(input: Input, commands: Vec<Command>, output: Output, job: &Arc<Job>, tell: &dyn Fn(f64)) -> Answer<Done> {
    let last = commands.len() - 1;
    let mut tools = Tools(Vec::new());
    let mut errors = Vec::new();
    let mut carriers = Vec::new();
    let mut target = match output {
        Output::File(file) => Some(file),
        Output::Text => None,
    };
    for (at, mut command) in commands.into_iter().enumerate() {
        let is_silent = at == 0 && matches!(input, Input::Nothing);
        let to_file = target.take_if(|_| at == last);
        let mut child = command
            .stdin(if is_silent { Stdio::null() } else { Stdio::piped() })
            .stdout(to_file.map_or_else(Stdio::piped, Stdio::from))
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| match error.kind() {
                ErrorKind::NotFound => "The program that opens archives safely is missing".to_owned(),
                _ => format!("Archives cannot be opened: {error}"),
            })?;
        errors.push(keep(child.stderr.take(), 1 << 20));
        // The first bytes that go through the bridge are counted.
        if at > 0 {
            let (from, to) = (tools.0[at - 1].stdout.take(), child.stdin.take());
            let counted = at == 1 && !matches!(input, Input::File(_));
            carriers.push(carry(from, to, counted.then(|| Arc::clone(job))));
        }
        tools.0.push(child);
    }
    match (input, tools.0[0].stdin.take()) {
        (Input::File(file), door) => carriers.push(carry(Some(file), door, Some(Arc::clone(job)))),
        (Input::Text(text), Some(mut door)) => carriers.push(std::thread::spawn(move || drop(door.write_all(&text)))),
        _ => {}
    }
    let text = keep(tools.0[last].stdout.take(), MOST_TEXT);

    let mut codes = vec![None; last + 1];
    let mut open: Vec<usize> = (0..=last).collect();
    let mut looked = Instant::now();
    let mut seen = 0;
    while !open.is_empty() {
        open.retain(|at| match tools.0[*at].try_wait() {
            Ok(None) => true,
            Ok(Some(status)) => {
                codes[*at] = status.code();
                false
            }
            Err(_) => false,
        });
        if job.stop.load(Ordering::Relaxed) {
            return Err(STOPPED.into());
        }
        if looked.elapsed() > Duration::from_millis(300) {
            looked = Instant::now();
            if job.place.as_deref().is_some_and(|place| why_free(place).is_ok_and(|free| free < RESERVE)) {
                return Err("The disk became full, so this was stopped. No incomplete items were left".into());
            }
            let text = text.0.lock().unwrap();
            if text.len() >= MOST_TEXT {
                return Err("This archive contains more items than can be shown".into());
            }
            if job.all > 0 {
                tell((job.moved.load(Ordering::Relaxed) as f64 / job.all as f64 * 100.0).min(99.0));
            } else if let Some(percent) = last_percent(&text[seen..]) {
                tell(percent);
            }
            // A number can be cut in two, so a little of the end is read again.
            seen = text.len().saturating_sub(8);
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    for carrier in carriers {
        let _ = carrier.join();
    }
    let _ = text.1.join();
    let errors = errors.into_iter().map(|(errors, reader)| {
        let _ = reader.join();
        let errors = String::from_utf8_lossy(&errors.lock().unwrap()).into_owned();
        errors
    });
    let errors = errors.collect::<Vec<_>>().join("\n");
    let text = std::mem::take(&mut *text.0.lock().unwrap());
    Ok(Done { codes, text, errors })
}

pub const STOPPED: &str = "Stopped";

type Kept = (Arc<Mutex<Vec<u8>>>, std::thread::JoinHandle<()>);

/// Reads everything, but keeps only so much of it.
fn keep(pipe: Option<impl Read + Send + 'static>, most: usize) -> Kept {
    let kept = Arc::new(Mutex::new(Vec::new()));
    let target = Arc::clone(&kept);
    let reader = std::thread::spawn(move || {
        let Some(mut pipe) = pipe else { return };
        let mut bytes = [0; 16384];
        while let Ok(size @ 1..) = pipe.read(&mut bytes) {
            let mut kept = target.lock().unwrap();
            let room = most - kept.len();
            kept.extend_from_slice(&bytes[..size.min(room)]);
        }
    });
    (kept, reader)
}

fn carry(from: Option<impl Read + Send + 'static>, to: Option<impl Write + Send + 'static>, count: Option<Arc<Job>>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let (Some(mut from), Some(mut to)) = (from, to) else { return };
        let mut bytes = vec![0; 1 << 17];
        while let Ok(size @ 1..) = from.read(&mut bytes) {
            // The other side can have what it needs, and closes.
            if to.write_all(&bytes[..size]).is_err() {
                return;
            }
            if let Some(job) = &count {
                job.moved.fetch_add(size as u64, Ordering::Relaxed);
            }
        }
    })
}

/// 7-Zip and RAR paint " 12%" over and over again.
fn last_percent(text: &[u8]) -> Option<f64> {
    let end = text.iter().rposition(|byte| *byte == b'%')?;
    let digits = text[..end].iter().rev().take_while(|byte| byte.is_ascii_digit()).count();
    std::str::from_utf8(&text[end - digits..end]).ok()?.parse().ok().filter(|percent| *percent <= 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_number_counts() {
        assert_eq!(last_percent(b"  0%\x08\x08\x08\x08 12% 3 + big.bin\x08\x08 47% 3 + 9"), Some(47.0));
        assert_eq!(last_percent(b"\n100%\n"), Some(100.0));
        assert_eq!(last_percent(b"nothing"), None);
        assert_eq!(last_percent(b"% 999%"), None);
    }

    #[test]
    fn a_job_that_is_stopped_ends_at_once() {
        let job = Arc::new(Job::default());
        let other = Arc::clone(&job);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            other.stop.store(true, Ordering::Relaxed);
        });
        let start = Instant::now();
        let mut sleep = Command::new("sleep");
        sleep.arg("30");
        assert_eq!(run(Input::Nothing, vec![sleep], Output::Text, &job, &|_| ()).err().unwrap(), STOPPED);
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn what_goes_from_tool_to_tool_is_counted() {
        let job = Arc::new(Job::default());
        let tools = || vec![Command::new("cat"), Command::new("wc")];
        let done = run(Input::Text(vec![b'a'; 300_000]), tools(), Output::Text, &job, &|_| ()).unwrap();
        assert!(done.is_good() && String::from_utf8_lossy(&done.text).contains("300000"));
        assert_eq!(job.moved.load(Ordering::Relaxed), 300_000);
    }
}
