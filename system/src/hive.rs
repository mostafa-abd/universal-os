//! Reads the registry of a Windows that is not running, out of its files. Nothing here writes.
//!
//! Such a file is a "hive": a first page of 4096 bytes, and then cells. A cell begins with its size,
//! which is negative while the cell is in use, and is named by its distance from the end of the first
//! page. The file can be damaged, so every number in it is only a claim: a cell that is not what it
//! should be is as good as not there, and no list is longer than the limits below.

use std::fs::{File, OpenOptions};
use std::os::unix::fs::{FileExt, OpenOptionsExt};
use std::path::Path;

const FIRST: u64 = 4096;
/// Cells are small. Larger values lie in pieces.
const LONGEST_CELL: usize = 1 << 20;
const PIECE: usize = 16344;
const LONGEST_VALUE: usize = 8 << 20;
const MOST_ITEMS: usize = 100_000;
/// Lists of keys lead to other lists, but never deeper than this.
const DEEPEST_LIST: u8 = 4;
/// Windows itself allows 512 keys inside of each other.
const DEEPEST: usize = 512;
const NOTHING: u32 = u32::MAX;

pub const TEXT: u32 = 1;
pub const TEXT_WITH_NAMES: u32 = 2;
pub const NUMBER: u32 = 4;

pub struct Hive {
    file: File,
    root: u32,
}

#[derive(Clone)]
pub struct Key<'a> {
    hive: &'a Hive,
    pub name: String,
    lists: u32,
    values: u32,
    count: usize,
}

#[derive(Debug, PartialEq)]
pub struct Value {
    /// Empty for the value without a name.
    pub name: String,
    pub kind: u32,
    pub data: Vec<u8>,
}

fn short(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn long(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn wide(bytes: &[u8]) -> String {
    String::from_utf16_lossy(&bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect::<Vec<_>>())
}

/// A name in one byte for each letter, or in two.
fn name_of(bytes: &[u8], is_small: bool) -> String {
    if is_small { bytes.iter().map(|letter| char::from(*letter)).collect() } else { wide(bytes) }
}

impl Hive {
    /// Nothing when this is not such a file.
    pub fn open(path: &Path) -> Option<Self> {
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).ok()?;
        if !file.metadata().ok()?.is_file() {
            return None;
        }
        let mut first = [0; 64];
        file.read_exact_at(&mut first, 0).ok()?;
        let hive = Hive { file, root: long(&first, 0x24).filter(|_| first.starts_with(b"regf"))? };
        hive.root()?;
        Some(hive)
    }

    fn cell(&self, at: u32) -> Option<Vec<u8>> {
        if at == NOTHING {
            return None;
        }
        let start = FIRST + u64::from(at);
        let mut size = [0; 4];
        self.file.read_exact_at(&mut size, start).ok()?;
        let size = usize::try_from(-i64::from(i32::from_le_bytes(size))).ok().filter(|size| (8..=LONGEST_CELL).contains(size))?;
        let mut bytes = vec![0; size - 4];
        self.file.read_exact_at(&mut bytes, start + 4).ok()?;
        Some(bytes)
    }

    fn key_at(&self, at: u32) -> Option<Key<'_>> {
        let cell = self.cell(at).filter(|cell| cell.starts_with(b"nk"))?;
        let name = cell.get(76..76 + usize::from(short(&cell, 72)?))?;
        let has = |count: usize, list: usize| Some(if long(&cell, count)? == 0 { NOTHING } else { long(&cell, list)? });
        Some(Key {
            hive: self,
            name: name_of(name, short(&cell, 2)? & 0x20 != 0),
            lists: has(20, 28)?,
            values: has(36, 40)?,
            count: (long(&cell, 36)? as usize).min(MOST_ITEMS),
        })
    }

    pub fn root(&self) -> Option<Key<'_>> {
        self.key_at(self.root)
    }

    /// A key by its path below the root, such as "Microsoft\Windows".
    pub fn key(&self, path: &str) -> Option<Key<'_>> {
        path.split('\\').filter(|name| !name.is_empty()).try_fold(self.root()?, |key, name| key.key(name))
    }

    /// Where the keys of a list are.
    fn places(&self, list: u32, depth: u8, all: &mut Vec<u32>) {
        let Some(cell) = self.cell(list) else { return };
        let Some(count) = short(&cell, 2) else { return };
        let step = if cell.starts_with(b"lf") || cell.starts_with(b"lh") { 8 } else { 4 };
        for at in (0..usize::from(count)).map_while(|number| long(&cell, 4 + number * step)) {
            if all.len() >= MOST_ITEMS {
                return;
            }
            if !cell.starts_with(b"ri") {
                all.push(at);
            } else if depth < DEEPEST_LIST {
                self.places(at, depth + 1, all);
            }
        }
    }

    fn data(&self, size: usize, at: u32) -> Option<Vec<u8>> {
        if size > LONGEST_VALUE {
            return None;
        }
        let cell = self.cell(at)?;
        if size <= PIECE || !cell.starts_with(b"db") {
            return Some(cell.get(..size)?.to_vec());
        }
        let list = self.cell(long(&cell, 4)?)?;
        let mut all = Vec::with_capacity(size);
        for number in 0..usize::from(short(&cell, 2)?) {
            let piece = self.cell(long(&list, number * 4)?)?;
            all.extend(&piece[..piece.len().min(PIECE).min(size - all.len())]);
        }
        (all.len() == size).then_some(all)
    }

    fn value_at(&self, at: u32) -> Option<Value> {
        let cell = self.cell(at).filter(|cell| cell.starts_with(b"vk"))?;
        let name = cell.get(20..20 + usize::from(short(&cell, 2)?))?;
        let size = long(&cell, 4)?;
        // Four bytes and less stand in the place of the number that leads to them.
        let data = if size & 0x8000_0000 != 0 { cell.get(8..8 + (size & 0x7fff_ffff) as usize).filter(|data| data.len() <= 4)?.to_vec() } else if size == 0 { Vec::new() } else { self.data(size as usize, long(&cell, 8)?)? };
        Some(Value { name: name_of(name, short(&cell, 16)? & 1 != 0), kind: long(&cell, 12)?, data })
    }
}

