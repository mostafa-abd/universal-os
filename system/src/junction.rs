//! Where a link of Windows leads, as it is written on the drive. ntfs-3g shows its links with the place
//! where the drive was opened first. While somebody still holds that one, a second place shows the
//! same links, and they seem to lead out of the drive. Also what else only Windows notes about an item.

use std::os::unix::ffi::OsStrExt;
use std::path::Path;

const KEY: &std::ffi::CStr = c"system.ntfs_reparse_data";
const ATTRIBUTES: &std::ffi::CStr = c"system.ntfs_attrib";
/// Hidden, and of the system. Windows does not show such an item, also not among the hidden ones.
const NOT_SHOWN: u32 = 0x6;
const JUNCTION: u32 = 0xA000_0003;
const SYMLINK: u32 = 0xA000_000C;

fn noted(item: &Path, key: &std::ffi::CStr) -> Option<Vec<u8>> {
    let path = std::ffi::CString::new(item.as_os_str().as_bytes()).ok()?;
    let mut data = vec![0u8; 16 << 10];
    let size = unsafe { libc::lgetxattr(path.as_ptr(), key.as_ptr(), data.as_mut_ptr().cast(), data.len()) };
    data.truncate(usize::try_from(size).ok()?);
    Some(data)
}

/// The letter of the drive in capitals, and the path on it in small letters.
pub fn target(link: &Path) -> Option<(char, Vec<String>)> {
    read(&noted(link, KEY)?)
}

/// Windows has folders at the top of its drive with names that a person uses too: "Boot" and
/// "Recovery". It hides its own ones. Anything else counts as made by the person.
pub fn is_shown(name: &str, item: &Path) -> bool {
    let is_hidden = || noted(item, ATTRIBUTES).and_then(|bits| Some(u32::from_ne_bytes(bits.try_into().ok()?))).is_some_and(|bits| bits & NOT_SHOWN == NOT_SHOWN);
    ["boot", "recovery"].contains(&name.to_lowercase().as_str()) && !is_hidden()
}

fn read(data: &[u8]) -> Option<(char, Vec<String>)> {
    let short = |at: usize| Some(usize::from(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?)));
    let names = match u32::from_le_bytes(data.get(..4)?.try_into().ok()?) {
        JUNCTION => 16,
        SYMLINK => 20,
        _ => return None,
    };
    let start = names + short(8)?;
    let bytes = data.get(start..start + short(10)?)?;
    let text = String::from_utf16(&bytes.chunks_exact(2).map(|two| u16::from_le_bytes([two[0], two[1]])).collect::<Vec<_>>()).ok()?;
    let mut parts = text.strip_prefix(r"\??\")?.split('\\');
    let letter = parts.next()?.strip_suffix(':').filter(|letter| letter.len() == 1)?.chars().next()?;
    let parts: Vec<String> = parts.filter(|part| !part.is_empty()).map(str::to_lowercase).collect();
    let is_plain = letter.is_ascii_alphabetic() && !parts.iter().any(|part| part == "." || part == "..");
    is_plain.then_some((letter.to_ascii_uppercase(), parts))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(tag: u32, to: &str) -> Vec<u8> {
        let name: Vec<u8> = to.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let size = name.len() as u16;
        let head = [0, size, size + 2, 0].into_iter().flat_map(u16::to_le_bytes);
        let more = if tag == SYMLINK { vec![0; 4] } else { Vec::new() };
        tag.to_le_bytes().into_iter().chain([0; 4]).chain(head).chain(more).chain(name).chain([0; 4]).collect()
    }

    #[test]
    fn a_link_says_where_it_leads() {
        let read = |tag, to| read(&data(tag, to)).map(|(letter, names)| format!("{letter} {}", names.join("/")));
        assert_eq!(read(JUNCTION, r"\??\C:\Users\Sam\Music").as_deref(), Some("C users/sam/music"));
        assert_eq!(read(JUNCTION, r"\??\d:\Films\").as_deref(), Some("D films"));
        assert_eq!(read(SYMLINK, r"\??\C:\فيديو").as_deref(), Some("C فيديو"));
        for unclear in [r"\??\Volume{1234}\x", r"..\Music", r"\??\C:\Users\..\x", r"\??\UNC\server\x", ""] {
            assert_eq!(read(JUNCTION, unclear), None, "{unclear}");
        }
        assert_eq!(read(0x9000_601A, r"\??\C:\x"), None);
    }

    #[test]
    fn damaged_data_leads_nowhere() {
        let whole = data(JUNCTION, r"\??\C:\Users");
        for size in 0..whole.len() - 4 {
            assert_eq!(read(&whole[..size]), None, "{size}");
        }
    }

    /// The link of a drive that UOS_LINK names, made by a script.
    #[test]
    #[ignore = "reads the link that UOS_LINK names"]
    fn trial() {
        let link = std::env::var("UOS_LINK").unwrap();
        println!("{:?} {}", target(Path::new(&link)), is_shown("Boot", Path::new(&link)));
    }
}
