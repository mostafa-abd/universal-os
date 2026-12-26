//! What wakes an app that sleeps although nobody touched it here: a message of another program
//! (D-Bus), and somebody who starts it once more. And who copied something last, because the copy
//! itself stays with that app until another one pastes it. All of this waits, and nothing looks
//! again and again.

use crate::cgroup;
use crate::virtual_keyboard;
use crate::wayland::Arg::{New, Number};
use crate::wayland::{number, read_text, Wayland, REGISTRY};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ffi::CString;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::os::fd::{FromRawFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

/* ---------- Messages ---------- */

struct Ear {
    child: Child,
    names: BTreeMap<String, String>,
}

static EAR: Mutex<Option<Ear>> = Mutex::new(None);

/// The names on the bus that belong to these processes. An app can have several.
fn names_of(list: &Value, owners: &HashMap<u32, String>) -> BTreeMap<String, String> {
    let all = list.as_array().into_iter().flatten();
    all.filter_map(|one| {
        let app = owners.get(&(one["pid"].as_u64()? as u32))?;
        Some((one["name"].as_str()?.to_owned(), app.clone()))
    }).collect()
}

/// The app that a line of "busctl monitor" is for.
fn receiver<'a>(line: &str, names: &'a BTreeMap<String, String>) -> Option<&'a String> {
    let message: Value = serde_json::from_str(line).ok()?;
    names.get(message["destination"].as_str()?)
}

/// Listens for messages to these sleeping apps, and to nobody else. `wake` gets the app.
pub fn follow(sleeping: &[(String, Vec<String>)], wake: fn(&str)) {
    let owners: HashMap<u32, String> = sleeping.iter()
        .flat_map(|(app, groups)| groups.iter().flat_map(|path| cgroup::numbers(path)).map(move |number| (number, app.clone())))
        .collect();
    let names = if owners.is_empty() {
        BTreeMap::new()
    } else {
        let list = crate::run::run("busctl", &["--user", "--json=short", "list"], 5).unwrap_or_default();
        names_of(&serde_json::from_str(&list).unwrap_or_default(), &owners)
    };
    let mut ear = EAR.lock().unwrap();
    if ear.as_ref().map(|ear| &ear.names).unwrap_or(&BTreeMap::new()) == &names {
        return;
    }
    if let Some(mut old) = ear.take() {
        let _ = old.child.kill();
        let _ = old.child.wait();
    }
    if names.is_empty() {
        return;
    }
    // A rule with a name like ":1.25" also finds what is sent to its other names.
    let rules = names.keys().filter(|name| name.starts_with(':')).map(|name| format!("--match=type='method_call',destination='{name}'"));
    let child = Command::new("busctl").args(["--user", "--json=short"]).args(rules).arg("monitor")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    let Ok(mut child) = child else { return };
    if let Some(output) = child.stdout.take() {
        let names = names.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if let Some(app) = receiver(&line, &names) {
                    wake(app);
                }
            }
        });
    }
    *ear = Some(Ear { child, names });
}

/* ---------- Started once more ---------- */

/// "app-flatpak-org.gimp.GIMP-812.scope" is "flatpak:org.gimp.GIMP". All Windows apps start alike.
pub fn app_in(unit: &str) -> Option<String> {
    let name = unit.strip_prefix("app-flatpak-")?.rsplit_once('-')?.0.replace("\\x2d", "-");
    Some(if name == "org.winehq.Wine" { "wine".into() } else { format!("flatpak:{name}") })
}

pub struct Starts {
    file: RawFd,
    programs: Mutex<HashMap<i32, (PathBuf, String)>>,
}

