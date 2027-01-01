//! Pictures and recordings of the screen. "grim" copies the screen and "wf-recorder" films it.
//! overlay.rs lets the user choose what is taken and shows a small picture of it afterwards. The
//! page only says what it wants: which part, where to save it, with or without sound.

use crate::files::{base64, existing, home, names, why};
use crate::overlay;
use crate::owner::is_locked;
use crate::run::{run, Answer};
use crate::safe;
use crate::save_places;
use crate::session::folder;
use serde_json::{json, Value};
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Stands for the picture that was only copied, not saved.
const COPIED: &str = ":copied";
const LARGEST: usize = 80_000_000;

/// The saved picture that was copied last.
static ALSO_COPIED: Mutex<Option<PathBuf>> = Mutex::new(None);

/// A picture only copied lies here, in memory.
fn copied() -> PathBuf {
    folder().join("copied.png")
}

/// A new name such as "Screenshot 2026-12-24 at 9.41.07.png" in the folder for such things.
pub fn new_file(place: &str, name: &str, end: &str) -> Answer<PathBuf> {
    let folder = save_places::folder(place)?;
    let time = run("date", &["+%Y-%m-%d at %H.%M.%S"], 5)?;
    let name = format!("{name} {}.{end}", time.trim());
    let path = names(&name).take(100).map(|name| folder.join(name)).find(|path| !path.exists());
    path.ok_or_else(|| "There is already an item with this name".into())
}

/// How the page names a file: from the home folder on.
pub fn short(path: &Path) -> Value {
    if path == copied() {
        return COPIED.into();
    }
    let real = home().canonicalize().unwrap_or_else(|_| home());
    path.strip_prefix(real).or_else(|_| path.strip_prefix(home())).unwrap_or(path).to_string_lossy().into()
}

fn good_display(name: &str) -> bool {
    !name.is_empty() && name.len() <= 40 && name.bytes().all(|letter| letter.is_ascii_alphanumeric() || letter == b'-')
}

/// "x,y WxH", as both programs want it. Numbers of the page can be anything.
pub fn geometry(area: &Value) -> Option<String> {
    let sides: Vec<i64> = area.as_array()?.iter().map(|side| side.as_f64().map(|side| side as i64)).collect::<Option<_>>()?;
    let [x, y, width, height] = <[i64; 4]>::try_from(sides).ok()?;
    let is_good = [x, y].iter().all(|side| (-100_000..100_000).contains(side)) && [width, height].iter().all(|side| (2..100_000).contains(side));
    is_good.then(|| format!("{x},{y} {width}x{height}"))
}

/// Which part of the screen: the options that "grim" and "wf-recorder" share.
fn part(wish: &Value, display: &str) -> Answer<Vec<String>> {
    if wish["what"] == "area" {
        return Ok(vec!["-g".into(), geometry(&wish["area"]).ok_or("This is not a part of the screen")?]);
    }
    Ok(if good_display(display) { vec!["-o".into(), display.to_owned()] } else { Vec::new() })
}

/// A window of the shell is measured from the corner of its own display, which can be to the right of another one.
fn on_desktop(wish: &Value, left: u32) -> Value {
    let mut wish = wish.clone();
    if let Some(x) = wish["area"][0].as_f64().filter(|_| wish["own"] == true) {
        wish["area"][0] = (x + f64::from(left)).into();
    }
    wish
}

/// Tools and small pictures must not be on the picture.
fn clear_screen() {
    overlay::clear();
}

/* ---------- Pictures ---------- */

