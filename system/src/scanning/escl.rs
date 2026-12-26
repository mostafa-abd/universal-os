//! Scanners that need no driver. They speak eSCL, which is a few pages of the web: one says what
//! the scanner can, one takes a job, and one gives a page after the other.

use super::{Scanner, Source};
use crate::dnssd::{self, Offer};
use crate::run::{run_with, Answer};
use std::fs;
use std::path::Path;
use std::time::Duration;

const KINDS: [&str; 2] = ["_uscan._tcp", "_uscans._tcp"];
/// Where ipp-usb puts the scanners that are plugged in with a cable.
const CABLES: std::ops::Range<u16> = 60000..60006;
/// Sizes are written in these.
const PER_INCH: f64 = 300.0;

/* ---------- XML, as far as it is needed ---------- */

/// All parts with this name, whatever stands before the colon: "<scan:Width>10</scan:Width>".
fn parts<'a>(text: &'a str, name: &str) -> Vec<&'a str> {
    let (mut found, mut rest) = (Vec::new(), text);
    while let Some(at) = rest.find('<') {
        rest = &rest[at + 1..];
        let Some(end) = rest.find('>') else { break };
        let (tag, after) = (&rest[..end], &rest[end + 1..]);
        let full = tag.split([' ', '\n', '\t', '\r']).next().unwrap_or_default();
        if tag.ends_with('/') || full.rsplit(':').next() != Some(name) || full.starts_with('/') {
            continue;
        }
        let Some(stop) = after.find(&format!("</{full}>")) else { break };
        found.push(after[..stop].trim());
        rest = &after[stop..];
    }
    found
}

fn part<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    parts(text, name).first().copied()
}

fn count(text: &str, name: &str) -> f64 {
    part(text, name).and_then(|text| text.parse().ok()).unwrap_or(0.0)
}

/* ---------- What a scanner can do ---------- */

fn mode_word(mode: &str) -> Option<&'static str> {
    match mode {
        "RGB24" => Some("color"),
        "Grayscale8" => Some("gray"),
        "BlackAndWhite1" => Some("lines"),
        _ => None,
    }
}

fn mode_code(word: &str) -> &'static str {
    match word {
        "lines" => "BlackAndWhite1",
        "gray" => "Grayscale8",
        _ => "RGB24",
    }
}

fn resolutions(caps: &str) -> Vec<u64> {
    let mut all: Vec<u64> = parts(caps, "XResolution").iter().filter_map(|text| text.parse().ok()).collect();
    if let Some(range) = part(caps, "XResolutionRange") {
        let (least, most) = (count(range, "Min") as u64, count(range, "Max") as u64);
        all.extend([75, 100, 150, 200, 300, 600, 1200].into_iter().filter(|usual| (least..=most).contains(usual)));
    }
    all.sort_unstable();
    all.dedup();
    all
}

fn read(base: &str, name: &str, caps: &str) -> Option<Scanner> {
    let model = part(caps, "MakeAndModel").filter(|model| !model.is_empty());
    let mut scanner = Scanner { id: format!("escl {base}"), name: model.unwrap_or(name).to_owned(), ..Scanner::default() };
    let places = [
        ("Platen", "PlatenInputCaps", "Glass", false), ("Adf", "AdfSimplexInputCaps", "Paper feeder", true),
        ("Duplex", "AdfDuplexInputCaps", "Paper feeder, both sides", true),
    ];
    for (id, tag, name, pages) in places {
        let Some(inside) = part(caps, tag) else { continue };
        let size = (count(inside, "MaxWidth") / PER_INCH * 25.4, count(inside, "MaxHeight") / PER_INCH * 25.4);
        scanner.sources.push(Source { id: id.into(), name: name.into(), pages });
        if scanner.sources.len() == 1 {
            scanner.size = size;
            scanner.resolutions = resolutions(inside);
            for word in parts(inside, "ColorMode").into_iter().filter_map(mode_word) {
                if !scanner.modes.iter().any(|mode| mode == word) {
                    scanner.modes.push(word.into());
                }
            }
        }
    }
    (!scanner.sources.is_empty()).then_some(scanner)
}

/* ---------- The pages of the scanner ---------- */

