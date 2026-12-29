//! The package that the move from Windows leaves: a folder "Universal OS Move" on any open disk. It
//! comes from another computer, so nothing in it is trusted: no path may lead out of its folder,
//! links are refused, and each file is compared with its checksum before anything uses it.

use crate::disks;
use crate::files::{home, why};
use crate::long_name;
use crate::run::Answer;
use ring::digest::{Context, SHA256};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Component, Path, PathBuf};

pub const FOLDER: &str = "Universal OS Move";
const LIST: &str = "move.json";
const SUMS: &str = "files.sha256";
const LATER: &str = "later.json";
/// Far more than any list of programs and folders takes.
const LARGEST_LIST: u64 = 64 << 20;
const LARGEST_SUMS: u64 = 2 << 30;

/// A path inside a folder, or nothing when it could lead somewhere else.
pub fn safe(relative: &str) -> Option<PathBuf> {
    let path = Path::new(relative);
    let is_good = !relative.is_empty() && !relative.contains(['\0', '\\']) && path.components().all(|part| matches!(part, Component::Normal(_)));
    is_good.then(|| path.components().collect())
}

/// The place in the home folder that "~/Downloads" means.
pub fn at_home(to: &str) -> Option<PathBuf> {
    safe(to.strip_prefix("~/")?)
}

/// The parts of "C:\Users\Name\Downloads" after the letter of the drive.
pub fn windows_parts(path: &str) -> Option<(char, Vec<String>)> {
    let mut letters = path.chars();
    let drive = letters.next().filter(char::is_ascii_alphabetic)?.to_ascii_uppercase();
    let rest = letters.as_str().strip_prefix(':')?;
    let parts: Vec<String> = rest.split(['\\', '/']).filter(|part| !part.is_empty()).map(str::to_owned).collect();
    let is_good = parts.iter().all(|part| part != "." && part != ".." && !part.contains(['\0', ':']));
    is_good.then_some((drive, parts))
}

/// Whether a place is inside another one, or the same. Windows does not tell capital letters apart.
pub fn is_in(inner: &[String], outer: &[String]) -> bool {
    inner.len() >= outer.len() && inner.iter().zip(outer).all(|(a, b)| a.to_lowercase() == b.to_lowercase())
}

#[derive(Clone, Debug, PartialEq)]
pub struct Part {
    pub kind: String,
    /// Where it was in Windows.
    pub from: String,
    /// Where it belongs here, below the home folder.
    pub to: Option<PathBuf>,
    /// Where it is in the package. Without it, it is still on a drive of Windows: on another one than
    /// that of Windows, or it opens an account and was left out of the package for that.
    pub inside: Option<PathBuf>,
}

/// The file with the sign-ins of one profile of a browser.
#[derive(Clone, Debug, PartialEq)]
pub struct SignIn {
    pub inside: PathBuf,
    /// The name that the person gave it, and the name of its folder in Windows.
    pub profile: String,
    pub folder: String,
}

#[derive(Clone, Debug)]
pub struct Program {
    pub id: String,
    pub name: String,
    pub data: bool,
    pub way: String,
    pub target: String,
    pub parts: Vec<Part>,
    /// In the package: the closed files with its sign-ins.
    pub sign_ins: Vec<SignIn>,
    /// A program of Linux that could take its place, if the Windows version does not work.
    pub offer: String,
    pub expect: String,
    pub why: String,
}

#[derive(Clone, Debug)]
pub struct Kept {
    pub from: String,
    pub keep: bool,
    pub bytes: u64,
    pub count: u64,
    pub to: Option<PathBuf>,
    pub inside: Option<PathBuf>,
}

#[derive(Clone, Debug, Default)]
pub struct Away {
    /// The files with sign-ins, each with the program that it belongs to.
    pub sign_ins: Vec<(String, PathBuf)>,
    /// What needs the password from Windows.
    pub is_locked: bool,
}