/// Takes pictures: "screen" (each display its own), "area" or "window". Returns where they are.
pub fn take(wish: &Value, displays: Vec<String>) -> Answer<Value> {
    let wish = &on_desktop(wish, crate::session::main_left());
    clear_screen();
    if is_locked() {
        return Err("The screen is locked".into());
    }
    let is_copy = wish["to"] == "clipboard";
    let wanted = wish["display"].as_str().filter(|name| good_display(name));
    let mut displays: Vec<String> = match wanted {
        Some(name) => vec![name.to_owned()],
        None => displays,
    };
    if wish["what"] != "screen" || displays.is_empty() || is_copy {
        displays.truncate(1);
        displays.resize(1, String::new());
    }
    let mut files = Vec::new();
    for (number, display) in displays.iter().enumerate() {
        let path = if is_copy { copied() } else { new_file("screenshots", "Screenshot", "png")? };
        // One small picture is enough.
        let card = if number == 0 { wish["card"].clone() } else { Value::Null };
        match take_one(wish, display, &path, card) {
            Ok(()) => files.push(path),
            // One of several displays can be off.
            Err(_) if number > 0 => {}
            Err(reason) => return Err(reason),
        }
    }
    if is_copy {
        copy_file(&files[0])?;
    }
    // The file is there in any case, so this is no reason to fail.
    let is_copied = is_copy || wish["copy"] == true && copy_too(&files[0]);
    Ok(json!({ "path": short(&files[0]), "count": files.len(), "copied": is_copied }))
}

fn copy_too(path: &Path) -> bool {
    let result = copy_file(path);
    if let Err(reason) = &result {
        eprintln!("{reason}: {}", path.display());
    }
    *ALSO_COPIED.lock().unwrap() = result.is_ok().then(|| path.to_owned());
    result.is_ok()
}

/// Whether the clipboard still has this saved picture. Our copies come as PNG and nothing else.
fn is_on_clipboard(path: &Path) -> bool {
    let last = ALSO_COPIED.lock().unwrap().clone();
    let is_last = last.is_some_and(|last| last == path || last.canonicalize().is_ok_and(|last| last == path));
    is_last && run("wl-paste", &["--list-types"], 5).is_ok_and(|kinds| kinds.split_whitespace().eq(["image/png"]))
}

fn take_one(wish: &Value, display: &str, path: &Path, mut card: Value) -> Answer<()> {
    if card.is_object() {
        card["file"] = path.to_string_lossy().into();
    }
    let mut request = json!({ "do": "picture", "path": path.to_string_lossy(), "card": card, "display": display });
    let limit = Duration::from_secs(20);
    if wish["what"] == "window" {
        request["window"] = wish["window"].clone();
        request["at"] = wish["at"].clone();
        return overlay::ask(request, limit).map(drop);
    }
    let mut args = part(wish, display)?;
    if wish["pointer"] == true {
        args.push("-c".into());
    }
    let raw = copy_screen(&args)?;
    request["raw"] = raw.to_string_lossy().into();
    request["round"] = wish["round"].clone();
    request["points"] = wish["area"][2].clone();
    let kept = overlay::ask(request, limit);
    let _ = fs::remove_file(&raw);
    if let Err(reason) = kept {
        // Without that program there is still a plain picture.
        eprintln!("The picture is taken again: {reason}");
        let path = path.to_string_lossy();
        let args: Vec<&str> = args.iter().map(String::as_str).chain([path.as_ref()]).collect();
        run("grim", &args, 15)?;
    }
    Ok(())
}

/// The dots of the screen as they are, in memory. Packing them comes later, after the click of the camera.
pub fn copy_screen(part: &[String]) -> Answer<PathBuf> {
    static LAST: AtomicU32 = AtomicU32::new(0);
    let raw = folder().join(format!("shot-{}.ppm", LAST.fetch_add(1, Ordering::Relaxed)));
    let path = raw.to_string_lossy().into_owned();
    let args: Vec<&str> = ["-t", "ppm"].into_iter().chain(part.iter().map(String::as_str)).chain([path.as_str()]).collect();
    run("grim", &args, 10).inspect_err(|_| drop(fs::remove_file(&raw)))?;
    Ok(raw)
}

/// Puts a picture where apps look when the user pastes. "wl-copy" stays until something else is copied.
fn copy_file(path: &Path) -> Answer<Value> {
    let file = fs::File::open(path).map_err(why)?;
    let copied = Command::new("wl-copy").args(["--type", "image/png"]).stdin(file).stdout(Stdio::null()).stderr(Stdio::null()).status();
    match copied {
        Ok(status) if status.success() => Ok(Value::Null),
        _ => Err("The picture could not be copied".into()),
    }
}

