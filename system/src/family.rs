//! Limits of the person who uses this desktop, as the keeper wrote them down, and the ones of others
//! for who manages the computer. What is refused here says why. See bin/universal-os-keeper/family.rs.

use crate::owner::KEEPER;
use crate::run::Answer;
use crate::socket::ask;
use serde_json::{json, Value};
use std::fs;

/// The keeper changes this file every minute, and only when there are limits. Nobody else can.
fn note() -> Value {
    let file = format!("/run/universal-os/family/{}.json", unsafe { libc::getuid() });
    fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let text = |at: usize| args.get(at).and_then(Value::as_str).ok_or("Unknown request");
    let request = match name {
        "family.mine" => return Ok(note()),
        "family.list" => json!({ "ask": "family" }),
        "family.set" => json!({ "ask": "family-set", "user": text(0)?, "rules": args.get(1).filter(|rules| rules.is_object()).ok_or("Unknown request")? }),
        "family.more" => json!({ "ask": "family-more", "user": text(0)?, "minutes": args.get(1).and_then(Value::as_u64).ok_or("Unknown request")? }),
        _ => return Err(format!("Unknown request: {name}")),
    };
    ask(KEEPER, &request, |_| ())
}

/// Asked before each request. Most have nothing to do with limits, so the file is not even read.
pub fn pass(name: &str, args: &[Value]) -> Answer<()> {
    let Some(wish) = wish_of(name, args.first().and_then(Value::as_str).unwrap_or_default()) else { return Ok(()) };
    refusal(&note(), &wish).map_or(Ok(()), |reason| Err(reason.into()))
}

/// The same for an app that starts in another way, by its name in the shell.
pub fn may_start(id: &str) -> Answer<()> {
    pass("apps.act", &[id.into()])
}

#[derive(Debug, PartialEq)]
enum Wish {
    /// Something new comes onto the computer.
    New,
    App(String),
}

fn wish_of(name: &str, first: &str) -> Option<Wish> {
    let app = |id: &str| Some(Wish::App(id.into()));
    match name {
        "apps.install" | "store.bundle" | "wine.setup" | "wine.run" | "wine.get" | "android.setup" | "android.install" | "android.fdroid" | "programs.start"
        | "packages.begin" | "packages.known" => Some(Wish::New),
        "apps.launch" => app(first),
        // The page calls an app from Flathub like this.
        "apps.act" => app(first.strip_prefix("linux-").unwrap_or(first)),
        "files.terminal" | "terminal.again" => app("terminal"),
        "web.open" | "web.launch" | "online.visit" => app("browser"),
        "android.launch" | "android.link" => app("android"),
        "android.play" => Some(Wish::New),
        "wine.launch" | "wine.open" => app("wine"),
        _ => None,
    }
}

fn refusal(note: &Value, wish: &Wish) -> Option<&'static str> {
    match wish {
        Wish::New => (note["store"] == false).then_some("Ask a parent. This account cannot install apps"),
        Wish::App(id) => {
            let rule = &note["apps"][id.as_str()];
            let limit = rule["limit"].as_u64()?;
            match limit {
                0 => Some("Ask a parent. This account cannot open the app"),
                _ if rule["used"].as_u64().unwrap_or(0) >= limit => Some("The time for this app has ended for today"),
                _ => None,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_are_kept() {
        let note = json!({ "store": false, "apps": { "org.gimp.GIMP": { "limit": 30, "used": 30 }, "terminal": { "limit": 0, "used": 0 }, "org.x.Y": { "limit": 5, "used": 4 } } });
        let refused = |name: &str, first: &str| wish_of(name, first).and_then(|wish| refusal(&note, &wish)).is_some();
        assert!(refused("apps.launch", "org.gimp.GIMP") && refused("apps.launch", "terminal") && refused("files.terminal", "/") && refused("apps.install", "org.x.Y"));
        assert!(refused("apps.act", "linux-org.gimp.GIMP") && refused("apps.act", "terminal") && !refused("apps.act", "notes"));
        assert!(!refused("apps.launch", "org.x.Y") && !refused("apps.launch", "org.other.App") && !refused("web.open", "https://a.b"));
        assert!(wish_of("online.visit", "").is_some() && refused("programs.start", "/home/a.AppImage") && refused("packages.begin", "/home/a.deb"));
        assert!(!refused("files.list", "/") && !refused("apps.remove", "org.x.Y"));
        assert_eq!(refusal(&Value::Null, &Wish::New), None, "nobody made a rule");
    }

    #[test]
    fn requests_are_whole() {
        assert!(call("family.set", &[json!("lina")]).is_err());
        assert!(call("family.more", &[json!("lina"), json!("30")]).is_err());
        assert!(call("family.other", &[]).is_err());
    }
}
