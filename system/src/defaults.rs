//! Which app opens what. The choices are kept where every Linux desktop looks for them, in
//! ~/.config/mimeapps.list, so that apps, their file dialogs and "xdg-open" follow them too. What
//! nobody chose comes from the lists of the system, see /usr/share/applications/mimeapps.list.

use crate::alias::view;
use crate::android;
use crate::entries::{self, Entry};
use crate::files::{full_path, home};
use crate::run::{run, start, Answer};
use crate::terminal;
use crate::traces;
use crate::wine;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::CString;
use std::fs;
use std::path::{Path, PathBuf};

/// The things that have one app in Settings, and the types that belong to each. The first type
/// says which app it is.
static KINDS: [(&str, &[&str]); 16] = [
    ("browser", &["x-scheme-handler/https", "x-scheme-handler/http", "text/html", "application/xhtml+xml"]),
    ("mail", &["x-scheme-handler/mailto"]),
    ("calendar", &["text/calendar", "x-scheme-handler/webcal"]),
    ("contacts", &["text/vcard"]),
    ("phone", &["x-scheme-handler/tel", "x-scheme-handler/sms"]),
    ("maps", &["x-scheme-handler/geo"]),
    ("music", &[
        "audio/mpeg", "audio/mp4", "audio/aac", "audio/flac", "audio/ogg", "audio/x-vorbis+ogg", "audio/x-opus+ogg",
        "audio/x-flac+ogg", "audio/x-wav", "audio/vnd.wave", "audio/x-ms-wma", "audio/x-aiff", "audio/x-ape",
        "audio/x-mpegurl", "audio/x-scpls", "audio/webm", "audio/x-matroska", "audio/ac3", "audio/basic", "audio/vnd.dts",
        "audio/vnd.rn-realaudio", "audio/x-musepack", "audio/x-tta", "audio/x-wavpack", "application/ogg",
        "application/vnd.apple.mpegurl", "application/x-cue", "application/xspf+xml",
    ]),
    ("video", &[
        "video/mp4", "video/x-matroska", "video/webm", "video/quicktime", "video/x-msvideo", "video/vnd.avi", "video/mpeg",
        "video/ogg", "video/x-theora+ogg", "video/x-ms-wmv", "video/x-flv", "video/3gpp", "video/mp2t", "video/x-m4v",
        "video/3gpp2", "video/dv", "video/vnd.rn-realvideo", "video/x-ms-asf", "video/x-ogm+ogg", "application/vnd.rn-realmedia",
        "x-scheme-handler/mms", "x-scheme-handler/rtsp", "x-scheme-handler/rtmp",
    ]),
    ("photos", &[
        "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "image/svg+xml", "image/bmp", "image/heif",
        "image/tiff", "image/jxl",
    ]),
    ("text", &[
        "text/plain", "text/markdown", "text/x-log", "application/json", "application/xml", "application/x-shellscript",
        "application/toml", "application/yaml",
    ]),
    ("pdf", &["application/pdf"]),
    ("documents", &[
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/msword",
        "application/vnd.oasis.opendocument.text", "application/rtf", "application/vnd.ms-word.document.macroEnabled.12",
    ]),
    ("tables", &[
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel",
        "application/vnd.oasis.opendocument.spreadsheet", "application/vnd.ms-excel.sheet.macroEnabled.12", "text/csv",
        "text/tab-separated-values",
    ]),
    ("slides", &[
        "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.ms-powerpoint",
        "application/vnd.oasis.opendocument.presentation",
        "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
    ]),
    ("archives", &[
        "application/zip", "application/vnd.rar", "application/x-7z-compressed", "application/x-tar",
        "application/x-compressed-tar", "application/x-bzip2-compressed-tar", "application/x-bzip-compressed-tar",
        "application/x-xz-compressed-tar", "application/x-zstd-compressed-tar", "application/gzip", "application/x-xz",
        "application/zstd", "application/vnd.ms-cab-compressed", "application/x-lha",
    ]),
    ("fonts", &["font/ttf", "font/otf", "font/collection", "application/x-font-ttf", "application/x-font-otf"]),
];
const TERMINAL: &str = "terminal";
/// More rows than this nobody reads.
const MOST: usize = 80;

/* ---------- Types of files ---------- */