/* ---------- Changing a picture ---------- */

/// Only pictures that lie where this program saves them, now or in older versions, or the copied one.
fn own(path: &str) -> Answer<PathBuf> {
    if path == COPIED {
        return Ok(copied());
    }
    let full = PathBuf::from(crate::files::full_path(path)?);
    let real = full.canonicalize().map_err(why)?;
    let now = save_places::path("screenshots")?;
    let is_own = [now.as_str(), "Desktop", "Documents", "Pictures/Screenshots"].iter().any(|place| existing(place).is_ok_and(|folder| real.parent() == Some(&folder)));
    let is_picture = real.extension().is_some_and(|kind| kind.eq_ignore_ascii_case("png"));
    if is_own && is_picture && real.is_file() { Ok(real) } else { Err("This is not a picture of the screen".into()) }
}

pub fn read(path: &str) -> Answer<Value> {
    let path = own(path)?;
    if fs::metadata(&path).map_err(why)?.len() > LARGEST as u64 {
        return Err("This picture is too large".into());
    }
    Ok(base64(&fs::read(path).map_err(why)?).into())
}

/// What the page sends has to be a picture.
pub fn read_png(text: &str) -> Answer<Vec<u8>> {
    let bytes = decode(text).filter(|bytes| bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() <= LARGEST);
    bytes.ok_or_else(|| "This is not a picture".into())
}

/// Saves a changed picture in the place of the one before, also on the clipboard: what was hidden
/// on it must not be pasted after all.
pub fn save(path: &str, picture: &str) -> Answer<Value> {
    let (path, bytes) = (own(path)?, read_png(picture)?);
    safe::write(&path, &bytes, 0o644).map_err(why)?;
    if path == copied() || is_on_clipboard(&path) { copy_file(&path) } else { Ok(Value::Null) }
}

pub fn copy(picture: &str) -> Answer<Value> {
    fs::write(copied(), read_png(picture)?).map_err(why)?;
    copy_file(&copied())
}

/// Bytes that came as text.
pub fn decode(text: &str) -> Option<Vec<u8>> {
    let mut bytes = Vec::with_capacity(text.len() / 4 * 3);
    let text = text.trim_end_matches('=').as_bytes();
    for part in text.chunks(4) {
        let mut all = 0u32;
        for letter in part {
            all = all << 6 | u32::from(match letter {
                b'A'..=b'Z' => letter - b'A',
                b'a'..=b'z' => letter - b'a' + 26,
                b'0'..=b'9' => letter - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return None,
            });
        }
        match part.len() {
            4 => bytes.extend(&all.to_be_bytes()[1..]),
            3 => bytes.extend(&(all >> 2).to_be_bytes()[2..]),
            2 => bytes.push((all >> 4) as u8),
            _ => return None,
        }
    }
    Some(bytes)
}

/* ---------- Recordings ---------- */

/// While this is set, the screen is being recorded.
static SINCE: Mutex<Option<Instant>> = Mutex::new(None);
static STOP: AtomicBool = AtomicBool::new(false);
static TELL: OnceLock<Box<dyn Fn(Value) + Send + Sync>> = OnceLock::new();
/// The graphics card failed once, so it is not asked again.
static NO_HARDWARE: AtomicBool = AtomicBool::new(false);
/// A recording ends before the disk is full.
const ROOM: u64 = 200 << 20;

/// How many seconds it has been recording, or nothing.
pub fn state() -> Value {
    SINCE.lock().unwrap().map_or(Value::Null, |since| since.elapsed().as_secs().into())
}

pub fn stop() -> Answer<Value> {
    STOP.store(true, Ordering::Relaxed);
    Ok(Value::Null)
}

pub fn free_room(path: &Path) -> u64 {
    let mut about: libc::statvfs = unsafe { std::mem::zeroed() };
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return 0 };
    if unsafe { libc::statvfs(path.as_ptr(), &mut about) } != 0 {
        return u64::MAX;
    }
    about.f_bavail as u64 * about.f_frsize as u64
}

