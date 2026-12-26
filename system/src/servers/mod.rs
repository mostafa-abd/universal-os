//! Servers in Files: shared folders of Windows, Mac and network disks, SFTP, WebDAV, FTP, and the
//! disks of companies on the internet. While one is connected it is a disk like the others, see
//! disks.rs, so every app can open its files.
//!
//! The kernel connects shared folders of Windows, see smb.rs, and sshfs, which is in the system,
//! mounts SFTP. rclone knows all the others. It comes from Debian when somebody connects the first
//! of them. Both programs run as services of the user, like those in phone/places.rs, and only
//! while the server is connected.
//!
//! What was saved is in one folder that only the user can read and that the page cannot open. A
//! password is never an argument of a program and never goes back to the page. See SECURITY.md.

mod address;
mod find;
mod smb;

use crate::archives::room::Job;
use crate::extra::{self, Package};
use crate::files::{home, why};
use crate::run::{run, run_with, words_of, Answer};
use crate::safe;
use crate::secrets::aes::Aes;
use crate::{disks, owner};
use address::{Address, Kind};
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

/// Phones have smaller numbers. The number of a server stays the same for ever, so that a folder
/// on it can be a favourite.
pub const FIRST: u64 = 2_000_000;
const GONE: &str = "This server is not connected";
const UNKNOWN: &str = "This server is no longer known";
/// The size of the package and of the program in it, in MB.
const SIZES: (u32, u32) = (16, 59);
const OLD: Duration = Duration::from_secs(60 * 24 * 3600);
/// The name of the server inside its own file for rclone.
const IT: &str = "server";

#[derive(Clone, Debug)]
struct Server {
    id: u64,
    name: String,
    address: Address,
    /// Whether the password is kept on the disk.
    keep: bool,
    /// Whether it is connected when the user signs in.
    auto: bool,
    state: &'static str,
    note: Option<String>,
    /// The number of its file system while it is mounted.
    device: Option<u64>,
}

#[derive(Default)]
struct All {
    servers: Vec<Server>,
    last: u64,
    is_loaded: bool,
}

static ALL: Mutex<All> = Mutex::new(All { servers: Vec::new(), last: FIRST, is_loaded: false });
/// One program at a time is fetched or waits for a sign-in, and this ends it.
static STOP: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

/* ---------- What was saved ---------- */

fn folder() -> PathBuf {
    if cfg!(test) {
        return std::env::temp_dir().join(format!("uos-servers-{}", std::process::id()));
    }
    home().join(".config/universal-os/servers")
}

/// In memory: what is there only until the computer is turned off.
fn passing() -> PathBuf {
    let run = std::env::var_os("XDG_RUNTIME_DIR").map_or_else(|| PathBuf::from("/run/user/1000"), PathBuf::from);
    if cfg!(test) { folder().join("run") } else { run.join("universal-os-servers") }
}

fn private_folder(folder: &Path) -> Answer<()> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder).map_err(why)
}

/// A full disk or a lost current leaves the old one.
fn write_private(path: &Path, text: &str) -> Answer<()> {
    private_folder(path.parent().ok_or(UNKNOWN)?)?;
    safe::write(path, text.as_bytes(), 0o600).map_err(why)
}

fn read_list(saved: &Value) -> (Vec<Server>, u64) {
    let servers: Vec<Server> = saved["servers"].as_array().into_iter().flatten().filter_map(|one| {
        let id = one["id"].as_u64().filter(|id| (FIRST..FIRST + 1_000_000).contains(id))?;
        let address = Address::load(&one["address"])?;
        let name = disks::plain(one["name"].as_str().unwrap_or_default());
        let name = if name.is_empty() { address.label() } else { name };
        Some(Server { id, name, address, keep: one["keep"] == true, auto: one["auto"] == true, state: "closed", note: None, device: None })
    }).collect();
    let last = servers.iter().map(|server| server.id).chain([saved["last"].as_u64().unwrap_or(FIRST), FIRST]).max().unwrap_or(FIRST);
    (servers, last)
}

fn with<T>(work: impl FnOnce(&mut All) -> T) -> T {
    let mut all = ALL.lock().unwrap();
    if !all.is_loaded {
        let (servers, last) = read_list(&safe::json(&folder().join("servers.json")).unwrap_or_default());
        *all = All { servers, last, is_loaded: true };
    }
    work(&mut all)
}

fn save() -> Answer<()> {
    // Of two at once, the later one has to be the one with the newer list.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    let text = with(|all| {
        let servers: Vec<Value> = all.servers.iter().map(|one| json!({ "id": one.id, "name": one.name, "address": one.address.save(), "keep": one.keep, "auto": one.auto })).collect();
        json!({ "last": all.last, "servers": servers }).to_string()
    });
    write_private(&folder().join("servers.json"), &text)
}

fn find(id: u64) -> Answer<Server> {
    with(|all| all.servers.iter().find(|server| server.id == id).cloned()).ok_or_else(|| UNKNOWN.into())
}

impl Server {
    fn place(&self) -> PathBuf {
        if self.address.kind == Kind::Smb { smb::place(self.id) } else { passing().join(self.id.to_string()) }
    }

    fn unit(&self) -> String {
        format!("universal-os-server-{}", self.id)
    }

    /// Where the secret of this server is: for SFTP the password, for rclone its whole file.
    fn secrets(&self) -> [PathBuf; 2] {
        let name = format!("{}.conf", self.id);
        [folder().join(&name), passing().join(&name)]
    }

    fn secret(&self) -> Option<PathBuf> {
        self.secrets().into_iter().find(|path| path.is_file())
    }

    /// For the lists of the page. There is nothing secret in it.
    fn view(&self) -> Value {
        let is_ready = self.state == "ready";
        json!({
            "id": self.id, "name": self.name, "size": 0, "state": self.state, "note": self.note, "disc": false, "server": self.address.kind.name(),
            "root": is_ready.then(|| self.place().to_string_lossy().into_owned()), "readOnly": false, "address": self.address.text(),
            "user": self.address.user, "auto": self.auto, "asks": self.secret().is_none(),
        })
    }
}

/* ---------- What disks.rs asks ---------- */

/// Only those that are connected, or about to be. The others are in the place "Network".
pub fn view() -> Vec<Value> {
    with(|all| all.servers.iter().filter(|server| server.state != "closed").map(Server::view).collect())
}

