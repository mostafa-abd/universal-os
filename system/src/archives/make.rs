//! Makes archives. The tool sees only the chosen items, side by side in one folder, and takes
//! everything it finds there. So no name can ever be read as an option or as a pattern.

use super::out::place;
use super::room::{run, Done, Input, Output, Room};
use super::{names_like, plain_reason, rar, Nest, Watch, BSDTAR, SEVEN};
use crate::files::{existing, good_name, item, why};
use crate::run::Answer;
use serde_json::{json, Value};
use std::ffi::{CString, OsString};
use std::fs::{self, File};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Command;

/// One folder can be compressed with everything in it, but nobody chooses more items one by one.
const MOST_ITEMS: usize = 2000;
const MB: u64 = 1_000_000;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Format {
    Zip,
    Seven,
    Rar,
    /// With the program that packs the tar archive.
    Tar(&'static str),
}

impl Format {
    fn find(name: &str) -> Option<Self> {
        Some(match name {
            "zip" => Format::Zip,
            "7z" => Format::Seven,
            "rar" => Format::Rar,
            "tar.gz" => Format::Tar("gz"),
            "tar.xz" => Format::Tar("xz"),
            "tar.zst" => Format::Tar("zst"),
            _ => return None,
        })
    }
}

pub struct Order {
    format: Format,
    end: String,
    /// 0 is quick, 1 is normal, 2 is small.
    level: usize,
    password: Option<String>,
    hides_names: bool,
    /// In bytes. 0 makes one file.
    part: u64,
}

impl Order {
    pub fn read(wish: &Value) -> Answer<Self> {
        let end = wish["format"].as_str().unwrap_or_default().to_owned();
        let format = Format::find(&end).ok_or("Unknown request")?;
        let level = wish["level"].as_u64().unwrap_or(1).min(2) as usize;
        let password = wish["password"].as_str().filter(|password| !password.is_empty()).map(str::to_owned);
        let part = wish["part"].as_u64().unwrap_or(0);
        if let (Format::Tar(_), true) = (format, password.is_some() || part > 0) {
            return Err("This format does not support passwords or parts".into());
        }
        if let Some(password) = &password {
            let is_plain = password.bytes().all(|byte| (0x20..0x7f).contains(&byte)) && password.len() < 100;
            if format == Format::Zip && !is_plain {
                return Err("The password of a ZIP file can only contain Latin letters, digits and symbols".into());
            }
            if password.chars().any(char::is_control) || password.len() > 120 {
                return Err("This password cannot be used".into());
            }
        }
        if part > 0 && part < MB {
            return Err("A part must have at least 1 MB".into());
        }
        Ok(Order { format, end, level, password, hides_names: wish["hideNames"] == true, part })
    }

    /// The same password two times, because some tools ask again.
    fn input(&self) -> Input {
        self.password.as_ref().map_or(Input::Nothing, |password| Input::Text(format!("{password}\n{password}\n").into_bytes()))
    }

    fn seven_args(&self, power: (u64, usize)) -> Vec<String> {
        let mut args: Vec<String> = ["a", "-spd", "-snl", "-bso0", "-bsp1"].map(Into::into).to_vec();
        if self.format == Format::Zip {
            args.extend(["-tzip".into(), "-mcu=on".into(), format!("-mx={}", [1, 5, 7][self.level])]);
        } else {
            args.extend(["-t7z".into(), format!("-mx={}", [1, 5, 9][self.level]), format!("-md={}m", power.0), format!("-mmt={}", power.1)]);
        }
        if self.password.is_some() {
            args.push("-p".into());
            args.extend(match self.format {
                Format::Zip => Some("-mem=AES256".into()),
                _ => self.hides_names.then(|| "-mhe=on".into()),
            });
        }
        if self.part > 0 {
            args.push(format!("-v{}b", self.part));
        }
        args
    }

    fn rar_args(&self) -> Vec<String> {
        let mut args: Vec<String> = ["a", "-cfg-", "-r", "-ol", "-idcdn", "-y"].map(Into::into).to_vec();
        args.push(format!("-m{}", [1, 3, 5][self.level]));
        if self.password.is_some() {
            args.push(if self.hides_names { "-hp" } else { "-p" }.into());
        }
        if self.part > 0 {
            args.push(format!("-v{}b", self.part));
        }
        args
    }
}

/// The dictionary in MB and the threads for 7z. The better a file is packed, the more memory that
/// takes, and it must not push the open apps out: at most a quarter of what the computer has.
fn power(level: usize, cores: usize, memory: u64) -> (u64, usize) {
    let mut dictionary = [4, 32, 64][level.min(2)];
    let mut threads = cores.clamp(1, 8);
    // Two threads share a block of memory of about twelve dictionaries.
    let needed = |dictionary: u64, threads: usize| (dictionary * 12 << 20) * threads.div_ceil(2) as u64;
    while needed(dictionary, threads) > memory / 4 && threads > 2 {
        threads -= 1;
    }
    while needed(dictionary, threads) > memory / 4 && dictionary > 4 {
        dictionary /= 2;
    }
    (dictionary, threads)
}

/// How much there is to pack. Links are not followed, as the tools do it.
fn weigh(path: &Path) -> u64 {
    let Ok(about) = path.symlink_metadata() else { return 0 };
    if !about.is_dir() {
        return about.len();
    }
    fs::read_dir(path).into_iter().flatten().flatten().map(|entry| weigh(&entry.path())).sum::<u64>() + 1024
}

/// `{ items: ["Documents/a"], to: "Documents", name: "a", format: "zip", level: 1, password,
/// hideNames, part, job }`. Answers with the names of the new files and of what could not be read.
pub fn make(wish: &Value, watch: &Watch) -> Answer<Value> {
    let order = Order::read(wish)?;
    let name = good_name(wish["name"].as_str().unwrap_or_default())?;
    let target = existing(wish["to"].as_str().unwrap_or_default())?;
    let paths: Vec<&str> = wish["items"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if paths.is_empty() || paths.len() > MOST_ITEMS {
        return Err(if paths.is_empty() { "There is nothing to compress" } else { "There are too many items. First put them into one folder" }.into());
    }
    let mut items: Vec<(PathBuf, OsString)> = Vec::new();
    for path in paths {
        // The name is the one that the user sees, also of a link.
        let name = item(path)?.file_name().unwrap_or_default().to_owned();
        let real = existing(path)?;
        if target.starts_with(&real) && real.is_dir() {
            return Err("Choose a location outside the items that you compress".into());
        }
        if items.iter().any(|(_, other)| *other == name) {
            return Err(format!("Two of these items are called “{}”", name.to_string_lossy()));
        }
        items.push((real, name));
    }
    let all: u64 = items.iter().map(|(real, _)| weigh(real)).sum();
    if order.part > 0 && all / order.part > 900 {
        return Err("There would be too many parts. Make them larger".into());
    }
    make_at(&order, &items, all, &target, name, watch)
}

/// Each item comes with its name in the archive.
pub fn make_at(order: &Order, items: &[(PathBuf, OsString)], all: u64, target: &Path, name: &str, watch: &Watch) -> Answer<Value> {
    let nest = Nest::new(target)?;
    let (mut missed, mut special) = (Vec::new(), Vec::new());
    for (real, name) in items {
        find_special(real, Path::new(name), &mut special);
    }
    let items: Vec<_> = items.iter().filter(|(_, name)| !special.iter().any(|path| path.as_os_str() == name)).cloned().collect();
    if items.is_empty() {
        return Err("Only files and folders can be compressed".into());
    }
    let done = pack(order, &items, all, &nest.path, name, watch, &special, &mut missed)?;
    missed.extend(judge(order.format, &done)?);
    let made = hand_over(&nest.path, target, name, &order.end)?;
    let mut answer = json!({ "names": made, "missed": missed });
    if !special.is_empty() {
        answer["special"] = special.iter().map(|path| path.to_string_lossy()).collect();
    }
    Ok(answer)
}

/// Finds pipes, sockets and devices. They hold nothing, and a tool that opens a pipe waits for ever.
fn find_special(real: &Path, name: &Path, found: &mut Vec<PathBuf>) {
    let Ok(kind) = real.symlink_metadata().map(|about| about.file_type()) else { return };
    if kind.is_dir() {
        for entry in fs::read_dir(real).into_iter().flatten().flatten() {
            find_special(&entry.path(), &name.join(entry.file_name()), found);
        }
    } else if !kind.is_file() && !kind.is_symlink() {
        found.push(name.to_owned());
    }
}

/// The arguments that leave them out. In RAR these signs stand for other names, and more would be missing.
fn without(special: &[PathBuf], start: &str, has_patterns: bool) -> Answer<Vec<OsString>> {
    let one = |path: &PathBuf| {
        if has_patterns && path.as_os_str().as_bytes().iter().any(|byte| b"*?".contains(byte)) {
            return Err(format!("“{}” is not a file, and RAR cannot leave it out. Choose another format", path.display()));
        }
        let mut arg = OsString::from(start);
        arg.push(path);
        Ok(arg)
    };
    special.iter().map(one).collect()
}

/// Lists an item and all that is in it, by the names in the archive. bsdtar leaves the rest of a
/// folder out after the first file that it cannot read, so it gets every name by itself.
fn walk(real: &Path, name: &Path, found: &mut Vec<u8>, missed: &mut Vec<String>) {
    let kind = real.symlink_metadata().map(|about| about.file_type());
    let can = |rights| CString::new(real.as_os_str().as_bytes()).is_ok_and(|path| unsafe { libc::access(path.as_ptr(), rights) } == 0);
    let is_folder = kind.as_ref().is_ok_and(|kind| kind.is_dir());
    let is_good = match kind {
        Ok(kind) if kind.is_dir() => can(libc::R_OK | libc::X_OK),
        Ok(kind) if kind.is_file() => can(libc::R_OK),
        // What is special was told before.
        Ok(kind) if !kind.is_symlink() => return,
        Ok(_) => true,
        Err(_) => false,
    };
    if !is_good {
        return missed.push(name.to_string_lossy().into_owned());
    }
    found.extend_from_slice(name.as_os_str().as_bytes());
    found.push(0);
    if is_folder {
        let mut inside: Vec<OsString> = fs::read_dir(real).into_iter().flatten().flatten().map(|entry| entry.file_name()).collect();
        inside.sort();
        for entry in inside {
            walk(&real.join(&entry), &name.join(&entry), found, missed);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn pack(order: &Order, items: &[(PathBuf, OsString)], all: u64, nest: &Path, name: &str, watch: &Watch, special: &[PathBuf], missed: &mut Vec<String>) -> Answer<Done> {
    let room = || items.iter().fold(Room::new(), |room, (real, name)| room.show(real, Path::new("/in").join(name)));
    let file = format!("{name}.{}", order.end);
    let tell = |percent| watch.progress(percent);
    let one = |command: Command| run(order.input(), vec![command], Output::Text, &watch.job(0, Some(nest)), &tell);
    let with_target = |args: Vec<String>, without: Vec<OsString>| {
        args.into_iter().map(OsString::from).chain(without).chain(["--".into(), format!("/out/{file}").into()]).collect::<Vec<_>>()
    };
    match order.format {
        Format::Zip | Format::Seven => {
            let memory = crate::processes::value(&fs::read_to_string("/proc/meminfo").unwrap_or_default(), "MemTotal") * 1024;
            let cores = std::thread::available_parallelism().map_or(1, usize::from);
            one(room().open(nest, "/out").command(SEVEN, with_target(order.seven_args(power(order.level, cores, memory)), without(special, "-x!", false)?)))
        }
        Format::Rar => one(rar::enter(room().open(nest, "/out"))?.command(rar::INSIDE, with_target(order.rar_args(), without(special, "-x", true)?))),
        Format::Tar(packer) => {
            let level = |levels: [&str; 3]| levels[order.level].to_owned();
            let (program, args) = match packer {
                "gz" => ("/usr/bin/gzip", vec!["-n".into(), "-c".into(), level(["-1", "-6", "-9"])]),
                "zst" => ("/usr/bin/zstd", vec!["-q".into(), "-c".into(), "-T0".into(), level(["-3", "-10", "-17"])]),
                _ => (SEVEN, ["a", "-txz", "-an", "-si", "-so", "-bso0", "-bsp0"].map(String::from).into_iter().chain([level(["-mx=1", "-mx=5", "-mx=9"]), "-md=32m".into()]).collect()),
            };
            let list = room().command(BSDTAR, ["--null", "-n", "-T", "-", "-cf", "-"]);
            let mut names = Vec::new();
            for (real, name) in items {
                walk(real, Path::new(name), &mut names, missed);
            }
            if names.is_empty() {
                return Err("You are not allowed to read this".into());
            }
            let file = File::create_new(nest.join(&file)).map_err(why)?;
            run(Input::Text(names), vec![list, Room::new().command(program, args)], Output::File(file), &watch.job(all, Some(nest)), &tell)
        }
    }
}

/// The items that could not be read. An archive without them is still a good one, but the user
/// has to know. Anything else went wrong as a whole.
fn judge(format: Format, done: &Done) -> Answer<Vec<String>> {
    if done.is_good() {
        return Ok(Vec::new());
    }
    let text = format!("{}\n{}", done.errors, String::from_utf8_lossy(&done.text));
    if let Some(reason) = plain_reason(&text) {
        return Err(reason);
    }
    let name = |line: &str| match format {
        Format::Rar => line.strip_prefix("Cannot open ").map(str::to_owned),
        Format::Tar(_) => Some(line.strip_prefix("bsdtar: Can't open `")?.rsplit_once("': ")?.0.to_owned()),
        _ => Some(line.split_once(" : errno=")?.0.to_owned()),
    };
    let mut missed: Vec<String> = text.lines().filter_map(name).collect();
    missed.dedup();
    let was_made = match format {
        Format::Rar => matches!(done.codes[..], [Some(1 | 6)]),
        Format::Tar(_) => matches!(done.codes[..], [Some(1), Some(0)]),
        _ => done.codes == [Some(1)],
    };
    if was_made && !missed.is_empty() {
        return Ok(missed);
    }
    let reason = text.lines().rev().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default().chars().take(200).collect::<String>();
    Err(format!("The archive could not be made. {reason}"))
}

/// Moves what was made to its place. All parts get the same new name when one is taken.
fn hand_over(nest: &Path, target: &Path, name: &str, end: &str) -> Answer<Vec<String>> {
    let mut made: Vec<String> = fs::read_dir(nest).map_err(why)?.flatten().filter_map(|entry| entry.file_name().into_string().ok()).collect();
    made.sort();
    let whole = format!("{name}.{end}");
    if let [one] = &made[..] {
        // A first part without a second one is a whole archive.
        return Ok(vec![place(&nest.join(one), target, &whole, false)?]);
    }
    let ends: Vec<&str> = made.iter().filter_map(|made| made.strip_prefix(name)).collect();
    if made.is_empty() || ends.len() != made.len() {
        return Err("The archive could not be made".into());
    }
    let is_free = |base: &String| ends.iter().all(|end| target.join(format!("{base}{end}")).symlink_metadata().is_err());
    let base = names_like(name, true).take(10_000).find(is_free).ok_or("There are too many items with this name")?;
    made.iter().zip(&ends).map(|(made, end)| place(&nest.join(made), target, &format!("{base}{end}"), false)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_small_computer_packs_with_less() {
        const GB: u64 = 1 << 30;
        assert_eq!(power(1, 8, 32 * GB), (32, 8));
        assert_eq!(power(1, 4, 2 * GB), (32, 2));
        assert_eq!(power(2, 4, 2 * GB), (32, 2));
        assert_eq!(power(2, 16, 16 * GB), (64, 8));
        assert_eq!(power(0, 1, GB / 2), (4, 1));
    }

    #[test]
    fn orders_are_checked() {
        let read = |wish: Value| Order::read(&wish);
        assert!(read(json!({ "format": "exe" })).is_err());
        assert!(read(json!({ "format": "zip", "password": "سر" })).err().unwrap().contains("Latin"));
        assert!(read(json!({ "format": "7z", "password": "سر" })).is_ok());
        assert!(read(json!({ "format": "7z", "password": "a\nb" })).is_err());
        assert!(read(json!({ "format": "tar.gz", "password": "a" })).is_err());
        assert!(read(json!({ "format": "zip", "part": 10 })).is_err());
        let order = read(json!({ "format": "7z", "password": "a", "hideNames": true, "part": 5_000_000, "level": 2 })).unwrap();
        let args = order.seven_args((64, 2)).join(" ");
        assert!(args.ends_with("-mx=9 -md=64m -mmt=2 -p -mhe=on -v5000000b"), "{args}");
        assert!(!args.contains("-pa"), "the password is not among the arguments");
        let args = read(json!({ "format": "rar", "password": "a" })).unwrap().rar_args().join(" ");
        assert!(args.ends_with("-m3 -p"), "{args}");
    }

    #[test]
    fn rar_does_not_leave_out_more_than_it_should() {
        assert_eq!(without(&["d/pipe".into()], "-x", true).unwrap(), ["-xd/pipe"]);
        assert!(without(&["d/p*".into()], "-x", true).is_err());
        assert_eq!(without(&["d/p*".into()], "-x!", false).unwrap(), ["-x!d/p*"]);
    }

    #[test]
    fn what_could_not_be_read_is_told() {
        let done = |codes: &[i32], errors: &str| Done { codes: codes.iter().map(|code| Some(*code)).collect(), text: Vec::new(), errors: errors.into() };
        assert_eq!(judge(Format::Zip, &done(&[1], "noread : errno=13 : Permission denied\n----")).unwrap(), ["noread"]);
        assert_eq!(judge(Format::Rar, &done(&[6], "Cannot open a b\nPermission denied")).unwrap(), ["a b"]);
        assert_eq!(judge(Format::Tar("gz"), &done(&[1, 0], "bsdtar: Can't open `a/b': Permission denied\nbsdtar: Error exit")).unwrap(), ["a/b"]);
        assert!(judge(Format::Zip, &done(&[2], "errno=28 : No space left on device")).unwrap_err().contains("full"));
        assert!(judge(Format::Zip, &done(&[2], "E_FAIL")).is_err());
    }
}
