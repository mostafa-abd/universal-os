//! Looks at the screen for the page: a picture of it for the color picker, the ruler and QR codes,
//! and the text in a part of it. The text is read by Tesseract, on this computer alone. It is not in
//! the image. When the user wants it for the first time, it comes from Debian into the home folder,
//! with the parts it needs, and apt checks the signature. It runs in a room without network.

use crate::archives::room::{run, Input, Output, Room};
use crate::capture::{copy_screen, geometry, read_png};
use crate::files::{base64, home, why};
use crate::run::{run as ask, Answer};
use serde_json::{json, Value};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

const WANTED: [&str; 2] = ["tesseract-ocr", "tesseract-ocr-ara"];
/// Only for turned pages, and larger than all the rest.
const UNUSED: &str = "tesseract-ocr-osd";
const LANGUAGES: [&str; 2] = ["eng", "ara"];
const LOADER: &str = "/lib64/ld-linux-x86-64.so.2";
const LIBRARIES: &str = "usr/lib/x86_64-linux-gnu";
/// Letters on a screen are small, so the picture is made larger, up to so many points.
const MOST_POINTS: f64 = 8e6;

const SOURCE: &str = "Types: deb\nURIs: https://deb.debian.org/debian\nSuites: trixie\nComponents: main\nArchitectures: amd64\n\
    Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg\n";

static BUSY: Mutex<()> = Mutex::new(());

fn folder() -> PathBuf {
    home().join(".local/share/universal-os/screen-text")
}

/// Whether text can be read already.
pub fn state() -> Value {
    folder().join("tesseract").is_file().into()
}

/* ---------- Pictures ---------- */

/// A picture of the display with the desktop, or of a part of the screen, for the page alone. Nothing is saved.
pub fn still(wish: &Value) -> Answer<Value> {
    let args: Vec<String> = match (geometry(&wish["area"]), crate::session::main_display()) {
        (Some(area), _) => vec!["-g".into(), area],
        (None, Some(display)) => vec!["-o".into(), display],
        _ => Vec::new(),
    };
    let place = std::env::var("XDG_RUNTIME_DIR").map_or_else(|_| home().join(".cache"), PathBuf::from).join("universal-os-still.png");
    let path = place.to_string_lossy().into_owned();
    let args: Vec<&str> = ["-l", "1"].into_iter().chain(args.iter().map(String::as_str)).chain([path.as_str()]).collect();
    let picture = ask("grim", &args, 10).and_then(|_| fs::read(&place).map_err(why));
    let _ = fs::remove_file(&place);
    Ok(base64(&picture?).into())
}

fn enlarge(width: f64, height: f64) -> f64 {
    (MOST_POINTS / (width * height).max(1.0)).sqrt().clamp(1.0, 3.0)
}

/// A picture that the page took before the program was there, as a file for it.
fn kept(picture: &str) -> Answer<PathBuf> {
    let bytes = read_png(picture)?;
    let place = std::env::var("XDG_RUNTIME_DIR").map_or_else(|_| home().join(".cache"), PathBuf::from).join("universal-os-words.png");
    fs::write(&place, bytes).map_err(why)?;
    Ok(place)
}

/// The text in a part of the screen, or in a `picture` of it from before. `arabic` is for people who
/// also write Arabic.
pub fn read(wish: &Value) -> Answer<Value> {
    let folder = folder();
    if !folder.join("tesseract").is_file() {
        return Err("The program that reads text is not installed yet".into());
    }
    let picture = if let Some(picture) = wish["picture"].as_str() {
        kept(picture)?
    } else {
        let area = geometry(&wish["area"]).ok_or("This is not a part of the screen")?;
        let side = |at: usize| wish["area"][at].as_f64().unwrap_or(1.0);
        let scale = format!("{:.2}", enlarge(side(2), side(3)));
        copy_screen(&["-g".into(), area, "-s".into(), scale])?
    };
    let file = fs::File::open(&picture).map_err(why);
    let _ = fs::remove_file(&picture);
    let languages = if wish["arabic"] == true { "ara+eng" } else { "eng" };
    let command = Room::new().show(&folder, "/words").command(
        LOADER,
        ["--library-path", "/words/lib", "/words/tesseract", "--tessdata-dir", "/words/data", "-l", languages, "stdin", "stdout"],
    );
    let done = run(Input::File(file?), vec![command], Output::Text, &Arc::default(), &|_| ())?;
    if done.errors.contains("loading shared libraries") {
        // The system has moved on, and the parts do not fit any more. They come again when wanted.
        let _ = fs::remove_file(folder.join("tesseract"));
        return Err("The program that reads text is too old for this system. Try again to download the new one".into());
    }
    if !done.is_good() {
        return Err("The text could not be read".into());
    }
    Ok(tidy(&String::from_utf8_lossy(&done.text)).into())
}

