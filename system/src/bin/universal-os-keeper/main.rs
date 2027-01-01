//! Looks after an installed system: the password, the lock of the screen and the updates. Runs as
//! root, and is started by systemd when the shell asks for something. See docs/architecture.md.
//!
//! { "ask": "state" }                        who the user is, and whether the screen is locked
//! { "ask": "lock" }
//! { "ask": "unlock", "password" }
//! { "ask": "check", "password" }           whether it is right. It opens nothing
//! { "ask": "password", "old", "new" }       for the desktop and for the disk together
//! { "ask": "pin", "password", "pin" }       a number that opens the locked screen too, see pin.rs
//! { "ask": "no-pin" }
//! { "ask": "recover", "key", "new" }        the same with the recovery key, and unlocks
//! { "ask": "key" }                          a new recovery key, which opens nothing yet
//! { "ask": "use-key", "key", "password" }   makes it the one of the disk
//! { "ask": "wake", "seconds" }              wakes the computer from sleep in so many seconds
//! { "ask": "updates" }                      what is known about updates and older versions
//! { "ask": "update" }                       starts one now
//! { "ask": "trouble" }                      which services stopped by themselves, or the whole computer, see trouble.rs
//! { "ask": "trouble-log", "unit", "until" } what one of them wrote last, or the kernel for "computer"
//! { "ask": "base" }                         whether the next big Debian is ready, see base.rs
//! { "ask": "base-load" }                    checks this computer and downloads it
//! { "ask": "base-start" }                   the next start of the computer upgrades
//! { "ask": "base-cancel" }                  forgets the download and that start
//! { "ask": "back", "version", "password" }  makes an older version the normal one
//! { "ask": "updates-wait", "for" }          "night", "later", days, or "" to end the waiting
//! { "ask": "updates-set", "automatic", "metered" }  whether they come by themselves
//! { "ask": "files" }                        what is known about earlier versions of files
//! { "ask": "files-set", "on" }              whether they are kept
//! { "ask": "files-keep" }                   keeps one of now
//! { "ask": "files-forget", "password" }     deletes them all
//! { "ask": "homes", "on" }                  /run/homes: all home folders without what is mounted in them
//! { "ask": "start-over-state" }             whether a reset can be taken back
//! { "ask": "start-over", "what", "password" }  "settings", "everything", "undo" or "forget" at the next start, see reset.rs
//! { "ask": "browsers" }                     whether a browser is being added, see browsers.rs
//! { "ask": "add-browser", "browser" }       brings a browser or a tool, see browsers.rs
//! { "ask": "remove-browser", "browser" }    removes one with a window again
//! { "ask": "add-package", "path", "sum", "password" }   installs a .deb, see packages.rs. "browsers" says how far it is
//! { "ask": "remove-package", "package" }    removes one that came as a file
//! { "ask": "windows" }                      the Windows from before that still waits, see windows.rs
//! { "ask": "windows-open", "on" }           shows its files, only for reading
//! { "ask": "windows-compare", "on" }        compares every file that is kept, "off" stops it. "asleep": also
//!                                           when Windows was not shut down and cannot start any more
//! { "ask": "windows-erase", "part", "serial", "size", "password" }   the last yes
//! { "ask": "windows-back", "part", "serial", "size", "password" }    back to Windows, and restarts
//! { "ask": "drivers" }                      what is known about drivers that were installed
//! { "ask": "fix-drivers", "fix": [words] }  installs what helps this computer, see repair.rs
//! { "ask": "drivers-automatic", "on" }      whether free drivers come by themselves
//! { "ask": "driver-code" }                  a new code for the key that Secure Boot asks for
//! { "ask": "firmware", "device" }           looks for new firmware of the computer, or installs it
//!
//! Accounts, see household.rs. "password" is the one of the person who asks.
//! { "ask": "people" }                       who has an account, and what it may do
//! { "ask": "add", "user", "name", "new", "admin", "disk", "password" }
//! { "ask": "remove", "user", "keep", "password" }
//! { "ask": "change", "user", "name", "admin", "password" }   what is left out stays as it is
//! { "ask": "reset", "user", "new", "password" }   a new password for somebody else
//! { "ask": "guest", "on", "password" }
//! { "ask": "automatic", "on", "password" }  whether the first desktop opens without a question
//! { "ask": "face", "picture" }              the picture of the person who asks
//! { "ask": "leave" }                        ends the own desktop, and asks who is next
//! { "ask": "keys", "slow", "bounce" }       milliseconds, see slow_keys.rs
//!
//! Limits for accounts that do not manage the computer, see family.rs. Only for who does.
//! { "ask": "family" }                       everybody with their limits, and how the time was used
//! { "ask": "family-set", "user", "rules" }
//! { "ask": "family-more", "user", "minutes" }   some more time today
//!
//! On the locked screen "unlock" can name another "user", whose desktop is then shown. The guest
//! needs no password. With "new-pin", for somebody who forgot the PIN, only the password counts, and
//! the PIN is set before the desktop opens. "check" takes a "user" too.
//!
//! universal-os-keeper --update: the work of the update service
//! universal-os-keeper --first: updates and drivers while the system is being installed
//! universal-os-keeper --base: checks and downloads the next big Debian
//! universal-os-keeper --base-offline: puts it in, in a start that does nothing else
//! universal-os-keeper --drivers: the work of the driver service
//! universal-os-keeper --browser: the work of the service that adds a browser or a package
//! universal-os-keeper --trial: watches the first start after a change
//! universal-os-keeper --carry: takes the last settings along after going back
//! universal-os-keeper --files: keeps a version of everybody's files, once an hour
//! universal-os-keeper --reset: does the reset that was asked for, before the desktop starts
//! universal-os-keeper --family: counts a minute for everybody with limits whose desktop is open
//! universal-os-keeper --back <user>: shows the first desktop, because the one of this user does not start
//! universal-os-keeper --keys: leaves out keys that were hit by mistake
//! universal-os-keeper --hardware: writes down what the kernel said about drivers, and chooses how
//! a computer restarts that would get stuck