pub fn root(id: u64) -> Answer<PathBuf> {
    let server = find(id).map_err(|_| GONE)?;
    let place = server.place();
    // Without the server this is an empty folder in memory.
    let is_there = server.device.is_some() && place.metadata().ok().map(|about| about.dev()) == server.device;
    if is_there {
        return Ok(place);
    }
    // The connection broke, and this is the moment in which somebody noticed it.
    if server.state == "ready" {
        change(id, "closed", Some("The connection to this server was interrupted.".into()), None);
        disks::again();
        std::thread::spawn(move || unmount(&server));
    }
    Err(GONE.into())
}

pub fn open(id: u64) -> Answer<Value> {
    let server = find(id)?;
    match server.state {
        "ready" if root(id).is_ok() => return Ok(id.into()),
        "opening" => return Err("This server is already being connected".into()),
        _ => {}
    }
    let secret = server.secret().ok_or("Enter the password of this server")?;
    mount(&server, &secret)?;
    Ok(id.into())
}

pub fn eject(id: u64) -> Answer<Value> {
    /// Servers that did not take everything. Who disconnects them once more gives up on that.
    static SLOW: Mutex<Vec<u64>> = Mutex::new(Vec::new());
    let server = find(id)?;
    let is_warned = SLOW.lock().unwrap().contains(&id);
    if !is_warned && settle(&server.place()).is_err() && root(id).is_ok() {
        SLOW.lock().unwrap().push(id);
        return Err("The server has not received all files yet. Disconnect it again to discard them".into());
    }
    SLOW.lock().unwrap().retain(|one| *one != id);
    unmount(&server);
    change(id, "closed", None, None);
    disks::again();
    Ok(json!({ "disc": false }))
}

/* ---------- Mounting ---------- */

fn change(id: u64, state: &'static str, note: Option<String>, device: Option<u64>) {
    with(|all| {
        if let Some(server) = all.servers.iter_mut().find(|server| server.id == id) {
            (server.state, server.note, server.device) = (state, note, device);
        }
    });
}

fn device_of(place: &Path) -> Option<u64> {
    let own = place.metadata().ok()?.dev();
    (own != place.parent()?.metadata().ok()?.dev()).then_some(own)
}

fn known_hosts() -> PathBuf {
    folder().join("known_hosts")
}

fn sshfs(address: &Address, place: &Path, has_password: bool) -> Vec<String> {
    let user = if address.user.is_empty() { String::new() } else { format!("{}@", address.user) };
    // Without a password the keys of the user open the server, and nothing may ask.
    let way = if has_password { "password_stdin" } else { "BatchMode=yes" };
    // The first time a server is believed. A server with another key than before is not.
    let options = format!(
        "{way},StrictHostKeyChecking=accept-new,UserKnownHostsFile={},ConnectTimeout=10,ServerAliveInterval=15,ServerAliveCountMax=3,\
         idmap=user,nosuid,nodev,noexec",
        known_hosts().display()
    );
    [
        "sshfs", "-f", "-p", &address.port.unwrap_or(22).to_string(), "-o", &options,
        &format!("{user}{}:{}", address.host_part(), if address.path.is_empty() { String::new() } else { format!("/{}", address.path) }),
        &place.to_string_lossy(),
    ].map(str::to_owned).to_vec()
}

/// Where rclone keeps files that are open or on their way. Every server has its own.
fn cache(id: u64) -> PathBuf {
    if cfg!(test) {
        return folder().join("cache").join(id.to_string());
    }
    home().join(".cache/universal-os/servers").join(id.to_string())
}

/// The words for rclone that count for every use of it.
fn rclone_words(secret: &Path) -> Vec<String> {
    [
        "--config", &secret.to_string_lossy(), "--contimeout", "10s", "--timeout", "30s",
        "--low-level-retries", "2", "--retries", "1",
    ].map(str::to_owned).to_vec()
}

fn remote(address: &Address) -> String {
    // Of a page on the web, the folder is a part of the address.
    if address.kind == Kind::WebDav { format!("{IT}:") } else { format!("{IT}:{}", address.path) }
}

fn rclone(address: &Address, secret: &Path, place: &Path, cache: &Path) -> Vec<String> {
    let mut words = vec![tool().to_string_lossy().into_owned(), "mount".into(), remote(address), place.to_string_lossy().into_owned()];
    words.extend(rclone_words(secret));
    words.extend(["--cache-dir".to_owned(), cache.to_string_lossy().into_owned()]);
    let more = [
        "--vfs-cache-mode", "writes", "--vfs-write-back", "0s", "--vfs-cache-max-size", "1G", "--vfs-cache-max-age", "1h", "--dir-cache-time", "20s",
        "--umask", "077", "--file-perms", "0600", "--dir-perms", "0700", "--buffer-size", "4M", "--use-mmap",
    ];
    words.extend(more.map(str::to_owned));
    words
}

/// What the programs say, in the words of people. Their own words follow when nothing fits.
fn plain_reason(text: &str, address: &Address) -> String {
    let text = text.trim();
    let low = text.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| low.contains(word));
    let host = &address.host;
    if has(&["host key verification failed", "remote host identification has changed"]) {
        return format!("“{host}” is not the same computer as the last time, so it was not connected. If you know the reason, forget it in Network and connect again.");
    }
    if has(&["logon failure", "logon is invalid", "attempted logon", "permission denied", "login incorrect", "530", "401", "403 forbidden", "authentication", "access_denied", "access is denied"]) {
        return "The name or the password is not correct, or this user may not open this folder.".into();
    }
    if has(&["bad network name", "network name cannot be found", "directory not found", "404", "no such file"]) {
        return "The server responds, but it does not have this folder.".into();
    }
    if has(&["no such host", "name or service not known", "could not resolve", "temporary failure in name resolution"]) {
        return format!("There is no server with the name “{host}”. Its numeric address often helps, such as 192.168.1.10.");
    }
    if has(&["timeout", "timed out", "refused", "no route", "unreachable", "connection reset", "deadline exceeded"]) {
        return format!("“{host}” does not respond. Check whether it is turned on, in the same network, and shares files.");
    }
    if has(&["certificate", "x509", "tls"]) {
        return "The server cannot prove its identity, so nothing was sent to it.".into();
    }
    let last = text.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("The server did not open").trim();
    // "2026/03/01 10:00:00 Failed to lsf with 2 errors: last error was: …"
    last.rsplit("error was: ").next().unwrap_or(last).chars().take(200).collect()
}

