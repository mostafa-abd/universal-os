//! Puts files in place. A copy is made beside the place first and read again, and only a copy that is
//! right takes the name. What was there is set aside, never overwritten. All of it can be done once
//! more after a power cut: what is there already and right is not copied again.

use super::kept;
use super::package::{files_at, open_plain, safe, sum_of, walk, Sums};
use super::shared::Copies;
use crate::files::why;
use crate::{left_out, long_name};
use crate::run::Answer;
use crate::safe::settle;
use ring::digest::{digest, SHA256};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

pub const STOPPED: &str = "Stopped";
pub const FULL: &str = "There is not enough free space";
/// This much stays free, or the system itself could not work any more.
pub const RESERVE: u64 = 2_000_000_000;

pub fn room(folder: &Path) -> u64 {
    // The disk of whoever starts the tests says nothing about this code.
    #[cfg(test)]
    if let Some(room) = tests::ROOM.get().filter(|_| std::env::var_os("MOVE_REAL_ROOM").is_none()) {
        return room;
    }
    let mut place = folder;
    while !place.exists() {
        let Some(parent) = place.parent() else { return 0 };
        place = parent;
    }
    let Ok(name) = std::ffi::CString::new(std::os::unix::ffi::OsStrExt::as_bytes(place.as_os_str())) else { return 0 };
    let mut about: libc::statvfs = unsafe { std::mem::zeroed() };
    let is_known = unsafe { libc::statvfs(name.as_ptr(), &mut about) } == 0;
    if is_known { about.f_bavail as u64 * about.f_frsize as u64 } else { 0 }
}

/// The name of a copy until it is whole. It is short, also where the name itself is as long as it can
/// be, and the same after a power cut.
fn beside(path: &Path) -> PathBuf {
    let sum = digest(&SHA256, path.file_name().unwrap_or_default().as_encoded_bytes());
    path.with_file_name(format!(".universal-os-{}.moving", crate::sealed::hex(&sum.as_ref()[..8])))
}

/// The names in these paths that are too long for the disk, each of them once.
pub fn long_names<'a>(paths: impl IntoIterator<Item = &'a Path>) -> HashSet<PathBuf> {
    let is_long = |path: &&Path| path.file_name().is_some_and(|name| name.len() > long_name::MOST);
    paths.into_iter().filter(|path| long_name::count(path) > 0).flat_map(|path| path.ancestors().filter(is_long).map(Path::to_owned)).collect()
}

thread_local! {
    /// What did not fit in this round. A file of Windows that is needed at two places counts once,
    /// because the second copy shares the room of the first.
    static NEEDED: std::cell::RefCell<BTreeMap<String, u64>> = const { std::cell::RefCell::new(BTreeMap::new()) };
}

/// Notes that this did not fit.
pub fn full(name: &str, size: u64) -> String {
    NEEDED.with_borrow_mut(|needed| needed.insert(name.to_lowercase(), size));
    FULL.into()
}

/// All that did not fit since the last time that somebody asked.
pub fn take_needed() -> Option<u64> {
    let needed = NEEDED.take();
    (!needed.is_empty()).then(|| needed.values().fold(0u64, |all, size| all.saturating_add(*size)))
}

fn exists(path: &Path) -> bool {
    path.symlink_metadata().is_ok()
}

/// What the system itself keeps in the home folder. No package may change it.
const OWN: [&str; 2] = [".config/universal-os", ".local/share/universal-os"];
/// What the person keeps of the folders of programs lies here, out of the way.
const FROM_WINDOWS: &str = ".local/share/universal-os/from-windows";

/// A place below the home folder, with names that fit on the disk. A link on the way could lead somewhere else, so there may be none.
pub fn below(home: &Path, relative: &Path) -> Answer<PathBuf> {
    let relative = relative.to_str().and_then(safe).ok_or("This place cannot be used")?;
    let is_own = !relative.starts_with(FROM_WINDOWS) || relative == Path::new(FROM_WINDOWS);
    if is_own && OWN.iter().any(|own| relative.starts_with(own) || Path::new(own).starts_with(&relative)) {
        return Err("This place cannot be used".into());
    }
    let mut place = home.to_owned();
    let mut parts = relative.components().peekable();
    while let Some(part) = parts.next() {
        place.push(long_name::fit(&part.as_os_str().to_string_lossy()).as_ref());
        if parts.peek().is_some() && place.symlink_metadata().is_ok_and(|about| !about.is_dir()) {
            return Err(format!("This is not a folder, so nothing can be put into it: {}", place.display()));
        }
    }
    Ok(place)
}

