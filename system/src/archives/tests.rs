//! Tries the real tools. They are there on GitHub; on a computer without them these tests say so
//! and do nothing.

use super::*;
use std::ffi::{CString, OsStr};
use std::os::unix::{ffi::OsStrExt, fs::symlink};
use std::time::{Duration, UNIX_EPOCH};

fn has_tools() -> bool {
    let has = [SEVEN, BSDTAR, "/usr/bin/bwrap"].iter().all(|tool| Path::new(tool).exists());
    assert!(has || std::env::var_os("CI").is_none(), "the tools for archives are missing");
    if !has {
        eprintln!("not tried, because the tools for archives are missing");
    }
    has
}

/// A folder of its own for each test.
struct Place(PathBuf);

impl Place {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("uos-archive-{name}-{}", std::process::id()));
        remove(&path);
        fs::create_dir_all(&path).unwrap();
        Place(path)
    }

    fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        path
    }

    /// Everything in a folder of it, with what is in the files.
    fn tree(&self, folder: &str) -> Vec<String> {
        fn walk(top: &Path, folder: &Path, found: &mut Vec<String>) {
            for entry in fs::read_dir(folder).unwrap().flatten() {
                let path = entry.path();
                let name = path.strip_prefix(top).unwrap().to_string_lossy().into_owned();
                let kind = entry.file_type().unwrap();
                found.push(match () {
                    _ if kind.is_dir() => format!("{name}/"),
                    _ if kind.is_symlink() => format!("{name} -> {}", fs::read_link(&path).unwrap().display()),
                    _ => format!("{name}: {}", String::from_utf8_lossy(&fs::read(&path).unwrap()).chars().take(20).collect::<String>()),
                });
                if kind.is_dir() {
                    walk(top, &path, found);
                }
            }
        }
        let (top, mut found) = (self.0.join(folder), Vec::new());
        walk(&top, &top, &mut found);
        found.sort();
        found
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        remove(&self.0);
    }
}

fn quiet(_: Value) {}

fn watch() -> Watch<'static> {
    Watch::new(&json!({ "job": LAST.fetch_add(1, Ordering::Relaxed) + 1_000_000 }), &quiet).unwrap()
}

fn open_with(path: &Path, password: Option<&str>) -> Answer<Value> {
    open_at(path, password, "", &watch())
}

fn take(id: &Value, wanted: &[&str], target: &Path, own: bool) -> Answer<out::Taken> {
    let archive = ready(id.as_u64().unwrap())?;
    let wanted: Vec<_> = wanted.iter().map(|path| steps_of(path)).collect();
    out::take(&archive, &wanted, target, own, &watch().job(0, Some(target)), &|_| ())
}

fn make_it(wish: Value, items: &[&Path], target: &Path, name: &str) -> Answer<Value> {
    let items: Vec<_> = items.iter().map(|path| (path.to_path_buf(), path.file_name().unwrap().to_owned())).collect();
    make::make_at(&make::Order::read(&wish)?, &items, 1000, target, name, &watch())
}

fn names_in(list: &Value) -> Vec<&str> {
    list.as_array().unwrap().iter().map(|item| item["name"].as_str().unwrap()).collect()
}

fn a_folder(place: &Place) -> PathBuf {
    place.write("in/Album/صورة 1.txt", b"one");
    place.write("in/Album/-o*[x].txt", b"two");
    place.write("in/Album/.hidden", b"three");
    let script = place.write("in/Album/deep/er/run.sh", b"#!/bin/sh");
    fs::set_permissions(&script, Permissions::from_mode(0o755)).unwrap();
    fs::create_dir(place.0.join("in/Album/empty")).unwrap();
    symlink("deep/er", place.0.join("in/Album/way")).unwrap();
    let time = UNIX_EPOCH + Duration::from_secs(1_500_000_000);
    File::open(script).unwrap().set_modified(time).unwrap();
    place.0.join("in/Album")
}

