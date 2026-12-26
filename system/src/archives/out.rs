//! Takes files out of an archive. The tool writes into a new hidden folder next to the target.
//! What it left there is looked through before anything of it gets its place, so a stopped or
//! hostile extraction never shows up in the folders of the user.

use super::look::{show, Item, Tool};
use super::names::Page;
use super::room::{run, Done, Input, Job, Output, Room};
use super::{names_like, Nest, Opened, BSDTAR, SEVEN};
use crate::carry::move_new;
use crate::files::why;
use crate::run::Answer;
use std::collections::{hash_map::Entry, BTreeSet, HashMap};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, FileTimes, Permissions};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::PermissionsExt;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

/// Deeper than people make folders, and deep enough to make every program slow.
const DEEPEST: usize = 128;

#[derive(Default)]
pub struct Taken {
    /// The names of the new items in the target.
    pub names: Vec<String>,
    /// Links and devices that nobody should get out of an archive.
    pub unsafe_items: usize,
    /// Damaged ones.
    pub missed: Vec<String>,
}

/// The paths of the tool for what the user chose. A folder is named once, not with all its files.
fn chosen(items: &[Item], page: Option<&Page>, wanted: &[Vec<String>]) -> Vec<OsString> {
    let mut found = BTreeSet::new();
    for item in items {
        let steps = item.steps(page);
        let Some(wish) = wanted.iter().find(|wish| steps.starts_with(wish)) else { continue };
        let path = item.tool.as_bytes();
        // Only a path without odd steps can be cut at the folder. Others are named as a whole.
        let is_plain = path.split(|byte| *byte == b'/').count() == steps.len();
        let end = path.iter().enumerate().filter(|(_, byte)| **byte == b'/').nth(wish.len() - 1).map(|(at, _)| at);
        found.insert(OsStr::from_bytes(&path[..end.filter(|_| is_plain).unwrap_or(path.len())]).to_owned());
    }
    found.into_iter().collect()
}

/// bsdtar reads the names as patterns.
fn quoted(name: &OsStr) -> OsString {
    let mut bytes = Vec::new();
    for byte in name.as_bytes() {
        if b"*?[]\\".contains(byte) {
            bytes.push(b'\\');
        }
        bytes.push(*byte);
    }
    std::os::unix::ffi::OsStringExt::from_vec(bytes)
}

/// Two items whose names differ only in capital letters. In a tar archive, the same name twice is a
/// newer version of one file, so that is none.
fn twins(items: &[Item], names: &[OsString]) -> Option<(String, String)> {
    let mut known: HashMap<String, &Item> = HashMap::new();
    let wanted = items.iter().filter(|item| names.is_empty() || names.iter().any(|name| Path::new(&item.tool).starts_with(name)));
    for item in wanted {
        match known.entry(item.tool.to_string_lossy().trim_end_matches('/').to_lowercase()) {
            Entry::Occupied(other) if other.get().tool != item.tool && !(item.folder && other.get().folder) => {
                return Some((other.get().tool.to_string_lossy().into_owned(), item.tool.to_string_lossy().into_owned()));
            }
            Entry::Occupied(_) => {}
            Entry::Vacant(free) => drop(free.insert(item)),
        }
    }
    None
}

/// Whether "a" and "A" are one name on this disk, as on those from Windows.
fn is_case_blind(folder: &Path) -> bool {
    let (small, large) = (folder.join("case"), folder.join("CASE"));
    let is_blind = File::create_new(&small).is_ok() && large.exists();
    let _ = fs::remove_file(small);
    is_blind
}

/// Lets the tool write everything, or what was chosen, into the nest.
fn unpack(archive: &Opened, names: &[OsString], nest: &Path, job: &Arc<Job>, tell: &dyn Fn(f64)) -> Answer<Done> {
    let room = Room::new().open(nest, "/out");
    match archive.tool {
        Tool::Seven(_) => {
            // Links are written as they are, because here they lead nowhere, and are judged later. Of two
            // items with one name, or with names that are one for the disk, the second gets a number.
            let mut args: Vec<OsString> = ["x", "-o/out", "-spd", "-snld20", "-bso0", "-bsp1", "-y", "-aou"].map(Into::into).to_vec();
            args.extend(archive.type_options());
            args.extend(["--".into(), archive.inside()]);
            args.extend(names.iter().cloned());
            run(Input::Text(archive.password_line()), vec![archive.show_in(room).command(SEVEN, args)], Output::Text, job, tell)
        }
        Tool::Tar | Tool::Deb => {
            // bsdtar would write the second one over the first.
            if let Some((one, other)) = twins(&archive.items, names).filter(|_| is_case_blind(nest)) {
                return Err(format!("This disk cannot hold both “{one}” and “{other}”. Extract to a folder on this computer"));
            }
            let mut args: Vec<OsString> = ["-xpf", "-", "-C", "/out", "--"].map(Into::into).to_vec();
            args.extend(names.iter().map(|name| quoted(name)));
            let mut commands = archive.before_tar()?;
            commands.push(room.command(BSDTAR, args));
            run(Input::File(archive.open_file()?), commands, Output::Text, job, tell)
        }
    }
}

