//! Brings Chrome, Edge, Claude, Antigravity and TeamViewer, for those who used them before. They come from the server of the maker
//! and are checked with the key of the maker, whose number is written here. Updates then come with those
//! of the system. Other browsers are in the image or in the Store. The same service installs programs
//! that came as a file, see packages.rs.

use crate::{base64, packages, safe};
use crate::run::{run, Answer};
use crate::update::{self, Server};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

const STATE: &str = "/var/lib/universal-os/browsers.json";
const UNIT: &str = "universal-os-browser.service";
const HOUR: u64 = 3600;

pub struct Maker {
    id: &'static str,
    name: &'static str,
    package: &'static str,
    program: &'static str,
    server: Server,
    /// Where the key lies on the server, and where apt reads it: see "Signed-By" in the .sources.
    keys: &'static [&'static str],
    key: &'static str,
    /// The numbers of the keys that count. Everything else in the file is left out.
    numbers: &'static [&'static str],
    /// Their package writes a place for updates of its own, unless this file says no.
    settings: Option<(&'static str, &'static str)>,
}

const NO_PLACE: &str = "# Universal OS brings the updates.\nrepo_add_once=\"false\"\nrepo_reenable_on_distupgrade=\"false\"\n";

const MAKERS: [Maker; 6] = [
    Maker {
        id: "chrome",
        name: "Google Chrome",
        package: "google-chrome-stable",
        program: "/opt/google/chrome/chrome",
        server: Server::Chrome,
        keys: &["https://dl.google.com/linux/linux_signing_key.pub"],
        key: "/etc/universal-os/chrome.gpg",
        numbers: &["EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796"],
        settings: Some(("/etc/default/google-chrome", NO_PLACE)),
    },
    Maker {
        id: "edge",
        name: "Microsoft Edge",
        package: "microsoft-edge-stable",
        program: "/opt/microsoft/msedge/msedge",
        server: Server::Edge,
        keys: &["https://packages.microsoft.com/keys/microsoft.asc", "https://packages.microsoft.com/keys/microsoft-2025.asc"],
        key: "/etc/universal-os/edge.gpg",
        numbers: &["BC528686B50D79E339D3721CEB3E94ADBE1229CF", "AA86F75E427A19DD33346403EE4D7792F748182B"],
        settings: Some(("/etc/default/microsoft-edge", NO_PLACE)),
    },
    Maker {
        id: "claude",
        name: "Claude",
        package: "claude-desktop",
        program: "/usr/bin/claude-desktop",
        server: Server::Claude,
        keys: &["https://downloads.claude.ai/claude-desktop/key.asc"],
        key: "/etc/universal-os/claude.gpg",
        numbers: &["31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE"],
        settings: Some(("/etc/default/claude-desktop", "# Universal OS brings the updates.\nCLAUDE_DESKTOP_ADD_REPO=\"false\"\n")),
    },
    Maker {
        id: "claude-code",
        name: "Claude Code",
        package: "claude-code",
        program: "/usr/bin/claude",
        server: Server::Claude,
        keys: &["https://downloads.claude.ai/keys/claude-code.asc"],
        key: "/etc/universal-os/claude.gpg",
        numbers: &["31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE"],
        settings: None,
    },
    Maker {
        id: "antigravity",
        name: "Antigravity",
        package: "antigravity-app",
        // Its maker does not say where the program is, but dpkg has a list of its files.
        program: "/var/lib/dpkg/info/antigravity-app.list",
        server: Server::Antigravity,
        keys: &["https://us-central1-apt.pkg.dev/doc/repo-signing-key.gpg"],
        key: "/etc/universal-os/antigravity.gpg",
        numbers: &["35BAA0B33E9EB396F59CA838C0BA5CE6DC6315A3"],
        settings: None,
    },
    Maker {
        id: "teamviewer",
        name: "TeamViewer",
        package: "teamviewer",
        program: "/var/lib/dpkg/info/teamviewer.list",
        server: Server::TeamViewer,
        keys: &["https://linux.teamviewer.com/pubkey/currentkey.asc"],
        key: "/etc/universal-os/teamviewer.gpg",
        numbers: &["AB2985BDE164897BA46EA69A234FAACB575B15D1"],
        settings: None,
    },
];

