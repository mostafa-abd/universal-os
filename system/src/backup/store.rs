//! One backup on a disk, and restic, the program that reads and writes it. restic keeps each piece of
//! data once, encrypts it, and never changes what is there already, so a power cut or a pulled disk
//! only loses the newest version. Everybody can open such a backup on another system with restic too.

use crate::files::why;
use crate::run::Answer;
use serde_json::Value;
use std::collections::VecDeque;
use std::ffi::OsStr;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// Every version has a mark with its time, "at-1766570400". The folders for looking are named so too.
const MARK: &str = "at-";
/// Always the same, so the computer can get another name and the backup goes on.
const HOST: &str = "universal-os";

pub struct Store {
    /// "<disk>/Universal OS Backups/<name>/data"
    pub place: PathBuf,
    pub password: Option<String>,
}

/// What restic is doing now, so that it can be stopped.
static AT_WORK: Mutex<Option<u32>> = Mutex::new(None);
static STOPPED: Mutex<bool> = Mutex::new(false);

pub fn stop() {
    *STOPPED.lock().unwrap() = true;
    interrupt();
}

fn interrupt() {
    if let Some(id) = *AT_WORK.lock().unwrap() {
        // It removes its lock on the backup before it ends.
        unsafe { libc::kill(id as i32, libc::SIGINT) };
    }
}

pub fn begin() {
    *STOPPED.lock().unwrap() = false;
}

pub fn was_stopped() -> bool {
    *STOPPED.lock().unwrap()
}

/// The time in the mark of a version.
pub fn time_of(mark: &str) -> Option<u64> {
    mark.strip_prefix(MARK)?.parse().ok()
}

pub fn mark_of(time: u64) -> String {
    format!("{MARK}{time}")
}

/// So many versions stay, however full the disk is.
const ALWAYS: usize = 3;

pub const FULL: &str = "The backup disk is full";

/// The words of restic for people. `text` is all that it wrote about mistakes.
fn plain_reason(text: &str, code: i32) -> String {
    let has = |words: &[&str]| words.iter().any(|word| text.contains(word));
    match code {
        _ if has(&["no space left on device"]) => FULL.into(),
        12 => "This password is not correct".into(),
        _ if has(&["wrong password", "no key found"]) => "This password is not correct".into(),
        _ if has(&["input/output error", "no such device", "transport endpoint"]) => "The backup disk does not respond. It is damaged, or it was disconnected".into(),
        _ if has(&["read-only file system"]) => "This disk is read only".into(),
        10 => "There is no longer a backup in this place".into(),
        11 => "Another computer uses this backup at the moment".into(),
        _ => {
            let said = |line: &str| -> Option<String> {
                let value: Value = serde_json::from_str(line).ok()?;
                let message = value["message"].as_str().or(value["error"]["message"].as_str())?;
                Some(message.trim_start_matches("Fatal: ").to_owned())
            };
            let last = text.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("It failed for an unknown reason");
            said(last).unwrap_or_else(|| last.trim_start_matches("Fatal: ").to_owned())
        }
    }
}

/// Whether restic could not write a part of the backup, also after it tried again.
fn gave_up(line: &str) -> bool {
    line.starts_with("Save(<") && line.contains(">) failed: ")
}

/// Files that are not in a new version because they could not be read.
#[derive(Debug, Default, PartialEq)]
pub struct Unread {
    pub count: usize,
    /// The first ones, as restic writes their paths.
    pub first: Vec<String>,
}

impl Unread {
    /// Looks at one line of the errors. A file that was deleted in the meantime is not missing.
    fn hear(&mut self, line: &str) {
        let Some(value) = serde_json::from_str::<Value>(line).ok().filter(|value| value["message_type"] == "error") else { return };
        let reason = value["error"]["message"].as_str().unwrap_or_default();
        let Some(item) = value["item"].as_str().filter(|item| !item.is_empty() && !reason.ends_with("no such file or directory")) else { return };
        self.count += 1;
        if self.first.len() < 5 {
            self.first.push(item.to_owned());
        }
    }
}

/// A newer restic can have dropped a feature, and stops when it is asked for one that it does not know.
fn features() -> &'static str {
    static KNOWN: OnceLock<bool> = OnceLock::new();
    // Each version of the home folder has another device number. Without this, all folders would look new.
    const WANTED: &str = "device-id-for-hardlinks";
    let known = KNOWN.get_or_init(|| crate::run::words_of("restic", &["features"], 20).contains(WANTED));
    if *known { "device-id-for-hardlinks=true" } else { "" }
}

