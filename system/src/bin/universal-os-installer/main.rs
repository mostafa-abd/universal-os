//! Installs Universal OS on a disk. Runs as root, only in the live system, and is started by
//! systemd when the shell asks for something. See docs/architecture.md.
//!
//! { "ask": "disks" }  the disks of this computer. Changes nothing.
//! { "ask": "key" }    a new recovery key, which the user writes down before anything starts.
//! { "ask": "start" }  installs, with the answers of the user. See request.rs.
//! { "ask": "watch" }  follows an installation that runs already.
//! { "ask": "look", "disk", "size", "state", "removable" }   what is on the partitions of a disk with
//!                     Windows, and which files and programs could move. Changes nothing.
//! { "ask": "inside", "windows", "path" }  one folder of Windows. The disk is named as for "look".
//! { "ask": "size", "windows", "path" }    how large it is, or one file
//! { "ask": "back" }   puts Windows back as it was, on the disk that is named as for "look"
//! { "ask": "skip" }   ends the download of updates. They come after the first start instead.
//!
//! { "ask": "leave", "what": "restart" or "off" }   before the end of the live system. Without "what" it goes on.
//!
//! With the words "leave restart" or "leave off" it finishes the end of the live system: leave.rs.

#[path = "../../asleep.rs"]
mod asleep;
mod careful;
mod disks;
mod install;
mod leave;
#[allow(dead_code)]
#[path = "../../has_windows.rs"]
mod has_windows;
#[allow(dead_code)]
#[path = "../../hive.rs"]
mod hive;
#[allow(dead_code)]
#[path = "../../joined.rs"]
mod joined;
#[allow(dead_code)]
#[path = "../../junction.rs"]
mod junction;
#[allow(dead_code)]
#[path = "../../kept.rs"]
mod kept;
#[path = "../../left_out.rs"]
mod left_out;
#[path = "../../long_name.rs"]
#[allow(dead_code)]
mod long_name;
#[allow(dead_code)]
#[path = "../../luks.rs"]
mod luks;
#[path = "../../main_file.rs"]
mod main_file;
mod moving;
mod networks;
mod ntfs;
#[allow(dead_code)]
#[path = "../../people.rs"]
mod people;
mod plan;
mod program_folder;
mod programs;
#[path = "../../recovery_key.rs"]
mod recovery_key;
mod replace;
mod request;
#[allow(dead_code)]
#[path = "../../run.rs"]
mod run;
#[allow(dead_code)]
#[path = "../../socket.rs"]
mod socket;
mod stage;
mod swap;
mod target;
#[allow(dead_code)]
#[path = "../../undo.rs"]
mod undo;
mod updates;

use disks::Glance;
use request::Request;
use run::Answer;
use serde_json::{json, Value};
use socket::Caller;
use std::fs;
use std::path::Path;
use std::process::exit;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

#[derive(Default)]
struct Progress {
    running: bool,
    step: &'static str,
    percent: u8,
    /// How it ended, until another one starts.
    /// What became of the updates is in it, see updates.rs.
    result: Option<Answer<&'static str>>,
}

#[derive(Default)]
struct Job {
    progress: Mutex<Progress>,
    changed: Condvar,
}

impl Job {
    fn set(&self, change: impl FnOnce(&mut Progress)) {
        change(&mut self.progress.lock().unwrap());
        self.changed.notify_all();
    }

    fn is_running(&self) -> bool {
        self.progress.lock().unwrap().running
    }

