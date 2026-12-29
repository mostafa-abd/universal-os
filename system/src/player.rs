//! The player of the system. mpv does the work, and the scripts in /usr/share/universal-os/player draw
//! its window. The same program plays songs for the Music app, then without a window.
//!
//! It listens on a socket that only the user can reach. What the page may ask of it is fixed here:
//! files of the user, one of the named actions, a time and a volume.

use crate::files::{full_path, home};
use crate::run::{start, Answer};
use crate::session;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

const FOLDER: &str = "/usr/share/universal-os/player";
/// Lets other programs see what plays and stop it, as desktops of Linux do.
const MPRIS: &str = "/usr/lib/mpv-mpris/mpris.so";
/// The key that the player "presses" when it starts, so nobody has to look for it again and again.
pub const HELLO: &str = "player-started";

/// What the page calls each file of the list that it asked for.
static NAMES: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
static STATE: Mutex<Value> = Mutex::new(Value::Null);
static STARTED: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());

fn socket() -> PathBuf {
    session::folder().join("player.sock")
}

/// How mpv is started. `window` is wrong for songs of the Music app.
fn arguments(graphics: Option<&str>, home: &Path, socket: &Path, window: bool) -> Vec<String> {
    let mut args = vec![
        "--no-config".to_owned(),
        format!("--include={FOLDER}/player.conf"),
        format!("--osd-fonts-dir={FOLDER}/fonts"),
        format!("--script={FOLDER}"),
        format!("--script-opts=ytdl_hook-ytdl_path={}/.local/share/universal-os/player/yt-dlp", home.display()),
        "--ytdl-raw-options=js-runtimes=quickjs".to_owned(),
        format!("--input-ipc-server={}", socket.display()),
        format!("--force-window={}", if window { "yes" } else { "no" }),
    ];
    if Path::new(MPRIS).exists() {
        args.push(format!("--script={MPRIS}"));
    }
    // Where the processor draws everything, mpv hands its pictures over without going through OpenGL.
    if graphics == Some("software") {
        args.push("--vo=wlshm".into());
    } else {
        args.extend(["--profile=fast", "--vo=gpu,wlshm", "--gpu-api=opengl"].map(str::to_owned));
    }
    args
}

/// "file:///home/me/A%20Film.mkv" becomes a path. Addresses of the network stay.
pub fn place(text: &str) -> Option<String> {
    if let Some(rest) = text.strip_prefix("file://") {
        let path = &rest[rest.find('/')?..];
        let mut bytes = Vec::new();
        let mut letters = path.bytes();
        while let Some(letter) = letters.next() {
            if letter != b'%' {
                bytes.push(letter);
                continue;
            }
            let digits = [letters.next()?, letters.next()?];
            bytes.push(u8::from_str_radix(std::str::from_utf8(&digits).ok()?, 16).ok()?);
        }
        return String::from_utf8(bytes).ok();
    }
    if let Some((kind, _)) = text.split_once("://") {
        let known = ["http", "https", "rtsp", "rtsps", "rtmp", "rtmps", "mms", "mmsh", "udp", "rtp", "srt", "ftp", "smb", "dvd", "dvdnav", "bd", "cdda"];
        return known.contains(&kind).then(|| text.to_owned());
    }
    // The player has a folder of its own, so a short name would be looked for in the wrong place.
    std::path::absolute(text).ok()?.into_os_string().into_string().ok()
}

fn send(command: &Value) -> Answer<()> {
    let mut stream = UnixStream::connect(socket()).map_err(|_| "The player is not open".to_owned())?;
    stream.write_all(format!("{command}\n").as_bytes()).map_err(|error| error.to_string())
}

fn ask(words: &[&str]) -> Answer<()> {
    let mut command = vec!["script-message-to", "player"];
    command.extend(words);
    send(&json!({ "command": command }))
}

/// The picture theme of System Settings, for a player that is open. Others read it when they start.
pub fn change_theme(text: &str) {
    if is_open() {
        let _ = ask(&["theme", text]);
    }
}

fn is_open() -> bool {
    UnixStream::connect(socket()).is_ok()
}