/// What the system knows about types: their names of files, their other names and what they are
/// a kind of. A script is a kind of plain text, so an editor for text opens it too.
#[derive(Default)]
struct Types {
    /// How sure a pattern is, the type, the pattern, and whether capital letters count.
    patterns: Vec<(u32, String, String, bool)>,
    /// Another name of a type, and the name that counts.
    same: HashMap<String, String>,
    above: HashMap<String, Vec<String>>,
}

impl Types {
    fn read() -> Self {
        let mut types = Types::default();
        for folder in [home().join(".local/share/mime"), "/usr/local/share/mime".into(), "/usr/share/mime".into()] {
            let text = |name: &str| fs::read_to_string(folder.join(name)).unwrap_or_default();
            types.add(&text("globs2"), &text("aliases"), &text("subclasses"));
        }
        types
    }

    fn add(&mut self, patterns: &str, same: &str, above: &str) {
        for line in patterns.lines().filter(|line| !line.starts_with('#')) {
            let mut parts = line.splitn(4, ':');
            let (Some(weight), Some(kind), Some(pattern)) = (parts.next(), parts.next(), parts.next()) else { continue };
            let exact = parts.next().is_some_and(|flags| flags.split(',').any(|flag| flag == "cs"));
            if let (Ok(weight), true) = (weight.parse(), pattern != "__NOGLOBS__") {
                let pattern = if exact { pattern.to_owned() } else { pattern.to_lowercase() };
                self.patterns.push((weight, kind.to_owned(), pattern, exact));
            }
        }
        let pairs = |text: &str| -> Vec<(String, String)> {
            text.lines().filter_map(|line| line.split_once(' ')).map(|(a, b)| (a.trim().to_owned(), b.trim().to_owned())).collect()
        };
        self.same.extend(pairs(same));
        for (kind, parent) in pairs(above) {
            self.above.entry(kind).or_default().push(parent);
        }
    }

    /// The type of a file by its name, or nothing for a name that says nothing.
    fn of_name(&self, name: &str) -> Option<&str> {
        let small = name.to_lowercase();
        let fits = |pattern: &str, exact: bool| {
            let name = if exact { name } else { small.as_str() };
            match pattern.strip_prefix('*') {
                Some(end) if !end.contains(['*', '?', '[']) => name.len() > end.len() && name.ends_with(end),
                _ if !pattern.contains(['*', '?', '[']) => name == pattern,
                _ => match (CString::new(pattern), CString::new(name)) {
                    (Ok(pattern), Ok(name)) => unsafe { libc::fnmatch(pattern.as_ptr(), name.as_ptr(), 0) == 0 },
                    _ => false,
                },
            }
        };
        let found = self.patterns.iter().filter(|(_, _, pattern, exact)| fits(pattern, *exact));
        found.max_by_key(|(weight, _, pattern, exact)| (*weight, *exact, pattern.len())).map(|(_, kind, _, _)| kind.as_str())
    }

    /// The type itself, its other names, and then everything that it is a kind of.
    fn line(&self, kind: &str) -> Vec<String> {
        let mut all: Vec<String> = Vec::new();
        let mut next = vec![kind.to_owned()];
        while let Some(kind) = next.pop() {
            if all.contains(&kind) || all.len() > 40 {
                continue;
            }
            if let Some(real) = self.same.get(&kind) {
                next.push(real.clone());
            }
            let mut above = self.above.get(&kind).cloned().unwrap_or_default();
            if above.is_empty() && kind.starts_with("text/") && kind != "text/plain" {
                above.push("text/plain".into());
            }
            let others = self.same.iter().filter(|(_, real)| **real == kind).map(|(other, _)| other.clone());
            let mut others: Vec<String> = others.collect();
            others.sort();
            all.push(kind);
            // The last one in is looked at first.
            next.splice(0..0, above.into_iter().rev());
            next.extend(others);
        }
        // Everything is a kind of this, which would offer every hex editor for every file.
        all.retain(|kind| kind != "application/octet-stream");
        all
    }

    /// The ends of names that belong to a type, such as "mp3".
    fn ends(&self, wanted: &str) -> Vec<&str> {
        let own = self.patterns.iter().filter(|(_, kind, _, _)| kind == wanted);
        let mut ends: Vec<&str> = own.filter_map(|(_, _, pattern, _)| pattern.strip_prefix("*.")).filter(|end| !end.contains(['*', '?', '['])).collect();
        ends.dedup();
        ends
    }