    fn start(self: &Arc<Self>, request: Request) -> Answer<()> {
        let mut progress = self.progress.lock().unwrap();
        if progress.running {
            return Err("An installation is already running".into());
        }
        *progress = Progress { running: true, step: "check", ..Progress::default() };
        let job = Arc::clone(self);
        // It goes on when the desktop is restarted. Half a system would help nobody.
        std::thread::spawn(move || {
            let tell = |step, percent| job.set(|progress| (progress.step, progress.percent) = (step, percent));
            // The pages wait for an end, whatever happens.
            let work = || {
                let _one = alone();
                install::install(&request, &tell)
            };
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).unwrap_or_else(|_| Err("The installation stopped unexpectedly".into()));
            job.set(|progress| {
                progress.running = false;
                progress.result = Some(result);
            });
        });
        Ok(())
    }

    /// Tells every step, and answers when the installation has ended.
    fn follow(&self, caller: &mut Caller) -> Answer<Value> {
        let mut progress = self.progress.lock().unwrap();
        if !progress.running && progress.result.is_none() {
            return Ok(json!({ "state": "none" }));
        }
        let mut last = None;
        while progress.running {
            let now = (progress.step, progress.percent);
            if last != Some(now) {
                last = Some(now);
                drop(progress);
                if !caller.tell(json!({ "step": now.0, "percent": now.1 })) {
                    return Err("Nobody listens".into());
                }
                progress = self.progress.lock().unwrap();
                continue;
            }
            progress = self.changed.wait(progress).unwrap();
        }
        match &progress.result {
            Some(Err(reason)) => Err(reason.clone()),
            Some(Ok(updates)) => Ok(json!({ "state": "done", "updates": updates })),
            None => Ok(json!({ "state": "none" })),
        }
    }
}

fn alone() -> MutexGuard<'static, ()> {
    swap::ALONE.lock().unwrap_or_else(PoisonError::into_inner)
}

fn answer(job: &Arc<Job>, request: &Value, caller: &mut Caller) -> Answer<Value> {
    match request["ask"].as_str() {
        Some("disks") => {
            // While it installs, nobody else opens the partitions, and nobody waits for that. It can have begun
            // while this waited.
            let one = (!job.is_running()).then(alone).filter(|_| !job.is_running());
            let all = if one.is_some() { swap::ready() } else { disks::now() };
            let glance = |disk| if one.is_some() { moving::glance(disk, Path::new(install::FOLDER)) } else { Glance::default() };
            Ok(all?.iter().map(|disk| disks::describe(disk, &glance(disk))).collect())
        }
        Some("key") => recovery_key::Key::new().map(|key| key.shown().into()),
        Some("start") => {
            let read = |path| fs::read_to_string(path).unwrap_or_default();
            let taken = [read("/etc/passwd"), read("/etc/group")].map(|text| request::names_in(&text)).concat();
            job.start(Request::read(request, &taken)?)?;
            job.follow(caller)
        }
        Some(ask @ ("look" | "inside" | "size" | "room" | "back")) => {
            // One at a time: they open the same partition. None of them comes in between an installation.
            let _one = alone();
            if job.is_running() {
                return Err("An installation is already running".into());
            }
            swap::answer(ask, request)
        }
        Some("watch") => job.follow(caller),
        Some("leave") => leave::prepare(request["what"].as_str()).map(|()| Value::Null),
        Some("skip") => {
            let step = job.progress.lock().unwrap().step;
            if step == "updates" {
                updates::skip();
            }
            Ok(Value::Null)
        }
        _ => Err("Unknown request".into()),
    }
}

fn is_live() -> bool {
    fs::read_to_string("/proc/cmdline").is_ok_and(|line| line.split_whitespace().any(|word| word == "boot=live"))
}

fn main() {
    if unsafe { libc::geteuid() } != 0 || !is_live() {
        eprintln!("The installer runs only in the live system, started by systemd.");
        exit(1);
    }
    if let [_, ask, what] = &std::env::args().collect::<Vec<_>>()[..] {
        if ask == "leave" {
            if let Err(error) = leave::run(what) {
                eprintln!("{error}");
                exit(1);
            }
            return;
        }
    }
    let job = Arc::new(Job::default());
    let resting = Arc::clone(&job);
    // After an installation it stays, so the shell can still ask how it ended.
    let may_leave = move || {
        let progress = resting.progress.lock().unwrap();
        !progress.running && progress.result.is_none()
    };
    let served = socket::serve(Duration::from_secs(60), may_leave, move |request, caller| answer(&job, request, caller));
    if let Err(error) = served {
        eprintln!("{error}");
        exit(1);
    }
}
