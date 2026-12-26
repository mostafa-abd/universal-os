//! Scanners. Those of the last ten years need no driver: escl.rs speaks the language that all of
//! them know, over Wi-Fi and, with "ipp-usb", over a cable. Older ones need the drivers of SANE,
//! which Settings can add, see sane.rs.
//!
//! scan.list    { scanners: [{ id, name, sources: [{ id, name, pages }], modes: [{ id, name }],
//!              resolutions, width, height }], older }      looks for them, which takes some seconds
//! scan.start   id, { source, mode, resolution, format, folder, name, x, y, width, height }
//!              Everything can be left out. "mode" is color, gray or lines, "format" is jpeg, png or
//!              pdf, and lengths are in millimeters. Tells "scan" events { page, percent }, where
//!              "percent" can be null, and answers { files: [paths] }.
//! scan.stop    ends it. Pages that are complete are kept.

mod escl;
mod sane;

use crate::files;
use crate::run::{run, Answer};
use crate::safe;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::{env, fs};

const FOLDER: &str = "Documents/Scans";
/// A stack of paper can be long, but not endless.
const MOST_PAGES: usize = 500;

/// What the last search found. Only these can be used.
static FOUND: Mutex<Vec<Scanner>> = Mutex::new(Vec::new());
static BUSY: AtomicBool = AtomicBool::new(false);
static STOPPED: AtomicBool = AtomicBool::new(false);

/// A place for paper: the glass, or a feeder that takes many pages.
#[derive(Clone, Debug, PartialEq)]
struct Source {
    id: String,
    name: String,
    pages: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
struct Scanner {
    /// "escl http://192.168.1.9:80/eSCL" or "sane genesys:libusb:001:004".
    id: String,
    name: String,
    sources: Vec<Source>,
    /// Of "color", "gray" and "lines".
    modes: Vec<String>,
    resolutions: Vec<u64>,
    /// The size of the glass in millimeters.
    size: (f64, f64),
}

/// What to scan. All of it is something that the scanner has.
#[derive(Clone, Debug, PartialEq)]
struct Wish {
    source: Option<Source>,
    mode: Option<String>,
    resolution: Option<u64>,
    /// From the left, from the top, how wide and how high.
    area: (f64, f64, f64, f64),
    format: &'static str,
}

fn mode_name(word: &str) -> &'static str {
    match word {
        "color" => "Color",
        "gray" => "Gray",
        _ => "Black and white",
    }
}

impl Scanner {
    fn view(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "resolutions": self.resolutions, "width": self.size.0.round(), "height": self.size.1.round(),
            "sources": self.sources.iter().map(|source| json!({ "id": source.id, "name": source.name, "pages": source.pages })).collect::<Vec<_>>(),
            "modes": self.modes.iter().map(|mode| json!({ "id": mode, "name": mode_name(mode) })).collect::<Vec<_>>(),
        })
    }

    fn wish(&self, options: &Value) -> Answer<Wish> {
        let source = match options["source"].as_str() {
            Some(id) => Some(self.sources.iter().find(|source| source.id == id).ok_or("This scanner does not have this paper source")?),
            None => self.sources.iter().find(|source| !source.pages).or(self.sources.first()),
        };
        let wanted = options["mode"].as_str().unwrap_or("color");
        let mode = self.modes.iter().find(|mode| *mode == wanted).or_else(|| self.modes.iter().find(|mode| *mode == "color")).or(self.modes.first());
        let resolution = options["resolution"].as_u64().unwrap_or(300);
        let format = match options["format"].as_str().unwrap_or("jpeg") {
            "png" => "png",
            "jpeg" | "jpg" => "jpg",
            "pdf" => "pdf",
            _ => return Err("Unknown type of file".into()),
        };
        let part = |key: &str, most: f64, usual: f64| options[key].as_f64().filter(|value| (0.0..=most).contains(value)).unwrap_or(usual);
        let (x, y) = (part("x", self.size.0, 0.0), part("y", self.size.1, 0.0));
        let (wide, high) = (self.size.0 - x, self.size.1 - y);
        Ok(Wish {
            source: source.cloned(), mode: mode.cloned(), resolution: self.resolutions.iter().min_by_key(|one| one.abs_diff(resolution)).copied(),
            area: (x, y, part("width", wide, wide), part("height", high, high)), format,
        })
    }
}

