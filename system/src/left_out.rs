//! What does not come along with the data of a program from Windows: caches, which every program makes
//! again by itself, and files that Windows has locked for one computer, which would open nowhere else.
//! It is the same list as in migration/windows/Programs.ps1, and holds only names that are certain.

use std::path::Path;

/// The name of a folder with temporary files, and where it has to be. "*" is any one name.
const TEMPORARY: [(&str, &[&str]); 21] = [
    ("temp", &["appdata/local", "appdata/locallow", "packages/*/ac"]),
    ("crashdumps", &["appdata/local"]),
    ("d3dscache", &["appdata/local"]),
    ("inetcache", &["appdata/local/microsoft/windows", "packages/*/ac"]),
    ("tempstate", &["appdata/local/packages/*"]),
    ("dxcache", &["nvidia", "amd", "perdriverversion"]),
    ("glcache", &["nvidia"]),
    ("npm-cache", &["appdata/local", "appdata/roaming"]),
    ("_cacache", &[".npm"]),
    ("pnpm-cache", &["appdata/local"]),
    ("cache", &["appdata/local/pip", "appdata/local/uv", "appdata/local/yarn", "appdata/local/electron", "appdata/local/electron-builder"]),
    ("v3-cache", &["appdata/local/nuget"]),
    ("caches", &[".gradle"]),
    ("cache2", &["firefox/profiles/*", "thunderbird/profiles/*"]),
    ("startupcache", &["firefox/profiles/*", "thunderbird/profiles/*"]),
    ("crash reports", &["firefox", "thunderbird"]),
    ("cachestorage", &["service worker"]),
    ("scriptcache", &["service worker"]),
    // Models that were downloaded. The sign-in lies next to them and is kept.
    ("hub", &[".cache/huggingface"]),
    ("xet", &[".cache/huggingface"]),
    ("datasets", &[".cache/huggingface"]),
];

/// In the data of browsers, and of programs that are made with one.
const OF_BROWSERS: [&str; 16] = [
    "cache", "code cache", "gpucache", "cacheddata", "cachedextensionvsixs", "shadercache", "grshadercache", "dawncache", "dawngraphitecache",
    "dawnwebgpucache", "graphitedawncache", "crashpad", "component_crx_cache", "extensions_crx_cache", "widevinecdm", "media_cache",
];
/// Such data is known by one of these next to the cache.
const SIGNS: [&str; 4] = ["Local State", "Preferences", "Local Storage", "Session Storage"];

const BOUND: [&str; 9] = [
    "login data", "login data-journal", "login data for account", "login data for account-journal", "web data", "web data-journal", "account web data",
    "account web data-journal", "local state",
];
/// Those of a browser are locked as well.
const COOKIES: [&str; 2] = ["cookies", "cookies-journal"];

fn names_of(path: &Path) -> Vec<String> {
    path.components().map(|part| part.as_os_str().to_string_lossy().to_lowercase()).collect()
}

fn ends_with(names: &[String], end: &str) -> bool {
    let end: Vec<&str> = end.split('/').collect();
    names.len() >= end.len() && names[names.len() - end.len()..].iter().zip(end).all(|(name, wanted)| wanted == "*" || name == wanted)
}

/// Whether Windows has locked this file for one computer.
pub fn is_bound(path: &Path) -> bool {
    let names = names_of(path);
    let Some((name, folder)) = names.split_last() else { return false };
    BOUND.contains(&name.as_str()) || COOKIES.contains(&name.as_str()) && folder.iter().any(|part| part == "user data")
}

/// Whether a folder holds only what programs make again.
pub fn is_temporary(path: &Path) -> bool {
    let names = names_of(path);
    let Some((name, folder)) = names.split_last() else { return false };
    if ends_with(folder, "users/*/.cache") {
        return name != "huggingface";
    }
    if TEMPORARY.iter().any(|(own, places)| own == name && places.iter().any(|place| ends_with(folder, place))) {
        return true;
    }
    let is_of_program = folder.iter().any(|part| part == "appdata" || part == "programdata") || folder.windows(3).any(|three| three[0] == "users" && three[2].starts_with('.'));
    OF_BROWSERS.contains(&name.as_str()) && is_of_program && path.parent().is_some_and(|folder| SIGNS.iter().any(|sign| folder.join(sign).symlink_metadata().is_ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caches_and_locked_files_are_known() {
        let user = Path::new("/run/old/Users/Mona");
        let cases = [
            ("AppData/Local/Temp", true), ("AppData/Local/Editor/Temp", false), ("AppData/Local/Packages/Maker.App/AC/Temp", true), (".cache/pip", true),
            (".cache/huggingface", false), (".cache/huggingface/hub", true), ("AppData/Local/Yarn/Cache", true), ("Documents/Cache", false),
            ("AppData/Roaming/Mozilla/Firefox/Profiles/a.default/cache2", true), ("AppData/Roaming/Editor/Cache", false),
        ];
        for (path, is) in cases {
            assert_eq!(is_temporary(&user.join(path)), is, "{path}");
        }
        assert!(is_bound(&user.join("AppData/Local/Google/Chrome/User Data/Default/Network/Cookies")));
        assert!(!is_bound(&user.join("AppData/Roaming/Editor/Cookies")));
        assert!(is_bound(&user.join("AppData/Roaming/discord/Local State")));
    }

    #[test]
    fn a_cache_of_a_browser_has_its_signs_beside_it() {
        let folder = std::env::temp_dir().join(format!("left-out-{}/Users/Mona/AppData/Roaming/chat", std::process::id()));
        std::fs::create_dir_all(folder.join("Cache")).unwrap();
        assert!(!is_temporary(&folder.join("Cache")));
        std::fs::write(folder.join("Preferences"), "{}").unwrap();
        assert!(is_temporary(&folder.join("Cache")));
        std::fs::remove_dir_all(std::env::temp_dir().join(format!("left-out-{}", std::process::id()))).unwrap();
    }
}
