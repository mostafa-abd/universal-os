//! Office is one app in one window: the page of Office in Universal OS turns into a document and
//! back, and a document that opens later comes into the window that is there already.
//! `office/fetch.sh` of Universal OS copies this file into the programs. Without the shell of
//! Universal OS nothing here does anything, and each program behaves as it does elsewhere.

use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Write};
use std::net::Shutdown;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

const BRIDGE: &str = "/usr/libexec/universal-os/bridge";
/// So long a second start waits for the first one, which may be busy with a large file.
const PATIENCE: Duration = Duration::from_secs(5);
const MOST: u64 = 1 << 20;
/// The page of Office is drawn by then, and the last document can go without a gap.
const PAGE_IS_THERE: Duration = Duration::from_millis(350);

/// What the second starts asked for: the files of each, or none for a new document.
static ASKED: Mutex<VecDeque<Vec<PathBuf>>> = Mutex::new(VecDeque::new());
/// Draws the window again, so that it looks at [`ASKED`].
static WAKE: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
/// Where later starts find this one.
static SOCKET: OnceLock<PathBuf> = OnceLock::new();
/// The size of the window that was drawn last, and where in it the pointer was.
static SEEN: Mutex<([f32; 2], Option<[f32; 2]>)> = Mutex::new(([0.0; 2], None));

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The folder of the session of Universal OS.
fn folder() -> Option<PathBuf> {
    let folder = PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?).join("universal-os");
    folder.is_dir().then_some(folder)
}

/// Whether there is a page of Office to go back to.
pub fn has_home() -> bool {
    static HOME: OnceLock<bool> = OnceLock::new();
    *HOME.get_or_init(|| folder().is_some() && Path::new(BRIDGE).exists())
}

/* ---------- The first picture ---------- */

/// How the first window looks, as far as the shell says it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Start {
    pub size: Option<[f32; 2]>,
    pub dark: Option<bool>,
}

/// "dark 1180 648" is what system/src/office_place.rs writes.
fn read_start(text: &str) -> Start {
    let mut words = text.split_whitespace();
    let dark = match words.next() {
        Some("dark") => Some(true),
        Some("light") => Some(false),
        _ => None,
    };
    let mut side = || words.next()?.parse::<u16>().ok().filter(|side| (200..=16_000).contains(side)).map(f32::from);
    let size = side().zip(side()).map(|(width, height)| [width, height]);
    Start { size, dark }
}

/// The size and the look of the window, so that nothing jumps and nothing blinks at the start.
pub fn start() -> Start {
    static START: OnceLock<Start> = OnceLock::new();
    *START.get_or_init(|| folder().and_then(|folder| std::fs::read_to_string(folder.join("office")).ok()).map(|text| read_start(&text)).unwrap_or_default())
}

/* ---------- One window for all documents ---------- */

/// Gives the files to the program when it is open already. True means that this start is over.
/// `program` is the name in the shell: writer, tables, slides or pdf.
pub fn handed_over(program: &str, files: &[PathBuf]) -> bool {
    let Some(folder) = folder() else { return false };
    let socket = folder.join(format!("office-{program}"));
    hand(&socket, files).is_ok() || !listen(&socket, program) && hand(&socket, files).is_ok()
}

fn hand(socket: &Path, files: &[PathBuf]) -> std::io::Result<()> {
    let mut stream = UnixStream::connect(socket)?;
    stream.set_read_timeout(Some(PATIENCE))?;
    stream.set_write_timeout(Some(PATIENCE))?;
    for file in files {
        let full = std::path::absolute(file)?;
        stream.write_all(full.as_os_str().as_bytes())?;
        stream.write_all(b"\0")?;
    }
    stream.shutdown(Shutdown::Write)?;
    let mut answer = [0; 2];
    stream.read_exact(&mut answer)?;
    if &answer == b"ok" { Ok(()) } else { Err(ErrorKind::InvalidData.into()) }
}

