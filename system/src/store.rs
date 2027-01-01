//! What the Store needs to know around an install: what an app and its parts take, how much room
//! there is, what each installed app takes, and which have a new version. Also the catalogue of
//! the uos Store, and the apps in it that are a file of a release.

use crate::apps::{self, Work};
use crate::files::home;
use crate::owner;
use crate::packages;
use crate::run::{run, Answer};
use crate::{traces, web_apps, wine};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

/// Flatpak keeps 500 MB of a disk free by itself. A system that runs from memory has little more
/// than that in all, so there it is less.
const KEPT_FREE: u64 = 500_000_000;
const KEPT_FREE_IN_MEMORY: u64 = 200_000_000;
/// Translations in one or two languages, of a runtime and its app.
const WORDS: u64 = 20_000_000;

const CATALOGUE: &str = "https://raw.githubusercontent.com/mostafa-abd/universal-os/main/stores";
const LISTS: [&str; 2] = ["uos/index.json", "tested.json"];
const SHIPPED: &str = "/usr/share/universal-os/stores";
/// New apps have nothing to do with an update of the system, so they are looked for often.
const HOUR: Duration = Duration::from_secs(60 * 60);

/* ---------- Room ---------- */

fn kept_free() -> u64 {
    if owner::is_installed() { KEPT_FREE } else { KEPT_FREE_IN_MEMORY }
}

/// What apps can really use, in bytes.
fn room() -> u64 {
    apps::room().saturating_sub(kept_free())
}

/// Puts one line into the first part of the settings of Flatpak, which has no command for it.
fn with_kept_free(config: &str, bytes: u64) -> Option<String> {
    let line = format!("min-free-space-size={}MB", bytes / 1_000_000);
    if config.lines().any(|other| other.trim() == line) {
        return None;
    }
    let rest: Vec<&str> = config.lines().filter(|other| !other.trim_start().starts_with("min-free-space-")).collect();
    let at = rest.iter().position(|other| other.trim() == "[core]")?;
    let (before, after) = rest.split_at(at + 1);
    Some(format!("{}\n{line}\n{}\n", before.join("\n"), after.join("\n")))
}

/// "de_AT.UTF-8" is German. "C.UTF-8" is no language.
fn language(lang: &str) -> Option<&str> {
    let word = lang.split(['_', '.', '@']).next()?;
    (word.len() >= 2 && word.len() <= 3 && word.bytes().all(|letter| letter.is_ascii_lowercase())).then_some(word)
}

/// Flatpak brings the translations and dictionaries of these languages with the next update.
pub fn set_languages(languages: Vec<String>) {
    let mut all = languages;
    all.sort_unstable();
    all.dedup();
    let _ = run("flatpak", &["config", "--user", "--set", "languages", &all.join(";")], 20);
}

/// The same for the languages of the keyboards, so that apps can check their spelling.
pub fn add_languages(languages: Vec<String>) {
    let Ok(now) = run("flatpak", &["config", "--user", "--get", "languages"], 20) else { return };
    let there: Vec<String> = now.trim().split(';').filter(|one| language(one) == Some(*one)).map(str::to_owned).collect();
    if !there.is_empty() && languages.iter().any(|one| !there.contains(one)) {
        set_languages([there, languages].concat());
    }
}

/// Without this, Flatpak brings the translations of every runtime in all languages of the world,
/// which are as big as the runtime itself.
pub fn prepare() {
    if run("flatpak", &["config", "--user", "--get", "languages"], 20).is_ok_and(|now| now.contains("unset")) {
        let lang = std::env::var("LANG").unwrap_or_default();
        let wanted = match language(&lang) {
            Some(other) if other != "en" => format!("en;{other}"),
            _ => "en".into(),
        };
        let _ = run("flatpak", &["config", "--user", "--set", "languages", &wanted], 20);
    }
    let file = traces::flatpaks().join("repo/config");
    if let Some(new) = fs::read_to_string(&file).ok().and_then(|config| with_kept_free(&config, kept_free())) {
        let _ = traces::replace(&file, &new);
    }
}

