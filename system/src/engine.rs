//! Brave, the one browser of the system. The shell is a page in it, and the app Brave and all web
//! apps are windows of it. The shell has a data folder of its own, so it shares nothing with them.

use crate::files::home;
use crate::traces::{erase, replace};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::{fs, io};

/// Opens windows of Brave. All that opens one for the user starts this, never Brave itself.
pub const START: &str = "/usr/libexec/universal-os/browser";
const PROGRAM: &str = "/opt/brave.com/brave/brave";
/// What a new profile starts with. The user can change all of it.
const FIRST_SETTINGS: &str = "/usr/share/universal-os/brave-first-settings.json";

/// The profiles of Brave: "Default" is the one of the user, and each web app has one.
pub fn data() -> PathBuf {
    home().join(".config/BraveSoftware/Brave-Browser")
}

pub fn cache() -> PathBuf {
    home().join(".cache/BraveSoftware/Brave-Browser")
}

/// Whether a process is the Brave of the user, by its program and the line it was started with. The
/// shell has a folder of its own in that line, and the helpers of a Brave end together with it. They
/// write their line anew, with spaces instead of zeros between the arguments.
pub fn is_it(program: &Path, line: &str) -> bool {
    // An update replaces the program while it runs.
    program.to_str().is_some_and(|program| program.trim_end_matches(" (deleted)") == PROGRAM)
        && !line.split(['\0', ' ']).any(|arg| arg.starts_with("--type=") || arg.starts_with("--user-data-dir="))
}

pub fn runs() -> bool {
    let entries = fs::read_dir("/proc").into_iter().flatten().flatten();
    entries.map(|entry| entry.path()).any(|place| {
        let (Ok(program), Ok(line)) = (fs::read_link(place.join("exe")), fs::read(place.join("cmdline"))) else { return false };
        is_it(&program, &String::from_utf8_lossy(&line))
    })
}

