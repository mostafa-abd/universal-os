//! Printers, by CUPS. Everybody may print, but only root may add a printer.

use crate::choices;
use crate::extras;
use crate::run::{run, Answer};
use serde_json::{json, Value};
use std::path::Path;

/// The choice to let others in the network print here.
pub const SHARED: &str = "printers";

fn is_there() -> Answer<()> {
    if Path::new("/usr/sbin/cupsd").exists() { Ok(()) } else { Err("Printing is not installed yet".into()) }
}

/// "HP LaserJet (2nd floor)" as CUPS can name it: "HP_LaserJet_2nd_floor".
fn queue(name: &str) -> String {
    let words: String = name.chars().map(|letter| if letter.is_ascii_alphanumeric() || letter == '-' { letter } else { '_' }).collect();
    let mut plain = words.split('_').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("_");
    plain.truncate(100);
    let plain = plain.trim_matches(['-', '_']);
    if plain.is_empty() { "Printer".into() } else { plain.into() }
}

/// A queue that is there already, by its own name.
fn known(name: &str) -> Answer<&str> {
    let good = !name.is_empty() && !name.starts_with('-') && name.len() <= 127 && name.bytes().all(|byte| byte.is_ascii_graphic() && !b"/#\"'\\<>?".contains(&byte));
    if good { Ok(name) } else { Err("Unknown printer".into()) }
}

fn good_address(address: &str) -> Answer<&str> {
    let ways = ["ipp://", "ipps://", "socket://", "lpd://", "usb://", "hp:/", "dnssd://"];
    let good = ways.iter().any(|way| address.len() > way.len() && address.starts_with(way))
        && address.len() <= 500 && address.bytes().all(|byte| byte.is_ascii_graphic() && !b"\"'<>\\`".contains(&byte));
    if good { Ok(address) } else { Err("This is not the address of a printer".into()) }
}

/// Without a driver, the printer says itself what it can.
pub fn add(name: &str, address: &str, driver: &str) -> Answer<()> {
    is_there()?;
    let address = good_address(address)?;
    if !driver.is_empty() && !driver_list("")?.iter().any(|(id, _)| id == driver) {
        return Err("This driver does not exist".into());
    }
    let shown: String = name.chars().filter(|letter| !letter.is_control()).take(100).collect();
    let queue = free_queue(&queue(&shown));
    let model = if driver.is_empty() { "everywhere" } else { driver };
    let shared = if are_shared(&choices::read()) { "printer-is-shared=true" } else { "printer-is-shared=false" };
    let args = ["-p", &queue, "-E", "-v", address, "-m", model, "-D", shown.trim(), "-o", shared, "-o", "printer-error-policy=retry-current-job"];
    run("lpadmin", &args, 90).map_err(|reason| {
        let _ = run("lpadmin", &["-x", &queue], 20);
        plain(&reason)
    })?;
    if run("lpstat", &["-d"], 20).is_ok_and(|text| text.contains("no system default")) {
        run("lpadmin", &["-d", &queue], 20)?;
    }
    Ok(())
}

fn free_queue(name: &str) -> String {
    let is_free = |name: &String| !Path::new("/etc/cups/ppd").join(format!("{name}.ppd")).exists() && !run("lpstat", &["-v", name], 20).is_ok_and(|text| text.contains("device for"));
    std::iter::once(name.to_owned()).chain((2..).map(|count| format!("{name}_{count}"))).find(is_free).unwrap()
}

fn plain(reason: &str) -> String {
    let reason = reason.trim_start_matches("lpadmin: ");
    if reason.contains("Unable to connect") || reason.contains("resolution") || reason.contains("resolve") {
        "The printer does not respond. Is it on, and in the same network?".into()
    } else if reason.contains("not supported") || reason.contains("does not support") {
        "This printer cannot report its abilities. It requires a driver".into()
    } else {
        format!("The printer was not added ({reason})")
    }
}

pub fn remove(name: &str) -> Answer<()> {
    run("lpadmin", &["-x", known(name)?], 30).map(drop)
}

pub fn are_shared(choices: &Value) -> bool {
    choices[SHARED] == true
}

/// Lets others in this network print on the printers of this computer, or no longer.
pub fn share(on: bool) -> Answer<()> {
    is_there()?;
    if on && !extras::is_on(&choices::read(), "printing") {
        return Err("First turn on printing".into());
    }
    run("cupsctl", &[if on { "--share-printers" } else { "--no-share-printers" }], 60)?;
    let shared = format!("printer-is-shared={on}");
    for queue in queues(&run("lpstat", &["-v"], 30).unwrap_or_default()) {
        run("lpadmin", &["-p", queue, "-o", &shared], 60)?;
    }
    choices::keep(SHARED, if on { true.into() } else { Value::Null })?;
    if extras::is_on(&choices::read(), "printing") { extras::turn("printing", true) } else { Ok(()) }
}