/* ---------- What an app needs ---------- */

/// "373.7 MB", as Flatpak writes it, with a space that does not break.
fn bytes_in(text: &str) -> Option<u64> {
    let mut parts = text.split(|letter: char| letter.is_whitespace()).filter(|part| !part.is_empty());
    let number: f64 = parts.next()?.parse().ok()?;
    let unit = match parts.next()? {
        "bytes" | "byte" | "B" => 1.0,
        "kB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        _ => return None,
    };
    Some((number * unit) as u64)
}

/// "Installed: 149.8 MB" in what `flatpak remote-info` says.
fn value_in<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines().find_map(|line| line.trim_start().strip_prefix(key)?.strip_prefix(':')).map(str::trim)
}

/// What each part at Flathub downloads and takes: "runtime/org.kde.Platform/x86_64/6.11".
type Sizes = HashMap<String, (u64, u64)>;

fn sizes_in(list: &str) -> Sizes {
    let row = |line: &str| {
        let mut parts = line.split('\t');
        Some((parts.next()?.trim().to_owned(), (bytes_in(parts.next()?)?, bytes_in(parts.next()?)?)))
    };
    let mut all: Sizes = list.lines().filter_map(row).collect();
    // The second driver is nearly the same as the first, and equal files are there only once.
    for (name, (_, disk)) in &mut all {
        if name.contains(".GL.default/") && name.ends_with("extra") {
            *disk /= 5;
        }
    }
    all
}

/// The parts that come together with an app or a runtime, by its description. Those that depend
/// on more than the graphics card are small, and left out.
fn extensions(metadata: &str, branch: &str, known: &Sizes) -> Vec<String> {
    let mut found = Vec::new();
    for group in metadata.split("\n[").skip(1) {
        let Some(name) = group.strip_prefix("Extension ").and_then(|rest| rest.split(']').next()) else { continue };
        let value = |key: &str| group.lines().find_map(|line| line.strip_prefix(key)?.strip_prefix('=')).map(str::trim);
        let is_wanted = match value("download-if") {
            Some(when) => when == "active-gl-driver",
            None => value("no-autodownload") != Some("true"),
        };
        if !is_wanted || name.ends_with(".Locale") {
            continue;
        }
        let versions = value("versions").or_else(|| value("version")).unwrap_or(branch);
        for version in versions.split(';').filter(|version| !version.is_empty()) {
            // The driver for every card is called "default".
            let names = [format!("runtime/{name}/x86_64/{version}"), format!("runtime/{name}.default/x86_64/{version}")];
            found.extend(names.into_iter().find(|name| known.contains_key(name)));
        }
    }
    found.sort();
    found.dedup();
    found
}

fn is_there(reference: &str) -> bool {
    traces::flatpaks().join(reference).join("active").exists()
}

/// What an app of Flathub downloads and takes together with the parts that are not here yet, and
/// how much room there is for it.
pub fn plan(id: &str) -> Answer<Value> {
    let id = apps::good_id(id)?;
    apps::add_flathub()?;
    let about = apps::flatpak(&["remote-info", "--user", "flathub", id], 60)?;
    let own = |key: &str| value_in(&about, key).and_then(bytes_in).unwrap_or(0);
    let app = value_in(&about, "Ref").unwrap_or_default().to_owned();
    let mut needed = Vec::new();
    if let Some(runtime) = value_in(&about, "Runtime").filter(|name| name.split('/').count() == 3) {
        let list = apps::flatpak(&["remote-ls", "--user", "flathub", "--all", "--columns=ref,download-size,installed-size"], 60)?;
        let known = sizes_in(&list);
        let describe = |reference: &str| {
            apps::flatpak(&["remote-info", "--user", "--show-metadata", "flathub", reference], 60).unwrap_or_default()
        };
        let branch = |reference: &str| reference.rsplit('/').next().unwrap_or_default().to_owned();
        let runtime = format!("runtime/{runtime}");
        let mut parts = extensions(&describe(&app), &branch(&app), &known);
        if !is_there(&runtime) {
            parts.extend(extensions(&describe(&runtime), &branch(&runtime), &known));
            parts.push(runtime);
        }
        parts.sort();
        parts.dedup();
        needed = parts.into_iter().filter(|part| !is_there(part)).filter_map(|part| Some((known.get(&part).copied()?, part))).collect();
    }
    let sum = |of: fn(&(u64, u64)) -> u64| needed.iter().map(|(sizes, _)| of(sizes)).sum::<u64>();
    let words = if needed.is_empty() { 0 } else { WORDS };
    let (download, disk) = (own("Download") + sum(|sizes| sizes.0), own("Installed") + sum(|sizes| sizes.1) + words);
    Ok(json!({
        "download": download, "disk": disk, "app": own("Installed"), "room": room(), "fits": disk <= room(),
        "live": !owner::is_installed(), "parts": needed.iter().map(|(_, name)| name).collect::<Vec<_>>(),
    }))
}