/// Two fingers that move sideways go back and forward on web pages. Brave does so by itself, and its
/// start script turns it off as long as this file is there.
pub fn set_swipe(on: bool) -> io::Result<()> {
    let file = home().join(".config/universal-os/no-swipe");
    if !on {
        return replace(&file, "off\n");
    }
    match fs::remove_file(&file) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn read(text: &str) -> Value {
    serde_json::from_str(text).ok().filter(Value::is_object).unwrap_or_else(|| json!({}))
}

/// Adds what is missing. What is there stays as it is.
fn fill(all: &mut Value, more: &Value) {
    let (Some(all), Some(more)) = (all.as_object_mut(), more.as_object()) else { return };
    for (key, value) in more {
        match all.get_mut(key) {
            Some(own) => fill(own, value),
            None => drop(all.insert(key.clone(), value.clone())),
        }
    }
}

/// Writes the first settings into a profile, which may have settings already.
fn begin(profile: &Path, first: &Value) -> io::Result<()> {
    let file = profile.join("Preferences");
    add_to(&file, first)
}

/// Adds what is missing in a file with settings. When nothing is, the file stays as it is.
fn add_to(file: &Path, more: &Value) -> io::Result<()> {
    let old = read(&fs::read_to_string(file).unwrap_or_default());
    let mut all = old.clone();
    fill(&mut all, more);
    if all == old && file.exists() {
        return Ok(());
    }
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    replace(file, &all.to_string())
}

/// The buttons of a browser stand beside its tabs, without a bar above them. They look like those of all
/// windows when the browser takes its colors from GTK, which has our buttons (frames.rs). Whoever has a
/// theme there keeps it, and the bar of the system. So does whoever has chosen one of both.
fn bars(all: &Value) -> Value {
    if !all["browser"]["custom_chrome_frame"].is_null() {
        json!({})
    } else if all["extensions"]["theme"]["id"].as_str().is_some_and(|id| !id.is_empty()) {
        json!({ "browser": { "custom_chrome_frame": false } })
    } else {
        json!({ "browser": { "custom_chrome_frame": true }, "extensions": { "theme": { "system_theme": 1 } } })
    }
}

/// The profiles of a browser that have settings.
fn profiles(data: &Path) -> Vec<PathBuf> {
    fs::read_dir(data).into_iter().flatten().flatten().map(|entry| entry.path()).filter(|folder| folder.join("Preferences").is_file()).collect()
}

/// Until version 0.2.7 we chose the bar of the system for browsers. They change once, and what the person
/// chooses after that stays. Web apps have no tabs, so theirs stays too.
fn join_bars(data: &Path) -> io::Result<()> {
    let mark = data.join("Universal OS Bars");
    if mark.exists() {
        return Ok(());
    }
    fs::create_dir_all(data)?;
    for profile in profiles(data).into_iter().filter(|folder| !folder.file_name().is_some_and(|name| name.to_string_lossy().starts_with("app-"))) {
        let file = profile.join("Preferences");
        let mut all = read(&fs::read_to_string(&file)?);
        if all["browser"]["custom_chrome_frame"] == false {
            all["browser"]["custom_chrome_frame"] = Value::Null;
            let new = bars(&all);
            all["browser"]["custom_chrome_frame"] = new["browser"]["custom_chrome_frame"].clone();
            fill(&mut all, &new);
            replace(&file, &all.to_string())?;
        }
    }
    fs::write(mark, "")
}

/// What Chrome and Edge begin with, in each profile and for all of them. Edge calls its long welcome
/// "fre", and shows it in place of the first window.
pub fn begin_other(data: &Path) -> io::Result<()> {
    let first = json!({ "browser": { "has_seen_welcome_page": true, "check_default_browser": false } });
    let seen = json!({ "fre": { "has_user_seen_fre": true, "has_user_completed_fre": true, "has_first_visible_browser_session_completed": true } });
    join_bars(data)?;
    let all: std::collections::BTreeSet<PathBuf> = profiles(data).into_iter().chain([data.join("Default")]).collect();
    all.iter().try_for_each(|profile| {
        let mut more = bars(&read(&fs::read_to_string(profile.join("Preferences")).unwrap_or_default()));
        fill(&mut more, &first);
        begin(profile, &more)
    })?;
    add_to(&data.join("Local State"), &seen)?;
    let mark = data.join("First Run");
    if mark.exists() { Ok(()) } else { fs::write(mark, "") }
}

fn first_settings() -> Value {
    read(&fs::read_to_string(FIRST_SETTINGS).unwrap_or_default())
}

/// Whether Brave asks after signing in somewhere if it should keep the password.
pub fn offers_passwords() -> bool {
    let all = read(&fs::read_to_string(data().join("Default/Preferences")).unwrap_or_default());
    all["credentials_enable_service"] != false
}

/// Brave writes its settings when it closes, so it must not be open.
pub fn offer_passwords(on: bool) -> io::Result<()> {
    if runs() {
        return Err(io::Error::other("First close Brave"));
    }
    let profiles = fs::read_dir(data())?.flatten().map(|entry| entry.path().join("Preferences"));
    for file in profiles.filter(|file| file.is_file()) {
        let mut all = read(&fs::read_to_string(&file)?);
        all["credentials_enable_service"] = on.into();
        replace(&file, &all.to_string())?;
    }
    Ok(())
}

/// "Continue where you left off", in the profile of the user. Without it, Brave ends every sign-in that
/// a site made only for as long as the browser is open. Not while Brave is open, as above.
pub fn go_on_where_it_stopped(on: bool) -> io::Result<()> {
    if runs() {
        return Err(io::Error::other("Close Brave first"));
    }
    // Also in the profiles that came from another browser.
    let others = fs::read_dir(data()).into_iter().flatten().flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with("Profile ")).map(|entry| entry.path());
    std::iter::once(data().join("Default")).chain(others).try_for_each(|profile| go_on_in(&profile, on))
}

/// Makes a profile with a name of its own for what comes from another browser.
pub fn begin_profile(folder: &Path, name: &str) -> io::Result<()> {
    if folder.join("Preferences").exists() {
        return Ok(());
    }
    begin(folder, &json!({ "profile": { "name": name, "using_default_name": false } }))
}

fn go_on_in(profile: &Path, on: bool) -> io::Result<()> {
    // The numbers of Brave: the last pages, and a new tab.
    let (last, new_tab) = (1, 5);
    let file = profile.join("Preferences");
    let mut all = read(&fs::read_to_string(&file).unwrap_or_default());
    if !all["session"].is_object() {
        all["session"] = json!({});
    }
    all["session"]["restore_on_startup"] = if on { last } else { new_tab }.into();
    fs::create_dir_all(profile)?;
    replace(&file, &all.to_string())
}