#[derive(Clone, Debug)]
pub struct Package {
    pub root: PathBuf,
    pub made: String,
    pub trial: bool,
    pub drive: char,
    pub serial: String,
    pub user: String,
    pub files: Vec<Kept>,
    pub programs: Vec<Program>,
    /// What Windows could not copy, and what belongs to no program here.
    pub lost: Vec<String>,
    /// What does not come along, and why. It is only named.
    pub known: Vec<(String, &'static str)>,
    /// Programs whose data the person does not want, so nothing of them is missing.
    pub without: Vec<String>,
    /// The letters of the drives there, by their numbers.
    pub letters: BTreeMap<String, String>,
    /// Only a list from the installer, without a folder of files.
    pub is_alone: bool,
    /// What waits in a package that the installer has seen, on a disk that is not connected now.
    pub away: Away,
    /// Only what is still to come from other drives, after Windows was removed.
    pub is_rest: bool,
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().chars().filter(|letter| !letter.is_control()).take(400).collect()
}

const NOT_SAFE: &str = "This package is damaged or was changed. Nothing from it was used";

/// A path in one of the folders of the package, or nothing when there is none.
fn inside(value: &Value, folder: &str) -> Answer<Option<PathBuf>> {
    let path = value.as_str().filter(|path| !path.is_empty());
    path.map(|path| safe(path).filter(|path| path.starts_with(folder) && path != Path::new(folder)).ok_or_else(|| NOT_SAFE.to_owned())).transpose()
}

fn read_part(value: &Value) -> Answer<Part> {
    let to = value["to"].as_str().filter(|to| !to.is_empty());
    let kind = text(&value["kind"]);
    if !["data", "program", "registry"].contains(&kind.as_str()) {
        return Err(NOT_SAFE.into());
    }
    let from = value["from"].as_str().unwrap_or_default().to_owned();
    if kind != "registry" {
        windows_parts(&from).ok_or(NOT_SAFE)?;
    }
    Ok(Part {
        kind,
        from,
        to: to.map(|to| at_home(to).ok_or(NOT_SAFE)).transpose()?,
        inside: inside(&value["in"], "data")?,
    })
}

fn read_program(value: &Value) -> Answer<Program> {
    let id = text(&value["id"]);
    let good = |letter: u8| letter.is_ascii_lowercase() || letter.is_ascii_digit() || letter == b'-';
    if id.is_empty() || id.len() > 200 || id.starts_with('-') || !id.bytes().all(good) {
        return Err(NOT_SAFE.into());
    }
    let data = value["data"] == true;
    let mut parts = value["parts"].as_array().into_iter().flatten().map(read_part).collect::<Answer<Vec<_>>>()?;
    // One file for each profile of the browser, or one alone.
    let sign_ins = match &value["signin"] {
        Value::Array(all) => all.iter().map(|one| {
            let folder = text(&one["folder"]);
            if !folder.is_empty() && !super::locked::is_profile(&folder) {
                return Err(NOT_SAFE.to_owned());
            }
            Ok(inside(&one["in"], "signin")?.map(|inside| SignIn { inside, profile: text(&one["profile"]), folder }))
        }).filter_map(Result::transpose).collect::<Answer<Vec<_>>>()?,
        one => inside(one, "signin")?.map(|inside| SignIn { inside, profile: String::new(), folder: String::new() }).into_iter().collect(),
    };
    // Without its data, only the program itself comes along.
    parts.retain(|part| data || part.kind == "program");
    Ok(Program {
        name: Some(text(&value["name"])).filter(|name| !name.is_empty()).unwrap_or_else(|| id.clone()),
        id,
        data,
        way: text(&value["way"]),
        target: text(&value["target"]),
        parts,
        sign_ins: if data { sign_ins } else { Vec::new() },
        offer: text(&value["offer"]),
        expect: text(&value["expect"]),
        why: text(&value["why"]),
    })
}

fn read_kept(value: &Value) -> Answer<Kept> {
    let from = value["from"].as_str().unwrap_or_default().to_owned();
    windows_parts(&from).ok_or(NOT_SAFE)?;
    let keep = value["keep"] != false;
    // Files on other drives stay where they are and have no place here.
    let to = value["to"].as_str().filter(|to| !to.is_empty());
    Ok(Kept {
        from,
        keep,
        bytes: value["bytes"].as_u64().unwrap_or(0),
        count: value["count"].as_u64().unwrap_or(0),
        to: to.map(|to| at_home(to).ok_or(NOT_SAFE)).transpose()?,
        inside: if value["place"] == "package" { inside(&value["in"], "files")? } else { None },
    })
}

/// Opens a file that is no link, and only when it is a file.
pub fn open_plain(path: &Path) -> std::io::Result<File> {
    let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
    if file.metadata()?.is_file() { Ok(file) } else { Err(std::io::Error::other("This is not a file")) }
}

fn read_small(path: &Path, largest: u64) -> Answer<String> {
    let mut all = String::new();
    let file = open_plain(path).map_err(why)?;
    if file.metadata().map_err(why)?.len() > largest {
        return Err(NOT_SAFE.into());
    }
    file.take(largest).read_to_string(&mut all).map_err(|_| NOT_SAFE)?;
    Ok(all)
}

/// The number of a partition as Windows shows it. The disk itself has a longer one with the same end.
fn serial_of(list: &Value) -> String {
    short_serial(&list["from"]["serial"])
}

fn short_serial(value: &Value) -> String {
    let serial = text(value).to_ascii_uppercase().replace('-', "");
    if !serial.bytes().all(|letter| letter.is_ascii_hexdigit()) {
        return String::new();
    }
    if serial.len() == 16 { serial[8..].to_owned() } else { serial }
}

/// Where the installer writes down what the person chose there. It has the form of the list in a
/// package, and also names what is on the partition of Windows and in no package.
const CHOICES: &str = "/var/lib/universal-os/windows/move.json";

fn json_of(list: &str) -> Answer<Value> {
    // Windows PowerShell writes a mark at the start of a file.
    serde_json::from_str(list.trim_start_matches('\u{feff}')).map_err(|_| NOT_SAFE.into())
}

/// Whether each path of a list is kept, in small letters.
fn answers_of(files: &Value) -> HashMap<(char, Vec<String>), bool> {
    let mut answers = HashMap::new();
    for file in files.as_array().into_iter().flatten() {
        if let Some((drive, parts)) = file["from"].as_str().and_then(windows_parts) {
            *answers.entry((drive, parts.iter().map(|part| part.to_lowercase()).collect())).or_insert(false) |= file["keep"] != false;
        }
    }
    answers
}

/// Takes away each "leave out" about something that the other list keeps, by itself or with the folder
/// around it.
fn without_refused(files: &mut Value, other: &HashMap<(char, Vec<String>), bool>) {
    let is_kept = |from: &str| {
        let Some((drive, parts)) = windows_parts(from) else { return false };
        let small: Vec<String> = parts.iter().map(|part| part.to_lowercase()).collect();
        (0..=small.len()).rev().find_map(|end| other.get(&(drive, small[..end].to_vec()))) == Some(&true)
    };
    if let Some(files) = files.as_array_mut() {
        files.retain(|file| file["keep"] != false || !file["from"].as_str().is_some_and(is_kept));
    }
}

/// The answers from the installer count instead of those in the package that it has shown. About another
/// package nobody was asked there, so what one of the two lists keeps is kept. What only the installer
/// knows is still on the partition of Windows.
fn with_choices(mut all: Value, choices: &Value) -> Value {
    if choices["version"] != 1 || (serial_of(&all) != serial_of(choices) && !serial_of(&all).is_empty()) {
        return all;
    }
    let is_other = all["made"] != choices["made"];
    let mut choices = choices.clone();
    if is_other {
        let (own, there) = (answers_of(&all["files"]), answers_of(&choices["files"]));
        without_refused(&mut all["files"], &there);
        without_refused(&mut choices["files"], &own);
    }
    let is_same = |one: &Value, other: &Value, key: &str| one[key].as_str().zip(other[key].as_str()).is_some_and(|(one, other)| one.to_lowercase() == other.to_lowercase());
    let not_packed = |one: &Value| {
        let mut one = one.clone();
        one["place"] = "stays".into();
        one["in"] = Value::Null;
        one
    };
    for (list, key, answers) in [("files", "from", ["keep", "to"]), ("programs", "id", ["keep", "data"])] {
        if !all[list].is_array() {
            all[list] = json!([]);
        }
        let Some(own) = all[list].as_array_mut() else { continue };
        for choice in choices[list].as_array().into_iter().flatten() {
            let parts: Vec<Value> = choice["parts"].as_array().into_iter().flatten().map(not_packed).collect();
            let Some(one) = own.iter_mut().find(|one| is_same(one, choice, key)) else {
                let mut one = not_packed(choice);
                if list == "programs" {
                    one["parts"] = parts.into();
                    one["signin"] = Value::Null;
                }
                own.push(one);
                continue;
            };
            for answer in answers.into_iter().filter(|answer| choice.get(answer).is_some()) {
                // Only "data" has to be said, "keep" is meant without a word.
                let is_yes = |value: &Value| if answer == "data" { value == true } else { value != false };
                if !(is_other && list == "programs" && is_yes(&one[answer])) {
                    one[answer] = choice[answer].clone();
                }
            }
            // Data that was chosen only in the installer is in no package.
            if let Some(there) = one["parts"].as_array_mut() {
                let new: Vec<Value> = parts.into_iter().filter(|part| !there.iter().any(|one| is_same(one, part, "from"))).collect();
                there.extend(new);
            }
        }
    }
    all
}

/// The installer writes beside it whether Windows is still there. After it was erased, or while that
/// goes on, nothing can come from it any more.
fn is_waiting(path: &Path) -> bool {
    let Ok(note) = read_small(&path.with_file_name("windows.json"), LARGEST_LIST) else { return true };
    json_of(&note).is_ok_and(|note| note["state"] == "waiting")
}

fn choices_place() -> PathBuf {
    #[cfg(test)]
    if let Some(place) = tests::CHOSEN.with_borrow(Clone::clone) {
        return place;
    }
    CHOICES.into()
}

/// Whether the Windows of this package was removed from this computer. What is still to come is only
/// on other drives then. A package from another computer has nothing to do with that.
pub fn is_gone(package: &Package) -> bool {
    let place = choices_place();
    let own = || json_of(&read_small(&place.with_file_name("windows.json"), LARGEST_LIST).ok()?).ok();
    !is_waiting(&place) && own().is_some_and(|note| short_serial(&note["serial"]) == package.serial)
}

/// Whether only parts from other drives can still come.
pub fn is_over(package: &Package) -> bool {
    package.is_rest || is_gone(package)
}

fn choices_at(path: &Path) -> Option<Value> {
    if !is_waiting(path) {
        return None;
    }
    let file = open_plain(path).ok()?;
    let owner = std::os::unix::fs::MetadataExt::uid(&file.metadata().ok()?);
    if owner != 0 && owner != unsafe { libc::getuid() } {
        return None;
    }
    json_of(&read_small(path, LARGEST_LIST).ok()?).ok()
}

/// Without a package, this list is the only one: everything is still on the partition of Windows.
pub fn only_choices(choices: Value) -> Answer<Package> {
    let nothing = json!({ "version": choices["version"], "made": choices["made"], "from": choices["from"], "left": choices["left"] });
    let mut package = parse(Path::new(CHOICES).parent().unwrap_or(Path::new("/")), with_choices(nothing, &choices))?;
    package.is_alone = true;
    // Nothing of this can come from the partition of Windows.
    let seen = parse(Path::new(CHOICES), choices.clone()).map(|seen| seen.programs).unwrap_or_default();
    let sign_ins = seen.into_iter().flat_map(|program| program.sign_ins.into_iter().map(move |one| (program.id.clone(), one.inside)));
    package.away = Away { sign_ins: sign_ins.collect(), is_locked: choices["locked"] == true };
    Ok(package)
}

/// Where this program itself writes down what is still to come from other drives. The package can be on
/// the partition of Windows, and goes with it.
fn rest_place() -> PathBuf {
    super::kept::folder().join(LATER)
}

/// The folder with such a list. That of the Windows whose things come right now goes first.
fn rest_folder() -> Option<PathBuf> {
    super::kept::folders().into_iter().find(|folder| folder.join(LATER).exists())
}

/// Writes down these programs, or forgets the list when there are none.
pub fn save_rest(package: &Package, programs: &[&Program]) -> Answer<()> {
    let place = rest_place();
    if programs.is_empty() {
        return if place.exists() { fs::remove_file(&place).map_err(why) } else { Ok(()) };
    }
    let programs = programs.iter().map(|program| {
        let parts = program.parts.iter().filter(|part| part.kind != "registry").map(|part| {
            json!({ "kind": part.kind, "from": part.from, "to": part.to.as_ref().map(|to| format!("~/{}", to.display())), "in": null })
        });
        // The files with its sign-ins may be gone by then.
        let expect = if program.sign_ins.is_empty() { program.expect.as_str() } else { "ask" };
        json!({ "id": program.id, "name": program.name, "keep": true, "data": program.data, "way": program.way, "target": program.target,
            "offer": program.offer, "expect": expect, "why": program.why, "parts": parts.collect::<Vec<_>>() })
    });
    let drives: Vec<Value> = package.letters.iter().map(|(serial, letter)| json!({ "drive": letter, "serial": serial })).collect();
    let from = json!({ "drive": package.drive.to_string(), "serial": package.serial, "user": package.user, "drives": drives });
    let list = json!({ "version": 1, "made": package.made, "from": from, "programs": programs.collect::<Vec<_>>() });
    fs::create_dir_all(super::kept::folder()).map_err(why)?;
    crate::safe::write(&place, list.to_string().as_bytes(), 0o600).map_err(why)
}

/// What is still to come after the package went away together with Windows.
pub fn rest() -> Answer<Option<Package>> {
    let Some(folder) = rest_folder() else { return Ok(None) };
    let mut package = parse(&folder, json_of(&read_small(&folder.join(LATER), LARGEST_LIST)?)?)?;
    (package.is_alone, package.is_rest) = (true, true);
    Ok(Some(package))
}

/// The entry that decides about a path: the longest one around it, or the path itself.
fn decides<'a>(files: &'a [Kept], drive: char, parts: &[String]) -> Option<&'a Kept> {
    let around = files.iter().filter_map(|kept| Some((kept, windows_parts(&kept.from)?))).filter(|(_, (other, outer))| *other == drive && is_in(parts, outer));
    around.max_by_key(|(_, (_, outer))| outer.len()).map(|(kept, _)| kept)
}

