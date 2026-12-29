//! What the menu of an app's icon has more than the usual rows: the files that the app opened last,
//! and what its own entry offers, such as "New Window". Nothing is read before the menu opens.

use crate::app_lock;
use crate::defaults;
use crate::engine;
use crate::entries::{self, Entry};
use crate::files;
use crate::history;
use crate::office;
use crate::run::{start, Answer};
use crate::vault;
use serde_json::{json, Value};
use std::path::Path;

const MOST: usize = 6;
const MOST_ACTIONS: usize = 8;
/// All programs of Office are one app in the shell.
const OFFICE: &str = "office";

/// { files, actions } for an app by its name in the shell. `language` is that of the page.
pub fn read(id: &str, language: &str) -> Answer<Value> {
    if !entries::good_app(id) {
        return Err("Unknown request".into());
    }
    if app_lock::may_start(id).is_err() {
        return Ok(json!({ "files": [], "actions": [] }));
    }
    let entries = entries::all();
    let actions = entry_of(&entries, id).map(|(_, all)| all).unwrap_or_default();
    let actions: Vec<Value> = actions.into_iter().map(|one| json!({ "id": one.id, "name": one.name_in(language) })).collect();
    Ok(json!({ "files": recent(id), "actions": actions }))
}

/* ---------- Files ---------- */

/// Not in a folder with a password, also while it is open, and not in one that is hidden.
fn may_show(path: &str) -> bool {
    !path.split('/').any(|part| part.starts_with('.')) && files::existing(path).is_ok_and(|full| full.is_file() && vault::around(&full).is_none())
}

fn row(path: &str, with: &str) -> Value {
    json!({ "path": path, "name": path.rsplit('/').next(), "with": with })
}

fn recent(id: &str) -> Vec<Value> {
    let opened = history::list().ok().and_then(|list| list.as_array().cloned()).unwrap_or_default();
    let opened: Vec<(String, u64)> = opened.iter().filter_map(|one| Some((one[0].as_str()?.to_owned(), one[1].as_u64()?))).collect();
    if id == OFFICE {
        let documents = office::recent().ok().and_then(|list| list.as_array().cloned()).unwrap_or_default();
        let documents = documents.iter().filter_map(|one| Some((one["path"].as_str()?.to_owned(), one["modified"].as_u64()?)));
        let all = newest(opened.into_iter().chain(documents).collect());
        let with = |path: String| Some(row(&path, office::app_for(Path::new(&path))?));
        return all.into_iter().filter_map(|path| may_show(&path).then(|| with(path)).flatten()).take(MOST).collect();
    }
    let paths = opened.into_iter().map(|(path, _)| path);
    defaults::opened_by(id, paths).filter(|(path, _)| may_show(path)).map(|(path, entry)| row(&path, &entry)).take(MOST).collect()
}

/// Each path once, the last used first.
fn newest(mut all: Vec<(String, u64)>) -> Vec<String> {
    all.sort_by_key(|(_, time)| std::cmp::Reverse(*time));
    let mut seen = std::collections::HashSet::new();
    all.into_iter().filter_map(|(path, _)| seen.insert(path.clone()).then_some(path)).collect()
}

/* ---------- Actions ---------- */

#[derive(Debug, PartialEq)]
struct Action {
    id: String,
    /// By language. The first one is for every other language.
    names: Vec<(String, String)>,
    line: Vec<String>,
}

impl Action {
    fn name_in(&self, language: &str) -> &str {
        let own = self.names.iter().find(|(name, _)| !language.is_empty() && name == language);
        own.or(self.names.first()).map_or("", |(_, name)| name)
    }
}

/// The actions of an entry, in its own order.
fn actions(text: &str) -> Vec<Action> {
    let parts: Vec<(&str, &str)> = text.split("\n[").filter_map(|part| part.trim_start_matches('[').split_once(']')).collect();
    let part = |name: &str| parts.iter().find(|(own, _)| *own == name).map(|(_, lines)| *lines);
    let values = |lines: &str| -> Vec<(String, String)> {
        let pair = |line: &str| line.trim().split_once('=').map(|(key, value)| (key.trim().to_owned(), value.trim().to_owned()));
        lines.lines().filter(|line| !line.starts_with('#')).filter_map(pair).collect()
    };
    let main = part("Desktop Entry").map(values).unwrap_or_default();
    let list = main.iter().find(|(key, _)| key == "Actions").map_or("", |(_, list)| list);
    let read = |id: &str| {
        let is_good = !id.is_empty() && id.len() <= 80 && id.bytes().all(|letter| letter.is_ascii_alphanumeric() || b"-_.".contains(&letter));
        let own = values(part(&format!("Desktop Action {id}")).filter(|_| is_good)?);
        let value = |key: &str| own.iter().find(|(name, _)| name == key).map(|(_, value)| value.as_str());
        if value("NoDisplay") == Some("true") {
            return None;
        }
        let in_language = own.iter().filter_map(|(key, value)| Some((key.strip_prefix("Name[")?.strip_suffix(']')?.to_owned(), value.clone())));
        let names = std::iter::once((String::new(), value("Name").filter(|name| !name.is_empty())?.to_owned())).chain(in_language).collect();
        Some(Action { id: id.into(), names, line: words(value("Exec")?)? })
    };
    list.split(';').map(str::trim).filter_map(read).take(MOST_ACTIONS).collect()
}