pub fn make_folder(folder: &Path) -> Answer<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(folder).map_err(why)
}

fn sum_at(path: &Path) -> Option<String> {
    sum_of(open_plain(path).ok()?, |_| ()).ok()
}

/// Moves what is there to a name of its own beside it.
pub fn set_aside(place: &Path) -> Answer<Option<PathBuf>> {
    if !exists(place) {
        return Ok(None);
    }
    let names = std::iter::once(".before-move".to_owned()).chain((2..).map(|count| format!(".before-move-{count}")));
    let name = place.file_name().unwrap_or_default().to_string_lossy();
    let aside = names.map(|end| place.with_file_name(long_name::fit(&format!("{name}{end}")).as_ref())).find(|name| !exists(name)).ok_or("No unused name was found")?;
    fs::rename(place, &aside).map_err(why)?;
    settle(place.parent().unwrap_or(place));
    Ok(Some(aside))
}

/// Copies one file to a new name, and reads the copy again. `wanted` is its checksum, if it is known.
fn copy(from: &Path, to: &Path, wanted: Option<&str>, on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<String> {
    struct Both<'a>(File, File, Option<std::io::Error>, &'a mut dyn FnMut(u64) -> bool);
    impl Read for Both<'_> {
        fn read(&mut self, room: &mut [u8]) -> std::io::Result<usize> {
            let size = self.0.read(room)?;
            if let Err(error) = self.1.write_all(&room[..size]) {
                self.2 = Some(std::io::Error::from(error.kind()));
                return Err(error);
            }
            if self.3(size as u64) { Ok(size) } else { Err(std::io::Error::other(STOPPED)) }
        }
    }
    let source = open_plain(from).map_err(why)?;
    let about = source.metadata().map_err(why)?;
    let _ = fs::remove_file(to);
    let target = OpenOptions::new().write(true).create_new(true).mode(0o600).open(to).map_err(why)?;
    let mut both = Both(source, target, None, on_bytes);
    let sum = sum_of(&mut both, |_| ());
    let done = sum.map_err(why).and_then(|sum| {
        if wanted.is_some_and(|wanted| wanted != sum) {
            return Err(format!("This file of the package is damaged: {}", from.display()));
        }
        if let Ok(time) = about.modified() {
            let _ = both.1.set_modified(time);
        }
        both.1.sync_all().map_err(why)?;
        // What the disk has now, and not only what was sent to it.
        unsafe { libc::posix_fadvise(std::os::fd::AsRawFd::as_raw_fd(&both.1), 0, 0, libc::POSIX_FADV_DONTNEED) };
        if sum_at(to).as_ref() == Some(&sum) { Ok(sum) } else { Err("The copy is not identical to the original. The disk may be damaged".into()) }
    });
    if done.is_err() {
        let _ = fs::remove_file(to);
    }
    done
}

/// Whether a folder or file has exactly these files, all of them right.
fn is_same(place: &Path, files: &[(PathBuf, String)]) -> bool {
    let is_right = |(path, sum): &(PathBuf, String)| sum_at(&within(place, &long_name::fit_path(path))).as_ref() == Some(sum);
    exists(place) && !files.is_empty() && files.iter().all(is_right)
}

/// Something that takes a place: from the package with its checksums, or from an old drive without.
pub struct Source<'a> {
    pub root: &'a Path,
    pub part: &'a Path,
    pub sums: Option<&'a Sums>,
    pub windows: Windows<'a>,
}

/// The path that something had in Windows, and where other copies of it can be.
#[derive(Clone, Copy)]
pub struct Windows<'a> {
    pub path: &'a str,
    pub copies: &'a Copies,
}

