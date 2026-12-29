//! "Bring Your Things": what comes along from Windows, and what goes from one browser here to
//! another. See docs/architecture.md, "Moving from Windows".
//!
//! package.rs   finds the package and checks it
//! place.rs     puts files in place, and sets aside what was there
//! work.rs      goes through the programs and keeps the state of each
//! kept.rs      the files that are still on the old partition
//! signin.rs    the closed file with sign-ins
//! hand.rs      the extension that the person adds to Chrome and Edge, with its pages in put/
//! locked.rs    the closed files that open accounts
//! browsers.rs  the browsers here, and what they let in and out
//! pipe.rs      speaks to a browser that this program started

pub mod browsers;
mod hand;
mod kept;
mod locked;
mod package;
mod pipe;
mod place;
mod registry;
mod shared;
mod signin;
pub mod work;

pub use work::listen;

use crate::files::{full_path, why};
use crate::run::Answer;
use crate::{apps, passwords, wine};
use locked::{Kind, Locked};
use package::Package;
use serde_json::{json, Value};
use std::path::PathBuf;

const GONE: &str = "The folder from Windows is no longer available. Please connect the disk that contains it";

fn package() -> Answer<Package> {
    package::find()?.ok_or_else(|| GONE.into())
}

/// The package, or why it cannot be used, and how far everything is.
fn look() -> Value {
    kept::open_old();
    let mut all = json!({ "state": work::state(), "hasWindows": package::has_choices(), "unlocked": false, "stays": browsers::stays(), "hand": hand::now(), "package": null, "problem": null });
    match package::find() {
        Ok(Some(package)) => {
            crate::disks::note_letters(&package.letters);
            all["package"] = package.view();
            all["unlocked"] = work::unlocked(&package).is_some().into();
            all["old"] = kept::old_partition(&package).is_some().into();
            all["package"]["windows"] = package.programs.iter().filter_map(|program| Some((program.id.clone(), wine::adopted(&program.id)?.into()))).collect::<serde_json::Map<_, _>>().into();
        }
        Ok(None) => {}
        Err(reason) => all["problem"] = reason.into(),
    }
    all
}

/// Programs have short names, so this is a file that the person chose.
fn is_file(from: &str) -> bool {
    from.ends_with(".uosmove")
}

/// The files with sign-ins of a program in the package, or one that the person chose.
fn files(from: &str) -> Answer<Vec<PathBuf>> {
    if is_file(from) {
        return Ok(vec![PathBuf::from(full_path(from)?)]);
    }
    let package = package()?;
    let program = package.programs.iter().find(|program| program.id == from).ok_or("There are no sign-ins for this program")?;
    Ok(program.sign_ins.iter().map(|one| package.root.join(&one.inside)).collect())
}

/// One profile of the old browser: its folder, its name, and what its file holds.
type Profile = (String, String, Value);

/// All of them are opened before anything is changed, so a wrong password changes nothing.
fn profiles(package: &Package, from: &str, password: &str, locked: Option<&Locked>) -> Answer<Vec<Profile>> {
    let program = package.programs.iter().find(|program| program.id == from).ok_or("There are no sign-ins for this program")?;
    let mut all: Vec<Profile> = Vec::new();
    for one in &program.sign_ins {
        let folder = if one.folder.is_empty() { "Default" } else { &one.folder };
        all.push((folder.to_owned(), one.profile.clone(), signin::open(&package.root.join(&one.inside), password)?));
    }
    // A profile can have passwords or data of sites and no file from the extension.
    for item in locked.into_iter().flat_map(|locked| &locked.items).filter(|item| item.program == from) {
        if !all.iter().any(|(folder, _, _)| folder == item.profile()) {
            all.push((item.profile().to_owned(), String::new(), json!({ "browser": from })));
        }
    }
    if all.is_empty() { Err("There are no sign-ins for this program".into()) } else { Ok(all) }
}

/// Adds what one profile got to what the others got.
fn add_up(all: &mut Value, one: Value, profile: &str) {
    for (key, value) in one.as_object().into_iter().flatten() {
        match value {
            Value::Array(new) => {
                let mut list = all[key].as_array().cloned().unwrap_or_default();
                list.extend(new.iter().map(|one| { let mut one = one.clone(); one["profile"] = profile.into(); one }));
                all[key] = list.into();
            }
            Value::Object(counts) => counts.iter().for_each(|(name, count)| {
                all[key][name] = (all[key][name].as_u64().unwrap_or(0) + count.as_u64().unwrap_or(0)).into();
            }),
            Value::Number(count) => all[key] = (all[key].as_u64().unwrap_or(0) + count.as_u64().unwrap_or(0)).into(),
            other => all[key] = other.clone(),
        }
    }
}

