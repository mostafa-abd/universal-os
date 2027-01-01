//! What a package for Debian (.deb) says about itself, and which packages came here as such a file.
//! The keeper installs and removes them, see bin/universal-os-keeper/packages.rs. The bridge only
//! looks, see packages.rs.

use crate::run::{run, words_of, Answer};
use serde_json::Value;
use std::fs;
use std::path::Path;

/// Which packages came as a file, and what came along with each. Only the keeper writes it.
pub const STATE: &str = "/var/lib/universal-os/packages.json";
/// Here dpkg has a list with the files of each package.
const LISTS: &str = "/var/lib/dpkg/info";
const NO_PACKAGE: &str = "This is not a package for Debian, or the file is damaged";
/// The names of what the image brings, and what its own servers update, begin like this.
const OWN: [&str; 2] = ["universal-os", "brave-"];

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Deb {
    pub package: String,
    pub version: String,
    /// The kind of processor, "amd64" for this one and "all" for every one.
    pub kind: String,
    /// One line.
    pub about: String,
    /// Who made it, as it says itself. Nobody has checked that.
    pub maker: String,
    /// What it takes on the disk, in bytes.
    pub size: u64,
}

/// It is a name of files too, and can never look like an option.
pub fn good_name(name: &str) -> bool {
    let good = |letter: u8| letter.is_ascii_alphanumeric() || b"+-._".contains(&letter);
    (2..=200).contains(&name.len()) && name.as_bytes()[0].is_ascii_alphanumeric() && name.bytes().all(good)
}

fn parse(text: &str) -> Option<Deb> {
    // The lines that go on with a field begin with a space, so none of them has its name.
    let field = |key: &str| {
        let line = text.lines().filter_map(|line| line.split_once(':')).find(|(name, _)| name.eq_ignore_ascii_case(key));
        line.map(|(_, value)| value.trim().to_owned()).unwrap_or_default()
    };
    let deb = Deb {
        package: field("Package"),
        version: field("Version"),
        kind: field("Architecture"),
        about: field("Description"),
        maker: field("Maintainer").split('<').next().unwrap_or_default().trim().to_owned(),
        size: field("Installed-Size").parse::<u64>().unwrap_or(0).saturating_mul(1024),
    };
    (good_name(&deb.package) && !deb.version.is_empty()).then_some(deb)
}

pub fn read(file: &Path) -> Answer<Deb> {
    let text = run("dpkg-deb", &["--field", &file.to_string_lossy()], 60).map_err(|_| NO_PACKAGE)?;
    parse(&text).ok_or_else(|| NO_PACKAGE.into())
}

impl Deb {
    /// Why it cannot be installed from a file, in words.
    pub fn problem(&self) -> Option<String> {
        if let Some(reason) = self.misfit() {
            return Some(reason);
        }
        let is_part = !ours().contains(&self.package) && version_here(&self.package).is_some() && is_from_debian(&self.package);
        is_part.then(|| "It is already a part of this system, which also brings its updates".into())
    }

    /// The same as far as the file itself tells it.
    fn misfit(&self) -> Option<String> {
        if !["amd64", "all"].contains(&self.kind.as_str()) {
            return Some(format!("It was made for computers with another processor ({})", self.kind));
        }
        OWN.iter().any(|start| self.package.starts_with(start)).then(|| "Universal OS brings this program itself, with its updates".into())
    }
}

/* ---------- What is here ---------- */

/// The version that is installed, if it is complete.
pub fn version_here(package: &str) -> Option<String> {
    let text = words_of("dpkg-query", &["--show", "--showformat=${db:Status-Status} ${Version}\n", "--", package], 20);
    text.lines().find_map(|line| line.strip_prefix("installed ")).map(str::to_owned)
}

/// Whether the servers of Debian have a package with this name.
fn is_from_debian(package: &str) -> bool {
    !words_of("apt-cache", &["madison", "--", package], 60).trim().is_empty()
}

fn state() -> Value {
    fs::read(STATE).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).unwrap_or_default()
}

/// The packages that came as a file and are still here.
pub fn ours() -> Vec<String> {
    let state = state();
    let names = state["packages"].as_object().into_iter().flatten().map(|(name, _)| name);
    names.filter(|name| good_name(name) && files_of(name).is_some()).cloned().collect()
}

