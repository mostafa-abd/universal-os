//! Small pictures of files: photos, films, covers of music, first pages of PDF files, and the
//! pictures that documents bring along. They are kept where all programs of the desktop keep them,
//! ~/.cache/thumbnails, so a picture that another program made is used, and the other way round.
//!
//! The programs that read the files work in a closed room: see archives/room.rs.

use crate::archives::room::{self, Input, Job, Output, Room};
use crate::disks;
use crate::files::{self, home, why};
use crate::run::Answer;
use crate::search::zip;
use crate::vault;
use serde_json::Value;
use std::fs;
use std::io::{Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime};

const TIME: Duration = Duration::from_secs(20);
/// Larger ones are not read just to show them small.
const LARGEST_PICTURE: u64 = 200 << 20;
/// A file on a phone or on a server has to come here first.
const LARGEST_FAR: u64 = 12 << 20;
/// So many pictures are kept, and unused ones for so long.
const MOST_KEPT: usize = 6000;
const LONGEST_KEPT: Duration = Duration::from_secs(120 * 86_400);
/// After so many new pictures the oldest ones are looked for again.
const TIDY_EACH: u64 = 500;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Way {
    Picture,
    Phone,
    Film,
    Cover,
    Page,
    Document,
}

fn way_of(end: &str) -> Option<Way> {
    Some(match end {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "bmp" | "tif" | "tiff" | "psd" | "jxl" | "jp2" | "tga" | "ico" => {
            Way::Picture
        }
        "heic" | "heif" => Way::Phone,
        "mp4" | "webm" | "mkv" | "mov" | "m4v" | "ogv" | "avi" | "wmv" | "flv" | "mpg" | "mpeg" | "3gp" | "mts" | "vob" | "ts" => Way::Film,
        "mp3" | "flac" | "m4a" | "ogg" | "oga" | "opus" | "aac" | "wma" => Way::Cover,
        "pdf" => Way::Page,
        "odt" | "ods" | "odp" | "odg" | "docx" | "xlsx" | "pptx" | "epub" | "cbz" => Way::Document,
        _ => return None,
    })
}

/// The address by which all programs know a file. Every other letter is written as a number.
fn address(path: &Path) -> String {
    let mut address = String::from("file://");
    for byte in path.as_os_str().as_bytes() {
        match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => address.push(*byte as char),
            _ if b"!$&'()*+,-./:=@_~".contains(byte) => address.push(*byte as char),
            _ => address.push_str(&format!("%{byte:02X}")),
        }
    }
    address
}

/// The name of a picture is the MD5 of the address. It protects nothing, it is only the rule.
pub fn md5(text: &[u8]) -> String {
    const TURNS: [[u32; 4]; 4] = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
    let numbers: Vec<u32> = (1..=64).map(|at| ((at as f64).sin().abs() * 4_294_967_296.0) as u32).collect();
    let mut state = [0x6745_2301_u32, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476];
    let mut bytes = text.to_vec();
    bytes.push(0x80);
    while bytes.len() % 64 != 56 {
        bytes.push(0);
    }
    bytes.extend((text.len() as u64 * 8).to_le_bytes());
    for block in bytes.chunks_exact(64) {
        let words: Vec<u32> = block.chunks_exact(4).map(|word| u32::from_le_bytes(word.try_into().unwrap())).collect();
        let [mut a, mut b, mut c, mut d] = state;
        for at in 0..64 {
            let (mix, word) = match at / 16 {
                0 => ((b & c) | (!b & d), at),
                1 => ((d & b) | (!d & c), (5 * at + 1) % 16),
                2 => (b ^ c ^ d, (3 * at + 5) % 16),
                _ => (c ^ (b | !d), (7 * at) % 16),
            };
            let sum = a.wrapping_add(mix).wrapping_add(numbers[at]).wrapping_add(words[word]);
            (a, d, c) = (d, c, b);
            b = b.wrapping_add(sum.rotate_left(TURNS[at / 16][at % 4]));
        }
        for (whole, part) in state.iter_mut().zip([a, b, c, d]) {
            *whole = whole.wrapping_add(part);
        }
    }
    state.iter().flat_map(|word| word.to_le_bytes()).map(|byte| format!("{byte:02x}")).collect()
}