fn take_sign_ins(from: &str, password: &str, to: &str, wanted: &Value) -> Answer<Value> {
    passwords::gate()?;
    let (to, parts) = (browsers::find(to)?, browsers::Parts::read(wanted));
    if to.runs() {
        return Err(browsers::OPEN.into());
    }
    if is_file(from) {
        let all = signin::open(&PathBuf::from(full_path(from)?), password)?;
        if wanted["stay"] == true {
            browsers::set_stay(true)?;
        }
        return browsers::take_in(all, to, "Default", parts, None);
    }
    let package = package()?;
    let locked = if locked::is_there(&package) {
        work::unlock(&package, password)?;
        work::unlocked(&package)
    } else {
        None
    };
    let all = profiles(&package, from, password, locked.as_deref())?;
    if wanted["stay"] == true {
        browsers::set_stay(true)?;
    }
    let mut sum = json!({});
    for (folder, name, content) in all {
        let profile = work::profile(to, from, &folder, &name)?;
        let mut one = json!({});
        let mut list = None;
        if let Some(locked) = locked.as_deref() {
            // Before the browser is started, because it reads these files at its start.
            if let Some(reason) = parts.sign_ins.then(|| bring_site_data(&package, locked, from, &folder, to, &profile)).flatten() {
                one["siteData"] = reason.into();
            }
            let is_it = |item: &&locked::Item| item.kind == Kind::Passwords && item.program == from && item.profile() == folder;
            if let Some(item) = locked.items.iter().find(is_it).filter(|_| wanted["passwords"] == true) {
                list = Some((item, locked.secret(item)?));
            }
        }
        let done = browsers::take_in(content, to, &profile, parts, list.as_ref().map(|(_, list)| &list[..]));
        if let Some((item, mut list)) = list {
            pipe::wipe(&mut list);
            if let (Ok(_), Some(locked)) = (&done, locked.as_deref()) {
                work::note_items(&package, locked, &[(&item.blob, Ok(()))]);
            }
        }
        add_up(&mut sum, done?, &profile);
        add_up(&mut sum, one, &profile);
    }
    if let Some(text) = said_after(parts) {
        finish_sign_ins(package, from, text);
    }
    Ok(sum)
}

/// What the program says after its file was opened. Nothing when the person took only something else out
/// of it, such as the bookmarks: then the sign-ins are still nowhere but in the file.
fn said_after(parts: browsers::Parts) -> Option<&'static str> {
    parts.sign_ins.then_some("The sign-ins are in place. Please open the sites that are important to you and check them")
}

/// Lays the next file with sign-ins into a folder for the extension, and opens the browser there.
fn hand(from: &str, to: &str, at: usize, language: &str) -> Answer<Value> {
    let to = browsers::find(to)?;
    hand::check(to)?;
    if is_file(from) {
        let file = PathBuf::from(full_path(from)?);
        return hand::add(to, &hand::Turn { from, file: &file, profile: "Default", name: "", at: 0, count: 1 }, language);
    }
    let package = package()?;
    let program = package.programs.iter().find(|program| program.id == from).ok_or("There are no sign-ins for this program")?;
    let one = program.sign_ins.get(at).ok_or("There are no sign-ins for this program")?;
    let folder = if one.folder.is_empty() { "Default" } else { &one.folder };
    let profile = work::profile(to, from, folder, &one.profile)?;
    // The browser reads what its sites have saved at its start.
    if let Some(locked) = work::unlocked(&package) {
        bring_site_data(&package, &locked, from, folder, to, &profile);
    }
    let file = package.root.join(&one.inside);
    hand::add(to, &hand::Turn { from, file: &file, profile: &profile, name: &one.profile, at, count: program.sign_ins.len() }, language)
}

/// The person says that the page of the extension is done with the profile `of`. The next one follows,
/// if there is one. A second click is still about the first profile, and says nothing about the next.
fn handed(language: &str, of: Option<u64>) -> Answer<Value> {
    let now = hand::now();
    if now["way"] == "add" && now["at"].as_u64() != of {
        return Ok(now);
    }
    let (from, to) = (now["from"].as_str().unwrap_or_default(), now["browser"].as_str().unwrap_or_default());
    let (at, count) = (now["at"].as_u64().unwrap_or(0) as usize + 1, now["count"].as_u64().unwrap_or(0) as usize);
    if now["way"] != "add" || at >= count {
        hand::end()?;
        if now["way"] == "add" && !is_file(from) {
            finish_sign_ins(package()?, from, "You confirmed that the sign-ins were added. Please open the sites that are important to you and check them");
        }
        return Ok(Value::Null);
    }
    hand(from, to, at, language)
}