/// The program and its arguments, as the standard for entries has them. No shell reads them, and as
/// there is no file, the places for files stay empty.
fn words(line: &str) -> Option<Vec<String>> {
    let mut words: Vec<String> = Vec::new();
    let mut word: Option<String> = None;
    let mut quoted = false;
    let mut letters = line.chars();
    while let Some(letter) = letters.next() {
        match letter {
            '"' => {
                quoted = !quoted;
                word.get_or_insert_default();
            }
            '\\' if quoted => word.get_or_insert_default().push(letters.next()?),
            ' ' | '\t' if !quoted => words.extend(word.take()),
            '%' => match letters.next()? {
                '%' => word.get_or_insert_default().push('%'),
                _ => continue,
            },
            _ => word.get_or_insert_default().push(letter),
        }
    }
    words.extend(word);
    let is_program = words.first().is_some_and(|program| !program.is_empty() && !program.starts_with('-'));
    (!quoted && is_program).then_some(words)
}

/// The entry of an app that offers something, with what it offers.
fn entry_of<'a>(entries: &'a [Entry], id: &str) -> Option<(&'a Entry, Vec<Action>)> {
    let own = entries.iter().filter(|entry| !entry.by_bridge && entry.app().as_deref() == Some(id));
    own.map(|entry| (entry, entries::text_of(&entry.file).map(|text| actions(&text)).unwrap_or_default())).find(|(_, all)| !all.is_empty())
}

pub fn act(id: &str, action: &str) -> Answer<Value> {
    if action.contains("private") {
        crate::window_pictures::private_next();
    }
    match (id, action) {
        // These start in their own way here, see engine.rs and apps.rs.
        ("browser", "new-window") => start(engine::START, &["--new-window"])?,
        ("browser", "new-private-window") => start(engine::START, &["--incognito"])?,
        ("terminal", "new-window") => return crate::apps::launch("terminal"),
        _ => {
            let entries = entries::all();
            let (entry, all) = entry_of(&entries, id).ok_or("This app is not installed")?;
            crate::other_apps::before(entry)?;
            let one = all.into_iter().find(|one| one.id == action).ok_or("The app no longer offers this")?;
            let args: Vec<&str> = one.line[1..].iter().map(String::as_str).collect();
            crate::run::start_with(&one.line[0], &args, &crate::other_apps::words_of(entry))?;
        }
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIMP: &str = "[Desktop Entry]\nType=Application\nName=GIMP\nActions=new;gone;quiet;../x;private;\nExec=x\n\n[Desktop Action private]\nName=Private\nExec=/usr/bin/flatpak run --command=\"my gimp\" org.gimp.GIMP --private \"a \\\"b\\\"\" @@u %U @@\n\n[Desktop Action quiet]\nName=Quiet\nNoDisplay=true\nExec=x\n\n[Desktop Action new]\nName=New Window\nName[ar]=نافذة جديدة\nExec=gimp --title=100%% %f\n";

    #[test]
    fn the_actions_of_an_entry_are_read() {
        let all = actions(GIMP);
        assert_eq!(all.iter().map(|one| one.id.as_str()).collect::<Vec<_>>(), ["new", "private"]);
        assert_eq!((all[0].name_in("ar"), all[0].name_in("de"), all[0].name_in("")), ("نافذة جديدة", "New Window", "New Window"));
        assert_eq!(all[0].line, ["gimp", "--title=100%"]);
        assert_eq!(all[1].line, ["/usr/bin/flatpak", "run", "--command=my gimp", "org.gimp.GIMP", "--private", "a \"b\"", "@@u", "@@"]);
        assert!(actions("[Desktop Entry]\nName=x\n").is_empty());
    }

    #[test]
    fn a_line_that_is_not_whole_starts_nothing() {
        for line in ["", "\"gimp", "--help", "%U", "\"\" x", "gimp \"a\\"] {
            assert_eq!(words(line), None, "{line}");
        }
        // A shell would do something with this. Here they are only words.
        assert_eq!(words("gimp ; rm $HOME").unwrap(), ["gimp", ";", "rm", "$HOME"]);
    }

    #[test]
    fn each_file_is_there_once() {
        let all = [("a", 1), ("b", 5), ("a", 9), ("c", 3)].map(|(path, time)| (path.to_owned(), time));
        assert_eq!(newest(all.to_vec()), ["a", "b", "c"]);
    }
}