/// Asks one page. The scanner is in the same network and has a certificate that it made itself.
fn curl(more: &[&str], address: &str, body: Option<&str>, seconds: u64) -> Answer<(u16, String)> {
    let limit = seconds.to_string();
    let mut args = vec![
        "--silent", "--show-error", "--insecure", "--noproxy", "*", "--proto", "=http,https", "--connect-timeout", "5", "--max-time", &limit,
        "--write-out", "\n%{http_code} %header{location}",
    ];
    if body.is_some() {
        args.extend(["--header", "content-type: text/xml", "--data-binary", "@-"]);
    }
    args.extend(more);
    args.extend(["--", address]);
    let text = run_with("curl", &args, body, seconds + 5).map_err(|_| "The scanner does not respond. Is it on, and in the same network?")?;
    let (body, last) = text.rsplit_once('\n').unwrap_or_default();
    let (code, location) = last.split_once(' ').unwrap_or((last, ""));
    Ok((code.parse().unwrap_or(0), if code == "201" { location.trim() } else { body }.to_owned()))
}

fn base_of(offer: &Offer) -> String {
    let way = if offer.kind == "_uscans._tcp" { "https" } else { "http" };
    let folder = offer.say("rs").trim_matches('/');
    let folder = if folder.is_empty() || !folder.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"/-_".contains(&byte)) { "eSCL" } else { folder };
    format!("{way}://{}/{folder}", offer.place())
}

fn ask(base: &str, name: &str) -> Option<Scanner> {
    let (code, caps) = curl(&[], &format!("{base}/ScannerCapabilities"), None, 8).ok()?;
    if code == 200 { read(base, name, &caps) } else { None }
}

/// The scanners in this network, and those on a cable.
pub fn find() -> Vec<Scanner> {
    let offers = std::thread::spawn(|| dnssd::look(&KINDS, Duration::from_millis(2500)));
    let cables = fs::exists("/usr/sbin/ipp-usb").unwrap_or(false);
    let cables = CABLES.filter(|_| cables).map(|port| (format!("http://localhost:{port}/eSCL"), "Scanner".to_owned()));
    // The same scanner speaks both ways, and the plain one is faster to start with.
    let mut places: Vec<(String, String)> = cables.collect();
    for offer in offers.join().unwrap_or_default() {
        let name = Some(offer.say("ty")).filter(|name| !name.is_empty()).unwrap_or(&offer.name).to_owned();
        if !places.iter().any(|(base, _)| base.contains(&format!("//{}:", offer.address))) {
            places.push((base_of(&offer), name));
        }
    }
    let asked: Vec<_> = places.into_iter().map(|(base, name)| std::thread::spawn(move || ask(&base, &name))).collect();
    asked.into_iter().filter_map(|one| one.join().ok().flatten()).collect()
}

/* ---------- A scan ---------- */

pub struct Job {
    pub source: String,
    pub mode: String,
    pub resolution: u64,
    /// In millimeters: from the left, from the top, how wide and how high.
    pub area: (f64, f64, f64, f64),
}

fn words(job: &Job) -> String {
    let inch = |millimeters: f64| (millimeters / 25.4 * PER_INCH).round() as u64;
    let (x, y, width, height) = job.area;
    let source = if job.source == "Platen" { "Platen" } else { "Feeder" };
    let duplex = if source == "Feeder" { format!("<scan:Duplex>{}</scan:Duplex>", job.source == "Duplex") } else { String::new() };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<scan:ScanSettings xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm" xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03">
<pwg:Version>2.0</pwg:Version><pwg:ScanRegions><pwg:ScanRegion><pwg:Height>{}</pwg:Height><pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits><pwg:Width>{}</pwg:Width><pwg:XOffset>{}</pwg:XOffset><pwg:YOffset>{}</pwg:YOffset></pwg:ScanRegion></pwg:ScanRegions>
<pwg:InputSource>{source}</pwg:InputSource><scan:ColorMode>{}</scan:ColorMode><scan:XResolution>{}</scan:XResolution><scan:YResolution>{}</scan:YResolution>{duplex}
<pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat><scan:DocumentFormatExt>image/jpeg</scan:DocumentFormatExt></scan:ScanSettings>"#,
        inch(height), inch(width), inch(x), inch(y), mode_code(&job.mode), job.resolution, job.resolution,
    )
}

/// The place of a job. Some scanners name themselves by a name that nobody here knows.
fn place_of(base: &str, location: &str) -> Option<String> {
    let folder = base.splitn(4, '/').nth(3).unwrap_or_default();
    let path = location.splitn(4, '/').nth(3).filter(|_| location.contains("://")).unwrap_or(location.trim_start_matches('/'));
    let good = path.starts_with(&format!("{folder}/")) && path.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"/-_.".contains(&byte)) && !path.contains("..");
    good.then(|| format!("{}/{}", base[..base.len() - folder.len()].trim_end_matches('/'), path.trim_end_matches('/')))
}

