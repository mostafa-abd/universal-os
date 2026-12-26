//! Printing: the printers, what waits for them, and paper from pictures, text, PDF files and the
//! pages of our own apps. CUPS does the work, and comes only when somebody wants to print, see
//! the warden. Saving as a PDF works without it.

mod drawing;
mod ink;
mod paper;

use crate::dnssd::{self, Offer};
use crate::files;
use crate::run::{run, words_of, Answer};
use crate::warden;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

const TEST_PAGE: &str = "/usr/share/cups/data/default-testpage.pdf";

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let text = |at: usize| args.get(at).and_then(Value::as_str).unwrap_or_default();
    let done = |_: String| Value::Null;
    match name {
        "print.state" => Ok(state()),
        "print.look" => look(),
        "print.options" => options(text(0)),
        "print.ink" => ink::ink(text(0)),
        "print.choose" => choose(text(0), args.get(1).unwrap_or(&Value::Null)).map(|()| Value::Null),
        "print.default" => run("lpoptions", &["-d", printer(text(0))?], 10).map(done),
        "print.test" => run("lp", &["-d", printer(text(0))?, "-t", "Test page", TEST_PAGE], 30).map(done),
        "print.cancel" => run("cancel", &[&args.first().and_then(Value::as_u64).unwrap_or(0).to_string()], 20).map(done),
        "print.preview" => preview(args.first().unwrap_or(&Value::Null)),
        "print.start" => start(args.first().unwrap_or(&Value::Null)),
        _ => Err(format!("Unknown request: {name}")),
    }
}

fn is_ready() -> bool {
    Path::new("/usr/sbin/cupsd").exists()
}

/// The name of a queue. CUPS allows nearly every letter, but none that begins an option.
fn printer(name: &str) -> Answer<&str> {
    let good = !name.is_empty() && !name.starts_with('-') && name.len() <= 127 && name.bytes().all(|byte| byte.is_ascii_graphic() && !b"/#\"'\\<>?".contains(&byte));
    if good { Ok(name) } else { Err("This printer is no longer available".into()) }
}

/* ---------- Printers ---------- */

/// What lpstat -d -l -p -v says. The lines after a printer begin with a tab.
fn read_printers(text: &str) -> Vec<Value> {
    let first = text.lines().find_map(|line| line.strip_prefix("system default destination: ")).unwrap_or_default();
    let mut printers: Vec<Value> = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("printer ") {
            let (name, state) = rest.split_once(' ').unwrap_or((rest, ""));
            let state = if state.starts_with("disabled") { "stopped" } else if state.starts_with("now printing") { "prints" } else { "ready" };
            printers.push(json!({ "id": name, "name": name.replace('_', " "), "first": name == first, "state": state, "problem": "", "address": "" }));
        } else if let Some((name, address)) = line.strip_prefix("device for ").and_then(|rest| rest.split_once(": ")) {
            if let Some(printer) = printers.iter_mut().find(|printer| printer["id"] == name) {
                printer["address"] = address.into();
            }
        } else if let (Some(line), Some(printer)) = (line.strip_prefix('\t'), printers.last_mut()) {
            if let Some(shown) = line.strip_prefix("Description: ").filter(|shown| !shown.trim().is_empty()) {
                printer["name"] = shown.trim().into();
            } else if let Some(alerts) = line.strip_prefix("Alerts: ") {
                printer["problem"] = trouble(alerts).into();
            }
        }
    }
    printers
}

/// The words of printers for what is wrong, the worst first.
fn trouble(alerts: &str) -> &'static str {
    const WORDS: [(&str, &str); 14] = [
        ("media-jam", "There is a paper jam"), ("media-empty", "There is no paper"), ("media-needed", "There is no paper"),
        ("door-open", "A door is open"), ("cover-open", "A cover is open"), ("toner-empty", "The toner is empty"),
        ("marker-supply-empty", "The ink is empty"), ("connecting-to-device", "It does not respond yet"), ("offline", "It is off, or not in this network"),
        ("shutdown", "It is off"), ("timed-out", "It does not respond"), ("toner-low", "The toner is nearly empty"),
        ("marker-supply-low", "The ink is nearly empty"), ("media-low", "The paper is almost empty"),
    ];
    WORDS.iter().find(|(word, _)| alerts.contains(word)).map_or("", |(_, words)| words)
}

