//! Where a program lies in Windows. Many programs do not say so in the list of installed programs, so
//! their picture, their uninstaller and what the installer of Windows (MSI) has noted are asked too.

use crate::hive::{Hive, Key};
use crate::kept::names_in;
use regex_lite::Regex;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

const COMPONENTS: &str = "Microsoft\\Windows\\CurrentVersion\\Installer\\UserData";
const BUNDLES: &str = "Installer\\Dependencies";
/// They hold copies of installers, not programs.
const INSTALLERS: [&str; 2] = ["package cache", "installshield installation information"];

pub fn is_inside(path: &str, folder: &str) -> bool {
    let with_end = |path: &str| format!("{}\\", path.trim_end_matches('\\').to_lowercase());
    with_end(path).starts_with(&with_end(folder))
}

fn parent(path: &str) -> &str {
    path.trim_end_matches('\\').rsplit_once('\\').map_or("", |(folder, _)| folder)
}

/// The file in a command such as `"C:\Tool\remove.exe" /all` or `C:\My Tool\remove.exe /all`.
fn file_of(command: &str) -> &str {
    let command = command.trim();
    if let Some(rest) = command.strip_prefix('"') {
        return rest.split('"').next().unwrap_or_default();
    }
    let small = command.to_ascii_lowercase();
    let end = small.match_indices(".exe").map(|(at, _)| at + 4).find(|end| matches!(small.as_bytes().get(*end), None | Some(b' ' | b'"' | b',')));
    end.map_or(command, |end| &command[..end])
}

/// "{1FC1A6C2-576E-489A-9B4A-92D21F542136}" as the installer of Windows writes it down.
fn packed(id: &str) -> Option<String> {
    let digits: Vec<char> = id.strip_prefix('{')?.strip_suffix('}')?.chars().filter(|letter| *letter != '-').collect();
    if digits.len() != 32 || !digits.iter().all(char::is_ascii_hexdigit) {
        return None;
    }
    let mut out = String::new();
    let mut at = 0;
    for size in [8, 4, 4].into_iter().chain([2; 8]) {
        out.extend(digits[at..at + size].iter().rev());
        at += size;
    }
    Some(out.to_uppercase())
}

/// The folder that all of these are in.
fn above_all<'a>(mut folders: impl Iterator<Item = &'a String>) -> Option<String> {
    let mut all = folders.next()?.clone();
    for folder in folders {
        while !is_inside(folder, &all) {
            all = parent(&all).to_owned();
            if all.is_empty() {
                return None;
            }
        }
    }
    Some(all)
}

/// Knows which folders belong to one program only.
pub struct Folders<'a> {
    machine: Option<&'a Hive>,
    classes: Option<&'a Hive>,
    /// Folders with things of the person and of many programs.
    common: Vec<String>,
    /// Folders with only programs in them.
    shared: Vec<String>,
    windows: String,
    /// For each program of the installer of Windows, the folders of its files, and whether a program is there.
    noted: OnceLock<BTreeMap<String, BTreeMap<String, bool>>>,
}

impl<'a> Folders<'a> {
    pub fn new(machine: Option<&'a Hive>, classes: Option<&'a Hive>, drive: &str, common: Vec<String>) -> Self {
        let programs = [format!("{drive}:\\Program Files"), format!("{drive}:\\Program Files (x86)")];
        let shared = programs.iter().flat_map(|folder| [folder.clone(), format!("{folder}\\Common Files")]).collect();
        Self { machine, classes, common, shared, windows: format!("{drive}:\\Windows"), noted: OnceLock::new() }
    }

    fn is_own(&self, folder: &str) -> bool {
        let is_full = folder.split_once(":\\").is_some_and(|(letter, rest)| letter.len() == 1 && letter.as_bytes()[0].is_ascii_alphabetic() && !rest.is_empty() && names_in(folder, letter).is_some());
        is_full
            && !is_inside(folder, &self.windows)
            && !self.shared.iter().any(|place| is_inside(place, folder))
            && !self.common.iter().any(|place| is_inside(place, folder))
            && !folder.split('\\').any(|name| INSTALLERS.contains(&name.to_lowercase().as_str()))
    }

    /// Out of a folder such as "bin" into that of the whole program.
    fn whole(&self, folder: String) -> String {
        static INNER: OnceLock<Regex> = OnceLock::new();
        let inner = INNER.get_or_init(|| Regex::new(r"(?i)\\(bin|(bin|x|win)?(32|64|86)(bit)?|resources|static|assets|icons?|images)$").unwrap());
        let mut folder = folder;
        while inner.is_match(&folder) && self.is_own(parent(&folder)) {
            folder = parent(&folder).to_owned();
        }
        folder
    }