/// "Sam (2)", or "plan (2).doc".
fn numbered(path: &Path, number: usize) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let end = name.rfind('.').filter(|dot| *dot > 0 && name.len() - dot <= 16).unwrap_or(name.len());
    path.with_file_name(format!("{} ({number}){}", &name[..end], &name[end..]))
}

/// Two folders of Windows can have the same new place, or one inside of the other. Files with the same
/// name would then take turns for ever, so one of them gets a place of its own, the same in every round.
fn part_places(files: &mut [Kept]) {
    let from: Vec<_> = files.iter().map(|kept| windows_parts(&kept.from)).collect();
    let inside = |inner: usize, outer: usize| {
        let ((a, inner), (b, outer)) = (from[inner].as_ref()?, from[outer].as_ref()?);
        (a == b && inner.len() > outer.len() && is_in(inner, outer)).then(|| inner[outer.len()..].iter().collect::<PathBuf>())
    };
    // An entry inside of another one that also goes to its place in there.
    let belongs = |files: &[Kept], inner: usize, outer: usize| {
        let (Some(to), Some(own)) = (&files[outer].to, &files[inner].to) else { return false };
        own.starts_with(to) && inside(inner, outer).is_some_and(|rest| to.join(rest) == *own)
    };
    let mut order: Vec<usize> = (0..files.len()).filter(|at| files[*at].keep && files[*at].to.is_some()).collect();
    let around: Vec<Option<usize>> = (0..files.len()).map(|at| {
        order.iter().copied().filter(|other| belongs(files, at, *other)).max_by_key(|other| from[*other].as_ref().map_or(0, |(_, parts)| parts.len()))
    }).collect();
    // The deepest place first: then the folder around gives way, and the many in it stay.
    order.sort_by_key(|at| std::cmp::Reverse(files[*at].to.as_ref().map_or(0, |to| to.components().count())));
    let mut taken: Vec<(usize, PathBuf)> = Vec::new();
    for at in &order {
        let Some(wanted) = files[*at].to.clone() else { continue };
        let is_free = |place: &Path| {
            let fitted = long_name::fit_path(place);
            taken.iter().all(|(other, taken)| belongs(files, *other, *at) && place == wanted || !fitted.starts_with(taken) && !taken.starts_with(&fitted))
        };
        let place = std::iter::once(wanted.clone()).chain((2..).map(|number| numbered(&wanted, number))).find(|place| is_free(place)).unwrap_or(wanted.clone());
        taken.push((*at, long_name::fit_path(&place)));
        files[*at].to = Some(place);
    }
    // What belongs into a folder goes where the folder goes.
    order.reverse();
    for at in order {
        if let Some((outer, rest)) = around[at].and_then(|outer| Some((outer, inside(at, outer)?))) {
            files[at].to = files[outer].to.as_ref().map(|to| to.join(rest));
        }
    }
}

