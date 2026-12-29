//! Round window buttons in the apps that draw their own title bar with GTK, also those from Flathub.
//! All other apps get their title bar from the compositor, which draws the same buttons.

use crate::files::home;
use crate::run::run;
use crate::traces::{data, replace};
use std::path::Path;
use std::{fs, io};

const STYLES: &str = "/usr/share/universal-os/gtk";
/// The beginning of our files. One that begins in another way belongs to the user.
const MARK: &str = "/* Universal OS writes this file";
const FOLDERS: [&str; 2] = ["gtk-3.0", "gtk-4.0"];
/// Apps that paint a title bar of their own, but have a setting for the one of the system: the app,
/// the file with its settings, and what it says there.
const OWN_BARS: [(&str, &str, &str); 2] = [
    ("com.visualstudio.code", "config/Code/User/settings.json", r#"{ "window.titleBarStyle": "native" }"#),
    ("md.obsidian.Obsidian", "config/obsidian/obsidian.json", r#"{"frame":"native"}"#),
];

/// Puts our style in its place, unless the user has a style there.
fn place(style: &Path, file: &Path) -> io::Result<()> {
    let text = fs::read_to_string(style)?;
    // Also a link that leads nowhere belongs to the user.
    if file.symlink_metadata().is_ok() {
        let old = fs::read_to_string(file).unwrap_or_default();
        if old == text || !old.starts_with(MARK) {
            return Ok(());
        }
    }
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    replace(file, &text)
}

/// Apps from Flathub see no settings of the user. They may read these two folders, and no others.
fn open_to_flatpak() {
    let rules = fs::read_to_string(home().join(".local/share/flatpak/overrides/global")).unwrap_or_default();
    // Whoever closed them again finds them named there too.
    let closed = FOLDERS.iter().map(|folder| format!("xdg-config/{folder}")).filter(|folder| !rules.contains(folder.as_str()));
    let rights: Vec<String> = closed.map(|folder| format!("--filesystem={folder}:ro")).collect();
    if rights.is_empty() {
        return;
    }
    let args: Vec<&str> = ["override", "--user"].into_iter().chain(rights.iter().map(String::as_str)).collect();
    if let Err(reason) = run("flatpak", &args, 30) {
        eprintln!("Apps from Flathub do not see the window buttons: {reason}");
    }
}

/// The first settings of an app that was just installed. If it has settings already, they stay.
fn begin_app_in(data: &Path, id: &str) -> io::Result<()> {
    let Some((_, file, text)) = OWN_BARS.iter().find(|(app, ..)| *app == id) else { return Ok(()) };
    let file = data.join(file);
    if file.symlink_metadata().is_ok() {
        return Ok(());
    }
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    replace(&file, &format!("{text}\n"))
}

pub fn begin_app(id: &str) {
    if let Err(error) = begin_app_in(&data(id), id) {
        eprintln!("{id} keeps a title bar of its own: {error}");
    }
}

/// Programs made with Electron, such as Claude, draw their buttons with the signs of the icon theme.
/// They get ours, and nobody else does: in other programs the same sign closes a tab or a search.
const SIGNS: &str = "/usr/share/universal-os/signs";
const DATA: &str = "XDG_DATA_DIRS";

fn is_electron(folder: &Path) -> bool {
    folder.join("resources/app.asar").is_file()
}

fn before_usual(usual: Option<String>) -> String {
    // Empty means the same as not set.
    format!("{SIGNS}:{}", usual.filter(|all| !all.is_empty()).unwrap_or_else(|| "/usr/local/share:/usr/share".into()))
}

/// Words for the environment of a program that is started from this file.
pub fn words_for(program: Option<&Path>) -> Vec<(&'static str, String)> {
    if program.and_then(Path::parent).is_some_and(is_electron) && Path::new(SIGNS).is_dir() {
        vec![(DATA, before_usual(std::env::var(DATA).ok()))]
    } else {
        Vec::new()
    }
}

pub fn prepare() {
    for folder in FOLDERS {
        let result = place(&Path::new(STYLES).join(format!("{folder}.css")), &home().join(".config").join(folder).join("gtk.css"));
        if let Err(error) = result {
            eprintln!("The window buttons of {folder} were not set: {error}");
        }
    }
    std::thread::spawn(open_to_flatpak);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_style_of_the_user_stays() {
        let folder = std::env::temp_dir().join(format!("uos-frames-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let (style, file) = (folder.join("style.css"), folder.join("gtk-4.0/gtk.css"));
        let read = || fs::read_to_string(&file).unwrap();
        fs::write(&style, format!("{MARK}. */ one")).unwrap();
        place(&style, &file).unwrap();
        assert!(read().ends_with("one"));
        fs::write(&style, format!("{MARK}. */ two")).unwrap();
        place(&style, &file).unwrap();
        assert!(read().ends_with("two"));
        fs::write(&file, "button { color: red }").unwrap();
        place(&style, &file).unwrap();
        assert_eq!(read(), "button { color: red }");
        fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(folder.join("nowhere"), &file).unwrap();
        place(&style, &file).unwrap();
        assert!(file.is_symlink());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn an_app_that_has_settings_keeps_them() {
        let folder = std::env::temp_dir().join(format!("uos-own-bars-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        begin_app_in(&folder, "org.gimp.GIMP").unwrap();
        assert!(!folder.exists());
        for (id, file, text) in OWN_BARS {
            assert!(serde_json::from_str::<serde_json::Value>(text).unwrap().is_object());
            begin_app_in(&folder, id).unwrap();
            assert_eq!(fs::read_to_string(folder.join(file)).unwrap().trim(), text);
            fs::write(folder.join(file), "{}").unwrap();
            begin_app_in(&folder, id).unwrap();
            assert_eq!(fs::read_to_string(folder.join(file)).unwrap(), "{}");
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_programs_made_with_electron_get_our_signs() {
        let folder = std::env::temp_dir().join(format!("uos-signs-{}", std::process::id()));
        fs::create_dir_all(folder.join("resources")).unwrap();
        assert!(!is_electron(&folder));
        fs::write(folder.join("resources/app.asar"), "").unwrap();
        assert!(is_electron(&folder));
        assert!(words_for(Some(Path::new("/usr/bin/true"))).is_empty() && words_for(None).is_empty());
        assert_eq!(before_usual(Some("/a:/b".into())), format!("{SIGNS}:/a:/b"));
        assert_eq!(before_usual(Some(String::new())), before_usual(None));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn our_signs_keep_their_colors() {
        let image = Path::new(env!("CARGO_MANIFEST_DIR")).join("../image/config/includes.chroot").join(&SIGNS[1..]);
        for name in ["close", "minimize", "maximize", "restore"] {
            let sign = fs::read_to_string(image.join(format!("icons/Adwaita/symbolic/ui/window-{name}-symbolic.svg"))).unwrap();
            // GTK fills these with a color of its own.
            let filled = ["<rect", "<circle", "<ellipse", "<path", "<polygon", "<p "];
            assert!(sign.contains("<line") && !filled.iter().any(|shape| sign.contains(shape)));
        }
    }

    #[test]
    fn our_styles_carry_the_mark() {
        let image = Path::new(env!("CARGO_MANIFEST_DIR")).join("../image/config/includes.chroot").join(&STYLES[1..]);
        for folder in FOLDERS {
            assert!(fs::read_to_string(image.join(format!("{folder}.css"))).unwrap().starts_with(MARK));
        }
    }
}
