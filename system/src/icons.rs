//! Pictures of apps. Linux apps bring one along, web apps get theirs from their site when they are
//! installed, and it is kept here, so it is there without a network too. A page cannot copy what is
//! in a file, so it gets the picture itself.

use crate::files::{base64, home};
use crate::run::{run, Answer};
use crate::traces::flatpaks;
use crate::web::is_public;
use serde_json::Value;
use std::cmp::Reverse;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

const LARGEST: u64 = 3_000_000;
const ENDS: [&str; 5] = ["png", "jpg", "webp", "ico", "svg"];

fn kept() -> PathBuf {
    home().join(".local/share/universal-os/icons")
}

/// "web-whatsapp". It becomes the name of a file.
fn good_name(id: &str) -> Answer<&str> {
    let good = |letter: u8| letter.is_ascii_lowercase() || letter.is_ascii_digit() || letter == b'-';
    if !id.starts_with("web-") || id.len() > 80 || !id.bytes().all(good) {
        return Err("This is not a web app".into());
    }
    Ok(id)
}

/// How the name of a picture ends, by what is in it. None for all that is no picture.
pub fn kind(bytes: &[u8]) -> Option<&'static str> {
    let side = |at: usize| Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        // An honest size, because the shell makes room for all of it.
        return [side(16)?, side(20)?].iter().all(|side| (8..=4096).contains(side)).then_some("png");
    }
    if bytes.starts_with(b"\xff\xd8\xff") {
        return Some("jpg");
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return Some("webp");
    }
    if bytes.starts_with(&[0, 0, 1, 0]) && bytes.len() > 22 {
        return Some("ico");
    }
    let start = String::from_utf8_lossy(&bytes[..bytes.len().min(2000)]).to_lowercase();
    (start.trim_start_matches('\u{feff}').trim_start().starts_with('<') && start.contains("<svg") && !start.contains("<html"))
        .then_some("svg")
}

fn load(file: &Path) -> Option<Vec<u8>> {
    fs::metadata(file).ok().filter(|about| about.is_file() && about.len() <= LARGEST)?;
    let mut bytes = Vec::new();
    fs::File::open(file).ok()?.take(LARGEST).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

/// Fetches the first of some pictures that really is one, and answers with its place.
pub fn keep(id: &str, addresses: &Value) -> Answer<Value> {
    let id = good_name(id)?;
    let folder = kept();
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let new = folder.join(format!("{id}.new"));
    let new_name = new.to_str().ok_or("This name cannot be used")?;
    let addresses = addresses.as_array().into_iter().flatten().filter_map(Value::as_str);
    let mut problem = "This site has no icon".to_owned();
    for address in addresses.filter(|address| is_public(address)).take(4) {
        let args = [
            "--silent", "--show-error", "--fail", "--location", "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "4",
            "--max-time", "12", "--max-filesize", "3000000", "--user-agent", "Mozilla/5.0 (X11; Linux x86_64) UniversalOS/0.1",
            "--output", new_name, "--", address,
        ];
        if let Err(reason) = run("curl", &args, 15) {
            problem = reason;
            continue;
        }
        if let Some(end) = load(&new).and_then(|bytes| kind(&bytes)) {
            forget(id)?;
            let file = folder.join(format!("{id}.{end}"));
            fs::rename(&new, &file).map_err(|error| error.to_string())?;
            return Ok(file.to_str().into());
        }
    }
    let _ = fs::remove_file(new);
    Err(problem)
}

/// The icon leaves together with its app.
pub fn forget(id: &str) -> Answer<()> {
    let id = good_name(id)?;
    for end in ENDS {
        let _ = fs::remove_file(kept().join(format!("{id}.{end}")));
    }
    Ok(())
}

/// A picture as an address that holds all of it. Only for pictures of apps, wherever a link leads.
fn read_below(roots: &[PathBuf], file: &str) -> Answer<Value> {
    let place = fs::canonicalize(file).ok();
    let is_ours = |place: &PathBuf| roots.iter().filter_map(|root| fs::canonicalize(root).ok()).any(|root| place.starts_with(root));
    let place = place.filter(is_ours).ok_or("This is not the picture of an app")?;
    let bytes = load(&place).ok_or("This picture cannot be read")?;
    let kind = match kind(&bytes).ok_or("This is not a picture")? {
        "jpg" => "jpeg",
        "ico" => "x-icon",
        "svg" => "svg+xml",
        other => other,
    };
    Ok(format!("data:image/{kind};base64,{}", base64(&bytes)).into())
}

pub fn read(file: &str) -> Answer<Value> {
    // Kept icons and those of Windows programs, of Linux apps, of Android apps, and of Brave. The
    // others are where programs outside of the Store keep theirs, see `Entry::picture`.
    let roots = [
        home().join(".local/share/universal-os"),
        flatpaks(),
        crate::android_facts::ICONS.into(),
        "/opt/brave.com/brave".into(),
        home().join(".local/share/icons"),
        "/usr/share/icons".into(),
        "/usr/share/pixmaps".into(),
    ];
    read_below(&roots, file)
}

/// How well a folder such as "128x128" or "scalable" fits an icon of 128 points.
fn fit(folder: &str) -> (bool, Reverse<u32>) {
    let (size, scale) = folder.split_once('@').unwrap_or((folder, "1"));
    let side = size.split_once('x').and_then(|(side, _)| side.parse::<u32>().ok());
    let side = if size == "scalable" { 300 } else { side.unwrap_or(1).saturating_mul(scale.parse().unwrap_or(1)) };
    // The smallest one that is large enough, or the largest of the small ones.
    (side >= 128, Reverse(if side >= 128 { side } else { 128 - side }))
}

/// The icon that a Linux app brought along, by the name that its entry gives.
pub fn of_linux_app(shared: &Path, name: &str) -> Option<String> {
    if name.is_empty() || name.starts_with('.') || name.contains('/') {
        return None;
    }
    let name = ENDS.iter().find_map(|end| name.strip_suffix(end)?.strip_suffix('.')).unwrap_or(name);
    let sizes = shared.join("icons/hicolor");
    let mut folders: Vec<String> = fs::read_dir(&sizes).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok()).collect();
    folders.sort_by_key(|folder| Reverse(fit(folder)));
    let places = folders.iter().map(|folder| sizes.join(folder).join("apps"));
    places
        .chain([shared.join("icons"), shared.join("pixmaps")])
        .flat_map(|place| ["png", "svg"].map(|end| place.join(format!("{name}.{end}"))))
        .find(|file| file.exists())?
        .to_str()
        .map(str::to_owned)
}