/// Makes the profile of a web app, if there is none.
pub fn begin_app(profile: &str, name: &str) -> io::Result<()> {
    let folder = data().join(profile);
    if folder.join("Preferences").exists() {
        return Ok(());
    }
    // It has no tabs that could stand beside the buttons.
    let bar = json!({ "browser": { "custom_chrome_frame": false }, "extensions": { "theme": { "system_theme": 0 } } });
    let mut first = json!({ "profile": { "name": name, "using_default_name": false } });
    fill(&mut first, &bar);
    fill(&mut first, &first_settings());
    begin(&folder, &first)
}

/// Takes away the notes about the process that had these profiles open, for when it is gone. A power cut
/// leaves them there. With another name of the computer in them, Brave would ask who uses the profile.
pub fn forget_lock(profiles: &Path) {
    for name in ["SingletonLock", "SingletonCookie", "SingletonSocket"] {
        let _ = fs::remove_file(profiles.join(name));
    }
}

/// Before Brave there was Chromium. Both keep the same files, so Brave goes on with its data: the
/// bookmarks, the history and all sign-ins, also those of the web apps.
fn adopt(old: &Path, new: &Path, first: &Value) -> io::Result<()> {
    forget_lock(old);
    if let Some(parent) = new.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(old, new)?;
    for profile in fs::read_dir(new)?.flatten().map(|entry| entry.path()) {
        if profile.join("Preferences").is_file() {
            begin(&profile, first)?;
        }
    }
    Ok(())
}

fn prepare_in(old: &Path, new: &Path, first: &Value) -> io::Result<()> {
    if !new.exists() && old.join("Local State").is_file() {
        adopt(old, new, first)?;
    }
    let own = new.join("Default");
    if own.join("Preferences").exists() { Ok(()) } else { begin(&own, first) }
}