const LEFT_OUT: &str = "You chose to leave it out";
const AGAIN: &str = "It can be downloaded again";

/// What does not come along, once it is clear which folders do: a kept folder brings all that is in
/// it, and what the person did not keep is named.
fn known_of(files: &[Kept], known: Vec<(String, &'static str)>) -> Vec<(String, &'static str)> {
    let comes = |from: &str| windows_parts(from).and_then(|(drive, parts)| decides(files, drive, &parts)).is_some_and(|kept| kept.keep);
    let mut all: Vec<_> = known.into_iter().filter(|(from, why)| ![LEFT_OUT, AGAIN].contains(why) || !comes(from)).collect();
    for kept in files.iter().filter(|kept| !kept.keep) {
        if !all.iter().any(|(from, _)| from.to_lowercase() == kept.from.to_lowercase()) {
            all.push((kept.from.clone(), LEFT_OUT));
        }
    }
    all
}

/// What is known not to come along, in words for the person. The package only has short notes.
fn why_not(from: &str, why: &str) -> Option<&'static str> {
    match why {
        "was left out by your choice" => Some(LEFT_OUT),
        "can be downloaded again" => Some(AGAIN),
        "is locked by Windows for this computer" if from.contains("\\User Data\\") => Some("Windows locked it for one computer. The sign-ins of a browser are transferred with its extension instead"),
        // The same words are in the installer, see moving.rs there.
        "opens only in this Windows" if from.ends_with("\\Login Data") => Some("Windows locked the passwords of this browser for one computer. Please sign in to the browser, or to the websites, once"),
        "opens only in this Windows" => Some("Windows locked it for one computer. Please sign in once in this program"),
        // No drive has these as a file that somebody could copy later.
        "could not be read" if from.starts_with("HK") => Some("Windows could not read these settings of a program. Please set it up again here"),
        "did not hand over its sign-in" => Some("It did not hand over its sign-in. Please sign in there once"),
        "is locked by Windows for this computer" => Some("Windows locked it for one computer. Please sign in once in this program"),
        _ => None,
    }
}

fn parse(root: &Path, all: Value) -> Answer<Package> {
    match all["version"].as_u64() {
        Some(1) => {}
        Some(_) => return Err("This package was created by a newer version. Please update Universal OS first".into()),
        None => return Err(NOT_SAFE.into()),
    }
    let given_up = |value: &&Value| value["keep"] == false || value["data"] == false;
    let without = all["programs"].as_array().into_iter().flatten().filter(given_up).map(|value| text(&value["id"])).collect();
    let mut programs = Vec::new();
    for value in all["programs"].as_array().into_iter().flatten().filter(|value| value["keep"] != false) {
        let program = read_program(value)?;
        if programs.iter().any(|other: &Program| other.id == program.id) {
            return Err(NOT_SAFE.into());
        }
        programs.push(program);
    }
    // What opens an account was never copied, and some files could not be read in Windows. They go from
    // the old drive to their place, if that is there.
    let (mut lost, mut known) = (Vec::new(), Vec::new());
    for value in all["left"].as_array().into_iter().flatten() {
        let Some(from) = value["from"].as_str() else { continue };
        // The person knows about these, so nobody fetches them or waits for them.
        if let Some(why) = why_not(from, &text(&value["why"])) {
            known.push((from.to_owned(), why));
            continue;
        }
        let Some((_, parts)) = windows_parts(from) else { continue };
        let part = |to: PathBuf| Part { kind: "data".into(), from: from.to_owned(), to: Some(to), inside: None };
        if let Some(to) = value["to"].as_str() {
            let to = at_home(to).ok_or(NOT_SAFE)?;
            if let Some(program) = programs.iter_mut().find(|program| value["program"] == program.id.as_str() && program.data) {
                program.parts.push(part(to));
            }
            continue;
        }
        // What a link leads to is in the list by itself.
        if text(&value["why"]).starts_with("a link") {
            continue;
        }
        let place = programs.iter().enumerate().find_map(|(at, program)| {
            program.parts.iter().filter(|part| part.inside.is_some()).find_map(|part| {
                let outer = windows_parts(&part.from)?.1;
                let to = part.to.as_ref().filter(|_| is_in(&parts, &outer))?;
                Some((at, parts[outer.len()..].iter().fold(to.clone(), |to, name| to.join(name))))
            })
        });
        match place {
            Some((at, to)) => programs[at].parts.push(part(to)),
            None => lost.push(from.to_owned()),
        }
    }
    let mut files: Vec<Kept> = all["files"].as_array().into_iter().flatten().map(read_kept).collect::<Answer<_>>()?;
    part_places(&mut files);
    let known = known_of(&files, known);
    Ok(Package {
        root: root.to_owned(),
        made: text(&all["made"]),
        trial: all["trial"] == true,
        drive: text(&all["from"]["drive"]).chars().next().filter(char::is_ascii_alphabetic).unwrap_or('C').to_ascii_uppercase(),
        serial: serial_of(&all),
        letters: letters_of(&all),
        user: all["from"]["user"].as_str().unwrap_or_default().to_owned(),
        files,
        programs,
        lost,
        known,
        without,
        is_alone: false,
        away: Away::default(),
        is_rest: false,
    })
}

/// The checksum of each file, by its path in the package.
pub type Sums = BTreeMap<PathBuf, String>;

pub fn parse_sums(list: &str) -> Answer<Sums> {
    let mut sums = Sums::new();
    for line in list.trim_start_matches('\u{feff}').lines().filter(|line| !line.is_empty()) {
        let (sum, path) = line.split_at_checked(64).ok_or(NOT_SAFE)?;
        let path = path.strip_prefix("  ").and_then(safe).ok_or(NOT_SAFE)?;
        if !sum.bytes().all(|letter| letter.is_ascii_hexdigit()) || sums.insert(path, sum.to_ascii_lowercase()).is_some() {
            return Err(NOT_SAFE.into());
        }
    }
    Ok(sums)
}

/// "AABBCCDD" is E. A letter names a drive on the screen, so it is only taken when it is one.
fn letters_of(list: &Value) -> BTreeMap<String, String> {
    let one = |drive: &Value| {
        let letter = text(&drive["drive"]);
        let is_letter = letter.len() == 1 && letter.bytes().all(|letter| letter.is_ascii_uppercase());
        Some((short_serial(&drive["serial"]), letter)).filter(|(serial, _)| is_letter && !serial.is_empty())
    };
    list["from"]["drives"].as_array().into_iter().flatten().filter_map(one).collect()
}

