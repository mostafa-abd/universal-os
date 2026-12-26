//! "Does this computer fit?" The rules are in data/fit.json, and the program for Windows has a copy
//! of them. Here is what this computer has, and nothing of it leaves the computer.

use crate::drivers::{parts, Part, State};
use crate::hardware::{has_secure_boot, Computer};
use crate::run::Answer;
use crate::{battery, disk_tools, owner};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

const TABLE: &str = include_str!("../data/fit.json");

fn is_true(rule: &Value, facts: &Value) -> bool {
    let Some(name) = rule["fact"].as_str() else { return true };
    let fact = &facts[name];
    if let Some(wanted) = rule.get("is") {
        return fact == wanted;
    }
    if fact.is_null() {
        return false;
    }
    if let Some(wanted) = rule.get("not") {
        return fact != wanted;
    }
    if let Some(limit) = rule["below"].as_f64() {
        return fact.as_f64().is_some_and(|number| number < limit);
    }
    // Maker and family of a processor, and the first and the last model.
    rule["in"].as_array().into_iter().flatten().any(|range| {
        let model = fact[2].as_u64().unwrap_or(0);
        range[0] == fact[0] && range[1] == fact[1] && range[2].as_u64() <= Some(model) && Some(model) <= range[3].as_u64()
    })
}

/// The answer for the whole computer, and one for each part.
fn judge(facts: &Value) -> Value {
    let table: Value = serde_json::from_str(TABLE).expect("the table is tested");
    let part = |part: &Value| {
        let rule = part["rules"].as_array()?.iter().find(|rule| is_true(rule, facts))?;
        let state = rule["state"].as_str()?;
        Some(json!({ "id": part["id"], "name": part["name"], "state": state, "text": rule["text"] }))
    };
    let all: Vec<Value> = table["parts"].as_array().into_iter().flatten().filter_map(part).collect();
    let has = |state: &str| all.iter().any(|part| part["state"] == state);
    let answer = if has("no") { "no" } else if has("limits") { "limits" } else { "works" };
    json!({ "answer": answer, "title": table["answers"][answer][0], "text": table["answers"][answer][1], "parts": all })
}

fn field<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines().find_map(|line| line.split_once(':').filter(|(name, _)| name.trim() == key)).map(|(_, value)| value.trim())
}

fn processor(text: &str) -> Value {
    let number = |key: &str| field(text, key).and_then(|value| value.parse::<u64>().ok());
    match (field(text, "vendor_id"), number("cpu family"), number("model")) {
        (Some(maker), Some(family), Some(model)) => json!([maker, family, model]),
        _ => Value::Null,
    }
}

/// One word for all adapters: the best of them counts.
fn wifi(parts: &[Part]) -> (&'static str, String) {
    let mut best = ("missing", String::new());
    let order = ["missing", "none", "newer", "closed", "file", "works"];
    for part in parts.iter().filter(|part| part.kind == "wifi") {
        let word = match (part.state, part.why) {
            (State::Works | State::Better, _) | (_, "off" | "switch") => "works",
            (_, "firmware") => "file",
            (_, "broadcom" | "b43" | "refused") => "closed",
            (_, "kernel") => "newer",
            _ => "none",
        };
        let place = |word: &str| order.iter().position(|one| *one == word);
        if place(word) > place(best.0) {
            best = (word, part.name.clone());
        }
    }
    best
}

fn graphics(parts: &[Part], drawn_by_processor: bool) -> (Option<&'static str>, String) {
    let cards: Vec<&Part> = parts.iter().filter(|part| part.kind == "graphics").collect();
    let is_of_nvidia = |part: &&&Part| part.driver.as_deref() == Some("nvidia") || part.why.starts_with("nvidia") || part.why == "refused";
    let free = cards.iter().find(|part| part.driver.is_some() && part.state != State::None && !is_of_nvidia(part));
    let (word, card) = if let Some(card) = cards.iter().find(|part| part.driver.as_deref() == Some("nvidia")) {
        (Some("closed"), Some(card))
    } else if let Some(card) = free {
        (if drawn_by_processor { None } else { Some("free") }, Some(card))
    } else if let Some(card) = cards.iter().find(is_of_nvidia) {
        (Some("nvidia"), Some(card))
    } else {
        (None, cards.first())
    };
    (word, card.map(|card| card.name.clone()).unwrap_or_default())
}

