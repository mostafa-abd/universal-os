//! When an app takes all the memory, systemd-oomd closes it before the whole computer stands still.
//! It knows only groups of processes, so here the group gets back the name of its app.

use super::listen;
use crate::attributes;
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

/// The groups that apps had, also a moment after they are gone.
static GROUPS: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());
/// Far more than there are apps open at the same time.
const MOST: usize = 500;

pub fn remember(app: &str, groups: &[String]) {
    let mut known = GROUPS.lock().unwrap();
    if known.len() > MOST {
        known.retain(|path, _| crate::cgroup::folder(path).exists());
    }
    known.extend(groups.iter().map(|path| (path.clone(), app.to_owned())));
}

/// The group in a line of "gdbus monitor", when it says that one was closed.
fn closed(line: &str) -> Option<&str> {
    let path = line.split_once("org.freedesktop.oom1.Manager.Killed ('")?.1.split_once('\'')?.0;
    Some(path.trim_start_matches('/'))
}

/// The app of a group of this user. Empty when only the group is known.
fn app_of(path: &str, user: u32, known: &BTreeMap<String, String>) -> Option<String> {
    if !path.contains(&format!("/user@{user}.service/")) {
        return None;
    }
    let unit = path.rsplit('/').next().unwrap_or_default();
    Some(known.get(&format!("/{path}")).cloned().or_else(|| listen::app_in(unit)).unwrap_or_default())
}

/// systemd-oomd reads this at a group. It never closes one that has it.
const NEVER: &str = "user.oomd_omit";

/// The browser that shows the desktop moves itself to the groups of the apps, soon after it starts.
/// It must not be closed as one of them. The mark can go when systemd changes something at the group.
pub fn keep_open(desktop: u32) {
    let mut last = String::new();
    for round in 0u32.. {
        let path = crate::cgroup::path_of(desktop);
        if path.is_empty() {
            return;
        }
        let folder = crate::cgroup::folder(&path);
        if path.contains("/app.slice/") && attributes::read(&folder, NEVER).as_deref() != Some("1") {
            if let Err(reason) = attributes::write(&folder, NEVER, "1") {
                if path != last {
                    eprintln!("The group of the desktop is not protected: {reason}");
                }
            }
            last = path;
        }
        std::thread::sleep(Duration::from_secs(if round < 60 { 1 } else { 30 }));
    }
}

/// `tell` gets the name of each app that was closed because the memory was full.
pub fn listen(tell: impl Fn(&str)) {
    let user = unsafe { libc::getuid() };
    loop {
        let child = Command::new("gdbus")
            .args(["monitor", "--system", "--dest", "org.freedesktop.oom1", "--object-path", "/org/freedesktop/oom1"])
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
        if let Ok(mut child) = child {
            for line in child.stdout.take().into_iter().flat_map(|output| BufReader::new(output).lines().map_while(Result::ok)) {
                let app = closed(&line).and_then(|path| app_of(path, user, &GROUPS.lock().unwrap()));
                if let Some(app) = app {
                    eprintln!("The memory was full, so this app was closed: {}", if app.is_empty() { &line } else { &app });
                    tell(&app);
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        std::thread::sleep(Duration::from_secs(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_that_was_closed_has_a_name() {
        let apps = "user.slice/user-1000.slice/user@1000.service/app.slice";
        let known = BTreeMap::from([(format!("/{apps}/uos-app-7-1-0.scope"), "browser".to_owned())]);
        let app = |unit: &str, start: &str| {
            let line = format!("/org/freedesktop/oom1: org.freedesktop.oom1.Manager.Killed ('{start}{apps}/{unit}', 'memory-pressure')");
            app_of(closed(&line).unwrap(), 1000, &known)
        };
        assert_eq!(app("uos-app-7-1-0.scope", "/").as_deref(), Some("browser"));
        assert_eq!(app("uos-app-7-1-0.scope", "").as_deref(), Some("browser"));
        assert_eq!(app("app-flatpak-org.gimp.GIMP-812.scope", "/").as_deref(), Some("flatpak:org.gimp.GIMP"));
        assert_eq!(app("uos-app-9-1-0.scope", "/").as_deref(), Some(""), "it was closed before it was known");
        assert_eq!(app_of("user.slice/user-1001.slice/user@1001.service/app.slice/uos-app-7-1-0.scope", 1000, &known), None, "the app of somebody else");
        assert_eq!(closed("The name org.freedesktop.oom1 is owned by :1.4"), None);
        assert_eq!(closed("/org/freedesktop/oom1: org.freedesktop.DBus.Properties.PropertiesChanged ('x', {}, [])"), None);
    }
}