impl<'a> Key<'a> {
    pub fn keys(&self) -> impl Iterator<Item = Key<'a>> {
        let (hive, mut places) = (self.hive, Vec::new());
        hive.places(self.lists, 0, &mut places);
        places.into_iter().filter_map(|at| hive.key_at(at))
    }

    /// Windows does not tell small and large letters apart.
    pub fn key(&self, name: &str) -> Option<Key<'a>> {
        let name = name.to_lowercase();
        self.keys().find(|key| key.name.to_lowercase() == name)
    }

    pub fn values(&self) -> impl Iterator<Item = Value> + 'a {
        let hive = self.hive;
        let list = hive.cell(self.values).unwrap_or_default();
        (0..self.count).map_while(move |number| long(&list, number * 4)).filter_map(|at| hive.value_at(at))
    }

    pub fn value(&self, name: &str) -> Option<Value> {
        let name = name.to_lowercase();
        self.values().find(|value| value.name.to_lowercase() == name)
    }

    /// The text of a value, or an empty one.
    pub fn text(&self, name: &str) -> String {
        self.value(name).map(|value| value.text()).unwrap_or_default()
    }

    pub fn number(&self, name: &str) -> Option<u32> {
        self.value(name).filter(|value| value.kind == NUMBER).and_then(|value| long(&value.data, 0))
    }

    /// This key and all inside of it, in the form that regedit writes and reads. `path` is its full name.
    pub fn export(&self, path: &str) -> String {
        let mut out = String::from("Windows Registry Editor Version 5.00\r\n\r\n");
        let mut open = vec![(path.to_owned(), self.clone(), 0)];
        let mut count = 0;
        while let Some((path, key, depth)) = open.pop() {
            count += 1;
            if count > MOST_ITEMS {
                break;
            }
            out += &format!("[{path}]\r\n");
            for value in key.values() {
                out += &value.line();
                out += "\r\n";
            }
            out += "\r\n";
            if depth < DEEPEST {
                open.extend(key.keys().map(|inner| (format!("{path}\\{}", inner.name), inner, depth + 1)));
            }
        }
        out
    }
}

impl Value {
    pub fn text(&self) -> String {
        if ![TEXT, TEXT_WITH_NAMES].contains(&self.kind) {
            return String::new();
        }
        let text = wide(&self.data);
        text.split('\0').next().unwrap_or_default().to_owned()
    }

