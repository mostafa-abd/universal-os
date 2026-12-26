//! Shows the page of the shell in Brave and talks to it through two pipes that only this
//! program holds. There is no port, so no other program and no web page can reach it.

use crate::reason;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::OsString;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Black, so the screen does not flash between the start-up screen and the desktop.
const FIRST_PAGE: &str = "data:text/html,<title>Universal OS</title><body style=background:black>";
/// Where the links of a letter lead (see mail-page.js). Its frame may not open anything, so this
/// is how the shell hears of a click.
const LINK: &str = "about:srcdoc#uos-";
const HOST: &str = include_str!("host.js");
/// What the address of the page has while the screen is locked.
const LOCKED: &str = "&locked=yes";
/// A page that stops more often than this in one minute gets a new desktop.
const STOPS: usize = 3;

pub struct Browser {
    pipe: Mutex<File>,
    last: AtomicU64,
    session: Mutex<String>,
    /// How the browser calls the page, and the script that gives the page its `host`.
    target: Mutex<String>,
    script: Mutex<String>,
    page: String,
    /// Whether the page was there before, and may have locked or opened the screen since.
    was_open: AtomicBool,
    /// The last command that has to be done before the page may open.
    prepared: AtomicU64,
    /// Who waits for the answer to a command.
    waiting: Mutex<HashMap<u64, Sender<Value>>>,
}

fn pipe() -> std::io::Result<(OwnedFd, OwnedFd)> {
    let mut ends = [0; 2];
    if unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { (OwnedFd::from_raw_fd(ends[0]), OwnedFd::from_raw_fd(ends[1])) })
}

/// What was saved comes last, because it can hold any text.
fn host_for(address: &str, saved: &Value) -> String {
    let saved = format!("JSON.parse({})", json!(saved.to_string()));
    HOST.replacen("PAGE", &json!(address).to_string(), 1).replacen("SAVED", &saved, 1)
}

/// The screen can be locked or opened after the start, and a page that is loaded again has to know.
fn address_for(page: &str, is_locked: bool) -> String {
    let page = page.replace(LOCKED, "");
    if is_locked { page + LOCKED } else { page }
}

/// Whether the page may be loaded once more. `stops` are the times before.
fn may_load_again(stops: &mut Vec<Instant>, now: Instant) -> bool {
    stops.retain(|stop| now.duration_since(*stop) < Duration::from_secs(60));
    stops.push(now);
    stops.len() <= STOPS
}

impl Browser {
    pub fn start(page: String, program: OsString, args: Vec<OsString>) -> std::io::Result<(Self, Child, BufReader<File>)> {
        let (commands_out, commands_in) = pipe()?;
        let (answers_out, answers_in) = pipe()?;
        let (read, write) = (commands_out.as_raw_fd(), answers_in.as_raw_fd());
        let mut command = Command::new(program);
        // The page asks for files itself, and must never wait for the service that asks for apps.
        command.env_remove("GTK_USE_PORTAL");
        command.args(args).arg("--remote-debugging-pipe").arg(format!("--app={FIRST_PAGE}"));
        // Brave expects its commands on 3 and writes its answers to 4.
        unsafe {
            command.pre_exec(move || {
                let read = libc::fcntl(read, libc::F_DUPFD, 10);
                let write = libc::fcntl(write, libc::F_DUPFD, 10);
                if read < 0 || write < 0 || libc::dup2(read, 3) < 0 || libc::dup2(write, 4) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                libc::close(read);
                libc::close(write);
                Ok(())
            });
        }
        let child = command.spawn()?;
        let browser = Browser {
            pipe: Mutex::new(File::from(commands_in)),
            last: AtomicU64::new(0),
            session: Mutex::new(String::new()),
            target: Mutex::default(),
            script: Mutex::default(),
            page,
            was_open: AtomicBool::new(false),
            prepared: AtomicU64::new(0),
            waiting: Mutex::default(),
        };
        browser.send("Target.setDiscoverTargets", json!({ "discover": true }));
        Ok((browser, child, BufReader::new(File::from(answers_out))))
    }