/// How much room there is for something else than an app of Flathub, such as Wine.
pub fn free() -> Answer<Value> {
    Ok(json!({ "room": room(), "live": !owner::is_installed() }))
}

/* ---------- What is installed ---------- */

/// Rows of `flatpak list` and `flatpak remote-ls`, which stand between tabs.
fn rows(text: &str) -> Vec<Vec<String>> {
    let clean = |cell: &str| cell.trim().to_owned();
    text.lines().filter(|line| !line.trim().is_empty()).map(|line| line.split('\t').map(clean).collect()).collect()
}

/// Version and size of everything that is installed: { linux: { "org.a.B": { version, size } },
/// windows: { "win-npp": { version, size, from } }, web: { "web-x": { size } } }, and what came as a
/// package for Debian, see packages.rs.
pub fn details(web: &Value) -> Answer<Value> {
    let list = apps::flatpak(&["list", "--user", "--app", "--columns=application,version,size"], 30)?;
    let mut linux = serde_json::Map::new();
    for row in rows(&list) {
        let [id, version, size] = row.as_slice() else { continue };
        linux.insert(id.clone(), json!({ "version": version, "size": bytes_in(size) }));
    }
    let ids = web.as_array().into_iter().flatten().filter_map(Value::as_str).take(200);
    let web = ids.filter_map(|id| Some((id.to_owned(), json!({ "size": web_apps::weigh(id).ok()?["data"] }))));
    Ok(json!({ "linux": linux, "windows": wine::details(), "web": web.collect::<serde_json::Map<_, _>>(), "packages": packages::details() }))
}

/// Linux apps and parts with a new version: [{ id, version, download }]. Asks Flathub.
pub fn news() -> Answer<Value> {
    if !traces::flatpaks().join("repo/config").exists() {
        return Ok(json!([]));
    }
    let columns = "--columns=application,version,download-size,ref";
    let list = apps::flatpak(&["remote-ls", "--user", "--updates", "--all", columns], 90)?;
    let row = |row: Vec<String>| {
        let [id, version, download, reference] = row.as_slice() else { return None };
        let is_app = reference.starts_with("app/");
        (!id.ends_with(".Locale")).then(|| json!({ "id": id, "version": version, "download": bytes_in(download), "app": is_app }))
    };
    Ok(rows(&list).into_iter().filter_map(row).collect())
}

/* ---------- The uos Store ---------- */

fn cache() -> PathBuf {
    home().join(".cache/universal-os/stores")
}

fn is_new(file: &Path) -> bool {
    let time = file.metadata().and_then(|about| about.modified()).ok();
    // A time in the future comes from a clock that was wrong.
    time.and_then(|time| SystemTime::now().duration_since(time).ok()).is_some_and(|age| age < HOUR)
}

fn read_list(name: &str) -> Value {
    let read = |file: PathBuf| serde_json::from_str(&fs::read_to_string(file).ok()?).ok();
    read(cache().join(name)).or_else(|| read(Path::new(SHIPPED).join(name))).unwrap_or(Value::Null)
}