mod account;
#[path = "../../asleep.rs"]
mod asleep;
#[path = "../../base64.rs"]
mod base64;
mod base;
mod browsers;
mod carry;
#[allow(dead_code)]
#[path = "../universal-os-warden/choices.rs"]
mod choices;
#[allow(dead_code)]
#[path = "../../deb.rs"]
mod deb;
#[path = "../../driver_tables.rs"]
mod driver_tables;
#[allow(dead_code)]
#[path = "../../drivers.rs"]
mod drivers;
#[allow(dead_code)]
#[path = "../../hardware.rs"]
mod hardware;
mod family;
#[allow(dead_code)]
#[path = "../../folder.rs"]
mod folder;
#[path = "../../has_windows.rs"]
#[allow(dead_code)]
mod has_windows;
mod household;
#[path = "../../joined.rs"]
#[allow(dead_code)]
mod joined;
#[path = "../../junction.rs"]
mod junction;
#[path = "../../kept.rs"]
#[allow(dead_code)]
mod kept;
#[path = "../../long_name.rs"]
#[allow(dead_code)]
mod long_name;
#[path = "../../luks.rs"]
mod luks;
#[allow(dead_code)]
#[path = "../../people.rs"]
mod people;
mod packages;
mod pin;
#[path = "../../pin_rule.rs"]
mod pin_rule;
#[path = "../../recovery_key.rs"]
mod recovery_key;
mod past;
mod repair;
mod reset;
#[allow(dead_code)]
#[path = "../../run.rs"]
mod run;
#[allow(dead_code)]
#[path = "../../safe.rs"]
mod safe;
#[path = "../../sealed.rs"]
mod sealed;
mod secrets;
mod sessions;
mod slow_keys;
#[allow(dead_code)]
#[path = "../../socket.rs"]
mod socket;
mod trial;
#[path = "../../trouble.rs"]
mod trouble;
#[path = "../../undo.rs"]
#[allow(dead_code)]
mod undo;
mod update;
mod when;
mod windows;
mod wake;

use people::{Person, FIRST, GUEST};
use run::Answer;
use serde_json::{json, Value};
use std::process::exit;
use std::sync::Mutex;
use std::time::Duration;

const INSTALLED: &str = "/etc/universal-os/installed.json";

/// What the installer wrote down.
#[derive(Debug, PartialEq)]
pub struct Facts {
    pub user: String,
    pub name: String,
    /// The number of the encrypted disk, if it is encrypted.
    pub luks: Option<String>,
    pub efi: Value,
}