    /// Every place that this entry of the list could mean, the best one first. `expand` puts folders in
    /// the place of names such as %APPDATA%.
    pub fn of(&self, key: &Key, expand: impl Fn(&str) -> Option<String>) -> Vec<String> {
        let text = |name: &str| expand(key.text(name).trim()).unwrap_or_default().replace('/', "\\");
        let own = |folder: &str| Some(folder.trim_end_matches('\\').to_owned()).filter(|folder| self.is_own(folder));
        let named = own(text("InstallLocation").trim().trim_matches('"'));
        let icon = text("DisplayIcon");
        let icon = match icon.rsplit_once(',') {
            Some((path, number)) if number.trim().parse::<i32>().is_ok() => path,
            _ => &icon,
        };
        let icon = own(parent(icon.trim_matches('"')));
        let remover = own(parent(file_of(&text("UninstallString"))));
        // An uninstaller usually lies on top of all that it removes.
        let beside = match (icon, remover) {
            (Some(icon), Some(remover)) if !is_inside(&icon, &remover) => Some(icon),
            (icon, remover) => remover.or(icon),
        };
        named.into_iter().chain(beside.map(|folder| self.whole(folder))).chain(self.from_installer(&key.name)).collect()
    }

    fn noted(&self) -> &BTreeMap<String, BTreeMap<String, bool>> {
        self.noted.get_or_init(|| {
            let mut all: BTreeMap<String, BTreeMap<String, bool>> = BTreeMap::new();
            let users = self.machine.and_then(|hive| hive.key(COMPONENTS));
            for value in users.iter().flat_map(Key::keys).filter_map(|user| user.key("Components")).flat_map(|list| list.keys().collect::<Vec<_>>()).flat_map(|part| part.values()) {
                // What several programs share is written as "C?\".
                let path = value.text().replacen("?\\", ":\\", 1);
                let folder = parent(&path);
                if self.is_own(folder) {
                    *all.entry(value.name.to_uppercase()).or_default().entry(folder.to_owned()).or_default() |= path.to_lowercase().ends_with(".exe");
                }
            }
            all
        })
    }

    /// The parts of a program that has several, each of them installed on its own.
    fn parts_of(&self, id: &str) -> BTreeSet<String> {
        let lists = [self.machine.and_then(|hive| hive.key(&format!("Classes\\{BUNDLES}"))), self.classes.and_then(|hive| hive.key(BUNDLES))];
        let all = lists.iter().flatten().flat_map(Key::keys).filter(|part| part.key("Dependents").is_some_and(|list| list.key(id).is_some()));
        all.filter_map(|part| packed(&part.text(""))).collect()
    }