/// A note of rclone. It writes them in place, so one can be half for a moment, and that does not mean
/// that its file has arrived.
fn note_of(path: &Path) -> Value {
    for _ in 0..10 {
        match fs::read(path).map(|text| serde_json::from_slice(&text)) {
            Ok(Ok(note)) => return note,
            Ok(Err(_)) => std::thread::sleep(Duration::from_millis(30)),
            Err(_) => break,
        }
    }
    Value::Null
}

/// Files that rclone still has to send, by the notes that it keeps beside them, and their size.
fn on_the_way(notes: &Path) -> (usize, u64) {
    let mut all = (0, 0);
    for entry in fs::read_dir(notes).into_iter().flatten().flatten() {
        let path = entry.path();
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            let (count, size) = on_the_way(&path);
            all = (all.0 + count, all.1 + size);
            continue;
        }
        let note = note_of(&path);
        if note["Dirty"] == true {
            all = (all.0 + 1, all.1 + note["Size"].as_u64().unwrap_or(0));
        }
    }
    all
}

/// The server of a path, when rclone connects it.
fn far(path: &Path) -> Option<Server> {
    with(|all| all.servers.iter().find(|one| one.address.kind.needs_tool() && one.device.is_some() && path.starts_with(one.place())).cloned())
}
pub fn is_far(path: &Path) -> bool {
    far(path).is_some()
}