/// Runs when the desktop starts. No Brave of the user is open then.
pub fn prepare() {
    if let Err(error) = prepare_in(&home().join(".config/chromium"), &data(), &first_settings()) {
        eprintln!("The settings of Brave were not prepared: {error}");
    }
    if !runs() {
        forget_lock(&data());
        if let Err(error) = join_bars(&data()) {
            eprintln!("Brave keeps the title bar of the system: {error}");
        }
    }
    let _ = erase(&home().join(".cache/chromium"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brave_goes_on_where_it_stopped() {
        let profile = std::env::temp_dir().join(format!("uos-go-on-{}", std::process::id()));
        let now = || read(&fs::read_to_string(profile.join("Preferences")).unwrap());
        go_on_in(&profile, true).unwrap();
        assert_eq!(now(), json!({ "session": { "restore_on_startup": 1 } }));
        fs::write(profile.join("Preferences"), r#"{"a":1,"session":{"b":2,"restore_on_startup":1}}"#).unwrap();
        go_on_in(&profile, false).unwrap();
        assert_eq!(now(), json!({ "a": 1, "session": { "b": 2, "restore_on_startup": 5 } }));
        fs::remove_dir_all(profile).unwrap();
    }

    #[test]
    fn the_shell_is_not_the_brave_of_the_user() {
        let brave = Path::new(PROGRAM);
        assert!(is_it(brave, "/opt/brave.com/brave/brave\0--app=https://x.y/\0"));
        assert!(is_it(Path::new("/opt/brave.com/brave/brave (deleted)"), "brave\0"));
        assert!(!is_it(brave, "brave\0--user-data-dir=/home/a/.config/universal-os/shell\0--kiosk\0"));
        assert!(!is_it(brave, "brave\0--type=gpu-process\0"));
        assert!(!is_it(brave, "brave --type=renderer --user-data-dir=/home/a/x\0\0\0"));
        assert!(!is_it(Path::new("/usr/bin/foot"), "foot\0"));
    }

    #[test]
    fn browsers_get_their_buttons_beside_the_tabs_once() {
        let data = std::env::temp_dir().join(format!("uos-other-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        for (folder, text) in [
            ("Profile 1", r#"{"browser":{"custom_chrome_frame":false,"y":2}}"#),
            ("Profile 2", r#"{"browser":{"custom_chrome_frame":true},"x":1}"#),
            ("Profile 3", r#"{"browser":{"custom_chrome_frame":false},"extensions":{"theme":{"id":"abc"}}}"#),
            ("app-web-x", r#"{"browser":{"custom_chrome_frame":false}}"#),
        ] {
            fs::create_dir_all(data.join(folder)).unwrap();
            fs::write(data.join(folder).join("Preferences"), text).unwrap();
        }
        fs::create_dir_all(data.join("Safe Browsing")).unwrap();
        begin_other(&data).unwrap();
        let settings = |name: &str| read(&fs::read_to_string(data.join(name)).unwrap());
        let bars = |name: &str| {
            let all = settings(&format!("{name}/Preferences"));
            (all["browser"]["custom_chrome_frame"].clone(), all["extensions"]["theme"]["system_theme"].clone())
        };
        assert_eq!((bars("Default"), bars("Profile 1")), ((json!(true), json!(1)), (json!(true), json!(1))));
        // The person chose these: their own colors, and a theme.
        assert_eq!((bars("Profile 2"), bars("Profile 3")), ((json!(true), Value::Null), (json!(false), Value::Null)));
        assert_eq!(bars("app-web-x"), (json!(false), Value::Null));
        assert_eq!((settings("Profile 2/Preferences")["x"].clone(), settings("Local State")["fre"]["has_user_seen_fre"].clone()), (json!(1), json!(true)));
        assert!(data.join("First Run").exists() && !data.join("Safe Browsing/Preferences").exists());

        // Whoever takes the bar of the system back keeps it.
        let takes_it_back = |name: &str| fs::write(data.join(name).join("Preferences"), r#"{"browser":{"custom_chrome_frame":false}}"#).unwrap();
        takes_it_back("Profile 1");
        begin_other(&data).unwrap();
        assert_eq!(bars("Profile 1"), (json!(false), Value::Null));
        // Also in a browser that is new here.
        fs::remove_dir_all(&data).unwrap();
        begin_other(&data).unwrap();
        assert_eq!(bars("Default"), (json!(true), json!(1)));
        takes_it_back("Default");
        begin_other(&data).unwrap();
        assert_eq!(bars("Default"), (json!(false), Value::Null));
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn only_missing_settings_are_added() {
        let mut all = json!({ "a": { "b": 1 }, "c": 2 });
        fill(&mut all, &json!({ "a": { "b": 5, "d": 3 }, "c": { "x": 1 }, "e": [1] }));
        assert_eq!(all, json!({ "a": { "b": 1, "d": 3 }, "c": 2, "e": [1] }));
        assert_eq!(read("[1]"), json!({}));
        assert_eq!(read(""), json!({}));
    }

    #[test]
    fn brave_goes_on_with_the_data_of_chromium() {
        let home = std::env::temp_dir().join(format!("uos-engine-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let (old, new) = (home.join("chromium"), home.join("BraveSoftware/Brave-Browser"));
        for (file, text) in [
            ("Local State", "{}"), ("SingletonCookie", "1"), ("Default/Preferences", r#"{"browser":{"x":1}}"#), ("Default/History", "h"),
            ("app-web-x/Preferences", r#"{"browser":{"custom_chrome_frame":true}}"#), ("Safe Browsing/list", "l"),
        ] {
            fs::create_dir_all(old.join(file).parent().unwrap()).unwrap();
            fs::write(old.join(file), text).unwrap();
        }
        let first = json!({ "browser": { "custom_chrome_frame": false } });
        let settings = |profile: &str| read(&fs::read_to_string(new.join(profile).join("Preferences")).unwrap());
        prepare_in(&old, &new, &first).unwrap();
        assert!(!old.exists() && !new.join("SingletonCookie").exists() && !new.join("Safe Browsing/Preferences").exists());
        assert_eq!(fs::read_to_string(new.join("Default/History")).unwrap(), "h");
        assert_eq!(settings("Default"), json!({ "browser": { "x": 1, "custom_chrome_frame": false } }));
        assert_eq!(settings("app-web-x")["browser"]["custom_chrome_frame"], true);

        // The second start changes nothing, and never touches a Chromium beside it.
        fs::write(new.join("Default/Preferences"), "{}").unwrap();
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("Local State"), "{}").unwrap();
        prepare_in(&old, &new, &first).unwrap();
        assert_eq!(settings("Default"), json!({}));
        assert!(old.join("Local State").exists());

        fs::remove_dir_all(&home).unwrap();
        prepare_in(&old, &new, &first).unwrap();
        assert_eq!(settings("Default"), first);
        fs::remove_dir_all(home).unwrap();
    }
}
