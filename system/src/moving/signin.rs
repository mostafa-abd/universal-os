//! The file with sign-ins that the extension of the move saves (.uosmove), and how it gets into a
//! browser here. What is in it exists only in memory: it is never written, never told to the page,
//! and no reason for a failure holds a part of it.
//!
//! "UOSMOVE1", 16 bytes of salt, 12 bytes of nonce, then JSON closed with AES-256-GCM. The key comes
//! from the password with PBKDF2, and the first 36 bytes are bound to the rest.

use super::package::open_plain;
use super::pipe::{forget, wipe, Pipe};
use crate::files::why;
use crate::run::Answer;
use crate::sealed::stretch;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::Path;

const START: &[u8] = b"UOSMOVE1";
const HEAD: usize = 36;
pub const ROUNDS: u32 = 600_000;
const LARGEST: u64 = 256 << 20;
/// As many cookies go to the browser at once.
const BATCH: usize = 100;

const NO_FILE: &str = "This is not a file with sign-ins";
const WRONG: &str = "This password does not open the file";

fn open_box(mut bytes: Vec<u8>, password: &str, rounds: u32) -> Answer<Value> {
    if bytes.len() < HEAD + 16 || !bytes.starts_with(START) {
        return Err(NO_FILE.into());
    }
    let (head, rest) = bytes.split_at_mut(HEAD);
    let mut key = stretch(password, &head[8..24], rounds);
    let cipher = UnboundKey::new(&AES_256_GCM, &key).map(LessSafeKey::new).map_err(|_| WRONG);
    wipe(&mut key);
    let nonce = Nonce::try_assume_unique_for_key(&head[24..]).map_err(|_| NO_FILE)?;
    let plain = cipher?.open_in_place(nonce, Aad::from(&*head), rest).map_err(|_| WRONG)?;
    let value = serde_json::from_slice::<Value>(plain).map_err(|_| NO_FILE);
    wipe(plain);
    let value = value?;
    if value["version"] == 1 { Ok(value) } else { Err("This file was created by a newer version. Please update Universal OS first".into()) }
}

pub fn open(path: &Path, password: &str) -> Answer<Value> {
    let file = open_plain(path).map_err(why)?;
    if file.metadata().map_err(why)?.len() > LARGEST {
        return Err(NO_FILE.into());
    }
    let mut bytes = Vec::new();
    file.take(LARGEST).read_to_end(&mut bytes).map_err(why)?;
    open_box(bytes, password, ROUNDS)
}

/// A cookie of chrome.cookies as `Storage.setCookies` wants it. Nothing when it has ended.
fn cookie(one: &Value, now: f64) -> Option<Value> {
    let host = one["domain"].as_str()?.trim_start_matches('.');
    let path = one["path"].as_str().filter(|path| path.starts_with('/')).unwrap_or("/");
    if host.is_empty() || host.contains(['/', '@', ' ', '?', '#']) {
        return None;
    }
    let ends = one["expirationDate"].as_f64().filter(|_| one["session"] != true);
    if ends.is_some_and(|ends| ends <= now) {
        return None;
    }
    let mut new = json!({
        "name": one["name"].as_str()?, "value": one["value"].as_str()?, "path": path, "url": format!("https://{host}{path}"),
        "secure": one["secure"] == true, "httpOnly": one["httpOnly"] == true,
    });
    // Without a domain it belongs to this one host only.
    if one["hostOnly"] != true {
        new["domain"] = one["domain"].clone();
    }
    let same = match one["sameSite"].as_str() {
        Some("lax") => Some("Lax"),
        Some("strict") => Some("Strict"),
        Some("no_restriction") => Some("None"),
        _ => None,
    };
    if let Some(same) = same {
        new["sameSite"] = same.into();
    }
    if let Some(ends) = ends {
        new["expires"] = ends.into();
    }
    if let Some(site) = one["partitionKey"]["topLevelSite"].as_str().filter(|site| !site.is_empty()) {
        new["partitionKey"] = json!({ "topLevelSite": site, "hasCrossSiteAncestor": one["partitionKey"]["hasCrossSiteAncestor"] == true });
    }
    Some(new)
}

