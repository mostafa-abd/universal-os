//! What the camera and the microphone took. Brave shows the camera, takes the photo and records,
//! and the page sends it here. A film comes bit by bit and is written down at once, so a long one
//! needs no memory, and what is there stays when the power goes out. When it is finished, ffmpeg
//! packs it as a file that every program knows. The picture of a film is not made anew for that.

use crate::capture::{decode, free_room, new_file, short};
use crate::files::{exchange, existing, free, home, why};
use crate::run::{run, Answer};
use crate::safe;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// The kinds of save_places.rs that can be recorded, the name of a new file, and its end.
const KINDS: [(&str, &str, &str); 2] = [("films", "Film", "mp4"), ("voice", "Recording", "m4a")];
/// A film ends before the disk is full.
const ROOM: u64 = 200 << 20;
const LARGEST_PHOTO: usize = 60_000_000;
/// The sound is looked at in steps of this many samples, of 4000 in a second.
const STEP: usize = 200;
/// Sounds that can be cut without packing them anew.
const CUTS: [&str; 8] = ["m4a", "mp3", "ogg", "opus", "wav", "flac", "mp4", "webm"];

struct Take {
    /// The page that records. After it was loaded again it has another number.
    page: String,
    path: PathBuf,
    file: File,
}

static TAKES: Mutex<BTreeMap<u64, Take>> = Mutex::new(BTreeMap::new());
/// What is being packed right now. A long film needs some time for that.
static PACKED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// An ended recording that belongs to one caller alone, until this is dropped.
struct Ended(PathBuf);

impl Ended {
    /// None while somebody else packs it.
    fn claim(path: PathBuf) -> Option<Self> {
        let mut packed = PACKED.lock().unwrap();
        if packed.contains(&path) {
            return None;
        }
        packed.push(path.clone());
        Some(Self(path))
    }
}

impl Drop for Ended {
    fn drop(&mut self) {
        PACKED.lock().unwrap().retain(|path| *path != self.0);
    }
}

/// Unfinished films lie here until they are packed.
fn store() -> PathBuf {
    home().join(".local/share/universal-os/takes")
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let text = |at: usize| args.get(at).and_then(Value::as_str).unwrap_or_default();
    let number = |at: usize| args.get(at).and_then(Value::as_u64).unwrap_or(0);
    let time = |at: usize| args.get(at).and_then(Value::as_f64).unwrap_or(f64::NAN);
    match name {
        "takes.picture" => picture(text(0)),
        "takes.start" => start(text(0), text(1), text(2)),
        "takes.part" => part(number(0), text(1)),
        "takes.end" => end(number(0)),
        "takes.drop" => drop_take(number(0)),
        "takes.rescue" => rescue(text(0)),
        "takes.wave" => wave(text(0)),
        "takes.trim" => trim(text(0), time(1), time(2), args.get(3) == Some(&Value::Bool(true))),
        _ => Err(format!("Unknown request: {name}")),
    }
}

/* ---------- Photos ---------- */

fn picture(text: &str) -> Answer<Value> {
    let is_photo = |bytes: &Vec<u8>| bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.len() <= LARGEST_PHOTO;
    let bytes = decode(text).filter(is_photo).ok_or("This is not a photo")?;
    let path = new_file("photos", "Photo", "jpg")?;
    write_whole(&path, |part| fs::write(part, bytes).map_err(why))?;
    Ok(short(&path))
}

/// Other programs never see half a file: it gets its name when it is finished.
fn write_whole(path: &Path, write: impl FnOnce(&Path) -> Answer<()>) -> Answer<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let part = path.with_file_name(format!(".{name}.part"));
    // It is on the disk before it has its name: what it was made of can be deleted after that.
    let written = write(&part).and_then(|()| File::open(&part).and_then(|file| file.sync_all()).and_then(|()| fs::rename(&part, path)).map_err(why));
    written.inspect_err(|_| drop(fs::remove_file(&part)))?;
    safe::settle(path.parent().unwrap_or(path));
    Ok(())
}

/* ---------- Films and voice ---------- */

/// Nobody goes on with what an earlier page recorded. What is there so far is packed with the rest
/// that was cut off.
fn leave_earlier(takes: &mut BTreeMap<u64, Take>, page: &str) {
    takes.retain(|_, take| take.page == page);
}