/// The part of the graphics card that packs videos, when there is one with a driver.
fn hardware() -> Option<String> {
    let has = |folder: &str, start: &str, end: &str| {
        let mut names = fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned());
        names.find(|name| name.starts_with(start) && name.ends_with(end))
    };
    if NO_HARDWARE.load(Ordering::Relaxed) {
        return None;
    }
    has("/usr/lib/x86_64-linux-gnu/dri", "", "_drv_video.so")?;
    has("/dev/dri", "renderD", "").map(|name| format!("/dev/dri/{name}"))
}

/// The options of "wf-recorder" for the video. Packing it well costs time that a weak computer does not have.
fn video(device: Option<&str>, cores: usize) -> Vec<String> {
    let (speed, quality, pictures) = if cores > 3 { ("veryfast", "23", "30") } else { ("ultrafast", "27", "20") };
    let list: Vec<&str> = match device {
        Some(device) => vec!["-c", "h264_vaapi", "-d", device, "-F", "scale_vaapi=w=trunc(iw/2)*2:h=trunc(ih/2)*2:format=nv12:out_range=tv:out_color_matrix=bt709", "-r", "30"],
        // An even number of dots in both directions, or many players show nothing.
        None => vec![
            "-c", "libx264", "-x", "yuv420p", "-F", "crop=trunc(iw/2)*2:trunc(ih/2)*2,scale=out_range=tv:out_color_matrix=bt709",
            "-r", pictures,
        ],
    };
    let mut list: Vec<String> = list.into_iter().map(str::to_owned).collect();
    // The colors of television, which every player knows. The file says so, too, or they look pale.
    for color in ["color_range=tv", "colorspace=bt709", "color_primaries=bt709", "color_trc=bt709"] {
        list.extend(["-p".to_owned(), color.to_owned()]);
    }
    if device.is_none() {
        list.extend(["-p".into(), format!("preset={speed}"), "-p".into(), format!("crf={quality}")]);
    }
    list
}

/// The name of the microphone that is in use.
fn microphone() -> Option<String> {
    let about = run("wpctl", &["inspect", "@DEFAULT_AUDIO_SOURCE@"], 3).ok()?;
    let line = about.lines().find_map(|line| line.trim_start_matches([' ', '*']).strip_prefix("node.name = "))?;
    Some(line.trim().trim_matches('"').to_owned()).filter(|name| !name.is_empty())
}

/// Which sound: that of the computer comes without a name, and a microphone has one.
fn sound(with_computer: bool, microphone: Option<&str>) -> Vec<String> {
    match (with_computer, microphone) {
        (true, _) => vec!["--audio-backend=pipewire".into(), "--audio".into()],
        (false, Some(name)) => vec!["--audio-backend=pipewire".into(), format!("--audio={name}")],
        (false, None) => Vec::new(),
    }
}

/// Which sockets of the microphone go into which of the recording. A single one goes into both sides.
fn links(outputs: &str, inputs: &str, microphone: &str) -> Vec<(String, String)> {
    let of = |text: &str, node: &str| -> Vec<String> {
        let start = format!("{node}:");
        text.lines().map(str::trim).filter(|line| line.starts_with(&start)).map(str::to_owned).collect()
    };
    let (from, to) = (of(outputs, microphone), of(inputs, "wf-recorder"));
    let from: Vec<_> = from.into_iter().filter(|name| !name.contains(":monitor_")).collect();
    let side = |name: &String| name.rsplit('_').next().map(str::to_owned);
    to.into_iter().filter_map(|input| {
        let output = from.iter().find(|output| side(output) == side(&input)).or(from.first())?;
        Some((output.clone(), input))
    }).collect()
}

/// The recorder listens to the computer. The microphone is plugged in next to it.
fn plug_in(microphone: &str) {
    for _ in 0..12 {
        std::thread::sleep(Duration::from_millis(250));
        let (outputs, inputs) = (run("pw-link", &["-o"], 3), run("pw-link", &["-i"], 3));
        let list = links(&outputs.unwrap_or_default(), &inputs.unwrap_or_default(), microphone);
        if !list.is_empty() {
            for (from, to) in list {
                let _ = run("pw-link", &[&from, &to], 3);
            }
            return;
        }
    }
    eprintln!("The recording does not hear the microphone");
}

