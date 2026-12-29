//! Mail for the shell. The bridge itself never talks to a mail server and never reads a letter:
//! it starts a second process of itself for that (service.rs), passes requests on, and carries
//! files between the folder of Mail and those of the user.

pub mod accounts;
mod find;
pub mod imap;
pub mod letter;
mod look;
pub mod net;
pub mod service;
pub mod smtp;
#[cfg(test)]
pub mod tests;

use crate::files;
use crate::online;
use crate::run::Answer;
use crate::save_places;
use accounts::folder;
use online::accounts::Secret;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The accounts with a password, as the list of all saved passwords names them. Those that signed in
/// on a website have none.
pub fn passwords() -> Vec<Value> {
    let named = |account: online::accounts::Account| {
        let name = if account.address.is_empty() { &account.user } else { &account.address };
        json!({ "kind": "mail", "id": account.id, "name": name })
    };
    online::accounts::load().into_iter().filter(|account| matches!(account.secret, Secret::Password(_))).map(named).collect()
}

pub fn password(id: &str) -> Option<String> {
    online::accounts::load().into_iter().find(|account| account.id == id).and_then(|account| match account.secret {
        Secret::Password(password) => Some(password),
        Secret::Website { .. } => None,
    })
}

type Waiting = Arc<Mutex<HashMap<u64, Sender<Answer<Value>>>>>;

struct Service {
    door: ChildStdin,
    waiting: Waiting,
}

static SERVICE: Mutex<Option<Service>> = Mutex::new(None);
static NEWS: Mutex<Option<Sender<Value>>> = Mutex::new(None);
static LAST: AtomicU64 = AtomicU64::new(0);

/// Tells about new letters, for as long as the desktop runs.
pub fn listen(mut on_news: impl FnMut(Value)) {
    let (sender, news) = channel();
    *NEWS.lock().unwrap() = Some(sender);
    if !online::accounts::load().is_empty() {
        let _ = with_service(|_| Ok(()));
    }
    news.iter().for_each(&mut on_news);
}

fn start() -> Answer<Service> {
    let mut child = Command::new("/proc/self/exe")
        .arg("--mail")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|error| format!("umails did not start: {error}"))?;
    let (Some(door), Some(output)) = (child.stdin.take(), child.stdout.take()) else { return Err("umails did not start".into()) };
    let waiting = Waiting::default();
    let answers = Arc::clone(&waiting);
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(mut message) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(event) = message.get_mut("event") {
                if let Some(news) = NEWS.lock().unwrap().as_ref() {
                    let _ = news.send(event.take());
                }
            } else if let Some(sender) = message["id"].as_u64().and_then(|id| answers.lock().unwrap().remove(&id)) {
                let _ = sender.send(match message["error"].as_str() {
                    Some(reason) => Err(reason.to_owned()),
                    None => Ok(message["answer"].take()),
                });
            }
        }
        let _ = child.wait();
        // Another one may have been started already.
        SERVICE.lock().unwrap().take_if(|service| Arc::ptr_eq(&service.waiting, &answers));
        answers.lock().unwrap().clear();
        std::thread::sleep(Duration::from_secs(20));
        if !online::accounts::load().is_empty() {
            let _ = with_service(|_| Ok(()));
        }
    });
    Ok(Service { door, waiting })
}

fn with_service<T>(work: impl FnOnce(&mut Service) -> Answer<T>) -> Answer<T> {
    let mut service = SERVICE.lock().unwrap();
    if service.is_none() {
        *service = Some(start()?);
    }
    work(service.as_mut().expect("it was started above"))
}

/// Asks the process of Mail, which also has the calendars and contacts of accounts.
pub fn ask(name: &str, about: &Value) -> Answer<Value> {
    let id = LAST.fetch_add(1, Ordering::Relaxed);
    let (sender, answer) = channel();
    with_service(|service| {
        service.waiting.lock().unwrap().insert(id, sender);
        let line = format!("{}\n", json!({ "id": id, "ask": name, "about": about }));
        service.door.write_all(line.as_bytes()).map_err(|_| "umails stopped. Try again".into())
    })?;
    answer.recv().unwrap_or_else(|_| Err("umails stopped. Try again".into()))
}

/// Copies the files of a new letter into the folder of Mail, because its process sees no others.
fn bring_files(about: &mut Value) -> Answer<Vec<std::path::PathBuf>> {
    let mut copies = Vec::new();
    for file in about["files"].as_array_mut().into_iter().flatten() {
        let Some(path) = file["path"].as_str().map(str::to_owned) else { continue };
        let name = format!("out-{}", LAST.fetch_add(1, Ordering::Relaxed));
        let copy = folder().join(&name);
        copies.push(copy.clone());
        if let Err(reason) = files::copy_out(&path, &copy) {
            remove(&copies);
            return Err(format!("“{}” could not be attached: {reason}", path.rsplit('/').next().unwrap_or_default()));
        }
        *file = json!({ "file": name, "name": path.rsplit('/').next() });
    }
    Ok(copies)
}

fn remove(files: &[std::path::PathBuf]) {
    for file in files {
        let _ = std::fs::remove_file(file);
    }
}

/// Files that a crash left behind.
fn tidy() {
    let left = std::fs::read_dir(folder()).into_iter().flatten().flatten();
    let ours = left.filter(|entry| entry.file_name().to_str().is_some_and(|name| name.starts_with("in-") || name.starts_with("out-")));
    remove(&ours.map(|entry| entry.path()).collect::<Vec<_>>());
}

pub use find::servers;

/// Does what the page asked. The request is one object, for example { account, box, uid }.
pub fn call(name: &str, about: &Value) -> Answer<Value> {
    match name {
        "mail.accounts" => {
            static TIDY: std::sync::Once = std::sync::Once::new();
            TIDY.call_once(tidy);
            let list = online::accounts::load();
            Ok(list.iter().filter(|account| account.is_on("mail")).filter_map(|account| Some(account.for_mail()?.show())).collect())
        }
        "mail.save" => {
            let saved = ask(name, about)?;
            let (Some(file), Some(name)) = (saved["file"].as_str().filter(|file| file.starts_with("in-") && !file.contains('/')), saved["name"].as_str()) else {
                return Err("The file was not saved".into());
            };
            save_places::folder("mail")?;
            let place = save_places::path("mail")?;
            let name = files::take_in(&folder().join(file), &place, &letter::clean_name(name))?;
            Ok(json!({ "name": name, "place": place }))
        }
        "mail.send" | "mail.draft" => {
            let mut about = about.clone();
            let copies = bring_files(&mut about)?;
            let result = ask(name, &about);
            remove(&copies);
            result
        }
        _ => ask(name, about),
    }
}