impl Starts {
    /// Watches the place where groups of apps begin.
    pub fn watch(wake: fn(&str)) -> Option<&'static Self> {
        let file = unsafe { libc::inotify_init1(libc::IN_CLOEXEC) };
        if file < 0 {
            return None;
        }
        let starts: &'static Starts = Box::leak(Box::new(Starts { file, programs: Mutex::default() }));
        let user = unsafe { libc::getuid() };
        let folder = cgroup::folder(&format!("/user.slice/user-{user}.slice/user@{user}.service/app.slice"));
        let groups = starts.add(&folder, libc::IN_CREATE);
        std::thread::spawn(move || {
            let mut news = unsafe { File::from_raw_fd(file) };
            let mut room = [0; 4096];
            while let Ok(size @ 1..) = news.read(&mut room) {
                let mut at = 0;
                while at + 16 <= size {
                    let from = number(&room, at) as i32;
                    let length = number(&room, at + 12) as usize;
                    let name = &room[at + 16..(at + 16 + length).min(size)];
                    let name = String::from_utf8_lossy(name).trim_end_matches('\0').to_owned();
                    let app = if Some(from) == groups { app_in(&name) } else { starts.programs.lock().unwrap().get(&from).map(|(_, app)| app.clone()) };
                    if let Some(app) = app {
                        wake(&app);
                    }
                    at += 16 + length;
                }
            }
        });
        Some(starts)
    }

    fn add(&self, path: &Path, signs: u32) -> Option<i32> {
        let path = CString::new(path.as_os_str().as_bytes()).ok()?;
        let number = unsafe { libc::inotify_add_watch(self.file, path.as_ptr(), signs) };
        (number >= 0).then_some(number)
    }

    /// A program that already runs often answers a second start itself. The second one opens the
    /// same file, and so the first one is awake before it is asked.
    pub fn follow(&self, sleeping: &[(String, Vec<String>)]) {
        let mut wanted = BTreeMap::new();
        // The browser tells it by itself (usr/libexec/universal-os/browser): the page of the
        // desktop runs in the same program and opens it at times.
        for (app, groups) in sleeping.iter().filter(|(app, _)| !app.contains(':') && !["android", "wine", "browser"].contains(&app.as_str())) {
            let programs: BTreeSet<PathBuf> = groups.iter().flat_map(|path| cgroup::numbers(path)).filter_map(|number| fs::read_link(format!("/proc/{number}/exe")).ok()).collect();
            // The shell in a terminal is opened by many others.
            wanted.extend(programs.into_iter().filter(|program| crate::apps::is_of(app, program, "")).map(|program| (program, app.clone())));
            // It runs as Python, which many others open.
            if app == "terminal" {
                wanted.insert(crate::terminal::PROGRAM.into(), app.clone());
            }
        }
        let mut programs = self.programs.lock().unwrap();
        programs.retain(|number, (path, _)| {
            let stays = wanted.remove(path).is_some();
            if !stays {
                unsafe { libc::inotify_rm_watch(self.file, *number) };
            }
            stays
        });
        for (path, app) in wanted {
            if let Some(number) = self.add(&path, libc::IN_OPEN) {
                programs.insert(number, (path, app));
            }
        }
    }
}

/* ---------- Copies ---------- */

/// Calls `copied` when an app copies something: with false for the clipboard, with true for what is
/// only marked, which the middle button of the mouse pastes. The content is not read.
pub fn copies(copied: impl Fn(bool)) -> std::io::Result<()> {
    let wayland = Wayland::connect()?;
    let socket = wayland.socket()?;
    let done = wayland.send(1, 0, &[New]);
    let (mut seat, mut manager, mut device) = (None, None, None);
    virtual_keyboard::read(&socket, |object, opcode, args, _| {
        match (object, opcode) {
            (REGISTRY, 0) => match read_text(args, 4).as_str() {
                "wl_seat" => seat = seat.or(Some(number(args, 0))),
                "zwlr_data_control_manager_v1" => {
                    let version = number(args, 8 + number(args, 4).div_ceil(4) as usize * 4);
                    manager = Some((number(args, 0), version.min(2)));
                }
                _ => {}
            },
            _ if object == done && device.is_none() => {
                if let (Some(seat), Some((manager, version))) = (seat, manager) {
                    let seat = wayland.bind(seat, "wl_seat", 1);
                    let manager = wayland.bind(manager, "zwlr_data_control_manager_v1", version);
                    device = Some(wayland.send(manager, 1, &[New, Number(seat)]));
                }
            }
            _ if Some(object) == device && (opcode == 1 || opcode == 3) => {
                copied(opcode == 3);
                // Nothing of it is wanted here. 0 stands for an empty clipboard.
                let offer = number(args, 0);
                if offer != 0 {
                    wayland.send(offer, 1, &[]);
                }
            }
            _ => {}
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_message_finds_the_app_that_sleeps() {
        let list = json!([
            { "name": ":1.5", "pid": 70, "process": "gimp" }, { "name": "org.gimp.GIMP", "pid": 70 },
            { "name": ":1.6", "pid": 80 }, { "name": "org.freedesktop.Notifications", "pid": null },
        ]);
        let names = names_of(&list, &HashMap::from([(70, "flatpak:org.gimp.GIMP".to_owned())]));
        assert_eq!(names.keys().collect::<Vec<_>>(), [":1.5", "org.gimp.GIMP"]);
        let line = |to: &str| json!({ "type": "method_call", "destination": to, "member": "Activate" }).to_string();
        assert_eq!(receiver(&line("org.gimp.GIMP"), &names).unwrap(), "flatpak:org.gimp.GIMP");
        assert!(receiver(&line(":1.6"), &names).is_none() && receiver("Monitoring bus message stream.", &names).is_none());
    }

    #[test]
    fn a_new_group_says_which_app_starts() {
        assert_eq!(app_in("app-flatpak-org.a\\x2db.C-812.scope").unwrap(), "flatpak:org.a-b.C");
        assert_eq!(app_in("app-flatpak-org.winehq.Wine-9.scope").unwrap(), "wine");
        assert!(app_in("uos-app-5-1-0.scope").is_none() && app_in("pipewire.service").is_none());
    }
}