fn finish_sign_ins(package: Package, from: &str, text: &str) {
    if let Some(locked) = work::unlocked(&package) {
        let list = |item: &&locked::Item| item.kind == Kind::Passwords && item.program == from && !work::has_item(&item.blob);
        let later = "Passwords can be added to Brave or Chromium. Please open the sign-ins once more and choose one of them";
        let left: Vec<_> = locked.items.iter().filter(list).map(|item| (item.blob.as_str(), Err(later.to_owned()))).collect();
        work::note_items(&package, &locked, &left);
    }
    work::opened(from);
    work::set(from, "ask", text, true);
    // What is left on the old drive is counted again.
    let _ = work::start(package, &[]);
}

/// What sites have saved goes into the closed browser. Returns why that did not work.
fn bring_site_data(package: &Package, locked: &Locked, from: &str, folder: &str, to: &browsers::Browser, profile: &str) -> Option<String> {
    let files: Vec<&str> = locked.items.iter().filter(|item| item.kind == Kind::File && item.program == from && item.folder == folder).map(|item| item.blob.as_str()).collect();
    if files.iter().all(|blob| work::has_item(blob)) {
        return None;
    }
    let done = browsers::put_site_data(locked, from, folder, to, profile).map(drop);
    work::note_items(package, locked, &files.iter().map(|blob| (*blob, done.clone())).collect::<Vec<_>>());
    done.err()
}

/// The person said yes: the sign-ins are in the browser, and nobody needs the files any more.
fn forget_file(from: &str) -> Answer<Value> {
    passwords::gate()?;
    let files = files(from)?;
    // Before they go, so that a power cut leaves no package that looks damaged.
    if !is_file(from) {
        work::forget(&package()?, from)?;
    }
    for path in files.into_iter().filter(|path| path.exists()) {
        // Nothing else can be deleted this way.
        if path.extension().is_none_or(|end| end != "uosmove") {
            return Err("This is not a file with sign-ins".into());
        }
        std::fs::remove_file(&path).map_err(why)?;
        crate::safe::settle(path.parent().unwrap_or(&path));
    }
    Ok(Value::Null)
}

