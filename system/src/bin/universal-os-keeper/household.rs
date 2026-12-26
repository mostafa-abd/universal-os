//! The accounts of this computer: making, changing and removing them, and the guest. Everything
//! that touches somebody else needs the password of a person who manages the computer.

use crate::pin::Pins;
use crate::people::{self, Person, FIRST, GUEST, GUEST_USER, STANDARD, STANDARD_ID};
use crate::run::{run, run_with, Answer};
use crate::choices::{read as choices_now, turn, write_whole, FILE as CHOICES};
use crate::{account, family, luks, reset, safe, secrets, sessions, Facts};
use serde_json::{json, Value};
use std::fs;
use std::os::unix::fs::{chown, DirBuilderExt, MetadataExt};
use std::path::Path;
use std::time::{Duration, Instant};

/// More people than this can hardly share one disk, and each password costs time at the start.
const MOST: usize = 8;
/// systemd-tmpfiles makes the file at the start that locks the first desktop.
const ASK_AT_START: &str = "/etc/tmpfiles.d/universal-os-locked.conf";
const ASK_TEXT: &str = "# The screen is locked from the start.\nf! /run/universal-os/locked 0644 root root -\n";
/// What a person needs for networks and Bluetooth. The first account has the same.
const GROUPS: &str = "netdev,bluetooth";
const FACE_SIDE: usize = 96;
const KEPT: &str = "Deleted Accounts";

fn groups() -> String {
    fs::read_to_string("/etc/group").unwrap_or_default()
}

pub fn is_admin(person: &Person) -> bool {
    people::manages(person, &groups())
}

fn find(user: &str) -> Answer<Person> {
    people::all().into_iter().find(|person| person.user == user).ok_or_else(|| "This account no longer exists".into())
}

fn disk_of(facts: &Facts) -> Option<String> {
    facts.luks.as_ref().map(|uuid| format!("/dev/disk/by-uuid/{uuid}"))
}

fn opens_disk(facts: &Facts, person: &Person) -> bool {
    match disk_of(facts) {
        Some(disk) => person.uid == FIRST || luks::has_person(&disk, &person.user),
        None => false,
    }
}

/// Only who manages the computer goes on, and only with the password.
fn permit(asker: &Person, password: &str) -> Answer<()> {
    if !is_admin(asker) {
        return Err("Only someone who manages this computer can do that".into());
    }
    account::verify(asker, password)
}

/* ---------- What is there ---------- */

pub fn list(facts: &Facts) -> Value {
    let all = people::all();
    let people: Vec<Value> = all
        .iter()
        .filter(|person| person.uid != GUEST)
        .map(|person| {
            json!({
                "user": person.user, "name": person.name, "uid": person.uid, "admin": is_admin(person),
                "first": person.uid == FIRST, "on": sessions::is_on(person), "disk": opens_disk(facts, person),
            })
        })
        .collect();
    json!({
        "people": people, "guest": all.iter().any(|person| person.uid == GUEST),
        "automatic": !asks_at_start(), "full": all.len() >= MOST,
    })
}

/// Who can sign in, for the locked screen. Nothing when there is only one.
pub fn choices() -> Vec<Value> {
    let all = people::all();
    if all.len() < 2 {
        return Vec::new();
    }
    let pins = Pins::here();
    all.iter().map(|person| json!({ "user": person.user, "name": person.name, "uid": person.uid, "pin": pins.is_set(&person.user) })).collect()
}

/* ---------- One more, or one less ---------- */

/// Everything that is needed, once. It may be there from before.
fn make_group() -> Answer<()> {
    if groups().lines().any(|line| line.starts_with(&format!("{STANDARD}:"))) {
        return Ok(());
    }
    run("groupadd", &["--gid", &STANDARD_ID.to_string(), STANDARD], 30).map(drop)
}

/// A number that nobody has. Earlier versions of files still belong to the number of somebody who
/// was removed, and the next person must not be able to read them.
fn free_number(people: &[Person], old: &[u32]) -> Option<u32> {
    (FIRST + 1..GUEST).find(|uid| !old.contains(uid) && people.iter().all(|person| person.uid != *uid))
}

