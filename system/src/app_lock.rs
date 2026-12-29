//! Apps with a password. One password and one recovery key are for all of them.
//!
//! For an app from Flathub this can be real protection: its data lies in a locked folder (see
//! vault/), which is only open while the app runs. For every other app it is a question at the
//! door: the shell asks before the app opens, and its files stay as they are. The page says which
//! of the two an app has.
//!
//! The password itself is kept nowhere. It opens a random secret, and that secret is what the
//! folders of the apps are locked with. So another password changes one small file, and never the
//! data. The recovery key opens the same secret, and every folder by itself too.

use crate::apps;
use crate::files::{home, why};
use crate::notices;
use crate::recovery_key::Key;
use crate::run::Answer;
use crate::vault::cipher::Fail;
use crate::vault::{self, attempt, check_new, keep, Secret, WRONG_KEY, WRONG_PASSWORD};
use crate::sealed::{hex, random, seal, stretch, unhex, unseal, wrap};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once};
use std::time::{Duration, Instant};

pub const CLOSED: &str = "This app is locked. First unlock it with its password";
const NONE: &str = "There is no password for apps yet";
const DAMAGED: &str = "The file that contains the password for apps is damaged";
/// So long an app has to appear after it was unlocked, before its data is closed again.
const PATIENCE: Duration = Duration::from_secs(90);

/* ---------- Wrapping the secret ---------- */

/// What the password and the recovery key open.
struct Safe {
    secret: [u8; 32],
    /// The recovery key, for the folder of the next app that gets a password.
    key: String,
}

impl Safe {
    /// The password of the folders. gocryptfs reads it as a line of text.
    fn password(&self) -> String {
        hex(&self.secret)
    }
}

fn unwrap(file: &Value, what: &str, password: &str) -> Result<Safe, Fail> {
    let part = &file[what];
    let damaged = || Fail::Other(DAMAGED.into());
    let salt = part["salt"].as_str().and_then(unhex).ok_or_else(damaged)?;
    let rounds = part["rounds"].as_u64().filter(|rounds| (1..=20_000_000).contains(rounds)).ok_or_else(damaged)?;
    let key = stretch(password, &salt, rounds as u32);
    let secret = unseal(&key, what, part["box"].as_str().unwrap_or_default()).ok_or(Fail::Password)?;
    let secret: [u8; 32] = secret.try_into().map_err(|_| damaged())?;
    let key = unseal(&secret, "key", file["key"].as_str().unwrap_or_default()).and_then(|key| String::from_utf8(key).ok());
    Ok(Safe { secret, key: key.ok_or_else(damaged)? })
}

/* ---------- What is kept ---------- */

/// One file and a copy of it. Without both, only the recovery key opens the data of the apps.
fn places() -> [PathBuf; 2] {
    [home().join(".config/universal-os/app-lock.json"), home().join(".local/share/universal-os/app-lock.json")]
}

static WRITING: Mutex<()> = Mutex::new(());

/// The file, or nothing when no app ever got a password. What was read last also counts when the
/// files are damaged later.
fn read() -> Option<Value> {
    static LAST: Mutex<Option<Value>> = Mutex::new(None);
    let places = places();
    let mut last = LAST.lock().unwrap();
    match whole(&places) {
        Some(file) => *last = Some(file),
        None if !is_damaged(&places) => *last = None,
        None if last.is_none() => {
            static TOLD: Once = Once::new();
            TOLD.call_once(|| notices::say("The password for apps does not work", "The file that contains the password for apps is damaged. Apps with a password now open without asking for it. Encrypted data remains encrypted, and the recovery key opens it"));
        }
        None => {}
    }
    last.clone()
}

fn whole(places: &[PathBuf]) -> Option<Value> {
    let load = |place: &PathBuf| serde_json::from_slice::<Value>(&std::fs::read(place).ok()?).ok();
    places.iter().filter_map(load).find(|file| file["password"].is_object() && file["apps"].is_object())
}

fn is_damaged(places: &[PathBuf]) -> bool {
    whole(places).is_none() && places.iter().any(|place| place.exists())
}

fn write(file: &Value) -> Answer<()> {
    places().iter().try_for_each(|place| keep(place, &file.to_string()))
}

fn change(change: impl FnOnce(&mut Value) -> Answer<()>) -> Answer<()> {
    let _one = WRITING.lock().unwrap();
    let mut file = read().ok_or(NONE)?;
    change(&mut file)?;
    write(&file)
}