/// What ipptool -j says about jobs. It writes several of them into one object without a comma
/// between, so this reads lines: a job begins where a name comes for the second time.
fn read_jobs(text: &str) -> Vec<Value> {
    let mut jobs: Vec<serde_json::Map<String, Value>> = Vec::new();
    for line in text.lines() {
        let line = line.trim().trim_end_matches(',');
        let Some((key, value)) = line.split_once("\": ") else { continue };
        let (key, Ok(value)) = (key.trim_start_matches('"'), serde_json::from_str::<Value>(value)) else { continue };
        if key == "group-tag" {
            jobs.push(Default::default());
        } else if let Some(job) = jobs.last_mut() {
            if job.contains_key(key) {
                jobs.push(Default::default());
            }
            jobs.last_mut().unwrap().insert(key.to_owned(), value);
        }
    }
    jobs.into_iter().filter_map(|job| {
        let id = job.get("job-id")?.as_u64()?;
        let printer = job.get("job-printer-uri").and_then(Value::as_str).and_then(|uri| uri.rsplit('/').next()).unwrap_or_default();
        let state = match job.get("job-state").and_then(Value::as_u64) { Some(4) => "held", Some(5) => "prints", Some(6) => "stopped", _ => "waits" };
        Some(json!({ "id": id, "name": job.get("job-name"), "printer": printer, "state": state, "pages": job.get("job-impressions-completed"), "since": job.get("time-at-creation") }))
    }).collect()
}

const JOBS: &str = r#"{
  NAME "Jobs"
  OPERATION Get-Jobs
  GROUP operation-attributes-tag
  ATTR charset attributes-charset utf-8
  ATTR language attributes-natural-language en
  ATTR uri printer-uri ipp://localhost/
  ATTR name requesting-user-name $user
  ATTR keyword which-jobs not-completed
  ATTR keyword requested-attributes job-id,job-name,job-state,job-printer-uri,job-impressions-completed,time-at-creation
}
"#;

fn jobs() -> Vec<Value> {
    let Ok(folder) = paper::scratch() else { return Vec::new() };
    let file = folder.join("jobs.test");
    if std::fs::write(&file, JOBS).is_err() {
        return Vec::new();
    }
    read_jobs(&words_of("ipptool", &["-j", "ipp://localhost/", &file.to_string_lossy()], 10))
}

/// Whether something is on its way to the paper right now.
pub fn prints() -> bool {
    is_ready() && jobs().iter().any(|job| job["state"] == "prints")
}

fn state() -> Value {
    if !is_ready() {
        return json!({ "ready": false, "printers": [], "jobs": [] });
    }
    let printers = read_printers(&words_of("lpstat", &["-d", "-l", "-p", "-v"], 15));
    // Nothing asks CUPS for more when there is nothing to know.
    let jobs = if printers.is_empty() { Vec::new() } else { jobs() };
    json!({ "ready": true, "printers": printers, "jobs": jobs })
}

/* ---------- Finding printers ---------- */

/// Whether it takes the plain formats of today, so that it needs no driver.
fn needs_no_driver(offer: &Offer) -> bool {
    let formats = offer.say("pdl").to_lowercase();
    !offer.say("URF").is_empty() || ["image/urf", "image/pwg-raster", "application/pdf"].iter().any(|format| formats.contains(format))
}

fn address_of(offer: &Offer) -> String {
    let way = if offer.kind.starts_with("_ipps") { "ipps" } else { "ipp" };
    let path = offer.say("rp").trim_start_matches('/');
    format!("{way}://{}:{}/{path}", offer.host.trim_end_matches('.'), offer.port)
}