fn parse_facts(text: &str) -> Option<Facts> {
    let facts: Value = serde_json::from_str(text).ok()?;
    let part = |key: &str| facts[key].as_str().filter(|part| !part.is_empty()).map(str::to_owned);
    let luks = if facts["encrypted"] == true { Some(part("luks")?) } else { None };
    Some(Facts { user: part("user")?, name: part("name")?, luks, efi: facts["efi"].clone() })
}

/// Changes the computer for everybody.
const FOR_ADMINS: [&str; 27] = [
    "base-load", "base-start", "base-cancel", "key", "use-key", "back", "fix-drivers", "drivers-automatic", "driver-code", "firmware", "family", "family-set", "family-more",
    "updates-set", "files-set", "files-forget", "trouble", "trouble-log", "add-browser", "remove-browser",
    "add-package", "remove-package",
    "windows", "windows-open", "windows-compare", "windows-erase", "windows-back",
];

pub fn is_encrypted() -> bool {
    std::fs::read_to_string(INSTALLED).ok().and_then(|text| parse_facts(&text)).is_some_and(|facts| facts.luks.is_some())
}

/// The person that was chosen on the locked screen.
fn named(asker: &Person, request: &Value) -> Answer<Person> {
    let user = request["user"].as_str().unwrap_or(&asker.user);
    people::all().into_iter().find(|person| person.user == user).ok_or_else(|| "This account no longer exists".into())
}

/// Opens the desktop of the person that was chosen on the locked screen of `asker`.
fn unlock(asker: &Person, request: &Value) -> Answer<Value> {
    let person = named(asker, request)?;
    let password = request["password"].as_str().unwrap_or_default();
    if let Some(pin) = request["new-pin"].as_str().filter(|_| person.uid != GUEST) {
        account::verify_other(asker.uid, &person.user, password)?;
        pin::Pins::here().set(&person.user, pin)?;
    }
    family::enter(asker.uid, &person, password)?;
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    let is_other = sessions::enter(&person, asker.uid)?;
    Ok(if is_other { json!({ "switched": true }) } else { Value::Null })
}