    /// The patterns of names for these types and for all that is a kind of them. A type can be a
    /// whole group, such as "image/*".
    fn names_of(&self, wanted: &[&str]) -> Vec<String> {
        if wanted.iter().any(|kind| ["*", "*/*", "application/octet-stream"].contains(kind)) {
            return vec!["*".into()];
        }
        let is_wanted = |kind: &String| wanted.iter().any(|one| one.strip_suffix('*').map_or(kind == one, |group| kind.starts_with(group)));
        let mut known: HashMap<&str, bool> = HashMap::new();
        let mut names = Vec::new();
        for (_, kind, pattern, _) in &self.patterns {
            if *known.entry(kind).or_insert_with(|| self.line(kind).iter().any(is_wanted)) && !names.contains(pattern) {
                names.push(pattern.clone());
            }
        }
        names
    }

    fn knows(&self, kind: &str) -> bool {
        self.patterns.iter().any(|(_, other, _, _)| other == kind) || KINDS.iter().any(|(_, types)| types.contains(&kind))
    }
}

/// The type in words, as the system describes it: "Word document".
fn words(kind: &str) -> String {
    let text = fs::read_to_string(Path::new("/usr/share/mime").join(format!("{kind}.xml"))).unwrap_or_default();
    comment(&text).unwrap_or_else(|| kind.to_owned())
}

fn comment(text: &str) -> Option<String> {
    let words = text.split_once("<comment>")?.1.split_once("</comment>")?.0.trim();
    let plain = words.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&");
    (!plain.is_empty()).then_some(plain)
}

/// The patterns of names for these types, and whether a name that says nothing fits too: then it is
/// most likely a text, such as "LICENSE".
pub fn names_of(kinds: &[&str]) -> (Vec<String>, bool) {
    (Types::read().names_of(kinds), kinds.iter().any(|kind| ["text/plain", "text/*"].contains(kind)))
}

/// The types of files with these ends, such as "npp".
pub fn types_of(ends: &[String]) -> Vec<String> {
    if ends.is_empty() {
        return Vec::new();
    }
    let types = Types::read();
    let mut found: Vec<String> = ends.iter().filter_map(|end| types.of_name(&format!("x.{end}"))).map(str::to_owned).collect();
    found.sort();
    found.dedup();
    found
}

fn type_of(types: &Types, full: &Path) -> String {
    if full.is_dir() {
        return "inode/directory".into();
    }
    let name = full.file_name().map(|name| name.to_string_lossy()).unwrap_or_default();
    if let Some(kind) = types.of_name(&name) {
        return kind.to_owned();
    }
    // The name says nothing, so the first bytes have to.
    let about = run("gio", &["info", "--attributes=standard::content-type", "--", &full.to_string_lossy()], 10).unwrap_or_default();
    let kind = about.lines().find_map(|line| line.trim().strip_prefix("standard::content-type:")).map(str::trim);
    kind.unwrap_or("application/octet-stream").to_owned()
}

/* ---------- Choices ---------- */

/// One of the lists that say which entry opens a type.
#[derive(Default)]
struct List {
    defaults: HashMap<String, Vec<String>>,
    added: HashMap<String, Vec<String>>,
    removed: HashMap<String, Vec<String>>,
}

impl List {
    fn read(text: &str) -> Self {
        let mut list = List::default();
        let mut part = None;
        for line in text.lines().map(str::trim) {
            if line.starts_with('[') {
                part = Some(line);
            } else if let (Some((kind, ids)), Some(part)) = (line.split_once('='), part) {
                let group = match part {
                    "[Default Applications]" => &mut list.defaults,
                    "[Added Associations]" => &mut list.added,
                    "[Removed Associations]" => &mut list.removed,
                    _ => continue,
                };
                let ids = ids.split(';').map(str::trim).filter(|id| !id.is_empty()).map(str::to_owned);
                group.entry(kind.trim().to_owned()).or_default().extend(ids);
            }
        }
        list
    }
}

fn own_list() -> PathBuf {
    home().join(".config/mimeapps.list")
}