fn locked_apps(file: &Value) -> Vec<String> {
    file["apps"].as_object().into_iter().flatten().map(|(id, _)| id.clone()).collect()
}

/// Asks again "close" (each time the app was closed), "lock" (after the screen was locked), or
/// after so many minutes. The page counts the minutes, because it knows what is in front.
fn again(file: &Value) -> Value {
    match &file["again"] {
        Value::Number(minutes) => minutes.as_u64().unwrap_or(5).clamp(1, 1440).into(),
        Value::String(word) if word == "lock" => "lock".into(),
        _ => "close".into(),
    }
}

/// The name of an app in the shell, such as "notes", "linux-org.gimp.GIMP" or "web-whatsapp".
fn good(id: &str) -> Answer<&str> {
    let safe = |letter: u8| letter.is_ascii_alphanumeric() || b"-_.+".contains(&letter);
    if id.is_empty() || id.len() > 200 || !id.bytes().all(safe) {
        return Err("This is not an app".into());
    }
    // They are the way to everything else, and to the place where a password is taken away.
    if ["files", "settings", "apps", "about", "setup"].contains(&id) {
        return Err("This app cannot be locked. Lock a folder instead".into());
    }
    Ok(id)
}

/* ---------- The data of an app ---------- */

/// Where an app from Flathub keeps everything. Other apps share their place with something else.
fn data_of(id: &str) -> Option<(String, PathBuf)> {
    let name = apps::good_id(id.strip_prefix("linux-")?).ok()?;
    // Editors of code keep a second folder, which they need in its usual place.
    if crate::code_editor::own_data(name).is_some() {
        return None;
    }
    let home = home().canonicalize().ok()?;
    Some((name.into(), home.join(".var/app").join(name)))
}

fn runs(name: &str) -> bool {
    apps::open_now().contains(name)
}

/* ---------- Which apps are open ---------- */

struct Open {
    since: Instant,
    /// It was seen running, so its end means that the user closed it.
    ran: bool,
}

static OPEN: Mutex<Option<HashMap<String, Open>>> = Mutex::new(None);

fn with_open<T>(work: impl FnOnce(&mut HashMap<String, Open>) -> T) -> T {
    work(OPEN.lock().unwrap().get_or_insert_with(HashMap::new))
}

fn is_open(id: &str) -> bool {
    with_open(|open| open.contains_key(id))
}

/// Before an app starts, whoever asks for it. The second line of the reason is for the page.
pub fn may_start(id: &str) -> Answer<()> {
    let is_locked = read().is_some_and(|file| file["apps"][id].is_object());
    if is_locked && !is_open(id) { Err(format!("{CLOSED}\n{id}")) } else { Ok(()) }
}

/// Before the page gets what it asked for. Every request that starts or removes an app is here.
pub fn check(name: &str, args: &[Value]) -> Answer<()> {
    let text = |at: usize| args.get(at).and_then(Value::as_str).unwrap_or_default();
    match name {
        "apps.launch" | "apps.remove" if text(0).starts_with(crate::other_apps::START) => may_start(text(0)),
        // Names at Flathub have dots, and those of our own apps do not.
        "apps.launch" | "apps.remove" if text(0).contains('.') => may_start(&format!("linux-{}", text(0))),
        "apps.launch" | "apps.act" | "office.open" | "wine.launch" | "wine.open" | "wine.remove" | "web.remove" => may_start(text(0)),
        "files.terminal" | "terminal.again" => may_start("terminal"),
        "android.launch" | "android.remove" => may_start(&format!("android-{}", text(0))),
        "web.launch" => may_start(text(1)),
        _ => Ok(()),
    }
}

/* ---------- What the page asks ---------- */

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let id = args.first().and_then(Value::as_str).unwrap_or_default();
    let first = args.first().unwrap_or(&Value::Null);
    let about = args.get(1).unwrap_or(&Value::Null);
    match name {
        "applock.list" => return Ok(list()),
        "applock.start" => start(first)?,
        "applock.add" => add(good(id)?, about)?,
        "applock.remove" => remove(id, about)?,
        "applock.open" => open(id, about)?,
        "applock.close" => close(id),
        "applock.again" => change(|file| {
            file["again"] = first.clone();
            file["again"] = again(file);
            Ok(())
        })?,
        "applock.password" => new_password(first)?,
        "applock.newKey" => new_key(first)?,
        "applock.gone" => gone(id)?,
        _ => return Err(format!("Unknown request: {name}")),
    }
    vault::tell(json!({ "apps": true }));
    Ok(Value::Null)
}

