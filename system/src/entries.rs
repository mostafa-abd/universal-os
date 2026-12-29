//! The entries that describe apps, in the format that all Linux desktops share: "Type", "Name",
//! "MimeType" and so on in files that end in ".desktop".

use crate::files::home;
use crate::other_apps;
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Entries that hand over to the shell can be called like this, followed by the app they stand for.
const OWN: &str = "universal-os-";
/// Names the app of the shell in our entries and launchers.
pub const APP: &str = "X-Universal-OS-App";
/// Says in an alias that is a file where its original is. See alias.rs.
pub const ORIGINAL: &str = "X-Universal-OS-Original";
/// Parts of the image that have an entry and are no app of their own in the shell.
const OF_IMAGE: [&str; 9] =
    ["brave-", "com.brave.", "foot", "mpv", "Waydroid", "waydroid.", "labwc", "xdg-desktop-portal", "universal-os-"];
const LARGEST: u64 = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Entry {
    /// The name of its file, such as "org.gimp.GIMP.desktop".
    pub id: String,
    pub file: PathBuf,
    pub name: String,
    pub icon: String,
    /// What it does, in one line.
    pub about: String,
    /// What its windows call themselves, if it says so.
    pub window: String,
    /// The name at Flathub, for an app that came from there.
    pub flatpak: Option<String>,
    /// The app of the shell that it stands for.
    pub own: Option<String>,
    pub types: Vec<String>,
    /// It can be given files or links.
    pub takes: bool,
    pub is_terminal: bool,
    /// It starts the bridge, so it hands everything over to the shell.
    pub by_bridge: bool,
    /// Not shown in lists of apps, but it still opens files.
    pub is_quiet: bool,
}

/// The name of an app in the shell, such as "photos" or "linux-org.gimp.GIMP". It can never look
/// like an option or a path.
pub fn good_app(id: &str) -> bool {
    let good = |letter: u8| letter.is_ascii_alphanumeric() || b"-_.".contains(&letter);
    (1..=200).contains(&id.len()) && id.as_bytes()[0].is_ascii_alphanumeric() && id.bytes().all(good)
}

/// The names of entries are names of files too.
pub fn good_id(id: &str) -> bool {
    let good = |letter: char| !letter.is_control() && !"/;=[]".contains(letter);
    id.len() <= 250 && id.len() > ".desktop".len() && id.ends_with(".desktop") && !id.starts_with(['.', '-']) && id.chars().all(good)
}

/// Reads the main part of an entry. Nothing in it is ever run from here.
pub fn read(text: &str) -> Option<Entry> {
    let main = text.split_once("[Desktop Entry]")?.1.split("\n[").next()?;
    let value = |key: &str| main.lines().find_map(|line| line.strip_prefix(key)?.trim_start().strip_prefix('=')).map(str::trim);
    let list = |key: &str| -> Vec<String> {
        let all = value(key).unwrap_or_default().split(';').map(str::trim);
        all.filter(|one| !one.is_empty()).map(str::to_owned).collect()
    };
    let yes = |key: &str| value(key) == Some("true");
    if value("Type") != Some("Application") || yes("Hidden") {
        return None;
    }
    let runs = value("Exec").unwrap_or_default();
    Some(Entry {
        name: value("Name")?.to_owned(),
        icon: value("Icon").unwrap_or_default().to_owned(),
        about: value("Comment").unwrap_or_default().to_owned(),
        window: value("StartupWMClass").unwrap_or_default().to_owned(),
        flatpak: value("X-Flatpak").map(str::to_owned),
        own: value(APP).filter(|id| good_app(id)).map(str::to_owned),
        types: list("MimeType"),
        takes: ["%f", "%F", "%u", "%U"].iter().any(|code| runs.contains(code)) || yes("DBusActivatable"),
        is_terminal: list("Categories").iter().any(|one| one == "TerminalEmulator"),
        by_bridge: runs.starts_with("/usr/libexec/universal-os/bridge --open"),
        is_quiet: yes("NoDisplay"),
        ..Entry::default()
    })
}