/// What the tools said about single files, and whether the whole thing went wrong.
fn judge(tool: Tool, done: &Done) -> Answer<(Vec<String>, usize)> {
    let mut missed = Vec::new();
    let mut unsafe_items = 0;
    if done.is_good() {
        return Ok((missed, 0));
    }
    if let Some(reason) = super::plain_reason(&done.errors) {
        return Err(reason);
    }
    // 137 is what the closed room says when its tool was killed.
    if done.codes.iter().any(|code| matches!(code, None | Some(137))) {
        return Err("This archive requires more memory than is free".into());
    }
    for line in done.errors.lines() {
        if let Tool::Seven(_) = tool {
            let Some(rest) = line.strip_prefix("ERROR: ") else { continue };
            // "Data Error : a/b.txt", but "Cannot open output file : errno=36 : File name too long : a".
            let name = if rest.contains(" : errno=") { rest.rsplit_once(" : ") } else { rest.split_once(" : ") };
            if rest.starts_with("Dangerous link") {
                unsafe_items += 1;
            } else if let Some((_, name)) = name {
                missed.push(name.trim_start_matches("/out/").to_owned());
            }
        } else if line.contains("Path contains '..'") || line.contains("through symlink") || line.contains("Can't create") {
            unsafe_items += 1;
        } else if let Some((name, _)) = line.split_once(": Hard-link target") {
            missed.push(name.to_owned());
        } else if line.starts_with("bsdtar: ") && !line.contains("Error exit delayed") && !line.contains("Removing leading") {
            return Err(super::DAMAGED.into());
        }
    }
    if missed.is_empty() && unsafe_items == 0 {
        return Err(super::DAMAGED.into());
    }
    Ok((missed, unsafe_items))
}

/// Where the damaged item that the tool names lies in the nest. When nobody can tell which one it is,
/// nothing comes out: it would look like a good one.
fn place_of(archive: &Opened, name: &str) -> Answer<PathBuf> {
    let small = |name: &OsStr| name.to_string_lossy().to_lowercase();
    let mut same = archive.items.iter().filter(|item| small(&item.tool) == small(name.as_ref()));
    match (same.next(), same.next()) {
        (Some(item), None) if archive.items.len() > 1 => Ok(item.steps(archive.page).iter().collect()),
        // A second name of a file that is not there. Nothing came out for it.
        _ if !matches!(archive.tool, Tool::Seven(_)) => Ok(Path::new(name).components().filter(|step| matches!(step, Component::Normal(_))).collect()),
        _ => Err(super::DAMAGED.into()),
    }
}

/// Puts what was chosen, or everything, into the target. `own_folder` makes a folder for it, unless
/// the archive has only one item at its top.
pub fn take(archive: &Opened, wanted: &[Vec<String>], target: &Path, own_folder: bool, job: &Arc<Job>, tell: &dyn Fn(f64)) -> Answer<Taken> {
    let wanted = if archive.tool.is_single() { &[] } else { wanted };
    let names = chosen(&archive.items, archive.page, wanted);
    if !wanted.is_empty() && names.is_empty() {
        return Err("This item is not in the archive".into());
    }
    let nest = Nest::new(target)?;
    let done = unpack(archive, &names, &nest.path, job, tell)?;
    let (missed, unsafe_items) = judge(archive.tool, &done)?;
    let mut cleaner = Cleaner { new_names: new_names(&archive.items, archive.page), unsafe_items };
    cleaner.clean(&nest.path, 0).map_err(why)?;
    let missed = missed.iter().map(|name| place_of(archive, name)).collect::<Answer<Vec<PathBuf>>>()?;
    for path in &missed {
        // Half a file is worse than none. No link in this path leads out any more.
        let _ = fs::remove_file(nest.path.join(path));
    }

    let mut sources: Vec<PathBuf> = if wanted.is_empty() {
        fs::read_dir(&nest.path).map_err(why)?.flatten().map(|entry| entry.path()).collect()
    } else {
        let chosen = wanted.iter().map(|steps| nest.path.join(steps.iter().collect::<PathBuf>()));
        chosen.filter(|path| cleaner.stands_alone(path)).collect()
    };
    sources.sort();
    if sources.is_empty() {
        return Err(if missed.is_empty() { "There is nothing in this archive that can be extracted" } else { super::DAMAGED }.into());
    }
    let mut taken = Taken { unsafe_items: cleaner.unsafe_items, missed: missed.iter().map(|path| path.to_string_lossy().into_owned()).collect(), names: Vec::new() };
    if own_folder && wanted.is_empty() && sources.len() > 1 {
        // The nest itself becomes the folder.
        fs::set_permissions(&nest.path, Permissions::from_mode(0o755)).map_err(why)?;
        taken.names.push(place(&nest.path, target, &super::look::base_name(&archive.path), true)?);
        return Ok(taken);
    }
    for source in sources {
        let name = source.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let is_folder = source.symlink_metadata().is_ok_and(|about| about.is_dir());
        taken.names.push(place(&source, target, &name, is_folder)?);
    }
    Ok(taken)
}