/// The apps of this computer. The entry for Android is always there, but only counts when Android
/// is. Windows programs come last, because they work on a copy.
fn here() -> Vec<Entry> {
    let mut entries = entries::all();
    entries.retain(|entry| entry.own.as_deref() != Some("android") || android::is_here());
    entries.sort_by_key(|entry| entry.id.starts_with(wine::ENTRY));
    entries
}

/// Everything that decides which app opens a type.
struct Book {
    types: Types,
    entries: Vec<Entry>,
    lists: Vec<List>,
}

impl Book {
    fn open() -> Self {
        let folders = entries::folders().map(|folder| folder.join("mimeapps.list"));
        let files = [own_list(), "/etc/xdg/mimeapps.list".into()].into_iter().chain(folders);
        let lists = files.filter_map(|file| fs::read_to_string(file).ok()).map(|text| List::read(&text)).collect();
        Book { types: Types::read(), entries: here(), lists }
    }

    fn entry(&self, id: &str) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    /// The app that opens a type, by the same rules as GLib and "xdg-open": first what a list
    /// says, then any app that names the type.
    fn default(&self, kind: &str) -> Option<&Entry> {
        let line = self.types.line(kind);
        let chosen = line.iter().find_map(|kind| {
            let ids = self.lists.iter().filter_map(|list| list.defaults.get(kind)).flatten();
            ids.into_iter().find_map(|id| self.entry(id))
        });
        chosen.or_else(|| self.apps(kind).into_iter().next())
    }

    /// Every app that opens a type, the nearest first: one for the type itself comes before one
    /// for any text.
    fn apps(&self, kind: &str) -> Vec<&Entry> {
        let mut found: Vec<&Entry> = Vec::new();
        for kind in self.types.line(kind) {
            let added = self.lists.iter().filter_map(|list| list.added.get(&kind)).flatten().filter_map(|id| self.entry(id));
            let removed: HashSet<&String> = self.lists.iter().filter_map(|list| list.removed.get(&kind)).flatten().collect();
            let own = self.entries.iter().filter(|entry| entry.takes && entry.types.contains(&kind) && !removed.contains(&entry.id));
            for entry in added.chain(own) {
                // Some apps have more than one entry for the same thing.
                let same = |other: &&Entry| other.id == entry.id || (other.name == entry.name && other.app() == entry.app());
                if !found.iter().any(same) {
                    found.push(entry);
                }
            }
        }
        found
    }

    fn terminals(&self) -> Vec<&Entry> {
        let mut all: Vec<&Entry> = self.entries.iter().filter(|entry| entry.is_terminal && !entry.is_quiet).collect();
        all.sort_by_key(|entry| (entry.id != terminal::ENTRY, entry.name.to_lowercase()));
        all
    }

    fn terminal(&self) -> Option<&Entry> {
        let text = fs::read_to_string(terminals_list()).unwrap_or_default();
        let chosen = text.lines().map(str::trim).filter(|line| !line.starts_with('#')).find_map(|id| self.entry(id));
        chosen.or_else(|| self.terminals().into_iter().next())
    }
}

/// Other programs that need a terminal read their choice here.
fn terminals_list() -> PathBuf {
    home().join(".config/xdg-terminals.list")
}

/* ---------- What the page asks ---------- */

fn row<'a>(id: &str, app: Option<&'a Entry>, mut apps: Vec<&'a Entry>) -> Value {
    // The one in use can be chosen for a type that it does not name itself.
    if let Some(app) = app.filter(|app| !apps.iter().any(|other| other.id == app.id)) {
        apps.insert(0, app);
    }
    json!({ "id": id, "app": app.map(|app| &app.id), "apps": apps.into_iter().map(view).collect::<Vec<_>>() })
}

/// One row of Settings for each kind: the app that opens it now, and the others that could.
pub fn list() -> Answer<Value> {
    let book = Book::open();
    let mut rows: Vec<Value> = KINDS.iter().map(|(id, types)| row(id, book.default(types[0]), book.apps(types[0]))).collect();
    rows.push(row(TERMINAL, book.terminal(), book.terminals()));
    Ok(rows.into())
}

fn about(book: &Book, kind: &str) -> Value {
    json!({
        "type": kind, "about": words(kind), "ends": book.types.ends(kind),
        "app": book.default(kind).map(view), "apps": book.apps(kind).into_iter().map(view).collect::<Vec<_>>(),
    })
}

