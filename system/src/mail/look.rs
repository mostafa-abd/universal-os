//! A letter in letters of its own: the same text once more as a page. Whoever gets it may not have
//! the font, so similar ones are named after it, and the plain text always goes along.

use crate::run::Answer;
use mail_parser::decoders::base64::base64_decode;
use serde_json::{json, Map, Value};

/// The line of a draft that keeps the choice. A letter that goes out does not have it.
pub const HEADER: &str = "X-Universal-OS-Look";

/// Only what can be right, or nothing when the letter looks as usual.
fn good(look: &Value) -> Option<Value> {
    let number = |key: &str, least: f64, most: f64| look[key].as_f64().filter(|value| (least..=most).contains(value)).map(|value| json!(value));
    let family = |name: &&str| !name.is_empty() && name.chars().count() <= 100 && !name.chars().any(|letter| letter.is_control() || "\"'\\;<>&{}".contains(letter));
    let color = |name: &&str| name.len() == 7 && name.starts_with('#') && name[1..].bytes().all(|letter| letter.is_ascii_hexdigit());
    let is_on = |key: &str| look[key].as_bool().filter(|is_on| *is_on).map(Value::from);
    let parts = [
        ("family", look["family"].as_str().filter(family).map(Value::from)),
        ("weight", number("weight", 100.0, 900.0)),
        ("size", number("size", 8.0, 96.0)),
        ("spacing", number("spacing", -5.0, 20.0).filter(|value| value != &json!(0.0))),
        ("color", look["color"].as_str().filter(color).map(Value::from)),
        ("italic", is_on("italic")),
        ("underline", is_on("underline")),
        ("strike", is_on("strike")),
    ];
    let found: Map<String, Value> = parts.into_iter().filter_map(|(key, value)| Some((key.to_owned(), value?))).collect();
    (!found.is_empty()).then(|| found.into())
}

/// Fonts of the same kind that nearly every computer and phone has. The name says the kind.
fn similar(family: &str) -> &'static str {
    let name = family.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| name.contains(word));
    if has(&["mono", "courier", "consolas", "code", "typewriter"]) {
        "'Courier New', Courier, monospace"
    } else if !has(&["sans"]) && has(&["serif", "times", "georgia", "garamond", "baskerville", "roman", "book", "slab", "naskh", "amiri", "palatino", "cambria"]) {
        "Georgia, 'Times New Roman', serif"
    } else {
        "Arial, Helvetica, sans-serif"
    }
}

