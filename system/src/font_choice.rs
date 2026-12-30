//! The fonts that the user chose for languages, for all apps. Apps ask fontconfig for a font by its
//! name, and a rule there gives them the chosen ones first. Apps from Flathub do not see the
//! settings of the user, so each of them has a copy of the rule in its own folder.

use crate::app_lock;
use crate::apps::good_id;
use crate::files::{home, why};
use crate::run::Answer;
use crate::safe;
use crate::traces::flatpaks;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

const FOLDERS: [&str; 2] = ["fontconfig", "conf.d"];
const FILE: &str = "91-universal-os-fonts.conf";
/// What the system uses for English letters when nobody chose a font for them.
const USUAL: &str = "Noto Sans";
/// Names that stand for "the font of the system".
const PLAIN: [&str; 10] = [
    "sans-serif", "system-ui", "ui-sans-serif", "-apple-system", "BlinkMacSystemFont", "Noto Sans", "Cantarell", "Adwaita Sans",
    "SF Pro Text", "SF Pro Display",
];
/// Fonts that apps and pages name because most computers have them. Office keeps them, or the lines
/// of its documents would break elsewhere.
const NAMED: [&str; 9] = ["Arial", "Liberation Sans", "Helvetica", "Helvetica Neue", "Segoe UI", "Roboto", "Open Sans", "Ubuntu", "Inter"];