/// Loads both lists again when they are older than an hour. A failure leaves the last good ones.
fn refresh() {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    for name in LISTS {
        let file = cache().join(name);
        if is_new(&file) {
            continue;
        }
        let url = format!("{CATALOGUE}/{name}");
        let args = ["--fail", "--silent", "--compressed", "--proto", "=https", "--max-filesize", "2000000", "--max-time", "15", &url];
        let Ok(text) = run("curl", &args, 20) else { continue };
        let is_good = serde_json::from_str::<Value>(&text).is_ok_and(|list| list["version"] == 1);
        if is_good {
            let _ = file.parent().map(fs::create_dir_all);
            let _ = traces::replace(&file, &text);
        }
    }
}

/// The catalogue of the uos Store, and what the tests of apps came to. With `fresh` it asks for
/// the newest ones, and without it takes what is here. The page checks each entry again.
pub fn catalogue(fresh: bool) -> Answer<Value> {
    if fresh {
        refresh();
    }
    Ok(json!({ "index": read_list(LISTS[0]), "tested": read_list(LISTS[1]) }))
}

/// A file of a release, exactly as the catalogue describes it.
#[derive(Debug, PartialEq)]
struct Bundle {
    app: String,
    version: String,
    url: String,
    sha256: String,
    size: u64,
    installed: u64,
}

impl Bundle {
    /// The page checks the catalogue too, but what is loaded and unpacked is decided here.
    fn read(from: &Value) -> Option<Self> {
        let text = |key: &str| from[key].as_str().map(str::to_owned);
        let bundle = Bundle {
            app: text("app")?,
            version: text("version")?,
            url: text("url")?,
            sha256: text("sha256")?,
            size: from["size"].as_u64()?,
            installed: from["installed"].as_u64()?,
        };
        let place = bundle.url.strip_prefix("https://github.com/")?;
        let parts: Vec<&str> = place.split('/').collect();
        let good = |part: &&str| !part.is_empty() && !part.starts_with('.') && part.bytes().all(|letter| letter.is_ascii_alphanumeric() || b"._+-".contains(&letter));
        let is_release = parts.len() == 6 && parts.iter().all(good) && parts[2..4] == ["releases", "download"];
        let is_hash = bundle.sha256.len() == 64 && bundle.sha256.bytes().all(|letter| letter.is_ascii_digit() || (b'a'..=b'f').contains(&letter));
        let is_fine = from["type"] == "bundle"
            && apps::good_id(&bundle.app).is_ok()
            && is_release
            && place.ends_with(".flatpak")
            && is_hash
            && bundle.version.len() <= 40
            && (1000..=2_000_000_000).contains(&bundle.size);
        is_fine.then_some(bundle)
    }

    fn find(id: &str) -> Answer<Self> {
        let index = read_list(LISTS[0]);
        let app = index["apps"].as_array().and_then(|apps| apps.iter().find(|app| app["id"] == id));
        app.and_then(|app| Bundle::read(&app["from"])).ok_or_else(|| "u store no longer has this app".into())
    }

    /// Loads the file, and fails when it is not exactly the one in the catalogue.
    fn load(&self, file: &Path, mut on_progress: impl FnMut(u32)) -> Answer<()> {
        let most = self.size.to_string();
        let to = file.to_str().ok_or("This name cannot be used")?;
        let args = ["--fail", "--silent", "--location", "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "4", "--max-filesize", &most];
        let mut child = Command::new("curl")
            .args(args)
            .args(["--speed-time", "60", "--speed-limit", "1000", "--output", to, "--", &self.url])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("curl did not start: {error}"))?;
        let status = loop {
            if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
                break status;
            }
            let done = file.metadata().map_or(0, |about| about.len());
            if done > self.size {
                let _ = child.kill();
            }
            on_progress((done * 100 / self.size).min(100) as u32);
            std::thread::sleep(Duration::from_millis(400));
        };
        if !status.success() {
            return Err("The app could not be downloaded. Check the internet connection and try again".into());
        }
        let sum = run("sha256sum", &["--", to], 120)?;
        let is_same = file.metadata().is_ok_and(|about| about.len() == self.size);
        if !is_same || sum.split_whitespace().next() != Some(&self.sha256) {
            return Err("The downloaded file is not the file that u store lists, so it was not installed".into());
        }
        Ok(())
    }

    /// Which file is installed, to see later whether the catalogue has another one.
    fn note(&self) -> PathBuf {
        home().join(".local/share/universal-os/store").join(&self.app)
    }
}