/// What the scanner says about its feeder, for people. Only what keeps paper from coming in.
fn feeder_trouble(status: &str) -> Option<&'static str> {
    match part(status, "AdfState")? {
        "ScannerAdfJam" => Some("There is a paper jam"),
        "ScannerAdfHatchOpen" | "ScannerAdfDoorOpen" => Some("The scanner is open"),
        "ScannerAdfMultipickDetected" => Some("The scanner took in several pages at once"),
        "ScannerAdfMispick" | "ScannerAdfInputTrayFailed" | "ScannerAdfInputTrayOverloaded" => Some("The scanner could not take in the next page"),
        "ScannerAdfDuplexPageTooShort" | "ScannerAdfDuplexPageTooLong" => Some("The size of a page does not fit the feeder"),
        _ => None,
    }
}

/// Why no page came after the question for page number `page`: 404, 409 and 410 are the usual end, but
/// some scanners answer the same after a jam, and only their status tells the two apart. `None` means
/// that the next page is still on its way.
fn ending(code: u16, status: &str, place: &str, source: &str, page: usize) -> Option<Answer<String>> {
    let last = |address: &str| address.trim_end_matches('/').rsplit('/').next().map(str::to_owned);
    let job = parts(status, "JobInfo").into_iter().find(|job| part(job, "JobUri").is_some_and(|address| last(address) == last(place)));
    let state = job.and_then(|job| part(job, "JobState")).unwrap_or_default();
    let is_end = matches!(code, 404 | 409 | 410);
    let is_glass = source == "Platen";
    let usual = Some(Ok(if page == 1 && !is_glass { "sane_start: Document feeder out of documents".into() } else { String::new() }));
    if state == "Completed" && page > 1 && (is_end || job.is_some_and(|job| count(job, "ImagesToTransfer") == 0.0)) {
        return usual;
    }
    if let Some(trouble) = feeder_trouble(status).filter(|_| !is_glass) {
        return Some(Err(trouble.into()));
    }
    let feeder = part(status, "AdfState").filter(|_| !is_glass);
    match state {
        // Some give up like this when there was no paper from the beginning.
        "Aborted" | "Canceled" if is_end && page == 1 && feeder == Some("ScannerAdfEmpty") => usual,
        "Aborted" => Some(Err("The scanner ended the scan too early".into())),
        "Canceled" => Some(Err("The scan was canceled at the scanner".into())),
        "Processing" | "Pending" if is_end && feeder == Some("ScannerAdfLoaded") => None,
        _ if is_end => usual,
        _ if code == 503 => Some(Err("The scanner is busy. Try again in a moment".into())),
        _ => Some(Err(format!("The scanner reported an error ({code})"))),
    }
}

/// An empty text when the scanner has no status, or does not give it.
fn status_of(base: &str) -> String {
    curl(&[], &format!("{base}/ScannerStatus"), None, 8).ok().filter(|(code, _)| *code == 200).map(|(_, text)| text).unwrap_or_default()
}

