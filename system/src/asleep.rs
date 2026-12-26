//! Whether Windows has let go of its partition. After hibernation, Fast Startup or a power cut, its
//! newest files can be written down where only Windows itself finds them. The installer asks before it
//! changes the partition, and the keeper before it says that nothing is left there.

use crate::run::Answer;
use std::process::{Command, Stdio};

pub const HIBERNATED: i32 = 14;
pub const UNCLEAN: i32 = 15;

/// What ntfs-3g.probe says about writing to a partition: 0 when Windows is done with it. Nothing is
/// written, and it can be open for reading meanwhile.
pub fn code(part: &str) -> Answer<i32> {
    let status = Command::new("ntfs-3g.probe")
        .args(["--readwrite", part])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| format!("ntfs-3g.probe did not start: {error}"))?;
    Ok(status.code().unwrap_or(-1))
}
