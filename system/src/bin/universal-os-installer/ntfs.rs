//! The partition of Windows: in which state it is, how small it can get, and the commands that make
//! it smaller or give it its size back. ntfsresize moves the files out of the way and loses none.

use crate::asleep::{self, HIBERNATED, UNCLEAN};
use crate::plan::Command;
use crate::run::Answer;

/// Windows makes these again when it starts. Nothing else on its partition is ever deleted.
pub const PAGE_FILES: [&str; 3] = ["pagefile.sys", "swapfile.sys", "hiberfil.sys"];

const SHUT_DOWN: &str = "Start Windows, open a command prompt as administrator, type \"shutdown /s /t 0\", and start this installer again when the computer is off";
pub const WANTS_CHECK: &str = "Windows must check its drive first. Start Windows, wait until the check is complete, shut it down, and start this installer again";

/// What ntfs-3g.probe says about writing to a partition. Nothing when it can be written.
pub fn problem_of(code: i32) -> Option<String> {
    Some(match code {
        0 => return None,
        12 => "This is not a partition of Windows".into(),
        HIBERNATED => format!("Windows is in hibernation and was not shut down completely. Fast Startup has the same effect. {SHUT_DOWN}"),
        UNCLEAN => format!("Windows was not shut down properly. {SHUT_DOWN}"),
        16 => "This partition is in use right now".into(),
        17 => "This partition belongs to a group of disks (RAID)".into(),
        _ => WANTS_CHECK.to_owned(),
    })
}

/// In bytes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Volume {
    pub size: u64,
    /// It cannot get smaller than this.
    pub smallest: u64,
}

/// Reads what "ntfsresize --info" writes.
pub fn volume(text: &str) -> Option<Volume> {
    let number = |line: &str| line.split_whitespace().find_map(|word| word.parse::<u64>().ok());
    let after = |start: &str| text.lines().find_map(|line| line.trim().strip_prefix(start)).and_then(number);
    let size = after("Current volume size:")?;
    // A full one has no such line.
    let smallest = after("You might resize at").unwrap_or(size);
    Some(Volume { size, smallest })
}

fn command(parts: &[&str]) -> Command {
    parts.iter().map(|part| (*part).to_owned()).collect()
}

/// Also looks whether every file is where its notes say, so a damaged partition ends here. After it
/// was made smaller, Windows is asked to check it. Only `ours` says that this is no damage.
pub fn info(part: &str, ours: bool) -> Command {
    let mut info = command(&["ntfsresize", "--info", "--no-progress-bar"]);
    info.extend(ours.then(|| "--force".to_owned()));
    info.push(part.to_owned());
    info
}

/// "Force" leaves out the question whether one is sure.
pub fn shrink(part: &str, bytes: u64, only_try: bool) -> Command {
    let mut shrink = command(&["ntfsresize", "--force", "--no-progress-bar", "--size", &bytes.to_string()]);
    shrink.extend(only_try.then(|| "--no-action".to_owned()));
    shrink.push(part.to_owned());
    shrink
}

/// As large as its partition again.
pub fn grow(part: &str) -> Command {
    command(&["ntfsresize", "--force", "--no-progress-bar", part])
}

/// Nothing in it runs, and it cannot bring devices.
pub fn mount(part: &str, place: &str, write: bool) -> Command {
    let options = if write { "rw,nosuid,nodev,noexec" } else { "ro,nosuid,nodev,noexec" };
    command(&["mount", "-t", "ntfs-3g", "-o", options, part, place])
}

/// Asks whether the partition could be written, without writing.
pub fn state(part: &str) -> Answer<Option<String>> {
    asleep::code(part).map(problem_of)
}

#[cfg(test)]
mod tests {
    use super::*;

    const INFO: &str = "ntfsresize v2022.10.3 (libntfs-3g)\nDevice name        : /dev/sda2\nNTFS volume version: 3.1\nCluster size       : 4096 bytes\nCurrent volume size: 136262447616 bytes (136263 MB)\nCurrent device size: 136262451200 bytes (136263 MB)\nChecking filesystem consistency ...\nAccounting clusters ...\nSpace in use       : 121000 MB (88.8%)\nCollecting resizing constraints ...\nYou might resize at 121000001536 bytes or 121001 MB (freeing 15262 MB).\n";

    #[test]
    fn the_sizes_are_read() {
        assert_eq!(volume(INFO), Some(Volume { size: 136_262_447_616, smallest: 121_000_001_536 }));
        let full = INFO.lines().filter(|line| !line.starts_with("You might")).collect::<Vec<_>>().join("\n");
        assert_eq!(volume(&full), Some(Volume { size: 136_262_447_616, smallest: 136_262_447_616 }));
        assert_eq!(volume("ERROR: Volume is scheduled for check."), None);
    }

    #[test]
    fn only_a_windows_that_was_shut_down_is_changed() {
        assert_eq!(problem_of(0), None);
        assert!(problem_of(14).unwrap().contains("Fast Startup"));
        assert!(problem_of(15).unwrap().contains("not shut down properly"));
        for code in [-1, 1, 11, 12, 13, 16, 17, 18, 99] {
            assert!(problem_of(code).is_some(), "{code}");
        }
    }

    #[test]
    fn a_try_never_writes() {
        assert!(shrink("/dev/sda2", 5, true).contains(&"--no-action".to_owned()));
        assert_eq!(shrink("/dev/sda2", 5, false), ["ntfsresize", "--force", "--no-progress-bar", "--size", "5", "/dev/sda2"]);
        assert!(!info("/dev/sda2", false).contains(&"--force".to_owned()));
        assert!(mount("/dev/sda2", "/x", false)[4].starts_with("ro,"));
    }
}