/// Gives an item its place, and another name when there is one like it already.
pub fn place(from: &Path, folder: &Path, name: &str, is_folder: bool) -> Answer<String> {
    for name in names_like(name, is_folder).take(10_000) {
        match move_new(from, &folder.join(&name)) {
            Ok(()) => return Ok(name),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) if error.raw_os_error() == Some(libc::ENOTEMPTY) => {}
            Err(error) => return Err(why(error)),
        }
    }
    Err("There are too many items with this name".into())
}

/// The letters for names that came out as bytes.
fn new_names(items: &[Item], page: Option<&Page>) -> HashMap<OsString, String> {
    let steps = items.iter().filter(|item| item.raw).flat_map(|item| item.tool.as_bytes().split(|byte| *byte == b'/'));
    steps.map(OsStr::from_bytes).filter(|step| !step.is_ascii()).map(|step| (step.to_owned(), show(step, true, page))).collect()
}

struct Cleaner {
    new_names: HashMap<OsString, String>,
    unsafe_items: usize,
}

impl Cleaner {
    /// Whether something that was chosen is there. It gets a place without what is around it in
    /// the archive, so its links may not lead there.
    fn stands_alone(&mut self, path: &Path) -> bool {
        let Ok(about) = path.symlink_metadata() else { return false };
        let is_good = match fs::read_link(path) {
            Ok(target) => stays_inside(&target, 0),
            Err(_) => !about.is_dir() || self.clean(path, 0).is_ok(),
        };
        self.unsafe_items += usize::from(!is_good);
        is_good
    }

    /// Goes through a folder: links that lead out go, rights that nobody wants go, names get their
    /// letters. No link is ever followed.
    fn clean(&mut self, folder: &Path, depth: usize) -> std::io::Result<()> {
        if depth > DEEPEST {
            self.unsafe_items += 1;
            return fs::remove_dir_all(folder);
        }
        for entry in fs::read_dir(folder)?.collect::<Result<Vec<_>, _>>()? {
            let path = entry.path();
            let about = path.symlink_metadata()?;
            let kind = about.file_type();
            let is_good = kind.is_file() || kind.is_dir() || kind.is_symlink() && stays_inside(&fs::read_link(&path)?, depth);
            if !is_good {
                self.unsafe_items += 1;
                fs::remove_file(&path)?;
                continue;
            }
            if !kind.is_symlink() {
                // Never the rights of somebody else, and always enough to open and delete it.
                let mode = about.permissions().mode();
                let good = mode & 0o755 | if kind.is_dir() { 0o700 } else { 0o600 };
                if mode & 0o7777 != good {
                    // A disk with another format has no rights to change.
                    let _ = fs::set_permissions(&path, Permissions::from_mode(good));
                }
            }
            if kind.is_dir() {
                self.clean(&path, depth + 1)?;
                // Cleaning has changed the time of the folder.
                if let (Ok(changed), Ok(folder)) = (about.modified(), File::open(&path)) {
                    let _ = folder.set_times(FileTimes::new().set_modified(changed));
                }
            }
            if let Some(name) = self.new_names.get(&entry.file_name()).filter(|name| ***name != *entry.file_name()) {
                let name = name.clone();
                let _ = place(&path, folder, &name, kind.is_dir());
            }
        }
        Ok(())
    }
}

