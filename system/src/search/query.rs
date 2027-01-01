//! What is looked for. The page sends it, and everything in it is checked here.

use super::fold::Fold;
use super::words;
use crate::files;
use crate::run::Answer;
use crate::tags;
use serde_json::Value;
use std::fs::Metadata;
use std::path::Path;
use std::time::UNIX_EPOCH;

const MOST_WORDS: usize = 12;
const LONGEST_WORD: usize = 200;

#[derive(Default)]
pub struct Query {
    /// All of them have to be there. Of an entry with several words, one is enough.
    words: Vec<Vec<String>>,
    not: Vec<String>,
    ends: Vec<String>,
    kind: String,
    /// All of them have to be at the file, by their ids.
    tags: Vec<String>,
    since: Option<f64>,
    until: Option<f64>,
    from: Option<f64>,
    to: Option<f64>,
    pub hidden: bool,
    names: bool,
    content: bool,
}

/// What a name alone says.
#[derive(Debug, PartialEq)]
pub enum Verdict {
    No,
    /// The name has all the words.
    Name,
    /// The words can still be inside the file.
    Maybe,
}

fn list(value: &Value, fold: &Fold) -> Vec<String> {
    let words = value.as_array().into_iter().flatten().filter_map(Value::as_str);
    let words = words.filter(|word| word.len() <= LONGEST_WORD).map(|word| fold.text(word));
    words.filter(|word| !word.is_empty()).take(MOST_WORDS).collect()
}

fn has_all(words: &[Vec<String>], is_there: impl Fn(&str) -> bool) -> bool {
    words.iter().all(|either| either.iter().any(|word| is_there(word)))
}

impl Query {
    pub fn read(spec: &Value, fold: &Fold) -> Answer<Self> {
        let word = |key: &str| spec[key].as_str().unwrap_or_default().chars().take(20).collect::<String>();
        let either = |one: &Value| if one.is_array() { list(one, fold) } else { list(&Value::Array(vec![one.clone()]), fold) };
        let words = spec["words"].as_array().into_iter().flatten().map(either).filter(|either| !either.is_empty());
        let query = Query {
            words: words.take(MOST_WORDS).collect(),
            not: list(&spec["not"], fold),
            ends: list(&spec["ends"], fold),
            kind: word("kind"),
            tags: spec["tags"].as_array().into_iter().flatten().filter_map(Value::as_str).take(MOST_WORDS).map(str::to_owned).collect(),
            since: spec["since"].as_f64(),
            until: spec["until"].as_f64(),
            from: spec["from"].as_f64(),
            to: spec["to"].as_f64(),
            hidden: spec["hidden"] == true,
            names: spec["by"] != "content",
            content: spec["by"] != "name",
        };
        let has_filter = !query.kind.is_empty() || !query.tags.is_empty() || query.asks_facts();
        if query.words.is_empty() && query.not.is_empty() && query.ends.is_empty() && !has_filter {
            return Err("Type a search text".into());
        }
        Ok(query)
    }

    fn asks_facts(&self) -> bool {
        [self.since, self.until, self.from, self.to].iter().any(Option::is_some)
    }

    /// Judges by the name, which costs nothing.
    pub fn judge(&self, name: &str, is_folder: bool, fold: &Fold) -> Verdict {
        let folded = fold.text(name);
        if self.not.iter().any(|word| folded.contains(word.as_str())) || !self.fits_kind(name, is_folder) {
            return Verdict::No;
        }
        let has_end = |end: &String| folded.strip_suffix(end.as_str()).is_some_and(|base| base.len() > 1 && base.ends_with('.'));
        if !self.ends.is_empty() && !self.ends.iter().any(has_end) {
            return Verdict::No;
        }
        if (self.names || self.words.is_empty()) && has_all(&self.words, |word| folded.contains(word)) {
            return Verdict::Name;
        }
        if self.content && !is_folder && !self.words.is_empty() && words::reader(&end_of(name)).is_some() { Verdict::Maybe } else { Verdict::No }
    }

    fn fits_kind(&self, name: &str, is_folder: bool) -> bool {
        self.kind.is_empty() || family_of(name, is_folder) == self.kind
    }

    /// Whether the facts of a file have to be read at all.
    pub fn needs_facts(&self) -> bool {
        self.asks_facts() || !self.tags.is_empty()
    }

    pub fn fits(&self, path: &Path, about: &Metadata) -> bool {
        let time = about.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |time| time.as_millis() as f64);
        let size = about.len() as f64;
        // The size of a folder is not known here.
        let is_sized = self.from.is_none() && self.to.is_none() || !about.is_dir();
        is_sized
            && self.since.is_none_or(|since| time >= since)
            && self.until.is_none_or(|until| time < until)
            && self.from.is_none_or(|from| size >= from)
            && self.to.is_none_or(|to| size < to)
            && (self.tags.is_empty() || tags::has_all(path, &self.tags))
    }

    /// Whether the words are in the text of a file, or some of them in its name.
    pub fn fits_text(&self, name: &str, text: &str, fold: &Fold) -> bool {
        let name = if self.names { fold.text(name) } else { String::new() };
        has_all(&self.words, |word| text.contains(word) || name.contains(word))
            && !self.not.iter().any(|word| text.contains(word.as_str()))
    }
}

