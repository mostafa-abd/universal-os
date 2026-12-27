//! Changes what belongs to the whole computer, when the user asks for it in System Settings: the
//! firewall, the name of the computer, private DNS, energy, printers, shared folders, and parts
//! that are only fetched when somebody needs them. Runs as root, in the live system too, and is
//! started by systemd when the bridge asks for something. See docs/architecture.md.
//!
//! { "ask": "state" }                               everything that was chosen
//! { "ask": "firewall", "mode" }                    on, strict or off
//! { "ask": "open", "port", "kind", "name" }        for devices in the same network
//! { "ask": "close", "port", "kind" }
//! { "ask": "heard" }                               programs that wait for others in the network
//! { "ask": "dns", "server", "own" }                encrypted, see names.rs
//! { "ask": "name", "name" }
//! { "ask": "proxy", "server" }                     for the updates of Debian
//! { "ask": "energy", "mode" }                      saver, balanced or fast
//! { "ask": "charge", "most" }                      stops charging there
//! { "ask": "wake", "time", "days" }                turns the computer on by itself
//! { "ask": "extras" }                              what can be added, and how far that is
//! { "ask": "add", "what" }, { "ask": "remove", "what" }, { "ask": "turn", "what", "on" }
//! { "ask": "printer-add", "name", "address", "driver" }, { "ask": "printer-remove", "name" }
//! { "ask": "printer-resume", "name" }, { "ask": "printer-ways" }, { "ask": "printer-drivers", "text" }
//! { "ask": "printer-share", "on" }                 others in the network may print here
//! { "ask": "share", "folders", "secret" }
//! { "ask": "write", "file", "disk" }               a disk image onto a stick
//! { "ask": "erase", "disk", "format", "name", "secret", "parts" }
//! { "ask": "label", "disk", "name" }, { "ask": "repair", "disk" }
//! { "ask": "check", "stop" }                       reads everything on the disk of the system
//! { "ask": "traffic" }                             what each app sends and receives, until the
//!                                                  caller leaves
//! { "ask": "buttons", "seconds" }                  presses of unusual buttons of the mouse, until the
//!                                                  caller leaves
//!
//! What opens this computer to others, or erases a disk inside it, needs the "password" too. Accounts
//! that do not manage the computer can only do what is in `FOR_ALL`.
//!
//! universal-os-warden --begin, --end: what counts from the start of the computer on
//! universal-os-warden --extras: the work of the service that adds and removes parts

mod buttons;
mod choices;
mod energy;
mod extras;
mod firewall;
mod heard;
#[path = "../../mouse.rs"]
mod mouse;
mod names;
mod password;
#[allow(dead_code)]
#[path = "../../people.rs"]
mod people;
mod printers;
#[allow(dead_code)]
#[path = "../../run.rs"]
mod run;
mod shares;
#[allow(dead_code)]
#[path = "../../socket.rs"]
mod socket;
mod sticks;
mod traffic;
mod wake;

use run::Answer;
use serde_json::{json, Value};
use std::process::exit;
use std::sync::Mutex;
use std::time::Duration;

/// Harms nobody else. The disks inside of the computer need a password that they do not have.
const FOR_ALL: [&str; 6] = ["energy", "printer-resume", "write", "erase", "label", "repair"];

fn state(uid: u32) -> Value {
    let choices = choices::read();
    json!({
        "firewall": firewall::state(&choices), "dns": choices["dns"], "energy": energy::state(&choices), "wake": wake::state(&choices),
        "name": names::name(), "shares": shares::state(&choices, uid), "extras": extras::state(), "password": password::is_needed(),
        "check": sticks::check_state(), "sharesPrinters": printers::are_shared(&choices),
    })
}