fn list() -> Value {
    let Some(file) = read() else { return json!({ "set": false, "again": "close", "apps": [] }) };
    let view = |id: String| {
        let data = data_of(&id).and_then(|(_, folder)| vault::state(&folder));
        json!({ "id": id, "open": is_open(&id), "data": data })
    };
    json!({ "set": true, "again": again(&file), "apps": locked_apps(&file).into_iter().map(view).collect::<Vec<_>>() })
}

/// { password, key, again }: the first password for apps. The page has shown the key already.
fn start(about: &Value) -> Answer<()> {
    let password = check_new(about["password"].as_str().unwrap_or_default())?;
    let key = Key::read(about["key"].as_str().unwrap_or_default())?;
    let secret = random::<32>()?;
    let mut file = json!({
        "password": wrap(&secret, "password", password)?, "recovery": wrap(&secret, "recovery", key.passphrase())?,
        "key": seal(&secret, "key", key.passphrase().as_bytes())?, "again": about["again"], "apps": {},
    });
    file["again"] = again(&file);
    let _one = WRITING.lock().unwrap();
    // Another secret would close the data of the apps for ever.
    if read().is_some() {
        return Err("There is already a password for apps".into());
    }
    if places().iter().any(|place| place.exists()) {
        return Err(DAMAGED.into());
    }
    write(&file)
}

/// Opens the secret with { password } or { key }. Wrong ones get slower, as for a folder.
fn enter(about: &Value) -> Answer<Safe> {
    let secret = Secret::read(about)?;
    let file = read().ok_or(NONE)?;
    let what = if secret.is_key { "recovery" } else { "password" };
    let safe = attempt(Path::new("apps"), secret.is_key, || unwrap(&file, what, &secret.text));
    safe.map_err(|reason| match reason.as_str() {
        WRONG_PASSWORD => "This is not the password for apps".into(),
        WRONG_KEY => "This is not the recovery key for apps".into(),
        _ => reason,
    })
}

/// { password or key, encrypt }: from now on the app asks. With `encrypt` its data is locked too.
fn add(id: &str, about: &Value) -> Answer<()> {
    let safe = enter(about)?;
    let data = data_of(id).filter(|_| about["encrypt"] == true);
    if let Some((name, folder)) = &data {
        if runs(name) {
            return Err("First quit the app. Its data cannot be encrypted while it runs".into());
        }
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(folder).map_err(why)?;
    }
    let is_new = read().is_some_and(|file| !file["apps"][id].is_object());
    // The app is in the list before its data is locked. A crash between the two leaves an app that
    // asks, and never data that nobody asks for.
    change(|file| Ok(drop(apps_of(file).insert(id.into(), json!({})))))?;
    if let Some((_, folder)) = data.filter(|(_, folder)| vault::state(folder).is_none()) {
        if let Err(reason) = vault::lock_data(&folder, &safe.password(), &safe.key) {
            if is_new && vault::state(&folder).is_none() {
                change(|file| Ok(drop(apps_of(file).remove(id))))?;
            }
            return Err(reason);
        }
    }
    Ok(())
}

fn apps_of(file: &mut Value) -> &mut Map<String, Value> {
    file["apps"].as_object_mut().expect("it was checked when it was read")
}

/// { password or key }: the app opens like every other one again, and its data is plain.
fn remove(id: &str, about: &Value) -> Answer<()> {
    let safe = enter(about)?;
    if let Some((name, folder)) = data_of(id).filter(|(_, folder)| vault::state(folder).is_some()) {
        if runs(&name) {
            return Err("First quit the app. Its data cannot be changed while it runs".into());
        }
        vault::free_data(&folder, &safe.password())?;
    }
    change(|file| Ok(drop(apps_of(file).remove(id))))?;
    with_open(|open| drop(open.remove(id)));
    Ok(())
}

/// { password or key }: until it is closed. See `again`.
fn open(id: &str, about: &Value) -> Answer<()> {
    let safe = enter(about)?;
    if let Some((_, folder)) = data_of(id).filter(|(_, folder)| vault::state(folder).is_some()) {
        vault::open_data(&folder, &safe.password())?;
    }
    with_open(|open| drop(open.insert(id.into(), Open { since: Instant::now(), ran: false })));
    mind();
    Ok(())
}