fn answer(facts: &Facts, uid: u32, request: &Value) -> Answer<Value> {
    // Changes of the system wait for each other. The screen can be locked at any time.
    static CHANGES: Mutex<()> = Mutex::new(());
    let text = |key: &str| request[key].as_str().unwrap_or_default();
    let done = |()| Value::Null;
    let asker = people::by_number(uid).ok_or("This account is not known")?;
    let ask = request["ask"].as_str().unwrap_or_default();
    if FOR_ADMINS.contains(&ask) && !household::is_admin(&asker) {
        return Err("Only someone who manages this computer can do that".into());
    }
    match ask {
        "state" => {
            trial::desktop_is_there();
            Ok(json!({
                "user": asker.user, "name": asker.name, "encrypted": facts.luks.is_some(),
                "locked": sessions::is_locked(uid), "wait": account::wait(&asker), "key": account::recovery(facts),
                "uid": uid, "first": uid == FIRST, "guest": uid == GUEST, "admin": household::is_admin(&asker),
                "people": household::choices(), "start": first_choices(), "pin": pin::Pins::here().is_set(&asker.user),
            }))
        }
        "lock" => sessions::lock(uid).map(done),
        "first-screen" => sessions::show_first(uid).map(done),
        // Also before the password: it is typed with the same hands.
        "keys" => slow_keys::set(uid, request["slow"].as_u64(), request["bounce"].as_u64()).map(done),
        "unlock" => unlock(&asker, request),
        "check" => account::verify_other(uid, &named(&asker, request)?.user, text("password")).map(done),
        // The key belongs to the first account, and opens its desktop.
        "recover" if uid != FIRST => Err(format!("This is available on the screen of {}", facts.name)),
        "recover" => {
            let _one = CHANGES.lock().unwrap();
            account::recover(facts, text("key"), text("new")).map(done)
        }
        // It is asked when the screen is locked already. All it does is end the sleep.
        "wake" => wake::set(request["seconds"].as_u64().ok_or("Unknown request")?).map(done),
        // The start of the computer belongs to everybody, so it follows those who manage it.
        "start-language" if !household::is_admin(&asker) => Ok(Value::Null),
        "start-language" => trial::set_language(text("language")).map(done),
        "updates" => Ok(update::state()),
        "drivers" => Ok(repair::state()),
        "browsers" => Ok(browsers::state()),
        "base" => Ok(base::state()),
        "files" => Ok(past::state()),
        // For a backup, which goes on behind the locked screen. Everybody still sees only the own files there.
        "homes" => past::show_homes(request["on"] == true).map(done),
        // Nothing else works while the screen is locked.
        _ if sessions::is_locked(uid) => Err("The screen is locked".into()),
        "people" => Ok(household::list(facts)),
        "family" => Ok(family::list()),
        "family-set" | "family-more" => {
            let _one = CHANGES.lock().unwrap();
            let done_so = if ask == "family-set" {
                family::set(text("user"), &request["rules"])
            } else {
                family::give(text("user"), request["minutes"].as_u64().unwrap_or(0))
            };
            done_so.map(done)
        }
        "face" => household::set_face(&asker, text("picture")).map(done),
        "leave" => sessions::leave(&asker).map(done),
        "add" | "remove" | "change" | "reset" | "guest" | "automatic" => {
            let _one = CHANGES.lock().unwrap();
            let on = request["on"] == true;
            match ask {
                "add" => household::add(facts, &asker, request),
                "remove" => household::remove(facts, &asker, request),
                "change" => household::change(&asker, request).map(done),
                "reset" => household::reset(facts, &asker, request).map(done),
                "guest" => household::set_guest(&asker, on, text("password")).map(done),
                _ => household::set_automatic(facts, &asker, on, text("password")).map(done),
            }
        }
        "password" => {
            let _one = CHANGES.lock().unwrap();
            let (old, new) = (text("old"), text("new"));
            let changed = if uid == FIRST { account::change(facts, old, new) } else { household::change_password(facts, &asker, old, new) };
            changed.map(done)
        }
        "pin" if uid == GUEST => Err("A guest has no password, and does not need a PIN".into()),
        "pin" => {
            account::verify(&asker, text("password"))?;
            pin::Pins::here().set(&asker.user, text("pin")).map(done)
        }
        // Before saved passwords are shown. Here the PIN is enough too.
        "prove" => account::verify_or_pin(uid, &asker, text("password")).map(done),
        "secret-key" => secrets::give(&asker, request),
        "secret-key-old" => secrets::open_with(&asker, request),
        "no-pin" => pin::Pins::here().remove(&asker.user).map(done),
        "key" => recovery_key::Key::new().map(|key| key.shown().into()),
        // The password has to open the disk, and only that of the first account always does.
        "use-key" if uid != FIRST => Err(format!("{} can make a new recovery key", facts.name)),
        "use-key" => {
            let _one = CHANGES.lock().unwrap();
            account::use_key(facts, text("key"), text("password")).map(done)
        }
        "update" => update::start().map(done),
        "updates-wait" => when::wait_until(text("for"), household::is_admin(&asker)),
        "updates-set" => {
            for key in ["automatic", "metered"].into_iter().filter(|key| request[key].is_boolean()) {
                update::note(json!({ key: request[key] }));
            }
            Ok(Value::Null)
        }
        "trouble" => trouble::services(14),
        "trouble-log" => trouble::lines(text("unit"), request["until"].as_u64()),
        "base-load" => base::load().map(done),
        "base-start" => base::start().map(done),
        "base-cancel" => base::cancel().map(done),
        "files-set" => past::set(request["on"] == true).map(done),
        "files-keep" => {
            let _one = CHANGES.lock().unwrap();
            past::keep().map(done)
        }
        "files-forget" => {
            let _one = CHANGES.lock().unwrap();
            past::forget_all(&asker, text("password")).map(done)
        }
        "start-over-state" => Ok(reset::state(&asker)),
        "start-over" => {
            let _one = CHANGES.lock().unwrap();
            reset::ask(&asker, text("password"), text("what")).map(done)
        }
        "add-browser" => browsers::add(text("browser")).map(done),
        "remove-browser" => browsers::remove(text("browser")).map(done),
        "add-package" => {
            let _one = CHANGES.lock().unwrap();
            packages::add(&asker, text("path"), text("sum"), text("password")).map(done)
        }
        "remove-package" => packages::remove(text("package")).map(done),
        // The files went to the home folder of the first account.
        "windows" | "windows-open" | "windows-compare" | "windows-erase" | "windows-back" if uid != FIRST => Err(format!("Only {} can do that", facts.name)),
        "windows" => windows::state(&asker),
        "windows-compare" => windows::compare(&asker, request["on"] == true, request["asleep"] == true).map(done),
        "windows-open" | "windows-erase" | "windows-back" => {
            let _one = CHANGES.lock().unwrap();
            match ask {
                "windows-open" => windows::open(&asker, request["on"] != false),
                "windows-erase" => windows::erase(facts, &asker, request),
                _ => windows::back(&asker, request),
            }
        }
        "fix-drivers" => repair::fix(&request["fix"]).map(done),
        "drivers-automatic" => {
            repair::set_automatic(request["on"] == true);
            Ok(Value::Null)
        }
        "driver-code" => repair::new_code().map(done),
        "firmware" => repair::computer_firmware(text("device")).map(done),
        "back" => {
            account::verify(&asker, text("password"))?;
            let _one = CHANGES.lock().unwrap();
            update::back(text("version")).map(done)
        }
        _ => Err("Unknown request".into()),
    }
}