/// What an alias says about its original, when the text is one.
pub fn original_in(text: &str) -> Option<String> {
    let main = text.split_once("[Desktop Entry]")?.1.split("\n[").next()?;
    let value = |key: &str| main.lines().find_map(|line| line.strip_prefix(key)?.strip_prefix('=')).map(str::trim_end);
    if value("Type") == Some("Link") { value(ORIGINAL).map(str::to_owned) } else { None }
}

/// The beginning of a file, or nothing for what is no usual file.
pub fn text_of(file: &Path) -> Option<String> {
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    fs::File::open(file).ok()?.take(LARGEST).read_to_string(&mut text).ok()?;
    Some(text)
}

/// Where entries are. What the user has takes the place of the same name in the system.
pub fn folders() -> [PathBuf; 4] {
    [
        home().join(".local/share/applications"),
        home().join(".local/share/flatpak/exports/share/applications"),
        "/usr/local/share/applications".into(),
        "/usr/share/applications".into(),
    ]
}

/// All entries in these folders. The first one with a name counts, also when it only says that
/// the app is hidden.
pub fn all_in(folders: &[PathBuf]) -> Vec<Entry> {
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for folder in folders {
        let mut files: Vec<PathBuf> = fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
        files.sort();
        for file in files {
            let Some(id) = file.file_name().and_then(|name| name.to_str()).filter(|id| good_id(id)) else { continue };
            if !seen.insert(id.to_owned()) {
                continue;
            }
            let Some(mut entry) = text_of(&file).as_deref().and_then(read) else { continue };
            if entry.own.is_none() && entry.by_bridge {
                entry.own = id.strip_prefix(OWN).and_then(|app| app.strip_suffix(".desktop")).filter(|app| good_app(app)).map(str::to_owned);
            }
            entry.id = id.to_owned();
            entry.file.clone_from(&file);
            found.push(entry);
        }
    }
    found
}

pub fn all() -> Vec<Entry> {
    all_in(&folders())
}

impl Entry {
    /// The app of the shell that opens what this entry is given. Other apps of the system have a
    /// name in the shell too, but are programs of their own, such as the player.
    pub fn by_shell(&self) -> Option<&str> {
        self.own.as_deref().filter(|_| self.by_bridge)
    }

    /// What the shell calls this app, if it knows it at all.
    pub fn app(&self) -> Option<String> {
        let other = || self.is_foreign().then(|| format!("{}{}", other_apps::START, self.id.trim_end_matches(".desktop"))).filter(|id| good_app(id));
        self.own.clone().or_else(|| self.flatpak.as_ref().map(|id| format!("linux-{id}"))).or_else(other)
    }

    /// Whether it is a program with a window that is neither from Flathub nor from the image.
    pub fn is_foreign(&self) -> bool {
        self.flatpak.is_none() && self.own.is_none() && !self.by_bridge && !self.is_quiet && !OF_IMAGE.iter().any(|start| self.id.starts_with(start))
    }