/// "accounts.shop.co.uk" belongs to "shop.co.uk". Only for the list on the page, so near is enough.
/// Whether it looks like such a file. Only the password can say whether it is a good one.
pub fn is_closed(file: &[u8]) -> bool {
    file.starts_with(START) && file.len() > 52
}

pub fn site_of(host: &str) -> String {
    let host = host.trim_start_matches('.').to_ascii_lowercase();
    let parts: Vec<&str> = host.split('.').collect();
    let is_number = parts.iter().all(|part| part.bytes().all(|letter| letter.is_ascii_digit()));
    let take = match parts[..] {
        [.., second, last] if second.len() <= 3 && last.len() == 2 => 3,
        _ => 2,
    };
    if is_number || parts.len() <= take { host } else { parts[parts.len() - take..].join(".") }
}

fn key(name: &Value, domain: &str, path: &Value) -> String {
    json!([name, domain.trim_start_matches('.'), path]).to_string()
}

/// How many cookies of each site the browser has kept: { site: (wanted, kept) }.
fn compare(wanted: &[Value], there: &Value) -> BTreeMap<String, (u32, u32)> {
    let has: HashSet<String> = there.as_array().into_iter().flatten()
        .map(|one| key(&one["name"], one["domain"].as_str().unwrap_or_default(), &one["path"]) + one["value"].as_str().unwrap_or_default()).collect();
    let mut sites = BTreeMap::new();
    for one in wanted {
        let host = one["url"].as_str().and_then(|url| url.strip_prefix("https://")?.split('/').next()).unwrap_or_default();
        let domain = one["domain"].as_str().unwrap_or(host);
        let mark = key(&one["name"], domain, &one["path"]) + one["value"].as_str().unwrap_or_default();
        let count: &mut (u32, u32) = sites.entry(site_of(host)).or_default();
        count.0 += 1;
        count.1 += u32::from(has.contains(&mark));
        wipe(&mut mark.into_bytes());
    }
    has.into_iter().for_each(|mark| wipe(&mut mark.into_bytes()));
    sites
}

/// Takes the cookies out of the opened file, ready for the browser. Says how many had ended.
pub fn cookies(all: &mut Value, now: f64) -> (Vec<Value>, usize) {
    let old = all["cookies"].take();
    let list: Vec<Value> = old.as_array().into_iter().flatten().filter_map(|one| cookie(one, now)).collect();
    let ended = old.as_array().map_or(0, Vec::len) - list.len();
    forget(old);
    (list, ended)
}

/// Gives the cookies to the browser. One that it refuses does not keep the others out.
pub fn put(pipe: &mut Pipe, cookies: &[Value]) -> Answer<()> {
    for batch in cookies.chunks(BATCH) {
        if pipe.ask("Storage.setCookies", json!({ "cookies": batch })).is_ok() {
            continue;
        }
        for one in batch {
            match pipe.ask("Storage.setCookies", json!({ "cookies": [one] })) {
                Err(reason) if reason == super::pipe::SILENT => return Err(reason),
                _ => {}
            }
        }
    }
    Ok(())
}

pub fn check(pipe: &mut Pipe, cookies: &[Value]) -> Answer<Vec<Value>> {
    let mut there = pipe.ask("Storage.getCookies", json!({}))?;
    let sites = compare(cookies, &there["cookies"]);
    forget(there["cookies"].take());
    Ok(sites.into_iter().map(|(site, (wanted, kept))| json!({ "site": site, "wanted": wanted, "kept": kept })).collect())
}

/// Folders of bookmarks that begin at the top: what is on the bar, and what is beside it.
pub fn roots(bookmarks: &Value) -> Value {
    let top = match bookmarks.as_array().map(Vec::as_slice) {
        // getTree gives one nameless folder with the real ones in it.
        Some([one]) if one["url"].is_null() && one["children"].is_array() => one["children"].as_array().cloned().unwrap_or_default(),
        Some(all) => all.to_vec(),
        None => Vec::new(),
    };
    let children = |node: &Value| node["children"].as_array().cloned().unwrap_or_default();
    top.iter().map(children).collect::<Vec<_>>().into()
}