impl Store {
    fn command(&self, args: &[&OsStr]) -> Command {
        // Whoever works at the computer comes first, for the processor and for the disk.
        let mut command = Command::new("nice");
        command.args(["-n", "19", "ionice", "-c", "3", "restic", "--json", "--repo"]).arg(&self.place);
        command.arg("--cache-dir").arg(crate::files::home().join(".cache/universal-os/backup"));
        match &self.password {
            Some(password) => command.env("RESTIC_PASSWORD", password),
            None => command.arg("--insecure-no-password"),
        };
        command.args(args).env("LC_ALL", "C.UTF-8").env("GOMAXPROCS", "2").env("RESTIC_PROGRESS_FPS", "1").env("RESTIC_FEATURES", features());
        // Shared folders of Windows break off when Go interrupts a program that writes there.
        command.env("GODEBUG", "asyncpreemptoff=1");
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        command
    }

    pub fn run<Arg: AsRef<OsStr>>(&self, args: &[Arg], folder: Option<&Path>, on_line: impl FnMut(Value)) -> Answer<()> {
        self.run_and_count(args, folder, on_line).map(drop)
    }

    /// Runs restic to its end. `on_line` hears each line that it writes. The answer says what could
    /// not be read: some files belong to others, and then the rest is still good.
    fn run_and_count<Arg: AsRef<OsStr>>(&self, args: &[Arg], folder: Option<&Path>, mut on_line: impl FnMut(Value)) -> Answer<Unread> {
        let args: Vec<&OsStr> = args.iter().map(AsRef::as_ref).collect();
        let mut command = self.command(&args);
        if let Some(folder) = folder {
            command.current_dir(folder);
        }
        if was_stopped() {
            return Err("It was stopped".into());
        }
        let mut child = command.spawn().map_err(|error| format!("The program for backups did not start: {error}"))?;
        *AT_WORK.lock().unwrap() = Some(child.id());
        let errors = child.stderr.take();
        let errors = std::thread::spawn(move || {
            // Thousands of files can have the same problem. The last words say why it ended.
            let (mut last, mut unread) = (VecDeque::new(), Unread::default());
            for line in errors.into_iter().flat_map(|pipe| BufReader::new(pipe).lines().map_while(Result::ok)) {
                if last.len() == 60 {
                    last.pop_front();
                }
                unread.hear(&line);
                // On a full disk, restic 0.18 says this once and then waits for ever.
                if gave_up(&line) {
                    interrupt();
                }
                last.push_back(line);
            }
            (Vec::from(last).join("\n"), unread)
        });
        for line in child.stdout.take().into_iter().flat_map(|pipe| BufReader::new(pipe).lines().map_while(Result::ok)) {
            if let Ok(value) = serde_json::from_str(&line) {
                on_line(value);
            }
        }
        let status = child.wait().map_err(why);
        *AT_WORK.lock().unwrap() = None;
        let (errors, unread) = errors.join().unwrap_or_default();
        match status?.code() {
            Some(0) => Ok(Unread::default()),
            Some(3) => Ok(unread),
            _ if was_stopped() => Err("It was stopped".into()),
            code => Err(plain_reason(&errors, code.unwrap_or(1))),
        }
    }

    pub fn make(&self) -> Answer<()> {
        fs::create_dir_all(&self.place).map_err(why)?;
        self.run(&["init"], None, |_| ())
    }

    /// Whether the password is right and the backup can be read.
    pub fn test(&self) -> Answer<()> {
        self.run(&["cat", "config", "--no-lock"], None, |_| ())
    }

    /// The times of all versions, the newest first.
    pub fn times(&self) -> Answer<Vec<u64>> {
        let mut all = Vec::new();
        self.run(&["snapshots", "--no-lock"], None, |list| all.extend(times_in(&list)))?;
        all.sort_unstable_by_key(|time| std::cmp::Reverse(*time));
        all.dedup();
        Ok(all)
    }

    /// The name that restic gave to a version.
    pub fn name_of(&self, time: u64) -> Answer<String> {
        let mut found = None;
        self.run(&["snapshots", "--no-lock", "--tag", &mark_of(time)], None, |list| {
            found = found.take().or_else(|| list[0]["id"].as_str().map(str::to_owned));
        })?;
        found.ok_or("This version no longer exists".into())
    }