#[test]
fn every_format_gives_back_what_went_in() {
    if !has_tools() {
        return;
    }
    let place = Place::new("formats");
    let album = a_folder(&place);
    for (format, password) in [("zip", None), ("7z", None), ("tar.gz", None), ("tar.xz", None), ("tar.zst", None), ("zip", Some("p w'\"$")), ("7z", Some("سر 1"))] {
        let made = make_it(json!({ "format": format, "password": password, "hideNames": true }), &[&album], &place.0, "Album").unwrap();
        assert_eq!(made, json!({ "names": [format!("Album.{format}")], "missed": [] }), "{format}");
        let path = place.0.join(format!("Album.{format}"));
        let about = open_with(&path, password).unwrap();
        assert_eq!((&about["files"], &about["folders"], &about["damaged"]), (&json!(5), &json!(4), &json!(false)), "{format} {about}");
        assert_eq!(names_in(&list(about["id"].as_u64().unwrap(), "Album").unwrap()), ["-o*[x].txt", ".hidden", "deep", "empty", "way", "صورة 1.txt"], "{format}");
        assert_eq!(names_in(&find(about["id"].as_u64().unwrap(), "RUN").unwrap()), ["run.sh"]);

        let target = place.0.join("out");
        fs::create_dir(&target).unwrap();
        assert_eq!(take(&about["id"], &[], &target, true).unwrap().names, ["Album"], "one folder needs no other around it");
        assert_eq!(place.tree("out"), place.tree("in"), "{format}");
        let script = target.join("Album/deep/er/run.sh").metadata().unwrap();
        assert_eq!((script.permissions().mode() & 0o777, script.modified().unwrap()), (0o755, UNIX_EPOCH + Duration::from_secs(1_500_000_000)), "{format}");

        // Again: it gets another name. Then single ones, with names that look like options.
        assert_eq!(take(&about["id"], &[], &target, false).unwrap().names, ["Album 2"]);
        let some = take(&about["id"], &["Album/-o*[x].txt", "Album/deep/er", "Album/صورة 1.txt"], &target, false).unwrap();
        assert_eq!(some.names.len(), 3, "{format}");
        assert_eq!(fs::read(target.join("-o*[x].txt")).unwrap(), b"two");
        assert_eq!(fs::read(target.join("er/run.sh")).unwrap(), b"#!/bin/sh");
        assert_eq!(fs::read(target.join("صورة 1.txt")).unwrap(), b"one");
        assert!(take(&about["id"], &["Album/nothing"], &target, false).is_err());
        assert!(fs::read_dir(&target).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().starts_with('.')), "{format}: nothing hidden stays");
        remove(&target);
        fs::remove_file(path).unwrap();
    }
}

#[test]
fn a_wrong_password_is_told_at_once() {
    if !has_tools() {
        return;
    }
    let place = Place::new("password");
    let file = place.write("secret.txt", b"the secret");
    for (format, hides) in [("zip", false), ("7z", false), ("7z", true)] {
        make_it(json!({ "format": format, "password": "right", "hideNames": hides }), &[&file], &place.0, "x").unwrap();
        let path = place.0.join(format!("x.{format}"));
        assert!(!String::from_utf8_lossy(&fs::read(&path).unwrap()).contains("the secret"));
        let about = open_with(&path, None).unwrap();
        assert_eq!(about["needsPassword"], true, "{about}");
        assert_eq!(about["id"].is_null(), hides, "names are only hidden when that was wanted");
        if !hides {
            assert!(take(&about["id"], &[], &place.0, true).unwrap_err_text().contains("password"));
        }
        assert_eq!(open_with(&path, Some("wrong")).unwrap(), json!({ "needsPassword": true, "wrong": true }));
        let about = open_with(&path, Some("right")).unwrap();
        assert_eq!((&about["locked"], &about["needsPassword"]), (&json!(true), &json!(false)));
        take(&about["id"], &[], &place.0, true).unwrap();
        assert_eq!(fs::read(place.0.join("secret 2.txt")).unwrap(), b"the secret");
        fs::remove_file(place.0.join("secret 2.txt")).unwrap();
        fs::remove_file(path).unwrap();
    }
}

trait ErrText {
    fn unwrap_err_text(self) -> String;
}

impl<T> ErrText for Answer<T> {
    fn unwrap_err_text(self) -> String {
        self.err().expect("this should have failed")
    }
}