fn crc(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0, |crc, byte| (0..8).fold(crc ^ *byte as u32, |crc, _| (crc >> 1) ^ (0xedb8_8320 & (!(crc & 1)).wrapping_add(1))))
}

const SIGN: &[u8] = b"\x89PNG\r\n\x1a\n";

/// The parts of a PNG file: name, bytes, and the place where each begins.
fn chunks(png: &[u8]) -> impl Iterator<Item = (&[u8], &[u8], usize)> {
    let mut at = SIGN.len();
    std::iter::from_fn(move || {
        let size = u32::from_be_bytes(png.get(at..at + 4)?.try_into().ok()?) as usize;
        let (start, name, bytes) = (at, png.get(at + 4..at + 8)?, png.get(at + 8..(at + 8).checked_add(size)?)?);
        at += size + 12;
        Some((name, bytes, start))
    })
}

/// Writes into a picture of which file it is and from when.
fn sign(png: &[u8], address: &str, time: i64) -> Option<Vec<u8>> {
    let second = png.starts_with(SIGN).then(|| chunks(png).nth(1)).flatten()?.2;
    let mut signed = png[..second].to_vec();
    for (name, value) in [("Thumb::URI", address), ("Thumb::MTime", &time.to_string()), ("Software", "Universal OS")] {
        let body = [b"tEXt", name.as_bytes(), b"\0", value.as_bytes()].concat();
        signed.extend((body.len() as u32 - 4).to_be_bytes());
        signed.extend(&body);
        signed.extend(crc(&body).to_be_bytes());
    }
    signed.extend(&png[second..]);
    Some(signed)
}

/// Whether a kept picture was made after the last change of its file.
fn is_new(picture: &Path, time: i64) -> bool {
    let Ok(file) = fs::File::open(picture) else { return false };
    let mut head = Vec::new();
    let _ = file.take(8192).read_to_end(&mut head);
    let wanted = [b"Thumb::MTime\0", time.to_string().as_bytes()].concat();
    head.starts_with(SIGN) && chunks(&head).any(|(name, bytes, _)| name == b"tEXt" && bytes == wanted)
}

/// Runs one tool in its room, but not for long.
pub fn ask(command: Command, input: Input) -> Option<room::Done> {
    let job = Arc::new(Job::default());
    let watched = Arc::clone(&job);
    let (done, is_done) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        if is_done.recv_timeout(TIME) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
            watched.stop.store(true, Ordering::Relaxed);
        }
    });
    let result = room::run(input, vec![command], Output::Text, &job, &|_| ()).ok();
    drop(done);
    result
}

/// The picture that a tool wrote.
fn paint(command: Command, input: Input) -> Option<Vec<u8>> {
    let done = ask(command, input)?;
    #[cfg(test)]
    println!("  {} bytes, {}", done.text.len(), done.errors.trim());
    Some(done.text).filter(|picture| picture.starts_with(SIGN))
}

fn ffmpeg(room: Room, start: &[&str], source: &str, size: u32) -> Command {
    let fit = format!("scale={size}:{size}:force_original_aspect_ratio=decrease:force_divisible_by=1,format=rgba");
    let mut args = vec!["-nostdin", "-v", "error", "-max_alloc", "600000000", "-threads", "1"];
    args.extend(start);
    args.extend(["-i", source, "-map", "0:v:0", "-frames:v", "1", "-vf", &fit, "-c:v", "png", "-f", "image2pipe", "-"]);
    // Debian finds one of the libraries of ffmpeg only by a link in this folder.
    room.show(Path::new("/etc/alternatives"), "/etc/alternatives").command("/usr/bin/ffmpeg", args)
}

/// The picture in a document: the first page as LibreOffice and Microsoft Office save it, the
/// cover of a book, or the first page of a comic.
fn from_document(path: &Path) -> Option<Vec<u8>> {
    let mut file = fs::File::open(path).ok()?;
    let parts = zip::parts(&mut file)?;
    let is_picture = |name: &str| [".png", ".jpg", ".jpeg", ".webp"].iter().any(|end| name.ends_with(end));
    let is_comic = path.extension().is_some_and(|end| end == "cbz");
    let mut pictures: Vec<_> = parts.iter().map(|part| (part.name.to_lowercase(), part)).filter(|(name, _)| is_picture(name)).collect();
    pictures.sort_by(|a, b| a.0.cmp(&b.0));
    let known = ["thumbnails/thumbnail.png", "docprops/thumbnail.jpeg", "docprops/thumbnail.jpg", "docprops/thumbnail.png"];
    let own = pictures.iter().find(|(name, _)| known.contains(&name.as_str()));
    let is_book = path.extension().is_some_and(|end| end == "epub");
    let cover = || pictures.iter().find(|(name, _)| (is_book && name.contains("cover")) || is_comic);
    zip::unpack(&mut file, own.or_else(cover)?.1)
}