/// Without empty lines at the ends, and with one at most between two parts.
fn tidy(text: &str) -> String {
    // The marks that Tesseract puts around Arabic would be in the way after pasting.
    let is_empty = |letter: char| letter.is_whitespace() || ('\u{200e}'..='\u{200f}').contains(&letter) || ('\u{202a}'..='\u{202e}').contains(&letter);
    let mut lines: Vec<&str> = Vec::new();
    for line in text.split(['\n', '\u{c}']).map(|line| line.trim_matches(is_empty)) {
        if !line.is_empty() || lines.last().is_some_and(|last| !last.is_empty()) {
            lines.push(line);
        }
    }
    lines.join("\n").trim().to_owned()
}

/* ---------- Getting the program ---------- */

pub fn get(tell: impl Fn(Value)) -> Answer<Value> {
    let _one = BUSY.try_lock().map_err(|_| "It is already being downloaded")?;
    if state() == true {
        return Ok(Value::Null);
    }
    let work = home().join(".cache/universal-os/screen-text");
    let _ = fs::remove_dir_all(&work);
    let done = fetch(&work, &|percent: u8| tell(json!({ "id": "screen-text", "percent": percent })));
    let _ = fs::remove_dir_all(&work);
    done.map(|()| Value::Null)
}

/// Names of packages that apt would have to add, from what it says it would do.
fn missing(plan: &str) -> Vec<String> {
    let name = |line: &str| line.strip_prefix("Inst ")?.split(' ').next().map(str::to_owned);
    let is_good = |name: &String| *name != UNUSED && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"+-.".contains(&byte));
    plan.lines().filter_map(name).filter(is_good).collect()
}

fn fetch(work: &Path, tell: &dyn Fn(u8)) -> Answer<()> {
    for name in ["lists/partial", "archives/partial", "out"] {
        fs::create_dir_all(work.join(name)).map_err(why)?;
    }
    let source = work.join("debian.sources");
    fs::write(&source, SOURCE).map_err(why)?;
    let option = |name: &str, path: &Path| [OsString::from("-o"), format!("{name}={}", path.display()).into()];
    // apt keeps everything in this folder, so it needs no rights and changes nothing of the system.
    let options: Vec<OsString> = [
        option("Dir::Etc::SourceList", &source), option("Dir::Etc::SourceParts", Path::new("/dev/null")),
        option("Dir::State", work), option("Dir::State::status", Path::new("/var/lib/dpkg/status")), option("Dir::Cache", work),
        ["-o".into(), "Acquire::Languages=none".into()], ["-o".into(), "Acquire::Retries=2".into()],
        ["-o".into(), "Acquire::IndexTargets::deb::Contents-deb::DefaultEnabled=false".into()], ["-o".into(), "APT::Sandbox::User=".into()],
    ].concat();
    let apt = |args: &[&str]| -> Answer<String> {
        let mut command = Command::new("apt-get");
        command.args(&options).args(args).env("LC_ALL", "C.UTF-8").current_dir(work);
        let done = run(Input::Nothing, vec![command], Output::Text, &Arc::default(), &|_| ())?;
        let lost = ["Could not resolve", "Could not connect", "Failed to fetch", "Temporary failure"];
        match () {
            _ if lost.iter().any(|words| done.errors.contains(words)) => Err("It could not be downloaded. Check the internet connection".into()),
            _ if !done.is_good() => Err(done.errors.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("It could not be downloaded").to_owned()),
            _ => Ok(String::from_utf8_lossy(&done.text).into_owned()),
        }
    };
    tell(5);
    apt(&["update"])?;
    tell(50);
    let plan = apt(&[&["-s", "--no-install-recommends", "install"][..], &WANTED[..]].concat())?;
    let names = missing(&plan);
    apt(&[&["download"][..], &names.iter().map(String::as_str).collect::<Vec<_>>()[..]].concat())?;
    tell(80);
    let out = work.join("out");
    let packages = fs::read_dir(work).map_err(why)?.flatten().map(|entry| entry.path()).filter(|path| path.extension().is_some_and(|end| end == "deb"));
    for package in packages {
        let commands = vec![
            Room::new().command("/usr/bin/bsdtar", ["-xOf", "-", "--", "data.tar*"]),
            Room::new().open(&out, "/out").command("/usr/bin/bsdtar", ["-xf", "-", "-C", "/out"]),
        ];
        let file = fs::File::open(package).map_err(why)?;
        if !run(Input::File(file), commands, Output::Text, &Arc::default(), &|_| ())?.is_good() {
            return Err("The downloaded file is not as expected".into());
        }
    }
    let new = work.join("new");
    arrange(&out, &new).map_err(|_| "The downloaded file is not as expected")?;
    tell(95);
    let place = folder();
    let _ = fs::remove_dir_all(&place);
    fs::create_dir_all(place.parent().unwrap_or(&place)).map_err(why)?;
    fs::rename(new, place).map_err(why)
}