#[test]
fn parts_are_made_and_found_again() {
    if !has_tools() {
        return;
    }
    let place = Place::new("parts");
    // Something that cannot be made smaller.
    let mut seed = 1u32;
    let noise: Vec<u8> = std::iter::repeat_with(|| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 24) as u8
    }).take(3_500_000).collect();
    let file = place.write("noise.bin", &noise);
    for format in ["zip", "7z"] {
        let wish = json!({ "format": format, "part": 1_000_000 });
        let made = make_it(wish.clone(), &[&file], &place.0, "n").unwrap();
        assert_eq!(made["names"], json!((1..=4).map(|part| format!("n.{format}.00{part}")).collect::<Vec<_>>()));
        assert_eq!(make_it(wish, &[&file], &place.0, "n").unwrap()["names"][0], format!("n 2.{format}.001"));
        let about = open_with(&place.0.join(format!("n.{format}.003")), None).unwrap();
        assert_eq!((&about["parts"], &about["base"]), (&json!(4), &json!("n")));
        take(&about["id"], &[], &place.0, true).unwrap();
        assert!(fs::read(place.0.join("noise 2.bin")).unwrap() == noise);
        fs::remove_file(place.0.join("noise 2.bin")).unwrap();

        fs::remove_file(place.0.join(format!("n.{format}.004"))).unwrap();
        let result = open_with(&place.0.join(format!("n.{format}.001")), None);
        let is_told = result.as_ref().map_or(true, |about| about["damaged"] == true);
        assert!(is_told, "{result:?}");
    }
}

fn crc(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0u32, |sum, byte| (0..8).fold(sum ^ u32::from(*byte), |sum, _| if sum & 1 == 1 { sum >> 1 ^ 0xedb8_8320 } else { sum >> 1 }))
}

/// A ZIP file as an old or a hostile program writes it: names as bytes, and rights of Unix.
fn zip(items: &[(&[u8], &[u8], u32)]) -> Vec<u8> {
    let (mut file, mut list) = (Vec::new(), Vec::new());
    for (name, data, mode) in items {
        let at = file.len() as u32;
        let mut about = vec![20, 0, 0, 0, 0, 0, 0, 0, 0x21, 0x50];
        about.extend(crc(data).to_le_bytes());
        about.extend((data.len() as u32).to_le_bytes());
        about.extend((data.len() as u32).to_le_bytes());
        about.extend((name.len() as u16).to_le_bytes());
        about.extend([0, 0]);
        file.extend(b"PK\x03\x04".iter().chain(&about).chain(*name).chain(*data));
        list.extend(b"PK\x01\x02\x14\x03".iter().chain(&about));
        list.extend([0; 6]);
        list.extend((mode << 16).to_le_bytes());
        list.extend(at.to_le_bytes());
        list.extend(*name);
    }
    let (at, size, count) = (file.len() as u32, list.len() as u32, (items.len() as u16).to_le_bytes());
    file.extend(list);
    file.extend(b"PK\x05\x06\0\0\0\0".iter().chain(&count).chain(&count).chain(&size.to_le_bytes()).chain(&at.to_le_bytes()).chain(&[0, 0]));
    file
}

fn tar(items: &[(&[u8], u8, &str, &[u8], u32)]) -> Vec<u8> {
    let mut file = Vec::new();
    for (name, kind, link, data, mode) in items {
        let mut head = [0u8; 512];
        head[..name.len()].copy_from_slice(name);
        head[100..107].copy_from_slice(format!("{mode:07o}").as_bytes());
        head[124..135].copy_from_slice(format!("{:011o}", data.len()).as_bytes());
        head[136..147].copy_from_slice(format!("{:011o}", 1_500_000_000).as_bytes());
        head[148..156].fill(b' ');
        head[156] = *kind;
        head[157..157 + link.len()].copy_from_slice(link.as_bytes());
        head[257..265].copy_from_slice(b"ustar\x0000");
        let sum: u32 = head.iter().map(|byte| u32::from(*byte)).sum();
        head[148..155].copy_from_slice(format!("{sum:06o}\0").as_bytes());
        file.extend(head);
        file.extend(*data);
        file.resize(file.len().next_multiple_of(512), 0);
    }
    file.resize(file.len() + 1024, 0);
    file
}