/// Every file below a folder, with its path from `root`. Stops at the first link.
pub fn walk(root: &Path, start: &Path) -> Answer<Vec<(PathBuf, u64)>> {
    let mut found = Vec::new();
    let mut open = vec![start.to_owned()];
    while let Some(relative) = open.pop() {
        for entry in fs::read_dir(root.join(&relative)).map_err(why)? {
            let entry = entry.map_err(why)?;
            let (path, about) = (relative.join(entry.file_name()), entry.metadata().map_err(why)?);
            if about.is_dir() {
                open.push(path);
            } else if about.is_file() {
                found.push((path, about.len()));
            } else {
                return Err(format!("This folder contains a link, and links are not followed: {}", path.display()));
            }
        }
    }
    found.sort();
    Ok(found)
}

/// The same for a part that can also be one file.
pub fn files_at(root: &Path, part: &Path) -> Answer<Vec<(PathBuf, u64)>> {
    let about = root.join(part).symlink_metadata().map_err(why)?;
    if about.is_file() { Ok(vec![(part.to_owned(), about.len())]) } else { walk(root, part) }
}

pub fn sum_of(mut file: impl Read, mut on_bytes: impl FnMut(u64)) -> std::io::Result<String> {
    let mut sum = Context::new(&SHA256);
    let mut room = vec![0; 1 << 18];
    loop {
        let size = file.read(&mut room)?;
        if size == 0 {
            return Ok(crate::sealed::hex(sum.finish().as_ref()));
        }
        sum.update(&room[..size]);
        on_bytes(size as u64);
    }
}

impl Package {
    #[cfg(test)]
    pub fn open(root: &Path) -> Answer<Self> {
        Self::open_with(root, None)
    }

    fn open_with(root: &Path, choices: Option<&Value>) -> Answer<Self> {
        // The folder itself could be a link to anywhere.
        if !root.symlink_metadata().map_err(why)?.is_dir() {
            return Err(NOT_SAFE.into());
        }
        let all = json_of(&read_small(&root.join(LIST), LARGEST_LIST)?)?;
        parse(root, match choices {
            Some(choices) => with_choices(all, choices),
            None => all,
        })
    }

    pub fn sums(&self) -> Answer<Sums> {
        if self.is_alone {
            return Ok(Sums::new());
        }
        let mut sums = parse_sums(&read_small(&self.root.join(SUMS), LARGEST_SUMS)?)?;
        for path in super::work::forgotten(&self.mark()).iter().filter(|path| !self.root.join(path).exists()) {
            sums.remove(path);
        }
        Ok(sums)
    }

    pub fn decides(&self, drive: char, parts: &[String]) -> Option<&Kept> {
        decides(&self.files, drive, parts)
    }

    /// Whether a part of this folder has an entry of its own. Then its size in the list is not right.
    fn has_inner(&self, kept: &Kept) -> bool {
        let Some((drive, outer)) = windows_parts(&kept.from) else { return false };
        self.files.iter().filter_map(|other| windows_parts(&other.from)).any(|(other, parts)| other == drive && parts.len() > outer.len() && is_in(&parts, &outer))
    }

    /// The same package again after a restart, also when its disk has another place now.
    pub fn mark(&self) -> String {
        let mut sum = Context::new(&SHA256);
        for part in [&self.made, &self.serial, &self.user] {
            sum.update(part.as_bytes());
            sum.update(b"\0");
        }
        crate::sealed::hex(&sum.finish().as_ref()[..12])
    }

    /// Whether what is there is what the list says, by names alone. Fast, so it comes first.
    pub fn check_names(&self) -> Answer<(usize, u64)> {
        if self.is_alone {
            return Ok((0, 0));
        }
        let sums = self.sums()?;
        let there = walk(&self.root, Path::new(""))?;
        let own = |path: &Path| path == Path::new(LIST) || path == Path::new(SUMS);
        if let Some((path, _)) = there.iter().find(|(path, _)| !own(path) && !sums.contains_key(path)) {
            return Err(format!("This file does not belong to the package: {}", path.display()));
        }
        let names: std::collections::HashSet<&PathBuf> = there.iter().map(|(path, _)| path).collect();
        if let Some(path) = sums.keys().find(|path| !names.contains(path)) {
            return Err(format!("This file of the package is missing: {}", path.display()));
        }
        Ok((sums.len(), there.iter().map(|(_, size)| size).sum()))
    }

    /// Reads every file and compares it. Everything is compared again while it is put in place.
    pub fn check(&self, mut tell: impl FnMut(u64, u64)) -> Answer<usize> {
        let (_, all) = self.check_names()?;
        let sums = self.sums()?;
        let mut done = 0;
        for (path, wanted) in &sums {
            let file = open_plain(&self.root.join(path)).map_err(why)?;
            let sum = sum_of(file, |size| {
                done += size;
                tell(done, all);
            });
            if sum.map_err(why)? != *wanted {
                return Err(format!("This file of the package is damaged: {}", path.display()));
            }
        }
        Ok(sums.len())
    }

    pub fn view(&self) -> Value {
        let size = |part: &Path| files_at(&self.root, part).map_or(0, |files| files.iter().map(|(_, size)| size).sum::<u64>());
        let programs = self.programs.iter().map(|program| {
            json!({
                "id": program.id, "name": program.name, "data": program.data, "way": program.way, "target": program.target,
                "signin": !program.sign_ins.is_empty(), "offer": program.offer, "expect": program.expect, "why": program.why,
                "installer": super::work::needs_installer(program), "page": super::work::page(&program.id).filter(|_| program.way == "web"),
                "bytes": program.parts.iter().filter_map(|part| part.inside.as_deref()).map(size).sum::<u64>(),
            })
        });
        let files = self.files.iter().filter(|file| file.keep).map(|file| {
            let to = file.to.as_ref().map(|to| format!("~/{}", long_name::fit_path(to).display()));
            let (bytes, count) = if self.has_inner(file) { (0, 0) } else { (file.bytes, file.count) };
            json!({ "from": file.from, "to": to, "bytes": bytes, "count": count, "place": if file.inside.is_some() { "package" } else { "stays" } })
        });
        json!({
            "place": self.root, "made": self.made, "trial": self.trial, "mark": self.mark(),
            "from": { "drive": self.drive.to_string(), "serial": self.serial },
            "locked": super::locked::is_there(self), "programs": programs.collect::<Vec<_>>(), "files": files.collect::<Vec<_>>(),
            "known": self.known.iter().map(|(from, why)| json!({ "from": from, "why": why })).collect::<Vec<_>>(),
        })
    }
}

/* ---------- Finding it ---------- */