    /// Hears about every item in a version, with its path from the first folder on.
    pub fn items(&self, version: &str, mut on_item: impl FnMut(&str, bool)) -> Answer<()> {
        self.run(&["ls", version, "--no-lock"], None, |line| {
            if let Some(path) = line["path"].as_str().filter(|_| line["struct_type"] == "node" || line["message_type"] == "node") {
                on_item(path.trim_start_matches('/'), line["type"] == "dir");
            }
        })
    }

    /// A small file in a version that holds a value on one line.
    pub fn value_in(&self, version: &str, path: &str) -> Answer<Value> {
        let mut found = Value::Null;
        self.run(&["dump", version, &format!("/{path}"), "--no-lock"], None, |value| found = value)?;
        Ok(found)
    }

    /// Keeps `folder` as it is now. What stands in the file `without` is left out.
    pub fn keep(&self, folder: &Path, without: &Path, time: u64, on_line: impl FnMut(Value)) -> Answer<Unread> {
        let mark = mark_of(time);
        let without = without.to_string_lossy();
        // The folder is ".", so a version does not depend on where the home folder was.
        let args = [
            "backup", ".", "--host", HOST, "--group-by", "host", "--tag", &mark, "--exclude-file", &without,
            "--exclude-caches", "--one-file-system",
        ];
        self.run_and_count(&args, Some(folder), on_line)
    }

    /// Hourly ones for a day, daily ones for a month, weekly ones as long as there is room.
    pub fn thin(&self) -> Answer<()> {
        let args = [
            "forget", "--host", HOST, "--group-by", "host", "--keep-last", "2", "--keep-hourly", "24", "--keep-daily", "30",
            "--keep-weekly", "520",
        ];
        self.run(&args, None, |_| ())
    }

    /// Gives the room of forgotten versions back.
    pub fn tidy(&self) -> Answer<()> {
        self.run(&["prune", "--max-unused", "10%"], None, |_| ())
    }

    /// Gives back what belongs to no version: pieces of a backup that did not end, and versions that
    /// were forgotten. It writes almost nothing, so it also works on a full disk.
    pub fn clear(&self) -> Answer<()> {
        self.run(&["prune", "--max-repack-size", "0"], None, |_| ())
    }

    /// So many bytes would come to the disk with a version of `folder` as it is now.
    pub fn needed(&self, folder: &Path, without: &Path) -> Answer<u64> {
        let mut bytes = 0;
        let without = without.to_string_lossy();
        let args = [
            "backup", ".", "--dry-run", "--host", HOST, "--group-by", "host", "--exclude-file", &without, "--exclude-caches", "--one-file-system",
        ];
        self.run(&args, Some(folder), |line| {
            if line["message_type"] == "summary" {
                bytes = line["data_added_packed"].as_u64().or(line["data_added"].as_u64()).unwrap_or(0);
            }
        })?;
        Ok(bytes)
    }

    /// The times and names of all versions, the oldest first.
    fn all(&self) -> Answer<Vec<(u64, String)>> {
        let mut all = Vec::new();
        self.run(&["snapshots", "--no-lock"], None, |list| {
            let one = |one: &Value| Some((time_in(one)?, one["id"].as_str()?.to_owned()));
            all.extend(list.as_array().into_iter().flatten().filter_map(one));
        })?;
        all.sort_unstable();
        Ok(all)
    }

    /// What the versions that always stay take on the disk.
    pub fn size_of_last(&self) -> Answer<u64> {
        let all = self.all()?;
        if all.is_empty() {
            return Ok(0);
        }
        let mut bytes = 0;
        let last = all[all.len().saturating_sub(ALWAYS)..].iter().map(|(_, id)| id.as_str());
        let args: Vec<&str> = ["stats", "--mode", "raw-data", "--no-lock"].into_iter().chain(last).collect();
        self.run(&args, None, |line| bytes = line["total_size"].as_u64().unwrap_or(bytes))?;
        Ok(bytes)
    }

    /// Lets the oldest versions go, a quarter of them. The last three always stay.
    pub fn make_room(&self) -> Answer<()> {
        let all = self.all()?;
        let count = (all.len().saturating_sub(ALWAYS)).min(all.len().div_ceil(4));
        if count == 0 {
            return Err(FULL.into());
        }
        let mut args: Vec<String> = ["forget", "--prune", "--max-repack-size", "0"].map(str::to_owned).to_vec();
        args.extend(all.into_iter().take(count).map(|(_, id)| id));
        self.run(&args, None, |_| ())
    }