/// Printers in the network, and those on a cable once printing is there.
fn look() -> Answer<Value> {
    let known = words_of("lpstat", &["-v"], 10);
    let mut found: Vec<Value> = Vec::new();
    for offer in dnssd::look(&["_ipp._tcp", "_ipps._tcp"], Duration::from_secs(4)) {
        let address = address_of(&offer);
        // The same printer offers both ways. One is enough.
        if found.iter().any(|other| other["name"] == offer.name.as_str()) {
            continue;
        }
        found.push(json!({
            "name": offer.name, "model": offer.say("ty"), "place": offer.say("note"), "address": address, "way": "network",
            "driverless": needs_no_driver(&offer), "known": known.contains(offer.host.trim_end_matches('.')),
        }));
    }
    let cable = if is_ready() { warden::ask(&json!({ "ask": "printer-ways" }), |_| ()).unwrap_or_default() } else { Value::Null };
    for one in cable["new"].as_array().into_iter().flatten() {
        let address = one["address"].as_str().unwrap_or_default();
        found.push(json!({ "name": one["name"], "model": one["name"], "place": "", "address": address, "way": "cable", "driverless": true, "known": known.contains(address) }));
    }
    for address in cable["old"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        let name = name_on_cable(address);
        // ipp-usb has it already, in the better way.
        if !found.iter().any(|other| other["way"] == "cable" && other["name"].as_str().is_some_and(|other| other.contains(&name) || name.contains(other))) {
            found.push(json!({ "name": name, "model": name, "place": "", "address": address, "way": "cable", "driverless": false, "known": known.contains(address) }));
        }
    }
    Ok(found.into())
}

/// "usb://Brother/HL-1110%20series?serial=1" is a "Brother HL-1110 series".
fn name_on_cable(address: &str) -> String {
    let path = address.split_once(":/").map_or(address, |(_, rest)| rest).trim_start_matches('/');
    let path = path.split('?').next().unwrap_or_default().replace("%20", " ");
    path.trim_start_matches("usb/").replace(['/', '_'], " ")
}

/* ---------- Paper and other choices ---------- */

/// "Duplex/2-Sided Printing: *None DuplexNoTumble", as the key, the choices and the one in use.
fn read_options(text: &str) -> Vec<(&str, Vec<&str>, &str)> {
    text.lines().filter_map(|line| {
        let (key, choices) = line.split_once(':')?;
        let choices: Vec<&str> = choices.split_whitespace().collect();
        let now = choices.iter().find_map(|choice| choice.strip_prefix('*')).unwrap_or_default();
        Some((key.split('/').next()?, choices.iter().map(|choice| choice.trim_start_matches('*')).collect(), now))
    }).collect()
}

fn options(name: &str) -> Answer<Value> {
    let text = run("lpoptions", &["-p", printer(name)?, "-l"], 20)?;
    let all = read_options(&text);
    let find = |key: &str| all.iter().find(|(other, _, _)| *other == key);
    let (papers, paper) = find("PageSize").map_or((Vec::new(), ""), |(_, choices, now)| (choices.iter().copied().filter(|choice| !choice.starts_with("Custom")).collect(), *now));
    let colors = find("ColorModel").map(|(_, choices, now)| (choices.iter().any(|choice| !is_gray(choice)), !is_gray(now)));
    let sides = find("Duplex").map(|(_, choices, now)| (choices.len() > 1, *now != "None"));
    Ok(json!({
        "papers": papers, "paper": paper, "canColor": colors.is_some_and(|(can, _)| can), "color": colors.is_some_and(|(_, now)| now),
        "canBoth": sides.is_some_and(|(can, _)| can), "both": sides.is_some_and(|(_, now)| now),
    }))
}

fn is_gray(choice: &str) -> bool {
    let choice = choice.to_lowercase();
    ["gray", "grey", "mono", "black"].iter().any(|word| choice.contains(word))
}

/// What counts for this printer from now on, in all apps.
fn choose(name: &str, wish: &Value) -> Answer<()> {
    let name = printer(name)?;
    let text = run("lpoptions", &["-p", name, "-l"], 20)?;
    let all = read_options(&text);
    let mut words = Vec::new();
    if let Some(paper) = wish["paper"].as_str() {
        let good = all.iter().any(|(key, choices, _)| *key == "PageSize" && choices.contains(&paper));
        words.push(if good { format!("PageSize={paper}") } else { return Err("The printer does not have this paper".into()) });
    }
    if let Some(both) = wish["both"].as_bool() {
        words.push(format!("Duplex={}", if both { "DuplexNoTumble" } else { "None" }));
    }
    if let Some(color) = wish["color"].as_bool() {
        let choice = all.iter().find(|(key, _, _)| *key == "ColorModel").and_then(|(_, choices, _)| choices.iter().find(|choice| is_gray(choice) != color));
        words.push(format!("ColorModel={}", choice.ok_or("The printer does not support this")?));
    }
    for word in words {
        run("lpoptions", &["-p", name, "-o", &word], 10)?;
    }
    Ok(())
}

