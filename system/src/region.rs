//! The language and the formats of real apps. The page decides which countries they are, and this
//! gives them to every app that starts. What the C library needs for it is made at the first use:
//! the image only has the plain "C.UTF-8".

use crate::extras::{self, FORMATS};
use crate::files::{home, why};
use crate::owner;
use crate::run::{run, set_words, Answer};
use crate::safe;
use crate::session;
use crate::socket::ask;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// One file for each language of the shell except English. See shell/src/core/language.js.
const LANGUAGES: &str = "/usr/share/universal-os/languages";

/// LANG is the language, and the others are what a region has its own way for.
pub const KINDS: [&str; 6] = ["LANG", "LC_TIME", "LC_NUMERIC", "LC_MONETARY", "LC_PAPER", "LC_MEASUREMENT"];

/// Beside what was found for it, the file keeps what the page asked for, so that the page can see
/// whether its last choice arrived.
const WISH: &str = "wish";

fn file() -> PathBuf {
    home().join(".config/universal-os/region.json")
}

/// Where the C library looks for what was made here.
fn made() -> PathBuf {
    home().join(".local/share/universal-os/locale")
}

/// Such as "ar_EG" or "ca_ES".
fn is_name(name: &str) -> bool {
    let is_lower = |text: &str| (2..=3).contains(&text.len()) && text.bytes().all(|letter| letter.is_ascii_lowercase());
    let is_upper = |text: &str| text.len() == 2 && text.bytes().all(|letter| letter.is_ascii_uppercase());
    name.split_once('_').is_some_and(|(language, country)| is_lower(language) && is_upper(country))
}

fn chosen() -> Map<String, Value> {
    let text = fs::read_to_string(file()).unwrap_or_default();
    serde_json::from_str::<Value>(&text).ok().and_then(|value| value.as_object().cloned()).unwrap_or_default()
}

/// What apps get to know. Nothing at all until a region was chosen and its formats are there:
/// a name that the C library does not know would take away even the letters.
fn words(chosen: &Map<String, Value>, made: &Path) -> Vec<(String, String)> {
    let names: Vec<_> = KINDS.iter().filter_map(|kind| Some((*kind, chosen.get(*kind)?.as_str()?))).collect();
    let is_ready = |name: &str| is_name(name) && made.join(format!("{name}.utf8/LC_TIME")).is_file();
    if names.is_empty() || !names.iter().all(|(_, name)| is_ready(name)) {
        return Vec::new();
    }
    let mut words: Vec<_> = names.iter().map(|(kind, name)| ((*kind).to_owned(), format!("{name}.UTF-8"))).collect();
    words.push(("LOCPATH".into(), made.to_string_lossy().into_owned()));
    words
}

/// Before the shell and its browser start, so they have it too.
pub fn prepare() {
    let words = words(&chosen(), &made());
    for (name, value) in &words {
        std::env::set_var(name, value);
    }
    set_words(words);
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    match name {
        "region.state" => {
            let chosen = chosen();
            Ok(json!({ "ready": !words(&chosen, &made()).is_empty(), "wish": chosen.get(WISH) }))
        }
        "region.language" => language(args.first().and_then(Value::as_str).unwrap_or_default()),
        "region.set" if args.first().is_some_and(Value::is_null) => forget(),
        "region.set" => set(args.first().unwrap_or(&Value::Null)),
        _ => Err(format!("Unknown request: {name}")),
    }
}

fn is_language(id: &str) -> bool {
    (2..=8).contains(&id.len()) && id.bytes().all(|letter| letter.is_ascii_lowercase() || letter == b'-')
}

/// The texts of the shell. The frames of windows follow the direction of the language.
fn language(id: &str) -> Answer<Value> {
    if !is_language(id) {
        return Err("Unknown language".into());
    }
    let texts = match id {
        "en" => Value::Null,
        _ => {
            let file = fs::read(Path::new(LANGUAGES).join(format!("{id}.json"))).map_err(|_| "This version of the system does not have the language")?;
            serde_json::from_slice(&file).map_err(|error| error.to_string())?
        }
    };
    session::set_turned(texts["dir"] == "rtl")?;
    tell_start(id);
    Ok(texts)
}

/// The page that asks for the password of the disk is in the same language. Nobody waits for it, and
/// the last choice counts.
fn tell_start(id: &str) {
    static NEWEST: Mutex<String> = Mutex::new(String::new());
    static ONE: Mutex<()> = Mutex::new(());
    if !owner::is_installed() {
        return;
    }
    *NEWEST.lock().unwrap() = id.to_owned();
    std::thread::spawn(|| {
        let _one = ONE.lock().unwrap();
        let id = NEWEST.lock().unwrap().clone();
        if let Err(reason) = ask(owner::KEEPER, &json!({ "ask": "start-language", "language": id }), |_| ()) {
            eprintln!("The start does not know the language: {reason}");
        }
    });
}

/// `{ LANG: ["en_US"], LC_TIME: ["ar_EG", "en_GB"], …, clock: "12h" }`. Of each list, the first one
/// that exists is taken.
fn set(wish: &Value) -> Answer<Value> {
    let lists = KINDS.map(|kind| {
        let list: Vec<&str> = wish[kind].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|name| is_name(name)).collect();
        (kind, list)
    });
    if lists.iter().any(|(_, list)| list.is_empty()) {
        return Err("Unknown region".into());
    }
    let sources = extras::get(&FORMATS)?.join("share/i18n");
    let mut chosen = Map::new();
    for (kind, list) in lists {
        let name = list.into_iter().find(|name| sources.join("locales").join(name).is_file()).ok_or("The formats of this region are not known")?;
        make(name, &sources)?;
        chosen.insert(kind.into(), name.into());
    }
    let words = words(&chosen, &made());
    if words.is_empty() {
        return Err("The formats of this region could not be created".into());
    }
    let mut kept = chosen.clone();
    kept.insert(WISH.into(), wish.clone());
    let place = file();
    fs::create_dir_all(place.parent().unwrap_or(&place)).map_err(why)?;
    safe::write(&place, Value::from(kept).to_string().as_bytes(), 0o644).map_err(why)?;
    tell_others(&chosen, &words, wish["clock"].as_str());
    set_words(words);
    Ok(json!({ "ready": true }))
}