/// The packages that had to be installed for this one.
pub fn came_with(package: &str) -> Vec<String> {
    let state = state();
    let names = state["packages"][package]["with"].as_array().into_iter().flatten().filter_map(Value::as_str);
    names.filter(|name| good_name(name)).map(str::to_owned).collect()
}

/// The paths of all files and folders of a package that is here.
pub fn files_of(package: &str) -> Option<Vec<String>> {
    let text = ["", ":amd64"].iter().find_map(|kind| fs::read_to_string(Path::new(LISTS).join(format!("{package}{kind}.list"))).ok())?;
    Some(text.lines().map(str::to_owned).collect())
}

/* ---------- What apt would do ---------- */

/// The names in lines like "Inst hello (2.10-5 Debian:13.8/stable [amd64])". An update has the old
/// version in front of the new one: "Inst hello [2.9] (2.10-5 …".
pub fn added(plan: &str) -> Vec<String> {
    let name = |line: &str| {
        let (name, rest) = line.strip_prefix("Inst ")?.split_once(' ')?;
        rest.starts_with('(').then(|| name.to_owned())
    };
    plan.lines().filter_map(name).collect()
}

/// The names in lines like "Remv hello [2.10-5]", or "Purg" when its settings go too.
pub fn removed(plan: &str) -> Vec<String> {
    let name = |line: &str| line.strip_prefix("Remv ").or_else(|| line.strip_prefix("Purg "))?.split(' ').next().map(str::to_owned);
    plan.lines().filter_map(name).collect()
}

/// What nothing else needs when this package leaves, of the packages that came with it.
pub fn leaves_with(package: &str, came: Vec<String>) -> Vec<String> {
    if came.is_empty() {
        return came;
    }
    let gone = removed(&words_of("apt-get", &["--simulate", "--auto-remove", "remove", "--", package], 120));
    came.into_iter().filter(|name| gone.contains(name)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str = "Package: steam-launcher\nVersion: 1:1.0.0.87\nArchitecture: amd64\nMaintainer: Valve Corporation <linux@example.org>\nInstalled-Size: 20091\nDepends: apt (>= 1.1),\n curl\nDescription: Launcher for: Steam\n Version: none\n .\n More words\n";

    #[test]
    fn a_package_says_what_it_is() {
        let steam = parse(TEXT).unwrap();
        assert_eq!((steam.package.as_str(), steam.version.as_str(), steam.kind.as_str()), ("steam-launcher", "1:1.0.0.87", "amd64"));
        assert_eq!((steam.about.as_str(), steam.maker.as_str(), steam.size), ("Launcher for: Steam", "Valve Corporation", 20091 * 1024));
        assert_eq!(steam.misfit(), None);
        for bad in ["", "Package: x", "Package: -o\nVersion: 1\n", "Package: ../etc\nVersion: 1\n", "Version: 1\n Package: tool\n"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn not_every_package_fits() {
        let of = |package: &str, kind: &str| Deb { package: package.into(), version: "1".into(), kind: kind.into(), ..Deb::default() }.misfit();
        assert_eq!(of("discord", "all"), None);
        assert!(of("discord", "arm64").is_some_and(|reason| reason.contains("arm64")) && of("discord", "").is_some());
        assert!(of("universal-os", "amd64").is_some() && of("brave-browser", "amd64").is_some() && of("bravery", "amd64").is_none());
    }

    #[test]
    fn a_plan_of_apt_is_read() {
        let plan = "Reading package lists...\nInst hello (2.10-5 Debian:13.8/stable [amd64])\nInst libold [1.0] (1.1 Debian:13.8/stable [amd64])\nInst uos-trial (1.0 local-deb [amd64])\nConf hello (2.10-5 Debian:13.8/stable [amd64])\n";
        assert_eq!(added(plan), ["hello", "uos-trial"]);
        assert_eq!(removed("Remv hello [2.10-5]\nPurg uos-trial [1.0]\nThe following packages\n"), ["hello", "uos-trial"]);
        assert!(removed(plan).is_empty());
    }
}