/// Keeps only the program, its libraries, two languages, and the terms they may be used under.
fn arrange(out: &Path, new: &Path) -> std::io::Result<()> {
    for name in ["lib", "data", "about"] {
        fs::create_dir_all(new.join(name))?;
    }
    fs::rename(out.join("usr/bin/tesseract"), new.join("tesseract"))?;
    if let Ok(entries) = fs::read_dir(out.join(LIBRARIES)) {
        for entry in entries.flatten().filter(|entry| entry.file_name().to_string_lossy().contains(".so")) {
            fs::rename(entry.path(), new.join("lib").join(entry.file_name()))?;
        }
    }
    let shelves = fs::read_dir(out.join("usr/share/tesseract-ocr"))?.flatten().map(|entry| entry.path().join("tessdata"));
    for shelf in shelves.filter(|shelf| shelf.is_dir()) {
        for language in LANGUAGES.map(|name| format!("{name}.traineddata")) {
            fs::rename(shelf.join(&language), new.join("data").join(&language))?;
        }
    }
    for entry in fs::read_dir(out.join("usr/share/doc"))?.flatten() {
        let _ = fs::copy(entry.path().join("copyright"), new.join("about").join(entry.file_name()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_is_missing_is_fetched() {
        let plan = "Reading package lists...\nInst libleptonica6 (1.84.1-4 Debian:13 [amd64])\nInst tesseract-ocr-osd (1:4.1.0-2 [all])\n\
            Inst tesseract-ocr (5.5.0-1+b1 [amd64])\nInst bad;name (1)\nConf tesseract-ocr (5.5.0)\n";
        assert_eq!(missing(plan), ["libleptonica6", "tesseract-ocr"]);
    }

    #[test]
    fn small_parts_are_made_larger() {
        assert_eq!(enlarge(400.0, 200.0), 3.0);
        assert_eq!(enlarge(3840.0, 2160.0), 1.0);
        assert!((1.9..2.0).contains(&enlarge(1920.0, 1080.0)));
    }

    #[test]
    fn text_is_tidied() {
        assert_eq!(tidy("\n Hello world \n\n\n\nنص\u{200f}\n\u{c}"), "Hello world\n\nنص");
        assert_eq!(tidy("\u{c}"), "");
    }

    #[test]
    fn only_the_needed_parts_stay() {
        let work = std::env::temp_dir().join(format!("universal-os-words-{}", std::process::id()));
        let _ = fs::remove_dir_all(&work);
        let (out, new) = (work.join("out"), work.join("new"));
        for file in [
            "usr/bin/tesseract", "usr/lib/x86_64-linux-gnu/libtesseract.so.5", "usr/share/tesseract-ocr/5/tessdata/eng.traineddata",
            "usr/share/tesseract-ocr/5/tessdata/ara.traineddata", "usr/share/doc/tesseract-ocr/copyright", "usr/share/man/man1/tesseract.1",
        ] {
            fs::create_dir_all(out.join(file).parent().unwrap()).unwrap();
            fs::write(out.join(file), "x").unwrap();
        }
        arrange(&out, &new).unwrap();
        for file in ["tesseract", "lib/libtesseract.so.5", "data/eng.traineddata", "data/ara.traineddata", "about/tesseract-ocr"] {
            assert!(new.join(file).is_file(), "{file}");
        }
        fs::remove_dir_all(&work).unwrap();
    }
}