/// Brings one file to a new name: shared with another copy, or as a copy of its own.
fn bring(from: &Path, new: &Path, wanted: Option<&str>, windows: Windows, on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<String> {
    if let Some(sum) = windows.copies.share(windows.path, from, new, wanted, on_bytes)? {
        return Ok(sum);
    }
    if room(new) < from.symlink_metadata().map_err(why)?.len() + RESERVE {
        return Err(FULL.into());
    }
    copy(from, new, wanted, on_bytes)
}

/// The files of a source with their checksums. For one file the name is empty.
#[derive(Default)]
struct Files {
    all: Vec<(PathBuf, String)>,
    left: Vec<(PathBuf, String)>,
    links: Vec<PathBuf>,
}

impl Source<'_> {
    fn files(&self) -> Answer<Files> {
        let Some(sums) = self.sums else { return self.old_files() };
        let one = |(path, _): (PathBuf, u64)| {
            let sum = sums.get(&path).cloned().ok_or_else(|| format!("This file does not belong to the package: {}", path.display()))?;
            Ok((path.strip_prefix(self.part).unwrap_or(&path).to_owned(), sum))
        };
        // In a package, a link is a sign that somebody changed it.
        Ok(Files { all: files_at(self.root, self.part)?.into_iter().map(one).collect::<Answer<_>>()?, ..Files::default() })
    }

    /// On an old drive one file that nobody can read does not stop the others.
    fn old_files(&self) -> Answer<Files> {
        let start = self.root.join(self.part);
        let name = |path: PathBuf| path.strip_prefix(&start).unwrap_or(&path).to_owned();
        // Every program makes its caches again, and what Windows has locked opens nowhere else.
        let found = kept::gather_without(&start, &Default::default(), &|path| left_out::is_bound(path) || left_out::is_temporary(path));
        let mut files = Files { links: found.links.into_iter().filter(|path| !kept::is_old_name(path)).map(name).collect(), left: found.not.into_iter().map(|(path, why)| (name(path), why)).collect(), all: Vec::new() };
        for path in found.files {
            match open_plain(&path).and_then(|file| sum_of(file, |_| ())) {
                Ok(sum) => files.all.push((name(path), sum)),
                Err(error) => files.left.push((name(path), why(error))),
            }
        }
        match files.left.iter().find(|(path, _)| path.as_os_str().is_empty()) {
            Some((_, reason)) => Err(reason.clone()),
            None => Ok(files),
        }
    }
}

/// `join` with an empty name would add a "/" at the end.
pub fn within(base: &Path, path: &Path) -> PathBuf {
    if path.as_os_str().is_empty() { base.to_owned() } else { base.join(path) }
}

/// What came of it when something took its place.
#[derive(Debug, Default, PartialEq)]
pub struct Put {
    /// Where the things are that were there before.
    pub aside: Option<PathBuf>,
    /// So many names were too long.
    pub shortened: usize,
    /// What could not be read on an old drive, by its path in there, and why.
    pub left: Vec<(PathBuf, String)>,
    /// Links there, which are not followed.
    pub links: Vec<PathBuf>,
}

/// Deletes a copy that nobody can go on with. A link goes itself, and not what it leads to.
fn clear(new: &Path) -> Answer<()> {
    if new.symlink_metadata().is_ok_and(|about| about.is_dir()) { fs::remove_dir_all(new) } else { fs::remove_file(new) }.map_err(why)
}

/// Deletes the copy of something that did not get its place.
pub fn forget_half(to: &Path) {
    let new = beside(to);
    if exists(&new) {
        let _ = clear(&new);
    }
}