pub fn count_bookmarks(node: &Value) -> usize {
    match node {
        Value::Array(all) => all.iter().map(count_bookmarks).sum(),
        Value::Object(one) if one.contains_key("url") => 1,
        Value::Object(one) => one.get("children").map_or(0, count_bookmarks),
        _ => 0,
    }
}

/// The addresses of web pages, oldest first, and not more than a browser takes in a minute or two. Also
/// how many older ones that leaves out.
pub fn visits(history: &Value) -> (Vec<Value>, usize) {
    const MOST: usize = 10_000;
    let time = |one: &Value| one["lastVisitTime"].as_f64().unwrap_or(0.0);
    let is_page = |one: &&Value| one["url"].as_str().is_some_and(|url| url.starts_with("https://") || url.starts_with("http://"));
    let mut all: Vec<&Value> = history.as_array().into_iter().flatten().filter(is_page).collect();
    all.sort_by(|a, b| time(b).total_cmp(&time(a)));
    let older = all.len().saturating_sub(MOST);
    all.truncate(MOST);
    (all.iter().rev().map(|one| json!({ "url": one["url"] })).collect(), older)
}

/// The shops of extensions: of Edge, and the one that all others use.
pub const SHOPS: [&str; 2] = ["https://microsoftedge.microsoft.com/addons/detail/", "https://chromewebstore.google.com/detail/"];