    /// Whether everything that belongs to the backup is there, and a part of it is read again.
    pub fn check(&self) -> Answer<()> {
        self.run(&["check", "--read-data-subset", "2%"], None, |_| ())
    }

    /// A lock stays behind when the computer lost its power. Only old ones are removed.
    pub fn unlock(&self) {
        let _ = self.run(&["unlock"], None, |_| ());
    }

    /// Shows all versions as folders, "at-<seconds>", until the child ends.
    pub fn show(&self, folder: &Path) -> Answer<Child> {
        let args = ["mount".as_ref(), folder.as_os_str(), "--path-template".as_ref(), "%t".as_ref(), "--no-lock".as_ref()];
        let mut command = self.command(&args);
        command.stdout(Stdio::null());
        let mut child = command.spawn().map_err(|error| format!("The program for backups did not start: {error}"))?;
        let device = |path: &Path| path.metadata().ok().map(|about| about.dev());
        let before = device(folder);
        for _ in 0..600 {
            if let Ok(Some(status)) = child.try_wait() {
                let mut text = String::new();
                let _ = child.stderr.take().map(|pipe| pipe.take(20_000).read_to_string(&mut text));
                return Err(plain_reason(&text, status.code().unwrap_or(1)));
            }
            if device(folder).is_some_and(|now| Some(now) != before) {
                // Nobody reads what it says from here on, and a full pipe would stop it.
                if let Some(mut pipe) = child.stderr.take() {
                    std::thread::spawn(move || std::io::copy(&mut pipe, &mut std::io::sink()));
                }
                return Ok(child);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
        Err("The backup disk does not respond".into())
    }
}

fn time_in(version: &Value) -> Option<u64> {
    version["tags"].as_array()?.iter().find_map(|tag| time_of(tag.as_str()?))
}

fn times_in(list: &Value) -> Vec<u64> {
    list.as_array().into_iter().flatten().filter_map(time_in).collect()
}

/// A path as it stands in a list of what is left out: signs with a meaning there lose it.
pub fn pattern(path: &str) -> String {
    let mut text = String::new();
    for letter in path.chars() {
        if ['*', '?', '[', ']', '\\'].contains(&letter) {
            text.push('\\');
        }
        text.push(letter);
        if letter == '$' {
            text.push('$');
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn files_that_could_not_be_read_are_counted() {
        let mut unread = Unread::default();
        for line in [
            r#"{"message_type":"error","error":{"message":"open /home/mona/a: permission denied"},"during":"archival","item":"/home/mona/a"}"#,
            r#"{"message_type":"error","error":{"message":"lstat /home/mona/b: no such file or directory"},"during":"scan","item":"/home/mona/b"}"#,
            r#"{"message_type":"exit_error","code":3,"message":"Warning: at least one source file could not be read"}"#,
            "no json",
        ] {
            unread.hear(line);
        }
        assert_eq!(unread, Unread { count: 1, first: vec!["/home/mona/a".into()] });
    }

    #[test]
    fn the_time_of_a_version_is_in_its_mark() {
        assert_eq!(time_of(&mark_of(1_766_570_400)), Some(1_766_570_400));
        assert_eq!(time_of("latest"), None);
        let list = json!([{ "id": "a", "tags": ["at-5"] }, { "id": "b" }, { "id": "c", "tags": ["other", "at-9"] }]);
        assert_eq!(times_in(&list), [5, 9]);
    }

    #[test]
    fn mistakes_have_words_for_people() {
        let wrong = r#"{"message_type":"exit_error","code":12,"message":"Fatal: wrong password or no key found"}"#;
        assert_eq!(plain_reason(wrong, 12), "This password is not correct");
        assert_eq!(plain_reason("write /x: no space left on device\n", 1), "The backup disk is full");
        assert!(gave_up("Save(<data/ea2922e260>) failed: write /x/data/ea/ea29-tmp-26: no space left on device"));
        assert!(!gave_up("Save(<data/ea2922e260>) returned error, retrying after 1s: write /x: input/output error"));
        let other = "x\n{\"message_type\":\"exit_error\",\"code\":1,\"message\":\"Fatal: odd thing\"}\n";
        assert_eq!(plain_reason(other, 1), "odd thing");
        assert_eq!(plain_reason("", 1), "It failed for an unknown reason");
    }

    #[test]
    fn a_name_is_no_pattern() {
        assert_eq!(pattern("/home/mona/A [1]*$x"), "/home/mona/A \\[1\\]\\*$$x");
    }
}
