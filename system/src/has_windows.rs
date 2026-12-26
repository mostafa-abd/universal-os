//! Whether a partition holds a Windows. The installer asks before it decides how the clock of the
//! board runs, and the keeper asks again when the old Windows is gone.
//!
//! Only the files tell it for sure. A disk with an old kind of table can have a Windows without any
//! name or type that says so, and on a new one its recovery is still there when Windows is gone.

use crate::kept::{at, At};
use crate::run::run;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

fn sign(root: &Path) -> At {
    at(root, &["Windows", "System32", "config", "SYSTEM"])
}

/// Whether the partition that is open at `root` is the one of a Windows.
pub fn is_windows(root: &Path) -> bool {
    matches!(sign(root), At::Is(_))
}

/// The same for whoever has to be sure that there is none. Nothing when it cannot be read.
pub fn look(root: &Path) -> Option<bool> {
    match sign(root) {
        At::Is(_) => Some(true),
        At::Unreadable(_) => None,
        At::Nothing | At::Link(_) => Some(false),
    }
}

/// Where a partition is open already, for everybody.
fn places(part: &str) -> Vec<PathBuf> {
    let text = run("findmnt", &["--noheadings", "--raw", "--task", "1", "--output", "TARGET", "--source", part], 20).unwrap_or_default();
    let place = |line: &str| Path::new("/proc/1/root").join(line.trim().replace("\\x20", " ").trim_start_matches('/'));
    text.lines().filter(|line| !line.trim().is_empty()).map(place).collect()
}

/// Looks into a partition, for reading only. `folder` is a place of the caller alone. Nothing when it
/// cannot be looked at: then a Windows can be in it.
pub fn holds(part: &str, format: &str, folder: &Path) -> Option<bool> {
    if format != "ntfs" {
        return Some(format == "BitLocker");
    }
    if let Some(place) = places(part).first() {
        return look(place);
    }
    let place = folder.join("another");
    fs::create_dir_all(&place).ok()?;
    run("mount", &["-t", "ntfs-3g", "-o", "ro,nosuid,nodev,noexec", part, &place.to_string_lossy()], 120).ok()?;
    let answer = look(&place);
    let _ = run("umount", &[&place.to_string_lossy()], 120);
    answer
}

/// The partitions of all disks that belong to the computer, with their formats, from "lsblk --json
/// --tree". What can be pulled out does not count, and a memory card that is soldered in does.
pub fn partitions(list: &Value) -> Vec<(String, String)> {
    let nodes = |node: &Value, key: &str| node[key].as_array().cloned().unwrap_or_default();
    let mut all = Vec::new();
    for disk in nodes(list, "blockdevices").iter().filter(|disk| disk["type"] == "disk") {
        let is_card = disk["kname"].as_str().is_some_and(|name| name.starts_with("mmcblk"));
        if !is_card && (disk["rm"] == true || disk["hotplug"] == true || disk["tran"] == "usb") {
            continue;
        }
        let parts = nodes(disk, "children");
        for part in if parts.is_empty() { std::slice::from_ref(disk) } else { &parts[..] } {
            let text = |key: &str| part[key].as_str().unwrap_or_default().to_owned();
            all.push((text("path"), text("fstype")));
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kept::tests::{Sample, BROKEN};
    use serde_json::json;

    #[test]
    fn only_the_files_tell_whether_it_is_a_windows() {
        let windows = Sample::new("sign", &[("WINDOWS/system32/config/SYSTEM", 1)]);
        assert!(is_windows(&windows.0) && look(&windows.0) == Some(true));
        for files in [&[][..], &[("Films/a.mkv", 1)], &[("Windows/notes.txt", 1)], &[("bootmgr", 1), ("Boot/BCD", 1)]] {
            assert_eq!(look(&Sample::new("sign-none", files).0), Some(false));
        }
        BROKEN.set(vec![windows.0.join("WINDOWS/system32")]);
        assert!(!is_windows(&windows.0) && look(&windows.0).is_none(), "nobody knows what it is");
        BROKEN.set(Vec::new());
    }

    #[test]
    fn other_formats_need_no_look() {
        let folder = std::env::temp_dir();
        assert_eq!(holds("/dev/null", "BitLocker", &folder), Some(true));
        for format in ["", "btrfs", "ext4", "vfat", "crypto_LUKS"] {
            assert_eq!(holds("/dev/null", format, &folder), Some(false), "{format}");
        }
    }

    /// UOS_PARTS are partitions that a script has made.
    #[test]
    #[ignore = "opens the partitions that UOS_PARTS names"]
    fn trial() {
        for part in std::env::var("UOS_PARTS").unwrap().split(' ') {
            assert!(part.starts_with("/dev/loop"), "never a real disk");
            println!("{part}: {:?}", holds(part, "ntfs", Path::new("/run/universal-os-installer")));
        }
    }

    #[test]
    fn disks_that_can_be_pulled_out_do_not_count() {
        let part = |path: &str, format: &str| json!({ "path": path, "type": "part", "fstype": format });
        let disk = |name: &str, more: Value| {
            let mut disk = json!({ "kname": name, "type": "disk", "rm": false, "hotplug": false, "tran": "sata", "children": [part(&format!("/dev/{name}1"), "ntfs")] });
            more.as_object().unwrap().iter().for_each(|(key, value)| disk[key] = value.clone());
            disk
        };
        let list = json!({ "blockdevices": [
            disk("sda", json!({})), disk("sdb", json!({ "rm": true })), disk("sdc", json!({ "tran": "usb" })), disk("sdd", json!({ "hotplug": true })),
            disk("mmcblk0", json!({ "rm": true })), disk("loop0", json!({ "type": "loop" })), { "path": "/dev/sde", "kname": "sde", "type": "disk", "fstype": "ntfs" },
        ] });
        let names: Vec<String> = partitions(&list).into_iter().map(|(path, _)| path).collect();
        assert_eq!(names, ["/dev/sda1", "/dev/mmcblk01", "/dev/sde"]);
    }
}