/// The type of a file and the apps that open it.
pub fn apps(path: &str) -> Answer<Value> {
    let full = full_path(path)?;
    let book = Book::open();
    Ok(about(&book, &type_of(&book.types, Path::new(&full))))
}

/// Those of these files that an app opens, each with the entry that does it. Only their names are
/// looked at, so it is fast.
pub fn opened_by(app: &str, paths: impl Iterator<Item = String>) -> impl Iterator<Item = (String, String)> {
    let book = Book::open();
    let app = app.to_owned();
    let is_it = move |entry: &Entry| entry.app().map_or(app == "browser" && entry.id == "brave-browser.desktop", |own| own == app);
    let mut known: HashMap<String, Option<String>> = HashMap::new();
    let paths = if book.entries.iter().any(|entry| entry.takes && is_it(entry)) { Some(paths) } else { None };
    paths.into_iter().flatten().filter_map(move |path| {
        let kind = book.types.of_name(path.rsplit('/').next()?)?.to_owned();
        let find = |kind: &String| book.apps(kind).into_iter().find(|entry| is_it(entry)).map(|entry| entry.id.clone());
        let entry = known.entry(kind.clone()).or_insert_with(|| find(&kind)).clone()?;
        Some((path, entry))
    })
}

/// Every app that can be given a file, for "Other…".
pub fn every() -> Answer<Value> {
    let only_links = |entry: &Entry| !entry.types.is_empty() && entry.types.iter().all(|kind| kind.starts_with("x-scheme-handler/"));
    let mut all: Vec<Entry> = here().into_iter().filter(|entry| entry.takes && !only_links(entry)).collect();
    all.sort_by_key(|entry| entry.name.to_lowercase());
    let mut seen = HashSet::new();
    all.retain(|entry| seen.insert((entry.name.clone(), entry.app())));
    Ok(all.iter().map(view).collect::<Vec<_>>().into())
}

/// Types whose ends, name or words fit, for the list in Settings.
pub fn search(text: &str) -> Answer<Value> {
    let book = Book::open();
    Ok(find(&book.types, text, words).iter().map(|kind| about(&book, kind)).collect::<Vec<_>>().into())
}

fn find(types: &Types, text: &str, words: impl Fn(&str) -> String) -> Vec<String> {
    let wanted = text.trim().trim_start_matches('.').to_lowercase();
    if wanted.is_empty() || wanted.len() > 60 {
        return Vec::new();
    }
    let mut ends: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (_, kind, pattern, _) in &types.patterns {
        ends.entry(kind.as_str()).or_default().extend(pattern.strip_prefix("*."));
    }
    let rank = |kind: &str, ends: &[&str]| {
        if ends.contains(&wanted.as_str()) {
            Some(0)
        } else if ends.iter().any(|end| end.starts_with(&wanted)) {
            Some(1)
        } else {
            // Reading the words of every type takes a moment, so it is done last.
            (kind.contains(&wanted) || words(kind).to_lowercase().contains(&wanted)).then_some(2)
        }
    };
    let mut found: Vec<(u8, &str)> = ends.iter().filter_map(|(kind, ends)| Some((rank(kind, ends)?, *kind))).collect();
    found.sort();
    found.into_iter().take(MOST).map(|(_, kind)| kind.to_owned()).collect()
}

/// Sets the app for a kind of Settings, or for one type.
pub fn set(what: &str, id: &str) -> Answer<Value> {
    let book = Book::open();
    let entry = book.entry(id).ok_or("This app is not installed")?;
    if what == TERMINAL {
        if !entry.is_terminal {
            return Err("This app is not a terminal".into());
        }
        return keep(&terminals_list(), &format!("{id}\n"));
    }
    let types: Vec<&str> = match KINDS.iter().find(|(kind, _)| *kind == what) {
        // An app for music may not know every format. The others stay with their app.
        Some((_, types)) => {
            let opens = |kind: &&str| book.apps(kind).iter().any(|other| other.id == id);
            let known: Vec<&str> = types.iter().copied().filter(opens).collect();
            if known.is_empty() { types.to_vec() } else { known }
        }
        None if book.types.knows(what) => vec![what],
        None => return Err("This type of file is not known".into()),
    };
    if !entry.takes {
        return Err("This app cannot open files".into());
    }
    let text = fs::read_to_string(own_list()).unwrap_or_default();
    let new: Vec<&str> = types.iter().copied().filter(|kind| !entry.types.iter().any(|own| own == kind)).collect();
    keep(&own_list(), &with_default(&text, &types, &new, id))
}

