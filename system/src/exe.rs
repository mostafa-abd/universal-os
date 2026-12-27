//! Finds the name and the icon inside a Windows program (.exe). The file comes from anywhere, so
//! every place and size in it is checked, and only small parts of it are read.
//!
//! The format: https://learn.microsoft.com/windows/win32/debug/pe-format

use std::fs::File;
use std::os::unix::fs::FileExt;

const ICON: u32 = 3;
const ICON_GROUP: u32 = 14;
const VERSION: u32 = 16;
const LARGEST: usize = 2_000_000;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

pub struct Exe {
    file: File,
}

struct Section {
    address: u32,
    size: u32,
    place: u32,
}

struct Resources {
    sections: Vec<Section>,
    base: u64,
}

fn short(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at.checked_add(2)?)?.try_into().ok()?))
}

fn long(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

/// Where in the file something is that the program sees at this address.
fn place_of(sections: &[Section], address: u32) -> Option<u64> {
    let inside = |section: &&Section| address >= section.address && address - section.address < section.size;
    let section = sections.iter().find(inside)?;
    Some(u64::from(section.place) + u64::from(address - section.address))
}

impl Exe {
    pub fn new(file: File) -> Self {
        Exe { file }
    }

    fn take(&self, at: u64, size: usize) -> Option<Vec<u8>> {
        if size > LARGEST {
            return None;
        }
        let mut bytes = vec![0; size];
        self.file.read_exact_at(&mut bytes, at).ok()?;
        Some(bytes)
    }

    fn resources(&self) -> Option<Resources> {
        let start = self.take(0, 64)?;
        if !start.starts_with(b"MZ") {
            return None;
        }
        let at = u64::from(long(&start, 60)?);
        let head = self.take(at, 26)?;
        if !head.starts_with(b"PE\0\0") {
            return None;
        }
        let size = short(&head, 20)?;
        let options = self.take(at + 24, size.into())?;
        // The list of tables is further back in 64-bit programs. The third table has the resources.
        let tables = if short(&options, 0)? == 0x20B { 112 } else { 96 };
        let address = long(&options, tables + 16)?;
        let count = usize::from(short(&head, 6)?).min(96);
        let table = self.take(at + 24 + u64::from(size), count * 40)?;
        let section = |row: &[u8]| Some(Section { address: long(row, 12)?, size: long(row, 16)?, place: long(row, 20)? });
        let sections: Vec<Section> = table.chunks_exact(40).filter_map(section).collect();
        let base = place_of(&sections, address)?;
        Some(Resources { sections, base })
    }

    /// The entries of one folder in the tree of resources: number, and where it goes on.
    fn entries(&self, tree: &Resources, at: u32) -> Option<Vec<(u32, u32)>> {
        let start = tree.base + u64::from(at & 0x7FFF_FFFF);
        let head = self.take(start, 16)?;
        let count = usize::from(short(&head, 12)?) + usize::from(short(&head, 14)?);
        let rows = self.take(start + 16, count.min(4096) * 8)?;
        rows.chunks_exact(8).map(|row| Some((long(row, 0)?, long(row, 4)?))).collect()
    }

    /// Reads the resource with this number, or the first one of its kind.
    fn resource(&self, tree: &Resources, kind: u32, number: Option<u32>) -> Option<Vec<u8>> {
        let (_, kinds) = self.entries(tree, 0)?.into_iter().find(|(id, _)| *id == kind)?;
        let (_, languages) = self.entries(tree, kinds)?.into_iter().find(|(id, _)| number.is_none_or(|number| *id == number))?;
        let (_, data) = *self.entries(tree, languages)?.first()?;
        let about = self.take(tree.base + u64::from(data & 0x7FFF_FFFF), 8)?;
        self.take(place_of(&tree.sections, long(&about, 0)?)?, long(&about, 4)? as usize)
    }

    /// The largest icon, as a file for the shell: how its name ends, and what is in it.
    pub fn icon(&self) -> Option<(&'static str, Vec<u8>)> {
        let tree = self.resources()?;
        let group = self.resource(&tree, ICON_GROUP, None)?;
        let count = usize::from(short(&group, 4)?);
        let rows = group.get(6..)?.chunks_exact(14).take(count);
        // A width of 0 means 256.
        let best = rows.max_by_key(|row| (row[0].wrapping_sub(1), short(row, 6)))?;
        let picture = self.resource(&tree, ICON, Some(short(best, 12)?.into()))?;
        if picture.starts_with(PNG) {
            return Some(("png", picture));
        }
        if long(&picture, 0)? != 40 {
            return None;
        }
        // Any other icon needs the short head that it has in a file of its own. Some programs name a wrong
        // size in their list, so it comes from the picture, where the height counts its mask too.
        let (width, height) = (long(&picture, 4)?, long(&picture, 8)? / 2);
        let mut file = vec![0, 0, 1, 0, 1, 0, width as u8, height as u8];
        file.extend(&best[2..8]);
        file.extend((picture.len() as u32).to_le_bytes());
        file.extend(22u32.to_le_bytes());
        file.extend(picture);
        Some(("ico", file))
    }

    /// What the program calls itself, such as "PuTTY".
    pub fn name(&self) -> Option<String> {
        let about = self.resource(&self.resources()?, VERSION, None)?;
        ["ProductName", "FileDescription"].iter().find_map(|key| version_text(&about, key))
    }
}

/// Finds a text by its key. Each has its size in front: whole size, letters, kind, key, text.
fn version_text(about: &[u8], key: &str) -> Option<String> {
    let key: Vec<u8> = key.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
    let at = about.windows(key.len()).position(|part| part == key)?;
    let count = usize::from(short(about, at.checked_sub(4)?)?);
    let start = (at + key.len()).next_multiple_of(4);
    let letters = about.get(start..)?.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]]));
    let letters: Vec<u16> = letters.take(count.min(200)).take_while(|letter| *letter != 0).collect();
    let text = String::from_utf16_lossy(&letters).trim().to_owned();
    (!text.is_empty()).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(bytes: &mut Vec<u8>, at: usize, part: &[u8]) {
        if bytes.len() < at + part.len() {
            bytes.resize(at + part.len(), 0);
        }
        bytes[at..at + part.len()].copy_from_slice(part);
    }

    fn numbers(all: &[u32]) -> Vec<u8> {
        all.iter().flat_map(|number| number.to_le_bytes()).collect()
    }

    /// A program with one section at 0x200 that is seen at 0x1000: an icon, its group, a version.
    fn program(picture: &[u8], wide: bool) -> Vec<u8> {
        let mut exe = b"MZ".to_vec();
        put(&mut exe, 60, &numbers(&[64]));
        put(&mut exe, 64, b"PE\0\0");
        put(&mut exe, 70, &[1, 0]);
        put(&mut exe, 84, &[0xF0, 0]);
        put(&mut exe, 88, &if wide { [0x0B, 2] } else { [0x0B, 1] });
        put(&mut exe, 88 + if wide { 112 } else { 96 } + 16, &numbers(&[0x1000, 0x1000]));
        put(&mut exe, 88 + 0xF0 + 8, &numbers(&[0x1000, 0x1000, 0x1000, 0x200]));
        let mut version = vec![0; 6];
        version[2] = 8;
        version.extend("ProductName\0".encode_utf16().flat_map(u16::to_le_bytes));
        version.extend([0, 0]);
        version.extend("My Tool\0".encode_utf16().flat_map(u16::to_le_bytes));
        let mut group = vec![0, 0, 1, 0, 2, 0];
        group.extend([16, 16, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 9, 0]);
        group.extend([0, 0, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 7, 0]);
        put(&mut exe, 0x200 + 12, &[0, 0, 3, 0]);
        for (i, (kind, id, data)) in [(ICON, 7, picture), (ICON_GROUP, 1, &group), (VERSION, 1, &version)].into_iter().enumerate() {
            let (i, place) = (i as u32, 0x100 + 0x100 * i as u32);
            put(&mut exe, 0x210 + 8 * i as usize, &numbers(&[kind, 0x8000_0000 | place]));
            for (step, id, next) in [(0, id, 0x8000_0000 | (place + 0x20)), (0x20, 1033, place + 0x40)] {
                put(&mut exe, (0x200 + place + step + 14) as usize, &[1, 0]);
                put(&mut exe, (0x200 + place + step + 16) as usize, &numbers(&[id, next]));
            }
            put(&mut exe, (0x240 + place) as usize, &numbers(&[0x1000 + place + 0x50, data.len() as u32]));
            put(&mut exe, (0x250 + place) as usize, data);
        }
        put(&mut exe, 0x1200, &[0]);
        exe
    }

    fn open(bytes: &[u8], name: &str) -> Exe {
        let path = std::env::temp_dir().join(format!("uos-exe-{name}-{}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        let file = File::open(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        Exe::new(file)
    }

    #[test]
    fn the_largest_icon_and_the_name_are_found() {
        let png = [PNG, b"picture"].concat();
        for wide in [true, false] {
            let exe = open(&program(&png, wide), "png");
            assert_eq!(exe.icon(), Some(("png", png.clone())));
            assert_eq!(exe.name().as_deref(), Some("My Tool"));
        }
        // The list says 32 × 0 points.
        let old = [numbers(&[40, 48, 96]), vec![5; 60]].concat();
        let (end, file) = open(&program(&old, true), "ico").icon().unwrap();
        assert_eq!((end, &file[..8], &file[22..]), ("ico", &[0, 0, 1, 0, 1, 0, 48, 48][..], &old[..]));
        assert_eq!(open(&program(b"something else", true), "none").icon(), None);
    }

    #[test]
    fn damaged_programs_do_no_harm() {
        let good = program(&[PNG, b"picture"].concat(), true);
        for size in (0..good.len()).step_by(7) {
            let exe = open(&good[..size], "cut");
            let _ = (exe.icon(), exe.name());
        }
        for at in (0..0x500).filter(|at| good[*at] != 0) {
            for value in [0, 0x7F, 0xFF] {
                let mut bad = good.clone();
                bad[at..at + 4].fill(value);
                let exe = open(&bad, "bad");
                let _ = (exe.icon(), exe.name());
            }
        }
        assert_eq!(open(b"", "empty").icon(), None);
    }
}