/// Flathub sends a list with the icons of all its apps. For an app that brings none of its own.
pub fn of_flathub(id: &str) -> Option<String> {
    let list = flatpaks().join("appstream/flathub").join(std::env::consts::ARCH).join("active/icons");
    let mut files = ["128x128", "64x64"].iter().map(|size| list.join(size).join(format!("{id}.png")));
    files.find(|file| file.exists())?.to_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(name: &str) -> PathBuf {
        let place = std::env::temp_dir().join(format!("universal-os-icons-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&place);
        fs::create_dir_all(&place).unwrap();
        place
    }

    fn png(side: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        bytes.extend(side.to_be_bytes());
        bytes.extend(side.to_be_bytes());
        bytes
    }

    #[test]
    fn a_picture_is_known_by_what_is_in_it() {
        assert_eq!(kind(&png(128)), Some("png"));
        assert_eq!(kind(&png(90_000)), None);
        assert_eq!(kind(b"\x89PNG\r\n\x1a\n"), None);
        assert_eq!(kind(b"\xff\xd8\xff\xe0"), Some("jpg"));
        assert_eq!(kind(b"RIFF\0\0\0\0WEBPVP8 "), Some("webp"));
        assert_eq!(kind(b"<?xml version='1.0'?><!-- a --><svg xmlns='x'/>"), Some("svg"));
        for other in [&b""[..], b"<!doctype html><html><svg/></html>", b"MZ\x90\0", b"{\"svg\": \"<svg>\"}", b"\0\0\x01\0"] {
            assert_eq!(kind(other), None);
        }
    }

    #[test]
    fn only_web_apps_have_a_kept_icon() {
        assert!(good_name("web-youtube-music").is_ok());
        for name in ["", "youtube", "web-../../a", "web-A", "web-a.png", "web-a/b"] {
            assert!(good_name(name).is_err(), "{name}");
            assert!(keep(name, &Value::Null).is_err() && forget(name).is_err());
        }
    }

    #[test]
    fn only_pictures_of_apps_are_read() {
        let place = place("read");
        let (ours, other) = (place.join("ours"), place.join("other"));
        fs::create_dir_all(&ours).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(ours.join("a.png"), png(64)).unwrap();
        fs::write(ours.join("b.png"), "a secret").unwrap();
        fs::write(other.join("c.png"), png(64)).unwrap();
        std::os::unix::fs::symlink(other.join("c.png"), ours.join("d.png")).unwrap();
        let read = |name: &str| read_below(&[ours.clone(), place.join("missing")], ours.join(name).to_str().unwrap());
        assert!(read("a.png").unwrap().as_str().unwrap().starts_with("data:image/png;base64,iVBORw0KGgo"));
        for name in ["b.png", "d.png", "../other/c.png", "missing.png", ""] {
            assert!(read(name).is_err(), "{name}");
        }
        fs::remove_dir_all(place).unwrap();
    }

    #[test]
    fn a_linux_app_has_its_best_icon_whatever_sizes_it_brings() {
        let place = place("sizes");
        let put = |folder: &str, end: &str| {
            let folder = place.join("icons/hicolor").join(folder).join("apps");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(format!("org.a.B.{end}")), "").unwrap();
        };
        let best = |name: &str| of_linux_app(&place, name).map(|file| file.rsplit('/').nth(2).unwrap().to_owned());
        assert_eq!(best("org.a.B"), None);
        for (folder, end, expected) in [
            ("symbolic", "svg", "symbolic"), ("16x16", "png", "16x16"), ("96x96", "png", "96x96"), ("48x48", "png", "96x96"),
            ("1024x1024", "png", "1024x1024"), ("scalable", "svg", "scalable"), ("64x64@2", "png", "64x64@2"), ("256x256", "png", "64x64@2"),
        ] {
            put(folder, end);
            assert_eq!(best("org.a.B").as_deref(), Some(expected));
        }
        assert_eq!(best("org.a.B.png").as_deref(), Some("64x64@2"));
        for name in ["", "../a", "/etc/passwd", ".hidden"] {
            assert_eq!(best(name), None);
        }
        fs::remove_dir_all(place).unwrap();
    }
}
