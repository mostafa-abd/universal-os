//! The folder `locked` of a package: files that open an account, closed with the password that the
//! person chose in Windows. Their names stand only in the closed index. The checksum of a whole file
//! (HMAC) is compared before a byte of it is opened. What is opened goes straight to its place, and
//! passwords and tokens stay in memory.
//!
//! Each file: "UOSLOCK1", 16 bytes of salt, 16 bytes to start with, AES-256-CBC, 32 bytes HMAC-SHA256
//! over everything before it. One salt for all of them.

use super::package::{at_home, open_plain, safe, Package};
use super::pipe::{forget, wipe};
use super::place;
use crate::files::why;
use crate::run::Answer;
use crate::secrets::aes::{Aes, Block};
use ring::{digest, hmac, pbkdf2};
use serde_json::Value;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};

const START: &[u8] = b"UOSLOCK1";
const HEAD: usize = 40;
const TAG: usize = 32;
const FOLDER: &str = "locked";
/// The index, a token or a file with passwords. Everything else is never in memory as a whole.
const LARGEST: u64 = 64 << 20;

const WRONG: &str = "This password does not open the protected items, or they are damaged";
const DAMAGED: &str = "This protected item is damaged";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    File,
    /// What `gh auth token` said in Windows.
    Token,
    /// Passwords that the person exported from a browser.
    Passwords,
}

#[derive(Debug)]
pub struct Item {
    pub blob: String,
    pub program: String,
    pub kind: Kind,
    /// The folder of the profile, for browsers.
    pub folder: String,
    pub from: String,
    pub to: Option<PathBuf>,
    pub size: u64,
    pub sum: String,
}

impl Item {
    /// What names no profile belongs to the first one.
    pub fn profile(&self) -> &str {
        if self.folder.is_empty() { "Default" } else { &self.folder }
    }
}

struct Keys([u8; 64]);

impl Drop for Keys {
    fn drop(&mut self) {
        wipe(&mut self.0);
    }
}

pub struct Locked {
    keys: Keys,
    salt: [u8; 16],
    root: PathBuf,
    pub items: Vec<Item>,
}

pub fn is_there(package: &Package) -> bool {
    package.root.join(FOLDER).join("index").symlink_metadata().is_ok()
}

/// The name of the folder of a profile, such as "Default" or "Profile 1".
pub fn is_profile(name: &str) -> bool {
    !name.starts_with('.') && name.len() < 60 && !name.contains(char::is_control) && safe(name).is_some_and(|path| path.components().count() == 1)
}

fn read_item(value: &Value) -> Option<Item> {
    let word = |name: &str| value[name].as_str().unwrap_or_default().to_owned();
    let kind = match value["kind"].as_str() {
        None | Some("file") => Kind::File,
        Some("token") => Kind::Token,
        Some("passwords") => Kind::Passwords,
        _ => return None,
    };
    let item = Item {
        blob: word("blob"), program: word("program"), kind, folder: word("folder"), from: word("from"),
        to: if value["to"].is_null() { None } else { Some(at_home(value["to"].as_str()?)?) },
        size: value["bytes"].as_u64()?, sum: word("sha256").to_ascii_lowercase(),
    };
    let is_number = (1..=9).contains(&item.blob.len()) && item.blob.bytes().all(|letter| letter.is_ascii_digit());
    let is_good = is_number && item.sum.len() == 64 && (item.folder.is_empty() || is_profile(&item.folder)) && (kind != Kind::File || item.to.is_some());
    is_good.then_some(item)
}

impl Locked {
    pub fn open(package: &Package, password: &str) -> Answer<Self> {
        Self::open_with(&package.root.join(FOLDER), password, super::signin::ROUNDS)
    }

    fn open_with(root: &Path, password: &str, rounds: u32) -> Answer<Self> {
        let mut head = [0; HEAD];
        open_plain(&root.join("index")).and_then(|mut file| file.read_exact(&mut head)).map_err(|_| WRONG)?;
        let salt: [u8; 16] = head[8..24].try_into().unwrap_or_default();
        let mut keys = Keys([0; 64]);
        pbkdf2::derive(pbkdf2::PBKDF2_HMAC_SHA256, NonZeroU32::new(rounds).unwrap_or(NonZeroU32::MIN), &salt, password.as_bytes(), &mut keys.0);
        let mut new = Locked { keys, salt, root: root.to_owned(), items: Vec::new() };
        let mut index = new.content("index").map_err(|reason| if reason == DAMAGED { WRONG.to_owned() } else { reason })?;
        let value = serde_json::from_slice::<Value>(&index).map_err(|_| DAMAGED);
        wipe(&mut index);
        let value = value?;
        if value["version"] != 1 {
            forget(value);
            return Err("This package was created by a newer version. Please update Universal OS first".into());
        }
        let items: Option<Vec<Item>> = value["files"].as_array().map(Vec::as_slice).unwrap_or_default().iter().map(read_item).collect();
        forget(value);
        new.items = items.ok_or("This package is damaged or contains a path that is not safe")?;
        let names: std::collections::HashSet<&str> = new.items.iter().map(|item| item.blob.as_str()).collect();
        if names.len() == new.items.len() { Ok(new) } else { Err(DAMAGED.into()) }
    }