/// Starts mpv and waits until it listens.
fn wake(window: bool) -> Answer<()> {
    let args = arguments(std::env::var("UNIVERSAL_OS_GRAPHICS").ok().as_deref(), &home(), &socket(), window);
    let _ = std::fs::remove_file(socket());
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let started = Instant::now();
    std::thread::scope(|scope| {
        // `start` watches the first moments for a player that ends at once.
        let program = scope.spawn(|| start("mpv", &args));
        while !is_open() {
            if program.is_finished() && started.elapsed() > Duration::from_secs(10) {
                return Err("The player did not start".to_owned());
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        // The socket is there before the script has read its messages.
        std::thread::sleep(Duration::from_millis(250));
        Ok(())
    })?;
    let _ = session::send_key(HELLO);
    Ok(())
}

/// `more` is what only some of the requests say.
fn open(paths: &[String], at: Option<u64>, window: bool, more: Value) -> Answer<()> {
    if !is_open() {
        // With a film the window comes when its size is known.
        wake(window && paths.is_empty())?;
    }
    if paths.is_empty() {
        return ask(&["show"]);
    }
    let mut wish = json!({ "paths": paths, "at": at, "window": window });
    for (name, value) in more.as_object().into_iter().flatten() {
        wish[name] = value.clone();
    }
    ask(&["open", &wish.to_string()])
}

/// "bridge --play <files or addresses>", for other programs and for a double click.
pub fn main(texts: &[String]) -> Answer<()> {
    let places: Vec<String> = texts.iter().filter_map(|text| place(text)).collect();
    if places.is_empty() && !texts.is_empty() {
        return Err("This cannot be played".into());
    }
    // This is a program of its own, and mpv may sleep. See rest/.
    let _ = session::send_key("wake-player");
    open(&places, None, true, Value::Null)
}

/// Opens the window, empty or with what plays now.
pub fn show() -> Answer<Value> {
    open(&[], None, true, Value::Null).map(|()| Value::Null)
}

/// Files of the user with the names that the page has for them, and the place of the one at `at`.
fn files_of(list: &Value, at: u64) -> Answer<(Vec<(String, String)>, usize)> {
    let names: Vec<&str> = list.as_array().into_iter().flatten().filter_map(Value::as_str).take(2000).collect();
    let mut places = Vec::new();
    let mut first = 0;
    for (number, name) in names.iter().enumerate() {
        // One song that is gone does not stop the others.
        match full_path(name) {
            Ok(path) => {
                if number as u64 <= at {
                    first = places.len();
                }
                places.push((path, (*name).to_owned()));
            }
            Err(reason) if names.len() == 1 => return Err(reason),
            Err(_) => {}
        }
    }
    if places.is_empty() { Err("There is nothing to play".into()) } else { Ok((places, first)) }
}

/// Plays files of the user. `at` is the first one to play, beginning with 0. `more` can
/// say { shuffle: whether the others are mixed, repeat: "off", "all" or "one" }.
pub fn queue(list: &Value, at: u64, window: bool, more: &Value) -> Answer<Value> {
    let (places, first) = files_of(list, at)?;
    let paths: Vec<String> = places.iter().map(|(path, _)| path.clone()).collect();
    *NAMES.lock().unwrap() = places;
    open(&paths, Some(first as u64 + 1), window, json!({ "shuffle": more["shuffle"].as_bool(), "repeat": repeat_of(more["repeat"].as_str()) }))?;
    Ok(Value::Null)
}

/// Puts files into the list that plays: right after the one of now, or at the end.
pub fn add(list: &Value, next: bool) -> Answer<Value> {
    if !has_something() {
        return queue(list, 0, false, &Value::Null);
    }
    let (places, _) = files_of(list, 0)?;
    let paths: Vec<String> = places.iter().map(|(path, _)| path.clone()).collect();
    let mut names = NAMES.lock().unwrap();
    names.retain(|(path, _)| !paths.contains(path));
    names.extend(places);
    drop(names);
    ask(&["open", &json!({ "paths": paths, "add": true, "next": next }).to_string()]).map(|()| Value::Null)
}

fn repeat_of(how: Option<&str>) -> Option<&'static str> {
    ["off", "all", "one"].into_iter().find(|known| Some(*known) == how)
}

pub fn repeat(how: &str) -> Answer<Value> {
    let how = repeat_of(Some(how)).ok_or("The player does not support this")?;
    ask(&["repeat", how]).map(|()| Value::Null)
}

/// Changes the list that plays: "play", "move" or "remove". The places begin with 0.
pub fn change_list(what: &str, from: u64, to: u64) -> Answer<Value> {
    if !["play", "move", "remove"].contains(&what) {
        return Err("The player does not support this".into());
    }
    ask(&["list", what, &from.to_string(), &to.to_string()]).map(|()| Value::Null)
}

/// One of the actions of the player, such as "play-pause". The player knows their names.
pub fn act(id: &str) -> Answer<Value> {
    if id.is_empty() || id.len() > 40 || !id.bytes().all(|letter| letter.is_ascii_lowercase() || letter.is_ascii_digit() || letter == b'-') {
        return Err("The player does not support this".into());
    }
    ask(&["run", id]).map(|()| Value::Null)
}

pub fn seek(seconds: f64) -> Answer<Value> {
    if !seconds.is_finite() || seconds < 0.0 {
        return Err("This is not a valid time".into());
    }
    ask(&["seek", &format!("{seconds:.2}")]).map(|()| Value::Null)
}

pub fn volume(percent: u64) -> Answer<Value> {
    ask(&["volume", &percent.min(200).to_string()]).map(|()| Value::Null)
}

/// An open player has its list of recent files in memory and would write it down again. Without a
/// folder it forgets all of them.
pub fn forget_below(folder: Option<&Path>) {
    let _ = ask(&["forget", folder.and_then(Path::to_str).unwrap_or_default()]);
}

pub fn state() -> Value {
    STATE.lock().unwrap().clone()
}

/// Whether something is open in it, so keys and the Control Center belong to it.
pub fn has_something() -> bool {
    STATE.lock().unwrap()["open"] == true
}

/// How the page calls this file.
fn name_of(path: &str, names: &[(String, String)], home: &Path) -> Value {
    if let Some((_, name)) = names.iter().find(|(full, _)| full == path) {
        return name.clone().into();
    }
    Path::new(path).strip_prefix(home).ok().and_then(Path::to_str).map_or(Value::Null, Value::from)
}

/// What the page gets to know. The full paths stay here.
fn view(data: &Value, names: &[(String, String)], home: &Path) -> Value {
    if data["open"] != true {
        return json!({ "open": false, "window": data["window"] == true });
    }
    let name = |path: &Value| name_of(path.as_str().unwrap_or_default(), names, home);
    let list: Vec<Value> = data["list"].as_array().into_iter().flatten().map(&name).collect();
    let mut view = data.clone();
    view["name"] = name(&data["path"]);
    view["list"] = list.into();
    view.as_object_mut().map(|view| view.remove("path"));
    view
}

/// Tells about each change, for as long as the player runs, and waits for the next one after that.
pub fn listen(tell: impl Fn(Value)) {
    loop {
        if let Ok(mut stream) = UnixStream::connect(socket()) {
            let asked = json!({ "command": ["observe_property", 1, "user-data/player"] });
            if stream.write_all(format!("{asked}\n").as_bytes()).is_ok() {
                for line in BufReader::new(stream).lines().map_while(Result::ok) {
                    let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
                    if event["event"] == "property-change" && event["data"].is_object() {
                        let new = view(&event["data"], &NAMES.lock().unwrap(), &home());
                        STATE.lock().unwrap().clone_from(&new);
                        tell(new);
                    }
                }
            }
            *STATE.lock().unwrap() = Value::Null;
            tell(json!({ "open": false, "window": false }));
        }
        let (started, bell) = &STARTED;
        let mut started = bell.wait_while(started.lock().unwrap(), |started| !*started).unwrap();
        *started = false;
    }
}

/// The player said that it is there.
pub fn hello() {
    let (started, bell) = &STARTED;
    *started.lock().unwrap() = true;
    bell.notify_all();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_and_addresses_are_told_apart() {
        assert_eq!(place("file:///home/me/A%20Film%20%D8%A7.mkv").as_deref(), Some("/home/me/A Film ا.mkv"));
        assert_eq!(place("file://computer/home/me/a.mp3").as_deref(), Some("/home/me/a.mp3"));
        assert_eq!(place("/home/me/100%.mp3").as_deref(), Some("/home/me/100%.mp3"));
        assert_eq!(place("https://example.org/a.m3u8?x=1").as_deref(), Some("https://example.org/a.m3u8?x=1"));
        assert!(place("film.mkv").is_some_and(|path| path.starts_with('/') && path.ends_with("/film.mkv")));
        // Kinds of addresses that start programs or read anything are not among them.
        for bad in ["lavfi://x", "edl://x", "memory://x", "fd://3", "file://%", "file:///%zz"] {
            assert_eq!(place(bad), None, "{bad}");
        }
        // An option of mpv becomes a file with that name.
        assert!(place("--script=/tmp/x").is_some_and(|path| path.starts_with('/')));
    }

    #[test]
    fn the_processor_draws_without_opengl() {
        let args = |graphics| arguments(graphics, Path::new("/home/me"), Path::new("/run/x"), false);
        assert!(args(Some("software")).contains(&"--vo=wlshm".to_owned()));
        assert!(args(Some("hardware")).contains(&"--vo=gpu,wlshm".to_owned()));
        assert!(args(None).contains(&"--force-window=no".to_owned()));
        assert_eq!(args(None)[0], "--no-config");
    }

    #[test]
    fn only_names_of_actions_are_passed_on() {
        for bad in ["", "Play", "play pause", "quit;x", "../x", "a\nb"] {
            assert_eq!(act(bad).unwrap_err(), "The player does not support this", "{bad}");
        }
        assert!(repeat("two").is_err() && change_list("clear", 0, 0).is_err());
        assert!(seek(f64::NAN).is_err() && seek(-1.0).is_err());
    }

    #[test]
    fn the_page_gets_its_own_names_and_no_full_paths() {
        let names = [("/mnt/x/a.mp3".to_owned(), "/disk:1/a.mp3".to_owned())];
        let data = json!({ "open": true, "path": "/mnt/x/a.mp3", "title": "A", "list": ["/mnt/x/a.mp3", "/home/me/Music/b.mp3", "/etc/c.mp3"] });
        let view = view(&data, &names, Path::new("/home/me"));
        assert_eq!(view["name"], "/disk:1/a.mp3");
        assert_eq!(view["list"], json!(["/disk:1/a.mp3", "Music/b.mp3", null]));
        assert!(view.get("path").is_none());
        assert_eq!(super::view(&json!({ "open": false, "path": "/x" }), &names, Path::new("/")), json!({ "open": false, "window": false }));
    }
}