/// Waits until a server has everything that was written there. An original is only deleted after
/// that, and a file only gets another name after that. Other disks know this by themselves.
pub fn settle(path: &Path) -> Answer<()> {
    let Some(server) = far(path) else { return Ok(()) };
    let notes = cache(server.id).join("vfsMeta");
    // Slower than 50 KB in a second is as good as broken.
    let mut end = None;
    loop {
        let (count, size) = on_the_way(&notes);
        if count == 0 {
            return Ok(());
        }
        if Instant::now() > *end.get_or_insert_with(|| Instant::now() + Duration::from_secs(60 + size / 50_000)) {
            return Err("The server has not received everything yet. The transfer is repeated as long as the server is connected".into());
        }
        if device_of(&server.place()) != server.device {
            return Err("The connection to this server was interrupted.".into());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn mount(server: &Server, secret: &Path) -> Answer<()> {
    if server.address.kind.needs_tool() && !tool().is_file() {
        return Err("The program for this type of server is not installed yet".into());
    }
    let place = server.place();
    unmount(server);
    private_folder(&passing())?;
    if server.address.kind != Kind::Smb {
        fs::create_dir_all(&place).map_err(why)?;
    }
    change(server.id, "opening", None, None);
    disks::again();
    let result = attach(server, secret, &place);
    match &result {
        Ok(device) => change(server.id, "ready", None, Some(*device)),
        Err(reason) => {
            unmount(server);
            change(server.id, "closed", Some(reason.clone()), None);
        }
    }
    disks::again();
    if result.is_ok() && server.address.kind.needs_tool() {
        std::thread::spawn(renew);
    }
    result.map(drop)
}

/// Starts the program and waits until the files are there.
fn attach(server: &Server, secret: &Path, place: &Path) -> Answer<u64> {
    let address = &server.address;
    if address.kind == Kind::Smb {
        let password = fs::read_to_string(secret).map_err(why)?;
        smb::connect(server, password.trim_end_matches('\n'))?;
        return device_of(place).ok_or_else(|| GONE.into());
    }
    let is_sftp = address.kind == Kind::Sftp;
    let log = passing().join(format!("{}.log", server.id));
    let _ = fs::remove_file(&log);
    if !is_sftp {
        // A mounted folder says little about what went wrong, so the server is asked first.
        let folder = remote(address);
        let mut words = vec!["lsf", "--max-depth", "1", "--dirs-only", &folder];
        let more = rclone_words(secret);
        words.extend(more.iter().map(String::as_str));
        run_all(&tool(), &words, 45).map_err(|reason| plain_reason(&reason, address))?;
    }
    let has_password = secret.metadata().is_ok_and(|about| about.len() > 1);
    let command = if is_sftp { sshfs(address, place, has_password) } else { rclone(address, secret, place, &cache(server.id)) };
    let mut args = vec![
        "--user".to_owned(), "--quiet".into(), "--collect".into(), "--expand-environment=no".into(), format!("--unit={}", server.unit()), "--property=TimeoutStopSec=20".into(),
        format!("--property=StandardError=file:{}", log.display()), "--property=Nice=5".into(),
    ];
    if is_sftp && has_password {
        args.push(format!("--property=StandardInput=file:{}", secret.display()));
    }
    args.push("--".into());
    args.extend(command);
    run("systemd-run", &args.iter().map(String::as_str).collect::<Vec<_>>(), 15)?;
    let end = Instant::now() + Duration::from_secs(30);
    while Instant::now() < end {
        std::thread::sleep(Duration::from_millis(200));
        if let Some(device) = device_of(place) {
            return Ok(device);
        }
        if run("systemctl", &["--user", "is-active", "--quiet", &server.unit()], 5).is_err() {
            break;
        }
    }
    Err(plain_reason(&fs::read_to_string(&log).unwrap_or_default(), address))
}

/// Like run(), but a failure comes with everything that the program wrote about it.
fn run_all(program: &Path, args: &[&str], seconds: u64) -> Answer<String> {
    fn all(from: Option<impl std::io::Read + Send + 'static>) -> std::thread::JoinHandle<String> {
        std::thread::spawn(move || from.map(|from| BufReader::new(from).lines().map_while(Result::ok).take(2000).collect::<Vec<_>>().join("\n")).unwrap_or_default())
    }
    let mut child = Command::new(program).args(args).env("LC_ALL", "C.UTF-8").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(why)?;
    let (errors, words) = (all(child.stderr.take()), all(child.stdout.take()));
    let is_good = wait(&mut child, seconds, &AtomicBool::new(false));
    let (text, words) = (errors.join().unwrap_or_default(), words.join().unwrap_or_default());
    match is_good {
        Some(true) => Ok(words),
        Some(false) => Err(text),
        None => Err("timeout".into()),
    }
}

/// Whether it ended well, or None when it took too long or was stopped.
fn wait(child: &mut Child, seconds: u64, stop: &AtomicBool) -> Option<bool> {
    let end = Instant::now() + Duration::from_secs(seconds);
    loop {
        if let Some(status) = child.try_wait().ok()? {
            return Some(status.success());
        }
        if Instant::now() > end || stop.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn unmount(server: &Server) {
    if server.address.kind == Kind::Smb {
        let _ = smb::leave(server.id);
        return;
    }
    let place = server.place();
    // The program finishes what it writes and takes its folder away when it ends.
    let _ = run("systemctl", &["--user", "stop", &server.unit()], 25);
    let _ = fs::remove_dir(place);
}

/* ---------- The program for most of them ---------- */

fn tool() -> PathBuf {
    home().join(".local/share/universal-os/rclone/rclone")
}

fn fetch(stop: &Arc<AtomicBool>, tell: &dyn Fn(f64)) -> Answer<()> {
    let work = home().join(".cache/universal-os/rclone");
    let _ = fs::remove_dir_all(&work);
    let package = Package { name: "rclone", title: "The program for servers", component: "main", files: &["./usr/bin/rclone", "./usr/share/doc/rclone/copyright"] };
    let job = || Arc::new(Job { stop: Arc::clone(stop), ..Job::default() });
    let result = extra::fetch(&package, &work, &job, tell).and_then(|out| {
        let place = tool();
        let folder = place.parent().ok_or(UNKNOWN)?;
        fs::create_dir_all(folder).map_err(why)?;
        let _ = fs::copy(out.join("usr/share/doc/rclone/copyright"), folder.join("copyright"));
        let program = out.join("usr/bin/rclone");
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).map_err(why)?;
        // Servers that are connected go on with the old program.
        fs::rename(program, place).map_err(why)
    });
    let _ = fs::remove_dir_all(&work);
    result
}

/// Updates of the system do not reach this program, so it is fetched again from time to time,
/// when a server was just connected.
fn renew() {
    let is_old = tool().metadata().and_then(|about| about.modified()).is_ok_and(|then| SystemTime::now().duration_since(then).is_ok_and(|age| age > OLD));
    if is_old {
        // The time counts from this try, also when it fails.
        let _ = fs::File::options().append(true).open(tool()).and_then(|file| file.set_modified(SystemTime::now()));
        let _ = fetch(&Arc::default(), &|_| ());
    }
}

/* ---------- What the page asks ---------- */

/// All that were saved, and whether the program for most kinds is here.
pub fn list() -> Value {
    let servers: Vec<Value> = with(|all| all.servers.iter().map(Server::view).collect());
    json!({ "servers": servers, "hasTool": tool().is_file(), "download": SIZES.0, "installed": SIZES.1 })
}

pub fn look_around() -> Value {
    find::all()
}

/// A password for the file of rclone. It is only made unreadable for the eye, not encrypted.
fn obscure(password: &str) -> Answer<String> {
    if password.is_empty() {
        return Ok(String::new());
    }
    let tool = tool();
    run_with(&tool.to_string_lossy(), &["obscure", "-"], Some(password), 10).map(|text| text.trim().to_owned())
}

/// The way back, for the person whose password it is. rclone has the same key in all copies.
fn reveal(text: &str) -> Option<String> {
    const KEY: [u8; 32] = [
        0x9c, 0x93, 0x5b, 0x48, 0x73, 0x0a, 0x55, 0x4d, 0x6b, 0xfd, 0x7c, 0x63, 0xc8, 0x86, 0xa9, 0x2b,
        0xd3, 0x90, 0x19, 0x8e, 0xb8, 0x12, 0x8a, 0xfb, 0xf4, 0xde, 0x16, 0x2b, 0x8b, 0x95, 0xf6, 0x38,
    ];
    let bytes = crate::base64::read(&text.replace('-', "+").replace('_', "/"))?;
    let (start, closed) = bytes.split_at_checked(16)?;
    String::from_utf8(Aes::new(&KEY).stream(start.try_into().ok()?, closed)).ok()
}

/// The servers whose password is kept on the disk.
pub fn passwords() -> Vec<(u64, String)> {
    let kept = |server: &&Server| server.secrets()[0].is_file() && password(server.id).is_some_and(|password| !password.is_empty());
    let all = with(|all| all.servers.clone());
    all.iter().filter(kept).map(|server| (server.id, server.name.clone())).collect()
}

pub fn password(id: u64) -> Option<String> {
    let server = find(id).ok()?;
    let text = fs::read_to_string(&server.secrets()[0]).ok()?;
    match server.address.kind {
        Kind::Sftp | Kind::Smb => Some(text.trim_end_matches('\n').to_owned()),
        _ => reveal(text.lines().find_map(|line| line.strip_prefix("pass = "))?),
    }
}

fn rclone_file(address: &Address, password: &str) -> String {
    let mut lines = vec![format!("[{IT}]")];
    let mut add = |key: &str, value: &str| {
        if !value.is_empty() {
            lines.push(format!("{key} = {value}"));
        }
    };
    let port = address.port.map(|port| port.to_string()).unwrap_or_default();
    match address.kind {
        Kind::Smb => {
            let (domain, user) = smb::names(&address.user);
            add("type", "smb");
            add("host", &address.host);
            add("port", &port);
            add("user", if user.is_empty() { "guest" } else { user });
            add("domain", domain);
        }
        Kind::Ftp => {
            add("type", "ftp");
            add("host", &address.host);
            add("port", &port);
            add("user", if address.user.is_empty() { "anonymous" } else { &address.user });
            if address.secure {
                add(if address.port == Some(990) { "tls" } else { "explicit_tls" }, "true");
            }
        }
        _ => {
            add("type", "webdav");
            // Letters outside of ASCII and spaces are written as numbers in such an address.
            let path: String = address.path.bytes().map(|byte| if byte.is_ascii_alphanumeric() || b"-._~/@".contains(&byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") }).collect();
            let port = address.port.map(|port| format!(":{port}")).unwrap_or_default();
            add("url", &format!("{}://{}{port}/{path}", if address.secure { "https" } else { "http" }, address.host_part()));
            add("vendor", if address.path.contains("remote.php") { "nextcloud" } else { "other" });
            add("user", &address.user);
        }
    }
    add("pass", password);
    lines.join("\n") + "\n"
}

fn secret_text(address: &Address, password: &str) -> Answer<String> {
    Ok(match address.kind {
        Kind::Sftp | Kind::Smb => format!("{password}\n"),
        _ => rclone_file(address, &obscure(password)?),
    })
}

/// Which folders a server of Windows shares, without the hidden ones of the system.
fn folders_of(address: &Address, password: &str) -> Answer<Vec<String>> {
    let file = passing().join("look.conf");
    write_private(&file, &rclone_file(address, &obscure(password)?))?;
    let mut words = vec!["lsf".to_owned(), "--max-depth".into(), "1".into(), "--dirs-only".into(), format!("{IT}:")];
    words.extend(rclone_words(&file));
    let result = run_all(&tool(), &words.iter().map(String::as_str).collect::<Vec<_>>(), 45);
    let _ = fs::remove_file(&file);
    let text = result.map_err(|reason| plain_reason(&reason, address))?;
    Ok(text.lines().map(|line| line.trim_end_matches('/')).filter(|name| !name.is_empty() && !name.ends_with('$')).map(str::to_owned).collect())
}

/// Connects a server that the user typed or chose. It is saved when that worked. Of a server of
/// Windows a single folder is connected, so without one the answer is the list of them.
pub fn connect(wish: &Value) -> Answer<Value> {
    let text = |key: &str| wish[key].as_str().unwrap_or_default().trim();
    let known = wish["id"].as_u64().map(find).transpose()?;
    let mut address = match &known {
        Some(server) => server.address.clone(),
        None => address::read(text("address"))?,
    };
    let user = text("user");
    if address.kind.is_cloud() {
        return Err("Sign in to this server in the browser".into());
    }
    if !address::good_user(user) {
        return Err("This name cannot be used".into());
    }
    if !user.is_empty() || wish["guest"] == true {
        address.user = user.to_owned();
    }
    let password = wish["password"].as_str().unwrap_or_default();
    if password.len() > 1000 || password.contains(['\0', '\r', '\n']) {
        return Err("This password cannot be used".into());
    }
    let lacks_folder = address.kind == Kind::Smb && address.path.is_empty();
    if (address.kind.needs_tool() || lacks_folder) && !tool().is_file() {
        return Ok(json!({ "needs": "tool" }));
    }
    if lacks_folder {
        return Ok(json!({ "folders": folders_of(&address, password)? }));
    }
    let same = known.or_else(|| with(|all| all.servers.iter().find(|one| one.address == address).cloned()));
    let is_new = same.is_none();
    let keep = wish["keep"] == true;
    let server = with(|all| {
        let mut server = same.unwrap_or_else(|| {
            all.last += 1;
            Server { id: all.last, name: address.label(), address: address.clone(), keep, auto: false, state: "closed", note: None, device: None }
        });
        (server.address, server.keep) = (address, keep);
        all.servers.retain(|one| one.id != server.id);
        all.servers.push(server.clone());
        all.servers.sort_by_key(|one| one.id);
        server
    });
    let [lasting, short] = server.secrets();
    let (place, other) = if keep { (&lasting, &short) } else { (&short, &lasting) };
    // When the new password does not work, the old one comes back.
    let before = fs::read_to_string(place).ok();
    let work = || -> Answer<()> {
        write_private(place, &secret_text(&server.address, password)?)?;
        mount(&server, place)?;
        let _ = fs::remove_file(other);
        save()
    };
    if let Err(reason) = work() {
        let _ = fs::remove_file(place);
        if let Some(before) = before {
            let _ = write_private(place, &before);
        }
        if is_new {
            with(|all| all.servers.retain(|one| one.id != server.id));
        }
        disks::again();
        return Err(reason);
    }
    Ok(json!({ "id": server.id }))
}

/// Another name, or whether it is connected at the start.
pub fn change_saved(id: u64, wish: &Value) -> Answer<Value> {
    let name = wish["name"].as_str().map(disks::plain);
    if name.as_ref().is_some_and(String::is_empty) {
        return Err("This name cannot be used".into());
    }
    find(id)?;
    with(|all| {
        for server in all.servers.iter_mut().filter(|server| server.id == id) {
            server.name = name.clone().unwrap_or_else(|| server.name.clone());
            server.auto = wish["auto"].as_bool().unwrap_or(server.auto);
        }
    });
    save()?;
    disks::again();
    Ok(Value::Null)
}

/// Disconnects a server and deletes everything that was saved about it here. Nothing on the
/// server changes. Files that it did not take yet are only here, so they are named first.
pub fn forget(id: u64) -> Answer<Value> {
    /// Who forgets a server once more gives up on that many files.
    static WARNED: Mutex<Vec<(u64, usize)>> = Mutex::new(Vec::new());
    let server = find(id)?;
    let known = WARNED.lock().unwrap().iter().find(|(one, _)| *one == id).map(|(_, count)| *count);
    if known.is_none() && root(id).is_ok() {
        let _ = settle(&server.place());
    }
    let (count, _) = on_the_way(&cache(id).join("vfsMeta"));
    WARNED.lock().unwrap().retain(|(one, _)| *one != id);
    if count > known.unwrap_or(0) {
        WARNED.lock().unwrap().push((id, count));
        return Err(format!("Files that have not been transferred to this server yet: {count}. Connect to it to transfer them, or forget it again to discard them"));
    }
    unmount(&server);
    for secret in server.secrets() {
        let _ = fs::remove_file(secret);
    }
    let _ = fs::remove_dir_all(cache(id));
    if server.address.kind == Kind::Sftp && known_hosts().is_file() {
        let host = server.address.port.filter(|port| *port != 22).map_or_else(|| server.address.host.clone(), |port| format!("[{}]:{port}", server.address.host));
        let _ = run("ssh-keygen", &["-R", &host, "-f", &known_hosts().to_string_lossy()], 5);
    }
    with(|all| all.servers.retain(|one| one.id != id));
    save()?;
    disks::again();
    Ok(Value::Null)
}

/// Marks the beginning of work that can be stopped, and there is only one at a time.
fn begin() -> Answer<Arc<AtomicBool>> {
    let mut now = STOP.lock().unwrap();
    if now.is_some() {
        return Err("A connection is still being established".into());
    }
    let stop = Arc::<AtomicBool>::default();
    *now = Some(Arc::clone(&stop));
    Ok(stop)
}

pub fn stop() -> Value {
    if let Some(stop) = STOP.lock().unwrap().as_ref() {
        stop.store(true, Ordering::SeqCst);
    }
    Value::Null
}

pub fn get(tell: &dyn Fn(Value)) -> Answer<Value> {
    let stop = begin()?;
    let result = fetch(&stop, &|percent| tell(json!({ "percent": percent })));
    STOP.lock().unwrap().take();
    if stop.load(Ordering::SeqCst) { Err("Stopped".into()) } else { result.map(|()| Value::Null) }
}

/// Signs in to a disk on the internet. rclone opens the page of the company in the browser, and
/// waits there for its answer. This system never sees the password.
pub fn sign_in(kind: &str, tell: &dyn Fn(Value)) -> Answer<Value> {
    let kind = Kind::read(kind).filter(|kind| kind.is_cloud()).ok_or("Unknown type of server")?;
    if !tool().is_file() {
        return Ok(json!({ "needs": "tool" }));
    }
    let stop = begin()?;
    let result = sign_in_now(kind, &stop, tell);
    STOP.lock().unwrap().take();
    result
}

/// The page on this computer that leads to the one of the company.
fn sign_in_link(line: &str) -> Option<&str> {
    let link = line.split_whitespace().find(|word| word.starts_with("http://127.0.0.1:53682/auth?"))?;
    link.bytes().all(|byte| byte.is_ascii_alphanumeric() || b":/.?=&-_".contains(&byte)).then_some(link)
}

fn sign_in_now(kind: Kind, stop: &AtomicBool, tell: &dyn Fn(Value)) -> Answer<Value> {
    let id = with(|all| {
        all.last += 1;
        all.last
    });
    let title = match kind {
        Kind::Drive => "Google Drive",
        Kind::OneDrive => "OneDrive",
        _ => "Dropbox",
    };
    let address = Address { kind, host: String::new(), port: None, path: String::new(), user: String::new(), secure: true };
    let server = Server { id, name: title.into(), address, keep: true, auto: false, state: "closed", note: None, device: None };
    let [lasting, _] = server.secrets();
    write_private(&lasting, "")?;
    let clean = || drop(fs::remove_file(&lasting));
    let mut words = vec!["config", "create", IT, kind.name()];
    if kind == Kind::Drive {
        words.push("scope=drive");
    }
    let more = rclone_words(&lasting);
    words.extend(more.iter().map(String::as_str));
    let mut child = Command::new(tool()).args(&words).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(why).inspect_err(|_| clean())?;
    let errors = child.stderr.take();
    let (send, links) = std::sync::mpsc::channel();
    let reader = std::thread::spawn(move || {
        let mut last = String::new();
        for line in errors.map(BufReader::new).into_iter().flat_map(BufRead::lines).map_while(Result::ok) {
            match sign_in_link(&line) {
                Some(link) => drop(send.send(link.to_owned())),
                None => last = line,
            }
        }
        last
    });
    let is_good = std::thread::scope(|scope| {
        let waiting = scope.spawn(|| wait(&mut child, 600, stop));
        while !waiting.is_finished() {
            if let Ok(link) = links.recv_timeout(Duration::from_millis(200)) {
                tell(json!({ "signIn": link }));
            }
        }
        waiting.join().ok().flatten()
    });
    let last = reader.join().unwrap_or_default();
    let has_token = fs::read_to_string(&lasting).is_ok_and(|text| text.contains("token"));
    if is_good != Some(true) || !has_token {
        clean();
        return Err(if is_good.is_none() { "No one signed in".into() } else { plain_reason(&last, &server.address) });
    }
    with(|all| all.servers.push(server.clone()));
    save()?;
    mount(&server, &lasting)?;
    Ok(json!({ "id": id }))
}

/* ---------- The beginning and the end ---------- */

/// Connects what the user wants to have from the start. The network often comes a little later.
pub fn start() {
    let ids: Vec<u64> = with(|all| all.servers.iter().filter(|server| server.auto).map(|server| server.id).collect());
    let shares: Vec<u64> = with(|all| all.servers.iter().filter(|server| server.address.kind == Kind::Smb).map(|server| server.id).collect());
    shares.into_iter().for_each(|id| drop(smb::leave(id)));
    // Services of a desktop that ended without a goodbye.
    if passing().is_dir() {
        for line in words_of("systemctl", &["--user", "list-units", "--plain", "--no-legend", "universal-os-server-*"], 5).lines() {
            if let Some(unit) = line.split_whitespace().next() {
                let _ = run("systemctl", &["--user", "stop", unit], 25);
            }
        }
    }
    if ids.is_empty() {
        return;
    }
    owner::wait_until_open();
    for id in ids {
        std::thread::spawn(move || {
            for pause in [2, 8, 20, 60] {
                std::thread::sleep(Duration::from_secs(pause));
                match find(id) {
                    Ok(server) if server.state == "closed" && server.secret().is_some() && open(id).is_err() => {}
                    _ => return,
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> Address {
        address::read(text).unwrap()
    }

    #[test]
    fn passwords_for_rclone_can_be_read_again() {
        // From the tests of rclone itself.
        for (closed, text) in [("YWFhYWFhYWFhYWFhYWFhYQ", ""), ("YWFhYWFhYWFhYWFhYWFhYXMaGgIlEQ", "potato"), ("YmJiYmJiYmJiYmJiYmJiYp3gcEWbAw", "potato")] {
            assert_eq!(reveal(closed).unwrap(), text);
        }
        assert!(reveal("abc").is_none() && reveal("???").is_none());
    }

    #[test]
    fn a_note_that_is_just_being_written_counts() {
        let notes = std::env::temp_dir().join(format!("uos-notes-{}", std::process::id()));
        fs::create_dir_all(notes.join("server")).unwrap();
        let note = notes.join("server/Plan.txt");
        fs::write(&note, "").unwrap();
        let writer = std::thread::spawn({
            let note = note.clone();
            move || {
                std::thread::sleep(Duration::from_millis(60));
                fs::write(note, r#"{ "Dirty": true, "Size": 7 }"#).unwrap();
            }
        });
        assert_eq!(on_the_way(&notes), (1, 7));
        writer.join().unwrap();
        // One that stays broken does not hold everything up.
        fs::write(&note, "{ half").unwrap();
        assert_eq!(on_the_way(&notes), (0, 0));
        fs::remove_dir_all(notes).unwrap();
    }

    #[test]
    fn programs_get_plain_words() {
        let place = Path::new("/run/x/1");
        let words = sshfs(&at("sftp://mona@nas:2222/my data"), place, true);
        assert_eq!((words[3].as_str(), words[words.len() - 2].as_str(), words[words.len() - 1].as_str()), ("2222", "mona@nas:/my data", "/run/x/1"));
        assert!(words[5].starts_with("password_stdin,StrictHostKeyChecking=accept-new,"));
        assert!(sshfs(&at("ssh://[fd00::5]"), place, false).contains(&"[fd00::5]:".to_owned()));
        let words = rclone(&at("ftp://nas/films/old"), Path::new("/c/1.conf"), place, Path::new("/k/1"));
        assert_eq!((words[1].as_str(), words[2].as_str(), words[3].as_str()), ("mount", "server:films/old", "/run/x/1"));
        assert!(words.windows(2).any(|pair| pair == ["--cache-dir", "/k/1"]));
    }

    #[test]
    fn a_file_for_rclone_has_one_line_for_each_thing() {
        let mut address = at("smb://nas:4450/films");
        address.user = "OFFICE\\mona".into();
        assert_eq!(rclone_file(&address, "xyz"), "[server]\ntype = smb\nhost = nas\nport = 4450\nuser = mona\ndomain = OFFICE\npass = xyz\n");
        assert_eq!(rclone_file(&at("smb://nas"), ""), "[server]\ntype = smb\nhost = nas\nuser = guest\n");
        assert_eq!(rclone_file(&at("https://c.org/remote.php/dav/a b"), ""), "[server]\ntype = webdav\nurl = https://c.org/remote.php/dav/a%20b\nvendor = nextcloud\n");
        assert!(rclone_file(&at("ftps://x.org"), "").contains("explicit_tls = true") && rclone_file(&at("ftps://x.org:990"), "").contains("\ntls = true"));
    }

    #[test]
    fn what_is_on_the_way_is_known() {
        let top = std::env::temp_dir().join(format!("uos-on-the-way-{}", std::process::id()));
        fs::create_dir_all(top.join("server/a")).unwrap();
        fs::write(top.join("server/one"), r#"{"Size": 5, "Dirty": true}"#).unwrap();
        fs::write(top.join("server/a/two"), "{\n\t\"Size\": 7,\n\t\"Dirty\": true\n}").unwrap();
        fs::write(top.join("server/a/three"), r#"{"Size": 9, "Dirty": false}"#).unwrap();
        fs::write(top.join("server/a/four"), "{").unwrap();
        assert_eq!(on_the_way(&top), (2, 12));
        assert_eq!(on_the_way(&top.join("nothing")), (0, 0));
        fs::remove_dir_all(top).unwrap();
    }

    #[test]
    fn a_server_that_still_waits_for_files_is_asked_about_twice() {
        let id = 991;
        with(|all| all.servers.push(Server { id, name: "nas".into(), address: at("ftp://nas/films"), keep: false, auto: false, state: "closed", note: None, device: None }));
        let notes = cache(id).join("vfsMeta");
        fs::create_dir_all(&notes).unwrap();
        fs::write(notes.join("one"), r#"{"Size": 5, "Dirty": true}"#).unwrap();
        assert!(forget(id).unwrap_err().contains("yet: 1."));
        // More came since the question.
        fs::write(notes.join("two"), r#"{"Size": 5, "Dirty": true}"#).unwrap();
        assert!(forget(id).unwrap_err().contains("yet: 2."));
        assert!(find(id).is_ok() && notes.join("one").is_file());
        forget(id).unwrap();
        assert!(find(id).is_err() && !cache(id).exists());
    }

    #[test]
    fn reasons_are_plain() {
        let nas = at("smb://nas/films");
        for (text, words) in [
            ("2026/03/01 Failed to lsf: couldn't connect SMB: response error: The attempted logon is invalid. This is either due to…", "password"),
            ("dial tcp 10.0.0.9:445: i/o timeout", "does not respond"),
            ("dial tcp: lookup nas: no such host", "no server with the name"),
            ("read: Connection reset by peer\nHost key verification failed.", "not the same computer"),
            ("directory not found", "does not have this folder"),
        ] {
            assert!(plain_reason(text, &nas).contains(words), "{text}: {}", plain_reason(text, &nas));
        }
        assert_eq!(plain_reason("2026/03/01 Failed to lsf with 2 errors: last error was: Something odd", &nas), "Something odd");
    }

    #[test]
    fn the_list_is_read_carefully() {
        let good = json!({ "id": FIRST + 3, "name": "Films", "address": at("smb://nas/films").save(), "keep": true });
        let (servers, last) = read_list(&json!({ "last": FIRST + 9, "servers": [good, { "id": 5, "address": {} }, { "id": FIRST + 4, "address": { "kind": "smb", "host": "-x" } }] }));
        assert_eq!((servers.len(), servers[0].name.as_str(), servers[0].keep, servers[0].auto, last), (1, "Films", true, false, FIRST + 9));
        assert_eq!(read_list(&Value::Null).1, FIRST);
    }

    /// Looks for the computers around, and connects to the first one with shared folders.
    #[test]
    #[ignore]
    fn around() {
        println!("LAB plugs: {:?}", crate::dnssd::plugs());
        let start = Instant::now();
        let all = look_around();
        println!("LAB around after {:?}: {all}", start.elapsed());
        for one in all.as_array().unwrap().iter().filter(|one| one["kind"] == "smb") {
            let address = format!("{}/films", one["address"].as_str().unwrap());
            println!("LAB {address}: {:?}", connect(&json!({ "address": address, "user": "mona", "password": "right" })));
        }
        for server in list()["servers"].as_array().unwrap() {
            forget(server["id"].as_u64().unwrap()).unwrap();
        }
    }

    /// With real servers on this computer, see docs/servers.md. It fetches rclone from Debian:
    /// cargo test servers -- --ignored --nocapture
    #[test]
    #[ignore]
    fn lab() {
        use crate::files;
        let say = |what: &str, answer: &Answer<Value>| println!("LAB {what}: {answer:?}");
        println!("LAB list: {}", list());
        let smb = |share: &str, password: &str| json!({ "address": format!("smb://127.0.0.1/{share}"), "user": "mona", "password": password, "keep": true });
        if !tool().is_file() {
            assert_eq!(connect(&json!({ "address": "ftp://127.0.0.1:2121/" })).unwrap(), json!({ "needs": "tool" }));
            assert_eq!(connect(&json!({ "address": "smb://127.0.0.1" })).unwrap(), json!({ "needs": "tool" }));
            let start = Instant::now();
            get(&|news| println!("LAB fetch: {news}")).unwrap();
            println!("LAB fetched after {:?}", start.elapsed());
        }
        say("wrong password", &connect(&smb("films", "wrong")));
        say("wrong share", &connect(&smb("nothing", "right")));
        say("no server", &connect(&json!({ "address": "smb://192.0.2.7/films", "user": "mona", "password": "x" })));
        assert!(list()["servers"].as_array().unwrap().is_empty());
        fs::create_dir_all(home().join("lab-files")).unwrap();
        fs::write(home().join("lab-files/big.bin"), vec![7u8; 50 << 20]).unwrap();
        let try_out = |name: &str, wish: &Value| {
            let start = Instant::now();
            let id = connect(wish).unwrap_or_else(|reason| panic!("{name}: {reason}"))["id"].as_u64().unwrap();
            println!("LAB {name} connected after {:?}", start.elapsed());
            let top = format!("/disk:{id}");
            say("  list", &files::list(&top, false));
            say("  space", &crate::facts::space(&top));
            let start = Instant::now();
            say("  copy", &files::copy("lab-files/big.bin", &top));
            println!("LAB   50 MB after {:?}", start.elapsed());
            say("  list", &files::list(&top, false));
            say("  folder", &files::make_folder(&top, "New folder"));
            say("  rename", &files::rename(&format!("{top}/New folder"), "Old"));
            say("  move", &files::move_into(&format!("{top}/big.bin"), &format!("{top}/Old"), ""));
            println!("LAB   log: {}", fs::read_to_string(passing().join(format!("{id}.log"))).unwrap_or_default());
            say("  text", &files::read_text(&format!("{top}/hello.txt")));
            assert_eq!(files::throw_away(&format!("{top}/Old")).unwrap(), json!({ "noTrash": true }));
            say("  there", &files::list(&format!("{top}/Old"), false));
            println!("LAB   memory: {}", words_of("sh", &["-c", "ps -C rclone,sshfs,ssh -o rss=,comm= | tr '\\n' ' '"], 5));
            say("  erase", &files::erase(&format!("{top}/Old")));
            say("  list", &files::list(&top, false));
            id
        };
        let films = try_out("smb", &smb("films", "right"));
        say("eject", &disks::eject(films));
        assert!(files::list(&format!("/disk:{films}"), false).is_err());
        say("open again", &disks::open(films));
        say("  list", &files::list(&format!("/disk:{films}"), false));
        let _ = run("sudo", &["systemctl", "stop", "smbd"], 20);
        for _ in 0..3 {
            let start = Instant::now();
            let answer = files::list(&format!("/disk:{films}"), false);
            println!("LAB without the server, after {:?}: {answer:?}", start.elapsed());
            std::thread::sleep(Duration::from_secs(10));
        }
        let _ = run("sudo", &["systemctl", "start", "smbd"], 20);
        std::thread::sleep(Duration::from_secs(2));
        println!("LAB it is back: {:?} {}", files::list(&format!("/disk:{films}"), false), list());
        say("open once more", &disks::open(films));
        println!("LAB mounts: {}", words_of("sh", &["-c", "grep cifs /proc/mounts"], 5));
        say("shares", &connect(&json!({ "address": "smb://127.0.0.1", "user": "mona", "password": "right" })));
        say("folder of a share", &connect(&json!({ "address": "smb://127.0.0.1/films/Inner, one", "user": "mona", "password": "right" })).and_then(|id| files::list(&format!("/disk:{}", id["id"]), false)));
        say("guest", &connect(&json!({ "address": "smb://127.0.0.1/open", "guest": true })).and_then(|id| files::list(&format!("/disk:{}", id["id"]), false)));
        let sftp = json!({ "address": "sftp://127.0.0.1/srv/films", "user": "mona", "password": "right", "keep": true });
        say("sftp, wrong password", &connect(&json!({ "address": "sftp://127.0.0.1/srv/films", "user": "mona", "password": "wrong" })));
        let far = try_out("sftp", &sftp);
        say("eject", &disks::eject(far));
        let other = words_of("sh", &["-c", "rm -f /tmp/lab-key*; ssh-keygen -q -t ed25519 -N '' -f /tmp/lab-key; cut -d' ' -f1,2 /tmp/lab-key.pub"], 9);
        fs::write(known_hosts(), format!("127.0.0.1 {other}")).unwrap();
        say("another key", &disks::open(far));
        say("forget", &forget(far));
        say("sftp again", &connect(&sftp));
        let web = try_out("webdav", &json!({ "address": "http://127.0.0.1:8099/", "user": "mona", "password": "right" }));
        let start = Instant::now();
        say("move from here", &files::copy("lab-files/big.bin", "lab-files").and_then(|name| files::move_into(&format!("lab-files/{}", name.as_str().unwrap()), &format!("/disk:{web}"), "")));
        println!("LAB   after {:?}, on the way: {:?}", start.elapsed(), on_the_way(&cache(web)));
        say("eject", &disks::eject(web));
        println!("LAB on the server: {}", words_of("ls", &["-la", "/tmp/dav", "/srv/films"], 5));
        println!("LAB raw ftp: {:?}", run_all(&tool(), &["lsf", ":ftp:", "--ftp-host", "127.0.0.1", "--ftp-port", "2121", "--ftp-user", "mona", "--ftp-pass", &obscure("right").unwrap()], 20));
        try_out("ftp", &json!({ "address": "ftp://127.0.0.1:2121/", "user": "mona", "password": "right" }));
        for kind in ["drive", "onedrive", "dropbox"] {
            let answer = sign_in(kind, &|news| {
                let link = news["signIn"].as_str().unwrap();
                println!("LAB {kind} leads to {}", words_of("curl", &["-s", "-o", "/dev/null", "-w", "%{redirect_url}", link], 20).chars().take(120).collect::<String>());
                stop();
            });
            say(kind, &answer);
        }
        println!("LAB files: {}", words_of("sh", &["-c", &format!("cd {} && ls -la . run; cat servers.json", folder().display())], 5));
        for server in list()["servers"].as_array().unwrap() {
            say("forget", &forget(server["id"].as_u64().unwrap()));
        }
        println!("LAB files after: {}", words_of("sh", &["-c", &format!("cd {} && ls -laR .", folder().display())], 5));
    }

    #[test]
    fn only_the_page_of_this_computer_is_opened() {
        assert_eq!(sign_in_link("NOTICE: go to the following link: http://127.0.0.1:53682/auth?state=aB-_1"), Some("http://127.0.0.1:53682/auth?state=aB-_1"));
        assert_eq!(sign_in_link("go to https://example.org/auth?state=1"), None);
        assert_eq!(sign_in_link("go to http://127.0.0.1:53682/auth?state=<x>"), None);
    }
}
