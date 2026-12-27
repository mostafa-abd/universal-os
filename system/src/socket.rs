//! The doors between the bridge, which has no more rights than the user, and the helpers that run
//! as root. A request is one line of JSON. The answer is a line with "answer" or "error", and
//! before it there can be lines with "event".

use crate::run::Answer;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// The first user of the desktop, in the live system and after installing.
pub const USER_ID: u32 = 1000;
/// Other people have the numbers up to this one, see people.rs. Some doors are only open for the
/// first user, as the rights of the socket say.
const LAST_USER: u32 = 1050;
/// The longest is a small picture.
const LONGEST_LINE: usize = 64 * 1024;
/// systemd passes the first socket under this number.
const FIRST_SOCKET: i32 = 3;

fn line_of(value: &Value) -> Vec<u8> {
    let mut line = value.to_string().into_bytes();
    line.push(b'\n');
    line
}

/* ---------- The bridge asks ---------- */

/// Sends one request and waits for its answer, however long it takes.
pub fn ask(door: &str, request: &Value, on_event: impl FnMut(Value)) -> Answer<Value> {
    let mut stream = UnixStream::connect(door).map_err(|_| "This is not available on this system".to_owned())?;
    stream.write_all(&line_of(request)).map_err(|error| error.to_string())?;
    read_answer(BufReader::new(stream), on_event)
}

/// For news that go on and on: it leaves as soon as `on_event` says no.
#[allow(dead_code)]
pub fn follow(door: &str, request: &Value, on_event: impl FnMut(Value) -> bool) -> Answer<()> {
    follow_line(call(door, request)?, on_event)
}

/// Sends one request. The line that is open then can also be closed from somewhere else.
#[allow(dead_code)]
pub fn call(door: &str, request: &Value) -> Answer<UnixStream> {
    let mut stream = UnixStream::connect(door).map_err(|_| "This is not available on this system".to_owned())?;
    stream.write_all(&line_of(request)).map_err(|error| error.to_string())?;
    Ok(stream)
}

#[allow(dead_code)]
pub fn follow_line(stream: UnixStream, mut on_event: impl FnMut(Value) -> bool) -> Answer<()> {
    let mut lines = BufReader::new(stream).lines();
    while let Some(Ok(line)) = lines.next() {
        // One line at a time, so that this knows about each of them.
        let mut goes_on = true;
        let is_event = serde_json::from_str::<Value>(&line).is_ok_and(|message| message.get("event").is_some());
        let answer = read_answer(line.as_bytes(), |event| goes_on = on_event(event));
        if !is_event {
            return answer.map(|_| ());
        }
        if !goes_on {
            return Ok(());
        }
    }
    Err("The system no longer responds".into())
}

fn read_answer(input: impl BufRead, mut on_event: impl FnMut(Value)) -> Answer<Value> {
    for line in input.lines().map_while(Result::ok) {
        let Ok(mut message) = serde_json::from_str::<Value>(&line) else { break };
        if let Some(event) = message.get_mut("event") {
            on_event(event.take());
        } else if let Some(reason) = message["error"].as_str() {
            return Err(reason.to_owned());
        } else {
            return Ok(message["answer"].take());
        }
    }
    Err("The system no longer responds".into())
}

/* ---------- The helper answers ---------- */

/// The other end of a request, for news before the answer.
pub struct Caller {
    stream: UnixStream,
    /// The number of the user who asks.
    #[allow(dead_code)]
    pub uid: u32,
}

impl Caller {
    /// A caller that left does not matter: the work goes on without it.
    pub fn tell(&mut self, event: Value) -> bool {
        self.stream.write_all(&line_of(&json!({ "event": event }))).is_ok()
    }

    /// The number of the open line, to wait for its end.
    #[allow(dead_code)]
    pub fn number(&self) -> i32 {
        self.stream.as_raw_fd()
    }

    fn finish(mut self, result: Answer<Value>) {
        let message = match result {
            Ok(value) => json!({ "answer": value }),
            Err(reason) => json!({ "error": reason }),
        };
        let _ = self.stream.write_all(&line_of(&message));
    }
}

fn user_of(stream: &UnixStream) -> Option<u32> {
    let mut peer = libc::ucred { pid: 0, uid: u32::MAX, gid: u32::MAX };
    let mut size = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            std::ptr::from_mut(&mut peer).cast(),
            &mut size,
        )
    };
    (result == 0).then_some(peer.uid)
}

/// Written in a way that the compiler does not leave out.
fn wipe(bytes: &mut [u8]) {
    bytes.iter_mut().for_each(|byte| unsafe { std::ptr::from_mut(byte).write_volatile(0) });
}