fn escape(name: &str) -> String {
    name.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// The rule, or None when nothing was chosen. `latin` is the font for English letters. It comes
/// first, because the fonts of other languages have English letters too. Without it those stay as they
/// are, and the others come after them. `own` are the fonts that the user added: who asks for one of
/// them by its name gets it. `normal` are all fonts that have letters of the usual width. One file can
/// have wide and narrow letters too, and Edge takes the wide ones for the usual, so the chosen fonts
/// are left with those of the usual width.
fn rule(latin: Option<&str>, others: &[&str], own: &[String], normal: &[&str]) -> Option<String> {
    if latin.is_none() && others.is_empty() {
        return None;
    }
    let mode = if latin.is_some() { "prepend" } else { "append_last" };
    let chosen: String = [latin.unwrap_or(USUAL)].iter().chain(others).map(|name| format!("<string>{}</string>", escape(name))).collect();
    let is_free = |name: &&&str| !own.iter().any(|own| own.eq_ignore_ascii_case(name));
    let part = |name: &str, test: &str| {
        format!(
            "  <match target=\"pattern\">\n{test}    <test name=\"family\" qual=\"any\"><string>{name}</string></test>\n    \
             <edit name=\"family\" mode=\"{mode}\" binding=\"strong\">{chosen}</edit>\n  </match>\n"
        )
    };
    let plain: String = PLAIN.iter().filter(is_free).map(|name| part(name, "")).collect();
    let not_office = "    <test name=\"prgname\" compare=\"not_eq\"><string>soffice.bin</string></test>\n";
    let named: String = NAMED.iter().filter(is_free).map(|name| part(name, not_office)).collect();
    let hidden: String = latin.iter().chain(others).filter(|name| normal.contains(name)).map(|name| {
        let family = format!("<patelt name=\"family\"><string>{}</string></patelt>", escape(name));
        let width = |from: u8, to: u8| format!("<patelt name=\"width\"><range><int>{from}</int><int>{to}</int></range></patelt>");
        let any = "<patelt name=\"variable\"><bool>true</bool></patelt>".to_owned();
        [width(1, 99), width(101, 200), any].map(|which| format!("    <pattern>{family}{which}</pattern>\n")).concat()
    }).collect();
    let hidden = if hidden.is_empty() { hidden } else { format!("  <selectfont><rejectfont>\n{hidden}  </rejectfont></selectfont>\n") };
    Some(format!(
        "<?xml version=\"1.0\"?>\n<!DOCTYPE fontconfig SYSTEM \"urn:fontconfig:fonts.dtd\">\n\
         <!-- Written by System Settings, Fonts. -->\n<fontconfig>\n{plain}{named}{hidden}</fontconfig>\n"
    ))
}

/// Puts the rule into a folder of settings, or takes it away. An app can write into its own folder, so
/// a link there could lead anywhere, and is not followed.
fn put(config: &Path, rule: Option<&str>) -> std::io::Result<()> {
    let folder = FOLDERS.iter().fold(config.to_owned(), |path, part| path.join(part));
    let is_link = |path: &Path| path.symlink_metadata().is_ok_and(|about| about.is_symlink());
    if is_link(config) || is_link(&config.join(FOLDERS[0])) || is_link(&folder) {
        return Err(std::io::Error::other("The folder is only a link"));
    }
    let file = folder.join(FILE);
    let Some(rule) = rule else {
        return fs::remove_file(&file).or_else(|error| if error.kind() == ErrorKind::NotFound { Ok(()) } else { Err(error) });
    };
    if !is_link(&file) && fs::read(&file).is_ok_and(|old| old == rule.as_bytes()) {
        return Ok(());
    }
    fs::create_dir_all(&folder)?;
    safe::write(&file, rule.as_bytes(), 0o644)
}

fn put_into_app(id: &str, rule: Option<&str>) {
    // The data of a locked app is closed, and nothing may lie where it opens.
    if app_lock::may_start(&format!("linux-{id}")).is_err() {
        return;
    }
    if let Err(error) = put(&home().join(".var/app").join(id).join("config"), rule) {
        eprintln!("{id} keeps its fonts: {error}");
    }
}

/// Every app shows them after it is started again.
pub fn set(latin: Option<&str>, others: &[&str], own: &[String], normal: &[&str]) -> Answer<()> {
    let rule = rule(latin, others, own, normal);
    put(&home().join(".config"), rule.as_deref()).map_err(why)?;
    let apps = fs::read_dir(flatpaks().join("app")).into_iter().flatten().flatten();
    for id in apps.filter_map(|app| app.file_name().into_string().ok()) {
        // One that was never open has no folder yet. It may still come from another computer.
        if good_id(&id).is_ok() && home().join(".var/app").join(&id).is_dir() {
            put_into_app(&id, rule.as_deref());
        }
    }
    Ok(())
}

/// Before an app from Flathub starts, as it can be new or was locked.
pub fn give(id: &str) {
    let file = FOLDERS.iter().fold(home().join(".config"), |path, part| path.join(part)).join(FILE);
    put_into_app(id, fs::read_to_string(file).ok().as_deref());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn english_letters_come_first_and_stay_when_nothing_was_chosen_for_them() {
        let both = rule(Some("My <Font> & Co"), &["Cairo"], &[], &[]).unwrap();
        assert!(both.contains("mode=\"prepend\" binding=\"strong\"><string>My &lt;Font&gt; &amp; Co</string><string>Cairo</string>"));
        assert_eq!(both.matches("<match ").count(), PLAIN.len() + NAMED.len());
        assert_eq!(both.matches("soffice.bin").count(), NAMED.len());
        let arabic = rule(None, &["Cairo"], &[], &[]).unwrap();
        assert!(arabic.contains("mode=\"append_last\" binding=\"strong\"><string>Noto Sans</string><string>Cairo</string>"));
        assert_eq!(rule(None, &[], &[], &[]), None);
    }

    #[test]
    fn a_font_that_the_user_added_is_still_found_by_its_name() {
        let text = rule(Some("Cairo"), &[], &["roboto".into()], &[]).unwrap();
        assert!(!text.contains("<string>Roboto</string></test>") && text.contains("<string>Arial</string></test>"));
    }

    #[test]
    fn wide_letters_are_left_out_unless_a_font_has_no_others() {
        let text = rule(Some("Both"), &["Only Wide"], &[], &["Both", "Another"]).unwrap();
        assert_eq!(text.matches("<pattern><patelt name=\"family\"><string>Both</string>").count(), 3);
        assert!(!text.contains("<patelt name=\"family\"><string>Only Wide") && !text.contains("Another"));
        assert!(!rule(Some("Only Wide"), &[], &[], &[]).unwrap().contains("rejectfont"));
    }

    #[test]
    fn the_rule_comes_and_goes_and_no_link_is_followed() {
        let folder = std::env::temp_dir().join(format!("font-choice-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let (config, other) = (folder.join("config"), folder.join("other"));
        fs::create_dir_all(&other).unwrap();
        let file = config.join("fontconfig/conf.d").join(FILE);
        put(&config, None).unwrap();
        put(&config, Some("one")).unwrap();
        put(&config, Some("two")).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "two");
        put(&config, None).unwrap();
        assert!(!file.exists());
        fs::remove_dir_all(config.join("fontconfig")).unwrap();
        std::os::unix::fs::symlink(&other, config.join("fontconfig")).unwrap();
        assert!(put(&config, Some("one")).is_err());
        assert_eq!(fs::read_dir(&other).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&folder);
    }
}