/// Brings the pages into the folder as "1", "2" and so on, and returns why it ended.
pub fn scan(base: &str, job: &Job, folder: &Path, stopped: impl Fn() -> bool, mut tell: impl FnMut(usize)) -> Answer<String> {
    let begin = || curl(&[], &format!("{base}/ScanJobs"), Some(&words(job)), 30);
    let (mut code, mut location) = begin()?;
    // It may still warm up, or finish what somebody else began.
    for _ in 0..10 {
        if code != 503 || stopped() {
            break;
        }
        std::thread::sleep(Duration::from_secs(2));
        (code, location) = begin()?;
    }
    let place = match code {
        201 => place_of(base, &location).ok_or("The answer of the scanner was not understood")?,
        409 => return ending(409, &status_of(base), "", &job.source, 1).unwrap_or_else(|| Err("The scanner is busy. Try again in a moment".into())),
        503 => return Err("The scanner is busy. Try again in a moment".into()),
        _ => return Err(format!("The scanner did not start ({code})")),
    };
    let (mut page, mut waited) = (1, 0);
    // It only gets the name of a page when it is whole.
    let new = folder.join("part");
    let result = loop {
        if stopped() {
            break Ok(String::new());
        }
        tell(page);
        let code = match curl(&["--output", &new.to_string_lossy()], &format!("{place}/NextDocument"), None, 180) {
            Ok((code, _)) => code,
            Err(reason) => break Err(reason),
        };
        if code == 200 {
            if let Err(error) = fs::rename(&new, folder.join(page.to_string())) {
                break Err(crate::files::why(error));
            }
            (page, waited) = (page + 1, 0);
        } else {
            let end = if code == 503 && waited < 60 { None } else { ending(code, &status_of(base), &place, &job.source, page) };
            match end {
                Some(end) => break end,
                None if waited >= 60 => break Err("The scanner ended the scan too early".into()),
                None => {
                    waited += 1;
                    std::thread::sleep(Duration::from_secs(1));
                }
            }
        }
        // The glass has one page, and some scanners would wait for the next one.
        if code == 200 && job.source == "Platen" {
            break Ok(String::new());
        }
    };
    let _ = fs::remove_file(new);
    let _ = curl(&["--request", "DELETE"], &place, None, 10);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    const CAPS: &str = r#"<?xml version="1.0"?><scan:ScannerCapabilities xmlns:scan="x" xmlns:pwg="y">
<pwg:Version>2.63</pwg:Version><pwg:MakeAndModel>HP OfficeJet 8010</pwg:MakeAndModel>
<scan:Platen><scan:PlatenInputCaps><scan:MinWidth>8</scan:MinWidth><scan:MaxWidth>2550</scan:MaxWidth><scan:MaxHeight>3508</scan:MaxHeight>
<scan:SettingProfiles><scan:SettingProfile name="p1"><scan:ColorModes><scan:ColorMode>Grayscale8</scan:ColorMode><scan:ColorMode>RGB24</scan:ColorMode></scan:ColorModes>
<scan:SupportedResolutions><scan:DiscreteResolutions><scan:DiscreteResolution><scan:XResolution>300</scan:XResolution><scan:YResolution>300</scan:YResolution></scan:DiscreteResolution>
<scan:DiscreteResolution><scan:XResolution>75</scan:XResolution><scan:YResolution>75</scan:YResolution></scan:DiscreteResolution></scan:DiscreteResolutions></scan:SupportedResolutions></scan:SettingProfile></scan:SettingProfiles></scan:PlatenInputCaps></scan:Platen>
<scan:Adf><scan:AdfSimplexInputCaps><scan:MaxWidth>2550</scan:MaxWidth></scan:AdfSimplexInputCaps><scan:Empty/></scan:Adf></scan:ScannerCapabilities>"#;

    #[test]
    fn a_scanner_says_what_it_can() {
        let scanner = read("http://1.2.3.4:80/eSCL", "x", CAPS).unwrap();
        assert_eq!((scanner.name.as_str(), scanner.id.as_str()), ("HP OfficeJet 8010", "escl http://1.2.3.4:80/eSCL"));
        assert_eq!(scanner.sources.iter().map(|source| source.id.as_str()).collect::<Vec<_>>(), ["Platen", "Adf"]);
        assert_eq!((scanner.modes, scanner.resolutions), (vec!["gray".to_owned(), "color".to_owned()], vec![75, 300]));
        assert_eq!(scanner.size.0.round(), 216.0);
        assert!(read("http://1.2.3.4:80/eSCL", "x", "<html></html>").is_none());
        assert_eq!(resolutions("<a:XResolutionRange><a:Min>50</a:Min><a:Max>250</a:Max></a:XResolutionRange>"), [75, 100, 150, 200]);
    }

    fn status(adf: &str, state: &str) -> String {
        format!(
            "<scan:ScannerStatus><pwg:State>Idle</pwg:State><scan:AdfState>{adf}</scan:AdfState><scan:Jobs>\
            <scan:JobInfo><pwg:JobUri>/eSCL/ScanJobs/6</pwg:JobUri><pwg:JobState>Aborted</pwg:JobState></scan:JobInfo>\
            <scan:JobInfo><pwg:JobUri>/eSCL/ScanJobs/7</pwg:JobUri><pwg:JobState>{state}</pwg:JobState></scan:JobInfo></scan:Jobs></scan:ScannerStatus>"
        )
    }

    #[test]
    fn the_end_of_the_paper_is_told_from_a_fault() {
        let place = "http://192.168.1.9:80/eSCL/ScanJobs/7";
        let end = |code, status: &str, page| ending(code, status, place, "Feeder", page);
        let empty = Some(Ok("sane_start: Document feeder out of documents".to_owned()));
        for code in [404, 409, 410] {
            assert_eq!(end(code, &status("ScannerAdfEmpty", "Completed"), 3), Some(Ok(String::new())), "{code}");
            // A scanner without a status, or without jobs in it.
            assert_eq!((end(code, "", 3), end(code, "", 1)), (Some(Ok(String::new())), empty.clone()), "{code}");
            assert_eq!(end(code, &status("ScannerAdfJam", "Aborted"), 3), Some(Err("There is a paper jam".into())), "{code}");
            assert_eq!(end(code, &status("ScannerAdfJam", "Aborted"), 1), Some(Err("There is a paper jam".into())), "{code}");
        }
        assert_eq!(end(404, &status("ScannerAdfEmpty", "Aborted"), 1), empty);
        assert_eq!(end(410, &status("ScannerAdfEmpty", "Aborted"), 3), Some(Err("The scanner ended the scan too early".into())));
        assert_eq!(end(404, &status("ScannerAdfEmpty", "Processing"), 3), Some(Ok(String::new())));
        assert_eq!(end(404, &status("ScannerAdfLoaded", "Processing"), 3), None, "the next page is not ready yet");
        assert_eq!(end(500, "", 3), Some(Err("The scanner reported an error (500)".into())));
        assert_eq!(end(500, "", 1), Some(Err("The scanner reported an error (500)".into())));
        // The feeder says nothing about a page on the glass.
        assert_eq!(ending(404, &status("ScannerAdfJam", ""), place, "Platen", 1), Some(Ok(String::new())));
    }

    /// A scanner that gives each of these answers to one question for a page.
    fn pretend(pages: Vec<(u16, &'static str, usize)>, status: String) -> String {
        use std::io::{BufRead, BufReader, Read, Write};
        let door = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/eSCL", door.local_addr().unwrap());
        std::thread::spawn(move || {
            let mut pages = pages.into_iter();
            for stream in door.incoming() {
                let mut stream = BufReader::new(stream.unwrap());
                let (mut first, mut line, mut length) = (String::new(), String::new(), 0);
                stream.read_line(&mut first).unwrap();
                while stream.read_line(&mut line).unwrap() > 2 {
                    length = line.to_ascii_lowercase().strip_prefix("content-length:").map_or(length, |text| text.trim().parse().unwrap());
                    line.clear();
                }
                stream.read_exact(&mut vec![0; length]).unwrap();
                let (code, body, long) = match first.split(' ').nth(1).unwrap() {
                    "/eSCL/ScanJobs" => (201, "", 0),
                    "/eSCL/ScannerStatus" => (200, status.as_str(), status.len()),
                    "/eSCL/ScanJobs/7/NextDocument" => pages.next().unwrap(),
                    _ => (200, "", 0),
                };
                let head = format!("HTTP/1.1 {code} x\r\nlocation: /eSCL/ScanJobs/7\r\ncontent-length: {long}\r\nconnection: close\r\n\r\n");
                stream.get_mut().write_all(format!("{head}{body}").as_bytes()).unwrap();
            }
        });
        base
    }

    #[test]
    fn a_jam_after_two_pages_is_told() {
        let folder = std::env::temp_dir().join(format!("uos-escl-{}", std::process::id()));
        let job = Job { source: "Feeder".into(), mode: "gray".into(), resolution: 300, area: (0.0, 0.0, 210.0, 297.0) };
        let run = |pages, status| {
            let _ = fs::remove_dir_all(&folder);
            fs::create_dir_all(&folder).unwrap();
            let result = scan(&pretend(pages, status), &job, &folder, || false, |_| {});
            (result, fs::read_dir(&folder).unwrap().count())
        };
        let two = vec![(200, "one", 3), (200, "two", 3), (404, "", 0)];
        assert_eq!(run(two.clone(), status("ScannerAdfEmpty", "Completed")), (Ok(String::new()), 2));
        assert_eq!(run(two, status("ScannerAdfJam", "Aborted")), (Err("There is a paper jam".into()), 2));
        // The connection breaks in the middle of a page. Half of it is not a page.
        let (result, count) = run(vec![(200, "one", 3), (200, "tw", 300)], String::new());
        assert!(result.is_err() && count == 1);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_job_stays_with_its_scanner() {
        let base = "http://192.168.1.9:80/eSCL";
        assert_eq!(place_of(base, "http://HP8010.local/eSCL/ScanJobs/12-a").unwrap(), "http://192.168.1.9:80/eSCL/ScanJobs/12-a");
        assert_eq!(place_of(base, "/eSCL/ScanJobs/12").unwrap(), "http://192.168.1.9:80/eSCL/ScanJobs/12");
        for bad in ["http://evil.example/other", "/eSCL/../x", "/eSCL/a b", ""] {
            assert_eq!(place_of(base, bad), None, "{bad}");
        }
        let job = Job { source: "Duplex".into(), mode: "gray".into(), resolution: 300, area: (0.0, 0.0, 210.0, 297.0) };
        let words = words(&job);
        assert!(words.contains("<pwg:InputSource>Feeder<") && words.contains("<scan:Duplex>true<") && words.contains("<pwg:Width>2480<"));
        assert_eq!(part(&words, "ColorMode"), Some("Grayscale8"));
    }
}