#[test]
fn nothing_gets_out_of_the_target() {
    if !has_tools() {
        return;
    }
    let place = Place::new("hostile");
    fs::create_dir_all(place.0.join("top/out")).unwrap();
    place.write("outside/mine.txt", b"mine");
    let outside = place.0.join("outside").to_str().unwrap().to_owned();
    let link = 0o120777;
    let hostile = [
        ("a.zip", zip(&[
            (b"../../up.txt", b"bad", 0o100644), (b"/abs.txt", b"bad", 0o100644), (b"d/good.txt", b"good", 0o104777), (b"d/passwd", b"/etc/passwd", link),
            (b"d/out", b"../../outside", link), (b"d/fine", b"good.txt", link), (b"door", outside.as_bytes(), link), (b"door/mine.txt", b"bad", 0o100644),
        ])),
        ("a.tar", tar(&[
            (b"../../up.txt", b'0', "", b"bad", 0o644), (b"/abs.txt", b'0', "", b"bad", 0o644), (b"d/good.txt", b'0', "", b"good", 0o4777),
            (b"d/passwd", b'2', "/etc/passwd", b"", 0o777), (b"d/out", b'2', "../../outside", b"", 0o777), (b"d/fine", b'2', "good.txt", b"", 0o777),
            (b"door", b'2', &outside, b"", 0o777), (b"door/mine.txt", b'0', "", b"bad", 0o644), (b"d/pipe", b'6', "", b"", 0o644), (b"d/disk", b'3', "", b"", 0o644),
            (b"d/locked", b'5', "", b"", 0), (b"d/locked/x", b'0', "", b"x", 0),
        ])),
    ];
    for (name, bytes) in hostile {
        let path = place.write(name, &bytes);
        let about = open_with(&path, None).unwrap();
        let taken = take(&about["id"], &[], &place.0.join("top/out"), true).unwrap();
        assert_eq!(taken.names, ["a"], "{name}");
        assert!(taken.unsafe_items >= 3, "{name}: {}", taken.unsafe_items);
        let tree = place.tree("top");
        assert!(tree.contains(&"out/a/d/good.txt: good".to_owned()) && tree.contains(&"out/a/d/fine -> good.txt".to_owned()), "{name}: {tree:?}");
        assert!(tree.iter().all(|item| !item.contains("/etc") && !item.contains("outside") && (item == "out/" || item.starts_with("out/a"))), "{name}: {tree:?}");
        assert_eq!(place.tree("outside"), ["mine.txt: mine"]);
        assert_eq!(place.0.join("top/out/a/d/good.txt").metadata().unwrap().permissions().mode() & 0o7777, 0o755);
        remove(&place.0.join("top/out/a"));

        // A single link gets no place without what it points to inside.
        let link = take(&about["id"], &["d/passwd"], &place.0.join("top/out"), false);
        assert!(link.is_err() && place.tree("top") == ["out/"], "{name}");
    }
}

#[test]
fn names_of_old_archives_can_be_read() {
    if !has_tools() {
        return;
    }
    let place = Place::new("names");
    let (report, folder) = (b"\xca\xde\xd1\xed\xd1.txt", b"\xc7\xe1\xd5\xe6\xd1/");
    let inner = [&folder[..], report].concat();
    let path = place.write("old.zip", &zip(&[(folder, b"", 0o40755), (&inner, b"1", 0o100644), (report, b"2", 0o100644), ("mac é.txt".as_bytes(), b"3", 0o100644)]));
    let about = open_with(&path, None).unwrap();
    let id = about["id"].as_u64().unwrap();
    assert_eq!(about["names"]["now"], "cp1256", "{:?}", opened(id).unwrap().items);
    assert_eq!(names_in(&list(id, "").unwrap()), ["mac é.txt", "الصور", "تقرير.txt"]);
    assert_eq!(names_in(&list(id, "الصور").unwrap()), ["تقرير.txt"]);
    take(&about["id"], &["الصور/تقرير.txt"], &place.0, false).unwrap();
    assert_eq!(fs::read(place.0.join("تقرير.txt")).unwrap(), b"1");
    assert_eq!(take(&about["id"], &[], &place.0, true).unwrap().names, ["old"]);
    assert_eq!(place.tree("old"), ["mac é.txt: 3", "الصور/", "الصور/تقرير.txt: 1", "تقرير.txt: 2"]);
    // The user can choose another page.
    assert_eq!(use_page(id, "cp1251").unwrap()["names"]["now"], "cp1251");
    assert_eq!(names_in(&list(id, "").unwrap())[1], "ЗбХжС");
    // Tar has the same trouble.
    let path = place.write("old.tar", &tar(&[(&inner, b'0', "", b"1", 0o644), (report, b'0', "", b"2", 0o644)]));
    let about = open_with(&path, None).unwrap();
    assert_eq!(about["names"]["now"], "cp1256");
    take(&about["id"], &["تقرير.txt"], &place.0, false).unwrap();
    assert_eq!(fs::read(place.0.join("تقرير 2.txt")).unwrap(), b"2");
}