/// The app asks again. Its data stays open for as long as it still runs.
fn close(id: &str) {
    with_open(|open| drop(open.remove(id)));
    if let Some((name, folder)) = data_of(id).filter(|(_, folder)| vault::state(folder) == Some("open")) {
        if !runs(&name) {
            let _ = vault::close_data(&folder);
        }
    }
}

/// { password or key, new }: with the recovery key it also helps when the password is forgotten.
fn new_password(about: &Value) -> Answer<()> {
    let new = check_new(about["new"].as_str().unwrap_or_default())?;
    let wrapped = wrap(&enter(about)?.secret, "password", new)?;
    change(|file| {
        file["password"] = wrapped;
        Ok(())
    })
}

/// { password, new }: another recovery key. The folders come first: when this stops in between, the
/// password still opens everything, and doing it again ends it.
fn new_key(about: &Value) -> Answer<()> {
    let new = Key::read(about["new"].as_str().unwrap_or_default())?;
    let safe = enter(about)?;
    let ids = read().map(|file| locked_apps(&file)).unwrap_or_default();
    for (name, folder) in ids.iter().filter_map(|id| data_of(id)) {
        if vault::state(&folder) == Some("open") && (runs(&name) || vault::close_data(&folder).is_err()) {
            return Err("First quit the locked apps".into());
        }
        if vault::state(&folder).is_some() {
            vault::new_data_key(&folder, &safe.password(), new.passphrase())?;
        }
    }
    let wrapped = wrap(&safe.secret, "recovery", new.passphrase())?;
    let sealed = seal(&safe.secret, "key", new.passphrase().as_bytes())?;
    change(|file| {
        file["recovery"] = wrapped;
        file["key"] = sealed.into();
        Ok(())
    })
}

/// The app was removed. When its data was kept, it asks again as soon as it comes back.
fn gone(id: &str) -> Answer<()> {
    may_start(id)?;
    if data_of(id).is_some_and(|(_, folder)| folder.exists()) || read().is_none() {
        return Ok(());
    }
    change(|file| Ok(drop(apps_of(file).remove(id))))
}

/* ---------- Closing by itself ---------- */

/// The screen is locked, or the computer goes to sleep.
pub fn close_all() {
    let open: Vec<String> = with_open(|open| open.drain().map(|(id, _)| id).collect());
    if open.is_empty() {
        return;
    }
    open.iter().for_each(|id| close(id));
    vault::tell(json!({ "apps": true }));
}

/// The data of an app must not be in the way when the app and all of its data are removed.
pub fn let_go(name: &str) -> Answer<()> {
    let Some((_, folder)) = data_of(&format!("linux-{name}")) else { return Ok(()) };
    if vault::state(&folder) == Some("open") {
        vault::close_data(&folder)?;
    }
    if vault::state(&folder) == Some("locked") { vault::set_mode(&folder, 0o700) } else { Ok(()) }
}

static MINDED: Mutex<bool> = Mutex::new(false);

/// Closes the data of each app after its end. It only runs while the data of an app is open.
fn mind() {
    if std::mem::replace(&mut *MINDED.lock().unwrap(), true) {
        return;
    }
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_secs(4));
        let mut is_minded = MINDED.lock().unwrap();
        let file = read().unwrap_or(Value::Null);
        let with_data = |id: String| data_of(&id).map(|(name, folder)| (id, name, folder));
        let shown: Vec<_> = locked_apps(&file).into_iter().filter_map(with_data)
            .filter(|(_, _, folder)| vault::state(folder) == Some("open")).collect();
        if shown.is_empty() {
            *is_minded = false;
            return;
        }
        drop(is_minded);
        let running = apps::open_now();
        for (id, name, folder) in shown {
            let runs = running.contains(&name);
            let stays = with_open(|open| match open.get_mut(&id) {
                Some(app) => {
                    app.ran |= runs;
                    let is_over = !runs && again(&file) == "close" && (app.ran || app.since.elapsed() > PATIENCE);
                    if is_over {
                        open.remove(&id);
                    }
                    !is_over
                }
                None => runs,
            });
            // When something still uses a file, it stays open until the next round.
            if !stays && vault::close_data(&folder).is_ok() {
                vault::tell(json!({ "apps": true }));
            }
        }
    });
}

#[cfg(test)]
pub mod tests {
    use super::*;