/// "device for Jet: ipp://jet.local/ipp/print" is the queue "Jet".
fn queues(text: &str) -> Vec<&str> {
    text.lines().filter_map(|line| line.strip_prefix("device for ")?.split_once(": ")).map(|(name, _)| name).filter(|name| known(name).is_ok()).collect()
}

/// After a problem, such as no paper for a long time, a printer can stand still.
pub fn resume(name: &str) -> Answer<()> {
    let name = known(name)?;
    run("cupsenable", &[name], 30)?;
    run("cupsaccept", &[name], 30).map(drop)
}

/// "direct usb://HP/LaserJet%201020?serial=X" and "network ipp://jet.local:631/ipp/print".
fn read_ways(devices: &str) -> Vec<String> {
    let ways = devices.lines().filter_map(|line| line.split_once(' ')).map(|(_, address)| address.trim());
    ways.filter(|address| ["usb://", "hp:/"].iter().any(|start| address.starts_with(start)) && good_address(address).is_ok()).map(str::to_owned).collect()
}

/// Printers on a cable. Those in the network are found by the bridge.
pub fn ways() -> Answer<Value> {
    is_there()?;
    let old = read_ways(&run("lpinfo", &["--include-schemes", "usb,hp", "-v"], 40).unwrap_or_default());
    // ipp-usb makes a printer on a cable look like one in the network, on this computer only.
    let new = run("ippfind", &["-T", "3", "_ipp._tcp,local", "--exec", "echo", "{service_uri}", "{txt_ty}", ";"], 15).unwrap_or_default();
    let new: Vec<Value> = new.lines().filter_map(|line| line.split_once(' ')).filter(|(address, _)| address.contains(":600"))
        .map(|(address, name)| json!({ "address": address, "name": name })).collect();
    Ok(json!({ "old": old, "new": new }))
}

fn driver_list(text: &str) -> Answer<Vec<(String, String)>> {
    let all = || run("lpinfo", &["-m"], 60);
    let list = if text.is_empty() { all()? } else { matching(run("lpinfo", &["--make-and-model", text, "-m"], 60), all)? };
    Ok(list.lines().filter_map(|line| line.split_once(' ')).filter(|(id, _)| !id.starts_with("driverless") && *id != "everywhere").map(|(id, name)| (id.to_owned(), name.trim().to_owned())).collect())
}

/// CUPS calls it an error too when no name fits. The list of all drivers tells whether it works.
fn matching(found: Answer<String>, all: impl FnOnce() -> Answer<String>) -> Answer<String> {
    found.or_else(|_| all().map(|_| String::new()))
}

/// Drivers whose name has these words, the best ones first.
pub fn drivers(text: &str) -> Answer<Value> {
    is_there()?;
    let text: String = text.chars().filter(|letter| letter.is_ascii_alphanumeric() || " -_.".contains(*letter)).take(60).collect();
    let text = text.trim().trim_start_matches('-');
    let mut list = driver_list(text)?;
    list.sort_by_key(|(_, name)| !name.contains("recommended"));
    Ok(list.into_iter().take(100).map(|(id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>().into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_driver_is_not_the_same_as_no_answer() {
        assert_eq!(matching(Err("client-error-not-found".into()), || Ok("drv:///one.ppd One".into())), Ok(String::new()));
        assert!(matching(Err("Bad file descriptor".into()), || Err("Bad file descriptor".into())).is_err());
        assert_eq!(matching(Ok("a A".into()), || unreachable!()), Ok("a A".into()));
    }

    #[test]
    fn names_become_queues() {
        assert_eq!(queue("HP LaserJet (2nd floor)"), "HP_LaserJet_2nd_floor");
        assert_eq!(queue("طابعة"), "Printer");
        assert_eq!(queue("-x"), "x");
        assert!(known("HP_Laser").is_ok() && known("-x").is_err() && known("a/b").is_err() && known("").is_err());
    }

    #[test]
    fn queues_are_read() {
        assert_eq!(queues("device for Jet: ipp://jet.local:631/ipp/print\nlpstat: x\ndevice for HP_2: usb://HP/a?serial=1\n"), ["Jet", "HP_2"]);
    }

    #[test]
    fn addresses_are_checked() {
        assert!(good_address("ipp://jet.local:631/ipp/print").is_ok() && good_address("usb://HP/LaserJet%201020?serial=1").is_ok());
        for bad in ["", "ipp://", "file:///etc/shadow", "ipp://a b", "-x", "beh:/1/0/5/file:/etc/passwd", "ipp://a\"b"] {
            assert!(good_address(bad).is_err(), "{bad}");
        }
        let text = "network https\nnetwork ipp\ndirect usb://HP/LaserJet?serial=1\ndirect hp:/usb/x\nserial serial:/dev/ttyS0?baud=115200\n";
        assert_eq!(read_ways(text), ["usb://HP/LaserJet?serial=1", "hp:/usb/x"]);
    }
}