/// Tools for the terminal that some people had in Windows. They are in Debian, with its keys.
const TOOLS: [(&str, &str, &[&str]); 4] =
    [("git", "Git", &["git"]), ("github-cli", "GitHub CLI", &["gh"]), ("nodejs", "Node.js", &["nodejs", "npm"]), ("docker", "Docker", &["docker.io", "docker-cli"])];

/// Something that people can ask for, by its name in the list.
fn known(id: &str) -> Answer<&'static str> {
    TOOLS.iter().find(|(own, ..)| *own == id).map(|(own, ..)| *own).map_or_else(|| maker(id).map(|maker| maker.id), Ok)
}

fn maker(id: &str) -> Answer<&'static Maker> {
    MAKERS.iter().find(|maker| maker.id == id).ok_or_else(|| "Unknown request".into())
}

/// Whether updates of this browser are looked for: only as long as it is here.
pub fn is_here(server: Server) -> bool {
    MAKERS.iter().any(|maker| maker.server == server && Path::new(maker.program).exists() && Path::new(maker.key).exists())
}

/// Whether this package comes from the server of its maker.
pub fn has(package: &str) -> bool {
    MAKERS.iter().any(|maker| maker.package == package)
}

/* ---------- What is known ---------- */

pub fn note(changes: Value) {
    if let Err(error) = update::note_in(Path::new(STATE), changes) {
        eprintln!("The state of the browsers was not saved: {error}");
    }
}

pub fn state() -> Value {
    let state = update::read_state_in(Path::new(STATE));
    let running = update::is_unit_running(UNIT);
    let now = |key: &str, when: bool| if when { state[key].clone() } else { Value::Null };
    json!({ "running": running, "browser": state["browser"], "package": state["package"], "step": now("step", running), "error": now("error", !running) })
}

pub fn add(id: &str) -> Answer<()> {
    begin(known(id)?, false)
}

/// Takes a program with a window away again. The tools stay, as other programs may need them.
pub fn remove(id: &str) -> Answer<()> {
    begin(maker(id)?.id, true)
}

fn begin(id: &str, leaves: bool) -> Answer<()> {
    start(json!({ "browser": id, "package": null, "leaves": leaves }))
}

/// One after the other, and not in a version of the system that is only looked at.
pub fn may_begin() -> Answer<()> {
    if update::is_unit_running(UNIT) {
        return Err("Another program is being added or removed. Please try again when this is complete".into());
    }
    if update::on_old_version() {
        return Err("An older version of the system is running. Please restart the computer, or make this version permanent".into());
    }
    Ok(())
}

/// `what` names a browser or a package, and whether it leaves.
pub fn start(what: Value) -> Answer<()> {
    may_begin()?;
    note(json!({ "error": null, "step": "wait" }));
    note(what);
    run("systemctl", &["start", "--no-block", UNIT], 20).map(drop)
}

/* ---------- Keys ---------- */

/// The bytes of a key that is written as text.
fn bytes_of(text: &str) -> Option<Vec<u8>> {
    let mut lines = text.lines().map(str::trim).skip_while(|line| *line != "-----BEGIN PGP PUBLIC KEY BLOCK-----").skip(1);
    // Notes come before an empty line.
    lines.by_ref().find(|line| line.is_empty())?;
    let body: String = lines.take_while(|line| !line.starts_with(['=', '-'])).collect();
    base64::read(&body)
}

/// The parts of a file with keys: the kind of each, where it begins, where its content begins, and
/// where it ends.
fn parts(bytes: &[u8]) -> Option<Vec<(u8, usize, usize, usize)>> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        let first = bytes[at];
        let number = |from: usize, count: usize| -> Option<usize> { Some(bytes.get(from..from + count)?.iter().fold(0, |all, byte| all << 8 | usize::from(*byte))) };
        let (kind, begin, length) = match first {
            0xc0.. => match number(at + 1, 1)? {
                one @ 0..=191 => (first & 0x3f, at + 2, one),
                one @ 192..=223 => (first & 0x3f, at + 3, ((one - 192) << 8) + number(at + 2, 1)? + 192),
                255 => (first & 0x3f, at + 6, number(at + 2, 4)?),
                _ => return None,
            },
            0x80.. => {
                let count = [1, 2, 4].get(usize::from(first & 3))?;
                (first >> 2 & 15, at + 1 + count, number(at + 1, *count)?)
            }
            _ => return None,
        };
        let end = begin.checked_add(length).filter(|end| *end <= bytes.len())?;
        found.push((kind, at, begin, end));
        at = end;
    }
    Some(found)
}