#[test]
fn a_damaged_archive_leaves_nothing_half_done() {
    if !has_tools() {
        return;
    }
    let place = Place::new("damaged");
    let mut bytes = zip(&[(b"a.txt", b"aaaa", 0o100644), (b"b.txt", b"bbbb", 0o100644)]);
    let at = bytes.windows(4).position(|part| part == b"bbbb").unwrap();
    bytes[at] = b'x';
    let about = open_with(&place.write("bad.zip", &bytes), None).unwrap();
    fs::create_dir(place.0.join("out")).unwrap();
    let taken = take(&about["id"], &[], &place.0.join("out"), false).unwrap();
    assert_eq!((taken.names, taken.missed), (vec!["a.txt".to_owned()], vec!["b.txt".to_owned()]));
    assert_eq!(place.tree("out"), ["a.txt: aaaa"]);
    assert!(open_with(&place.write("text.zip", b"PK\x03\x04 but nothing else"), None).is_err());
    assert!(open_with(&place.write("text.rar", b"just words"), None).unwrap_err().contains("not an archive"));
}

#[test]
fn what_is_damaged_is_never_given_out_as_good() {
    if !has_tools() {
        return;
    }
    let place = Place::new("sums");
    // Letters that cannot be packed to nothing, so a wrong one stays one wrong letter.
    let mut seed = 1u32;
    let text: Vec<u8> = std::iter::repeat_with(|| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        b'a' + (seed >> 28) as u8
    }).take(200_000).collect();
    let tar = place.write("in/a.tar", &tar(&[(b"plan.txt", b'0', "", &text, 0o644)]));
    let text = place.write("in/.plan", &text);
    fs::create_dir(place.0.join("out")).unwrap();
    for (name, from) in [("a.tar.gz", &tar), (".plan.gz", &text), ("plan.txt.gz", &text)] {
        let mut bytes = Command::new("gzip").args(["-n", "-c"]).arg(from).output().unwrap().stdout;
        let about = open_with(&place.write(name, &bytes), None).unwrap();
        assert_eq!((&about["damaged"], take(&about["id"], &[], &place.0.join("out"), false).is_ok()), (&json!(false), true), "{name}");
        // Something behind the end is no damage.
        bytes.extend(b"more");
        let about = open_with(&place.write(name, &bytes), None).unwrap();
        assert_eq!((name, take(&about["id"], &[], &place.0.join("out"), false).is_ok()), (name, name == "a.tar.gz"));
        let sum = bytes.len() - 12;
        bytes[sum] ^= 1;
        let about = open_with(&place.write(name, &bytes[..sum + 8]), None).unwrap();
        let before = place.tree("out");
        assert_eq!(take(&about["id"], &[], &place.0.join("out"), false).map(|taken| taken.names).err(), Some(DAMAGED.to_owned()), "{name}");
        assert_eq!(place.tree("out"), before, "{name}");
    }

    // Some programs fill a tar up with nothing. bsdtar stops at its end, and gzip still wants to give all of it.
    let mut long = fs::read(&tar).unwrap();
    long.resize(long.len() + 30_000_000, 0);
    let long = place.write("in/long.tar", &long);
    let bytes = Command::new("gzip").args(["-n", "-c"]).arg(&long).output().unwrap().stdout;
    let about = open_with(&place.write("long.tar.gz", &bytes), None).unwrap();
    fs::create_dir(place.0.join("long")).unwrap();
    assert_eq!(take(&about["id"], &[], &place.0.join("long"), false).map(|taken| taken.names), Ok(vec!["plan.txt".to_owned()]));
}

/// A download can bring something along, and an archive that opens itself has a program in front.
#[test]
fn what_lies_around_an_archive_is_no_damage() {
    if !has_tools() {
        return;
    }
    let place = Place::new("around");
    let file = place.write("in/plan.txt", b"plan");
    for format in ["zip", "7z"] {
        make_it(json!({ "format": format }), &[&file], &place.0, "Good").unwrap();
        let good = fs::read(place.0.join(format!("Good.{format}"))).unwrap();
        for (what, bytes) in [("behind", [&good[..], b"something more"].concat()), ("in front", [&[b'x'; 2000][..], &good].concat())] {
            let target = place.0.join(format!("{format} {what}"));
            fs::create_dir(&target).unwrap();
            let about = open_with(&place.write(&format!("{what}.{format}"), &bytes), None);
            let taken = about.as_ref().map_err(Clone::clone).and_then(|about| take(&about["id"], &[], &target, false)).map(|taken| (taken.names, taken.missed));
            assert_eq!(taken, Ok((vec!["plan.txt".to_owned()], vec![])), "{format}, {what}: {about:?}");
            assert_eq!(fs::read(target.join("plan.txt")).unwrap(), b"plan");
        }
    }
}