/// Listens for later starts. False when another start was faster.
fn listen(socket: &Path, program: &str) -> bool {
    // The socket of a program that is gone stays, and nobody answers there.
    if UnixStream::connect(socket).is_err_and(|error| error.kind() == ErrorKind::ConnectionRefused) {
        let _ = std::fs::remove_file(socket);
    }
    let listener = match UnixListener::bind(socket) {
        Ok(listener) => listener,
        Err(error) => return error.kind() != ErrorKind::AddrInUse,
    };
    let _ = SOCKET.set(socket.to_owned());
    let program = program.to_owned();
    let serve = move || {
        for stream in listener.incoming().flatten() {
            let Some(files) = take(stream) else { continue };
            lock(&ASKED).push_back(files);
            draw_again();
            // The window comes to the front. Only the shell can do that, and a window that waits
            // in the dock is not drawn, so it would not look at what was asked either.
            if lock(&SEEN).0[0] > 0.0 {
                run_bridge(&["--open-app", &program]);
            }
        }
    };
    let _ = std::thread::Builder::new().name("office-window".into()).spawn(serve);
    true
}

fn take(mut stream: UnixStream) -> Option<Vec<PathBuf>> {
    stream.set_read_timeout(Some(PATIENCE)).ok()?;
    let mut bytes = Vec::new();
    Read::by_ref(&mut stream).take(MOST).read_to_end(&mut bytes).ok()?;
    let files = read_files(&bytes)?;
    stream.write_all(b"ok").ok()?;
    Some(files)
}

/// Full paths, with a zero after each.
fn read_files(bytes: &[u8]) -> Option<Vec<PathBuf>> {
    if bytes.is_empty() {
        return Some(Vec::new());
    }
    let paths = bytes.strip_suffix(b"\0")?.split(|byte| *byte == 0);
    paths.map(|path| Some(PathBuf::from(std::ffi::OsString::from_vec(path.to_vec()))).filter(|path| path.is_absolute())).collect()
}

/// Says how to draw the window again when a later start asks for something.
pub fn connect(wake: impl Fn() + Send + Sync + 'static) {
    let _ = WAKE.set(Box::new(wake));
}

/// Draws the window once more, for something that is left to do after this picture.
pub fn draw_again() {
    if let Some(wake) = WAKE.get() {
        wake();
    }
}

/// What the next later start asked for: its files, or an empty list for a new document.
pub fn asked() -> Option<Vec<PathBuf>> {
    lock(&ASKED).pop_front()
}

/* ---------- Back to the page of Office ---------- */

/// Remembers the window that is drawn now, in the pixels of the desktop. Of several windows the
/// one that is used counts.
pub fn seen(size: [f32; 2], pointer: Option<[f32; 2]>, is_used: bool) {
    let mut last = lock(&SEEN);
    if is_used || last.0[0] == 0.0 {
        *last = (size, pointer);
    }
}

/// The size, and the place of the pointer, by which the shell finds out where the window is.
fn home_words(size: [f32; 2], pointer: Option<[f32; 2]>) -> Vec<String> {
    let number = |side: f32| side.round().clamp(0.0, 16_000.0).to_string();
    let mut words = vec!["--open-app".to_owned(), "office".to_owned()];
    words.extend(size.into_iter().chain(pointer.unwrap_or_default()).map(number));
    words
}

fn call_home() {
    let (size, pointer) = *lock(&SEEN);
    let words = home_words(size, pointer);
    run_bridge(&words.iter().map(String::as_str).collect::<Vec<_>>());
}

/// Shows the page of Office at the place of this window, which waits in the dock then.
pub fn home() {
    let _ = std::thread::Builder::new().name("office-home".into()).spawn(call_home);
}

/// The same when the last document was closed and the program ends: the page comes first.
pub fn home_and_leave() {
    if has_home() {
        // A document that opens now needs a program that stays.
        if let Some(socket) = SOCKET.get() {
            let _ = std::fs::remove_file(socket);
        }
        call_home();
        std::thread::sleep(PAGE_IS_THERE);
        // One that came in the same moment was accepted here, and gets a program of its own.
        if let Ok(program) = std::env::current_exe() {
            start_what_is_left(&program);
        }
    }
}