    #[test]
    fn only_the_right_password_opens_the_secret() {
        let secret = random::<32>().unwrap();
        let file = |what: &str, password: &str| {
            let mut file = json!({ "key": seal(&secret, "key", b"the key").unwrap() });
            file[what] = wrap(&secret, what, password).unwrap();
            file
        };
        let good = file("password", "open سمسم please");
        let safe = unwrap(&good, "password", "open سمسم please").ok().unwrap();
        assert_eq!((safe.secret, safe.key.as_str(), safe.password().len()), (secret, "the key", 64));
        for wrong in ["", "open سمسم pleas", "open سمسم please "] {
            assert!(matches!(unwrap(&good, "password", wrong), Err(Fail::Password)), "{wrong}");
        }
        assert!(!good.to_string().contains("سمسم") && !good.to_string().contains("the key"));
        // The box of one cannot be put into the place of the other.
        let mut moved = good.clone();
        moved["recovery"] = moved["password"].clone();
        assert!(matches!(unwrap(&moved, "recovery", "open سمسم please"), Err(Fail::Password)));
        // A damaged file is no wrong password.
        for (part, value) in [("salt", json!("zz")), ("rounds", json!(0)), ("rounds", json!(u64::MAX)), ("salt", json!("é"))] {
            let mut bad = good.clone();
            bad["password"][part] = value;
            assert!(matches!(unwrap(&bad, "password", "open سمسم please"), Err(Fail::Other(_))), "{part}");
        }
        // Two files with one password have nothing in common.
        assert_ne!(good["password"]["box"], file("password", "open سمسم please")["password"]["box"]);
    }

    #[test]
    fn a_changed_letter_is_found() {
        let key = random::<32>().unwrap();
        let sealed = seal(&key, "key", b"text").unwrap();
        assert_eq!(unseal(&key, "key", &sealed).unwrap(), b"text");
        for at in 0..sealed.len() {
            let other = if sealed.as_bytes()[at] == b'0' { "1" } else { "0" };
            assert!(unseal(&key, "key", &format!("{}{other}{}", &sealed[..at], &sealed[at + 1..])).is_none(), "{at}");
        }
        assert!(unseal(&key, "key", "").is_none() && unseal(&key, "key", "00").is_none() && unhex("0").is_none());
    }

    #[test]
    fn the_way_to_everything_else_stays_open() {
        for id in ["files", "settings", "", "../x", "a b", "a/b"] {
            assert!(good(id).is_err(), "{id}");
        }
        for id in ["notes", "linux-org.gimp.GIMP", "web-whatsapp", "win-npp", "android-org.telegram.messenger"] {
            assert!(good(id).is_ok(), "{id}");
        }
        assert!(data_of("notes").is_none() && data_of("linux-../../x").is_none() && data_of("web-whatsapp").is_none());
    }