/// Installs an app of the uos Store that is a file of a release. The page only gives its name.
pub fn install_bundle(id: &str, mut tell: impl FnMut(Value)) -> Answer<Value> {
    let bundle = Bundle::find(id)?;
    let _work = Work::begin(&bundle.app)?;
    let _parts = apps::PARTS.read();
    apps::add_flathub()?;
    if room() < bundle.size + bundle.installed {
        return Err("There is not enough free space".into());
    }
    let folder = cache().join("files");
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let file = folder.join(format!("{}.flatpak", bundle.app));
    let mut show = |percent: u32| tell(json!({ "id": bundle.app, "percent": percent }));
    let done = bundle.load(&file, |percent| show(percent / 2)).and_then(|()| {
        let path = file.to_str().ok_or("This name cannot be used")?;
        // The name of the file holds nothing that a shell would notice: it was checked above.
        apps::follow(&["install", "--user", "--assumeyes", "--bundle", "--or-update", &quoted(path)], |step, all, percent| {
            show(50 + ((step - 1) * 100 + percent) / all.max(1) / 2);
        })
    });
    let _ = fs::remove_file(&file);
    done?;
    let note = bundle.note();
    let _ = note.parent().map(fs::create_dir_all);
    let _ = fs::write(note, format!("{} {}", bundle.sha256, bundle.version));
    Ok(Value::Null)
}

/// The folder of the user can have any name.
fn quoted(path: &str) -> String {
    format!("'{}'", path.replace('\'', "'\\''"))
}