fn answer(request: &Value, caller: &mut socket::Caller) -> Answer<Value> {
    // Changes wait for each other. Looking does not.
    static CHANGES: Mutex<()> = Mutex::new(());
    let text = |key: &str| request[key].as_str().unwrap_or_default();
    let done = |()| Value::Null;
    let uid = caller.uid;
    // It waits by itself while the screen is locked.
    if text("ask") == "buttons" {
        return buttons::follow(caller, request["seconds"].as_u64());
    }
    if password::is_locked(uid) {
        return Err("The screen is locked".into());
    }
    match text("ask") {
        "state" => return Ok(state(uid)),
        "extras" => return Ok(extras::state()),
        "heard" => return Ok(heard::list()),
        "traffic" => return traffic::follow(caller),
        "printer-ways" => return printers::ways(),
        "printer-drivers" => return printers::drivers(text("text")),
        _ => {}
    }
    if !FOR_ALL.contains(&text("ask")) && !password::manages(uid) {
        return Err(password::NOT_YOURS.into());
    }
    let _one = CHANGES.lock().unwrap();
    match text("ask") {
        "firewall" => {
            if text("mode") == "off" {
                password::check(uid, text("password"))?;
            }
            firewall::set_mode(text("mode")).map(done)
        }
        "open" => {
            password::check(uid, text("password"))?;
            firewall::open(request["port"].as_u64().unwrap_or(0), text("kind"), text("name")).map(done)
        }
        "close" => firewall::close(request["port"].as_u64().unwrap_or(0), text("kind")).map(done),
        "dns" => names::set_dns(text("server"), text("own")).map(done),
        "name" => names::set_name(text("name")).map(done),
        "proxy" => names::set_proxy(text("server")).map(done),
        "energy" => energy::set_mode(text("mode")).map(done),
        "charge" => energy::set_limit(request["most"].as_u64().unwrap_or(100)).map(done),
        "wake" => wake::set(text("time"), &request["days"]).map(done),
        "add" => extras::add(text("what")).map(done),
        "remove" => extras::remove(text("what")).map(done),
        "turn" => {
            let on = request["on"] == true;
            if on && extras::opens(text("what")) {
                password::check(uid, text("password"))?;
            }
            extras::turn(text("what"), on).map(done)
        }
        "printer-add" => printers::add(text("name"), text("address"), text("driver")).map(done),
        "printer-remove" => printers::remove(text("name")).map(done),
        "printer-share" => {
            let on = request["on"] == true;
            if on {
                password::check(uid, text("password"))?;
            }
            printers::share(on).map(done)
        }
        "printer-resume" => printers::resume(text("name")).map(done),
        "share" => {
            password::check(uid, text("password"))?;
            shares::set(uid, &request["folders"], text("secret")).map(done)
        }
        "write" => sticks::write(uid, text("file"), text("disk"), |step| {
            caller.tell(step);
        }).map(done),
        "erase" => {
            let parts = request["parts"].as_u64().unwrap_or(1) as usize;
            sticks::erase(uid, text("disk"), text("format"), text("name"), text("secret"), parts, text("password")).map(done)
        }
        "label" => sticks::label(uid, text("disk"), text("name"), text("password")).map(done),
        "repair" => sticks::repair(uid, text("disk"), text("password")),
        "check" => sticks::check(request["stop"] == true).map(done),
        _ => Err("Unknown request".into()),
    }
}

fn main() {
    if unsafe { libc::geteuid() } != 0 {
        eprintln!("The warden runs as root, started by systemd.");
        exit(1);
    }
    match std::env::args().nth(1).as_deref() {
        Some("--begin") => {
            extras::let_services_start();
            let choices = choices::read();
            energy::begin(&choices);
            wake::arm(&choices);
            extras::go_on(&choices);
            return;
        }
        Some("--end") => return wake::arm(&choices::read()),
        Some("--extras") => exit(if extras::work() { 0 } else { 1 }),
        _ => {}
    }
    if let Err(error) = socket::serve(Duration::from_secs(30), || !password::is_guessing(), answer) {
        eprintln!("{error}");
        exit(1);
    }
}