/* ---------- Printing ---------- */

/// "1-3, 5" for lp. An empty text means all pages.
fn pages(text: &str) -> Answer<String> {
    let text: String = text.chars().filter(|letter| !letter.is_whitespace()).collect();
    let good = |part: &str| {
        let (from, to) = part.split_once('-').unwrap_or((part, part));
        matches!((from.parse::<u32>(), to.parse::<u32>()), (Ok(from), Ok(to)) if from > 0 && from <= to)
    };
    if text.is_empty() || text.split(',').all(good) { Ok(text) } else { Err("Enter pages such as 1-3, 5".into()) }
}

fn title(wish: &Value) -> String {
    let title: String = wish["title"].as_str().unwrap_or_default().chars().filter(|letter| !letter.is_control()).take(100).collect();
    if title.trim().is_empty() { "Document".into() } else { title.trim().trim_start_matches('-').to_owned() }
}

fn words(wish: &Value, name: &str) -> Answer<Vec<String>> {
    let mut words = vec!["-d".to_owned(), printer(name)?.to_owned(), "-t".to_owned(), title(wish), "-n".to_owned(), wish["copies"].as_u64().unwrap_or(1).clamp(1, 99).to_string()];
    let pages = pages(wish["pages"].as_str().unwrap_or_default())?;
    if !pages.is_empty() {
        words.extend(["-P".to_owned(), pages]);
    }
    let mut option = |word: String| words.extend(["-o".to_owned(), word]);
    if let Some(both) = wish["both"].as_bool() {
        option(format!("sides={}", if !both { "one-sided" } else if wish["landscape"] == true { "two-sided-short-edge" } else { "two-sided-long-edge" }));
    }
    if let Some(color) = wish["color"].as_bool() {
        option(format!("print-color-mode={}", if color { "color" } else { "monochrome" }));
    }
    if let Some(paper) = wish["paper"].as_str().filter(|paper| !paper.is_empty() && paper.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))) {
        option(format!("media={paper}"));
    }
    match wish["sheet"].as_u64() {
        Some(count @ (2 | 4 | 6 | 9 | 16)) => option(format!("number-up={count}")),
        // A page that is a bit larger than the paper is made smaller, and not cut.
        _ => option("fit-to-page".to_owned()),
    }
    Ok(words)
}

/// The first pages as pictures, and how many there are. Only with the programs that printing brings.
fn preview(wish: &Value) -> Answer<Value> {
    let file = paper::pdf(wish)?;
    let count = words_of("pdfinfo", &[&file.path.to_string_lossy()], 20).lines().find_map(|line| line.strip_prefix("Pages:")?.trim().parse::<u32>().ok());
    let page = wish["page"].as_u64().unwrap_or(1).clamp(1, 9999).to_string();
    // Two windows can ask at the same time.
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let start = paper::scratch()?.join(format!("page-{}", COUNT.fetch_add(1, Ordering::Relaxed)));
    let made = run("pdftoppm", &["-png", "-r", "60", "-f", &page, "-l", &page, "-singlefile", &file.path.to_string_lossy(), &start.to_string_lossy()], 30);
    let picture = start.with_extension("png");
    let bytes = made.ok().and_then(|_| std::fs::read(&picture).ok());
    let _ = std::fs::remove_file(&picture);
    Ok(json!({ "pages": count, "picture": bytes.map(|bytes| format!("data:image/png;base64,{}", files::base64(&bytes))) }))
}

fn start(wish: &Value) -> Answer<Value> {
    let name = wish["printer"].as_str().unwrap_or_default();
    // Checked before the slow part.
    let words = if name.is_empty() { Vec::new() } else { words(wish, name)? };
    let file = paper::pdf(wish)?;
    if name.is_empty() {
        let place = save(&file.path, &title(&json!({ "title": wish["name"].as_str().or(wish["title"].as_str()) })), wish["folder"].as_str().unwrap_or("Documents"))?;
        return Ok(json!({ "path": files::page_path(&place) }));
    }
    let path = file.path.to_string_lossy().into_owned();
    let args: Vec<&str> = words.iter().map(String::as_str).chain(["--", &path]).collect();
    run("lp", &args, 60).map(|_| Value::Null)
}