fn make(path: &Path, way: Way, size: u32) -> Option<Vec<u8>> {
    let shown = || Room::new().show(path, "/in/file");
    match way {
        Way::Picture | Way::Cover => paint(ffmpeg(shown(), &[], "/in/file", size), Input::Nothing),
        // Phones cut such a photo in tiles and say apart how to turn it. ffmpeg only sees tiles.
        Way::Phone => {
            let size = size.to_string();
            paint(shown().command("/usr/bin/heif-thumbnailer", ["-s", &size, "-p", "/in/file", "/dev/stdout"]), Input::Nothing)
        }
        Way::Film => {
            // The first moment of a film is often black.
            let later = paint(ffmpeg(shown(), &["-ss", "4"], "/in/file", size), Input::Nothing);
            later.or_else(|| paint(ffmpeg(shown(), &[], "/in/file", size), Input::Nothing))
        }
        Way::Page => {
            let size = size.to_string();
            // Without a name for the result, the tool writes the picture itself.
            let args = ["-q", "-png", "-singlefile", "-cropbox", "-scale-to", &size, "/in/file"];
            paint(shown().command("/usr/bin/pdftoppm", args), Input::Nothing)
        }
        Way::Document => paint(ffmpeg(Room::new(), &[], "pipe:0", size), Input::Text(from_document(path)?)),
    }
}

/// Only two pictures are made at the same time, whatever the page asks for.
static BUSY: Mutex<u8> = Mutex::new(0);
static FREE: Condvar = Condvar::new();
pub struct Turn;
impl Turn {
    pub fn wait() -> Self {
        let mut busy = FREE.wait_while(BUSY.lock().unwrap(), |busy| *busy >= 2).unwrap();
        *busy += 1;
        Turn
    }
}
impl Drop for Turn {
    fn drop(&mut self) {
        *BUSY.lock().unwrap() -= 1;
        FREE.notify_one();
    }
}

pub fn keep(place: &Path, picture: &[u8]) -> Answer<()> {
    let folder = place.parent().ok_or("This picture cannot be saved")?;
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder).map_err(why)?;
    let new = place.with_extension(format!("{}.new", std::process::id()));
    let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&new).map_err(why)?;
    file.write_all(picture).map_err(why)?;
    fs::rename(new, place).map_err(why)
}

/// A file was changed and kept its date, so nothing else tells that its small pictures are old.
pub fn forget(full: &Path) {
    let name = format!("{}.png", md5(address(full).as_bytes()));
    for size in ["large", "x-large", "xx-large"] {
        let _ = fs::remove_file(home().join(".cache/thumbnails").join(size).join(&name));
    }
}

/// Deletes the oldest pictures of a folder when there are too many. Any of them can be made again.
pub fn tidy(folder: &Path, most: usize) {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    let mut all: Vec<_> = entries.filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path()))).collect();
    all.sort_by_key(|(time, _)| std::cmp::Reverse(*time));
    let oldest = SystemTime::now() - LONGEST_KEPT;
    for (_, path) in all.iter().enumerate().filter(|(at, (time, _))| *at >= most || *time < oldest).map(|(_, one)| one) {
        let _ = fs::remove_file(path);
    }
}

fn is_far(path: &str) -> bool {
    let id = path.strip_prefix(files::DISK).and_then(|rest| rest.split('/').next()?.parse().ok());
    id.is_some_and(|id: u32| id >= disks::FAR)
}

/// The first picture after the start, and then again and again: a desktop can run for months.
fn is_time_to_tidy(made: u64) -> bool {
    made % TIDY_EACH == 0
}