#[test]
fn two_items_with_one_name_both_come_out() {
    if !has_tools() {
        return;
    }
    let place = Place::new("twins");
    let path = place.write("a.zip", &zip(&[(b"d/a.txt", b"one", 0o100644), (b"d/a.txt", b"two", 0o100644), (b"d/A.txt", b"three", 0o100644)]));
    let about = open_with(&path, None).unwrap();
    fs::create_dir(place.0.join("out")).unwrap();
    take(&about["id"], &[], &place.0.join("out"), true).unwrap();
    let mut inside: Vec<_> = place.tree("out/d").iter().map(|item| item.rsplit(' ').next().unwrap().to_owned()).collect();
    inside.sort();
    assert_eq!(inside, ["one", "three", "two"]);

    // A disk from Windows cannot hold both, and one would silently take the place of the other.
    let path = place.write("b.tar", &tar(&[(b"d/a.txt", b'0', "", b"one", 0o644), (b"d/A.txt", b'0', "", b"two", 0o644)]));
    let about = open_with(&path, None).unwrap();
    fs::create_dir(place.0.join("more")).unwrap();
    let taken = take(&about["id"], &[], &place.0.join("more"), true).map(|_| place.tree("more/d").len()).map_err(|reason| reason.contains("cannot hold both"));
    place.write("case", b"");
    let is_blind = place.0.join("CASE").exists();
    assert_eq!(taken, if is_blind { Err(true) } else { Ok(2) });
}

/// A pipe that nobody writes to would hold the tool for ever.
#[test]
fn pipes_and_sockets_are_left_out() {
    if !has_tools() {
        return;
    }
    let place = Place::new("pipes");
    let folder = place.write("in/d/a", b"a").parent().unwrap().to_owned();
    place.write("in/d/p [1]*!keep", b"keep");
    place.write("in/d/deep/pipe2", b"keep");
    let mut wanted = Vec::new();
    for name in [&b"pipe"[..], b"p [1]*!", b"bad\xff", b"new\nline", b"deep/pipe", "أنبوب".as_bytes()] {
        let path = folder.join(OsStr::from_bytes(name));
        assert_eq!(unsafe { libc::mkfifo(CString::new(path.as_os_str().as_bytes()).unwrap().as_ptr(), 0o600) }, 0);
        wanted.push(format!("d/{}", String::from_utf8_lossy(name)));
    }
    let _socket = std::os::unix::net::UnixListener::bind(folder.join("socket")).unwrap();
    wanted.push("d/socket".into());
    wanted.sort();
    for format in ["zip", "7z", "tar.gz"] {
        let watch = watch();
        let stop = Arc::clone(&watch.stop);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(20));
            stop.store(true, Ordering::Relaxed);
        });
        let order = make::Order::read(&json!({ "format": format })).unwrap();
        let made = make::make_at(&order, &[(folder.clone(), "d".into())], 1000, &place.0, "d", &watch).unwrap();
        let mut special: Vec<_> = made["special"].as_array().unwrap().iter().map(|name| name.as_str().unwrap().to_owned()).collect();
        special.sort();
        assert_eq!((special, &made["missed"]), (wanted.clone(), &json!([])), "{format}");
        let about = open_with(&place.0.join(format!("d.{format}")), None).unwrap();
        assert_eq!(names_in(&list(about["id"].as_u64().unwrap(), "d").unwrap()), ["a", "deep", "p [1]*!keep"], "{format}");
        assert_eq!(names_in(&list(about["id"].as_u64().unwrap(), "d/deep").unwrap()), ["pipe2"], "{format}");
    }
    assert!(make_it(json!({ "format": "zip" }), &[&folder.join("pipe")], &place.0, "p").is_err());
}

#[test]
fn a_stopped_job_leaves_nothing() {
    if !has_tools() {
        return;
    }
    let place = Place::new("stopped");
    let file = place.write("in/zeros", &vec![0; 80 << 20]);
    let watch = watch();
    let stop = Arc::clone(&watch.stop);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        stop.store(true, Ordering::Relaxed);
    });
    let order = make::Order::read(&json!({ "format": "7z", "level": 2 })).unwrap();
    let items = [(file, OsString::from("zeros"))];
    let made = make::make_at(&order, &items, 80 << 20, &place.0, "z", &watch);
    assert_eq!(made.unwrap_err_text(), room::STOPPED);
    assert_eq!(place.tree("").len(), 2, "{:?}", place.tree(""));
}

