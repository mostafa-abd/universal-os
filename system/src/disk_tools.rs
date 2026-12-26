//! All disks of the computer with their parts and their health, for System Settings. Only reading:
//! erasing, names and repairs go through the warden, which decides again what may be touched.

use crate::disks::{self, plain, Objects};
use crate::run::Answer;
use crate::warden;
use serde_json::{json, Value};

const SYSTEM_PLACES: [&str; 6] = ["/", "/boot", "/boot/efi", "/home", "/var", "/run/live/medium"];

/// What the disk itself says. Old disks count bad places, and new ones how much is used up.
fn health(all: &Objects, drive: &str) -> Value {
    let hours = |seconds: Option<u64>| seconds.map(|seconds| seconds / 3600).filter(|hours| *hours > 0);
    let warm = |interface: &str| all.get(drive, interface, "SmartTemperature").as_f64().filter(|kelvin| *kelvin > 200.0).map(|kelvin| (kelvin - 273.15).round());
    if all.has(drive, "NVMe.Controller") {
        let part = "NVMe.Controller";
        if all.get(drive, part, "SmartUpdated").as_u64().unwrap_or(0) == 0 {
            return Value::Null;
        }
        let warnings = all.get(drive, part, "SmartCriticalWarning").as_array().map_or(0, Vec::len);
        let used = disks::call(drive, part, "SmartGetAttributes", &disks::NO_OPTIONS, 20).ok().and_then(|facts| facts["percent_used"]["data"].as_u64());
        let state = if warnings > 0 || used.is_some_and(|used| used >= 100) { "bad" } else { "good" };
        return json!({ "state": state, "used": used, "hours": all.get(drive, part, "SmartPowerOnHours").as_u64(), "warm": warm(part), "broken": null });
    }
    if all.flag(drive, "Drive.Ata", "SmartEnabled") && all.get(drive, "Drive.Ata", "SmartUpdated").as_u64().unwrap_or(0) > 0 {
        let part = "Drive.Ata";
        let broken = all.get(drive, part, "SmartNumBadSectors").as_i64().filter(|count| *count >= 0);
        let failing = all.flag(drive, part, "SmartFailing");
        let state = if failing { "bad" } else if broken.unwrap_or(0) > 0 { "worn" } else { "good" };
        return json!({ "state": state, "used": null, "hours": hours(all.get(drive, part, "SmartPowerOnSeconds").as_u64()), "warm": warm(part), "broken": broken });
    }
    Value::Null
}

fn device(all: &Objects, block: &str) -> String {
    disks::path(all.get(block, "Block", "Device")).to_string_lossy().into_owned()
}

fn part(all: &Objects, block: &str) -> Value {
    // An opened vault is a block of its own, and it knows what is inside.
    let inside = all.blocks().find(|other| all.text(other, "Block", "CryptoBackingDevice") == block);
    let at = inside.unwrap_or(block);
    let text = |key: &str| all.text(at, "Block", key).to_owned();
    let places: Vec<String> = all.places(at).iter().map(|place| place.to_string_lossy().into_owned()).collect();
    let is_system = all.flag(at, "Swapspace", "Active") || places.iter().any(|place| SYSTEM_PLACES.contains(&place.as_str()));
    json!({
        "device": device(all, block), "name": plain(&text("IdLabel")), "format": text("IdType"), "size": all.get(block, "Block", "Size").as_u64().unwrap_or(0),
        "at": all.get(block, "Partition", "Offset").as_u64().unwrap_or(0), "locked": all.has(block, "Encrypted"), "open": inside.is_some() || !places.is_empty(),
        "system": is_system, "use": all.text(block, "Partition", "Name"),
    })
}

fn describe(all: &Objects, drive: &str) -> Option<Value> {
    let mut blocks: Vec<&str> = all.blocks().filter(|block| all.text(block, "Block", "Drive") == drive).collect();
    blocks.sort_by_key(|block| all.get(block, "Partition", "Offset").as_u64().unwrap_or(0));
    let whole = *blocks.iter().find(|block| !all.has(block, "Partition"))?;
    let size = all.get(whole, "Block", "Size").as_u64().filter(|size| *size > 0)?;
    let parts: Vec<Value> = if all.has(whole, "PartitionTable") {
        blocks.iter().filter(|block| all.has(block, "Partition") && !all.flag(block, "Partition", "IsContainer")).map(|block| part(all, block)).collect()
    } else if all.text(whole, "Block", "IdUsage").is_empty() {
        Vec::new()
    } else {
        vec![part(all, whole)]
    };
    let about = |key: &str| all.text(drive, "Drive", key);
    let name = plain(&if about("Model").starts_with(about("Vendor")) { about("Model").to_owned() } else { format!("{} {}", about("Vendor"), about("Model")) });
    let kind = match () {
        () if all.flag(drive, "Drive", "Optical") => "disc",
        () if about("ConnectionBus") == "usb" => "usb",
        () if about("ConnectionBus") == "sdio" => "card",
        () if all.has(drive, "NVMe.Controller") || all.get(drive, "Drive", "RotationRate").as_i64() == Some(0) => "ssd",
        () => "disk",
    };
    let is_system = parts.iter().any(|part| part["system"] == true);
    // The object of a drive has its serial number in it, so two sticks of a kind are not the same.
    Some(json!({ "device": device(all, whole), "drive": drive, "name": if name.is_empty() { "Disk" } else { &name }, "size": size, "kind": kind, "system": is_system, "parts": parts, "health": health(all, drive) }))
}