/// Whether a link in a folder `depth` steps below the top stays below the top. A step up after a
/// name is refused, because that name can be a link too, and then nobody knows where up is.
fn stays_inside(target: &Path, depth: usize) -> bool {
    let steps = target.components().skip_while(|step| *step == Component::ParentDir);
    let ups = target.components().take_while(|step| *step == Component::ParentDir).count();
    ups <= depth && steps.into_iter().all(|step| matches!(step, Component::Normal(_) | Component::CurDir))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn a_link_may_not_leave_the_archive() {
        for (target, depth, good) in [("a", 0, true), ("../a", 0, false), ("../a", 1, true), ("b/../../a", 0, false), ("/etc", 3, false), ("./x", 0, true), ("b/..", 2, false)] {
            assert_eq!(stays_inside(Path::new(target), depth), good, "{target} {depth}");
        }
    }

    #[test]
    fn folders_are_named_once() {
        let item = |path: &str| Item { tool: path.into(), ..Item::default() };
        let items = [item("a/b/1.txt"), item("a/b/2.txt"), item("a/bc.txt"), item("c.txt"), item("../a/b/3.txt")];
        let steps = |path: &str| path.split('/').map(str::to_owned).collect::<Vec<_>>();
        assert_eq!(chosen(&items, None, &[steps("a/b")]), ["../a/b/3.txt", "a/b"]);
        assert_eq!(chosen(&items, None, &[steps("c.txt"), steps("a/bc.txt")]), ["a/bc.txt", "c.txt"]);
        assert!(chosen(&items, None, &[steps("nothing")]).is_empty());
        assert_eq!(quoted(OsStr::new("a*[1].txt")), "a\\*\\[1\\].txt");
    }

    #[test]
    fn names_that_are_one_for_some_disks_are_found() {
        let item = |path: &str, folder: bool| Item { tool: path.into(), folder, ..Item::default() };
        let items = [item("d", true), item("D", true), item("d/Plan.txt", false), item("d/plan.txt", false), item("d/plan.txt", false)];
        assert_eq!(twins(&items, &[]), Some(("d/Plan.txt".into(), "d/plan.txt".into())));
        assert_eq!(twins(&items, &["d/plan.txt".into()]), None);
        assert_eq!(twins(&items[..3], &[]), None, "two folders become one, and nothing is lost");
        assert!(!is_case_blind(&std::env::temp_dir()));
    }

    #[test]
    fn what_a_tool_left_is_made_safe() {
        let top = std::env::temp_dir().join(format!("uos-clean-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(top.join("d/e")).unwrap();
        fs::write(top.join("d/run"), "x").unwrap();
        fs::set_permissions(top.join("d/run"), Permissions::from_mode(0o6777)).unwrap();
        fs::write(top.join("d/none"), "x").unwrap();
        fs::set_permissions(top.join("d/none"), Permissions::from_mode(0)).unwrap();
        symlink("../../../home", top.join("d/e/bad")).unwrap();
        symlink("/etc/passwd", top.join("d/bad")).unwrap();
        symlink("../run", top.join("d/e/good")).unwrap();
        let odd = OsStr::from_bytes(b"\xca\xde");
        fs::write(top.join("d").join(odd), "x").unwrap();
        let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        File::open(top.join("d")).unwrap().set_times(FileTimes::new().set_modified(time)).unwrap();

        let mut cleaner = Cleaner { new_names: HashMap::from([(odd.to_owned(), "\u{62a}\u{642}".to_owned())]), unsafe_items: 0 };
        cleaner.clean(&top, 0).unwrap();
        assert_eq!(cleaner.unsafe_items, 2);
        assert!(top.join("d/e/bad").symlink_metadata().is_err() && top.join("d/bad").symlink_metadata().is_err());
        assert!(top.join("d/e/good").exists() && top.join("d/\u{62a}\u{642}").exists());
        let mode = |name: &str| top.join(name).metadata().unwrap().permissions().mode() & 0o7777;
        assert_eq!((mode("d/run"), mode("d/none")), (0o755, 0o600));
        assert_eq!(top.join("d").metadata().unwrap().modified().unwrap(), time);
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn errors_of_the_tools_are_sorted() {
        let done = |errors: &str| Done { codes: vec![Some(2)], text: Vec::new(), errors: errors.into() };
        let seven = Tool::Seven("zip");
        assert_eq!(judge(seven, &done("ERROR: Data Error : a/b.txt\n\nSub items Errors: 1")).unwrap(), (vec!["a/b.txt".to_owned()], 0));
        assert_eq!(judge(seven, &done("ERROR: Dangerous link path was ignored : up : ../x")).unwrap(), (vec![], 1));
        assert!(judge(seven, &done("ERROR: Wrong password : a")).unwrap_err().contains("password"));
        assert!(judge(seven, &done("ERROR: errno=28 : No space left on device : a")).unwrap_err().contains("full"));
        assert_eq!(judge(Tool::Tar, &done("../up.txt: Path contains '..': Unknown error -1\nbsdtar: Error exit delayed from previous errors.")).unwrap(), (vec![], 1));
        assert!(judge(Tool::Tar, &done("bsdtar: Truncated input file")).is_err());
    }
}