#[test]
fn what_cannot_be_read_is_told() {
    // Root can read everything.
    if !has_tools() || unsafe { libc::geteuid() } == 0 {
        return;
    }
    let place = Place::new("unread");
    // What comes before and after it is still packed.
    let names = ["a.txt", "b.txt", "x.txt", "yes.txt", "z.txt"];
    for name in names {
        place.write(&format!("f/{name}"), b"yes");
    }
    let no = place.write("f/no.txt", b"no");
    fs::set_permissions(&no, Permissions::from_mode(0)).unwrap();
    for format in ["zip", "7z", "tar.gz"] {
        let made = make_it(json!({ "format": format }), &[&place.0.join("f")], &place.0, "f").unwrap();
        assert_eq!(made["missed"], json!(["f/no.txt"]), "{format}");
        let about = open_with(&place.0.join(format!("f.{format}")), None).unwrap();
        assert_eq!(names_in(&list(about["id"].as_u64().unwrap(), "f").unwrap()), names, "{format}");
    }
}

#[test]
fn packages_and_single_files_open_too() {
    if !has_tools() {
        return;
    }
    let place = Place::new("others");
    let data = place.write("data.tar", &tar(&[(b"./usr/bin/hello", b'0', "", b"hi", 0o755), (b"./usr/bin/other", b'0', "", b"ho", 0o755)]));
    let mut deb = b"!<arch>\n".to_vec();
    for (name, bytes) in [("debian-binary", b"2.0\n".to_vec()), ("data.tar", fs::read(data).unwrap())] {
        deb.extend(format!("{name:<16}{:<12}{:<6}{:<6}{:<8}{:<10}`\n", 0, 0, 0, 100_644, bytes.len()).bytes().chain(bytes));
    }
    let about = open_with(&place.write("hello.deb", &deb), None).unwrap();
    assert_eq!(names_in(&list(about["id"].as_u64().unwrap(), "usr/bin").unwrap()), ["hello", "other"]);
    take(&about["id"], &["usr/bin/hello"], &place.0, false).unwrap();
    assert_eq!(fs::read(place.0.join("hello")).unwrap(), b"hi");

    let text = place.write("notes.txt", &b"many words ".repeat(500));
    assert!(Command::new("gzip").arg("--keep").arg(&text).status().unwrap().success());
    let notes = File::open(&text).unwrap();
    let packed = File::create(place.0.join("notes.txt.xz")).unwrap();
    assert!(Command::new("xz").arg("--stdout").stdin(notes).stdout(packed).status().unwrap().success());
    for (name, new) in [("notes.txt.gz", "notes 2.txt"), ("notes.txt.xz", "notes 3.txt")] {
        let about = open_with(&place.0.join(name), None).unwrap();
        assert_eq!(names_in(&list(about["id"].as_u64().unwrap(), "").unwrap()), ["notes.txt"], "{name}");
        assert_eq!(take(&about["id"], &["notes.txt"], &place.0, false).unwrap().names, [new]);
    }
}

/// Prints what the closed room costs, for whoever wants to know.
#[test]
fn the_room_is_closed() {
    if !has_tools() {
        return;
    }
    let place = Place::new("room");
    place.write("mine.txt", b"mine");
    let see = |program: &str, args: &[&str]| {
        run(Input::Nothing, vec![Room::new().command(program, args.iter().copied())], Output::Text, &Arc::default(), &|_| ()).unwrap()
    };
    let start = std::time::Instant::now();
    assert!(see("/usr/bin/true", &[]).is_good(), "{}", see("/usr/bin/true", &[]).errors);
    println!("an empty room takes {} ms", start.elapsed().as_millis());
    assert!(!see("/usr/bin/cat", &[place.0.join("mine.txt").to_str().unwrap()]).is_good());
    assert!(!see("/usr/bin/cat", &["/etc/passwd"]).is_good());
    assert!(!see("/usr/bin/touch", &["/usr/x"]).is_good());
    let done = see("/usr/bin/cat", &["/proc/net/dev"]);
    assert!(String::from_utf8_lossy(&done.text).lines().skip(2).all(|line| line.trim_start().starts_with("lo:")));
    assert!(!see("/usr/bin/unshare", &["--user", "/usr/bin/true"]).is_good(), "no other rooms inside");
    let done = see("/usr/bin/env", &[]);
    assert!(!String::from_utf8_lossy(&done.text).contains("PATH=/home"));
}