    /// One line of a file for regedit.
    fn line(&self) -> String {
        let quoted = |text: &str| format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""));
        let name = if self.name.is_empty() { "@".to_owned() } else { quoted(&self.name) };
        let text = self.text();
        // A line has to stay one line, and nothing behind the end of a text may get lost.
        let is_plain = self.kind == TEXT && wide(&self.data).trim_end_matches('\0') == text && !text.contains(['\r', '\n']) && self.data.len() % 2 == 0;
        let data = match long(&self.data, 0) {
            _ if is_plain => quoted(&text),
            Some(number) if self.kind == NUMBER && self.data.len() == 4 => format!("dword:{number:08x}"),
            _ => {
                let bytes = self.data.iter().map(|byte| format!("{byte:02x}")).collect::<Vec<_>>().join(",");
                if self.kind == 3 { format!("hex:{bytes}") } else { format!("hex({:x}):{bytes}", self.kind) }
            }
        };
        format!("{name}={data}")
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A key for a made-up hive.
    #[derive(Default)]
    pub struct Made {
        pub name: String,
        pub values: Vec<(String, u32, Vec<u8>)>,
        pub keys: Vec<Made>,
    }

    pub fn wide_of(text: &str) -> Vec<u8> {
        text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect()
    }

    impl Made {
        /// Puts a value to a path, and makes the keys on the way.
        pub fn put(&mut self, path: &str, name: &str, kind: u32, data: Vec<u8>) {
            let mut key = self;
            for part in path.split('\\').filter(|part| !part.is_empty()) {
                let at = key.keys.iter().position(|other| other.name == part).unwrap_or_else(|| {
                    key.keys.push(Made { name: part.into(), ..Made::default() });
                    key.keys.len() - 1
                });
                key = &mut key.keys[at];
            }
            if !name.is_empty() || !data.is_empty() {
                key.values.push((name.into(), kind, data));
            }
        }

        pub fn text(&mut self, path: &str, name: &str, text: &str) {
            self.put(path, name, TEXT, wide_of(text));
        }

        pub fn write(&self, path: &Path) {
            let mut cells = vec![0; 32];
            let root = self.add(&mut cells);
            let mut all = vec![0; FIRST as usize];
            all[..4].copy_from_slice(b"regf");
            all[0x24..0x28].copy_from_slice(&root.to_le_bytes());
            all.extend(cells);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, all).unwrap();
        }

        fn add(&self, cells: &mut Vec<u8>) -> u32 {
            let keys: Vec<u32> = self.keys.iter().map(|key| key.add(cells)).collect();
            // A list of lists, as Windows makes it for many keys.
            let lists: Vec<u32> = keys.chunks(3).map(|some| cell(cells, &[&b"lh"[..], &(some.len() as u16).to_le_bytes(), &some.iter().flat_map(|at| [*at, 0]).flat_map(u32::to_le_bytes).collect::<Vec<_>>()].concat())).collect();
            let list = match &lists[..] {
                [] => NOTHING,
                [one] => *one,
                all => cell(cells, &[&b"ri"[..], &(all.len() as u16).to_le_bytes(), &numbers(all)].concat()),
            };
            let values: Vec<u32> = self.values.iter().map(|(name, kind, data)| {
                let (size, place) = if data.len() <= 4 {
                    let mut own = data.clone();
                    own.resize(4, 0);
                    (data.len() as u32 | 0x8000_0000, u32::from_le_bytes(own.try_into().unwrap()))
                } else if data.len() <= PIECE {
                    (data.len() as u32, cell(cells, data))
                } else {
                    let pieces: Vec<u32> = data.chunks(PIECE).map(|piece| cell(cells, piece)).collect();
                    let list = cell(cells, &numbers(&pieces));
                    (data.len() as u32, cell(cells, &[&b"db"[..], &(pieces.len() as u16).to_le_bytes(), &list.to_le_bytes()].concat()))
                };
                let name: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
                cell(cells, &[&b"vk"[..], &(name.len() as u16).to_le_bytes(), &size.to_le_bytes(), &place.to_le_bytes(), &kind.to_le_bytes(), &[0; 4], &name].concat())
            }).collect();
            let list_of_values = if values.is_empty() { NOTHING } else { cell(cells, &numbers(&values)) };
            let mut own = vec![0; 76];
            own[..2].copy_from_slice(b"nk");
            for (at, number) in [(20, keys.len() as u32), (28, list), (36, values.len() as u32), (40, list_of_values)] {
                own[at..at + 4].copy_from_slice(&number.to_le_bytes());
            }
            let name: Vec<u8> = self.name.encode_utf16().flat_map(u16::to_le_bytes).collect();
            own[72..74].copy_from_slice(&(name.len() as u16).to_le_bytes());
            own.extend(name);
            cell(cells, &own)
        }
    }

    fn numbers(all: &[u32]) -> Vec<u8> {
        all.iter().flat_map(|number| number.to_le_bytes()).collect()
    }

    fn cell(cells: &mut Vec<u8>, bytes: &[u8]) -> u32 {
        let at = cells.len() as u32;
        let size = (bytes.len() + 4).next_multiple_of(8);
        cells.extend((-(size as i32)).to_le_bytes());
        cells.extend(bytes);
        cells.resize(at as usize + size, 0);
        at
    }

    fn place(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("hive-{name}-{}", std::process::id()))
    }

    fn sample() -> Made {
        let mut made = Made { name: "ROOT".into(), ..Made::default() };
        made.text("Software\\Trial Notes", "Colour", "blue");
        made.text("Software\\Trial Notes\\لغة", "", "C:\\Users\\\"Mona\"");
        made.put("Software\\Trial Notes", "Size", NUMBER, vec![1, 2, 0, 0]);
        made.put("Software\\Trial Notes", "Large", 3, (0..40_000u32).map(|number| number as u8).collect());
        made.put("Software\\Trial Notes", "Lines", TEXT, wide_of("one\r\ntwo"));
        for number in 0..20 {
            made.text(&format!("Software\\Many\\{number}"), "Name", &number.to_string());
        }
        made
    }

    #[test]
    fn keys_and_values_are_read() {
        let file = place("read");
        sample().write(&file);
        let hive = Hive::open(&file).unwrap();
        let key = hive.key("software\\TRIAL notes").unwrap();
        assert_eq!((key.text("colour"), key.number("Size"), key.text("Size")), ("blue".into(), Some(513), String::new()));
        assert_eq!(key.value("Large").unwrap().data, (0..40_000u32).map(|number| number as u8).collect::<Vec<_>>());
        assert_eq!(hive.key("Software\\Many").unwrap().keys().map(|key| key.text("Name")).collect::<Vec<_>>(), (0..20).map(|number| number.to_string()).collect::<Vec<_>>());
        assert!(hive.key("Software\\Nothing").is_none());
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn a_key_becomes_a_file_for_regedit() {
        let file = place("export");
        let mut made = sample();
        made.keys[0].keys[0].values.retain(|(name, ..)| name != "Large");
        made.write(&file);
        let hive = Hive::open(&file).unwrap();
        let text = hive.key("Software\\Trial Notes").unwrap().export("HKEY_CURRENT_USER\\Software\\Trial Notes");
        let lines: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
        assert_eq!(lines, [
            "Windows Registry Editor Version 5.00",
            "[HKEY_CURRENT_USER\\Software\\Trial Notes]",
            "\"Colour\"=\"blue\"",
            "\"Size\"=dword:00000201",
            "\"Lines\"=hex(1):6f,00,6e,00,65,00,0d,00,0a,00,74,00,77,00,6f,00,00,00",
            "[HKEY_CURRENT_USER\\Software\\Trial Notes\\لغة]",
            "@=\"C:\\\\Users\\\\\\\"Mona\\\"\"",
        ]);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn a_damaged_file_ends_the_reading_and_nothing_else() {
        let file = place("damaged");
        sample().write(&file);
        let good = std::fs::read(&file).unwrap();
        assert!(Hive::open(Path::new("/dev/null")).is_none());
        // Every part of the file once with other numbers, also with lists that lead back to themselves.
        for at in (0..good.len().min(12_000)).step_by(7) {
            for wrong in [0u32, 32, 0x7fff_ffff, u32::MAX] {
                let mut bytes = good.clone();
                let end = (at + 4).min(bytes.len());
                bytes[at..end].copy_from_slice(&wrong.to_le_bytes()[..end - at]);
                std::fs::write(&file, &bytes).unwrap();
                if let Some(key) = Hive::open(&file).as_ref().and_then(|hive| hive.key("Software")) {
                    assert!(key.keys().take(100).map(|key| key.values().count()).sum::<usize>() < 1_000);
                }
            }
        }
        std::fs::write(&file, &good[..good.len() / 2]).unwrap();
        let _ = Hive::open(&file).map(|hive| hive.key("Software").map(|key| key.export("X").len()));
        std::fs::remove_file(file).unwrap();
    }

    /// Files of a real Windows, by hand: HIVE=/path/to/file cargo test real_file -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_file() {
        let hive = Hive::open(Path::new(&std::env::var("HIVE").unwrap())).expect("a hive");
        println!("{}", hive.root().unwrap().export("ROOT"));
    }
}