    /// Compares a whole file with its HMAC. After it, the file stands at the first closed byte.
    fn check(&self, name: &str) -> Answer<(File, Block, u64)> {
        let mut file = open_plain(&self.root.join(name)).map_err(why)?;
        let size = file.metadata().map_err(why)?.len();
        let closed = size.checked_sub((HEAD + TAG) as u64).filter(|closed| *closed > 0 && closed % 16 == 0).ok_or(DAMAGED)?;
        let mut head = [0; HEAD];
        file.read_exact(&mut head).map_err(why)?;
        if !head.starts_with(START) || head[8..24] != self.salt {
            return Err(DAMAGED.into());
        }
        let mut sum = hmac::Context::with_key(&hmac::Key::new(hmac::HMAC_SHA256, &self.keys.0[32..]));
        sum.update(&head);
        each_part(&mut file, closed, |part| { sum.update(part); Ok(()) })?;
        let mut tag = [0; TAG];
        file.read_exact(&mut tag).map_err(why)?;
        let is_right = sum.sign().as_ref().iter().zip(tag).fold(0, |all, (one, other)| all | (one ^ other)) == 0;
        if !is_right {
            return Err(DAMAGED.into());
        }
        file.seek(SeekFrom::Start(HEAD as u64)).map_err(why)?;
        Ok((file, head[24..].try_into().unwrap_or_default(), closed))
    }

    /// Opens a file and passes on its content in parts.
    fn read(&self, name: &str, out: &mut dyn FnMut(&[u8]) -> Answer<()>) -> Answer<()> {
        let (mut file, mut before, closed) = self.check(name)?;
        let aes = Aes::new(&self.keys.0[..32]);
        let mut left = closed;
        each_part(&mut file, closed, |part| {
            for block in part.chunks_exact_mut(16) {
                let now: Block = (&*block).try_into().unwrap_or_default();
                let mut open = now;
                aes.open(&mut open);
                block.iter_mut().zip(open.iter().zip(before)).for_each(|(byte, (one, old))| *byte = one ^ old);
                before = now;
            }
            left -= part.len() as u64;
            let mut end = part.len();
            if left == 0 {
                // The last block says how much of it was filled up.
                let filled = usize::from(part[end - 1]);
                if !(1..=16).contains(&filled) || part[end - filled..].iter().any(|byte| usize::from(*byte) != filled) {
                    return Err(DAMAGED.into());
                }
                end -= filled;
            }
            out(&part[..end])
        })
    }

    fn content(&self, name: &str) -> Answer<Vec<u8>> {
        let size = self.root.join(name).symlink_metadata().map_err(why)?.len();
        if size > LARGEST {
            return Err(DAMAGED.into());
        }
        // Large enough from the start, so that no copy of it is left behind in memory.
        let mut all = Vec::with_capacity(size as usize);
        let done = self.read(name, &mut |part| { all.extend_from_slice(part); Ok(()) });
        if done.is_err() {
            wipe(&mut all);
        }
        done.map(|()| all)
    }

    /// A token or passwords. Whoever takes them has to wipe them.
    pub fn secret(&self, item: &Item) -> Answer<Vec<u8>> {
        let mut all = self.content(&item.blob)?;
        if crate::sealed::hex(digest::digest(&digest::SHA256, &all).as_ref()) == item.sum {
            return Ok(all);
        }
        wipe(&mut all);
        Err(DAMAGED.into())
    }

    /// Puts a file in its place. What was there is set aside.
    pub fn put(&self, item: &Item, to: &Path) -> Answer<()> {
        place::put_with(to, item.size, &item.sum, &mut |out| self.read(&item.blob, out)).map(drop)
    }
}

fn each_part(file: &mut File, size: u64, mut work: impl FnMut(&mut [u8]) -> Answer<()>) -> Answer<()> {
    let mut room = vec![0; 1 << 20];
    let mut left = size;
    let mut done = Ok(());
    while left > 0 && done.is_ok() {
        let next = left.min(room.len() as u64) as usize;
        done = file.read_exact(&mut room[..next]).map_err(why).and_then(|()| work(&mut room[..next]));
        left -= next as u64;
    }
    wipe(&mut room);
    done
}

