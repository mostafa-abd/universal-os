//! Starts the program that shows what lies above the windows of apps, and speaks with it. It runs
//! only while there is something to show. See bin/universal-os-overlay.

use crate::run::Answer;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const PROGRAM: &str = "/usr/libexec/universal-os/overlay";

struct Running {
    child: Child,
    input: ChildStdin,
    /// How many requests it got.
    sent: u64,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
/// Who waits for the answer to a question, by the number of the question.
static ASKED: Mutex<Option<HashMap<u64, Sender<Value>>>> = Mutex::new(None);
static HEAR: OnceLock<Box<dyn Fn(Value) + Send + Sync>> = OnceLock::new();

/// `hear` gets the news that are no answer: clicks, cards that have gone, what was chosen.
pub fn listen(hear: impl Fn(Value) + Send + Sync + 'static) {
    let _ = HEAR.set(Box::new(hear));
}

fn start() -> Answer<Running> {
    let mut child = Command::new(PROGRAM)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Nothing can be shown above the windows: {error}"))?;
    let (Some(input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("Nothing can be shown above the windows".into());
    };
    let id = child.id();
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Ok(news) = serde_json::from_str::<Value>(&line) {
                hear(id, news);
            }
        }
        end(id);
    });
    Ok(Running { child, input, sent: 0 })
}

fn hear(id: u32, news: Value) {
    if news["event"] == "quiet" {
        // Only if no request is on its way to it.
        let mut running = RUNNING.lock().unwrap();
        if running.as_ref().is_some_and(|running| running.child.id() == id && news["seen"] == running.sent) {
            stop(running.take());
            // While the lock is held, so that no newer card is told to be gone.
            if let Some(hear) = HEAR.get() {
                hear(json!({ "event": "empty" }));
            }
        }
        return;
    }
    if let Some(ask) = news["ask"].as_u64() {
        let asked = ASKED.lock().unwrap().as_mut().and_then(|asked| asked.remove(&ask));
        if let Some(asked) = asked {
            let _ = asked.send(news);
        }
        return;
    }
    if let Some(hear) = HEAR.get() {
        hear(news);
    }
}

/// Whether something can lie above the windows now.
pub fn is_running() -> bool {
    RUNNING.lock().unwrap().is_some()
}

/// It ends as soon as nobody can send it anything any more.
fn stop(running: Option<Running>) {
    if let Some(Running { mut child, input, .. }) = running {
        drop(input);
        std::thread::spawn(move || child.wait());
    }
}

/// The program is gone. Nobody waits for it any longer, and the next request starts it again.
fn end(id: u32) {
    let mut running = RUNNING.lock().unwrap();
    if running.as_ref().is_some_and(|running| running.child.id() == id) {
        stop(running.take());
        *ASKED.lock().unwrap() = None;
        drop(running);
        if let Some(hear) = HEAR.get() {
            hear(json!({ "event": "ended" }));
        }
    }
}

/// Sends a request, with the bytes of a picture if there is one.
pub fn send(request: &Value, picture: &[u8]) -> Answer<()> {
    let mut request = request.clone();
    if !picture.is_empty() {
        request["bytes"] = picture.len().into();
    }
    let line = format!("{request}\n");
    let mut running = RUNNING.lock().unwrap();
    for _ in 0..2 {
        if running.is_none() {
            *running = Some(start()?);
        }
        let Some(program) = running.as_mut() else { continue };
        program.sent += 1;
        let written = program.input.write_all(line.as_bytes()).and_then(|()| program.input.write_all(picture)).and_then(|()| program.input.flush());
        if written.is_ok() {
            return Ok(());
        }
        stop(running.take());
    }
    Err("Nothing can be shown above the windows now".into())
}

/// Only when it runs. There is nothing to take away otherwise.
pub fn send_if_running(request: &Value) {
    if RUNNING.lock().unwrap().is_some() {
        let _ = send(request, &[]);
    }
}

/// Sends a request and waits until it was done.
pub fn ask(mut request: Value, limit: Duration) -> Answer<Value> {
    static LAST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let number = LAST.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (sender, receiver) = channel();
    ASKED.lock().unwrap().get_or_insert_with(HashMap::new).insert(number, sender);
    request["ask"] = number.into();
    let sent = send(&request, &[]);
    let answer = sent.and_then(|()| receiver.recv_timeout(limit).map_err(|_| "Nothing can be shown above the windows now".into()));
    if let Some(asked) = ASKED.lock().unwrap().as_mut() {
        asked.remove(&number);
    }
    let answer = answer?;
    match answer["error"].as_str() {
        Some(reason) => Err(reason.to_owned()),
        None => Ok(answer),
    }
}

/// Takes the tools and the small picture away and waits until they are gone from the screen.
pub fn clear() {
    if RUNNING.lock().unwrap().is_some() {
        let _ = ask(json!({ "do": "clear" }), Duration::from_secs(2));
    }
}
