//! This screen on another computer, by wayvnc, which speaks the language that every remote desktop
//! program knows. It runs as the user, only while the user wants it, and the warden opens the
//! door for it. The menu bar shows a sign as long as it runs.

use crate::files::{home, why};
use crate::run::{run, Answer};
use crate::traces::replace;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::UdpSocket;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const PORT: u16 = 5900;
const SHORTEST: usize = 8;

struct Running {
    child: Child,
    /// How many look at the screen now, and the address of the last one who came.
    viewers: u64,
    who: String,
}

static NOW: Mutex<Option<Running>> = Mutex::new(None);
static TELL: OnceLock<Box<dyn Fn(Value) + Send + Sync>> = OnceLock::new();

pub fn listen(tell: impl Fn(Value) + Send + Sync + 'static) {
    let _ = TELL.set(Box::new(tell));
}

fn folder() -> PathBuf {
    home().join(".local/share/universal-os/remote")
}

fn socket() -> PathBuf {
    std::env::var_os("XDG_RUNTIME_DIR").map_or_else(|| PathBuf::from("/tmp"), PathBuf::from).join("universal-os-remote")
}

/// { on, secret, control, older }
fn read() -> Value {
    fs::read_to_string(folder().join("choices.json")).ok().and_then(|text| serde_json::from_str(&text).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}))
}

/// The password for others, for the person who chose it.
pub fn password() -> Option<String> {
    read()["secret"].as_str().map(str::to_owned)
}

/// Keys and passwords are in it. It must never be readable by others, not even for a moment.
fn make_folder() -> Answer<()> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder()).map_err(why)?;
    fs::set_permissions(folder(), fs::Permissions::from_mode(0o700)).map_err(why)
}

fn write(name: &str, text: &str) -> Answer<()> {
    make_folder()?;
    let file = folder().join(name);
    replace(&file, text).map_err(why)?;
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).map_err(why)
}

fn good_secret(secret: &str) -> Answer<&str> {
    if secret.chars().count() < SHORTEST || secret.len() > 64 || secret.chars().any(char::is_control) || secret.trim() != secret {
        return Err(format!("The password needs at least {SHORTEST} characters, and no space at the beginning or the end"));
    }
    Ok(secret)
}

/// What wayvnc reads. `older` also lets programs in that do not encrypt the picture.
fn words(user: &str, secret: &str, older: bool, folder: &Path) -> String {
    let at = |name: &str| folder.join(name).to_string_lossy().into_owned();
    format!(
        "address=0.0.0.0\nport={PORT}\nenable_auth=true\nusername={user}\npassword={secret}\nprivate_key_file={}\ncertificate_file={}\nrsa_private_key_file={}\n{}",
        at("key.pem"), at("cert.pem"), at("rsa.pem"), if older { "relax_encryption=true\n" } else { "" }
    )
}

fn user() -> String {
    run("id", &["--name", "--user"], 10).map_or_else(|_| "user".into(), |name| name.trim().to_owned())
}