pub fn list() -> Answer<Value> {
    let objects = disks::objects()?;
    let all = Objects(&objects);
    let drives = objects.as_object().into_iter().flatten().map(|(object, _)| object.as_str()).filter(|object| all.has(object, "Drive"));
    let mut list: Vec<Value> = drives.filter_map(|drive| describe(&all, drive)).collect();
    // The one that everything here lives on comes first.
    list.sort_by_key(|disk| (disk["system"] != true, disk["device"].as_str().unwrap_or_default().to_owned()));
    Ok(list.into())
}

/// Erases, names, repairs, or writes an image. The warden does it, and meanwhile nothing on that
/// drive is open. `with` names the device.
pub fn work(what: &str, with: &Value, tell: impl FnMut(Value)) -> Answer<Value> {
    if !["erase", "label", "repair", "write"].contains(&what) {
        return Err("Unknown request".into());
    }
    let objects = disks::objects()?;
    let all = Objects(&objects);
    let name = with["disk"].as_str().unwrap_or_default();
    let drive = all.blocks().find(|block| device(&all, block) == name).map(|block| all.text(block, "Block", "Drive")).filter(|drive| !drive.is_empty());
    let _rest = disks::rest(drive.ok_or("This disk is no longer available")?)?;
    warden::call(what, with, tell)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &str) -> Value {
        json!({ "data": value.bytes().chain([0]).collect::<Vec<u8>>() })
    }

    #[test]
    fn a_disk_has_its_parts_in_order() {
        const PRE: &str = "org.freedesktop.UDisks2.";
        let block = |device: &str, format: &str, label: &str, size: u64| {
            json!({ "Device": text(device), "Drive": { "data": "/d/one" }, "IdType": { "data": format }, "IdLabel": { "data": label }, "IdUsage": { "data": if format.is_empty() { "" } else { "filesystem" } }, "Size": { "data": size } })
        };
        let place = text("/")["data"].clone();
        let objects = json!({
            "/d/one": { format!("{PRE}Drive"): { "Model": { "data": "Acme SSD" }, "Vendor": { "data": "" }, "RotationRate": { "data": 0 } },
                format!("{PRE}Drive.Ata"): { "SmartEnabled": { "data": true }, "SmartUpdated": { "data": 5 }, "SmartFailing": { "data": false }, "SmartNumBadSectors": { "data": 3 }, "SmartPowerOnSeconds": { "data": 7200 }, "SmartTemperature": { "data": 310.15 } } },
            "/b/sda": { format!("{PRE}Block"): block("/dev/sda", "", "", 100), format!("{PRE}PartitionTable"): {} },
            "/b/sda1": { format!("{PRE}Block"): block("/dev/sda1", "btrfs", "Universal", 60), format!("{PRE}Partition"): { "Offset": { "data": 40 } }, format!("{PRE}Filesystem"): { "MountPoints": { "data": [place] } } },
            "/b/sda2": { format!("{PRE}Block"): block("/dev/sda2", "vfat", "EFI", 40), format!("{PRE}Partition"): { "Offset": { "data": 1 } } },
        });
        let disk = describe(&Objects(&objects), "/d/one").unwrap();
        assert_eq!((&disk["device"], &disk["kind"], &disk["system"]), (&json!("/dev/sda"), &json!("ssd"), &json!(true)));
        assert_eq!(disk["drive"], "/d/one");
        assert_eq!((&disk["parts"][0]["device"], &disk["parts"][1]["name"]), (&json!("/dev/sda2"), &json!("Universal")));
        assert_eq!(disk["health"], json!({ "state": "worn", "used": null, "hours": 2, "warm": 37.0, "broken": 3 }));
    }
}