fn open(id: &str) -> Answer<Value> {
    if let Some(reason) = work::held(id) {
        return Err(reason);
    }
    if let Some(program) = wine::adopted(id) {
        return wine::launch(&program);
    }
    if let Ok(browser) = browsers::find(id) {
        return browser.show(None).map(|()| Value::Null);
    }
    if let Some(app) = work::app(id) {
        return apps::launch(app);
    }
    if let Some(file) = work::starter(id) {
        return crate::run::start("gio", &["launch", &file]).map(|()| Value::Null);
    }
    // Some programs of Windows are a page on the internet here.
    let is_web = package()?.programs.iter().any(|program| program.id == id && program.way == "web");
    let page = work::page(id).filter(|_| is_web).ok_or("This program is not installed")?;
    browsers::find("brave")?.show(Some(page)).map(|()| Value::Null)
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let text = |at: usize| args.get(at).and_then(Value::as_str).unwrap_or_default();
    let flag = |at: usize| args.get(at).and_then(Value::as_bool);
    let value = |at: usize| args.get(at).unwrap_or(&Value::Null);
    match name {
        "move.look" => Ok(look()),
        "move.check" => {
            let mut told = 0;
            let count = package()?.check(|done, all| {
                if done - told > 32 << 20 {
                    told = done;
                    work::tell(json!({ "checked": done, "all": all }));
                }
            })?;
            Ok(json!({ "files": count }))
        }
        "move.start" => {
            let again: Vec<String> = value(0).as_array().into_iter().flatten().filter_map(|id| id.as_str().map(str::to_owned)).collect();
            let package = package()?;
            if again.iter().any(|id| !package.programs.iter().any(|program| program.id == *id)) {
                return Err("Unknown request".into());
            }
            kept::open_old();
            if !kept::is_reachable(&package) {
                return Err("The Windows drive is not open. Your files on it are safe. Please check again in a moment, or restart the computer".into());
            }
            // With the password, the protected items come along too.
            if !text(1).is_empty() {
                work::unlock(&package, text(1))?;
            }
            work::start(package, &again)
        }
        "move.stop" => Ok(work::stop()),
        "move.done" => work::done(),
        "move.seen" => work::seen(&package()?.mark()),
        "move.open" => open(text(0)),
        "move.say" => work::say(package()?, text(0), flag(1) == Some(true)),
        "move.signins" => take_sign_ins(text(0), text(1), text(2), value(3)),
        "move.hand" => {
            passwords::gate()?;
            hand(text(0), text(1), 0, text(2))
        }
        "move.handed" => handed(text(0), value(1).as_u64()),
        "move.handEnd" => hand::end().map(|()| Value::Null),
        "move.saver" => {
            passwords::gate()?;
            hand::save(browsers::find(text(0))?)
        }
        "move.forget" => forget_file(text(0)),
        "move.stay" => browsers::set_stay(flag(0) == Some(true)).map(|()| Value::Null),
        "move.site" => {
            let site = text(0);
            let state = work::say_site(site, None)?;
            browsers::find(text(1))?.show_in(text(2), Some(&format!("https://{site}/")))?;
            Ok(state)
        }
        "move.extension" => {
            let page = text(0);
            if !signin::SHOPS.iter().any(|shop| page.starts_with(shop)) {
                return Err("This is not the page of an extension".into());
            }
            browsers::find(text(1))?.show_in(text(2), Some(page)).map(|()| Value::Null)
        }
        "move.siteSay" => work::say_site(text(0), Some(flag(1) == Some(true))),
        "move.browsers" => Ok(browsers::ALL.iter().map(browsers::Browser::view).collect()),
        "move.between" => {
            passwords::gate()?;
            browsers::between(text(0), text(1), browsers::Parts::read(value(2)))
        }
        "move.browser" => browsers::find(text(0))?.show(None).map(|()| Value::Null),
        "move.give" => kept::give(text(0)),
        "move.changed" => Ok(kept::changed().into()),
        _ => Err(format!("Unknown request: {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_shops_of_extensions_open() {
        assert!(call("move.extension", &["https://evil.example/".into(), "brave".into()]).unwrap_err().contains("not the page"));
        assert!(is_file("disk:1/a.uosmove") && is_file("edge.uosmove") && !is_file("edge"));
    }

    #[test]
    fn a_second_click_does_not_skip_a_profile() {
        let made = package::tests::Made::new("handed", &json!({ "version": 1 }), &[]);
        crate::files::HOME.set(Some(made.home()));
        let folder = made.home().join("Sign-Ins to Add");
        std::fs::create_dir_all(&folder).unwrap();
        // The first click has led from the first profile to the second and last one.
        let note = json!({ "way": "add", "from": "edge", "browser": "chrome", "at": 1, "count": 2 });
        std::fs::write(folder.join("about.json"), note.to_string()).unwrap();
        let answer = call("move.handed", &["en".into(), 0.into()]);
        let now = hand::now();
        crate::files::HOME.set(None);
        assert_eq!((answer, &now), (Ok(note.clone()), &note));
    }

    #[test]
    fn sign_ins_that_were_not_wanted_yet_still_wait() {
        let wanted = |sign_ins: bool| browsers::Parts::read(&json!({ "signins": sign_ins, "bookmarks": true, "history": true }));
        assert_eq!(said_after(wanted(false)), None);
        assert!(said_after(wanted(true)).unwrap().contains("in place"));
    }

    #[test]
    fn sign_ins_are_not_handed_over_without_the_password_of_the_account() {
        let args = ["edge", "chrome", "en"].map(Value::from);
        passwords::INSTALLED.set(true);
        for name in ["move.hand", "move.saver", "move.signins", "move.between", "move.forget"] {
            assert_eq!(call(name, &args).unwrap_err(), "password", "{name}");
        }
    }

    /// The steps for Chrome, with a made-up package on a drive and a Chrome that the script which
    /// starts this has put there. Nothing here looks into that browser.
    #[test]
    #[ignore = "starts Chrome, and writes to the home folder that HOME names"]
    fn chrome_gets_a_folder_for_each_profile() {
        assert!(crate::files::home().starts_with("/tmp"), "only with a home folder for this");
        let folder = crate::files::home().join("Sign-Ins to Add");
        let mut now = hand("edge", "chrome", 0, "en").unwrap();
        while !now.is_null() {
            let files = std::fs::read_dir(&folder).unwrap().count();
            println!("{} of {}: {} “{}”, {files} files, known after a new start: {}", now["at"], now["count"], now["profile"], now["name"], hand::now() == now);
            std::thread::sleep(std::time::Duration::from_secs(6));
            println!("while it is open: {:?}", handed("en", now["at"].as_u64()).map(|_| ()));
            crate::run::run("pkill", &["-f", "mh-chrome"], 5).ok();
            std::thread::sleep(std::time::Duration::from_secs(3));
            now = handed("en", now["at"].as_u64()).unwrap();
        }
        println!("folder left: {}, known: {}", folder.exists(), hand::now());
        println!("state: {}", work::state()["items"]["edge"]);
    }
}