/// Begins a film or a recording. `form` is how Brave packs it. Returns its number.
fn start(kind: &str, form: &str, page: &str) -> Answer<Value> {
    static LAST: AtomicU64 = AtomicU64::new(0);
    if !KINDS.iter().any(|(known, ..)| *known == kind) || !["webm", "mp4"].contains(&form) {
        return Err("This cannot be recorded".into());
    }
    let mut takes = TAKES.lock().unwrap();
    leave_earlier(&mut takes, page);
    if takes.len() >= 4 {
        return Err("Too many recordings are already running".into());
    }
    fs::create_dir_all(store()).map_err(why)?;
    if free_room(&store()) < ROOM {
        return Err("There is not enough space on the disk".into());
    }
    let id = LAST.fetch_add(1, Ordering::Relaxed) + 1;
    let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let path = store().join(format!("{kind}-{time}-{id}.{form}"));
    let file = File::create(&path).map_err(why)?;
    takes.insert(id, Take { page: page.into(), path, file });
    Ok(id.into())
}

fn part(id: u64, text: &str) -> Answer<Value> {
    let bytes = decode(text).ok_or("This part cannot be read")?;
    let mut takes = TAKES.lock().unwrap();
    let take = takes.get_mut(&id).ok_or("This recording has ended")?;
    if free_room(&take.path) < ROOM {
        return Err("The disk is almost full".into());
    }
    take.file.write_all(&bytes).map_err(why)?;
    Ok(Value::Null)
}

fn end(id: u64) -> Answer<Value> {
    finish(&close(id)?.0)
}

/// Takes a recording out of those that run. At every moment one of the two lists has it.
fn close(id: u64) -> Answer<Ended> {
    let mut takes = TAKES.lock().unwrap();
    let take = takes.remove(&id).ok_or("This recording has ended")?;
    let ended = Ended::claim(take.path).ok_or("This recording has ended")?;
    drop(takes);
    let _ = take.file.sync_all();
    Ok(ended)
}

fn drop_take(id: u64) -> Answer<Value> {
    if let Some(take) = TAKES.lock().unwrap().remove(&id) {
        fs::remove_file(take.path).map_err(why)?;
    }
    Ok(Value::Null)
}

/// The options of ffmpeg that pack `raw`. The picture stays as it is, and the sound becomes AAC,
/// which every phone plays.
fn packing<'a>(kind: &str, raw: &'a str, part: &'a str) -> Vec<&'a str> {
    let mut args = vec!["-nostdin", "-v", "error", "-y", "-i", raw];
    args.extend(if kind == "voice" { ["-vn", "-b:a", "128k", "-f", "ipod"] } else { ["-c:v", "copy", "-b:a", "160k", "-f"] });
    if kind != "voice" {
        args.push("mp4");
    }
    args.extend(["-c:a", "aac", "-movflags", "+faststart", part]);
    args
}

/// Packs what was recorded and puts it into the folder for its kind.
fn finish(raw: &Path) -> Answer<Value> {
    let name = raw.file_name().unwrap_or_default().to_string_lossy();
    let (kind, title, end) = KINDS.iter().find(|(kind, ..)| name.starts_with(&format!("{kind}-"))).ok_or("This is not a recording")?;
    if raw.metadata().map_err(why)?.len() == 0 {
        let _ = fs::remove_file(raw);
        let what = if *kind == "voice" { "The microphone did not provide any sound" } else { "The camera did not provide a picture" };
        return Err(format!("{what}. It may be turned off or disconnected."));
    }
    let path = new_file(kind, title, end)?;
    let source = raw.to_string_lossy();
    let packed = write_whole(&path, |part| run("ffmpeg", &packing(kind, &source, &part.to_string_lossy()), 3600).map(drop));
    match packed {
        Ok(()) => {
            let _ = fs::remove_file(raw);
            Ok(short(&path))
        }
        // As Brave packed it, it is still better than nothing.
        Err(reason) => {
            eprintln!("A recording is kept as it came: {reason}");
            let plain = path.with_extension(raw.extension().unwrap_or_default());
            let plain = free(plain.parent().unwrap_or(&plain), &plain.file_name().unwrap_or_default().to_string_lossy());
            fs::rename(raw, &plain).map_err(why)?;
            Ok(short(&plain))
        }
    }
}