/* ---------- Which there are ---------- */

/// One scanner often answers in two languages. The first of them stays.
fn once(all: Vec<Scanner>) -> Vec<Scanner> {
    let mut found: Vec<Scanner> = Vec::new();
    for scanner in all {
        let is_same = |other: &Scanner| {
            let (one, other) = (scanner.name.to_lowercase(), other.name.to_lowercase());
            one.contains(&other) || other.contains(&one)
        };
        if !found.iter().any(is_same) {
            found.push(scanner);
        }
    }
    found
}

pub fn list() -> Answer<Value> {
    let view = |all: &[Scanner]| json!({ "scanners": all.iter().map(Scanner::view).collect::<Vec<_>>(), "older": sane::is_there() });
    if BUSY.load(Ordering::SeqCst) {
        return Ok(view(&FOUND.lock().unwrap()));
    }
    let older = std::thread::spawn(sane::find);
    let mut all = escl::find();
    all.extend(older.join().unwrap_or_default());
    let all = once(all);
    let answer = view(&all);
    *FOUND.lock().unwrap() = all;
    Ok(answer)
}

/* ---------- A scan ---------- */

/// Pages wait here until all of them are there. It is in memory.
fn draft_folder() -> Answer<PathBuf> {
    let base = env::var_os("XDG_RUNTIME_DIR").map_or_else(env::temp_dir, PathBuf::from);
    let folder = base.join("universal-os-scan");
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).map_err(files::why)?;
    Ok(folder)
}

fn pages_in(folder: &Path) -> Vec<PathBuf> {
    let pages = (1..=MOST_PAGES).map(|page| folder.join(page.to_string()));
    pages.take_while(|page| page.metadata().is_ok_and(|about| about.len() > 0)).collect()
}

/// What the words of SANE mean for somebody who stands in front of the scanner.
fn plain(reason: &str) -> String {
    let texts = [
        ("out of documents", "There is no paper in the feeder"),
        ("Document feeder jammed", "There is a paper jam"),
        ("cover is open", "The scanner is open"),
        ("Device busy", "The scanner is busy. Try again in a moment"),
        ("Invalid argument", "The scanner is no longer available. Is it on?"),
        ("Error during device I/O", "The scanner does not respond. Is it on, and in the same network?"),
        ("Access to resource has been denied", "The scanner declined the request. It may be locked"),
    ];
    let known = texts.iter().find(|(part, _)| reason.contains(part)).map(|(_, text)| (*text).to_owned());
    known.unwrap_or_else(|| if reason.is_empty() { "The scanner stopped".into() } else { reason.to_owned() })
}

pub fn start(id: &str, options: &Value, tell: impl FnMut(Value)) -> Answer<Value> {
    let scanner = FOUND.lock().unwrap().iter().find(|scanner| scanner.id == id).cloned().ok_or("This scanner is no longer available")?;
    let wish = scanner.wish(options)?;
    let folder = options["folder"].as_str().unwrap_or(FOLDER);
    if folder == FOLDER {
        fs::create_dir_all(files::home().join(FOLDER)).map_err(files::why)?;
    }
    let folder = files::existing(folder)?;
    let name = match options["name"].as_str() {
        Some(name) => files::good_name(name)?.to_owned(),
        None => format!("Scan {}", run("date", &["+%Y-%m-%d at %H.%M.%S"], 5)?.trim()),
    };
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("The scanner is still working".into());
    }
    STOPPED.store(false, Ordering::SeqCst);
    let result = scan(&scanner, &wish, &folder, &name, tell);
    BUSY.store(false, Ordering::SeqCst);
    result
}