fn keep(file: &Path, text: &str) -> Answer<Value> {
    let _ = fs::create_dir_all(home().join(".config"));
    traces::replace(file, text).map(|()| Value::Null).map_err(|error| error.to_string())
}

/// The list with one app as the default of some types. Everything else in it stays. For types
/// that the app does not name itself, it is noted that it can open them.
fn with_default(text: &str, types: &[&str], new: &[&str], id: &str) -> String {
    let text = with_values(text, "[Default Applications]", types, |_| format!("{id};"));
    let list = List::read(&text);
    with_values(&text, "[Added Associations]", new, |kind| {
        let others = list.added.get(kind).cloned().unwrap_or_default();
        let others: String = others.iter().filter(|other| *other != id).map(|other| format!("{other};")).collect();
        format!("{id};{others}")
    })
}

fn with_values(text: &str, part: &str, types: &[&str], value: impl Fn(&str) -> String) -> String {
    if types.is_empty() {
        return text.to_owned();
    }
    let mut lines: Vec<String> = Vec::new();
    let mut is_inside = false;
    let mut done = false;
    let new: Vec<String> = types.iter().map(|kind| format!("{kind}={}", value(kind))).collect();
    for line in text.lines() {
        if line.trim_start().starts_with('[') {
            is_inside = line.trim() == part;
            lines.push(line.to_owned());
            if is_inside && !done {
                lines.extend(new.iter().cloned());
                done = true;
            }
        } else if !(is_inside && line.split_once('=').is_some_and(|(kind, _)| types.contains(&kind.trim()))) {
            lines.push(line.to_owned());
        }
    }
    if !done {
        if lines.last().is_some_and(|line| !line.is_empty()) {
            lines.push(String::new());
        }
        lines.push(part.to_owned());
        lines.extend(new);
    }
    lines.join("\n") + "\n"
}

/* ---------- Opening ---------- */

fn start_with(entry: &Entry, target: &str) -> Answer<Value> {
    // The shell opens its own windows itself.
    if let Some(own) = entry.by_shell() {
        return Ok(json!({ "own": own }));
    }
    crate::app_lock::may_start(&entry.app().unwrap_or_default())?;
    crate::family::may_start(&entry.app().unwrap_or_default())?;
    crate::other_apps::before(entry)?;
    // It fills in the line of the entry, also for apps that are started through D-Bus.
    start("gio", &["launch", &entry.file.to_string_lossy(), target])?;
    Ok(Value::Null)
}

/// Opens a file with its app, or with the one that was chosen. For an app of the shell the answer
/// says which.
pub fn open(path: &str, id: &str) -> Answer<Value> {
    let full = full_path(path)?;
    let book = Book::open();
    let entry = if id.is_empty() {
        let kind = type_of(&book.types, Path::new(&full));
        book.default(&kind).ok_or("No app here can open this file yet. Apps for it are available in the Store.")?
    } else {
        book.entry(id).filter(|entry| entry.takes).ok_or("This app is not installed")?
    };
    start_with(entry, &full)
}

/// Opens a page of the web in the browser that was chosen. Returns false when there is none.
pub fn open_page(url: &str) -> Answer<bool> {
    let book = Book::open();
    let Some(entry) = book.default(KINDS[0].1[0]).filter(|entry| entry.own.is_none()) else { return Ok(false) };
    start_with(entry, url).map(|_| true)
}

/// The terminal that was chosen, unless it is the one of the system.
pub fn terminal() -> Option<String> {
    let book = Book::open();
    book.terminal().filter(|entry| entry.id != terminal::ENTRY).map(|entry| entry.file.to_string_lossy().into_owned())
}

/// Starts the terminal that was chosen. Returns false for the one of the system.
pub fn open_terminal() -> Answer<bool> {
    let Some(entry) = terminal() else { return Ok(false) };
    start("gio", &["launch", &entry]).map(|()| true)
}

