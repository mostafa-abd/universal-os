//! Programs that need no installer lie in the folder "App" of their space, and keep their settings
//! and often what people save beside their own files. A newer version comes into the same folder, so
//! brought.json knows what the maker has put there: { path: [sums] }. Everything else is of the person.

use super::*;
use crate::files::names;
use ring::digest::{Context, SHA256};
use std::collections::HashMap;
use std::io;

const BROUGHT: &str = "brought.json";
/// New files wait here, on drive C, until all of them are whole.
const COMING: &str = "Coming";
/// Parts of the program itself. They only work together, so they always become the new ones.
const PARTS: [&str; 6] = ["exe", "dll", "ocx", "sys", "drv", "cpl"];

type Sums = HashMap<String, Vec<String>>;

fn sum_of(mut file: File) -> io::Result<String> {
    let (mut sum, mut bytes) = (Context::new(&SHA256), vec![0; 1 << 20]);
    loop {
        match file.read(&mut bytes)? {
            0 => return Ok(sum.finish().as_ref().iter().map(|byte| format!("{byte:02x}")).collect()),
            length => sum.update(&bytes[..length]),
        }
    }
}

impl Drive {
    /// Gives a file another name in its folder, one that is free.
    fn set_aside(&self, path: &Path) -> io::Result<()> {
        let folder = path.parent().and_then(|folder| self.at(folder)).ok_or(io::ErrorKind::NotFound)?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let (stem, end) = name.rsplit_once('.').filter(|(stem, _)| !stem.is_empty()).map_or((&*name, String::new()), |(stem, end)| (stem, format!(".{end}")));
        let old = std::ffi::CString::new(path.file_name().unwrap_or_default().as_bytes())?;
        for name in names(&format!("{stem} (before the update){end}")) {
            let new = std::ffi::CString::new(name)?;
            if unsafe { libc::renameat2(folder.as_raw_fd(), old.as_ptr(), folder.as_raw_fd(), new.as_ptr(), libc::RENAME_NOREPLACE) } == 0 {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::AlreadyExists {
                return Err(error);
            }
        }
        unreachable!("there is always another number")
    }

    /// Gives a file that has come its place, and makes the folders on the way.
    fn settle(&self, from: &Path, to: &Path) -> io::Result<()> {
        let of = |path: &Path| std::ffi::CString::new(path.file_name().unwrap_or_default().as_bytes());
        let (old, new) = (self.at(Path::new(COMING)).ok_or(io::ErrorKind::NotFound)?, self.folder_for(to)?);
        let done = unsafe { libc::renameat(old.as_raw_fd(), of(from)?.as_ptr(), new.as_raw_fd(), of(to)?.as_ptr()) };
        if done == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
    }
}

/// Puts a program and, with `whole`, the files next to it into "App". What somebody has changed there
/// stays as it is. `space` is the folder with the notes, which the program cannot reach.
pub(super) fn bring(space: &Path, drive: &Drive, full: &Path, own: &Path, whole: bool) -> io::Result<()> {
    let mut files = vec![(full.to_owned(), own.to_owned())];
    if whole {
        let from = full.parent().unwrap_or(full);
        walk(from, 0, &mut |path, _| {
            if let Some(place) = path.strip_prefix(from).ok().filter(|_| path != full) {
                files.push((path.to_owned(), Path::new(APP).join(place)));
            }
            true
        });
    }
    let notes = space.join(BROUGHT);
    let known: Option<Sums> = safe::json(&notes).and_then(|value| serde_json::from_value(value).ok());
    let key = |place: &Path| place.to_string_lossy().into_owned();
    let write = |sums: &Sums| safe::write(&notes, json!(sums).to_string().as_bytes(), 0o600);
    let mut new = Sums::new();
    for (from, place) in &files {
        new.insert(key(place), vec![sum_of(File::open(from)?)?]);
    }
    // When this is stopped in the middle, both the old and the new ones are of the maker.
    if let Some(known) = &known {
        let mut both = known.clone();
        for (place, sums) in &new {
            both.entry(place.clone()).or_default().extend(sums.clone());
        }
        write(&both)?;
    }
    let mut coming = Vec::new();
    for (from, place) in &files {
        let mut is_nobodys = false;
        if let Some(here) = drive.file(place).filter(|_| place != own && !is_part(place)) {
            let sum = sum_of(here)?;
            if new[&key(place)].contains(&sum) {
                continue;
            }
            match &known {
                Some(known) if known.get(&key(place)).is_some_and(|sums| sums.contains(&sum)) => {}
                Some(_) => continue,
                // It came before there were notes, so nobody knows whose it is.
                None => is_nobodys = true,
            }
        }
        coming.push((from, place, is_nobodys));
    }
    // Half of a file would count as one that the person has changed, and stay for ever. So all of them
    // are on the disk before the first one takes its place, and a full disk leaves the older version.
    drive.delete_folder(COMING);
    let wait = |number: usize| Path::new(COMING).join(number.to_string());
    let all = coming.iter().enumerate().try_for_each(|(number, (from, ..))| drive.put_in(from, &wait(number)));
    let all = all.and_then(|()| if unsafe { libc::syncfs(drive.root.as_raw_fd()) } == 0 { Ok(()) } else { Err(io::Error::last_os_error()) });
    let done = all.and_then(|()| {
        coming.iter().enumerate().try_for_each(|(number, (_, place, is_nobodys))| {
            if *is_nobodys {
                drive.set_aside(place)?;
            }
            drive.settle(&wait(number), place)
        })
    });
    drive.delete_folder(COMING);
    done?;
    // What only older versions had is still there, and still not of the person.
    for (place, sums) in known.into_iter().flatten() {
        new.entry(place).or_insert(sums);
    }
    write(&new)
}

/// What the person has changed or saved beside such a program. It goes to Documents with the rest when
/// the program is removed. Without notes nobody can tell.
pub(super) fn added(space: &Path, drive: &Drive) -> io::Result<Vec<(PathBuf, u64)>> {
    let Some(known) = safe::json(&space.join(BROUGHT)).and_then(|value| serde_json::from_value::<Sums>(value).ok()) else { return Ok(Vec::new()) };
    if drive.at(Path::new(APP)).is_none() {
        return Ok(Vec::new());
    }
    let mut all = Vec::new();
    for (path, size) in drive.files(Path::new(APP))? {
        let is_makers = match known.get(&*path.to_string_lossy()) {
            Some(sums) => is_part(&path) || sums.contains(&sum_of(drive.file(&path).ok_or(io::ErrorKind::NotFound)?)?),
            None => false,
        };
        if !is_makers {
            all.push((path, size));
        }
    }
    all.sort();
    Ok(all)
}

fn is_part(path: &Path) -> bool {
    path.extension().is_some_and(|end| PARTS.contains(&&*end.to_string_lossy().to_lowercase()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_update_keeps_what_the_person_changed() {
        let base = std::env::temp_dir().join(format!("uos-portable-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (wine, loaded) = (base.join("wine"), base.join("loaded"));
        let app = wine.join("drive_c").join(APP);
        fs::create_dir_all(&app).unwrap();
        fs::create_dir_all(loaded.join("lang")).unwrap();
        let drive = Drive::open(&wine).unwrap();
        let (exe, own) = (loaded.join("pad.exe"), Path::new(APP).join("pad.exe"));
        let version = |number: &str| {
            for file in ["pad.exe", "core.dll", "pad.ini", "lang/en.txt"] {
                fs::write(loaded.join(file), format!("{file} {number}")).unwrap();
            }
        };
        let read = |file: &str| fs::read_to_string(app.join(file)).unwrap();

        // It is there from a version without notes.
        fs::write(app.join("pad.ini"), "mine").unwrap();
        version("1");
        bring(&base, &drive, &exe, &own, true).unwrap();
        assert_eq!((&*read("pad (before the update).ini"), &*read("pad.ini")), ("mine", "pad.ini 1"));

        fs::write(app.join("pad.ini"), "font=big").unwrap();
        fs::write(app.join("Letter.txt"), "Dear").unwrap();
        fs::write(app.join("core.dll"), "renewed by itself").unwrap();
        for number in ["2", "3"] {
            version(number);
            bring(&base, &drive, &exe, &own, true).unwrap();
            assert_eq!(read("pad.ini"), "font=big");
            assert_eq!(read("Letter.txt"), "Dear");
            for file in ["pad.exe", "core.dll", "lang/en.txt"] {
                assert_eq!(read(file), format!("{file} {number}"));
            }
        }
        // What goes to Documents when the program is removed.
        let added = added(&base, &drive).unwrap();
        let to = base.join("kept");
        assert_eq!(added.iter().map(|(path, _)| path.to_str().unwrap()).collect::<Vec<_>>(), ["App/Letter.txt", "App/pad (before the update).ini", "App/pad.ini"]);
        keep_documents(&drive, &added[..1], &to).unwrap();
        assert_eq!(fs::read_to_string(to.join("App/Letter.txt")).unwrap(), "Dear");
        fs::write(app.join("Letter.txt"), "Dear").unwrap();
        // The power went in the middle of the last one: some files are new, and the notes know both.
        let old = safe::json(&base.join(BROUGHT)).unwrap();
        version("4");
        bring(&base, &drive, &exe, &own, true).unwrap();
        let mut both: Sums = serde_json::from_value(old).unwrap();
        let new: Sums = serde_json::from_value(safe::json(&base.join(BROUGHT)).unwrap()).unwrap();
        new.into_iter().for_each(|(place, sums)| both.get_mut(&place).unwrap().extend(sums));
        fs::write(base.join(BROUGHT), json!(both).to_string()).unwrap();
        version("5");
        bring(&base, &drive, &exe, &own, true).unwrap();
        assert_eq!((&*read("lang/en.txt"), &*read("pad.ini")), ("lang/en.txt 5", "font=big"));
        assert_eq!(fs::read_dir(&app).unwrap().count(), 6);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn an_update_that_stops_leaves_no_half_files() {
        let base = std::env::temp_dir().join(format!("uos-portable-half-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (wine, loaded) = (base.join("wine"), base.join("loaded"));
        let app = wine.join("drive_c").join(APP);
        fs::create_dir_all(wine.join("drive_c")).unwrap();
        fs::create_dir_all(&loaded).unwrap();
        let drive = Drive::open(&wine).unwrap();
        let (exe, own) = (loaded.join("pad.exe"), Path::new(APP).join("pad.exe"));
        let version = |number: &str| ["pad.exe", "a.dat", "b.dat"].iter().for_each(|file| fs::write(loaded.join(file), format!("{file} {number}")).unwrap());
        let read = |file: &str| fs::read_to_string(app.join(file)).unwrap();
        version("1");
        bring(&base, &drive, &exe, &own, true).unwrap();
        // The place for the new files cannot be written, as on a full disk.
        version("2");
        fs::write(wine.join("drive_c").join(COMING), "").unwrap();
        assert!(bring(&base, &drive, &exe, &own, true).is_err());
        assert_eq!(["pad.exe", "a.dat", "b.dat"].map(read), ["pad.exe 1", "a.dat 1", "b.dat 1"]);
        fs::remove_file(wine.join("drive_c").join(COMING)).unwrap();
        // What a power cut has left in the way does not matter.
        fs::create_dir_all(wine.join("drive_c").join(COMING)).unwrap();
        fs::write(wine.join("drive_c").join(COMING).join("0"), "ha").unwrap();
        bring(&base, &drive, &exe, &own, true).unwrap();
        assert_eq!(["pad.exe", "a.dat", "b.dat"].map(read), ["pad.exe 2", "a.dat 2", "b.dat 2"]);
        assert!(!wine.join("drive_c").join(COMING).exists() && added(&base, &drive).unwrap().is_empty());
        fs::remove_dir_all(base).unwrap();
    }
}