#[cfg(test)]
pub mod tests {
    use super::super::package::tests::Made;
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    /// Closes a file as Windows does. The tests use one round, because each takes time.
    pub fn close(plain: &[u8], password: &str, start: u8) -> Vec<u8> {
        let mut keys = [0; 64];
        pbkdf2::derive(pbkdf2::PBKDF2_HMAC_SHA256, NonZeroU32::MIN, &[7; 16], password.as_bytes(), &mut keys);
        let mut all = [START, &[7; 16], &[start; 16], &Aes::new(&keys[..32]).close_text([start; 16], plain)].concat();
        let tag = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &keys[32..]), &all);
        all.extend_from_slice(tag.as_ref());
        all
    }

    pub fn entry(blob: &str, program: &str, to: Option<&str>, plain: &[u8], more: Value) -> Value {
        let mut one = json!({ "blob": blob, "program": program, "from": format!("C:\\{blob}"), "to": to, "bytes": plain.len(), "sha256": crate::sealed::hex(digest::digest(&digest::SHA256, plain).as_ref()) });
        more.as_object().into_iter().flatten().for_each(|(key, value)| one[key] = value.clone());
        one
    }

    /// Writes the folder and opens it.
    pub fn folder(root: &Path, files: &[(Value, &[u8])]) -> Answer<Locked> {
        fs::create_dir_all(root).unwrap();
        let index = json!({ "version": 1, "files": files.iter().map(|(entry, _)| entry.clone()).collect::<Vec<_>>() });
        fs::write(root.join("index"), close(index.to_string().as_bytes(), "right", 1)).unwrap();
        for (at, (entry, plain)) in files.iter().enumerate() {
            fs::write(root.join(entry["blob"].as_str().unwrap()), close(plain, "right", at as u8 + 2)).unwrap();
        }
        Locked::open_with(root, "right", 1)
    }

    #[test]
    fn protected_files_come_out_as_they_were() {
        let made = Made::new("locked", &json!({ "version": 1 }), &[]);
        let root = made.0.join("locked");
        // Longer than one part, and one that fills its last block, and an empty one.
        let long: Vec<u8> = (0..(1 << 20) + 5).map(|at| (at % 251) as u8).collect();
        let files: [(&str, &[u8]); 3] = [("0001", &long), ("0002", &[9; 32]), ("0003", b"")];
        let entries: Vec<(Value, &[u8])> = files.iter().map(|(blob, plain)| (entry(blob, "git", Some("~/.ssh/id"), plain, json!({})), *plain)).collect();
        let locked = folder(&root, &entries).unwrap();
        for (item, (_, plain)) in locked.items.iter().zip(files) {
            let to = made.home().join("keys").join(&item.blob);
            locked.put(item, &to).unwrap();
            assert_eq!(fs::read(&to).unwrap(), plain);
            assert_eq!(to.metadata().unwrap().permissions().mode() & 0o777, 0o600);
            assert_eq!(to.parent().unwrap().metadata().unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(locked.secret(item).unwrap(), plain);
        }
        fs::write(made.home().join("keys/0002"), "own").unwrap();
        locked.put(&locked.items[1], &made.home().join("keys/0002")).unwrap();
        assert_eq!(fs::read(made.home().join("keys/0002.before-move")).unwrap(), b"own");
    }

    #[test]
    fn a_changed_file_is_never_opened() {
        let made = Made::new("locked-bad", &json!({ "version": 1 }), &[]);
        let root = made.0.join("locked");
        let locked = folder(&root, &[(entry("0001", "git", Some("~/.ssh/id"), b"key", json!({})), b"key")]).unwrap();
        assert_eq!(Locked::open_with(&root, "wrong", 1).err().unwrap(), WRONG);
        let good = fs::read(root.join("0001")).unwrap();
        for at in [0, 10, 30, 45, good.len() - 1] {
            let mut bad = good.clone();
            bad[at] ^= 1;
            fs::write(root.join("0001"), bad).unwrap();
            let mut heard = 0;
            assert!(locked.read("0001", &mut |_| { heard += 1; Ok(()) }).is_err() && heard == 0, "{at}");
        }
        for short in [0, 40, 72, good.len() - 16] {
            fs::write(root.join("0001"), &good[..short]).unwrap();
            assert!(locked.put(&locked.items[0], &made.home().join("id")).is_err());
        }
        // Closed with the right password, but not what the index says.
        fs::write(root.join("0001"), close(b"other", "right", 9)).unwrap();
        assert!(locked.put(&locked.items[0], &made.home().join("id")).is_err());
        assert_eq!(fs::read_dir(made.home()).unwrap().count(), 0);
    }

    #[test]
    fn an_index_that_leads_out_is_refused() {
        let made = Made::new("locked-out", &json!({ "version": 1 }), &[]);
        let try_it = |more: Value| folder(&made.0.join("locked"), &[(entry("0001", "git", Some("~/a"), b"x", more), b"x")]).is_ok();
        assert!(try_it(json!({})) && try_it(json!({ "kind": "token", "to": null })));
        for bad in [json!({ "to": "~/../x" }), json!({ "to": "/etc/x" }), json!({ "to": null }), json!({ "folder": "../x" }), json!({ "kind": "other" }), json!({ "sha256": "0" })] {
            assert!(!try_it(bad.clone()), "{bad}");
        }
    }
}