/// It takes its place as a whole, a folder or a file.
pub fn put(source: &Source, to: &Path, on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<Put> {
    let Files { all: files, left, links } = source.files()?;
    let from = source.root.join(source.part);
    let is_folder = from.is_dir();
    let mut done = Put { aside: None, shortened: long_names(files.iter().map(|(path, _)| path.as_path())).len(), left, links };
    if is_same(to, &files) || (is_folder && files.is_empty() && to.is_dir()) {
        return Ok(done);
    }
    let new = beside(to);
    // Only a folder of real files can be one that a power cut has left. Whoever writes there, such as a
    // Windows program in its own space, could have put a link in its place.
    if exists(&new) && (is_folder != new.symlink_metadata().is_ok_and(|about| about.is_dir()) || is_folder && files_at(&new, Path::new("")).is_err()) {
        clear(&new)?;
    }
    let name = |path: &Path| path.components().fold(source.windows.path.trim_end_matches('\\').to_owned(), |name, part| name + "\\" + &part.as_os_str().to_string_lossy());
    // The files that are not there yet. Some can be there from before a power cut.
    let open = || files.iter().filter_map(|(path, sum)| {
        let about = within(&from, path).metadata().ok()?;
        let is_there = within(&new, &long_name::fit_path(path)).metadata().is_ok_and(|there| there.len() == about.len());
        (!is_there).then(|| (name(path), about, sum))
    });
    let is_too_much = || open().fold(FULL.to_owned(), |_, (name, about, _)| full(&name, about.len()));
    let size: u64 = open().filter(|(name, about, sum)| !source.windows.copies.is_free(name, about, Some(sum), to)).map(|(_, about, _)| about.len()).sum();
    if room(to) < size + RESERVE {
        return Err(is_too_much());
    }
    make_folder(to.parent().unwrap_or(to))?;
    if is_folder {
        make_folder(&new)?;
    }
    for (path, sum) in &files {
        let target = within(&new, &long_name::fit_path(path));
        // From before a power cut.
        if sum_at(&target).as_ref() == Some(sum) {
            continue;
        }
        make_folder(target.parent().unwrap_or(&new))?;
        if let Err(reason) = bring(&within(&from, path), &target, Some(sum), Windows { path: &name(path), ..source.windows }, on_bytes) {
            // It only stays for a later round that can go on with it.
            if is_full(&reason) {
                return Err(is_too_much());
            }
            if reason != STOPPED {
                let _ = clear(&new);
            }
            return Err(reason);
        }
    }
    // An unfinished copy can be older than what is brought now. A journal in it that belongs to another
    // state of a database would destroy that one.
    if is_folder {
        let own: HashSet<PathBuf> = files.iter().map(|(path, _)| long_name::fit_path(path)).collect();
        for (path, _) in files_at(&new, Path::new(""))?.into_iter().filter(|(path, _)| !own.contains(path)) {
            fs::remove_file(new.join(path)).map_err(why)?;
        }
    }
    settle(&new);
    done.aside = set_aside(to)?;
    fs::rename(&new, to).map_err(why)?;
    settle(to.parent().unwrap_or(to));
    Ok(done)
}

/// Makes the programs of a folder ones that can be started.
pub fn let_run(folder: &Path) {
    if folder.is_file() {
        let _ = fs::set_permissions(folder, fs::Permissions::from_mode(0o700));
        return;
    }
    for (path, _) in walk(folder, Path::new("")).unwrap_or_default() {
        let _ = fs::set_permissions(folder.join(path), fs::Permissions::from_mode(0o700));
    }
}

/// One file of the person goes into a folder where others may be already. The same file is not
/// copied twice, and another one with its name is set aside. Returns its checksum.
pub fn put_file(from: &Path, to: &Path, wanted: Option<&str>, windows: Windows, on_bytes: &mut dyn FnMut(u64) -> bool) -> Answer<(String, Option<PathBuf>)> {
    let about = from.symlink_metadata().map_err(why)?;
    let size = about.len();
    if to.symlink_metadata().is_ok_and(|about| about.is_file() && about.len() == size) {
        let known = match wanted {
            Some(sum) => Some(sum.to_owned()),
            None => sum_at(from),
        };
        if known.is_some() && sum_at(to) == known {
            on_bytes(size);
            return Ok((known.unwrap_or_default(), None));
        }
    }
    if room(to) < size + RESERVE && !windows.copies.is_free(windows.path, &about, wanted, to) {
        return Err(full(windows.path, size));
    }
    make_folder(to.parent().unwrap_or(to))?;
    let new = beside(to);
    // Another program can fill the disk in the middle.
    let sum = bring(from, &new, wanted, windows, on_bytes).map_err(|reason| if is_full(&reason) { full(windows.path, size) } else { reason })?;
    let aside = set_aside(to)?;
    fs::rename(&new, to).map_err(why)?;
    settle(to.parent().unwrap_or(to));
    Ok((sum, aside))
}

/// Puts a file in place whose content does not come from another file: `write` hands it over in parts,
/// and `wanted` is the checksum that it must have. Nothing of it is written anywhere else.
pub fn put_with(to: &Path, size: u64, wanted: &str, write: &mut dyn FnMut(&mut dyn FnMut(&[u8]) -> Answer<()>) -> Answer<()>) -> Answer<Option<PathBuf>> {
    if sum_at(to).as_deref() == Some(wanted) {
        return Ok(None);
    }
    if room(to) < size + RESERVE {
        return Err(full(&to.to_string_lossy(), size));
    }
    make_folder(to.parent().unwrap_or(to))?;
    let new = beside(to);
    let _ = fs::remove_file(&new);
    let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&new).map_err(why)?;
    let done = write(&mut |part| file.write_all(part).map_err(why)).and_then(|()| file.sync_all().map_err(why)).and_then(|()| {
        if sum_at(&new).as_deref() == Some(wanted) { Ok(()) } else { Err("The copy is not identical to the original. The disk may be damaged".into()) }
    }).and_then(|()| set_aside(to)).and_then(|aside| fs::rename(&new, to).map(|()| aside).map_err(why));
    if done.is_err() {
        let _ = fs::remove_file(&new);
    }
    settle(to.parent().unwrap_or(to));
    done.map_err(|reason| if is_full(&reason) { full(&to.to_string_lossy(), size) } else { reason })
}