fn start_what_is_left(program: &Path) {
    while let Some(files) = asked() {
        let _ = Command::new(program).args(files).stdin(Stdio::null()).spawn();
    }
}

/* ---------- Who writes ---------- */

/// The full name of the account with this home folder, or its short one.
fn person_in(accounts: &str, home: &str) -> Option<String> {
    let mut lines = accounts.lines().map(|line| line.split(':').collect::<Vec<_>>());
    let account = lines.find(|account| account.get(5) == Some(&home))?;
    let full = account[4].split(',').next().unwrap_or_default().trim();
    let name = if full.is_empty() { account[0] } else { full };
    (!name.is_empty()).then(|| name.to_owned())
}

/// Comments and changes have the name of the person, where a program only has one of its own.
pub fn name_person(name: &mut String, of_program: &str) {
    if name != of_program || !has_home() {
        return;
    }
    let accounts = std::fs::read_to_string("/etc/passwd").unwrap_or_default();
    let home = std::env::var("HOME").unwrap_or_default();
    if let Some(person) = person_in(&accounts, &home) {
        *name = person;
    }
}

fn run_bridge(words: &[&str]) {
    let _ = Command::new(BRIDGE).args(words).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_picture_is_read() {
        assert_eq!(read_start("dark 1180 648\n"), Start { size: Some([1180.0, 648.0]), dark: Some(true) });
        assert_eq!(read_start("light\n"), Start { size: None, dark: Some(false) });
        for bad in ["", "blue", "pink 1 2", "blue 10 900"] {
            assert_eq!(read_start(bad), Start::default(), "{bad}");
        }
        assert_eq!(read_start("dark 90000 10").size, None);
        assert_eq!(read_start("dark 900").size, None);
    }

    #[test]
    fn only_full_paths_are_taken() {
        assert_eq!(read_files(b""), Some(vec![]));
        assert_eq!(read_files(b"/a b\0/\xff\0").map(|files| files.len()), Some(2));
        assert_eq!(read_files(b"plan.txt\0"), None);
        assert_eq!(read_files(b"/cut off"), None);
        assert_eq!(read_files(b"\0"), None);
    }

    #[test]
    fn the_shell_gets_whole_numbers() {
        assert_eq!(home_words([1180.4, 647.6], Some([20.0, 10.0])), ["--open-app", "office", "1180", "648", "20", "10"]);
        assert_eq!(home_words([1180.0, 648.0], None)[4..], ["0", "0"]);
    }

    #[test]
    fn the_person_has_the_name_of_the_account() {
        let accounts = "root:x:0:0:root:/root:/bin/bash\nmona:x:1000:1000:Mona Ali,,,:/home/mona:/bin/bash\nsam:x:1001:1001::/home/sam:/bin/sh\nbad";
        assert_eq!(person_in(accounts, "/home/mona").as_deref(), Some("Mona Ali"));
        assert_eq!(person_in(accounts, "/home/sam").as_deref(), Some("sam"));
        assert_eq!(person_in(accounts, "/home/nobody"), None);
    }

    #[test]
    fn a_second_start_gives_its_files_to_the_first() {
        let folder = std::env::temp_dir().join(format!("office-window-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let socket = folder.join("office-writer");
        assert!(hand(&socket, &[]).is_err());
        // One that is left over does not matter.
        drop(UnixListener::bind(&socket).unwrap());
        assert!(listen(&socket, "writer"));
        assert!(!listen(&socket, "writer"));
        hand(&socket, &[]).unwrap();
        hand(&socket, &["/tmp/a.docx".into(), "/tmp/b.docx".into()]).unwrap();
        // The answer comes after the files were read, and a moment before they are in the list.
        let mut all = Vec::new();
        for _ in 0..200 {
            all.extend(asked());
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(all, [vec![], vec![PathBuf::from("/tmp/a.docx"), PathBuf::from("/tmp/b.docx")]]);
        // What nobody took before the program ends is started again.
        let left = folder.join("left");
        hand(&socket, &[left.clone()]).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        start_what_is_left(Path::new("/bin/mkdir"));
        std::thread::sleep(Duration::from_millis(500));
        assert!(left.is_dir() && asked().is_none());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