/// Which files of releases are installed: { "com.example.App": { sha256, version } }.
pub fn bundles() -> Answer<Value> {
    let mut all = serde_json::Map::new();
    for entry in fs::read_dir(home().join(".local/share/universal-os/store")).into_iter().flatten().flatten() {
        let (Ok(id), Ok(text)) = (entry.file_name().into_string(), fs::read_to_string(entry.path())) else { continue };
        let Some((sha256, version)) = text.trim().split_once(' ') else { continue };
        if traces::flatpaks().join("app").join(&id).exists() {
            all.insert(id, json!({ "sha256": sha256, "version": version }));
        } else {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(all.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_are_read() {
        assert_eq!(bytes_in("373.7\u{a0}MB"), Some(373_700_000));
        assert_eq!(bytes_in("1.1\u{a0}GB"), Some(1_100_000_000));
        assert_eq!(bytes_in(" 701.4 kB "), Some(701_400));
        assert_eq!(bytes_in("?"), None);
        let about = "        ID: org.videolan.VLC\n  Download: 58.1\u{a0}MB\n Installed: 149.8\u{a0}MB\n   Runtime: org.kde.Platform/x86_64/5.15-25.08\n";
        assert_eq!(value_in(about, "Installed").and_then(bytes_in), Some(149_800_000));
        assert_eq!(value_in(about, "Runtime"), Some("org.kde.Platform/x86_64/5.15-25.08"));
    }

    #[test]
    fn the_parts_of_a_runtime_are_found() {
        let known = sizes_in(
            "runtime/org.freedesktop.Platform.GL.default/x86_64/25.08\t147.8\u{a0}MB\t462.0\u{a0}MB\n\
             runtime/org.freedesktop.Platform.GL.default/x86_64/25.08-extra\t147.9\u{a0}MB\t462.1\u{a0}MB\n\
             runtime/org.freedesktop.Platform.codecs-extra/x86_64/25.08-extra\t14.8\u{a0}MB\t43.7\u{a0}MB\n\
             runtime/org.gtk.Gtk3theme.Breeze/x86_64/3.22\t0.1\u{a0}MB\t0.2\u{a0}MB\n",
        );
        assert_eq!(known.len(), 4);
        assert_eq!(known["runtime/org.freedesktop.Platform.GL.default/x86_64/25.08-extra"].1, 92_420_000);
        let metadata = "[Runtime]\nname=org.kde.Platform\n\n[Extension org.freedesktop.Platform.GL]\nversions=25.08;25.08-extra;1.4\n\
            no-autodownload=true\ndownload-if=active-gl-driver\nsubdirectories=true\n\n[Extension org.freedesktop.Platform.codecs-extra]\nversion=25.08-extra\n\n\
            [Extension org.gtk.Gtk3theme]\nversion=3.22\ndownload-if=active-gtk-theme\n\n[Extension org.kde.Platform.Locale]\nautodelete=true\n\n\
            [Extension org.x.Big]\nno-autodownload=true\nversion=1\n";
        assert_eq!(
            extensions(metadata, "5.15-25.08", &known),
            [
                "runtime/org.freedesktop.Platform.GL.default/x86_64/25.08",
                "runtime/org.freedesktop.Platform.GL.default/x86_64/25.08-extra",
                "runtime/org.freedesktop.Platform.codecs-extra/x86_64/25.08-extra",
            ]
        );
    }

    #[test]
    fn flatpak_keeps_less_free_in_memory() {
        let config = "[core]\nrepo_version=1\nmode=bare-user-only\nmin-free-space-size=500MB\n\n[remote \"flathub\"]\nurl=https://dl.flathub.org/repo/\n";
        let new = with_kept_free(config, KEPT_FREE_IN_MEMORY).unwrap();
        assert!(new.starts_with("[core]\nmin-free-space-size=200MB\nrepo_version=1\n"), "{new}");
        assert!(new.contains("[remote \"flathub\"]\nurl=") && !new.contains("500MB"));
        assert_eq!(with_kept_free(&new, KEPT_FREE_IN_MEMORY), None);
        assert_eq!(with_kept_free("", KEPT_FREE), None);
        assert_eq!((language("de_AT.UTF-8"), language("C.UTF-8"), language("")), (Some("de"), None, None));
    }

    #[test]
    fn rows_stand_between_tabs() {
        assert_eq!(rows("org.a.B\t1.2\t3 MB\n\norg.c.D\t\t1 GB\n"), [vec!["org.a.B", "1.2", "3 MB"], vec!["org.c.D", "", "1 GB"]]);
    }

    #[test]
    fn only_checked_files_of_releases_are_loaded() {
        let good = json!({
            "type": "bundle", "app": "com.example.App", "version": "1.0", "size": 5000, "installed": 9000, "sha256": "a".repeat(64),
            "url": "https://github.com/somebody/app/releases/download/v1.0/app.x86_64.flatpak", "runtime": "org.a.B/x86_64/1",
        });
        assert_eq!(Bundle::read(&good).unwrap().size, 5000);
        for (key, value) in [
            ("type", json!("flathub")),
            ("app", json!("--help")),
            ("sha256", json!("A".repeat(64))),
            ("sha256", json!("abc")),
            ("size", json!(9_000_000_000_u64)),
            ("url", json!("https://example.com/a/releases/download/v1/app.flatpak")),
            ("url", json!("https://github.com/a/b/releases/download/../app.flatpak")),
            ("url", json!("https://github.com/a/b/archive/v1/x/app.flatpak")),
            ("url", json!("https://github.com/a/b/releases/download/v1/app.sh")),
            ("url", json!("https://github.com/a/b/releases/download/v1/a b.flatpak")),
        ] {
            let mut bad = good.clone();
            bad[key] = value;
            assert_eq!(Bundle::read(&bad), None, "{key}");
        }
        assert_eq!(quoted("/home/o'x/a.flatpak"), "'/home/o'\\''x/a.flatpak'");
    }
}