fn save(pdf: &Path, title: &str, folder: &str) -> Answer<PathBuf> {
    let folder = files::existing(folder)?;
    if !folder.is_dir() {
        return Err("This is not a folder".into());
    }
    let name = title.replace('/', "-");
    let name = name.trim_start_matches('.');
    let name = if name.to_lowercase().ends_with(".pdf") { name.to_owned() } else { format!("{name}.pdf") };
    let place = files::free(&folder, files::good_name(&name)?);
    crate::safe::copy(pdf, &place).map_err(files::why)?;
    Ok(place)
}

/// At the start: what a crash left behind.
pub fn prepare() {
    paper::clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_words_of_lpstat_become_printers() {
        let text = "system default destination: Jet\nprinter Jet is idle.  enabled since Fri\n\tForm mounted:\n\tDescription: Acme Jet (2nd floor)\n\tAlerts: none\nprinter Old_One disabled since Fri -\n\treason unknown\n\tAlerts: media-empty-error\nprinter New now printing New-3.  enabled since Fri\n\tPrinting.\n\tDescription: \ndevice for Jet: ipp://jet.local:631/ipp/print\n";
        let printers = read_printers(text);
        assert_eq!(printers.len(), 3);
        assert_eq!((&printers[0]["name"], &printers[0]["first"], &printers[0]["address"]), (&json!("Acme Jet (2nd floor)"), &json!(true), &json!("ipp://jet.local:631/ipp/print")));
        assert_eq!((&printers[1]["name"], &printers[1]["state"], &printers[1]["problem"]), (&json!("Old One"), &json!("stopped"), &json!("There is no paper")));
        assert_eq!((&printers[2]["name"], &printers[2]["state"]), (&json!("New"), &json!("prints")));
    }

    #[test]
    fn jobs_are_told_apart() {
        let text = r#"[
    {
        "group-tag": "operation-attributes-tag",
        "attributes-charset": "utf-8"
    },
    {
        "group-tag": "job-attributes-tag",
        "job-printer-uri": "ipp://localhost:631/printers/Jet",
        "job-name": "Letter to Mona, 1 \"x\"",
        "job-id": 1,
        "job-state": 5,
        "job-printer-state-message": "It is off."
        "job-printer-uri": "ipp://localhost:631/printers/Jet",
        "job-name": "Second",
        "job-id": 2,
        "job-state": 3
    }
]"#;
        let jobs = read_jobs(text);
        assert_eq!((jobs.len(), &jobs[0]["printer"], &jobs[0]["state"], &jobs[1]["state"]), (2, &json!("Jet"), &json!("prints"), &json!("waits")));
        assert_eq!((&jobs[0]["name"], &jobs[1]["name"]), (&json!("Letter to Mona, 1 \"x\""), &json!("Second")));
        assert!(read_jobs("no answer").is_empty());
    }

    #[test]
    fn choices_become_words() {
        assert_eq!(pages(" 1-3, 5 ").unwrap(), "1-3,5");
        assert!(pages("3-1").is_err() && pages("a").is_err() && pages("0").is_err() && pages("1-3 -o x").is_err());
        let words = words(&json!({ "title": "-x\ny", "copies": 200, "pages": "2", "both": true, "color": false, "paper": "A4 -o x" }), "Jet").unwrap().join(" ");
        assert_eq!(words, "-d Jet -t xy -n 99 -P 2 -o sides=two-sided-long-edge -o print-color-mode=monochrome -o fit-to-page");
        let options = read_options("PageSize/Media Size: A4 *Letter Custom.WIDTHxHEIGHT\nDuplex/2-Sided: *None DuplexNoTumble\n");
        assert_eq!(options[0], ("PageSize", vec!["A4", "Letter", "Custom.WIDTHxHEIGHT"], "Letter"));
    }

    #[test]
    fn printers_on_a_cable_have_a_name() {
        assert_eq!(name_on_cable("usb://Brother/HL-1110%20series?serial=1"), "Brother HL-1110 series");
        assert_eq!(name_on_cable("hp:/usb/Officejet_4500?serial=1"), "Officejet 4500");
    }
}