fn style(look: &Value) -> String {
    let mut parts = vec![match look["family"].as_str() {
        Some(family) => format!("font-family: '{family}', {}", similar(family)),
        None => format!("font-family: {}", similar("")),
    }];
    parts.push(format!("font-size: {}px", look["size"].as_f64().unwrap_or(14.0)));
    parts.push("line-height: 1.55".into());
    if let Some(weight) = look["weight"].as_f64() {
        parts.push(format!("font-weight: {weight}"));
    }
    if look["italic"] == true {
        parts.push("font-style: italic".into());
    }
    if let Some(color) = look["color"].as_str() {
        parts.push(format!("color: {color}"));
    }
    if let Some(spacing) = look["spacing"].as_f64() {
        parts.push(format!("letter-spacing: {}em", spacing / 100.0));
    }
    let lines: Vec<&str> = [("underline", "underline"), ("strike", "line-through")].into_iter().filter(|(key, _)| look[*key] == true).map(|(_, line)| line).collect();
    if !lines.is_empty() {
        parts.push(format!("text-decoration: {}", lines.join(" ")));
    }
    parts.join("; ")
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// One line. Spaces that follow each other stay, and addresses of pages can be clicked, as every
/// program for mail does it with a plain text.
fn line(text: &str) -> String {
    let mut made = String::new();
    let text = text.replace('\t', "    ");
    let mut before = None;
    for word in text.split(' ') {
        // A page would make one space of several.
        made += match before {
            None => "",
            Some("") => "&nbsp;",
            Some(_) => " ",
        };
        let end = word.trim_end_matches(['.', ',', ';', ':', '!', '?', ')', ']', '>', '"', '\'']).len();
        let (address, after) = word.split_at(end);
        if (address.starts_with("https://") || address.starts_with("http://")) && address.len() > 10 {
            made += &format!("<a href=\"{0}\">{0}</a>{1}", escaped(address), escaped(after));
        } else {
            made += &escaped(word);
        }
        before = Some(word);
    }
    made
}

/// The page, or None for a letter that looks as usual. `written` is the text with bold words, lists
/// and links, when it has any. The page of Mail wrote it from a short list of elements.
pub fn page(text: &str, written: Option<&str>, look: &Value) -> Option<String> {
    let look = match written {
        Some(_) => good(look).unwrap_or(Value::Null),
        None => good(look)?,
    };
    let lines = written.map(str::to_owned).unwrap_or_else(|| text.replace("\r\n", "\n").split('\n').map(|text| match text.trim() {
        "" => "<div><br></div>\n".to_owned(),
        // Each line finds its own direction, as in the field where it was written.
        _ => format!("<div dir=\"auto\">{}</div>\n", line(text)),
    }).collect::<String>());
    Some(format!("<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"></head><body>\n<div style=\"{}\">\n{lines}</div>\n</body></html>\n", style(&look)))
}

/// Takes the pictures out of a written page. Many programs show no picture that stands in the page
/// itself, so each becomes a part of the letter, and the page says its name.
pub fn pictures(page: &str, host: &str, mut name: impl FnMut() -> String) -> (String, Vec<Picture>) {
    const START: &str = "<img src=\"data:image/";
    let (mut made, mut found) = (String::with_capacity(page.len().min(1 << 20)), Vec::new());
    let mut rest = page;
    while let Some(at) = rest.find(START) {
        let (before, picture) = rest.split_at(at);
        made.push_str(before);
        let Some((address, after)) = picture[START.len()..].split_once('"') else { break };
        rest = after;
        let kind = address.split_once(";base64,").filter(|(kind, _)| ["png", "jpeg", "gif", "webp"].contains(kind));
        let Some((kind, bytes)) = kind.and_then(|(kind, data)| Some((kind, base64_decode(data.as_bytes())?))) else {
            // Without its address nothing is asked for anywhere.
            made.push_str("<img");
            continue;
        };
        let id = format!("{}@{host}", name());
        made.push_str(&format!("<img src=\"cid:{id}\""));
        found.push(Picture { kind: format!("image/{kind}"), id, bytes });
    }
    made.push_str(rest);
    (made, found)
}

pub struct Picture {
    pub kind: String,
    pub id: String,
    pub bytes: Vec<u8>,
}

/// The choice as one word of plain letters.
pub fn pack(look: &Value) -> Option<String> {
    Some(super::imap::base64(good(look)?.to_string().as_bytes()))
}

pub fn unpack(word: &str) -> Answer<Value> {
    let bytes = base64_decode(word.trim().as_bytes()).filter(|_| word.len() < 2000).ok_or("Not a look")?;
    let look = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    good(&look).ok_or_else(|| "Not a look".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_written_page_keeps_its_words_and_gives_its_pictures_away() {
        let written = "<div dir=\"auto\">A <b>word</b><img src=\"data:image/png;base64,aGVsbG8=\" alt=\"Sea\"><img src=\"data:image/svg;base64,aGVsbG8=\" alt=\"\"></div>";
        let mut count = 0;
        let (page_, found) = pictures(written, "example.org", || {
            count += 1;
            count.to_string()
        });
        assert_eq!(page_, "<div dir=\"auto\">A <b>word</b><img src=\"cid:1@example.org\" alt=\"Sea\"><img alt=\"\"></div>");
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].kind.as_str(), found[0].id.as_str(), found[0].bytes.as_slice()), ("image/png", "1@example.org", b"hello".as_slice()));
        let whole = page("A word", Some(&page_), &Value::Null).unwrap();
        assert!(whole.contains("A <b>word</b>") && whole.contains("font-size: 14px"), "{whole}");
        assert!(page("A word", None, &Value::Null).is_none());
    }

    #[test]
    fn a_page_names_similar_fonts() {
        let page = page("Hello <b>\n\n  two  words https://example.org/?a=1&b=2.\nمرحبا", None, &json!({ "family": "Amiri", "size": 18, "color": "#ff9500", "underline": true })).unwrap();
        assert!(page.contains("font-family: 'Amiri', Georgia, 'Times New Roman', serif; font-size: 18px"), "{page}");
        assert!(page.contains("color: #ff9500; text-decoration: underline\">"), "{page}");
        assert!(page.contains("<div dir=\"auto\">Hello &lt;b&gt;</div>\n<div><br></div>\n"), "{page}");
        assert!(page.contains("&nbsp;&nbsp;two &nbsp;words <a href=\"https://example.org/?a=1&amp;b=2\">https://example.org/?a=1&amp;b=2</a>.</div>"), "{page}");
        assert!(page.contains("<div dir=\"auto\">مرحبا</div>"), "{page}");
        assert!(similar("JetBrains Mono").ends_with("monospace") && similar("Noto Sans").ends_with("sans-serif") && similar("Noto Serif").ends_with(" serif"));
    }

    #[test]
    fn a_look_cannot_leave_its_place() {
        assert_eq!(page("x", None, &Value::Null), None);
        assert_eq!(page("x", None, &json!({ "family": "A\"><script>", "size": 900, "color": "red;x:y", "italic": "yes", "spacing": 0 })), None);
        assert_eq!(good(&json!({ "family": "A'; x: y", "weight": 700 })), Some(json!({ "weight": 700.0 })));
        assert_eq!(good(&json!({ "color": "#ü0000" })), None);
    }

    #[test]
    fn a_draft_keeps_the_look() {
        let look = json!({ "family": "Vazirmatn عربي", "size": 20.0 });
        let word = pack(&look).unwrap();
        assert!(word.bytes().all(|letter| letter.is_ascii_graphic()));
        assert_eq!(unpack(&word).unwrap(), look);
        assert!(unpack("%%%").is_err() && unpack("e30=").is_err());
    }
}