/// The disk of the system. Before the installation that is only the medium, so there it is an SSD with enough
/// room inside the computer, or the largest disk.
fn disk(disks: &Value, is_installed: bool) -> Value {
    let all = || disks.as_array().into_iter().flatten();
    let inside = all().filter(|disk| ["ssd", "disk"].iter().any(|kind| disk["kind"] == *kind));
    let best = inside.max_by_key(|disk| {
        let size = disk["size"].as_u64().unwrap_or(0);
        (disk["kind"] == "ssd" && size >= 32_000_000_000, size)
    });
    all().find(|disk| is_installed && disk["system"] == true).or(best).cloned().unwrap_or_default()
}

/// Small tablets and laptops have their disk on the bus of the cards. Only that one has a part to
/// start from.
fn with_soldered(mut disks: Value) -> Value {
    for disk in disks.as_array_mut().into_iter().flatten().filter(|disk| disk["kind"] == "card") {
        let name = disk["device"].as_str().unwrap_or_default().trim_start_matches("/dev/").to_owned();
        if !name.is_empty() && Path::new(&format!("/sys/class/block/{name}boot0")).exists() {
            disk["kind"] = "ssd".into();
        }
    }
    disks
}

pub fn look() -> Answer<Value> {
    let read = |file: &str| fs::read_to_string(file).unwrap_or_default();
    let parts = parts(&Computer::look(Path::new("/")));
    let info = read("/proc/cpuinfo");
    let memory = field(&read("/proc/meminfo"), "MemTotal").and_then(|text| text.split(' ').next()?.parse::<u64>().ok()).map(|kb| kb / 1024);
    let is_uefi = Path::new("/sys/firmware/efi").exists();
    let (wifi, wifi_name) = wifi(&parts);
    let (graphics, graphics_name) = graphics(&parts, std::env::var("UNIVERSAL_OS_GRAPHICS").is_ok_and(|graphics| graphics == "software"));
    let disk = disk(&with_soldered(disk_tools::list().unwrap_or_default()), owner::is_installed());
    let battery = battery::list().as_array().into_iter().flatten().filter_map(|battery| battery["health"].as_f64()).reduce(f64::min);
    let facts = json!({
        // This program exists only for these processors.
        "bits": 64, "cpu": processor(&info), "memory": memory,
        "firmware": if is_uefi { read("/sys/firmware/efi/fw_platform_size").trim().parse::<u64>().ok() } else { None },
        "secureBoot": has_secure_boot(), "disk": disk["size"], "kind": disk["kind"], "health": disk["health"]["state"],
        "graphics": graphics, "wifi": wifi, "battery": battery,
    });
    let mut found = judge(&facts);
    found["facts"] = facts;
    found["names"] = json!({
        "processor": field(&info, "model name"), "start": if is_uefi { "UEFI" } else { "BIOS" }, "disk": disk["name"],
        "graphics": graphics_name, "wifi": wifi_name,
    });
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver_tables::known_by;

    const CASES: &str = include_str!("../data/fit-cases.json");

    #[test]
    fn computers_are_judged_as_expected() {
        let cases: Value = serde_json::from_str(CASES).unwrap();
        for case in cases.as_array().unwrap() {
            let found = judge(&case["facts"]);
            assert_eq!(found["answer"], case["answer"], "{}", case["computer"]);
            let states: serde_json::Map<String, Value> = found["parts"].as_array().unwrap().iter()
                .filter(|part| part["state"] != "works").map(|part| (part["id"].as_str().unwrap().to_owned(), part["state"].clone())).collect();
            assert_eq!(Value::Object(states), case["marked"], "{}", case["computer"]);
        }
    }

    #[test]
    fn every_rule_has_its_words() {
        let table: Value = serde_json::from_str(TABLE).unwrap();
        for part in table["parts"].as_array().unwrap() {
            for rule in part["rules"].as_array().unwrap().iter().filter(|rule| !rule["state"].is_null()) {
                assert!(["works", "limits", "no"].iter().any(|state| rule["state"] == *state), "{rule}");
                // The old PowerShell reads the copy of it without knowing its letters.
                let text = rule["text"].as_str().unwrap();
                assert!(text.ends_with('.') && text.is_ascii() && !text.contains('\''), "{rule}");
            }
        }
    }

    #[test]
    fn the_numbers_of_wifi_parts_are_those_of_debian() {
        let table: Value = serde_json::from_str(TABLE).unwrap();
        let lists = |id: &Value| {
            let (maker, model) = id.as_str().unwrap().split_once(':').unwrap();
            known_by(&[format!("pci:v0000{maker}d0000{model}sv00001028sd00000001bc02sc80i00")])
        };
        for id in table["pci"]["closed"].as_array().unwrap() {
            assert!(lists(id).iter().any(|list| ["broadcom-sta-dkms", "firmware-b43-installer", "firmware-b43legacy-installer"].contains(list)), "{id}");
        }
        for id in table["pci"]["newer"].as_array().unwrap() {
            assert!(lists(id).iter().any(|list| list.starts_with("kernel ")), "{id}");
        }
    }

    #[test]
    fn the_parts_of_real_computers_become_one_word() {
        let computers: Value = serde_json::from_str(include_str!("../data/test-computers.json")).unwrap();
        let words: Vec<(&str, Option<&str>)> = computers.as_array().unwrap().iter().map(|about| {
            let parts = parts(&Computer::from_notes(about));
            (wifi(&parts).0, graphics(&parts, false).0)
        }).collect();
        assert_eq!(words[0], ("works", Some("free")));
        assert!(words.iter().any(|(wifi, _)| *wifi == "closed") && words.iter().any(|(_, card)| *card == Some("nvidia")), "{words:?}");
    }

    #[test]
    fn the_processor_is_read() {
        let text = "processor\t: 0\nvendor_id\t: GenuineIntel\ncpu family\t: 6\nmodel\t\t: 42\nmodel name\t: Intel(R) Core(TM) i5-2410M CPU @ 2.30GHz\n";
        assert_eq!(processor(text), json!(["GenuineIntel", 6, 42]));
        assert_eq!(field(text, "model name"), Some("Intel(R) Core(TM) i5-2410M CPU @ 2.30GHz"));
        assert_eq!(processor(""), Value::Null);
    }

    #[test]
    fn the_disk_for_the_system_is_found() {
        let pair = |ssd: u64| json!([{ "kind": "usb", "size": 9e13 }, { "kind": "disk", "size": 500_000_000_000u64 }, { "kind": "ssd", "size": ssd }]);
        assert_eq!(disk(&pair(16_000_000_000), true)["kind"], "disk");
        assert_eq!(disk(&pair(64_000_000_000), true)["kind"], "ssd");
        assert_eq!(disk(&json!([{ "kind": "disk", "size": 3 }, { "kind": "ssd", "size": 2, "system": true }]), true)["size"], 2);
        assert!(disk(&json!([{ "kind": "usb", "size": 9 }]), true)["size"].is_null());
        // Started from the installation medium.
        for medium in ["usb", "disc"] {
            let disks = json!([{ "kind": medium, "size": 8, "system": true }, { "kind": "ssd", "size": 256_000_000_000u64 }]);
            assert_eq!(disk(&disks, false)["kind"], "ssd", "{medium}");
            assert!(disk(&json!([disks[0]]), false)["size"].is_null());
        }
    }
}