pub fn is_full(reason: &str) -> bool {
    reason == FULL || reason == "The disk is full"
}

/// Where an app from Flathub looks for a file of its own. The settings of such an app are in a folder
/// that only it has; `metadata` is its own description and names the other folders that it keeps there.
pub fn for_flatpak(id: &str, metadata: &str, to: &Path) -> PathBuf {
    let own = Path::new(".var/app").join(id);
    for (from, name) in [(".config", "config"), (".local/share", "data"), (".cache", "cache"), (".local/state", ".local/state")] {
        if let Ok(rest) = to.strip_prefix(from) {
            return own.join(name).join(rest);
        }
    }
    let kept = metadata.lines().filter_map(|line| line.strip_prefix("persistent=")).flat_map(|line| line.split(';'));
    let is_kept = kept.map(str::trim).filter(|name| !name.is_empty()).any(|name| name == "." || to.starts_with(name));
    if is_kept { own.join(to) } else { to.to_owned() }
}

#[cfg(test)]
pub mod tests {
    use super::super::package::{tests::Made, Package};
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::symlink;

    thread_local! {
        pub static ROOM: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(Some(u64::MAX / 2)) };
    }

    fn go(_: u64) -> bool {
        true
    }

    fn at<'a>(package: &'a Package, sums: &'a Sums, part: &'a str) -> Source<'a> {
        Source { root: &package.root, part: Path::new(part), sums: Some(sums), windows: alone("C:\\App") }
    }

    /// A path in Windows that nothing else here comes from.
    pub fn alone(path: &str) -> Windows<'_> {
        Windows { path, copies: Box::leak(Box::default()) }
    }

    fn made(name: &str) -> (Made, Package, Sums) {
        let made = Made::new(name, &json!({ "version": 1 }), &[("data/a/1/one", "1"), ("data/a/1/in/two", "22"), ("data/a/2/file.txt", "text")]);
        let package = Package::open(&made.package()).unwrap();
        let sums = package.sums().unwrap();
        (made, package, sums)
    }

    #[test]
    fn what_is_there_is_set_aside() {
        let (made, package, sums) = made("aside");
        let to = made.home().join(".config/a");
        fs::create_dir_all(&to).unwrap();
        fs::write(to.join("own"), "mine").unwrap();
        let aside = put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap().aside.unwrap();
        assert_eq!(fs::read_to_string(aside.join("own")).unwrap(), "mine");
        assert_eq!(fs::read_to_string(to.join("in/two")).unwrap(), "22");
        assert_eq!(to.join("one").metadata().unwrap().permissions().mode() & 0o777, 0o600);
        // A second time there is nothing to do, and nothing is set aside again.
        assert_eq!(put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap(), Put::default());
        // Another change of the person gets a name of its own.
        fs::write(to.join("one"), "changed").unwrap();
        let second = put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap().aside.unwrap();
        assert!(second != aside && fs::read_to_string(second.join("one")).unwrap() == "changed");
    }

    #[test]
    fn one_file_takes_its_place() {
        let (made, package, sums) = made("one");
        let to = made.home().join(".x/settings");
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        fs::write(&to, "old").unwrap();
        let aside = put(&at(&package, &sums, "data/a/2/file.txt"), &to, &mut go).unwrap().aside.unwrap();
        assert_eq!((fs::read_to_string(&to).unwrap().as_str(), fs::read_to_string(aside).unwrap().as_str()), ("text", "old"));
        assert_eq!(put(&at(&package, &sums, "data/a/2/file.txt"), &to, &mut go).unwrap(), Put::default());
        // From an old drive there are no checksums, and the copy is compared with what is there.
        let old = Source { root: &made.0, part: Path::new("old"), sums: None, windows: alone("C:\\App") };
        assert!(put(&old, &made.home().join("x"), &mut go).is_err());
        fs::create_dir_all(made.0.join("old/in")).unwrap();
        fs::write(made.0.join("old/in/a"), "a").unwrap();
        put(&old, &made.home().join("x"), &mut go).unwrap();
        assert_eq!(fs::read_to_string(made.home().join("x/in/a")).unwrap(), "a");
    }

    #[test]
    fn a_link_on_an_old_drive_does_not_stop_the_rest() {
        let made = Made::new("old-links", &json!({ "version": 1 }), &[]);
        let old = made.0.join("old/App");
        fs::create_dir_all(old.join("in")).unwrap();
        fs::write(old.join("in/a"), "a").unwrap();
        symlink("/etc", old.join("junction")).unwrap();
        symlink("unsupported reparse tag 0x9000601a", old.join("in/cloud")).unwrap();
        let source = Source { root: &made.0.join("old"), part: Path::new("App"), sums: None, windows: alone("C:\\App") };
        let done = put(&source, &made.home().join("App"), &mut go).unwrap();
        assert_eq!(fs::read_to_string(made.home().join("App/in/a")).unwrap(), "a");
        assert_eq!(done.links, [Path::new("junction")]);
        assert!(done.left.len() == 1 && done.left[0].0 == Path::new("in/cloud") && done.left[0].1.contains("Only Windows"));
        assert_eq!(walk(&made.home(), Path::new("")).unwrap().len(), 1);
        // One file by itself that cannot be opened has a reason, and nothing takes its place.
        let one = Source { root: &old, part: Path::new("in/cloud"), sums: None, windows: alone("C:\\App") };
        assert!(put(&one, &made.home().join("cloud"), &mut go).unwrap_err().contains("Only Windows"));
        assert!(!made.home().join("cloud").exists());
    }

    #[test]
    fn a_full_disk_leaves_nothing_half_done() {
        let (made, package, sums) = made("full");
        let to = made.home().join("a");
        take_needed();
        ROOM.set(Some(RESERVE + 2));
        assert_eq!(put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap_err(), FULL);
        assert_eq!(put_file(&package.root.join("data/a/2/file.txt"), &made.home().join("b"), None, alone(r"C:\file"), &mut go).unwrap_err(), FULL);
        assert_eq!(put_with(&made.home().join("c"), 10, "x", &mut |_| panic!("nothing is written")).unwrap_err(), FULL);
        // 3 and 4 and 10 bytes did not fit.
        assert_eq!((take_needed(), take_needed()), (Some(17), None));
        assert!(!to.exists() && fs::read_dir(made.home()).unwrap().count() == 0);
        ROOM.set(Some(RESERVE + 3));
        put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap();
        assert!(to.join("in/two").is_file() && take_needed().is_none());
    }

    /// A disk that says that it has room, and is full in the middle of a file. The script that starts
    /// this makes one of 1 MB and names it in SMALL.
    #[test]
    #[ignore = "needs a very small disk"]
    fn a_disk_that_fills_up_in_the_middle_leaves_nothing_half_done() {
        let small = PathBuf::from(std::env::var("SMALL").unwrap());
        let made = Made::new("fills", &json!({ "version": 1 }), &[]);
        fs::create_dir_all(made.0.join("old/a")).unwrap();
        fs::write(made.0.join("old/a/large"), vec![1; 3 << 20]).unwrap();
        let source = Source { root: &made.0.join("old"), part: Path::new("a"), sums: None, windows: alone("C:\\App") };
        assert_eq!(put(&source, &small.join("a"), &mut go).unwrap_err(), FULL);
        assert_eq!(put_file(&made.0.join("old/a/large"), &small.join("b"), None, alone(r"C:\file"), &mut go).unwrap_err(), FULL);
        assert_eq!(take_needed(), Some(6 << 20));
        assert!(!small.join("a").exists() && !small.join("b").exists());
        assert!(walk(&small, Path::new("")).unwrap().is_empty());
    }

    #[test]
    fn a_link_in_the_place_of_an_unfinished_copy_is_not_followed() {
        let (made, package, sums) = made("link-beside");
        let (to, away) = (made.home().join("a"), made.0.join("away"));
        fs::create_dir_all(away.join("in")).unwrap();
        std::os::unix::fs::symlink(&away, beside(&to)).unwrap();
        put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap();
        assert!(to.join("in/two").is_file() && !to.is_symlink());
        // The same with a link inside of it.
        fs::remove_dir_all(&to).unwrap();
        fs::create_dir(beside(&to)).unwrap();
        std::os::unix::fs::symlink(away.join("in"), beside(&to).join("in")).unwrap();
        put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap();
        assert!(to.join("in/two").is_file() && !to.join("in").is_symlink());
        assert!(fs::read_dir(away.join("in")).unwrap().count() == 0 && fs::read_dir(&away).unwrap().count() == 1);
    }

    #[test]
    fn it_goes_on_after_a_power_cut() {
        let (made, package, sums) = made("cut");
        let to = made.home().join("a");
        let mut left = 1;
        let mut stop = |_: u64| { left -= 1; left > 0 };
        assert!(put(&at(&package, &sums, "data/a/1"), &to, &mut stop).is_err());
        assert!(!to.exists());
        // Half a file has the name of a whole one.
        let half = fs::read_dir(made.home()).unwrap().next().unwrap().unwrap().path();
        assert_eq!(half, beside(&to));
        fs::create_dir_all(half.join("in")).unwrap();
        fs::write(half.join("in/two"), "2").unwrap();
        put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap();
        assert_eq!(fs::read_to_string(to.join("in/two")).unwrap(), "22");
        assert_eq!(fs::read_dir(made.home()).unwrap().count(), 1);
    }

    #[test]
    fn what_another_copy_has_left_does_not_come_along() {
        let (made, package, sums) = made("left-over");
        let to = made.home().join("a");
        // Before the power cut, the program had one more file, such as the journal of a database.
        fs::create_dir_all(beside(&to).join("in")).unwrap();
        fs::write(beside(&to).join("in/two-journal"), "old").unwrap();
        put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap();
        assert_eq!(walk(&to, Path::new("")).unwrap().len(), 2);
    }

    #[test]
    fn a_damaged_file_is_never_put_in_place() {
        let (made, package, sums) = made("damaged");
        let to = made.home().join("a");
        fs::write(package.root.join("data/a/1/in/two"), "23").unwrap();
        assert!(put(&at(&package, &sums, "data/a/1"), &to, &mut go).unwrap_err().contains("damaged"));
        assert!(!to.exists());
        fs::remove_file(package.root.join("data/a/1/in/two")).unwrap();
        symlink("/etc/passwd", package.root.join("data/a/1/in/two")).unwrap();
        assert!(put(&at(&package, &sums, "data/a/1"), &to, &mut go).is_err() && !to.exists());
    }

    /// 129 letters of a real name, in 239 bytes.
    pub const LONG: &str = "محاضرات الفصل الدراسي الأول لمادة تاريخ العمارة الإسلامية مع شرح مفصل للأمثلة والصور والخرائط التي عرضها الأستاذ في القاعة الكبرى";

    /// 250 letters. Windows allows this name, and here it is far too long.
    pub fn long() -> String {
        format!("{LONG} {}", LONG.chars().take(120).collect::<String>())
    }

    #[test]
    fn long_names_get_a_short_form() {
        let made = Made::new("long", &json!({ "version": 1 }), &[]);
        let home = made.home();
        // A name that just fits leaves no room for more.
        let most = format!("{}{}", LONG, "س".repeat((250 - LONG.len()) / 2));
        assert!((248..=250).contains(&most.len()));
        let from = made.0.join("from");
        fs::write(&from, "new").unwrap();
        let to = below(&home, &Path::new("Videos").join(&most)).unwrap();
        for text in ["one", "two"] {
            put_file(&from, &to, None, alone(r"C:\file"), &mut go).unwrap();
            fs::write(&to, text).unwrap();
        }
        let (_, aside) = put_file(&from, &to, None, alone(r"C:\file"), &mut go).unwrap();
        assert!(aside.unwrap().to_str().unwrap().ends_with(".before-move-2"));
        assert_eq!(fs::read_dir(home.join("Videos")).unwrap().count(), 3);
        put_with(&home.join(&most), 3, &sum_at(&from).unwrap(), &mut |out| out(b"new")).unwrap();
        // One that does not fit, as a folder and as a file.
        let long = long();
        assert!(long.chars().count() == 250 && fs::write(home.join(&long), "x").is_err());
        let place = below(&home, &Path::new(&long).join(format!("{long}.mp4"))).unwrap();
        put_file(&from, &place, None, alone(r"C:\file"), &mut go).unwrap();
        assert_eq!(place.extension().unwrap(), "mp4");
        assert_eq!(place, home.join(long_name::fit(&long).as_ref()).join(long_name::fit(&format!("{long}.mp4")).as_ref()));
        let (one, two) = (Path::new(&long).join("a"), Path::new(&long).join(&long));
        assert_eq!(long_names([one.as_path(), &two, Path::new("a/b")]).len(), 2);
    }

    #[test]
    fn files_join_others() {
        let (made, package, _) = made("join");
        let (from, to) = (package.root.join("data/a/2/file.txt"), made.home().join("Downloads/file.txt"));
        let (sum, aside) = put_file(&from, &to, None, alone(r"C:\file"), &mut go).unwrap();
        assert!(sum.len() == 64 && aside.is_none());
        assert_eq!(put_file(&from, &to, None, alone(r"C:\file"), &mut go).unwrap(), (sum.clone(), None));
        fs::write(&to, "mine").unwrap();
        let (_, aside) = put_file(&from, &to, Some(&sum), alone(r"C:\file"), &mut go).unwrap();
        assert_eq!(fs::read_to_string(aside.unwrap()).unwrap(), "mine");
        assert!(put_file(&from, &made.home().join("b"), Some("00"), alone(r"C:\file"), &mut go).is_err());
        assert!(!made.home().join("b").exists() && !made.home().join(".b.moving").exists());
    }

    #[test]
    fn a_link_in_the_home_folder_is_not_followed() {
        let (made, ..) = made("link");
        let home = made.home();
        symlink("/tmp", home.join("out")).unwrap();
        assert!(below(&home, Path::new("out/x")).is_err());
        for bad in ["../x", ".config/universal-os/x", ".local/share/universal-os", ".config", ""] {
            assert!(below(&home, Path::new(bad)).is_err(), "{bad}");
        }
        assert_eq!(below(&home, Path::new("new/x")).unwrap(), home.join("new/x"));
    }

    #[test]
    fn an_app_of_flathub_has_folders_of_its_own() {
        let metadata = "[Context]\nshared=network;\npersistent=.mozilla;\nfilesystems=xdg-download;\n";
        let at = |to: &str| for_flatpak("org.a.B", metadata, Path::new(to)).to_str().unwrap().to_owned();
        assert_eq!(at(".config/vlc"), ".var/app/org.a.B/config/vlc");
        assert_eq!(at(".local/share/T/tdata"), ".var/app/org.a.B/data/T/tdata");
        assert_eq!(at(".mozilla/firefox"), ".var/app/org.a.B/.mozilla/firefox");
        assert_eq!(at("Documents/Zoom"), "Documents/Zoom");
        assert_eq!(at(".mozillax"), ".mozillax");
    }
}
