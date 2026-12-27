//! Parts that most computers never need, such as voices and the formats of countries. They come
//! from Debian when they are used for the first time, for this user alone and without any rights.
//! apt checks the signature. Only the packages in this list can be asked for.

use crate::files::{home, why};
use crate::run::{run, Answer};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Extra {
    pub name: &'static str,
    pub packages: &'static [&'static str],
    /// What of them is kept. All of it is under /usr.
    pub parts: &'static [&'static str],
    /// Is there when everything is.
    pub sign: &'static str,
}

/// How languages and countries write, as sources for `localedef`.
pub const FORMATS: Extra = Extra {
    name: "formats",
    packages: &["locales"],
    parts: &["share/i18n/locales", "share/i18n/charmaps/UTF-8.gz", "share/doc/locales/copyright"],
    sign: "share/i18n/charmaps/UTF-8.gz",
};

/// eSpeak NG with its voices.
pub const SPEECH: Extra = Extra {
    name: "speech",
    packages: &["espeak-ng", "espeak-ng-data", "libespeak-ng1", "libpcaudio0", "libsonic0"],
    parts: &["bin/espeak-ng", "lib/x86_64-linux-gnu", "share/doc/espeak-ng/copyright"],
    sign: "bin/espeak-ng",
};

/// https only hides from others what is asked. apt believes nothing without a signature.
const SOURCE: &str = "Types: deb\nURIs: https://deb.debian.org/debian\nSuites: trixie\nComponents: main\nArchitectures: amd64\n\
    Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg\n";

pub fn folder(extra: &Extra) -> PathBuf {
    home().join(".local/share/universal-os/extras").join(extra.name)
}

pub fn is_there(extra: &Extra) -> bool {
    folder(extra).join(extra.sign).is_file()
}

/// One after the other, because they share the lists of apt.
static WORK: Mutex<()> = Mutex::new(());

pub fn get(extra: &Extra) -> Answer<PathBuf> {
    let _one = WORK.lock().unwrap_or_else(|broken| broken.into_inner());
    let place = folder(extra);
    if is_there(extra) {
        return Ok(place);
    }
    let work = home().join(".cache/universal-os/extras");
    let _ = fs::remove_dir_all(&work);
    let result = fetch(extra, &work, &place);
    let _ = fs::remove_dir_all(&work);
    result.map(|()| place)
}

fn fetch(extra: &Extra, work: &Path, place: &Path) -> Answer<()> {
    let out = work.join("out");
    for folder in [work.join("lists/partial"), work.join("archives/partial"), out.clone()] {
        fs::create_dir_all(folder).map_err(why)?;
    }
    download(extra, work)?;
    for entry in fs::read_dir(work.join("got")).map_err(why)?.flatten() {
        run("dpkg-deb", &["--extract", &entry.path().to_string_lossy(), &out.to_string_lossy()], 120)?;
    }
    if !out.join("usr").join(extra.sign).is_file() {
        return Err("The package of Debian is not as expected".into());
    }
    let ready = work.join("ready");
    for part in extra.parts {
        let target = ready.join(part);
        fs::create_dir_all(target.parent().unwrap_or(&ready)).map_err(why)?;
        // A part can be missing in another version of the package. Only the sign has to be there.
        let _ = fs::rename(out.join("usr").join(part), target);
    }
    fs::create_dir_all(place.parent().unwrap_or(place)).map_err(why)?;
    let _ = fs::remove_dir_all(place);
    fs::rename(ready, place).map_err(why)
}

/// The lists of an installed system are used when there are any. Otherwise they come first, into
/// a folder of the user.
fn download(extra: &Extra, work: &Path) -> Answer<()> {
    let got = work.join("got");
    fs::create_dir_all(&got).map_err(why)?;
    let cache = format!("Dir::Cache={}", work.display());
    let ask = |more: &[String], args: &[&str], seconds: u64| -> Answer<String> {
        let mut all = vec!["--chdir", got.to_str().unwrap_or("/tmp"), "apt-get", "-o", &cache, "-o", "APT::Sandbox::User=", "-o", "Acquire::Retries=2"];
        for option in more {
            all.extend(["-o", option]);
        }
        all.extend(args);
        run("env", &all, seconds).map_err(|reason| explain(&reason))
    };
    let packages = [&["download"], extra.packages].concat();
    if ask(&[], &packages, 300).is_ok() {
        return Ok(());
    }
    let source = work.join("debian.sources");
    fs::write(&source, SOURCE).map_err(why)?;
    let own = [
        format!("Dir::Etc::SourceList={}", source.display()), "Dir::Etc::SourceParts=/dev/null".into(),
        format!("Dir::State={}", work.display()), "Dir::State::status=/var/lib/dpkg/status".into(),
        "Acquire::Languages=none".into(), "Acquire::IndexTargets::deb::Contents-deb::DefaultEnabled=false".into(),
    ];
    ask(&own, &["update"], 300)?;
    ask(&own, &packages, 300).map(drop)
}

fn explain(reason: &str) -> String {
    let lost = ["Could not resolve", "Could not connect", "Failed to fetch", "Temporary failure", "Some index files failed", "Unable to fetch"];
    if lost.iter().any(|words| reason.contains(words)) {
        return "It could not be downloaded from Debian. Check the internet connection".into();
    }
    reason.trim_start_matches("E: ").to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_leads_out_of_the_folder() {
        for extra in [&FORMATS, &SPEECH] {
            assert!(extra.parts.iter().all(|part| !part.starts_with('/') && !part.contains("..")), "{}", extra.name);
            assert!(extra.parts.iter().any(|part| extra.sign.starts_with(part)), "{}", extra.name);
        }
    }

    #[test]
    fn a_missing_network_is_said_in_words() {
        assert!(explain("E: Failed to fetch https://deb.debian.org/x  Could not resolve").contains("internet"));
        assert_eq!(explain("E: Unable to locate package x"), "Unable to locate package x");
    }
}