pub fn end_of(name: &str) -> String {
    name.rsplit_once('.').filter(|(base, _)| !base.is_empty()).map(|(_, end)| end.to_ascii_lowercase()).unwrap_or_default()
}

/// Large groups of files. shell/src/data/file-families.js has the same, and a test compares them.
const FAMILIES: [(&str, &[&str]); 7] = [
    ("pdf", &["pdf"]),
    ("document", &["doc", "docx", "odt", "rtf", "epub", "pages", "md", "txt"]),
    ("sheet", &["xls", "xlsx", "ods", "csv", "tsv"]),
    ("slides", &["ppt", "pptx", "odp", "key"]),
    ("picture", &["tif", "tiff", "heic", "heif", "psd", "ico", "jxl", "cr2", "nef", "arw", "dng"]),
    ("video", &["avi", "wmv", "flv", "mpg", "mpeg", "3gp", "mts", "vob"]),
    ("audio", &["wma", "aiff", "mid", "midi", "amr"]),
];
const ARCHIVES: [&str; 31] = [
    "zip", "rar", "7z", "tar", "tgz", "tbz", "tbz2", "txz", "tzst", "taz", "tlz", "gz", "bz2", "xz", "zst", "lzma", "z", "iso", "cab", "rpm",
    "lzh", "lha", "arj", "cpio", "xar", "wim", "cbz", "cbr", "001", "r00", "z01",
];

pub fn family_of(name: &str, is_folder: bool) -> &'static str {
    if is_folder {
        return "folder";
    }
    let end = end_of(name);
    if let Some((family, _)) = FAMILIES.iter().find(|(_, ends)| ends.contains(&end.as_str())) {
        return family;
    }
    match files::kind_of(Path::new(name), false) {
        "installer" => "app",
        "file" if end == "desktop" => "app",
        "file" if ARCHIVES.contains(&end.as_str()) => "archive",
        "file" => "other",
        kind => kind,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ask(spec: Value) -> (Query, Fold) {
        let fold = Fold::new();
        (Query::read(&spec, &fold).unwrap(), fold)
    }

    #[test]
    fn a_name_is_judged() {
        let (query, fold) = ask(json!({ "words": ["Été", "plan"], "not": ["old"], "by": "all" }));
        assert_eq!(query.judge("Plan d'ete.jpg", false, &fold), Verdict::Name);
        assert_eq!(query.judge("Plan d'ete old.jpg", false, &fold), Verdict::No);
        assert_eq!(query.judge("Plan.jpg", false, &fold), Verdict::No, "there are no words in a picture");
        assert_eq!(query.judge("Plan.txt", false, &fold), Verdict::Maybe);
        assert_eq!(query.judge("Plan", true, &fold), Verdict::No);
        assert!(query.fits_text("Plan.txt", "l'ete", &fold) && !query.fits_text("x.txt", "l'ete", &fold));
        let (query, fold) = ask(json!({ "words": ["boat", ["Lake", "sea", 5], []], "by": "all" }));
        assert_eq!(query.judge("Boat on the sea.jpg", false, &fold), Verdict::Name);
        assert_eq!(query.judge("Boat.jpg", false, &fold), Verdict::No);
        assert!(query.fits_text("Boat.txt", "at the lake", &fold) && !query.fits_text("Lake.txt", "the sea", &fold));
        let (query, fold) = ask(json!({ "words": ["plan"], "by": "content" }));
        assert_eq!(query.judge("plan.txt", false, &fold), Verdict::Maybe);
        let (query, fold) = ask(json!({ "words": ["plan"], "by": "name" }));
        assert_eq!(query.judge("a.txt", false, &fold), Verdict::No);
    }

    #[test]
    fn filters_work_without_words() {
        let (query, fold) = ask(json!({ "kind": "sheet", "words": [] }));
        assert_eq!(query.judge("Money.XLSX", false, &fold), Verdict::Name);
        assert_eq!(query.judge("Money.docx", false, &fold), Verdict::No);
        let (query, fold) = ask(json!({ "ends": ["tar.gz", "txt"] }));
        assert_eq!(query.judge("a.tar.gz", false, &fold), Verdict::Name);
        assert_eq!(query.judge(".txt", false, &fold), Verdict::No);
        assert_eq!(query.judge("a.gz", false, &fold), Verdict::No);
        for spec in [json!({}), json!({ "words": "x" }), json!({ "words": [1, ""] }), Value::Null] {
            assert!(Query::read(&spec, &fold).is_err(), "{spec}");
        }
    }

    #[test]
    fn files_have_a_family() {
        for (name, family) in [("a.PDF", "pdf"), ("a.md", "document"), ("a.rs", "text"), ("a.jpg", "picture"), ("a.exe", "app"), ("a.deb", "app"), ("a.7z", "archive"), ("a", "other")] {
            assert_eq!(family_of(name, false), family, "{name}");
        }
        assert_eq!(family_of("a.zip", true), "folder");
    }
}