fn scan(scanner: &Scanner, wish: &Wish, folder: &Path, name: &str, mut tell: impl FnMut(Value)) -> Answer<Value> {
    let draft = draft_folder()?;
    let result = match scanner.id.split_once(' ') {
        Some(("escl", base)) => {
            let job = escl::Job {
                source: wish.source.as_ref().map(|source| source.id.clone()).unwrap_or_default(), mode: wish.mode.clone().unwrap_or_default(),
                resolution: wish.resolution.unwrap_or(300), area: wish.area,
            };
            escl::scan(base, &job, &draft, || STOPPED.load(Ordering::SeqCst), |page| tell(json!({ "page": page, "percent": null })))
        }
        Some(("sane", device)) => sane::scan(device, wish, &draft, |page, percent| tell(json!({ "page": page, "percent": percent }))),
        _ => Err("Unknown scanner".into()),
    };
    let mut pages = pages_in(&draft);
    let stopped = STOPPED.load(Ordering::SeqCst);
    // The last one is cut off when the scan was stopped.
    if stopped {
        pages.pop();
    }
    let missing = if stopped { None } else { cut_short(&result) };
    let answer = if pages.is_empty() {
        Err(if stopped { "The scan was stopped".into() } else { result.map_or_else(|reason| reason, |reason| plain(&reason)) })
    } else {
        keep(&pages, folder, name, wish.format, missing)
    };
    let _ = fs::remove_dir_all(draft);
    answer
}

/// Why pages can be missing after those that came. An empty feeder is the usual end, and a scanner
/// also says other things, such as that it rounds a number.
fn cut_short(result: &Answer<String>) -> Option<String> {
    let reason = result.as_ref().map_or_else(Clone::clone, Clone::clone);
    let is_end = result.is_ok() && (!(reason.starts_with("sane_start:") || reason.starts_with("sane_read:")) || reason.contains("out of documents"));
    (!is_end).then(|| plain(&reason))
}

/// Makes the picture of a page beside its place. It only gets its name when it is whole.
fn picture(page: &Path, to: &Path, format: &str) -> Answer<()> {
    let new = safe::beside(to);
    let is_png = fs::read(page).is_ok_and(|bytes| bytes.starts_with(b"\x89PNG"));
    let made = if format == "png" && !is_png {
        // Scanners without a driver only give JPEG.
        run("ffmpeg", &["-loglevel", "error", "-f", "mjpeg", "-i", &page.to_string_lossy(), "-f", "image2", "-c:v", "png", &new.to_string_lossy()], 60).map(drop)
    } else {
        fs::copy(page, &new).map(drop).map_err(files::why)
    };
    // The pages are deleted after this, and nobody wants to scan them again.
    let done = made.and_then(|()| fs::File::open(&new).and_then(|file| file.sync_all()).and_then(|()| fs::rename(&new, to)).map_err(files::why));
    done.inspect_err(|_| drop(fs::remove_file(&new)))
}

/// Puts the pages into the folder of the user: one PDF, or one picture for each page. `missing` says
/// why there are not more of them. When a page cannot be saved, those before it stay.
fn keep(pages: &[PathBuf], folder: &Path, name: &str, format: &str, mut missing: Option<String>) -> Answer<Value> {
    let mut kept = Vec::new();
    if format == "pdf" {
        let pictures = pages.iter().map(|page| fs::read(page).map_err(files::why)).collect::<Answer<Vec<_>>>()?;
        let to = files::free(folder, &format!("{name}.pdf"));
        safe::write(&to, &crate::pdf::from_jpegs(&pictures)?, 0o666).map_err(files::why)?;
        kept.push(to);
    } else {
        for page in pages {
            let to = files::free(folder, &format!("{name}.{format}"));
            match picture(page, &to, format) {
                Ok(()) => kept.push(to),
                Err(reason) if kept.is_empty() => return Err(reason),
                Err(reason) => {
                    missing = Some(reason);
                    break;
                }
            }
        }
    }
    safe::settle(folder);
    let problem = missing.map(|reason| format!("Not all pages were saved: {reason}"));
    Ok(json!({ "files": kept.iter().filter_map(|file| files::page_path(file)).collect::<Vec<_>>(), "problem": problem }))
}