/// The app of the shell that knows a file, whatever the default is.
pub fn own_app(full: &Path) -> Option<String> {
    let book = Book::open();
    let kind = type_of(&book.types, full);
    book.apps(&kind).into_iter().find_map(|entry| entry.by_shell().map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATTERNS: &str = "# a comment\n50:application/x-compressed-tar:*.tar.gz\n50:application/gzip:*.gz\n50:audio/mpeg:*.mp3\n50:text/x-python:*.py\n50:text/x-c++src:*.C:cs\n50:text/x-csrc:*.c\n10:text/x-readme:readme*\n50:text/x-makefile:makefile\n50:text/plain:*.txt\n50:image/png:*.png\n";

    fn types() -> Types {
        let mut types = Types::default();
        types.add(PATTERNS, "audio/mp3 audio/mpeg\n", "text/x-python application/x-executable\ntext/x-python text/plain\napplication/x-compressed-tar application/gzip\n");
        types
    }

    fn entry(id: &str, types: &[&str]) -> Entry {
        Entry { id: format!("{id}.desktop"), name: id.into(), types: types.iter().map(|kind| (*kind).to_owned()).collect(), takes: true, ..Entry::default() }
    }

    fn book(lists: &[&str]) -> Book {
        let entries = vec![
            entry("any-text", &["text/plain"]), entry("python", &["text/x-python"]), entry("old-music", &["audio/mp3"]),
            entry("player", &["audio/mpeg", "video/mp4"]), entry("gzip", &["application/gzip"]),
        ];
        Book { types: types(), entries, lists: lists.iter().map(|text| List::read(text)).collect() }
    }

    fn ids(apps: &[&Entry]) -> Vec<String> {
        apps.iter().map(|app| app.name.clone()).collect()
    }

    #[test]
    fn a_name_tells_the_type() {
        let types = types();
        for (name, kind) in [
            ("a.mp3", "audio/mpeg"), ("A.MP3", "audio/mpeg"), ("x.tar.gz", "application/x-compressed-tar"), ("x.gz", "application/gzip"),
            ("a.C", "text/x-c++src"), ("a.c", "text/x-csrc"), ("README.first", "text/x-readme"), ("Makefile", "text/x-makefile"),
        ] {
            assert_eq!(types.of_name(name), Some(kind), "{name}");
        }
        assert_eq!(types.of_name("mp3"), None);
        assert_eq!(types.of_name(".mp3"), None);
    }

    #[test]
    fn a_type_has_the_names_of_its_kinds() {
        let types = types();
        assert_eq!(types.names_of(&["audio/mp3"]), ["*.mp3"], "another name of the type");
        assert_eq!(types.names_of(&["image/*", "application/gzip"]), ["*.tar.gz", "*.gz", "*.png"]);
        assert!(types.names_of(&["text/plain"]).contains(&"*.py".to_owned()));
        assert_eq!(types.names_of(&["image/png", "application/octet-stream"]), ["*"]);
        assert!(types.names_of(&["image/x-unknown"]).is_empty());
    }

    #[test]
    fn a_type_is_followed_up_to_plain_text() {
        let types = types();
        assert_eq!(types.line("text/x-python"), ["text/x-python", "application/x-executable", "text/plain"]);
        assert_eq!(types.line("text/x-readme"), ["text/x-readme", "text/plain"]);
        assert_eq!(types.line("audio/mpeg"), ["audio/mpeg", "audio/mp3"]);
        assert_eq!(types.line("audio/mp3"), ["audio/mp3", "audio/mpeg"]);
        assert_eq!(types.ends("application/x-compressed-tar"), ["tar.gz"]);
    }

    #[test]
    fn the_user_comes_before_the_system() {
        let system = "[Default Applications]\naudio/mpeg=missing.desktop;player.desktop;\ntext/plain=any-text.desktop\n";
        assert_eq!(book(&[system]).default("audio/mpeg").unwrap().name, "player");
        let user = "[Default Applications]\naudio/mpeg=old-music.desktop\n";
        assert_eq!(book(&[user, system]).default("audio/mpeg").unwrap().name, "old-music");
        // Without a choice the app that names the type itself comes first.
        assert_eq!(book(&[]).default("text/x-python").unwrap().name, "python");
        // As with GLib, a default for any text counts before an app without one.
        assert_eq!(book(&[system]).default("text/x-python").unwrap().name, "any-text");
        assert!(book(&[system]).default("image/png").is_none());
    }

    #[test]
    fn all_fitting_apps_are_offered_once() {
        assert_eq!(ids(&book(&[]).apps("text/x-python")), ["python", "any-text"]);
        assert_eq!(ids(&book(&[]).apps("audio/mpeg")), ["player", "old-music"]);
        assert_eq!(ids(&book(&[]).apps("application/x-compressed-tar")), ["gzip"]);
        let changed = "[Added Associations]\nimage/png=player.desktop;\n[Removed Associations]\naudio/mpeg=player.desktop;\n";
        assert_eq!(ids(&book(&[changed]).apps("image/png")), ["player"]);
        assert_eq!(ids(&book(&[changed]).apps("audio/mpeg")), ["old-music"]);
    }

    #[test]
    fn a_choice_leaves_the_rest_of_the_list_alone() {
        let old = "# mine\n[Added Associations]\nimage/png=x.desktop;\n\n[Default Applications]\ntext/plain=a.desktop\naudio/mpeg=b.desktop\n\n[Other]\ntext/plain=stays\n";
        let new = with_default(old, &["text/plain", "text/html"], &[], "c.desktop");
        let list = List::read(&new);
        assert_eq!(list.defaults["text/plain"], ["c.desktop"]);
        assert_eq!(list.defaults["text/html"], ["c.desktop"]);
        assert_eq!(list.defaults["audio/mpeg"], ["b.desktop"]);
        assert!(new.starts_with("# mine\n") && new.contains("[Other]\ntext/plain=stays\n"));
        assert_eq!(with_default(&new, &["text/plain", "text/html"], &[], "c.desktop"), new, "again changes nothing");

        let more = with_default(&new, &["image/png"], &["image/png"], "c.desktop");
        assert_eq!(List::read(&more).added["image/png"], ["c.desktop", "x.desktop"]);
        let first = with_default("", &["image/png"], &["image/png"], "c.desktop");
        assert_eq!(first, "[Default Applications]\nimage/png=c.desktop;\n\n[Added Associations]\nimage/png=c.desktop;\n");
    }

    #[test]
    fn types_are_found_by_end_name_and_words() {
        let words = |kind: &str| if kind == "audio/mpeg" { "MP3 audio".to_owned() } else { kind.to_owned() };
        let find = |text: &str| find(&types(), text, words);
        assert_eq!(find(".gz"), ["application/gzip"]);
        assert_eq!(find("PY"), ["text/x-python"]);
        assert_eq!(find("mp3 audio"), ["audio/mpeg"]);
        assert_eq!(find("t")[..2], ["application/x-compressed-tar", "text/plain"]);
        assert!(find("").is_empty() && find("nothing like it").is_empty());
    }

    #[test]
    fn every_kind_has_types_of_its_own() {
        let mut seen = HashSet::new();
        for kind in KINDS.iter().flat_map(|(_, types)| *types) {
            assert!(seen.insert(kind), "{kind} is there twice");
            assert!(kind.split('/').count() == 2 && !kind.contains([' ', ';', '=']), "{kind}");
        }
        assert_eq!(comment("<x>\n<comment>A &amp; B</comment><comment xml:lang=\"ar\">x</comment>"), Some("A & B".into()));
    }

    /// The list that the image brings. It must name our apps by the entries that are really there.
    #[test]
    fn the_list_of_the_system_is_sound() {
        let list = List::read(include_str!("../../image/config/includes.chroot/usr/share/applications/mimeapps.list"));
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../image/config/includes.chroot/usr/share/applications");
        let own = entries::all_in(&[folder]);
        for (kind, types) in KINDS {
            assert!(list.defaults.contains_key(types[0]), "{kind} has no default");
        }
        for entry in &own {
            for kind in &entry.types {
                assert!(list.defaults.get(kind).is_some_and(|ids| ids.contains(&entry.id)), "{} for {kind} is not in the list", entry.id);
            }
            // The Terminal opens no files.
            assert!(entry.own.is_some() && (entry.takes || entry.types.is_empty()), "{}", entry.id);
        }
        assert!(own.len() >= 6);
    }
}