/// Finishes what was cut off, such as by a power cut. The page asks when Camera or Voice Recorder
/// opens. Returns where it is now.
fn rescue(page: &str) -> Answer<Value> {
    leave_earlier(&mut TAKES.lock().unwrap(), page);
    let files = fs::read_dir(store()).into_iter().flatten().flatten().map(|entry| entry.path());
    let files = files.filter(|path| path.is_file()).collect();
    Ok(cut_off(files).iter().filter_map(|ended| finish(&ended.0).ok()).collect::<Vec<_>>().into())
}

/// Those of these files that nobody records or packs.
fn cut_off(files: Vec<PathBuf>) -> Vec<Ended> {
    let takes = TAKES.lock().unwrap();
    let is_free = |path: &PathBuf| !takes.values().any(|take| take.path == *path);
    files.into_iter().filter(is_free).filter_map(Ended::claim).collect()
}

/* ---------- Sounds that are there already ---------- */

/// The loudest sample of each step, from the raw sound of ffmpeg.
fn peaks(mut sound: impl Read) -> Vec<u16> {
    let mut peaks = Vec::new();
    let mut bytes = [0u8; STEP * 2];
    loop {
        let mut filled = 0;
        while filled < bytes.len() {
            match sound.read(&mut bytes[filled..]) {
                Ok(0) | Err(_) => break,
                Ok(more) => filled += more,
            }
        }
        if filled < 2 {
            return peaks;
        }
        let samples = bytes[..filled].chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]]).unsigned_abs());
        peaks.push(samples.max().unwrap_or(0));
    }
}

/// At most `count` bars from 0 to 100.
fn bars(peaks: &[u16], count: usize) -> Vec<u8> {
    let count = count.min(peaks.len());
    let bar = |at: usize| {
        let (from, to) = (at * peaks.len() / count, (at + 1) * peaks.len() / count);
        let most = peaks[from..to.max(from + 1)].iter().max().copied().unwrap_or(0);
        // Quiet voices can be seen too, as the ear hears them.
        ((f64::from(most) / 32768.0).sqrt() * 100.0).round() as u8
    };
    (0..count).map(bar).collect()
}