pub fn stop() -> Answer<Value> {
    STOPPED.store(true, Ordering::SeqCst);
    sane::stop();
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scanner() -> Scanner {
        let source = |id: &str, pages| Source { id: id.into(), name: id.into(), pages };
        Scanner {
            id: "escl http://1.2.3.4/eSCL".into(), name: "Canon MG3600".into(), sources: vec![source("Adf", true), source("Platen", false)],
            modes: vec!["gray".into(), "color".into()], resolutions: vec![75, 150, 600], size: (215.9, 297.0),
        }
    }

    #[test]
    fn a_wish_is_only_what_the_scanner_has() {
        let wish = |options: Value| scanner().wish(&options);
        let usual = wish(json!({})).unwrap();
        assert_eq!((usual.source.unwrap().id.as_str(), usual.mode.as_deref(), usual.resolution, usual.format), ("Platen", Some("color"), Some(150), "jpg"));
        assert_eq!(usual.area, (0.0, 0.0, 215.9, 297.0));
        let part = wish(json!({ "x": 15.9, "width": 100, "height": 900, "mode": "lines", "resolution": 9999 })).unwrap();
        assert_eq!((part.area, part.resolution), ((15.9, 0.0, 100.0, 297.0), Some(600)));
        assert!(wish(json!({ "source": "--help" })).is_err() && wish(json!({ "format": "exe" })).is_err());
    }

    #[test]
    fn each_scanner_is_there_once() {
        let named = |name: &str| Scanner { name: name.into(), ..Scanner::default() };
        let names: Vec<String> = once(vec![named("Canon MG3600"), named("MG3600"), named("HP 8010")]).into_iter().map(|one| one.name).collect();
        assert_eq!(names, ["Canon MG3600", "HP 8010"]);
        assert_eq!(plain("sane_start: Document feeder out of documents"), "There is no paper in the feeder");
        assert_eq!(plain(""), "The scanner stopped");
    }

    #[test]
    fn missing_pages_are_told_and_no_half_page_stays() {
        let said = |text: &str| cut_short(&Ok(text.into()));
        assert_eq!(said("sane_start: Document feeder jammed").as_deref(), Some("There is a paper jam"));
        assert_eq!((said(""), said("sane_start: Document feeder out of documents"), said("rounded value of resolution from 300 to 299")), (None, None, None));
        assert!(cut_short(&Err("The scanner does not respond".into())).is_some());

        let home = env::temp_dir().join(format!("uos-scan-{}", std::process::id()));
        fs::create_dir_all(home.join("Scans")).unwrap();
        files::HOME.set(Some(home.clone()));
        fs::write(home.join("1"), b"\xff\xd8\xffpage").unwrap();
        // It can be opened, but reading it fails in the middle of the work.
        let pages = [home.join("1"), PathBuf::from("/proc/self/mem")];
        let kept = keep(&pages, &home.join("Scans"), "Letter", "jpg", None).unwrap();
        let nothing = keep(&pages[1..], &home.join("Scans"), "Other", "jpg", None);
        files::HOME.set(None);
        assert_eq!(kept["files"], json!(["Scans/Letter.jpg"]));
        assert!(kept["problem"].as_str().unwrap().starts_with("Not all pages were saved: ") && nothing.is_err());
        assert_eq!(fs::read_dir(home.join("Scans")).unwrap().count(), 1);
        fs::remove_dir_all(home).unwrap();
    }
}