/// Makes a small picture of a file, or finds the one that is kept. The answer is its path for the
/// page. `large` ones have up to 512 points at each side, photos of phones 1024, the others 256.
/// The picture of a file in a folder with a password is kept nowhere, so the answer is the picture.
pub fn thumb(path: &str, large: bool) -> Answer<Value> {
    const NONE: &str = "There is no preview of this file";
    let full = files::existing(path)?;
    let about = full.metadata().map_err(why)?;
    let end = full.extension().and_then(|end| end.to_str()).unwrap_or_default().to_ascii_lowercase();
    let way = way_of(&end).filter(|_| about.is_file() && about.len() > 0).ok_or(NONE)?;
    let (name, size) = match large {
        // The page cannot show the photo itself.
        true if way == Way::Phone => ("xx-large", 1024),
        true => ("x-large", 512),
        false => ("large", 256),
    };
    let is_secret = vault::around(&full).is_some();
    let address = address(&full);
    let short = format!(".cache/thumbnails/{name}/{}.png", md5(address.as_bytes()));
    let place = home().join(&short);
    if !is_secret && is_new(&place, about.mtime()) {
        return Ok(short.into());
    }
    let most = if is_far(path) { LARGEST_FAR } else if way == Way::Film { u64::MAX } else { LARGEST_PICTURE };
    if about.len() > most {
        return Err(NONE.into());
    }
    let _turn = Turn::wait();
    static MADE: AtomicU64 = AtomicU64::new(0);
    if is_time_to_tidy(MADE.fetch_add(1, Ordering::Relaxed)) {
        std::thread::spawn(|| ["large", "x-large", "xx-large"].iter().for_each(|name| tidy(&home().join(".cache/thumbnails").join(name), MOST_KEPT)));
    }
    let picture = make(&full, way, size).ok_or(NONE)?;
    if is_secret {
        return Ok(files::data_address("image/png", &picture));
    }
    keep(&place, &sign(&picture, &address, about.mtime()).ok_or(NONE)?)?;
    Ok(short.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_pictures_go_also_while_the_desktop_runs_for_long() {
        assert_eq!((0..=1000).filter(|made| is_time_to_tidy(*made)).collect::<Vec<_>>(), [0, 500, 1000]);
    }

    #[test]
    fn md5_is_right_for_every_length() {
        assert_eq!(md5(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(md5(b"file:///home/jens/photos/me.png"), "c6ee772d9e49320e97ec29a7eb5b1697");
        for (length, sum) in [
            (55, "ef1772b6dff9a122358552954ad0df65"), (56, "3b0c8ac703f828b04c6c197006d17218"), (63, "b06521f39153d618550606be297466d5"),
            (64, "014842d480b571495a4a0363793f7367"), (65, "c743a45e0d2e6a95cb859adae0248435"),
        ] {
            assert_eq!(md5(&vec![b'a'; length]), sum, "{length}");
        }
    }

    #[test]
    fn addresses_are_written_as_other_programs_do() {
        assert_eq!(address(Path::new("/home/a/My film #1 (م).mp4")), "file:///home/a/My%20film%20%231%20(%D9%85).mp4");
    }

    #[test]
    fn a_picture_knows_its_file() {
        assert_eq!(crc(b"IEND"), 0xae42_6082);
        let part = |name: &[u8], bytes: &[u8]| [&(bytes.len() as u32).to_be_bytes(), name, bytes, &crc(&[name, bytes].concat()).to_be_bytes()].concat();
        let png = [SIGN, &part(b"IHDR", &[0; 13]), &part(b"IDAT", b"x"), &part(b"IEND", b"")].concat();
        let signed = sign(&png, "file:///a", 77).unwrap();
        let names: Vec<_> = chunks(&signed).map(|(name, _, _)| String::from_utf8_lossy(name).into_owned()).collect();
        assert_eq!(names, ["IHDR", "tEXt", "tEXt", "tEXt", "IDAT", "IEND"]);
        let place = std::env::temp_dir().join(format!("universal-os-thumb-{}/x.png", std::process::id()));
        keep(&place, &signed).unwrap();
        assert!(is_new(&place, 77) && !is_new(&place, 78) && !is_new(Path::new("/gone"), 77));
        fs::remove_dir_all(place.parent().unwrap()).unwrap();
        assert!(sign(b"no picture", "", 1).is_none());
    }
}