    fn send(&self, method: &str, params: Value) -> u64 {
        let session = self.session.lock().unwrap().clone();
        self.send_to(&session, method, params)
    }

    fn send_to(&self, session: &str, method: &str, params: Value) -> u64 {
        let id = self.last.fetch_add(1, Ordering::Relaxed) + 1;
        let mut message = json!({ "id": id, "method": method, "params": params });
        if !session.is_empty() {
            message["sessionId"] = session.into();
        }
        let mut bytes = message.to_string().into_bytes();
        bytes.push(0);
        // A closed pipe means that the browser ended, and the main loop notices that by itself.
        let _ = self.pipe.lock().unwrap().write_all(&bytes);
        id
    }

    /// Asks the browser for something and waits for the answer. Not for the thread that listens.
    fn ask(&self, method: &str, params: Value) -> Result<Value, String> {
        let (tell, heard) = channel();
        let id = {
            // Held until the number is known, because the answer can be faster.
            let mut waiting = self.waiting.lock().unwrap();
            let id = self.send(method, params);
            waiting.insert(id, tell);
            id
        };
        let answer = heard.recv_timeout(Duration::from_secs(5));
        self.waiting.lock().unwrap().remove(&id);
        match answer {
            Ok(mut answer) if answer["error"].is_null() => Ok(answer["result"].take()),
            Ok(answer) => Err(answer["error"]["message"].as_str().unwrap_or("The page did not respond").to_owned()),
            Err(_) => Err("The page did not respond".into()),
        }
    }

    /// How the browser calls a thing of the page.
    fn object(&self, expression: &str) -> Result<Value, String> {
        let mut found = self.ask("Runtime.evaluate", json!({ "expression": expression, "silent": true, "objectGroup": "files" }))?;
        let object = found["result"]["objectId"].take();
        if object.is_string() { Ok(object) } else { Err("The page does not have this".into()) }
    }

    /// Puts files into a field of the page, as if the user had chosen them there.
    pub fn choose(&self, field: &str, files: &[String]) -> Result<(), String> {
        let object = self.object(&format!("document.getElementById({})", json!(field)))?;
        self.ask("DOM.setFileInputFiles", json!({ "files": files, "objectId": object }))?;
        self.send("Runtime.releaseObjectGroup", json!({ "objectGroup": "files" }));
        Ok(())
    }

    /// Where a file is that the page got, or nothing when it is not on a disk.
    pub fn path_of(&self, expression: &str) -> Option<String> {
        let object = self.object(expression).ok()?;
        let found = self.ask("DOM.getFileInfo", json!({ "objectId": object })).ok()?;
        found["path"].as_str().filter(|path| path.starts_with('/')).map(str::to_owned)
    }

    fn receive(&self, kind: &str, key: Value, value: &Value) {
        if self.session.lock().unwrap().is_empty() {
            return; // There is no page yet that could listen.
        }
        let mut value = value.to_string();
        // What a call gives back can be the content of a file, and that stays as it is.
        if kind != "answer" && reason::has_sign(&value) {
            value = serde_json::from_str(&value).map(|value| reason::plain_all(&value).to_string()).unwrap_or(value);
        }
        let code = format!("uosReceive({},{key},{value})", json!(kind));
        self.send("Runtime.evaluate", json!({ "expression": code, "silent": true }));
    }

    pub fn answer(&self, id: u64, result: Result<Value, String>) {
        match result {
            Ok(value) => self.receive("answer", id.into(), &value),
            Err(reason) => self.receive("error", id.into(), &reason.into()),
        }
    }

    pub fn event(&self, name: &str, value: &Value) {
        self.receive("event", name.into(), value);
    }

    /// Pastes into the text field that has the focus, as if the user had pressed a key for it. It is
    /// no key of a shortcut. With one, the page would ask to paste again and again.
    pub fn paste(&self) {
        let key = |kind| json!({ "type": kind, "commands": ["Paste"], "key": "Paste", "code": "Paste" });
        self.send("Input.dispatchKeyEvent", key("rawKeyDown"));
        self.send("Input.dispatchKeyEvent", key("keyUp"));
    }