    /// What the installer of Windows has written down about this program.
    fn from_installer(&self, id: &str) -> Option<String> {
        let own = packed(id)?;
        let mut folders: BTreeMap<&String, bool> = BTreeMap::new();
        for id in self.parts_of(id).iter().chain([&own]) {
            for (folder, has_program) in self.noted().get(id).into_iter().flatten() {
                *folders.entry(folder).or_default() |= has_program;
            }
        }
        let with_program = || folders.iter().filter(|(_, has_program)| **has_program).map(|(folder, _)| *folder);
        let start = above_all(with_program()).filter(|folder| self.is_own(folder)).or_else(|| with_program().next().cloned())?;
        // Other files of it can lie above the program itself.
        let top = folders.keys().filter(|folder| is_inside(&start, folder)).min_by_key(|folder| folder.len());
        Some(self.whole(top.map_or(start.clone(), |folder| (*folder).clone())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hive::tests::Made;
    use crate::kept::tests::Sample;

    const LIST: &str = "List";

    /// The folders of one entry of the list with these values.
    fn found(name: &str, id: &str, values: &[(&str, &str)], more: impl FnOnce(&mut Made)) -> Vec<String> {
        let sample = Sample::new(&format!("folder-{name}"), &[("x", 1)]);
        let mut made = Made::default();
        made.text(&format!("{LIST}\\{id}"), "DisplayName", name);
        for (name, text) in values {
            made.text(&format!("{LIST}\\{id}"), name, text);
        }
        more(&mut made);
        made.write(&sample.0.join("hive"));
        let hive = Hive::open(&sample.0.join("hive")).unwrap();
        let common = ["C:\\Users\\Mona", "C:\\ProgramData", "C:\\Users\\Mona\\AppData\\Local\\Programs", "C:\\Users\\Mona\\Downloads"].map(str::to_owned).to_vec();
        let key = hive.key(&format!("{LIST}\\{id}")).unwrap();
        Folders::new(Some(&hive), None, "C", common).of(&key, |text| Some(text.to_owned()))
    }

    fn of(name: &str, values: &[(&str, &str)]) -> Vec<String> {
        found(name, name, values, |_| ())
    }

    #[test]
    fn the_picture_and_the_uninstaller_show_the_folder() {
        let picture = of("picture", &[("DisplayIcon", "C:\\Program Files\\Pick\\resources\\app\\static\\pick.ico"), ("UninstallString", "\"C:\\Program Files\\Pick\\Uninstall Pick.exe\" /allusers")]);
        assert_eq!(picture, ["C:\\Program Files\\Pick"]);
        let deep = of("deep", &[("DisplayIcon", "C:\\Program Files\\cam\\bin\\64bit\\cam64.exe,0"), ("UninstallString", "\"C:\\Program Files\\cam\\uninstall.exe\"")]);
        assert_eq!(deep, ["C:\\Program Files\\cam"]);
        assert_eq!(of("inner", &[("DisplayIcon", "C:\\Program Files\\Maker\\Tool\\bin\\tool.exe")]), ["C:\\Program Files\\Maker\\Tool"]);
        assert_eq!(of("plain", &[("UninstallString", "C:\\Program Files (x86)\\My Player\\uninst.exe /S")]), ["C:\\Program Files (x86)\\My Player"]);
        // The uninstaller of a maker for all of its programs says nothing about one of them.
        let maker = of("maker", &[("DisplayIcon", "C:\\Program Files\\Maker\\One\\one.exe"), ("UninstallString", "\"C:\\Program Files\\Maker\\Remove\\remove.exe\" one")]);
        assert_eq!(maker, ["C:\\Program Files\\Maker\\One"]);
        assert_eq!(of("named", &[("InstallLocation", "\"D:\\Games\\Trial\\\""), ("DisplayIcon", "C:\\Icons\\a.ico")])[0], "D:\\Games\\Trial");
    }

    #[test]
    fn shared_places_are_no_program() {
        for (number, icon) in ["C:\\Windows\\Installer\\a.exe", "C:\\Users\\Mona\\Downloads\\a.exe", "C:\\Users\\Mona\\AppData\\Local\\a.exe", "C:\\a.exe", "C:\\Program Files\\a.exe", "C:\\Program Files\\Common Files\\a.exe", "C:\\ProgramData\\Package Cache\\{1}\\a.exe"].iter().enumerate() {
            assert!(of(&format!("shared-{number}"), &[("DisplayIcon", icon), ("UninstallString", "MsiExec.exe /X{1}")]).is_empty(), "{icon}");
        }
    }

    #[test]
    fn the_installer_of_windows_knows_the_rest() {
        assert_eq!(packed("{1FC1A6C2-576E-489A-9B4A-92D21F542136}").unwrap(), "2C6A1CF1E675A984B9A4292DF1451263");
        assert!(packed("Tool_is1").is_none() && packed("{1}").is_none());
        let (id, inner) = ("{1FC1A6C2-576E-489A-9B4A-92D21F542136}", "{AA6A1236-6AF4-4137-AFD2-F1F2B8412664}");
        let add = |made: &mut Made, id: &str, paths: &[&str]| {
            for (number, path) in paths.iter().enumerate() {
                made.text(&format!("{COMPONENTS}\\S-1-5-18\\Components\\{number}{}", &id[1..5]), &packed(id).unwrap(), path);
            }
        };
        let files = ["02:\\SOFTWARE\\Tool\\x", "C:\\Program Files\\Maker\\Tool\\read.txt", "C?\\Program Files\\Maker\\Tool\\bin\\tool.exe", "C:\\Program Files\\Maker\\Tool\\lib\\a.dll", "C:\\Windows\\System32\\a.dll"];
        assert_eq!(found("msi", id, &[("UninstallString", "MsiExec.exe /X{1}")], |made| add(made, id, &files)), ["C:\\Program Files\\Maker\\Tool"]);
        // The list only names a copy of the installer, which has installed another part.
        let cache = "C:\\ProgramData\\Package Cache\\{1}\\Setup.exe";
        let bundle = found("bundle", id, &[("DisplayIcon", cache), ("UninstallString", cache)], |made| {
            made.text(&format!("Classes\\{BUNDLES}\\Tool"), "", inner);
            made.text(&format!("Classes\\{BUNDLES}\\Tool\\Dependents\\{id}"), "x", "");
            add(made, inner, &files);
        });
        assert_eq!(bundle, ["C:\\Program Files\\Maker\\Tool"]);
        assert!(found("library", id, &[], |made| add(made, id, &["C:\\Program Files\\Maker\\Library\\a.dll"])).is_empty(), "nothing in it can be opened");
    }
}
