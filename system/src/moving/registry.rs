//! The part of the registry of Windows that belongs to a program, made ready for the space that the
//! program gets here: only settings of programs, and with the places that the files have now.

/// Windows writes these files as UTF-16, and older ones in the letters of one country.
fn text(bytes: &[u8]) -> String {
    match bytes {
        [0xff, 0xfe, rest @ ..] => String::from_utf16_lossy(&rest.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect::<Vec<_>>()),
        [0xef, 0xbb, 0xbf, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(),
    }
}

/// Where a key of a program is on the drive of Windows: the file, the path of the key in it, and its
/// whole name. Only for the two places that hold settings of programs.
pub fn place_of(key: &str, drive: char, user: &str) -> Option<(String, String, String)> {
    let (root, inside) = key.split_once('\\')?;
    let (start, rest) = inside.split_once('\\')?;
    if !start.eq_ignore_ascii_case("software") {
        return None;
    }
    match root.to_ascii_uppercase().as_str() {
        "HKCU" if !user.is_empty() => Some((format!("{}\\NTUSER.DAT", user.trim_end_matches('\\')), inside.to_owned(), format!("HKEY_CURRENT_USER\\{inside}"))),
        "HKLM" => Some((format!("{drive}:\\Windows\\System32\\config\\SOFTWARE"), rest.to_owned(), format!("HKEY_LOCAL_MACHINE\\{inside}"))),
        _ => None,
    }
}

/// Settings of programs, and nothing that changes Windows itself or starts something with it.
fn is_wanted(key: &str) -> bool {
    let key = key.to_lowercase();
    let is_software = ["hkey_current_user\\software\\", "hkey_local_machine\\software\\"].iter().any(|start| key.starts_with(start));
    let is_system = ["\\microsoft\\windows\\", "\\microsoft\\windows nt\\", "\\policies\\", "\\classes\\"].iter().any(|part| format!("{key}\\").contains(part));
    is_software && !is_system
}

/// Replaces a text without looking at capital letters. Both are plain paths.
fn swap(line: &str, from: &str, to: &str) -> String {
    let (small, from) = (line.to_ascii_lowercase(), from.to_ascii_lowercase());
    let (mut out, mut at) = (String::new(), 0);
    while let Some(found) = small[at..].find(&from).filter(|_| !from.is_empty()) {
        let (start, end) = (at + found, at + found + from.len());
        out += &line[at..start];
        // "C:\Games\Ab" is not a part of "C:\Games\Abc".
        let is_whole = small[end..].chars().next().is_none_or(|next| !next.is_alphanumeric());
        out += if is_whole { to } else { &line[start..end] };
        at = end;
    }
    out + &line[at..]
}

/// One file for regedit out of all of them. `places` are pairs of old and new paths, as people write
/// them. Nothing when no setting is left.
pub fn join(files: &[Vec<u8>], places: &[(String, String)]) -> Option<Vec<u8>> {
    let mut places: Vec<(String, String)> = places.iter().map(|(from, to)| (from.replace('\\', "\\\\"), to.replace('\\', "\\\\"))).collect();
    // The longest first, because one can be inside another one.
    places.sort_by_key(|(from, _)| std::cmp::Reverse(from.len()));
    let mut out = String::new();
    for file in files {
        let mut is_on = false;
        for line in text(file).lines() {
            if let Some(key) = line.strip_prefix('[') {
                // A line with "-" at the start deletes a key.
                is_on = key.strip_suffix(']').is_some_and(is_wanted);
            }
            if is_on {
                out += &places.iter().fold(line.to_owned(), |line, (from, to)| swap(&line, from, to));
                out += "\r\n";
            }
        }
    }
    if out.is_empty() {
        return None;
    }
    let all = format!("Windows Registry Editor Version 5.00\r\n\r\n{out}");
    Some([0xff, 0xfe].into_iter().chain(all.encode_utf16().flat_map(u16::to_le_bytes)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wide(text: &str) -> Vec<u8> {
        [0xff, 0xfe].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect()
    }

    #[test]
    fn only_settings_of_programs_come_along() {
        let file = wide("Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Editor]\r\n\"Path\"=\"c:\\\\Users\\\\Sam\\\\Plans\"\r\n\"Old\"=\"D:\\\\Games\\\\Abc\"\r\n\r\n\
            [HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run]\r\n\"x\"=\"y\"\r\n[-HKEY_CURRENT_USER\\Software\\Editor]\r\n[HKEY_LOCAL_MACHINE\\SYSTEM\\Setup]\r\n\"a\"=\"b\"\r\n");
        let places = [("C:\\Users\\Sam".to_owned(), "C:\\users\\live".to_owned()), ("D:\\Games\\Ab".to_owned(), "C:\\Games\\Ab".to_owned())];
        let out = text(&join(&[file], &places).unwrap());
        assert!(out.contains("[HKEY_CURRENT_USER\\Software\\Editor]") && out.contains("\"C:\\\\users\\\\live\\\\Plans\"") && out.contains("D:\\\\Games\\\\Abc"));
        assert!(!out.contains("Run]") && !out.contains("[-") && !out.contains("SYSTEM") && !out.contains("\"a\""));
        assert!(join(&[wide("[HKEY_USERS\\x]\r\n\"a\"=\"b\"")], &places).is_none() && join(&[], &[]).is_none());
    }

    #[test]
    fn older_files_are_read_too() {
        assert_eq!(text(b"[Caf\xe9]"), "[Café]");
        assert_eq!(swap("C:\\É\\c:\\x", "C:\\X", "D:"), "C:\\É\\D:");
    }
}