/// Who owns something in the folder of home folders `home`, or in an earlier version of it.
fn owners(home: &Path) -> Vec<u32> {
    let inside = |folder: &Path| -> Vec<std::path::PathBuf> { fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect() };
    let versions = inside(&home.join(".versions"));
    let places = versions.iter().flat_map(|version| inside(version)).chain(inside(home));
    places.filter_map(|place| fs::symlink_metadata(place).ok()).map(|about| about.uid()).collect()
}

pub fn ask_at_start(ask: bool) -> Answer<()> {
    let done = if ask { safe::write(Path::new(ASK_AT_START), ASK_TEXT.as_bytes(), 0o644) } else { fs::remove_file(ASK_AT_START) };
    match done {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    }
}

pub fn add(facts: &Facts, asker: &Person, request: &Value) -> Answer<Value> {
    let text = |key: &str| request[key].as_str().unwrap_or_default();
    let (user, name, password) = (text("user"), text("name").trim(), text("new"));
    let taken = |file: &str| {
        let text = fs::read_to_string(file).unwrap_or_default();
        text.lines().filter_map(|line| line.split(':').next().map(str::to_owned)).collect::<Vec<_>>()
    };
    people::good_name(name)?;
    people::good_user(user, &[taken("/etc/passwd"), taken("/etc/group")].concat())?;
    account::check_new("", password)?;
    let home = format!("/home/{user}");
    if fs::symlink_metadata(&home).is_ok() {
        return Err("There is already a folder with this account name. Choose another one".into());
    }
    let people = people::all();
    if people.len() >= MOST {
        return Err(format!("A computer can have up to {MOST} accounts"));
    }
    let uid = free_number(&people, &owners(Path::new("/home"))).ok_or("There is no space for another account")?.to_string();
    permit(asker, text("password"))?;

    make_group()?;
    let groups = if request["admin"] == true { GROUPS.to_owned() } else { format!("{GROUPS},{STANDARD}") };
    let args = [
        "--uid", &uid, "--user-group", "--groups", &groups, "--create-home", "--shell", "/bin/bash", "--comment", name, user,
    ];
    run("useradd", &args, 60).map_err(|reason| format!("The account was not created ({reason})"))?;
    let finish = || -> Answer<()> {
        run("chmod", &["0700", &home], 10)?;
        set_password(user, password)?;
        // From now on somebody has to say who they are.
        ask_at_start(true)
    };
    if let Err(reason) = finish() {
        let _ = run("userdel", &["--force", "--remove", user], 60);
        return Err(format!("The account was not created ({reason})"));
    }
    eprintln!("There is a new account with the number {uid}");
    let Some(disk) = disk_of(facts).filter(|_| request["disk"] == true) else { return Ok(json!({ "disk": false })) };
    // The account is there, whatever the disk says.
    Ok(match luks::set_person(&disk, text("password"), user, password) {
        Ok(()) => json!({ "disk": true }),
        Err(reason) => json!({ "disk": false, "problem": format!("The new password does not open the disk ({reason})") }),
    })
}

fn set_password(user: &str, password: &str) -> Answer<()> {
    run_with("chpasswd", &[], Some(&format!("{user}:{password}\n")), 60).map(drop)
}

