//! Reads and writes letters. The parsing is done by the crates mail-parser and mail-builder. All
//! that a letter says is made harmless here before it goes on: names, sizes and control characters.

use super::accounts::{good_address, line_of};
use super::imap::Part;
use super::look;
use crate::run::Answer;
use mail_builder::headers::{address::Address, message_id::MessageId, raw::Raw};
use mail_builder::headers::content_type::ContentType;
use mail_builder::mime::MimePart;
use mail_builder::MessageBuilder;
use mail_parser::{HeaderValue, Message, MessageParser, MimeHeaders};
use serde_json::{json, Value};

/// Longer texts are cut, so that a letter cannot fill the memory or stop the page.
pub const LONGEST_TEXT: usize = 400_000;
pub const LONGEST_HTML: usize = 1_500_000;
/// An invitation, also one for a whole year of lessons.
pub const LONGEST_EVENTS: usize = 400_000;
const MOST_PEOPLE: usize = 100;

/* ---------- Reading ---------- */

/// One line from a letter. Control characters go, and those that turn the direction of the text
/// around: with them "exe.pdf" could be the end of a name that really ends in "fdp.exe".
pub fn clean(text: &str, longest: usize) -> String {
    let bad = |letter: &char| letter.is_control() || matches!(letter, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    let words: Vec<String> = text.split_whitespace().map(|word| word.chars().filter(|letter| !bad(letter)).collect()).collect();
    words.join(" ").chars().take(longest).collect::<String>().trim().to_owned()
}

pub fn clean_text(text: &str) -> String {
    let keep = |letter: &char| *letter == '\n' || *letter == '\t' || !letter.is_control();
    text.chars().filter(keep).take(LONGEST_TEXT).collect::<String>().trim_end().to_owned()
}

fn people(list: Option<&mail_parser::Address>) -> Value {
    let person = |person: &mail_parser::Addr| {
        let address = clean(person.address().unwrap_or_default(), 254);
        let name = clean(person.name().unwrap_or_default(), 200);
        (!address.is_empty() || !name.is_empty()).then(|| json!({ "name": name, "address": address }))
    };
    // A letter without Cc has an empty list there. The page counts on one.
    list.into_iter().flat_map(|list| list.iter()).filter_map(person).take(MOST_PEOPLE).collect()
}

fn ids(value: &HeaderValue) -> Value {
    let list = value.as_text_list().map(<[_]>::to_vec).or_else(|| value.as_text().map(|id| vec![id.to_owned().into()]));
    list.unwrap_or_default().iter().rev().take(20).rev().map(|id| clean(id, 300)).collect()
}

fn about(letter: &Message) -> Value {
    let time = letter.date().filter(|date| date.is_valid()).map(|date| date.to_timestamp() * 1000);
    json!({
        "from": people(letter.from()).get(0).cloned().unwrap_or(json!({ "name": "", "address": "" })),
        "to": people(letter.to()), "cc": people(letter.cc()), "bcc": people(letter.bcc()), "replyTo": people(letter.reply_to()),
        "subject": clean(letter.subject().unwrap_or_default(), 500), "time": time,
    })
}

/// How somebody leaves a list, from "<mailto:out@example.org>, <https://example.org/out>".
fn ways_out(text: &str) -> Value {
    let ways: Vec<&str> = text.split('<').skip(1).filter_map(|way| way.split_once('>')).map(|(way, _)| way.trim()).collect();
    let first = |start: &str| ways.iter().find(|way| way.get(..start.len()).is_some_and(|own| own.eq_ignore_ascii_case(start))).map(|way| (*way).to_owned());
    match (first("mailto:"), first("https://")) {
        (None, None) => Value::Null,
        (mail, page) => json!({ "mail": mail, "page": page }),
    }
}

/// The top of a letter, for the list and for the open letter.
pub fn head(headers: &[u8]) -> Value {
    let Some(letter) = MessageParser::default().parse_headers(headers) else {
        return json!({ "from": { "name": "", "address": "" }, "to": [], "cc": [], "subject": "" });
    };
    let mut head = about(&letter);
    head["id"] = clean(letter.message_id().unwrap_or_default(), 300).into();
    head["references"] = ids(letter.references());
    if head["references"].as_array().is_none_or(Vec::is_empty) {
        head["references"] = ids(letter.in_reply_to());
    }
    let raw = |name: &str| letter.header_raw(name).map(|text| clean(text, 2000)).filter(|text| !text.is_empty());
    if let Some(ways) = raw("List-Unsubscribe") {
        head["unsubscribe"] = ways_out(&ways);
    }
    // Nobody waits for an answer to these, and a program that answers them by itself does harm.
    let kind = raw("Precedence").unwrap_or_default().to_ascii_lowercase();
    let made = raw("Auto-Submitted").unwrap_or_default().to_ascii_lowercase();
    head["automatic"] = (raw("List-Id").is_some() || head["unsubscribe"].is_object() || ["bulk", "list", "junk"].contains(&kind.as_str()) || !matches!(made.as_str(), "" | "no")).into();
    if let Some(look) = letter.header_raw(look::HEADER).and_then(|word| look::unpack(word).ok()) {
        head["look"] = look;
    }
    head
}

/// Takes the encoding off a part. The parser does that with a small letter around it.
pub fn decode(part: &Part, data: &[u8]) -> Vec<u8> {
    let word = |text: &str| text.chars().filter(|letter| letter.is_ascii_alphanumeric() || "-_.:+".contains(*letter)).take(60).collect::<String>();
    let charset = part.details.iter().find(|(name, _)| name == "charset").map(|(_, value)| word(value)).unwrap_or_default();
    let kind = match part.kind.as_str() {
        "text/plain" | "text/html" if !part.attached => format!("{}; charset=\"{charset}\"", part.kind),
        _ => "application/octet-stream".into(),
    };
    let mut small = format!("Content-Type: {kind}\r\nContent-Transfer-Encoding: {}\r\n\r\n", word(&part.encoding)).into_bytes();
    small.extend_from_slice(if part.encoding == "base64" { whole_base64(data) } else { data });
    let letter = MessageParser::default().parse(&small);
    letter.and_then(|letter| letter.part(0).map(|part| part.contents().to_vec())).unwrap_or_default()
}

/// The beginning of a text can end inside of a group of four letters, which nobody can read.
fn whole_base64(data: &[u8]) -> &[u8] {
    let letter = |byte: &&u8| !byte.is_ascii_whitespace();
    let mut data = data.trim_ascii_end();
    for _ in 0..data.iter().filter(letter).count() % 4 {
        data = data[..data.len() - 1].trim_ascii_end();
    }
    data
}

pub fn text_of(part: &Part, data: &[u8]) -> String {
    clean_text(&String::from_utf8_lossy(&decode(part, data)))
}

pub fn html_of(part: &Part, data: &[u8]) -> String {
    String::from_utf8_lossy(&decode(part, data)).chars().filter(|letter| *letter != '\0').take(LONGEST_HTML).collect()
}

/// The events of an invitation. The lines of such a file say where they end, so they stay as they are.
pub fn events_of(part: &Part, data: &[u8]) -> String {
    String::from_utf8_lossy(&decode(part, data)).chars().filter(|letter| *letter != '\0').collect()
}

pub fn html_as_text(html: &str) -> String {
    clean_text(&mail_parser::decoders::html::html_to_text(html))
}

/// The first words of a letter, from the beginning of its text.
pub fn preview(part: &Part, data: &[u8]) -> String {
    let text = if part.kind == "text/html" { html_as_text(&html_of(part, data)) } else { text_of(part, data) };
    clean(&text, 200)
}

/// The name of an attached file, which can be written in many ways.
pub fn name_of(part: &Part) -> String {
    let raw = |name: &str| part.details.iter().filter(|(key, _)| key.split('*').next() == Some(name)).collect::<Vec<_>>();
    let mut header = String::from("Content-Disposition: attachment");
    let mut given = raw("filename");
    if given.is_empty() {
        given = raw("name");
    }
    for (key, value) in given.into_iter().take(20) {
        let value: String = value.chars().filter(|letter| !letter.is_control() && !"\"\\".contains(*letter)).take(1000).collect();
        // Values in the form of RFC 2231 stand without quotes.
        let key = key.replacen("filename", "name", 1);
        header += &if key.contains('*') { format!("; file{key}={}", value.replace([';', ' '], "_")) } else { format!("; file{key}=\"{value}\"") };
    }
    header += "\r\n\r\n";
    let letter = MessageParser::default().parse_headers(header.as_bytes());
    let name = letter.as_ref().and_then(|letter| letter.attachment_name()).unwrap_or_default();
    let ending = match part.kind.as_str() {
        "message/rfc822" => ".eml",
        "text/plain" => ".txt",
        "text/html" => ".html",
        "text/calendar" => ".ics",
        "image/jpeg" => ".jpg",
        "image/png" => ".png",
        "application/pdf" => ".pdf",
        _ => "",
    };
    match clean_name(name) {
        name if name.is_empty() => format!("Attachment{ending}"),
        name => name,
    }
}

/// A name for the disk: one part of a path, visible, and with the end that it really has.
pub fn clean_name(name: &str) -> String {
    let name = clean(name, 1000).replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
    let name = name.trim_matches(['.', ' ']);
    if name.len() <= 150 {
        return name.to_owned();
    }
    let short = |text: &str, longest: usize| {
        let mut end = longest.min(text.len());
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text[..end].trim().to_owned()
    };
    match name.rsplit_once('.') {
        Some((base, end)) if end.len() <= 12 => format!("{}.{end}", short(base, 130)),
        _ => short(name, 150),
    }
}

/* ---------- Writing ---------- */

#[derive(Debug)]
pub struct Letter {
    /// Everybody who gets it, also those in Bcc.
    pub people: Vec<String>,
    /// The name that nobody else gives to a letter.
    pub id: String,
    pub bytes: Vec<u8>,
}

pub struct File {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// Reads what the user typed, such as "Sam <sam@example.com>, noor@example.com".
fn addresses(typed: &Value) -> Answer<Vec<(String, String)>> {
    let typed = line_of(typed, 20_000)?.replace(';', ",");
    if typed.trim_matches([',', ' ']).is_empty() {
        return Ok(Vec::new());
    }
    let header = format!("To: {typed}\r\n\r\n");
    let letter = MessageParser::default().parse_headers(header.as_bytes()).ok_or("The address is not valid")?;
    let list = letter.to().ok_or("The address is not valid")?;
    let person = |person: &mail_parser::Addr| {
        let address = person.address().or(person.name()).unwrap_or_default();
        Ok((clean(person.name().filter(|_| person.address().is_some()).unwrap_or_default(), 200), good_address(address)?.to_owned()))
    };
    let list = list.iter().map(person).collect::<Answer<Vec<_>>>()?;
    if list.len() > MOST_PEOPLE { Err(format!("A message can be sent to up to {MOST_PEOPLE} people")) } else { Ok(list) }
}

fn header_of(list: &[(String, String)]) -> Address<'_> {
    list.iter().map(|(name, address)| Address::new_address(Some(name.as_str()).filter(|name| !name.is_empty()), address.as_str())).collect::<Vec<_>>().into()
}

/// So that others can show a picture without saving it.
fn kind_of(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// The events that go with an invitation or with an answer: how they are meant, and their text.
fn invitation(draft: &Value) -> Answer<Option<(&'static str, &str)>> {
    let Some(invite) = draft.get("invite").filter(|invite| !invite.is_null()) else { return Ok(None) };
    let method = ["REQUEST", "REPLY", "CANCEL"].into_iter().find(|method| invite["method"] == *method).ok_or("This invitation is not complete")?;
    let text = invite["text"].as_str().unwrap_or_default();
    if !text.starts_with("BEGIN:VCALENDAR\r\n") || text.len() > 1_000_000 || text.contains('\0') {
        return Err("This invitation is not complete".into());
    }
    Ok(Some((method, text)))
}

/// A written page with its pictures, which are a third larger as text.
const LONGEST_WRITTEN: usize = 12 << 20;

/// Makes a letter out of a draft. Only a draft keeps the line with the hidden copies.
pub fn write(name: &str, address: &str, draft: &Value, files: Vec<File>, is_draft: bool) -> Answer<Letter> {
    let [to, cc, bcc] = [addresses(&draft["to"])?, addresses(&draft["cc"])?, addresses(&draft["bcc"])?];
    let subject = line_of(&draft["subject"], 1000)?;
    let text = draft["text"].as_str().unwrap_or_default();
    if text.len() > 5_000_000 {
        return Err("This text is too long for a message".into());
    }
    let host = address.split_once('@').map_or("localhost", |(_, host)| host);
    let mut random = [0u8; 16];
    let size = unsafe { libc::getrandom(random.as_mut_ptr().cast(), random.len(), 0) };
    if size != random.len() as isize {
        return Err("Random numbers are not available on this computer".into());
    }
    let id = random.iter().map(|byte| format!("{byte:02x}")).collect::<String>() + "@" + host;

    // Another address of the same person, when their server knows it.
    let me = match addresses(&draft["from"])?.into_iter().next() {
        Some((own, address)) => [(if own.is_empty() { name.to_owned() } else { own }, address)],
        None => [(name.to_owned(), address.to_owned())],
    };
    let mut letter = MessageBuilder::new().from(header_of(&me)).subject(subject).message_id(id.clone()).text_body(text);
    if draft["automatic"] == true {
        // So that two programs do not answer each other for ever.
        letter = letter.header("Auto-Submitted", Raw::new("auto-replied")).header("Precedence", Raw::new("bulk"));
    }
    for (name, list) in [("To", &to), ("Cc", &cc), ("Bcc", &bcc)] {
        if !list.is_empty() && (name != "Bcc" || is_draft) {
            letter = letter.header(name, header_of(list));
        }
    }
    let good_id = |id: &str| !id.is_empty() && id.len() < 300 && id.bytes().all(|letter| letter.is_ascii_graphic() && !b"<>".contains(&letter));
    let answered = draft["answers"].as_str().filter(|id| good_id(id));
    if let Some(answered) = answered {
        letter = letter.in_reply_to(answered.to_owned());
    }
    let older = draft["references"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|id| good_id(id));
    let references: Vec<String> = older.take(30).map(str::to_owned).collect();
    if !references.is_empty() {
        letter = letter.references(MessageId::new_list(references.into_iter()));
    }
    for file in files {
        letter = letter.attachment(kind_of(&file.name), file.name, file.bytes);
    }
    let written = draft["html"].as_str().filter(|page| !page.is_empty());
    if written.is_some_and(|page| page.len() > LONGEST_WRITTEN) {
        return Err("The pictures in this message are too large".into());
    }
    let mut count = 0;
    let (written, pictures) = written.map(|page| {
        look::pictures(page, host, || {
            count += 1;
            format!("picture{count}.{}", &id[..32])
        })
    }).unzip();
    if let Some(page) = look::page(text, written.as_deref(), &draft["look"]) {
        letter = letter.html_body(page);
    }
    for look::Picture { kind, id, bytes } in pictures.unwrap_or_default() {
        letter = letter.inline(kind, id, bytes);
    }
    if let Some(word) = look::pack(&draft["look"]).filter(|_| is_draft) {
        letter = letter.header(look::HEADER, Raw::new(word));
    }
    if let Some((method, events)) = invitation(draft)? {
        // Programs for mail that know calendars show the second part, and all others the text.
        let kind = ContentType::new("text/calendar").attribute("method", method).attribute("charset", "utf-8");
        letter = letter.body(MimePart::new("multipart/alternative", vec![MimePart::new("text/plain", text), MimePart::new(kind, events)]));
    }
    let bytes = letter.write_to_vec().map_err(|error| error.to_string())?;
    let people = [to, cc, bcc].into_iter().flatten().map(|(_, address)| address).collect();
    Ok(Letter { people, id, bytes })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(kind: &str, encoding: &str, details: &[(&str, &str)]) -> Part {
        let details = details.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        Part { kind: kind.into(), encoding: encoding.into(), details, ..Part::default() }
    }

    #[test]
    fn texts_are_decoded_also_when_they_are_cut() {
        assert_eq!(text_of(&part("text/plain", "base64", &[("charset", "utf-8")]), b"2LPZhNin\r\n2YUgIQ=="), "سلام !");
        assert_eq!(text_of(&part("text/plain", "base64", &[]), b"aGVsbG8gd2"), "hello");
        assert_eq!(text_of(&part("text/plain", "quoted-printable", &[("charset", "iso-8859-1")]), b"caf=E9 =\r\nau lait =E"), "café au lait");
        assert_eq!(text_of(&part("text/plain", "8bit", &[("charset", "windows-1256")]), b"\xe3\xd1\xcd\xc8\xc7"), "مرحبا");
        assert_eq!(text_of(&part("text/plain", "7bit", &[("charset", "shift_jis")]), b"\x93\xfa\x96{"), "日本");
        assert_eq!(text_of(&part("text/plain", "none\r\nX: y", &[("charset", "\"\r\n\r\nx")]), b"a\x1b[2Jb\tc\nd"), "a[2Jb\tc\nd");
        assert_eq!(decode(&part("application/pdf", "7bit", &[]), b"a\r\nb\r\n"), b"a\r\nb\r\n");
        assert_eq!(preview(&part("text/html", "7bit", &[]), b"<style>p{}</style><p>One<br>two <a hre"), "One two");
    }

    #[test]
    fn lists_say_how_to_leave_them() {
        let head = head(b"From: a@x.org\r\nList-Unsubscribe: <mailto:out@x.org?subject=out>,\r\n <HTTPS://x.org/out>\r\nIn-Reply-To: <1@x>\r\n\r\n");
        assert_eq!(head["unsubscribe"], json!({ "mail": "mailto:out@x.org?subject=out", "page": "HTTPS://x.org/out" }));
        assert_eq!((&head["automatic"], &head["references"]), (&json!(true), &json!(["1@x"])));
        assert_eq!(super::head(b"From: a@x.org\r\nAuto-Submitted: no\r\n\r\n")["automatic"], false);
        assert_eq!(super::head(b"From: a@x.org\r\nAuto-Submitted: auto-generated\r\n\r\n")["automatic"], true);
        assert_eq!(ways_out("<javascript:x>, <http://x.org>"), Value::Null);
    }

    #[test]
    fn names_of_files_are_harmless() {
        let name = |details: &[(&str, &str)]| name_of(&part("application/pdf", "", details));
        assert_eq!(name(&[("filename", "a b.pdf")]), "a b.pdf");
        assert_eq!(name(&[("name", "=?utf-8?B?2YXZhNmBLnBkZg==?=")]), "ملف.pdf");
        assert_eq!(name(&[("filename*0*", "utf-8''%D9%85"), ("filename*1", "b.pdf")]), "مb.pdf");
        assert_eq!(name(&[("filename", "../../.bashrc")]), "_.._.bashrc");
        assert_eq!(name(&[("filename", "a\"; filename=\"b.pdf")]), "a; filename=b.pdf");
        assert_eq!(name(&[]), "Attachment.pdf");
        assert_eq!(name(&[("filename", "..")]), "Attachment.pdf");
        assert_eq!(clean_name("a\u{202e}fdp.exe\n"), "afdp.exe");
        let long = clean_name(&format!("{}.pdf", "ا".repeat(500)));
        assert!(long.len() < 160 && long.ends_with(".pdf"));
    }

    #[test]
    fn a_letter_with_a_font_also_has_plain_text() {
        let draft = json!({ "to": "noor@example.org", "subject": "Hi", "text": "Hello\n\nسلام", "look": { "family": "Lora", "size": 18 } });
        for is_draft in [true, false] {
            let file = File { name: "a.pdf".into(), bytes: b"x".to_vec() };
            let letter = write("Sam", "sam@example.com", &draft, vec![file], is_draft).unwrap();
            let read = MessageParser::default().parse(&letter.bytes).unwrap();
            assert_eq!(read.body_text(0).unwrap().replace("\r\n", "\n").trim_end(), "Hello\n\nسلام");
            assert!(read.body_html(0).unwrap().contains("font-family: 'Lora'"));
            assert_eq!(read.attachment_count(), 1);
            let both = read.parts.iter().find(|part| part.content_type().is_some_and(|kind| kind.subtype() == Some("alternative")));
            assert!(both.is_some());
            let kinds: Vec<_> = read.parts.iter().filter_map(|part| part.content_type()?.subtype()).collect();
            let place = |kind: &str| kinds.iter().position(|one| *one == kind);
            assert!(place("plain") < place("html"), "the best form is the last one: {kinds:?}");
            assert_eq!(head(&letter.bytes)["look"], if is_draft { json!({ "family": "Lora", "size": 18.0 }) } else { Value::Null });
        }
        let plain = write("Sam", "sam@example.com", &json!({ "to": "noor@example.org", "text": "Hello" }), Vec::new(), true).unwrap();
        assert!(!String::from_utf8_lossy(&plain.bytes).contains("html"));
    }

    #[test]
    fn a_letter_with_bold_words_and_a_picture_can_be_read_everywhere() {
        let page = "<div dir=\"auto\">A <b>word</b><img src=\"data:image/png;base64,aGVsbG8=\" alt=\"Sea\"></div>";
        let draft = json!({ "to": "noor@example.org", "subject": "Hi", "text": "A word[Sea]", "html": page });
        let letter = write("Sam", "sam@example.com", &draft, vec![File { name: "a.pdf".into(), bytes: b"x".to_vec() }], false).unwrap();
        let read = MessageParser::default().parse(&letter.bytes).unwrap();
        assert_eq!(read.body_text(0).unwrap().trim_end(), "A word[Sea]");
        let html = read.body_html(0).unwrap();
        let id = html.split_once("cid:").unwrap().1.split_once('"').unwrap().0.to_owned();
        assert!(html.contains("A <b>word</b>") && id.ends_with("@example.com"), "{html}");
        let picture = read.parts.iter().find(|part| part.content_id() == Some(&id)).expect("the picture is a part of its own");
        assert_eq!(picture.contents(), b"hello");
        assert_eq!(read.attachment_count(), 2);
        let huge = json!({ "to": "noor@example.org", "text": "", "html": "x".repeat(LONGEST_WRITTEN + 1) });
        assert!(write("Sam", "sam@example.com", &huge, Vec::new(), false).is_err());
    }

    #[test]
    fn an_invitation_has_its_events() {
        let events = "BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nSUMMARY:درس\r\nEND:VCALENDAR\r\n";
        let mut draft = json!({ "to": "noor@example.org", "subject": "Lesson", "text": "Come", "invite": { "method": "REQUEST", "text": events } });
        let letter = write("Sam", "sam@example.com", &draft, Vec::new(), false).unwrap();
        let read = MessageParser::default().parse(&letter.bytes).unwrap();
        assert!(read.content_type().is_some_and(|kind| kind.ctype() == "multipart" && kind.subtype() == Some("alternative")));
        let part = read.parts.iter().find(|part| part.content_type().is_some_and(|kind| kind.subtype() == Some("calendar"))).unwrap();
        assert_eq!(part.content_type().unwrap().attribute("method"), Some("REQUEST"));
        assert_eq!(String::from_utf8_lossy(part.contents()).replace("\r\n", "\n"), events.replace("\r\n", "\n"));
        assert_eq!(read.body_text(0).unwrap().trim_end(), "Come");
        draft["invite"]["method"] = "REQUEST; x=y".into();
        assert!(write("Sam", "sam@example.com", &draft, Vec::new(), false).is_err());
        draft["invite"] = json!({ "method": "REPLY", "text": "hello" });
        assert!(write("Sam", "sam@example.com", &draft, Vec::new(), false).is_err());
        assert_eq!(events_of(&part_with("base64"), b"QkVHSU46Vg0KWA=="), "BEGIN:V\r\nX");
    }

    fn part_with(encoding: &str) -> Part {
        part("text/calendar", encoding, &[("charset", "utf-8")])
    }

    #[test]
    fn addresses_are_read_as_people_type_them() {
        let read = |text: &str| addresses(&text.into());
        assert_eq!(read("Sam B <sam@example.com>; noor@example.com, ").unwrap(), [
            ("Sam B".to_owned(), "sam@example.com".to_owned()),
            (String::new(), "noor@example.com".to_owned()),
        ]);
        assert_eq!(read(" ").unwrap(), []);
        for text in ["sam", "sam@example.com noor@example.com x", "a@b.c\r\nBcc: x@y.z", "<a@b.c"] {
            let result = read(text);
            assert!(result.is_err() || text == "<a@b.c", "{text}: {result:?}");
        }
    }
}