/// The language, the region and the help that were chosen while installing. New accounts begin with them.
fn first_choices() -> Value {
    let text = std::fs::read_to_string(INSTALLED).unwrap_or_default();
    serde_json::from_str::<Value>(&text).map_or(Value::Null, |mut facts| facts["start"].take())
}

fn main() {
    let task = std::env::args().nth(1);
    // Also in the live system, where there is nothing else to look after.
    if task.as_deref() == Some("--hardware") {
        repair::choose_restart();
        exit(if repair::write_notes().is_ok() { 0 } else { 1 });
    }
    let facts = std::fs::read_to_string(INSTALLED).ok().and_then(|text| parse_facts(&text));
    let (Some(facts), 0) = (facts, unsafe { libc::geteuid() }) else {
        eprintln!("The keeper runs only in an installed system, started by systemd.");
        exit(1);
    };
    match task.as_deref() {
        Some("--update") => {
            let is_good = update::run_update(&facts);
            repair::run_automatic(false);
            exit(if is_good { 0 } else { 1 });
        }
        Some("--first") => exit(if update::run_first(&facts) { 0 } else { 1 }),
        Some("--base") => exit(if base::run_load() { 0 } else { 1 }),
        Some("--base-offline") => exit(if base::run_offline(&facts) { 0 } else { 1 }),
        Some("--drivers") => exit(if repair::run_repair() { 0 } else { 1 }),
        Some("--browser") => exit(if browsers::run_browser() { 0 } else { 1 }),
        Some("--files") => {
            reset::clean();
            exit(if past::run_keep() { 0 } else { 1 });
        }
        Some("--reset") => exit(if reset::run_reset(&facts) { 0 } else { 1 }),
        Some("--trial") => return trial::watch(),
        Some("--carry") => exit(if carry::last() { 0 } else { 1 }),
        Some("--family") => return family::tick(),
        Some("--back") => return sessions::come_back(&std::env::args().nth(2).unwrap_or_default()),
        Some("--keys") => exit(slow_keys::main()),
        _ => {}
    }
    windows::settle_erasing();
    std::thread::spawn(windows::settle_clock);
    let served = socket::serve(
        Duration::from_secs(60),
        || !account::is_guessing() && !windows::is_busy(),
        move |request, caller| answer(&facts, caller.uid, request),
    );
    if let Err(error) = served {
        eprintln!("{error}");
        exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_notes_of_the_installer_are_read() {
        let text = r#"{"user":"mona","name":"Mona Adel","encrypted":true,"luks":"L-1","efi":{"folder":"debian"}}"#;
        let facts = parse_facts(text).unwrap();
        assert_eq!((facts.user.as_str(), facts.luks.as_deref()), ("mona", Some("L-1")));
        assert_eq!(parse_facts(r#"{"user":"mona","name":"M","encrypted":false,"luks":""}"#).unwrap().luks, None);
        assert_eq!(parse_facts(r#"{"user":"mona","name":"M","encrypted":true,"luks":""}"#), None);
        assert_eq!(parse_facts("{}"), None);
        assert_eq!(parse_facts(""), None);
    }
}