/// Gets the real program from Debian, so it is only tried by hand: cargo test -- --ignored rar
#[test]
#[ignore = "downloads the program that makes RAR files"]
fn rar_files_are_made() {
    let place = Place::new("rar");
    std::env::set_var("HOME", &place.0);
    assert_eq!(rar::state(), json!({ "there": false, "key": false, "days": 40 }));
    let album = a_folder(&place);
    assert!(make_it(json!({ "format": "rar" }), &[&album], &place.0, "Album").is_err());
    println!("{:?}", rar::get(&watch()).unwrap());
    assert_eq!(rar::state(), json!({ "there": true, "key": false, "days": 40 }));
    assert_eq!(place.tree(".local/share/universal-os/rar").len(), 3);
    assert!(!place.0.join(".cache/universal-os/rar").exists());

    for (password, hides) in [(None, false), (Some("سر 1"), false), (Some("p w"), true)] {
        make_it(json!({ "format": "rar", "password": password, "hideNames": hides }), &[&album], &place.0, "Album").unwrap();
        let path = place.0.join("Album.rar");
        if password.is_some() {
            assert_eq!(open_with(&path, None).unwrap()["id"].is_null(), hides);
            assert_eq!(open_with(&path, Some("wrong")).unwrap()["wrong"], true);
        }
        let about = open_with(&path, password).unwrap();
        fs::create_dir(place.0.join("out")).unwrap();
        take(&about["id"], &[], &place.0.join("out"), true).unwrap();
        assert_eq!(place.tree("out"), place.tree("in"));
        remove(&place.0.join("out"));
        fs::remove_file(path).unwrap();
    }
    let noise = File::open("/dev/urandom").map(|file| std::io::Read::take(file, 2_500_000)).unwrap();
    let noise: Vec<u8> = std::io::Read::bytes(std::io::BufReader::new(noise)).map(Result::unwrap).collect();
    let file = place.write("noise.bin", &noise);
    let made = make_it(json!({ "format": "rar", "part": 1_000_000 }), &[&file], &place.0, "n").unwrap();
    assert_eq!(made["names"], json!(["n.part1.rar", "n.part2.rar", "n.part3.rar"]));
    let about = open_with(&place.0.join("n.part2.rar"), None).unwrap();
    take(&about["id"], &[], &place.0, true).unwrap();
    assert!(fs::read(place.0.join("noise 2.bin")).unwrap() == noise);
    fs::remove_file(place.0.join("n.part2.rar")).unwrap();
    println!("{:?}", open_with(&place.0.join("n.part1.rar"), None));

    fs::write(place.0.join("rarreg.key"), "RAR registration data\nNobody\nUnlimited Company License\nUID=0\n").unwrap();
    assert_eq!(rar::use_key("rarreg.key").unwrap_err(), "RAR does not accept this key");
    assert_eq!(rar::state()["key"], false);
    fs::write(place.0.join(".local/share/universal-os/rar/since"), "0").unwrap();
    assert!(make_it(json!({ "format": "rar" }), &[&album], &place.0, "Album").unwrap_err().contains("trial"));
}

#[test]
fn a_folder_that_closes_takes_the_copies_of_its_archives_along() {
    let place = Place::new("closes");
    let mut ids = Vec::new();
    for folder in ["Secret", "Secrets"] {
        let copy = place.0.join(format!("copy-{folder}"));
        fs::create_dir_all(&copy).unwrap();
        fs::write(copy.join("plan.txt"), "plan").unwrap();
        fs::set_permissions(copy.join("plan.txt"), Permissions::from_mode(0o400)).unwrap();
        let path = place.0.join(folder).join("a.zip");
        COPIES.lock().unwrap().push((path.clone(), copy));
        let id = LAST.fetch_add(1, Ordering::Relaxed);
        let archive = Opened { stamp: None, path, parts: Vec::new(), tool: Tool::Tar, items: Arc::default(), password: None, page: None, is_damaged: false };
        OPENED.lock().unwrap().insert(id, archive);
        ids.push(id);
    }
    forget_below(&place.0.join("Secret"));
    assert!(!place.0.join("copy-Secret").exists() && place.0.join("copy-Secrets/plan.txt").exists());
    assert!(opened(ids[0]).is_err() && opened(ids[1]).is_ok());
    OPENED.lock().unwrap().remove(&ids[1]);
}