/// Every text of a request can be a password, so none of them stays in memory.
fn forget(value: &mut Value) {
    match value {
        // Zeros are still a correct text.
        Value::String(text) => wipe(unsafe { text.as_bytes_mut() }),
        Value::Array(list) => list.iter_mut().for_each(forget),
        Value::Object(map) => map.values_mut().for_each(forget),
        _ => {}
    }
}

fn read_request(mut input: impl Read) -> Answer<Value> {
    // It never grows, because that would leave copies behind.
    let mut line = vec![0; LONGEST_LINE];
    let mut end = 0;
    while end < line.len() && !line[..end].contains(&b'\n') {
        match input.read(&mut line[end..]) {
            Ok(0) => break,
            Ok(size) => end += size,
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(_) => {
                wipe(&mut line);
                return Err("The request was not delivered".into());
            }
        }
    }
    let request = line[..end].split_inclusive(|byte| *byte == b'\n').next().filter(|line| line.ends_with(b"\n"));
    let request = request.and_then(|line| serde_json::from_slice::<Value>(line).ok()).filter(Value::is_object);
    wipe(&mut line);
    // Never says what was in it: it can hold a password.
    request.ok_or_else(|| "The request was not understood".into())
}

/// Answers requests on the socket that systemd passed, each in a thread of its own. Returns after
/// `idle` without a request, as soon as `may_leave` agrees, and systemd starts it again later.
pub fn serve(
    idle: Duration,
    may_leave: impl Fn() -> bool,
    answer: impl Fn(&Value, &mut Caller) -> Answer<Value> + Send + Sync + 'static,
) -> Answer<()> {
    let number = |name: &str| std::env::var(name).ok().and_then(|text| text.parse::<u32>().ok());
    if number("LISTEN_FDS") != Some(1) || number("LISTEN_PID") != Some(std::process::id()) {
        return Err("This program is started by systemd".into());
    }
    unsafe { libc::fcntl(FIRST_SOCKET, libc::F_SETFD, libc::FD_CLOEXEC) };
    let door = unsafe { UnixListener::from_raw_fd(FIRST_SOCKET) };
    let answer = Arc::new(answer);
    let busy = Arc::new(AtomicUsize::new(0));
    loop {
        let mut waiting = libc::pollfd { fd: door.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        let ready = unsafe { libc::poll(&mut waiting, 1, idle.as_millis() as i32) };
        if ready == 0 && busy.load(Ordering::SeqCst) == 0 && may_leave() {
            return Ok(());
        }
        if ready <= 0 {
            continue;
        }
        let Ok((stream, _)) = door.accept() else {
            // Too many lines are open. The one who waits is still there, so this would never rest.
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        let Some(uid) = user_of(&stream).filter(|uid| (USER_ID..=LAST_USER).contains(uid)) else { continue };
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
        let (answer, busy) = (Arc::clone(&answer), Arc::clone(&busy));
        busy.fetch_add(1, Ordering::SeqCst);
        std::thread::spawn(move || {
            let request = read_request(&stream);
            let mut caller = Caller { stream, uid };
            let result = request.and_then(|mut request| {
                let result = answer(&request, &mut caller);
                forget(&mut request);
                result
            });
            caller.finish(result);
            busy.fetch_sub(1, Ordering::SeqCst);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_come_before_the_answer() {
        let mut seen = Vec::new();
        let text = "{\"event\":1}\n{\"event\":{\"step\":\"copy\"}}\n{\"answer\":[2]}\n{\"event\":3}\n";
        assert_eq!(read_answer(text.as_bytes(), |event| seen.push(event)), Ok(json!([2])));
        assert_eq!(seen, [json!(1), json!({ "step": "copy" })]);
    }

    #[test]
    fn errors_and_a_lost_helper_are_told() {
        assert_eq!(read_answer("{\"error\":\"No\"}\n".as_bytes(), |_| ()), Err("No".into()));
        assert_eq!(read_answer("{\"event\":1}\n".as_bytes(), |_| ()), Err("The system no longer responds".into()));
    }

    #[test]
    fn a_request_is_one_whole_short_line() {
        assert_eq!(read_request("{\"ask\":\"disks\"}\nmore".as_bytes()), Ok(json!({ "ask": "disks" })));
        let long = format!("{{\"ask\":\"{}\"}}\n", "a".repeat(70_000));
        for text in ["", "{\"ask\":\"disks\"}", "[1]\n", "secret\n", long.as_str()] {
            let error = read_request(text.as_bytes()).unwrap_err();
            assert_eq!(error, "The request was not understood");
        }
    }

    #[test]
    fn no_text_of_a_request_is_kept() {
        let mut request = json!({ "ask": "unlock", "password": "geheim", "answers": { "list": ["ü", 7] } });
        forget(&mut request);
        assert_eq!(request["password"], "\0".repeat(6));
        assert_eq!(request["answers"], json!({ "list": ["\0\0", 7] }));
    }
}