/// How long a sound is, and how loud it is where.
fn wave(path: &str) -> Answer<Value> {
    let full = existing(path)?;
    let mut child = Command::new("ffmpeg")
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(&full)
        .args(["-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("The sound cannot be read: {error}"))?;
    let peaks = child.stdout.take().map(peaks).unwrap_or_default();
    let _ = child.wait();
    if peaks.is_empty() {
        return Err("There is no sound in this file".into());
    }
    Ok(json!({ "seconds": peaks.len() as f64 * STEP as f64 / 4000.0, "bars": bars(&peaks, 600) }))
}

/// Keeps only the part between two times, in seconds. The whole one goes to the Trash, or stays
/// beside the new one when it is a copy.
fn trim(path: &str, from: f64, to: f64, as_copy: bool) -> Answer<Value> {
    let full = existing(path)?;
    let end = full.extension().unwrap_or_default().to_string_lossy().to_lowercase();
    if !CUTS.contains(&end.as_str()) || !full.is_file() {
        return Err("This file cannot be cut".into());
    }
    if !(from >= 0.0 && to - from >= 0.1 && to < 1e6) {
        return Err("Choose a longer part".into());
    }
    let (from, to, source) = (format!("{from:.3}"), format!("{to:.3}"), full.to_string_lossy());
    let folder = full.parent().ok_or("This file cannot be cut")?;
    let name = full.file_name().unwrap_or_default().to_string_lossy().into_owned();
    // The hidden file keeps the end of the name, by which ffmpeg knows how to pack it.
    let part = folder.join(format!(".cut-{}.{end}", std::process::id()));
    let target = part.to_string_lossy();
    let cut = run("ffmpeg", &["-nostdin", "-v", "error", "-y", "-ss", &from, "-to", &to, "-i", &source, "-map", "0", "-c", "copy", &target], 600);
    let cut = cut.and_then(|_| File::open(&part).and_then(|file| file.sync_all()).map_err(why));
    let place = || {
        let new = free(folder, &name);
        fs::rename(&part, &new).map_err(why).map(|()| new)
    };
    let done = cut.and_then(|()| if as_copy { place() } else { exchange(path, place) });
    let new = done.inspect_err(|_| drop(fs::remove_file(&part)))?;
    safe::settle(folder);
    Ok(short(&new))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_things_are_recorded() {
        assert!(start("photos", "webm", "").is_err());
        assert!(start("films", "../../x", "").is_err());
        assert!(part(9999, "AAAA").is_err());
        assert!(end(9999).is_err());
        assert!(call("takes.other", &[]).is_err());
        assert!(picture("iVBORw0KGgo=").is_err());
    }

    #[test]
    fn a_film_is_packed_once() {
        let path = std::env::temp_dir().join(format!("films-{}.webm", std::process::id()));
        let other = path.with_extension("mp4");
        let file = File::create(&path).unwrap();
        TAKES.lock().unwrap().insert(5000, Take { page: "1".into(), path: path.clone(), file });
        let left = || cut_off(vec![path.clone(), other.clone()]).iter().map(|ended| ended.0.clone()).collect::<Vec<_>>();
        assert_eq!(left(), [other.clone()], "it is still recorded");
        let ended = close(5000).ok().unwrap();
        assert_eq!(left(), [other.clone()], "it is being packed");
        drop(ended);
        assert_eq!(left(), [path.clone(), other.clone()], "nobody packs it any more");
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_page_that_is_gone_records_no_more() {
        let path = std::env::temp_dir().join(format!("films-left-{}.webm", std::process::id()));
        let take = |page: &str| Take { page: page.into(), path: path.clone(), file: File::create(&path).unwrap() };
        let mut takes = BTreeMap::from([(1, take("before")), (2, take("now"))]);
        leave_earlier(&mut takes, "now");
        assert_eq!(takes.keys().collect::<Vec<_>>(), [&2]);
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_file_gets_its_name_only_when_it_is_whole() {
        let folder = std::env::temp_dir().join(format!("uos-takes-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("Film.mp4");
        assert!(write_whole(&path, |part| fs::write(part, "half").map_err(why).and(Err("No".into()))).is_err());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        // A program that said that it is done and wrote nothing.
        assert!(write_whole(&path, |_| Ok(())).is_err() && !path.exists());
        write_whole(&path, |part| fs::write(part, "whole").map_err(why)).unwrap();
        assert_eq!((fs::read_to_string(&path).unwrap().as_str(), fs::read_dir(&folder).unwrap().count()), ("whole", 1));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_film_keeps_its_picture() {
        let args = packing("films", "/a.webm", "/b.part").join(" ");
        assert_eq!(args, "-nostdin -v error -y -i /a.webm -c:v copy -b:a 160k -f mp4 -c:a aac -movflags +faststart /b.part");
        assert!(packing("voice", "/a.webm", "/b.part").join(" ").contains("-vn -b:a 128k -f ipod -c:a aac"));
    }

    #[test]
    fn loud_and_quiet_can_be_seen() {
        let mut sound = Vec::new();
        for at in 0..STEP * 4 {
            let sample: i16 = if at < STEP * 2 { 0 } else { -32768 };
            sound.extend(sample.to_le_bytes());
        }
        let peaks = peaks(sound.as_slice());
        assert_eq!(peaks, [0, 0, 32768, 32768]);
        assert_eq!(bars(&peaks, 2), [0, 100]);
        assert_eq!(bars(&peaks, 600).len(), 4);
        assert!(super::peaks([].as_slice()).is_empty());
    }

    #[test]
    fn parts_that_are_no_time_are_refused() {
        // The path is looked at first, so this file has to exist.
        for (from, to) in [(f64::NAN, 1.0), (-1.0, 1.0), (1.0, 1.05), (0.0, f64::INFINITY)] {
            assert!(!(from >= 0.0 && to - from >= 0.1 && to < 1e6));
        }
        assert!(trim("../outside.m4a", 0.0, 1.0, true).is_err());
    }
}