fn film(part: &[String], video: &[String], sound: &[String], path: &Path) -> Answer<Child> {
    let mut child = Command::new("wf-recorder")
        .args(part)
        .args(video)
        .args(sound)
        .arg("-f")
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .spawn()
        .map_err(|error| format!("The screen cannot be recorded: {error}"))?;
    // What it cannot do shows at once.
    let end = Instant::now() + Duration::from_millis(1200);
    while Instant::now() < end {
        if child.try_wait().map_err(why)?.is_some() {
            let _ = fs::remove_file(path);
            return Err("The screen cannot be recorded on this computer".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(child)
}

/// `tell` hears when a recording is over, and where it is.
pub fn listen(tell: impl Fn(Value) + Send + Sync + 'static) {
    let _ = TELL.set(Box::new(tell));
}

/// Starts to record "screen" or "area".
pub fn record(wish: &Value) -> Answer<Value> {
    if is_locked() {
        return Err("The screen is locked".into());
    }
    {
        let mut since = SINCE.lock().unwrap();
        if since.is_some() {
            return Err("The screen is already being recorded".into());
        }
        *since = Some(Instant::now());
    }
    STOP.store(false, Ordering::Relaxed);
    let started = start(wish);
    let (child, path, part) = match started {
        Ok(parts) => parts,
        Err(reason) => {
            *SINCE.lock().unwrap() = None;
            overlay::send_if_running(&json!({ "do": "unstage" }));
            return Err(reason);
        }
    };
    *SINCE.lock().unwrap() = Some(Instant::now());
    let card = wish["card"].clone();
    std::thread::spawn(move || {
        let news = finish(child, &path, &part, card);
        *SINCE.lock().unwrap() = None;
        if let Some(tell) = TELL.get() {
            tell(news);
        }
    });
    Ok(Value::Null)
}

fn start(wish: &Value) -> Answer<(Child, PathBuf, Vec<String>)> {
    clear_screen();
    let path = new_file("recordings", "Screen Recording", "mp4")?;
    if free_room(path.parent().unwrap_or(&path)) < 2 * ROOM {
        return Err("There is not enough free space on the disk".into());
    }
    let part = part(wish, wish["display"].as_str().unwrap_or_default())?;
    let microphone = if wish["microphone"] == true { microphone() } else { None };
    let sound = sound(wish["computer"] == true, microphone.as_deref());
    let cores = std::thread::available_parallelism().map_or(2, usize::from);
    if wish["what"] == "area" {
        // The user sees which part it is. The line lies outside of it.
        let _ = overlay::send(&json!({ "do": "stage", "mode": "frame", "area": wish["area"] }), &[]);
    }
    let device = hardware();
    let mut child = film(&part, &video(device.as_deref(), cores), &sound, &path);
    if child.is_err() && device.is_some() {
        NO_HARDWARE.store(true, Ordering::Relaxed);
        child = film(&part, &video(None, cores), &sound, &path);
    }
    let child = child?;
    if let Some(microphone) = microphone.filter(|_| wish["computer"] == true) {
        std::thread::spawn(move || plug_in(&microphone));
    }
    Ok((child, path, part))
}

/// Waits for the end of a recording, and ends it when the user wants, when the screen is locked
/// and before the disk is full. Returns the news for the page.
fn finish(mut child: Child, path: &Path, part: &[String], mut card: Value) -> Value {
    let mut reason = None;
    let mut last = None;
    for round in 0u64.. {
        if !matches!(child.try_wait(), Ok(None)) {
            reason = Some("The recording ended unexpectedly");
            break;
        }
        if STOP.load(Ordering::Relaxed) || is_locked() {
            break;
        }
        if round % 20 == 0 && free_room(path) < ROOM {
            reason = Some("The recording ended, because the disk is almost full");
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if !is_locked() && card.is_object() {
        last = copy_screen(part).ok();
    }
    unsafe { libc::kill(child.id() as i32, libc::SIGINT) };
    let end = Instant::now() + Duration::from_secs(12);
    let mut is_good = false;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                is_good = status.success() || status.signal().is_none();
                break;
            }
            Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
    }
    overlay::send_if_running(&json!({ "do": "unstage" }));
    let is_there = is_good && fs::metadata(path).is_ok_and(|about| about.len() > 1000);
    if !is_there {
        let _ = fs::remove_file(path);
    }
    if let Some(raw) = last {
        if is_there {
            card["file"] = path.to_string_lossy().into();
            card["play"] = true.into();
            let _ = overlay::ask(json!({ "do": "picture", "raw": raw.to_string_lossy(), "card": card }), Duration::from_secs(5));
        }
        let _ = fs::remove_file(raw);
    }
    json!({
        "path": if is_there { short(path) } else { Value::Null },
        "error": if is_there { reason } else { Some("The recording could not be saved") },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_of_the_screen_are_checked() {
        assert_eq!(geometry(&json!([10, -20.7, 300, 200])).as_deref(), Some("10,-20 300x200"));
        for bad in [json!([0, 0, 0, 5]), json!([0, 0, 5]), json!("0,0 5x5"), json!([0, 0, 1e9, 5]), json!([0, 0, "5; x", 5]), Value::Null] {
            assert_eq!(geometry(&bad), None, "{bad}");
        }
        assert_eq!(part(&json!({ "what": "screen" }), "HDMI-A-1").unwrap(), ["-o", "HDMI-A-1"]);
        assert!(part(&json!({ "what": "screen" }), "x --help").unwrap().is_empty());
        assert!(part(&json!({ "what": "area" }), "HDMI-A-1").is_err());
    }

    #[test]
    fn a_window_of_the_shell_is_found_on_its_display() {
        let wish = |own: bool| json!({ "what": "area", "area": [10, 40, 300, 200], "own": own });
        assert_eq!(part(&on_desktop(&wish(true), 1280), "").unwrap(), ["-g", "1290,40 300x200"]);
        assert_eq!(part(&on_desktop(&wish(false), 1280), "").unwrap(), ["-g", "10,40 300x200"]);
        assert_eq!(on_desktop(&json!({ "what": "screen", "own": true }), 1280), json!({ "what": "screen", "own": true }));
    }

    #[test]
    fn text_becomes_bytes_again() {
        for bytes in [&b""[..], b"a", b"ab", b"abc", &[0, 255, 7, 9]] {
            let text = base64(bytes);
            assert_eq!(decode(text.as_str()).unwrap(), bytes);
        }
        assert!(decode("ab c").is_none() && decode("abcde").is_none());
        assert!(read_png("aGVsbG8=").is_err());
    }

    #[test]
    fn the_microphone_goes_into_both_sides() {
        let inputs = "alsa_output.pci:playback_FL\nwf-recorder:input_FL\nwf-recorder:input_FR\n";
        let mono = links("alsa_input.usb:capture_MONO\nalsa_output.pci:monitor_FL\n", inputs, "alsa_input.usb");
        assert_eq!(mono.len(), 2);
        assert!(mono.iter().all(|(from, _)| from == "alsa_input.usb:capture_MONO"));
        let two = links("mic:capture_FL\nmic:capture_FR\n", inputs, "mic");
        assert_eq!(two[1], ("mic:capture_FR".to_owned(), "wf-recorder:input_FR".to_owned()));
        assert!(links("", inputs, "mic").is_empty());
    }

    #[test]
    fn weak_computers_get_less_work() {
        let weak = video(None, 2);
        assert!(weak.contains(&"preset=ultrafast".to_owned()) && weak.contains(&"20".to_owned()));
        assert!(video(None, 8).contains(&"preset=veryfast".to_owned()));
        assert!(weak.contains(&"color_range=tv".to_owned()), "players know the colors");
        assert!(video(Some("/dev/dri/renderD128"), 2).contains(&"h264_vaapi".to_owned()));
        assert!(sound(false, None).is_empty());
        assert_eq!(sound(false, Some("mic"))[1], "--audio=mic");
    }
}