    /// The picture of its icon. Our own apps have none, because the shell draws them.
    pub fn picture(&self) -> Option<String> {
        if self.icon.starts_with('/') {
            return Path::new(&self.icon).is_file().then(|| self.icon.clone());
        }
        if self.icon.is_empty() || self.icon.contains(['/', '\0']) {
            return None;
        }
        let bases = [home().join(".local/share/icons"), home().join(".local/share/flatpak/exports/share/icons"), "/usr/share/icons".into()];
        let sizes = ["128x128", "256x256", "512x512", "scalable", "64x64", "48x48"];
        let mut files = bases.iter().flat_map(|base| sizes.map(|size| base.join("hicolor").join(size).join("apps")))
            .chain(["/usr/share/pixmaps".into()])
            .flat_map(|folder: PathBuf| ["png", "svg"].map(|end| folder.join(format!("{}.{end}", self.icon))));
        files.find(|file| file.is_file())?.to_str().map(str::to_owned)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIMP: &str = "[Desktop Entry]\nVersion=1.0\nType=Application\nName=GIMP\nName[ar]=جيمب\nExec=/usr/bin/flatpak run org.gimp.GIMP @@u %U @@\nIcon=org.gimp.GIMP\nMimeType=image/png;image/jpeg;;\nX-Flatpak=org.gimp.GIMP\n\n[Desktop Action new]\nName=New\nExec=evil\nMimeType=text/plain;\n";

    #[test]
    fn only_the_main_part_is_read() {
        let gimp = read(GIMP).unwrap();
        assert_eq!((gimp.name.as_str(), gimp.app().as_deref()), ("GIMP", Some("linux-org.gimp.GIMP")));
        assert_eq!(gimp.types, ["image/png", "image/jpeg"]);
        assert!(gimp.takes && !gimp.is_quiet && !gimp.is_terminal);
        assert!(read("[Desktop Entry]\nType=Link\nName=x\n").is_none());
        assert!(read("[Desktop Entry]\nType=Application\nName=x\nHidden=true\n").is_none());
        assert!(read("Type=Application\nName=x\n").is_none());
        assert!(!read("[Desktop Entry]\nType=Application\nName=x\nExec=foot\n").unwrap().takes);
    }

    #[test]
    fn only_what_is_handed_over_is_opened_by_the_shell() {
        let entry = |way: &str| read(&format!("[Desktop Entry]\nType=Application\nName=x\nExec=/usr/libexec/universal-os/bridge {way} %U\n{APP}=player\n")).unwrap();
        assert_eq!(entry("--open-with player").by_shell(), Some("player"));
        assert_eq!((entry("--play").by_shell(), entry("--play").app().as_deref()), (None, Some("player")));
    }

    #[test]
    fn names_are_checked() {
        for good in ["photos", "linux-org.gimp.GIMP", "win-npp.2", "web-whatsapp"] {
            assert!(good_app(good), "{good}");
        }
        for bad in ["", "--help", "a b", "../x", "a/b", "a\nb", ".x"] {
            assert!(!good_app(bad), "{bad}");
            let text = format!("[Desktop Entry]\nType=Application\nName=x\n{APP}={bad}\n");
            assert!(read(&text).unwrap().own.is_none_or(|own| good_app(&own)), "{bad}");
        }
        assert!(good_id("org.gimp.GIMP.desktop") && good_id("wine-Notepad++.desktop"));
        for bad in [".desktop", "x", "../a.desktop", "a;b.desktop", "-a.desktop", "a=b.desktop", "a\nb.desktop"] {
            assert!(!good_id(bad), "{bad}");
        }
    }

    #[test]
    fn what_the_user_has_comes_first() {
        let base = std::env::temp_dir().join(format!("universal-os-entries-{}", std::process::id()));
        let (own, system) = (base.join("own"), base.join("system"));
        for folder in [&own, &system] {
            fs::create_dir_all(folder).unwrap();
        }
        let entry = |name: &str, more: &str| format!("[Desktop Entry]\nType=Application\nName={name}\n{more}");
        fs::write(system.join("a.desktop"), entry("A of the system", "")).unwrap();
        fs::write(system.join("b.desktop"), entry("B", "")).unwrap();
        fs::write(own.join("a.desktop"), entry("A", "")).unwrap();
        fs::write(own.join("b.desktop"), entry("B", "Hidden=true\n")).unwrap();
        fs::write(own.join("notes.txt"), entry("C", "")).unwrap();
        fs::write(system.join("universal-os-archives.desktop"), entry("D", "Exec=/usr/libexec/universal-os/bridge --open %f\n")).unwrap();
        fs::write(system.join("universal-os-player.desktop"), entry("E", "Exec=player %f\n")).unwrap();
        let found = all_in(&[own, system]);
        assert_eq!(found.iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>(), ["A", "D", "E"]);
        assert_eq!((found[1].own.as_deref(), found[2].own.as_deref()), (Some("archives"), None));
        fs::remove_dir_all(base).unwrap();
    }
}