/// Ends all programs of a person. What does not end by itself in some seconds is stopped.
fn clear_out(person: &Person) -> Answer<()> {
    let _ = sessions::end(person);
    let start = Instant::now();
    while sessions::has_programs(person.uid) {
        if start.elapsed() > Duration::from_secs(25) {
            return Err("Programs of this account are still running. Restart the computer and try again".into());
        }
        if start.elapsed() > Duration::from_secs(6) {
            let _ = run("pkill", &["--signal", "KILL", "--uid", &person.uid.to_string()], 10);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    // Also when the desktop did not end in time, or something was still being connected then.
    sessions::leave_servers(person.uid);
    Ok(())
}

pub fn remove(facts: &Facts, asker: &Person, request: &Value) -> Answer<Value> {
    let text = |key: &str| request[key].as_str().unwrap_or_default();
    let keep = request["keep"].as_bool().ok_or("It was not specified what happens to the files")?;
    let person = find(text("user"))?;
    if person.uid == FIRST {
        return Err("The first account of the computer cannot be removed".into());
    }
    if person.uid == asker.uid {
        return Err("No one can remove their own account".into());
    }
    permit(asker, text("password"))?;
    if let Some(disk) = disk_of(facts) {
        luks::remove_person(&disk, &person.user).map_err(|reason| format!("The password still opens the disk ({reason})"))?;
    }
    clear_out(&person)?;
    let kept = if keep { Some(keep_files(&person, asker)?) } else { None };
    let mut args = vec!["--force"];
    if !keep {
        args.push("--remove");
    }
    args.push(&person.user);
    run("userdel", &args, 600).map_err(|reason| format!("The account was not removed ({reason})"))?;
    let _ = fs::remove_file(people::face_file(&person.user));
    if let Err(reason) = Pins::here().remove(&person.user) {
        eprintln!("The PIN of the account is still there: {reason}");
    }
    if let Err(reason) = reset::forget_person(&person.user) {
        eprintln!("What a reset has put aside is still there: {reason}");
    }
    if let Err(reason) = secrets::forget(&person.user) {
        eprintln!("The key for saved passwords is still there: {reason}");
    }
    forget_sharing(&person);
    family::forget(&person);
    sessions::forget(&person);
    eprintln!("The account with the number {} was removed", person.uid);
    Ok(json!({ "kept": kept }))
}

/// The password for sharing folders is another one, which Samba keeps by the name of the account. The
/// next person with this name must not get it, nor the folders that were shared with it.
fn forget_sharing(person: &Person) {
    if Path::new("/usr/bin/smbpasswd").exists() {
        let _ = run("smbpasswd", &["-x", &person.user], 30);
    }
    let _turn = turn();
    let kept = without_sharing(choices_now(), person);
    if let Err(reason) = kept.map_or(Ok(()), |kept| write_whole(CHOICES, &kept.to_string())) {
        eprintln!("The shared folders of the account are still written down: {reason}");
    }
}

/// The choices without what is about this person, or nothing when they said nothing about them.
fn without_sharing(mut choices: Value, person: &Person) -> Option<Value> {
    let before = choices.clone();
    if let Some(all) = choices.as_object_mut() {
        all.remove(&format!("secret-{}", person.uid));
        if let Some(folders) = all.get_mut("folders").and_then(Value::as_array_mut) {
            folders.retain(|folder| folder["user"] != person.user.as_str());
        }
    }
    (choices != before).then_some(choices)
}

/// Moves the files of a person into a folder of somebody else, and gives them to that one. Root
/// works only in a folder that is closed for others. The last step has the rights of the new owner,
/// so a link in their home can lead nowhere else.
fn keep_files(person: &Person, to: &Person) -> Answer<String> {
    let say = |error: std::io::Error| format!("The files were not moved ({error})");
    let closed = format!("/home/.moving-{}", person.uid);
    let owner = format!("{}:{}", to.uid, to.gid);
    let (uid, gid) = (to.uid.to_string(), to.gid.to_string());
    let as_owner = |command: &[&str]| {
        let rights = ["--reuid", &uid, "--regid", &gid, "--clear-groups", "--"];
        run("setpriv", &[&rights[..], command].concat(), 600)
    };
    let name = person.name.replace('/', "-").trim_start_matches('.').to_owned();
    let name = if name.is_empty() { person.user.clone() } else { name };
    let inside = format!("{closed}/files");
    if !Path::new(&inside).exists() {
        let _ = fs::remove_dir(&closed);
        fs::DirBuilder::new().mode(0o700).create(&closed).map_err(say)?;
        fs::rename(&person.home, &inside).map_err(say)?;
    }
    run("chown", &["--recursive", "--no-dereference", &owner, &inside], 1800)?;
    chown(&closed, Some(to.uid), Some(to.gid)).map_err(say)?;
    let folder = format!("{}/{KEPT}", to.home);
    as_owner(&["mkdir", "--parents", "--", &folder])?;
    let place = (1..).map(|number| if number == 1 { name.clone() } else { format!("{name} {number}") });
    let place = place.map(|name| format!("{folder}/{name}")).find(|path| fs::symlink_metadata(path).is_err()).unwrap_or_default();
    as_owner(&["mv", "--no-target-directory", "--", &inside, &place])?;
    let _ = fs::remove_dir(&closed);
    Ok(place)
}

/* ---------- Changes ---------- */

/// Another name, or whether somebody manages the computer. The own name needs no password.
pub fn change(asker: &Person, request: &Value) -> Answer<()> {
    let person = find(request["user"].as_str().unwrap_or_default())?;
    if person.uid == GUEST {
        return Err("The guest account cannot be changed".into());
    }
    let name = request["name"].as_str().map(str::trim);
    let admin = request["admin"].as_bool();
    if let Some(name) = name {
        people::good_name(name)?;
    }
    if person.uid != asker.uid || admin.is_some() {
        permit(asker, request["password"].as_str().unwrap_or_default())?;
    }
    if let Some(name) = name {
        run("usermod", &["--comment", name, &person.user], 30)?;
    }
    match admin {
        Some(false) if person.uid == FIRST => Err("The first account always manages the computer".into()),
        Some(true) if !is_admin(&person) => {
            run("gpasswd", &["--delete", &person.user, STANDARD], 30)?;
            family::refresh(&person)
        }
        Some(false) if is_admin(&person) => {
            make_group()?;
            run("gpasswd", &["--add", &person.user, STANDARD], 30)?;
            family::refresh(&person)
        }
        _ => Ok(()),
    }
}

/// The own password of somebody who is not the first account. For that one see account.rs.
pub fn change_password(facts: &Facts, person: &Person, old: &str, new: &str) -> Answer<()> {
    account::verify(person, old)?;
    account::check_new(old, new)?;
    give_password(facts, person, old, new)
}

fn give_password(facts: &Facts, person: &Person, secret: &str, new: &str) -> Answer<()> {
    account::no_update()?;
    if let Some(disk) = disk_of(facts).filter(|disk| luks::has_person(disk, &person.user)) {
        luks::set_person(&disk, secret, &person.user, new)
            .map_err(|reason| format!("The password of the disk was not changed ({reason}). Everything is as before"))?;
    }
    set_password(&person.user, new).map_err(|reason| format!("The password was not changed ({reason})"))?;
    secrets::seen(&person.user, new);
    crate::update::carry_password(&person.user)
}

/// Somebody has forgotten the password, and a person who manages the computer gives a new one.
pub fn reset(facts: &Facts, asker: &Person, request: &Value) -> Answer<()> {
    let text = |key: &str| request[key].as_str().unwrap_or_default();
    let person = find(text("user"))?;
    if person.uid == FIRST || person.uid == GUEST || person.uid == asker.uid {
        return Err("This password cannot be set here".into());
    }
    account::check_new("", text("new"))?;
    permit(asker, text("password"))?;
    give_password(facts, &person, text("password"), text("new"))
}

/* ---------- Guest, and the start ---------- */

/// The home of the guest lies in memory (home-guest.mount), so nothing of it is left.
pub fn set_guest(asker: &Person, on: bool, password: &str) -> Answer<()> {
    permit(asker, password)?;
    let there = people::by_number(GUEST);
    match (on, there) {
        (true, None) => {
            make_group()?;
            let number = GUEST.to_string();
            let args = [
                "--uid", &number, "--user-group", "--groups", &format!("{GROUPS},{STANDARD}"), "--no-create-home",
                "--home-dir", "/home/guest", "--shell", "/bin/bash", "--comment", "Guest", GUEST_USER,
            ];
            run("useradd", &args, 60)?;
            ask_at_start(true)
        }
        (false, Some(guest)) => {
            clear_out(&guest)?;
            run("userdel", &["--force", GUEST_USER], 60)?;
            family::forget(&guest);
            sessions::forget(&guest);
            Ok(())
        }
        _ => Ok(()),
    }
}

/// Whether a password is typed before the first desktop.
pub fn asks_at_start() -> bool {
    Path::new(ASK_AT_START).exists()
}

/// Whether the desktop of the first account opens without a question when the computer starts.
pub fn set_automatic(facts: &Facts, asker: &Person, on: bool, password: &str) -> Answer<()> {
    permit(asker, password)?;
    let others = people::all().into_iter().any(|person| person.uid != FIRST && opens_disk(facts, &person));
    if on && others {
        return Err("Others open the disk with their own password, so the computer must ask who is using it".into());
    }
    ask_at_start(!on)
}

/// The picture on the locked screen: width and height, then the colours of each dot.
pub fn set_face(person: &Person, picture: &str) -> Answer<()> {
    write_face(Path::new(&people::face_file(&person.user)), picture)
}

fn write_face(file: &Path, picture: &str) -> Answer<()> {
    if picture.is_empty() {
        return match fs::remove_file(file) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        };
    }
    let side = (FACE_SIDE as u16).to_le_bytes();
    let bytes = crate::base64::read(picture)
        .filter(|bytes| bytes.len() == 4 + FACE_SIDE * FACE_SIDE * 3 && bytes[..2] == side && bytes[2..4] == side)
        .ok_or("The picture could not be read")?;
    let folder = file.parent().unwrap_or(Path::new("/"));
    fs::create_dir_all(folder).and_then(|()| crate::safe::write(file, &bytes, 0o644)).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_next_person_with_this_name_shares_nothing() {
        let lina = Person { user: "lina".into(), name: "Lina".into(), uid: 1001, gid: 1001, home: "/home/lina".into() };
        let mine = json!({ "name": "A", "path": "/home/mona/A" });
        let choices = json!({ "secret": true, "secret-1001": true, "secret-1002": true, "on": ["folders"], "folders": [mine, { "user": "lina", "name": "B" }, { "user": "omar", "name": "C" }] });
        let left = json!({ "secret": true, "secret-1002": true, "on": ["folders"], "folders": [mine, { "user": "omar", "name": "C" }] });
        assert_eq!(without_sharing(choices, &lina), Some(left.clone()));
        assert_eq!(without_sharing(left, &lina), None);
        assert_eq!(without_sharing(json!({}), &lina), None);
    }

    fn as_text(bytes: &[u8]) -> String {
        const LETTERS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let letters = bytes.chunks(3).flat_map(|three| {
            let all = three.iter().chain([&0, &0]).take(3).fold(0u32, |all, byte| all << 8 | u32::from(*byte));
            (0..4).map(move |at| if at <= three.len() { char::from(LETTERS[(all >> (18 - 6 * at) & 63) as usize]) } else { '=' })
        });
        letters.collect()
    }

    #[test]
    fn a_new_face_takes_the_place_of_the_old_one_in_one_step() {
        let folder = std::env::temp_dir().join(format!("uos-face-{}", std::process::id()));
        let file = folder.join("faces/lina");
        let side = (FACE_SIDE as u16).to_le_bytes();
        let face = |color: u8| [&side[..], &side[..], &vec![color; FACE_SIDE * FACE_SIDE * 3]].concat();
        write_face(&file, &as_text(&face(1))).unwrap();
        let mut old = fs::File::open(&file).unwrap();
        write_face(&file, &as_text(&face(2))).unwrap();
        let mut seen = Vec::new();
        std::io::Read::read_to_end(&mut old, &mut seen).unwrap();
        assert!(seen == face(1) && fs::read(&file).unwrap() == face(2));
        assert!(write_face(&file, "AAAA").is_err() && file.exists());
        write_face(&file, "").unwrap();
        write_face(&file, "").unwrap();
        assert!(write_face(&folder, "").is_err(), "what cannot be removed is told");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_new_person_gets_a_free_number() {
        let person = |uid: u32| Person { user: format!("a{uid}"), name: String::new(), uid, gid: uid, home: String::new() };
        assert_eq!(free_number(&[person(FIRST)], &[]), Some(1001));
        assert_eq!(free_number(&[person(FIRST), person(1001), person(1003), person(GUEST)], &[]), Some(1002));
        // 1001 was removed, and earlier versions of the files are still there.
        assert_eq!(free_number(&[person(FIRST)], &[0, 1000, 1001]), Some(1002));
    }

    #[test]
    fn only_pictures_of_the_right_size_are_kept() {
        let person = Person { user: "nobody-here".into(), name: String::new(), uid: 1001, gid: 1001, home: String::new() };
        for bad in ["AAAA", "not base 64", "YABgAA=="] {
            assert!(set_face(&person, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_start_asks_with_the_file_of_the_installer() {
        assert!(ASK_TEXT.contains(&people::locked_file(FIRST)));
        assert!(ASK_TEXT.starts_with("# The screen is locked from the start.\nf! "));
    }
}