    /// Lets the page use the camera and the microphone. An app of the shell asks for them when it
    /// opens and gives them back when it closes. In between, the page cannot use them at all.
    pub fn allow(&self, camera: bool, microphone: bool) {
        let wanted: Vec<&str> = [(camera, "videoCapture"), (microphone, "audioCapture")].into_iter().filter(|(wanted, _)| *wanted).map(|(_, name)| name).collect();
        if wanted.is_empty() {
            self.send_to("", "Browser.resetPermissions", json!({}));
        } else {
            self.send_to("", "Browser.grantPermissions", json!({ "permissions": wanted }));
        }
        // Both take this along. Without it, the browser asks a question of its own over the desktop
        // when a copy takes longer than a click counts.
        for name in ["clipboard-read", "clipboard-write"] {
            self.send_to("", "Browser.setPermission", json!({ "permission": { "name": name }, "setting": "granted" }));
        }
    }

    /// Reads messages until the browser ends. Calls of the page go to `on_call`.
    pub fn listen(&self, mut answers: BufReader<File>, mut on_call: impl FnMut(u64, String, Vec<Value>)) {
        let mut bytes = Vec::new();
        let mut stops = Vec::new();
        loop {
            bytes.clear();
            match answers.read_until(0, &mut bytes) {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            bytes.pop();
            let Ok(message) = serde_json::from_slice::<Value>(&bytes) else { continue };
            if let Some(asker) = message["id"].as_u64().and_then(|id| self.waiting.lock().unwrap().remove(&id)) {
                let _ = asker.send(message);
                continue;
            }
            let params = &message["params"];
            // Frames have sessions of their own. They can report a click and nothing else.
            let ours = message["sessionId"].as_str().is_none_or(|session| session == *self.session.lock().unwrap());
            match message["method"].as_str() {
                Some("Page.navigatedWithinDocument") => {
                    let link = params["url"].as_str().and_then(|url| url.strip_prefix(LINK)?.parse::<u32>().ok());
                    if let Some(link) = link {
                        self.event("link", &link.into());
                    }
                }
                Some("Page.frameNavigated" | "Runtime.bindingCalled") if !ours => {}
                Some("Target.targetCreated" | "Target.targetInfoChanged") => self.found(&params["targetInfo"]),
                Some("Target.attachedToTarget") if params["targetInfo"]["type"] == "iframe" => {
                    self.send_to(params["sessionId"].as_str().unwrap_or_default(), "Page.enable", json!({}));
                }
                Some("Target.attachedToTarget") => self.attached(params),
                Some("Runtime.bindingCalled") => {
                    let payload = params["payload"].as_str().unwrap_or_default();
                    if let Ok((id, name, args)) = serde_json::from_str(payload) {
                        on_call(id, name, args);
                    }
                }
                // The page never leaves for another one. If it does, the desktop starts again.
                Some("Page.frameNavigated") if params["frame"]["parentId"].is_null() => {
                    let url = params["frame"]["url"].as_str().unwrap_or_default();
                    if !url.starts_with(&address_for(&self.page, false)) && !url.starts_with("data:") {
                        eprintln!("The page of the shell tried to open another page.");
                        return;
                    }
                }
                // Without this, the browser would show its own page about it until somebody restarts
                // the computer. The programs that are open stay open.
                Some("Target.targetCrashed") if params["targetId"].as_str() == Some(&self.target.lock().unwrap()) => {
                    eprintln!("The page of the desktop stopped by itself ({}).", params["status"].as_str().unwrap_or_default());
                    if !may_load_again(&mut stops, Instant::now()) {
                        return;
                    }
                    self.load_again();
                }
                // The page itself opens only now. Brave does not keep the order: on a slow
                // computer the page would be there before its host, and show samples.
                None if message["id"].as_u64() == Some(self.prepared.load(Ordering::Relaxed)) => {
                    if !message["error"].is_null() {
                        eprintln!("The page cannot be connected: {}", message["error"]);
                        return;
                    }
                    *self.script.lock().unwrap() = message["result"]["identifier"].as_str().unwrap_or_default().to_owned();
                    let is_locked = if self.was_open.load(Ordering::Relaxed) { crate::owner::is_locked() } else { self.page.contains(LOCKED) };
                    self.send("Page.navigate", json!({ "url": address_for(&self.page, is_locked) }));
                }
                None if !message["error"].is_null() => eprintln!("Brave: {}", message["error"]),
                _ => {}
            }
        }
    }

    /// Opens the page anew, with what is in the files now.
    pub fn load_again(&self) {
        self.was_open.store(true, Ordering::Relaxed);
        self.allow(false, false);
        // A page that stopped answers nothing, also not that it has a new host. An empty one does,
        // and the desktop opens after that, as at the start.
        self.send("Page.navigate", json!({ "url": FIRST_PAGE }));
        let old = std::mem::take(&mut *self.script.lock().unwrap());
        self.send("Page.removeScriptToEvaluateOnNewDocument", json!({ "identifier": old }));
        self.give_host();
    }

    fn found(&self, target: &Value) {
        let ours = target["type"] == "page" && target["url"].as_str().is_some_and(|url| url.starts_with("data:"));
        if ours && target["attached"] == false && self.session.lock().unwrap().is_empty() {
            self.send("Target.attachToTarget", json!({ "targetId": target["targetId"], "flatten": true }));
        }
    }

    fn attached(&self, params: &Value) {
        {
            let mut session = self.session.lock().unwrap();
            if !session.is_empty() {
                return;
            }
            *session = params["sessionId"].as_str().unwrap_or_default().to_owned();
        }
        *self.target.lock().unwrap() = params["targetInfo"]["targetId"].as_str().unwrap_or_default().to_owned();
        self.allow(false, false);
        self.send("Page.enable", json!({}));
        self.send("Target.setAutoAttach", json!({ "autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true }));
        // Without this, the page gets the binding too late and its calls are not reported.
        self.send("Runtime.enable", json!({}));
        self.send("Runtime.addBinding", json!({ "name": "uosSend" }));
        // No white while the page loads.
        let black = json!({ "color": { "r": 0, "g": 0, "b": 0, "a": 1 } });
        self.send("Emulation.setDefaultBackgroundColorOverride", black);
        self.give_host();
    }

    /// The page is opened when the browser says that this is done.
    fn give_host(&self) {
        let address = self.page.split('?').next().unwrap_or_default();
        let last = self.send(
            "Page.addScriptToEvaluateOnNewDocument",
            json!({ "source": host_for(address, &crate::saved::read()) }),
        );
        self.prepared.store(last, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_is_loaded_again_knows_the_lock() {
        let page = "file:///a.html?graphics=software";
        assert_eq!(address_for(page, true), format!("{page}&locked=yes"));
        assert_eq!(address_for(&format!("{page}&locked=yes"), false), page);
        assert_eq!(address_for(&format!("{page}&locked=yes"), true), format!("{page}&locked=yes"));
    }

    #[test]
    fn a_page_that_stops_all_the_time_gets_a_new_desktop() {
        let (mut stops, begin) = (Vec::new(), Instant::now());
        let at = |seconds| begin + Duration::from_secs(seconds);
        assert!([0, 5, 10].into_iter().all(|second| may_load_again(&mut stops, at(second))));
        assert!(!may_load_again(&mut stops, at(20)));
        assert!(may_load_again(&mut stops, at(200)));
    }

    #[test]
    fn the_page_gets_what_was_saved_as_it_is() {
        let saved = json!({ "notes": { "number": 1, "data": { "notes": ["PAGE SAVED \"</script>\" ملف"] } } });
        let script = host_for("file:///a.html", &saved);
        assert!(script.contains("startsWith(\"file:///a.html\")") && script.contains(&format!("let saved = JSON.parse({});", json!(saved.to_string()))));
    }
}