/// The number of a key, from its content.
fn number_of(content: &[u8], folder: &Path) -> Answer<String> {
    if content.first() != Some(&4) || content.len() > 0xffff {
        return Err("This kind of key is not known".into());
    }
    let file = folder.join("key-content");
    let all = [&[0x99, (content.len() >> 8) as u8, content.len() as u8], content].concat();
    fs::write(&file, all).map_err(|error| error.to_string())?;
    let sum = run("sha1sum", &["--", &file.to_string_lossy()], 10);
    let _ = fs::remove_file(&file);
    Ok(sum?.split_whitespace().next().unwrap_or_default().to_ascii_uppercase())
}

/// Only the keys with these numbers, with all that belongs to them.
fn only(bytes: &[u8], numbers: &[&str], folder: &Path) -> Answer<Vec<u8>> {
    const KEY: u8 = 6;
    let parts = parts(bytes).ok_or("The key cannot be read")?;
    let mut kept = Vec::new();
    let mut is_right = false;
    for (kind, from, begin, end) in parts {
        if kind == KEY {
            is_right = numbers.contains(&number_of(&bytes[begin..end], folder)?.as_str());
        }
        if is_right {
            kept.extend_from_slice(&bytes[from..end]);
        }
    }
    Ok(kept)
}

fn bring_key(maker: &Maker, folder: &Path) -> Answer<()> {
    let mut all = Vec::new();
    for address in maker.keys {
        let args = ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https", "--max-filesize", "200000", "--max-time", "60", address];
        match run("curl", &args, 70) {
            Ok(text) => all.extend(only(&bytes_of(&text).unwrap_or_default(), maker.numbers, folder)?),
            Err(reason) => eprintln!("{address}: {reason}"),
        }
    }
    if all.is_empty() {
        return Err(format!("The key of {} could not be loaded, or it is not the expected key", maker.name));
    }
    crate::safe::write(Path::new(maker.key), &all, 0o644).map_err(|error| error.to_string())
}

/* ---------- The work ---------- */

/// Their packages write a second place for updates, and a key that would count for every server.
/// Two places with different keys stop apt, so these go away.
pub fn tidy() {
    tidy_in(Path::new("/etc/apt"));
}