/// "\040" is a space in the lists of the kernel.
fn plain(name: &str) -> String {
    let mut bytes = Vec::new();
    let mut rest = name.as_bytes();
    while let Some((first, after)) = rest.split_first() {
        let number = (*first == b'\\').then(|| after.get(..3)).flatten();
        let number = number.and_then(|digits| u8::from_str_radix(std::str::from_utf8(digits).ok()?, 8).ok());
        bytes.push(number.unwrap_or(*first));
        rest = if number.is_some() { &after[3..] } else { after };
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Where real disks are open, out of /proc/self/mountinfo.
pub fn places(mounts: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for line in mounts.lines() {
        let Some((before, after)) = line.split_once(" - ") else { continue };
        let (Some(place), Some(from)) = (before.split(' ').nth(4), after.split(' ').nth(1)) else { continue };
        let place = PathBuf::from(plain(place));
        if from.starts_with("/dev/") && !found.contains(&place) {
            found.push(place);
        }
    }
    found
}

/// The folder of a package below one of these places. The first good one counts.
#[cfg(test)]
fn look(places: impl IntoIterator<Item = PathBuf>) -> Answer<Option<Package>> {
    look_with(places, None, |_| true)
}

fn look_with(places: impl IntoIterator<Item = PathBuf>, choices: Option<&Value>, is_wanted: impl Fn(&Package) -> bool) -> Answer<Option<Package>> {
    let mut problem = None;
    for root in places.into_iter().map(|place| place.join(FOLDER)) {
        if root.join(LIST).symlink_metadata().is_err() {
            continue;
        }
        match Package::open_with(&root, choices) {
            Ok(package) if is_wanted(&package) => return Ok(Some(package)),
            Ok(_) => {}
            Err(reason) => problem = Some(reason),
        }
    }
    problem.map_or(Ok(None), Err)
}

pub fn find() -> Answer<Option<Package>> {
    let outside = disks::roots().into_iter().map(|(_, place)| place);
    let mounts = places(&fs::read_to_string("/proc/self/mountinfo").unwrap_or_default());
    let choices = choices_at(&choices_place());
    let all: Vec<PathBuf> = [super::kept::old_place(), home(), home().join("Downloads")].into_iter().chain(outside).chain(mounts).collect();
    find_in(&all, choices)
}

/// While a Windows waits on this computer, its own things go first. The package of another computer has
/// its turn when they are here.
fn find_in(places: &[PathBuf], choices: Option<Value>) -> Answer<Option<Package>> {
    let any = || look_with(places.iter().cloned(), choices.as_ref(), |_| true);
    let Some(own) = choices.as_ref().map(serial_of) else { return any()?.map_or_else(rest, |found| Ok(Some(found))) };
    if let Some(found) = look_with(places.iter().cloned(), choices.as_ref(), |package| package.serial == own)? {
        return Ok(Some(found));
    }
    let other = if super::kept::is_done(&own) { any()? } else { None };
    other.map_or_else(|| choices.clone().map(only_choices).transpose(), |found| Ok(Some(found)))
}

/// Whether the installer has written down that Windows is still there.
pub fn has_choices() -> bool {
    // Only for the person who owns that list.
    choices_at(&choices_place()).is_some()
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    thread_local! {
        /// Where the installer has written its list, for one test.
        pub static CHOSEN: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    }

    pub struct Made(pub PathBuf);

    impl Drop for Made {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    impl Made {
        /// A folder of its own, with a package of these files in it.
        pub fn new(name: &str, list: &Value, files: &[(&str, &str)]) -> Self {
            let made = Made(std::env::temp_dir().join(format!("uos-move-{name}-{}", std::process::id())));
            let _ = fs::remove_dir_all(&made.0);
            fs::create_dir_all(made.package()).unwrap();
            let mut sums = String::new();
            for (path, content) in files {
                let full = made.package().join(path);
                fs::create_dir_all(full.parent().unwrap()).unwrap();
                fs::write(full, content).unwrap();
                sums += &format!("{}  {path}\n", sum_of(content.as_bytes(), |_| ()).unwrap());
            }
            fs::write(made.package().join(SUMS), sums).unwrap();
            fs::write(made.package().join(LIST), list.to_string()).unwrap();
            made
        }

        pub fn package(&self) -> PathBuf {
            self.0.join(FOLDER)
        }

        pub fn home(&self) -> PathBuf {
            let home = self.0.join("home");
            fs::create_dir_all(&home).unwrap();
            home
        }
    }

    fn list() -> Value {
        json!({
            "version": 1, "made": "2026-01-01T00:00:00Z", "trial": true, "from": { "drive": "C", "serial": "aabb-ccdd", "user": "C:\\Users\\Sam" },
            "left": [{ "from": "C:\\Users\\Sam\\key", "why": "opens an account", "program": "vlc", "to": "~/.key" }, { "from": "C:\\x", "why": "a link" }],
            "files": [{ "from": "C:\\Users\\Sam\\Downloads", "keep": true, "bytes": 3, "count": 1, "to": "~/Downloads", "place": "stays" }],
            "programs": [
                { "id": "vlc", "name": "VLC", "keep": true, "data": true, "way": "linux", "parts": [{ "kind": "data", "from": "C:\\x", "to": "~/.config/vlc", "in": "data/vlc/1" }] },
                { "id": "other", "keep": false }
            ]
        })
    }

    #[test]
    fn paths_never_lead_out() {
        assert_eq!(safe("data/a b/ü.txt"), Some(PathBuf::from("data/a b/ü.txt")));
        for bad in ["", "/etc/passwd", "../a", "a/../../b", "a\\b", ".", "a\0b"] {
            assert_eq!(safe(bad), None, "{bad}");
        }
        assert_eq!(at_home("~/Downloads"), Some("Downloads".into()));
        assert!(at_home("/Downloads").is_none() && at_home("~/../x").is_none() && at_home("~root/x").is_none());
        assert_eq!(windows_parts("c:\\Users\\A b"), Some(('C', vec!["Users".into(), "A b".into()])));
        assert!(windows_parts("C:\\a\\..\\b").is_none() && windows_parts("\\\\server\\x").is_none() && windows_parts("C:\\a:b").is_none());
    }

    #[test]
    fn a_package_is_found_and_read() {
        let made = Made::new("read", &list(), &[("data/vlc/1/vlcrc", "a=1")]);
        let package = look([made.0.join("nothing"), made.0.clone()]).unwrap().unwrap();
        assert_eq!((package.serial.as_str(), package.drive, package.trial), ("AABBCCDD", 'C', true));
        assert_eq!(package.programs.len(), 1);
        assert_eq!(package.programs[0].parts[0].to, Some(".config/vlc".into()));
        assert_eq!(package.programs[0].parts[1], Part { kind: "data".into(), from: "C:\\Users\\Sam\\key".into(), to: Some(".key".into()), inside: None });
        assert_eq!(package.check(|_, _| ()).unwrap(), 1);
        assert_eq!(package.view()["programs"][0]["bytes"], 3);
        assert_eq!(package.mark(), Package::open(&made.package()).unwrap().mark());
        assert!(look([made.0.join("nothing")]).unwrap().is_none());
    }

    #[test]
    fn what_windows_could_not_copy_is_known() {
        let mut all = list();
        all["left"] = json!([
            { "from": "C:\\Users\\Sam\\old", "why": "was left out by your choice" }, { "from": "C:\\Users\\Sam\\Notes\\state", "why": "is locked by Windows for this computer" },
            { "from": "c:\\X\\in\\open.db", "why": "could not be read" }, { "from": "C:\\Users\\Sam\\Downloads\\big", "why": "could not be read" },
            { "from": "C:\\x\\to", "why": "a link to another place" }, { "from": "HKCU\\Software\\X", "why": "could not be read" },
            { "from": "GitHub CLI", "why": "did not hand over its sign-in" }
        ]);
        let made = Made::new("lost", &all, &[]);
        let package = Package::open(&made.package()).unwrap();
        assert_eq!(package.programs[0].parts.len(), 2);
        assert_eq!((&package.programs[0].parts[1].to, &package.programs[0].parts[1].inside), (&Some(".config/vlc/in/open.db".into()), &None));
        assert_eq!(package.lost, ["C:\\Users\\Sam\\Downloads\\big"]);
        let known: Vec<_> = package.known.iter().map(|(from, _)| from.as_str()).collect();
        assert_eq!(known, ["C:\\Users\\Sam\\old", "C:\\Users\\Sam\\Notes\\state", "HKCU\\Software\\X", "GitHub CLI"]);
        assert_eq!(package.view()["known"][1]["why"], "Windows locked it for one computer. Please sign in once in this program");
        assert!(why_not("C:\\Edge\\User Data\\Default\\Login Data", "opens only in this Windows").unwrap().contains("passwords"));
        assert!(why_not("C:\\chat\\Local State", "opens only in this Windows").is_some());
        assert!(why_not("C:\\Users\\Sam\\Edge\\User Data\\Default\\Cookies", "is locked by Windows for this computer").unwrap().contains("extension"));
        assert_eq!(why_not("C:\\x", "could not be read"), None);
    }

    #[test]
    fn the_answers_from_the_installer_count() {
        let made = Made::new("choices", &list(), &[("data/vlc/1/vlcrc", "a=1")]);
        let choices = json!({
            "version": 1, "made": "2026-01-01T00:00:00Z", "from": { "drive": "C", "serial": "01D7AAAAAABBCCDD", "user": "C:\\Users\\Sam" },
            "files": [{ "from": "c:\\users\\sam\\downloads", "keep": false, "to": null }, { "from": "C:\\Film", "keep": true, "to": "~/From Windows/C/Film", "place": "package", "in": "files/C/Film" }],
            "programs": [
                { "id": "vlc", "keep": true, "data": true, "parts": [{ "kind": "data", "from": "C:\\x" }, { "kind": "data", "from": "C:\\more", "to": "~/more", "in": "data/vlc/9" }] },
                { "id": "obs", "name": "OBS", "keep": true, "data": true, "way": "linux", "signin": "signin/x", "parts": [{ "kind": "data", "from": "C:\\obs", "to": "~/.config/obs", "in": "data/obs/1" }] }]
        });
        // Only the package.
        let alone = Package::open(&made.package()).unwrap();
        assert!(alone.files[0].keep && alone.files.len() == 1 && alone.programs.len() == 1);
        // Both, with different answers.
        let both = Package::open_with(&made.package(), Some(&choices)).unwrap();
        assert!(!both.files[0].keep && both.files[1].keep && both.files[1].inside.is_none());
        let froms: Vec<_> = both.programs[0].parts.iter().map(|part| (part.from.as_str(), part.inside.is_some())).collect();
        assert_eq!(froms, [("C:\\x", true), ("C:\\more", false), ("C:\\Users\\Sam\\key", false)]);
        assert!(both.programs[1].id == "obs" && both.programs[1].parts[0].inside.is_none() && both.programs[1].sign_ins.is_empty());
        assert_eq!(both.mark(), alone.mark());
        let mut other = choices.clone();
        other["programs"][0]["keep"] = false.into();
        assert_eq!(Package::open_with(&made.package(), Some(&other)).unwrap().programs[0].id, "obs");
        // The choices for another Windows say nothing about this one.
        other["from"]["serial"] = "11112222".into();
        assert_eq!(Package::open_with(&made.package(), Some(&other)).unwrap().programs[0].id, "vlc");
        // The letters of the other drives, and nothing else in their place.
        other["from"]["drives"] = json!([{ "drive": "E", "serial": "1122-3344" }, { "drive": "F", "serial": "01D7AAAA55667788" },
            { "drive": "<b>", "serial": "99999999" }, { "drive": "G", "serial": "../x" }, { "drive": "H" }, 7]);
        let letters = only_choices(other).unwrap().letters;
        assert_eq!(json!(letters), json!({ "11223344": "E", "55667788": "F" }));
        // Only the list of the installer.
        let only = only_choices(choices.clone()).unwrap();
        assert_eq!((only.files.len(), only.programs.len(), only.serial.as_str()), (2, 2, "AABBCCDD"));
        assert!(only.sums().unwrap().is_empty() && only.check(|_, _| ()).unwrap() == 0 && only.programs.iter().flat_map(|one| &one.parts).all(|part| part.inside.is_none()));
        // It is a file like any other one: it can lead nowhere.
        let mut bad = choices;
        bad["files"][1]["to"] = "~/../x".into();
        assert!(only_choices(bad.clone()).is_err() && Package::open_with(&made.package(), Some(&bad)).is_err());
        let file = made.0.join("choices.json");
        fs::write(&file, bad.to_string()).unwrap();
        symlink(&file, made.0.join("link.json")).unwrap();
        assert!(choices_at(&file).is_some() && choices_at(&made.0.join("link.json")).is_none() && choices_at(&made.0.join("none")).is_none());
        // Windows was erased: its list says nothing any more.
        for (state, counts) in [("waiting", true), ("erasing", false), ("done", false)] {
            fs::write(made.0.join("windows.json"), json!({ "version": 1, "state": state }).to_string()).unwrap();
            assert_eq!(choices_at(&file).is_some(), counts, "{state}");
        }
    }

    #[test]
    fn what_a_package_keeps_that_the_installer_never_saw_is_kept() {
        let entry = |from: &str, keep: bool| json!({ "from": format!("C:\\{from}"), "keep": keep, "to": format!("~/{}", from.replace('\\', "/")), "place": "stays" });
        let mut all = list();
        all["files"] = json!([entry("Work", true), entry("Films", true), entry("Films\\Old", false), entry("Games", false), entry("Both", false)]);
        all["programs"] = json!([{ "id": "vlc", "keep": true, "data": true, "parts": [] }, { "id": "obs", "keep": false, "data": false }, { "id": "git", "keep": false }]);
        let made = Made::new("newer", &all, &[]);
        let mut choices = json!({
            "version": 1, "made": "2025-01-01T00:00:00Z", "from": { "drive": "C", "serial": "AABBCCDD" },
            "files": [entry("work", false), entry("Films\\New", false), entry("Films\\New\\Best", true), entry("Games", true), entry("Games\\Big", false), entry("Both", false), entry("Films\\Old", true)],
            "programs": [{ "id": "vlc", "keep": false, "data": false }, { "id": "obs", "keep": true, "data": true }, { "id": "git", "keep": false }]
        });
        let kept = |choices: &Value, from: &str| {
            let package = Package::open_with(&made.package(), Some(choices)).unwrap();
            let (drive, parts) = windows_parts(&format!("C:\\{from}")).unwrap();
            let kept = package.decides(drive, &parts).unwrap();
            assert!(!kept.keep || kept.to.is_some());
            kept.keep
        };
        for made_at in [json!("2025-01-01T00:00:00Z"), Value::Null] {
            choices["made"] = made_at;
            for (from, keep) in [("Work", true), ("Films\\Old", true), ("Films\\New\\x", true), ("Films\\New\\Best", true), ("Games", true), ("Games\\Big", false), ("Both", false)] {
                assert_eq!(kept(&choices, from), keep, "{from}");
            }
            let programs = Package::open_with(&made.package(), Some(&choices)).unwrap().programs;
            assert_eq!(programs.iter().map(|one| (one.id.as_str(), one.data)).collect::<Vec<_>>(), [("vlc", true), ("obs", true)]);
        }
        // In the package that the installer has shown, the last answers are those from there.
        choices["made"] = all["made"].clone();
        assert!(!kept(&choices, "Work") && !kept(&choices, "Films\\New\\x"));
        assert_eq!(Package::open_with(&made.package(), Some(&choices)).unwrap().programs[0].id, "obs");
    }

    #[test]
    fn the_windows_on_this_computer_goes_before_the_package_of_another_one() {
        let of = |made_at: &str, serial: &str| {
            let mut all = list();
            (all["made"], all["from"]["serial"]) = (made_at.into(), serial.into());
            all
        };
        let (own, other) = (Made::new("turn-own", &of("1", "aabb-ccdd"), &[]), Made::new("turn-other", &of("2", "1111-2222"), &[]));
        crate::files::HOME.set(Some(own.home()));
        let choices = json!({ "version": 1, "from": { "drive": "C", "serial": "01D7AAAAAABBCCDD" }, "files": [], "programs": [] });
        let found = |places: &[&Made], choices: Option<&Value>| find_in(&places.iter().map(|made| made.0.clone()).collect::<Vec<_>>(), choices.cloned()).unwrap().map(|package| (package.serial, package.is_alone));
        let is = |serial: &str, is_alone: bool| Some((serial.to_owned(), is_alone));
        assert_eq!(found(&[&other, &own], Some(&choices)), is("AABBCCDD", false));
        assert_eq!(found(&[&other], Some(&choices)), is("AABBCCDD", true), "its things are still in Windows");
        assert_eq!(found(&[&other, &own], None), is("11112222", false));
        // All of its things are here.
        let folder = super::super::kept::folder();
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("kept.json"), json!({ "partition": { "serial": "AABBCCDD" }, "complete": true }).to_string()).unwrap();
        assert_eq!(found(&[&other], Some(&choices)), is("11112222", false));
        assert_eq!(found(&[&other, &own], Some(&choices)), is("AABBCCDD", false));
        assert_eq!(found(&[], Some(&choices)), is("AABBCCDD", true));
        crate::files::HOME.set(None);
    }

    #[test]
    fn a_changed_package_is_refused() {
        let made = Made::new("changed", &list(), &[("data/vlc/1/vlcrc", "a=1"), ("data/vlc/1/more", "b")]);
        let package = Package::open(&made.package()).unwrap();
        let file = made.package().join("data/vlc/1/vlcrc");
        fs::write(&file, "a=2").unwrap();
        assert!(package.check(|_, _| ()).unwrap_err().contains("damaged"));
        fs::remove_file(&file).unwrap();
        assert!(package.check(|_, _| ()).unwrap_err().contains("missing"));
        symlink("/etc/passwd", &file).unwrap();
        assert!(package.check(|_, _| ()).unwrap_err().contains("link"));
        fs::write(made.package().join("extra"), "x").unwrap();
        fs::remove_file(&file).unwrap();
        fs::write(&file, "a=1").unwrap();
        assert!(package.check(|_, _| ()).unwrap_err().contains("does not belong"));
    }

    #[test]
    fn a_program_with_a_very_long_name_does_not_stop_the_others() {
        let id = "microsoft-windows-software-development-kit-for-windows-10-0-22621-1";
        let made = Made::new("long-id", &json!({ "version": 1, "programs": [{ "id": id, "keep": true }] }), &[]);
        assert_eq!(Package::open(&made.package()).unwrap().programs[0].id, id);
    }

    #[test]
    fn a_list_that_leads_out_is_refused() {
        let made = Made::new("bad", &list(), &[]);
        let refused = |change: &dyn Fn(&mut Value)| {
            let mut all = list();
            change(&mut all);
            parse(&made.package(), all).is_err()
        };
        assert!(!refused(&|_| ()));
        assert!(refused(&|all| all["version"] = 2.into()));
        assert!(refused(&|all| all["programs"][0]["parts"][0]["to"] = "~/../x".into()));
        assert!(refused(&|all| all["programs"][0]["parts"][0]["in"] = "signin/x".into()));
        assert!(refused(&|all| all["programs"][0]["parts"][0]["in"] = "data/../../x".into()));
        assert!(refused(&|all| all["programs"][0]["id"] = "../vlc".into()));
        assert!(refused(&|all| all["programs"][0]["signin"] = "/etc/x".into()));
        assert!(!refused(&|all| all["programs"][0]["signin"] = json!([{ "in": "signin/edge-1.uosmove", "profile": "Work", "folder": "Profile 1" }])));
        assert!(refused(&|all| all["programs"][0]["signin"] = json!([{ "in": "signin/x", "folder": "../x" }])));
        assert!(refused(&|all| all["programs"][0]["signin"] = json!([{ "in": "data/x" }])));
        assert!(refused(&|all| all["programs"][1] = all["programs"][0].clone()));
        assert!(refused(&|all| all["files"][0]["to"] = "/etc".into()));
        assert!(refused(&|all| all["left"][0]["to"] = "~/../../etc/x".into()));
        assert!(parse_sums("abc  x").is_err() && parse_sums(&format!("{}  ../x", "a".repeat(64))).is_err());
        assert!(parse_sums(&format!("\u{feff}{}  x\r\n", "A".repeat(64))).is_ok_and(|sums| sums.len() == 1));
    }

    #[test]
    fn open_disks_are_read_from_the_kernel() {
        let mounts = "36 25 8:3 / /media/live/My\\040Disk ro,nosuid - ntfs3 /dev/sda3 ro\n\
                      37 25 0:5 / /proc rw - proc proc rw\n38 25 7:0 / /run/x rw - fuseblk /dev/loop0 ro\nbad line\n";
        assert_eq!(places(mounts), [PathBuf::from("/media/live/My Disk"), PathBuf::from("/run/x")]);
    }
}