/// The keys are made here once, so another computer sees that it is the same one the next time.
fn make_keys() -> Answer<()> {
    make_folder()?;
    let at = |name: &str| folder().join(name).to_string_lossy().into_owned();
    if !Path::new(&at("cert.pem")).exists() {
        run("openssl", &["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "7300", "-subj", "/CN=Universal OS", "-keyout", &at("key.pem"), "-out", &at("cert.pem")], 60)?;
    }
    if !Path::new(&at("rsa.pem")).exists() {
        run("openssl", &["genrsa", "-traditional", "-out", &at("rsa.pem"), "2048"], 60)?;
    }
    Ok(())
}

/// The address of this computer in its network. Nothing is sent for this.
fn address() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    socket.local_addr().ok().map(|address| address.ip().to_string())
}

fn tell() {
    if let Some(tell) = TELL.get() {
        tell(state());
    }
}

pub fn state() -> Value {
    let choices = read();
    let now = NOW.lock().unwrap();
    json!({
        "on": now.is_some(), "viewers": now.as_ref().map_or(0, |one| one.viewers), "who": now.as_ref().map(|one| one.who.clone()),
        "address": address(), "port": PORT, "user": user(), "secret": choices["secret"].as_str().is_some(),
        "control": choices["control"] != false, "older": choices["older"] == true,
    })
}

/// "client-connected" and "client-disconnected", as wayvncctl writes them, one in each line.
fn news(line: &str) -> Option<(u64, String)> {
    let line: Value = serde_json::from_str(line).ok()?;
    let (what, about) = (line["method"].as_str()?, &line["params"]);
    ["client-connected", "client-disconnected"].contains(&what).then(|| (about["connection_count"].as_u64().unwrap_or(0), about["address"].as_str().unwrap_or_default().to_owned()))
}

fn follow(number: u32) {
    let is_same = |now: &Option<Running>| now.as_ref().is_some_and(|one| one.child.id() == number);
    let listener = Command::new("wayvncctl")
        .args(["--wait", "--json", &format!("--socket={}", socket().display()), "event-receive"])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    if let Ok(mut listener) = listener {
        if let Some(output) = listener.stdout.take() {
            for (viewers, who) in BufReader::new(output).lines().map_while(Result::ok).filter_map(|line| news(&line)) {
                if let Some(one) = NOW.lock().unwrap().as_mut().filter(|one| one.child.id() == number) {
                    (one.viewers, one.who) = (viewers, who);
                }
                tell();
            }
        }
        let _ = listener.kill();
        let _ = listener.wait();
    }
    // It ended, or was ended.
    let mut now = NOW.lock().unwrap();
    if is_same(&now) {
        if let Some(mut one) = now.take() {
            let _ = one.child.kill();
            let _ = one.child.wait();
        }
        drop(now);
        tell();
    }
}

fn run_it(choices: &Value) -> Answer<()> {
    let secret = good_secret(choices["secret"].as_str().ok_or("First choose a password")?)?;
    let mut now = NOW.lock().unwrap();
    if now.is_some() {
        return Ok(());
    }
    make_keys()?;
    write("config", &words(&user(), secret, choices["older"] == true, &folder()))?;
    let _ = fs::remove_file(socket());
    let mut command = Command::new("wayvnc");
    command.arg(format!("--config={}", folder().join("config").display())).arg(format!("--socket={}", socket().display())).args(["--render-cursor", "--disable-resizing"]);
    if choices["control"] == false {
        command.arg("--disable-input");
    }
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|_| "Sharing the screen is not installed yet")?;
    std::thread::sleep(Duration::from_millis(900));
    if let Ok(Some(_)) = child.try_wait() {
        let words: Vec<String> = child.stderr.take().map(|output| BufReader::new(output).lines().map_while(Result::ok).collect()).unwrap_or_default();
        return Err(format!("The screen could not be shared ({})", words.last().map_or("no reason was given", String::as_str)));
    }
    // Nobody reads it later, and a full pipe would stop the program.
    if let Some(output) = child.stderr.take() {
        std::thread::spawn(move || BufReader::new(output).lines().map_while(Result::ok).for_each(drop));
    }
    let number = child.id();
    *now = Some(Running { child, viewers: 0, who: String::new() });
    drop(now);
    std::thread::spawn(move || follow(number));
    Ok(())
}

/// `{ secret, control, older }`. Without a secret the one from before counts.
pub fn start(wish: &Value) -> Answer<Value> {
    let mut choices = read();
    if let Some(secret) = wish["secret"].as_str().filter(|secret| !secret.is_empty()) {
        choices["secret"] = good_secret(secret)?.into();
    }
    for key in ["control", "older"] {
        if let Some(value) = wish[key].as_bool() {
            choices[key] = value.into();
        }
    }
    stop_now();
    choices["on"] = true.into();
    let made = run_it(&choices).and_then(|()| write("choices.json", &choices.to_string()));
    // Nobody may see the screen while the page says that it is not shared.
    if made.is_err() {
        stop_now();
    }
    tell();
    made.map(|()| state())
}

fn stop_now() {
    if let Some(mut one) = NOW.lock().unwrap().take() {
        let _ = one.child.kill();
        let _ = one.child.wait();
    }
}

pub fn stop() -> Answer<Value> {
    stop_now();
    tell();
    let mut choices = read();
    choices["on"] = false.into();
    write("choices.json", &choices.to_string())?;
    Ok(state())
}

/// After signing in: goes on when it was on.
pub fn begin() -> Value {
    let choices = read();
    if choices["on"] == true {
        if let Err(reason) = run_it(&choices) {
            eprintln!("The screen is not shared: {reason}");
        }
    }
    state()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_can_slip_into_the_settings() {
        assert!(good_secret("long enough").is_ok());
        for secret in ["short", "with a\nenable_auth=false", " starts with a space", &"x".repeat(65)] {
            assert!(good_secret(secret).is_err(), "{secret:?}");
        }
        let text = words("mona", "long enough", false, Path::new("/keys"));
        assert!(text.contains("enable_auth=true\nusername=mona\npassword=long enough\n") && !text.contains("relax"));
        assert!(words("mona", "long enough", true, Path::new("/keys")).ends_with("relax_encryption=true\n"));
    }

    #[test]
    fn who_comes_and_goes_is_heard() {
        let line = r#"{"method":"client-connected","params":{"id":"0x1","connection_count":1,"address":"192.168.1.9","username":"mona"}}"#;
        assert_eq!(news(line), Some((1, "192.168.1.9".into())));
        assert_eq!(news(r#"{"method":"capture-changed","params":{"output":"eDP-1"}}"#), None);
        assert_eq!(news("no"), None);
    }
}