fn tidy_in(apt: &Path) {
    for (folder, ends) in [("sources.list.d", &["list", "sources"][..]), ("trusted.gpg.d", &["gpg", "asc"][..])] {
        for entry in fs::read_dir(apt.join(folder)).into_iter().flatten().flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let is_theirs = ["google-chrome", "microsoft-edge", "claude-desktop", "antigravity", "teamviewer"].iter().any(|start| name.starts_with(start));
            if is_theirs && path.extension().is_some_and(|end| ends.iter().any(|one| end == *one)) {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn install(maker: &Maker) -> Answer<()> {
    if Path::new(maker.program).exists() && Path::new(maker.key).exists() {
        return Ok(());
    }
    let folder = std::env::var_os("RUNTIME_DIRECTORY").ok_or("This program is started by systemd")?;
    note(json!({ "step": "check" }));
    bring_key(maker, Path::new(&folder))?;
    // What it needs from Debian is known already, unless the computer is new.
    update::look(Server::Debian);
    if !update::look(maker.server) {
        return Err(format!("The server of {} did not respond, or it could not be trusted", maker.name));
    }
    if let Some((file, content)) = maker.settings {
        safe::write(Path::new(file), content.as_bytes(), 0o644).map_err(|error| error.to_string())?;
    }
    install_packages(maker.name, &[maker.package], &update::options(&[Server::Debian, maker.server])?)
}

fn uninstall(maker: &Maker) -> Answer<()> {
    if !Path::new(maker.program).exists() {
        return Ok(());
    }
    note(json!({ "step": "remove" }));
    // From here on, turning off the computer waits until this is done.
    unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
    // Without its key, nothing asks the server of its maker for updates any more.
    update::apt(&[], &["--purge", "remove", "--", maker.package], HOUR).map_err(|reason| format!("{} could not be removed ({reason})", maker.name))?;
    let is_shared = MAKERS.iter().any(|other| other.key == maker.key && other.id != maker.id && Path::new(other.program).exists());
    if !is_shared {
        let _ = fs::remove_file(maker.key);
    }
    Ok(())
}

fn install_tool(name: &str, packages: &[&str]) -> Answer<()> {
    note(json!({ "step": "check" }));
    if !update::look(Server::Debian) {
        return Err("The server of Debian did not respond, or it could not be trusted".into());
    }
    install_packages(name, packages, &update::options(&[Server::Debian])?)
}

fn install_packages(name: &str, packages: &[&str], options: &[String]) -> Answer<()> {
    update::has_space().map_err(|()| format!("There is not enough free space for {name}"))?;
    let args = |more: &[&'static str]| -> Vec<&str> { [&["--no-install-recommends", "--no-remove"], more, &["install", "--"], packages].concat() };
    note(json!({ "step": "download" }));
    update::apt(options, &args(&["--download-only"]), 6 * HOUR).map_err(|reason| format!("{name} could not be downloaded ({reason})"))?;
    // From here on, turning off the computer waits until this is done.
    unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
    note(json!({ "step": "install" }));
    let result = update::apt(options, &args(&[]), HOUR);
    tidy();
    if let Err(reason) = result {
        // A package that is half installed would stop all later updates.
        let _ = update::apt(options, &[&["--purge", "remove", "--"], packages].concat(), HOUR);
        let _ = run("dpkg", &["--configure", "-a"], HOUR);
        return Err(format!("{name} could not be installed ({reason})"));
    }
    let _ = update::apt(&[], &["clean"], 300);
    Ok(())
}

/// The whole work of the service.
pub fn run_browser() -> bool {
    let state = update::read_state_in(Path::new(STATE));
    let id = state["browser"].as_str().unwrap_or_default();
    // The updates and the drivers change the same system.
    let _one = update::alone();
    let result = match TOOLS.iter().find(|(own, ..)| *own == id) {
        _ if state["package"].is_string() => {
            let package = state["package"].as_str().unwrap_or_default();
            if state["leaves"] == true { packages::uninstall(package) } else { packages::install(package) }
        }
        _ if state["leaves"] == true => maker(id).and_then(uninstall),
        Some((_, name, packages)) => install_tool(name, packages),
        None => maker(id).and_then(install),
    };
    note(json!({ "step": null, "error": result.as_ref().err() }));
    if let Err(reason) = &result {
        eprintln!("{reason}");
    }
    result.is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A key packet: version 4, a time, and some content.
    fn packet(kind: u8, content: &[u8]) -> Vec<u8> {
        [&[0x80 | kind << 2 | 1, (content.len() >> 8) as u8, content.len() as u8], content].concat()
    }

    fn folder(name: &str) -> std::path::PathBuf {
        let folder = std::env::temp_dir().join(format!("uos-keeper-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn only_the_right_key_is_taken() {
        let folder = folder("keys");
        let (good, bad) = (b"\x04time-good-key", b"\x04time-other-key");
        let number = number_of(good, &folder).unwrap();
        assert_eq!(number.len(), 40);
        let own = [packet(6, good), packet(13, b"Maker"), packet(2, b"signature"), packet(14, b"\x04sub")].concat();
        let file = [packet(6, bad), packet(13, b"Somebody"), own.clone(), packet(6, bad), packet(14, b"\x04sub")].concat();
        assert_eq!(only(&file, &[&number], &folder).unwrap(), own);
        assert!(only(&file, &["EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796"], &folder).unwrap().is_empty());
        // A part that is longer than the file, and a key of an old kind.
        assert!(only(&file[..file.len() - 1], &[&number], &folder).is_err());
        assert!(only(&packet(6, b"\x03old"), &[&number], &folder).is_err());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn both_ways_to_write_a_length_are_read() {
        let long = [&[0xc6, 192, 8][..], &[7; 200]].concat();
        assert_eq!(parts(&long).unwrap(), [(6, 0, 3, 203)]);
        assert_eq!(parts(&[0xc2, 2, 1, 1, 0xcd, 255, 0, 0, 0, 1, 9]).unwrap(), [(2, 0, 2, 4), (13, 4, 10, 11)]);
        assert_eq!(parts(&[0x99, 0xff]), None);
        assert_eq!(parts(b"text"), None);
    }

    #[test]
    fn a_key_as_text_is_read() {
        let text = "note\n-----BEGIN PGP PUBLIC KEY BLOCK-----\nVersion: 1\n\nAQID\nBAUG\n=abcd\n-----END PGP PUBLIC KEY BLOCK-----\n";
        assert_eq!(bytes_of(text).unwrap(), [1, 2, 3, 4, 5, 6]);
        assert_eq!(bytes_of("<html>"), None);
    }

    #[test]
    fn places_that_the_packages_add_go_away() {
        let apt = folder("tidy");
        for name in ["sources.list.d/google-chrome.list", "sources.list.d/microsoft-edge.sources", "sources.list.d/claude-desktop.list", "sources.list.d/teamviewer.list", "sources.list.d/antigravity-app.list", "sources.list.d/debian.sources", "trusted.gpg.d/google-chrome.gpg", "trusted.gpg.d/debian.asc"] {
            fs::create_dir_all(apt.join(name).parent().unwrap()).unwrap();
            fs::write(apt.join(name), "x").unwrap();
        }
        tidy_in(&apt);
        let left = |part: &str| fs::read_dir(apt.join(part)).unwrap().flatten().map(|entry| entry.file_name().into_string().unwrap()).collect::<Vec<_>>();
        assert_eq!((left("sources.list.d"), left("trusted.gpg.d")), (vec!["debian.sources".into()], vec!["debian.asc".into()]));
        fs::remove_dir_all(apt).unwrap();
    }

    /// The places in the image name the key that is written here.
    #[test]
    fn the_places_belong_to_the_keys() {
        for maker in &MAKERS {
            let name = if maker.server == Server::Claude { "claude" } else { maker.id };
            let file = format!("{}/../image/config/includes.chroot/usr/share/universal-os/{name}.sources", env!("CARGO_MANIFEST_DIR"));
            // Only where the whole source is there.
            let Ok(text) = fs::read_to_string(file) else { continue };
            assert!(text.contains(&format!("Signed-By: {}\n", maker.key)));
            assert!(text.contains("URIs: https://"));
            // Its server may bring this package and nothing else.
            let pins = fs::read_to_string(format!("{}/../image/config/includes.chroot/etc/apt/preferences.d/universal-os.pref", env!("CARGO_MANIFEST_DIR"))).unwrap();
            assert!(pins.lines().any(|line| line.starts_with("Package: ") && line.split(' ').any(|word| word == maker.package)));
        }
        assert!(maker("brave").is_err() && maker("").is_err());
    }

    /// A made-up server with a made-up Chrome, both from the script that starts this in a system that
    /// nobody uses. UOS_NUMBER is the number of its key, which lies with others in UOS_KEYS.
    #[test]
    #[ignore = "installs a package"]
    fn a_browser_comes_from_its_server() {
        let own = |name: &str| std::env::var(name).unwrap();
        let folder = own("RUNTIME_DIRECTORY");
        let chrome = maker("chrome").unwrap();
        let bring = |number: &str| {
            let keys = only(&bytes_of(&fs::read_to_string(own("UOS_KEYS")).unwrap()).unwrap(), &[number], Path::new(&folder)).unwrap();
            fs::write(chrome.key, &keys).unwrap();
            update::look(chrome.server)
        };
        println!("with another key: {}", bring(&own("UOS_OTHER")));
        println!("with the right key: {}", bring(&own("UOS_NUMBER")));
        let options = update::options(&[chrome.server]).unwrap();
        println!("{}", update::apt(&options, &["--simulate", "--with-new-pkgs", "upgrade"], 60).unwrap());
        println!("installed: {:?}", install_packages(chrome.name, &[chrome.package], &options));
        println!("is here: {}", is_here(chrome.server));
    }
}