/// What apps get when they shall not follow the region. The bridge itself may have started with a
/// region, and what is not named here would go on to every app. An empty name counts as none.
fn plain() -> Vec<(String, String)> {
    let rest = KINDS.iter().filter(|kind| **kind != "LANG").chain(&["LOCPATH"]);
    [("LANG".into(), "C.UTF-8".into())].into_iter().chain(rest.map(|kind| ((*kind).to_owned(), String::new()))).collect()
}

/// Apps get the plain formats again.
fn forget() -> Answer<Value> {
    match fs::remove_file(file()) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(why(error)),
        _ => {}
    }
    let words = plain();
    tell_bus(&words);
    set_words(words);
    Ok(json!({ "ready": false }))
}

fn make(name: &str, sources: &Path) -> Answer<()> {
    let target = made().join(format!("{name}.utf8"));
    if target.join("LC_TIME").is_file() {
        return Ok(());
    }
    fs::create_dir_all(made()).map_err(why)?;
    let path = format!("I18NPATH={}", sources.display());
    let source = sources.join("locales").join(name);
    let new = made().join(format!("{name}.new"));
    let _ = fs::remove_dir_all(&new);
    // It warns about small things in many of them and makes them all the same.
    let done = run("env", &[&path, "localedef", "--no-archive", "--force", "-i", &source.to_string_lossy(), "-f", "UTF-8", &format!("{}/", new.display())], 90);
    if !new.join("LC_TIME").is_file() {
        return Err(done.err().unwrap_or_else(|| "The formats of this region could not be created".into()));
    }
    fs::rename(new, target).map_err(why)
}

/// Apps that D-Bus starts.
fn tell_bus(words: &[(String, String)]) {
    let pairs: Vec<String> = words.iter().map(|(name, value)| format!("{name}={value}")).collect();
    let args = [&["--systemd"], pairs.iter().map(String::as_str).collect::<Vec<_>>().as_slice()].concat();
    let _ = run("dbus-update-activation-environment", &args, 10);
}

/// Apps that D-Bus starts, those from Flathub, and the clocks of GTK.
fn tell_others(chosen: &Map<String, Value>, words: &[(String, String)], clock: Option<&str>) {
    tell_bus(words);
    if let Some(format @ ("12h" | "24h")) = clock {
        let _ = run("gsettings", &["set", "org.gnome.desktop.interface", "clock-format", format], 5);
    }
    // Their translations come with the next update of each app.
    let mut languages: Vec<&str> = KINDS.iter().filter_map(|kind| chosen.get(*kind)?.as_str()?.split('_').next()).collect();
    languages.push("en");
    crate::store::set_languages(languages.into_iter().map(str::to_owned).collect());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_files_of_languages_are_read() {
        assert!(is_language("ar") && is_language("pt-br"));
        for id in ["", "a", "../ar", "ar/x", "AR", "ar.json"] {
            assert!(!is_language(id), "{id}");
        }
        assert!(language("../../../etc/passwd").is_err());
    }

    #[test]
    fn only_names_of_languages_and_countries_are_taken() {
        for name in ["ar_EG", "en_US", "fil_PH"] {
            assert!(is_name(name), "{name}");
        }
        for name in ["", "ar", "AR_eg", "../x_EG", "ar_EG.UTF-8", "ar_EG/..", "a_EG", "ar_EGY"] {
            assert!(!is_name(name), "{name}");
        }
        assert!(set(&json!({ "LANG": ["../../etc"] })).is_err());
    }

    #[test]
    fn plain_formats_take_the_place_of_every_word_of_a_region() {
        let plain = plain();
        for kind in KINDS.iter().chain(&["LOCPATH"]) {
            let (_, value) = plain.iter().find(|(name, _)| name == kind).unwrap();
            assert_eq!(value, if *kind == "LANG" { "C.UTF-8" } else { "" }, "{kind}");
        }
    }

    #[test]
    fn apps_hear_nothing_until_everything_is_there() {
        let made = std::env::temp_dir().join(format!("uos-region-{}", std::process::id()));
        let chosen: Map<String, Value> = KINDS.iter().map(|kind| ((*kind).to_owned(), Value::from("ar_EG"))).collect();
        assert!(words(&chosen, &made).is_empty());
        fs::create_dir_all(made.join("ar_EG.utf8")).unwrap();
        fs::write(made.join("ar_EG.utf8/LC_TIME"), "").unwrap();
        let words = words(&chosen, &made);
        assert_eq!(words.len(), KINDS.len() + 1);
        assert_eq!(words[1], ("LC_TIME".into(), "ar_EG.UTF-8".into()));
        assert!(super::words(&Map::new(), &made).is_empty());
        let mut kept = chosen;
        kept.insert(WISH.into(), json!({ "LANG": ["ar_EG"], "clock": "12h" }));
        assert_eq!(super::words(&kept, &made), words);
        fs::remove_dir_all(made).unwrap();
    }
}