    /// Everything that the page does with a locked app. The test in files.rs calls it.
    pub fn the_whole_way(home: &Path) {
        const PASSWORD: &str = "one for all apps";
        const APP: &str = "linux-org.example.Diary";
        let ask = |name: &str, args: &[Value]| call(&format!("applock.{name}"), args);
        let with = |password: &str| json!({ "password": password });
        let app = |id: &str| list()["apps"].as_array().unwrap().iter().find(|app| app["id"] == id).cloned();
        let launch = |name: &str| check("apps.launch", &[name.into()]);

        assert_eq!(list(), json!({ "set": false, "again": "close", "apps": [] }));
        assert_eq!(ask("add", &["notes".into(), with(PASSWORD)]), Err(NONE.into()));
        let key = Key::new().unwrap().shown();
        assert!(ask("start", &[json!({ "password": "short", "key": key })]).is_err());
        ask("start", &[json!({ "password": PASSWORD, "key": key, "again": 5 })]).unwrap();
        assert!(ask("start", &[json!({ "password": PASSWORD, "key": key })]).is_err(), "the secret is never replaced");
        assert_eq!(list()["again"], 5);
        ask("again", &["close".into()]).unwrap();

        // A question at the door.
        assert!(ask("add", &["notes".into(), with("another one")]).is_err());
        assert!(ask("add", &["settings".into(), with(PASSWORD)]).is_err());
        assert!(may_start("notes").is_ok());
        ask("add", &["notes".into(), with(PASSWORD)]).unwrap();
        ask("add", &["terminal".into(), with(PASSWORD)]).unwrap();
        assert_eq!(may_start("notes"), Err(format!("{CLOSED}\nnotes")));
        assert!(launch("terminal").is_err() && launch("browser").is_ok());
        assert!(check("web.launch", &["https://x".into(), "terminal".into()]).is_err());
        assert!(ask("open", &["notes".into(), with("another one")]).is_err() && may_start("notes").is_err());
        ask("open", &["notes".into(), with(PASSWORD)]).unwrap();
        assert!(may_start("notes").is_ok() && may_start("terminal").is_err());
        ask("close", &["notes".into()]).unwrap();
        assert!(may_start("notes").is_err());
        ask("open", &["notes".into(), json!({ "key": key })]).unwrap();
        close_all();
        assert!(may_start("notes").is_err());

        // One file of the two is enough.
        std::fs::remove_file(&places()[0]).unwrap();
        ask("open", &["notes".into(), with(PASSWORD)]).unwrap();
        std::fs::write(&places()[0], "{ damaged").unwrap();
        ask("password", &[json!({ "password": PASSWORD, "new": "a newer password" })]).unwrap();
        assert!(ask("open", &["notes".into(), with(PASSWORD)]).is_err());
        ask("password", &[json!({ "key": key, "new": PASSWORD })]).unwrap();
        ask("remove", &["notes".into(), with(PASSWORD)]).unwrap();
        assert!(may_start("notes").is_ok() && app("notes").is_none() && app("terminal").is_some());

        if vault::cipher::tests::is_missing() {
            return;
        }
        // Real protection for the data of an app.
        let data = home.join(".var/app/org.example.Diary");
        std::fs::create_dir_all(data.join("config")).unwrap();
        std::fs::write(data.join("config/secret.txt"), "dear diary").unwrap();
        ask("add", &[APP.into(), json!({ "password": PASSWORD, "encrypt": true })]).unwrap();
        assert_eq!(app(APP).unwrap(), json!({ "id": APP, "open": false, "data": "locked" }));
        assert!(!data.join("config").exists() && launch("org.example.Diary").is_err());
        assert!(std::fs::write(data.join("plain.txt"), "x").is_err(), "an app that starts anyway writes nothing plain");
        assert!(vault::call("vault.list", &[]).unwrap()["folders"].as_array().unwrap().iter().all(|folder| folder["name"] != "org.example.Diary"));

        let new = Key::new().unwrap().shown();
        ask("newKey", &[json!({ "password": PASSWORD, "new": new })]).unwrap();
        assert!(ask("open", &[APP.into(), json!({ "key": key })]).is_err(), "the old key opens nothing");
        ask("open", &[APP.into(), json!({ "key": new })]).unwrap();
        assert_eq!(std::fs::read_to_string(data.join("config/secret.txt")).unwrap(), "dear diary");
        std::fs::write(data.join("config/later.txt"), "more").unwrap();
        // While a file is open the data stays, and nothing is cut off.
        let used = std::fs::File::open(data.join("config/later.txt")).unwrap();
        close_all();
        assert_eq!(app(APP).unwrap(), json!({ "id": APP, "open": false, "data": "open" }));
        drop(used);
        ask("close", &[APP.into()]).unwrap();
        assert_eq!(app(APP).unwrap()["data"], "locked");

        // Damage to both files opens nothing that was locked.
        let kept = read().unwrap();
        places().iter().for_each(|place| std::fs::write(place, "{\"apps\":").unwrap());
        assert!(may_start(APP).is_err() && app(APP).is_some());
        write(&kept).unwrap();
        // The recovery key opens the folder by itself, when both files are lost.
        places().iter().for_each(|place| std::fs::remove_file(place).unwrap());
        let alone = Key::read(&new).unwrap();
        vault::free_data_with_key(&data, alone.passphrase()).unwrap();
        assert_eq!(std::fs::read_to_string(data.join("config/later.txt")).unwrap(), "more");
        write(&kept).unwrap();

        ask("add", &[APP.into(), json!({ "password": PASSWORD, "encrypt": true })]).unwrap();
        ask("remove", &[APP.into(), with(PASSWORD)]).unwrap();
        assert!(data.join("config/secret.txt").exists() && app(APP).is_none());

        // Removing the app takes the locked data along.
        ask("add", &[APP.into(), json!({ "password": PASSWORD, "encrypt": true })]).unwrap();
        assert!(check("apps.remove", &["org.example.Diary".into()]).is_err());
        ask("open", &[APP.into(), with(PASSWORD)]).unwrap();
        ask("gone", &[APP.into()]).unwrap();
        assert!(app(APP).is_some(), "it is kept with the data");
        let_go("org.example.Diary").unwrap();
        std::fs::remove_dir_all(&data).unwrap();
        ask("gone", &[APP.into()]).unwrap();
        assert!(app(APP).is_none());
    }
}