/// The extensions of the old browser, with the page where each can be added again.
pub fn extensions(all: &Value, browser: &str) -> Vec<Value> {
    let is_id = |id: &&str| id.len() == 32 && id.bytes().all(|letter| (b'a'..=b'p').contains(&letter));
    let list = all["extensions"].as_array().into_iter().flatten().take(500);
    list.filter_map(|one| {
        let id = one["id"].as_str().filter(is_id)?;
        let name: String = one["name"].as_str()?.chars().filter(|letter| !letter.is_control()).take(100).collect();
        // The shop of Edge has its own numbers for the same extension.
        let page = SHOPS[usize::from(browser != "edge")];
        Some(json!({ "id": id, "name": name, "enabled": one["enabled"] == true, "page": format!("{page}{id}") }))
    }).collect()
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use ring::aead::NONCE_LEN;

    /// A closed file, as the extension writes it. The tests use fewer rounds, because each takes time.
    pub fn close(value: &Value, password: &str, rounds: u32) -> Vec<u8> {
        let mut head = [START, &[7; 16], &[9; NONCE_LEN]].concat();
        let key = stretch(password, &head[8..24], rounds);
        let mut text = value.to_string().into_bytes();
        let cipher = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key).unwrap());
        let nonce = Nonce::try_assume_unique_for_key(&head[24..]).unwrap();
        cipher.seal_in_place_append_tag(nonce, Aad::from(&*head), &mut text).unwrap();
        head.extend(text);
        head
    }

    #[test]
    fn only_the_password_opens_the_file() {
        let made = close(&json!({ "version": 1, "browser": "edge" }), "a word", 1000);
        assert_eq!(open_box(made.clone(), "a word", 1000).unwrap()["browser"], "edge");
        assert_eq!(open_box(made.clone(), "another", 1000).unwrap_err(), WRONG);
        for at in [9, 30, 40, made.len() - 1] {
            let mut bad = made.clone();
            bad[at] ^= 1;
            assert_eq!(open_box(bad, "a word", 1000).unwrap_err(), WRONG);
        }
        assert_eq!(open_box(b"UOSMOVE1".to_vec(), "x", 1000).unwrap_err(), NO_FILE);
        assert_eq!(open_box(vec![0; 200], "x", 1000).unwrap_err(), NO_FILE);
        assert!(open_box(close(&json!({ "version": 2 }), "x", 1000), "x", 1000).unwrap_err().contains("newer"));
    }

    #[test]
    fn cookies_keep_all_that_they_say() {
        let own = json!({ "name": "s", "value": "1", "domain": "a.example", "hostOnly": true, "path": "/", "secure": true, "httpOnly": true, "sameSite": "lax", "session": true });
        assert_eq!(cookie(&own, 100.0).unwrap(), json!({ "name": "s", "value": "1", "path": "/", "url": "https://a.example/", "secure": true, "httpOnly": true, "sameSite": "Lax" }));
        let wide = json!({ "name": "t", "value": "2", "domain": ".b.example", "hostOnly": false, "path": "/x", "sameSite": "unspecified", "expirationDate": 200.5,
                           "partitionKey": { "topLevelSite": "https://c.example", "hasCrossSiteAncestor": true } });
        let new = cookie(&wide, 100.0).unwrap();
        assert_eq!((&new["domain"], &new["url"], &new["expires"], &new["sameSite"]), (&json!(".b.example"), &json!("https://b.example/x"), &json!(200.5), &Value::Null));
        assert_eq!(new["partitionKey"], wide["partitionKey"]);
        assert!(cookie(&wide, 201.0).is_none());
        assert!(cookie(&json!({ "name": "x", "value": "", "domain": "evil/@a" }), 0.0).is_none());
        let mut all = json!({ "cookies": [own, wide] });
        let (list, ended) = cookies(&mut all, 300.0);
        assert!(list.len() == 1 && ended == 1 && all["cookies"].is_null());
    }

    #[test]
    fn what_the_browser_kept_is_counted_by_site() {
        let wanted = [
            json!({ "name": "a", "value": "1", "path": "/", "url": "https://www.shop.example/" }),
            json!({ "name": "b", "value": "2", "path": "/", "url": "https://shop.example/", "domain": ".shop.example" }),
            json!({ "name": "c", "value": "3", "path": "/", "url": "https://news.co.uk/", "domain": ".news.co.uk" }),
        ];
        let there = json!([
            { "name": "a", "value": "1", "path": "/", "domain": "www.shop.example" }, { "name": "b", "value": "old", "path": "/", "domain": ".shop.example" },
            { "name": "c", "value": "3", "path": "/", "domain": ".news.co.uk" }
        ]);
        let sites = compare(&wanted, &there);
        assert_eq!(sites.into_iter().collect::<Vec<_>>(), [("news.co.uk".to_owned(), (1, 1)), ("shop.example".to_owned(), (2, 1))]);
        assert_eq!((site_of("mail.google.com"), site_of("127.0.0.1"), site_of("localhost")), ("google.com".into(), "127.0.0.1".into(), "localhost".into()));
    }

    #[test]
    fn bookmarks_and_history_are_made_ready() {
        let tree = json!([{ "id": "0", "children": [{ "title": "Bar", "children": [{ "title": "A", "url": "https://a.example/" }] }, { "title": "Other", "children": [] }] }]);
        assert_eq!(roots(&tree), json!([[{ "title": "A", "url": "https://a.example/" }], []]));
        assert_eq!((count_bookmarks(&tree), roots(&Value::Null)), (1, json!([])));
        let history = json!([{ "url": "https://new.example/", "lastVisitTime": 5.5 }, { "url": "chrome://settings" }, { "url": "https://old.example/", "lastVisitTime": 1 }]);
        assert_eq!(visits(&history), (vec![json!({ "url": "https://old.example/" }), json!({ "url": "https://new.example/" })], 0));
        let long: Value = (0..10_003).map(|at| json!({ "url": format!("https://{at}.example/"), "lastVisitTime": at })).collect();
        let (all, older) = visits(&long);
        assert_eq!((all.len(), older, &all[0]["url"]), (10_000, 3, &json!("https://3.example/")));
        let all = json!({ "extensions": [{ "id": "a".repeat(32), "name": "Good", "enabled": true }, { "id": "../x", "name": "Bad" }] });
        assert_eq!(extensions(&all, "edge").len(), 1);
    }
}
