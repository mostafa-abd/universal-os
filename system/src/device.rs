//! The computer itself: power, battery, brightness, networks, Bluetooth and time.

use crate::{ddc, owner, pairing};
use crate::files::home;
use crate::run::{run, Answer};
use crate::sound;
use serde_json::{json, Value};
use std::ffi::CString;
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};

fn read(path: impl AsRef<std::path::Path>) -> Option<String> {
    fs::read_to_string(path).ok().map(|text| text.trim().to_owned())
}

fn children(folder: &str) -> Vec<PathBuf> {
    fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect()
}

/* ---------- About ---------- */

pub fn about() -> Answer<Value> {
    let field = |file: &str, key: &str| {
        let text = fs::read_to_string(file).unwrap_or_default();
        let line = text.lines().find(|line| line.starts_with(key)).map(str::to_owned);
        line.and_then(|line| line.split_once([':', '=']).map(|(_, value)| value.trim().trim_matches('"').to_owned()))
    };
    let memory: u64 = field("/proc/meminfo", "MemTotal")
        .and_then(|text| text.split(' ').next()?.parse().ok())
        .unwrap_or(0);
    let name = |file: &str| read(format!("/sys/class/dmi/id/{file}")).filter(|name| !name.is_empty() && !name.starts_with("To be filled"));
    let path = CString::new(home().as_os_str().as_encoded_bytes()).unwrap_or_default();
    let mut disk = unsafe { std::mem::zeroed::<libc::statvfs>() };
    unsafe { libc::statvfs(path.as_ptr(), &mut disk) };
    Ok(json!({
        "maker": name("sys_vendor"), "model": name("product_name"),
        "processor": field("/proc/cpuinfo", "model name"),
        "cores": std::thread::available_parallelism().map_or(1, usize::from),
        "memoryKb": memory,
        "disk": disk.f_blocks * disk.f_frsize, "free": disk.f_bavail * disk.f_frsize,
        "graphics": std::env::var("UNIVERSAL_OS_GRAPHICS").ok(),
        // Belongs to the package "universal-os".
        "version": read("/usr/share/universal-os/version"),
        "base": field("/etc/os-release", "PRETTY_NAME"),
        "kernel": read("/proc/sys/kernel/osrelease"),
        // A live system keeps everything in memory and forgets it at shutdown.
        "live": is_live() && !read("/proc/cmdline").is_some_and(|line| line.contains("persistence")),
        "installed": crate::owner::is_installed(),
        "user": std::env::var("USER").ok(),
        "layouts": field("/etc/default/keyboard", "XKBLAYOUT").map(|names| {
            layouts(&names, &field("/etc/default/keyboard", "XKBVARIANT").unwrap_or_default())
        }),
    }))
}

/* ---------- Power ---------- */

fn is_live() -> bool {
    read("/proc/cmdline").is_some_and(|line| line.contains("boot=live"))
}

/// What still runs after the desktop has ended.
const AT_THE_END: [&str; 10] = [
    "/usr/lib/systemd/systemd-shutdown",
    "/usr/lib/systemd/systemd-executor",
    "/usr/bin/systemctl",
    "/usr/bin/mount",
    "/usr/bin/umount",
    "/usr/bin/udevadm",
    "/usr/bin/plymouth",
    "/usr/sbin/plymouthd",
    "/usr/sbin/swapoff",
    // Finishes what the others cannot: universal-os-leave-restart.service.
    "/usr/libexec/universal-os/installer",
];
const SCREEN_AT_THE_END: [&str; 3] = [
    "/usr/lib/x86_64-linux-gnu/plymouth",
    "/usr/lib/x86_64-linux-gnu/plymouth/renderers",
    "/usr/share/plymouth/themes/universal-os",
];

/// The files that "ldd" names: "libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x…)".
fn libraries(text: &str) -> impl Iterator<Item = &str> {
    text.split_whitespace().filter(|word| word.starts_with('/') && !word.ends_with(':'))
}

/// The medium is taken away as soon as the screen is black, and the end is not over by then. What was read
/// once stays in memory.
fn read_the_end() {
    let found = Command::new("ldd").args(AT_THE_END).stderr(Stdio::null()).output().map(|output| output.stdout);
    let found = String::from_utf8(found.unwrap_or_default()).unwrap_or_default();
    let mut files: Vec<PathBuf> = AT_THE_END.iter().copied().chain(libraries(&found)).map(PathBuf::from).collect();
    files.extend(SCREEN_AT_THE_END.iter().flat_map(|folder| children(folder)));
    files.sort();
    files.dedup();
    for file in files {
        // A folder or a missing file does no harm.
        let _ = fs::read(file);
    }
}

/// Whoever finishes the end without the medium is in memory before the screen turns black.
pub fn prepare_end(what: &str) -> Answer<Value> {
    if !matches!(what, "off" | "restart") {
        return Err("Unknown request".into());
    }
    if is_live() {
        read_the_end();
        owner::ask_installer("leave", Some(&json!({ "what": what })))?;
    }
    Ok(Value::Null)
}

pub fn power(what: &str) -> Answer<Value> {
    let command = match what {
        "off" => "poweroff",
        "restart" => "reboot",
        "sleep" => "suspend",
        _ => return Err("Unknown request".into()),
    };
    let ends = what != "sleep" && is_live();
    if ends {
        // The usual end works without it, as long as the medium is there.
        if let Err(error) = prepare_end(what) {
            eprintln!("The end is not prepared: {error}");
        }
    }
    let done = run("systemctl", &[command], 20).map(|_| Value::Null);
    if ends && done.is_err() {
        let _ = owner::ask_installer("leave", None);
    }
    done
}

pub fn battery() -> Value {
    let find = |file: &str, value: &str| {
        children("/sys/class/power_supply").into_iter().find(|item| read(item.join(file)).as_deref() == Some(value))
    };
    // A mouse with a battery of its own says "Device" here.
    let main = find("type", "Battery").filter(|item| read(item.join("scope")).as_deref() != Some("Device"));
    let Some(main) = main else { return Value::Null };
    let charge = read(main.join("capacity")).and_then(|text| text.parse::<u8>().ok());
    json!({ "charge": charge, "state": read(main.join("status")) })
}

/* ---------- Display ---------- */

fn backlight() -> Option<(String, u64, u64)> {
    let folder = children("/sys/class/backlight").into_iter().next()?;
    let value = |file: &str| read(folder.join(file))?.parse::<u64>().ok();
    Some((folder.file_name()?.to_str()?.to_owned(), value("brightness")?, value("max_brightness")?))
}

pub fn set_brightness(percent: u64) -> Answer<Value> {
    // A monitor on a cable has its own lamp.
    let Some((name, _, most)) = backlight() else { return ddc::set(None, percent) };
    // Never fully dark, or nobody finds the slider again.
    let value = (most * percent.clamp(5, 100) / 100).max(1).to_string();
    let args = [
        "--quiet", "call", "org.freedesktop.login1", "/org/freedesktop/login1/session/auto",
        "org.freedesktop.login1.Session", "SetBrightness", "ssu", "backlight", &name, &value,
    ];
    run("busctl", &args, 5).map(|_| Value::Null)
}

/* ---------- Networks ---------- */

/// "us,ara" and ",mac" as "us,ara(mac)".
fn layouts(names: &str, variants: &str) -> String {
    let mut variants = variants.split(',');
    let join = |name: &str| match variants.next().filter(|variant| !variant.is_empty()) {
        Some(variant) => format!("{name}({variant})"),
        None => name.to_owned(),
    };
    names.split(',').map(join).collect::<Vec<_>>().join(",")
}

/// nmcli writes "a:b\:c", where a colon that belongs to the text has a backslash.
pub fn fields(line: &str) -> Vec<String> {
    let mut parts = vec![String::new()];
    let mut letters = line.chars();
    while let Some(letter) = letters.next() {
        match letter {
            '\\' => parts.last_mut().unwrap().extend(letters.next()),
            ':' => parts.push(String::new()),
            _ => parts.last_mut().unwrap().push(letter),
        }
    }
    parts
}

pub fn nmcli(args: &[&str], seconds: u64) -> Answer<String> {
    let all = [&["--terse", "--colors", "no"], args].concat();
    run("nmcli", &all, seconds).map_err(|reason| network_reason(&reason))
}

fn network_reason(reason: &str) -> String {
    let texts = [
        ("Secrets were required", "The password is not correct"),
        ("802-11-wireless-security", "The password is not correct"),
        ("IP configuration could not be reserved", "The network accepted the password, but did not assign an address to this computer. Restart the router, and then try again"),
        ("No network with SSID", "No network with this name is in range"),
        ("network could not be found", "No network with this name is in range"),
        ("Timeout expired", "The connection took too long. Try again"),
    ];
    let known = texts.iter().find(|(word, _)| reason.contains(word)).map(|(_, text)| *text);
    known.unwrap_or_else(|| reason.trim_start_matches("Error: ").trim_start_matches("Connection activation failed: ")).to_owned()
}

/// `radios` says whether Wi-Fi and mobile internet may be used, such as "enabled:disabled", and
/// whether a switch on the computer itself allows Wi-Fi. Older laptops have one at the side.
/// `mobile` is null without a card or stick for it.
fn read_network(devices: &str, radios: &str) -> Value {
    let radios = fields(radios.trim());
    let is_on = |at: usize| radios.get(at).is_some_and(|state| state == "enabled");
    let mut result = json!({ "wired": false, "adapter": false, "wifi": is_on(0), "name": null, "mobile": null });
    if radios.get(2).is_some_and(|state| state == "disabled") {
        result["locked"] = true.into();
    }
    for line in devices.lines().map(fields) {
        let [kind, state, name] = &line[..] else { continue };
        let connected = state.starts_with("connected") && !state.contains("externally");
        match kind.as_str() {
            "ethernet" if connected => result["wired"] = true.into(),
            "wifi" => {
                result["adapter"] = true.into();
                if connected {
                    result["name"] = name.as_str().into();
                }
            }
            "gsm" | "cdma" => result["mobile"] = is_on(1).into(),
            _ => {}
        }
    }
    result
}

fn network() -> Value {
    let devices = nmcli(&["--fields", "TYPE,STATE,CONNECTION", "device"], 5).unwrap_or_default();
    let radios = nmcli(&["--fields", "WIFI,WWAN,WIFI-HW", "radio"], 5).unwrap_or_default();
    let mut result = read_network(&devices, &radios);
    result["vpn"] = crate::network::vpns().into();
    result
}

pub fn list_networks(search: bool) -> Answer<Value> {
    let scan = if search { "yes" } else { "auto" };
    let text = nmcli(&["--fields", "IN-USE,SIGNAL,SECURITY,SSID", "device", "wifi", "list", "--rescan", scan], 25)?;
    let known = nmcli(&["--fields", "TYPE,NAME", "connection"], 5).unwrap_or_default();
    let known: Vec<String> = known.lines().map(fields).filter(|line| line[0].contains("wireless")).map(|line| line[1..].concat()).collect();
    Ok(read_networks(&text, &known).into())
}

fn read_networks(text: &str, known: &[String]) -> Vec<Value> {
    let mut networks: Vec<Value> = Vec::new();
    for line in text.lines().map(fields) {
        let [used, signal, security, name] = &line[..] else { continue };
        if name.is_empty() {
            continue;
        }
        // One network often has several stations. The list comes with the strongest first, and that
        // needs not be the one that is used: a router with 2.4 and 5 GHz has two.
        if let Some(network) = networks.iter_mut().find(|network| network["name"] == name.as_str()) {
            if used == "*" {
                network["used"] = true.into();
            }
            continue;
        }
        networks.push(json!({
            "name": name, "signal": signal.parse::<u8>().unwrap_or(0), "used": used == "*",
            "secured": !security.is_empty() && security != "--", "known": known.contains(name),
            "company": security.contains("802.1X"),
        }));
    }
    networks
}

pub fn join_network(name: &str, password: &str) -> Answer<Value> {
    if name.is_empty() || name.starts_with('-') || name.len() > 64 {
        return Err("This network cannot be joined".into());
    }
    if !password.is_empty() {
        return crate::network::join_with(name, password).map(|_| Value::Null);
    }
    nmcli(&["device", "wifi", "connect", name], 60).map(|_| Value::Null)
}

pub fn leave_network(name: &str) -> Answer<Value> {
    nmcli(&["connection", "down", "id", name], 20).map(|_| Value::Null)
}

pub fn forget_network(name: &str) -> Answer<Value> {
    nmcli(&["connection", "delete", "id", name], 20).map(|_| Value::Null)
}

pub fn set_wifi(on: bool) -> Answer<Value> {
    nmcli(&["radio", "wifi", if on { "on" } else { "off" }], 10).map(|_| Value::Null)
}

pub fn set_mobile(on: bool) -> Answer<Value> {
    nmcli(&["radio", "wwan", if on { "on" } else { "off" }], 10).map(|_| Value::Null)
}

/* ---------- Bluetooth ---------- */

/// "Failed to pair: org.bluez.Error.AuthenticationFailed"
fn bluetooth_reason(reason: &str) -> String {
    let texts = [
        ("AuthenticationFailed", "The code was not correct, or the device refused the connection"),
        ("AuthenticationRejected", "The device refused the connection"),
        ("AuthenticationCanceled", "The device stopped the connection"),
        ("AuthenticationTimeout", "The device did not respond in time"),
        ("ConnectionAttemptFailed", "The device cannot be reached. Is it on and in pairing mode?"),
        ("page-timeout", "The device cannot be reached. Is it on and near this computer?"),
        ("profile-unavailable", "This type of device is not supported"),
        ("NotReady", "Bluetooth is off"),
        ("not available", "The device is no longer near"),
        ("took too long", "The device did not respond in time"),
    ];
    let known = texts.iter().find(|(part, _)| reason.contains(part));
    known.map_or_else(|| reason.to_owned(), |(_, text)| (*text).to_owned())
}

fn bluetoothctl(args: &[&str], seconds: u64) -> Answer<String> {
    run("bluetoothctl", args, seconds).map_err(|reason| bluetooth_reason(&reason))
}

fn has_line(text: &str, line: &str) -> bool {
    text.lines().any(|other| other.trim() == line)
}

fn bluetooth() -> Value {
    if children("/sys/class/bluetooth").is_empty() {
        return json!({ "adapter": false, "on": false });
    }
    let about = bluetoothctl(&["show"], 5).unwrap_or_default();
    json!({ "adapter": true, "on": has_line(&about, "Powered: yes") })
}

pub fn set_bluetooth(on: bool) -> Answer<Value> {
    if on {
        crate::radios::allow_bluetooth();
    }
    bluetoothctl(&["power", if on { "on" } else { "off" }], 10).map(|_| Value::Null)
}

/// "AA:BB:CC:DD:EE:FF"
fn good_address(address: &str) -> Answer<&str> {
    let good = |part: &str| part.len() == 2 && part.bytes().all(|letter| letter.is_ascii_hexdigit());
    if address.split(':').count() == 6 && address.split(':').all(good) { Ok(address) } else { Err("Unknown device".into()) }
}

pub fn list_devices(search: bool) -> Answer<Value> {
    if search {
        let _ = bluetoothctl(&["--timeout", "8", "scan", "on"], 15);
    }
    let text = bluetoothctl(&["devices"], 5)?;
    let mut devices = Vec::new();
    for line in text.lines().filter_map(|line| line.strip_prefix("Device ")) {
        let Some((address, name)) = line.split_once(' ') else { continue };
        // Devices without a name show their address again, and nobody knows what they are.
        if good_address(address).is_err() || name.replace('-', ":") == address {
            continue;
        }
        let about = bluetoothctl(&["info", address], 5).unwrap_or_default();
        devices.push(json!({
            "address": address, "name": name,
            "paired": has_line(&about, "Paired: yes"), "connected": has_line(&about, "Connected: yes"),
        }));
    }
    Ok(devices.into())
}

/// `tell` gets the codes that somebody has to type or compare while a device is new.
pub fn use_device(address: &str, what: &str, tell: impl Fn(Value)) -> Answer<Value> {
    let address = good_address(address)?;
    match what {
        "connect" => {
            let mut about = bluetoothctl(&["info", address], 5).unwrap_or_default();
            if !about.contains("Paired:") {
                // A device that was found a while ago is forgotten, so it is looked for again.
                list_devices(true)?;
                about = bluetoothctl(&["info", address], 5)?;
            }
            if !has_line(&about, "Paired: yes") {
                pairing::pair(address, tell).map_err(|reason| bluetooth_reason(&reason))?;
                bluetoothctl(&["trust", address], 5)?;
            }
            bluetoothctl(&["connect", address], 30)?;
        }
        "disconnect" => drop(bluetoothctl(&["disconnect", address], 15)?),
        "remove" => drop(bluetoothctl(&["remove", address], 15)?),
        _ => return Err("Unknown request".into()),
    }
    Ok(Value::Null)
}

/* ---------- Time ---------- */

pub fn set_zone(zone: &str) -> Answer<Value> {
    let good = zone.split('/').all(|part| {
        part.starts_with(|letter: char| letter.is_ascii_uppercase())
            && part.bytes().all(|letter| letter.is_ascii_alphanumeric() || b"_+-".contains(&letter))
    });
    if !good {
        return Err("Unknown time zone".into());
    }
    run("timedatectl", &["--no-ask-password", "set-timezone", zone], 15).map(|_| Value::Null)
}

/* ---------- All at once ---------- */

/// Everything the menu bar and Control Center show.
pub fn status() -> Value {
    let brightness = backlight().map(|(_, now, most)| (now * 100 + most / 2) / most.max(1)).or_else(ddc::brightness);
    let (network, sound, bluetooth) = std::thread::scope(|scope| {
        let (network, sound, bluetooth) = (scope.spawn(network), scope.spawn(sound::state), scope.spawn(bluetooth));
        (network.join().unwrap_or_default(), sound.join().unwrap_or_default(), bluetooth.join().unwrap_or_default())
    });
    json!({
        "battery": battery(), "brightness": brightness, "keyLight": crate::key_light::state(), "sound": sound, "network": network, "bluetooth": bluetooth,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layouts_come_with_their_variants() {
        assert_eq!(layouts("us,ara", ",mac"), "us,ara(mac)");
        assert_eq!(layouts("us", ""), "us");
    }

    #[test]
    fn the_libraries_of_programs_are_found() {
        let text = "/usr/bin/umount:\n\tlinux-vdso.so.1 (0x00007ffe)\n\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x00007f)\n\
                    \t/lib64/ld-linux-x86-64.so.2 (0x00007f)\n/usr/bin/plymouth:\n\tlibgone.so => not found\n";
        let found: Vec<&str> = libraries(text).collect();
        assert_eq!(found, ["/lib/x86_64-linux-gnu/libc.so.6", "/lib64/ld-linux-x86-64.so.2"]);
    }

    #[test]
    fn answers_of_the_tools_are_read() {
        assert_eq!(fields(r"*:72:WPA2:Home\: 5G"), ["*", "72", "WPA2", "Home: 5G"]);
        assert!(good_address("AA:BB:CC:00:11:22").is_ok());
        assert!(good_address("--help").is_err());
        assert_eq!(bluetooth_reason("Failed to pair: org.bluez.Error.NotReady"), "Bluetooth is off");
        assert_eq!(bluetooth_reason("Something else"), "Something else");
        assert_eq!(network_reason("Error: Connection activation failed: Secrets were required, but not provided"), "The password is not correct");
        assert!(network_reason("Error: Connection activation failed: IP configuration could not be reserved (no available address, timeout, etc.)").starts_with("The network accepted the password"));
        assert_eq!(network_reason("Error: No network with SSID 'Home' found."), "No network with this name is in range");
        assert_eq!(network_reason("Error: Timeout expired (45 seconds)"), "The connection took too long. Try again");
        assert_eq!(network_reason("Error: Connection activation failed: Something else"), "Something else");
    }

    #[test]
    fn the_state_of_the_networks_is_read() {
        let state = read_network("wifi:connected:Home\\: 5G\ngsm:disconnected:\nloopback:connected (externally):lo\n", "enabled:disabled\n");
        assert_eq!(state, json!({ "wired": false, "adapter": true, "wifi": true, "name": "Home: 5G", "mobile": false }));
        let state = read_network("ethernet:connected:Cable\n", "disabled:enabled");
        assert_eq!(state, json!({ "wired": true, "adapter": false, "wifi": false, "name": null, "mobile": null }));
        assert_eq!(read_network("", "")["wifi"], false);
        assert_eq!(read_network("wifi:unavailable:\n", "enabled:enabled:disabled\n")["locked"], true);
        for free in ["enabled:enabled:enabled", "enabled:enabled:missing"] {
            assert_eq!(read_network("wifi:disconnected:\n", free)["locked"], Value::Null);
        }
    }

    #[test]
    fn a_network_with_several_stations_is_used_when_one_of_them_is() {
        let text = " :100:WPA2:Home\n*:82:WPA2:Home\n :60:WPA2 802.1X:Uni\n :55::Café\n :40:WPA2:\n";
        let networks = read_networks(text, &["Home".into()]);
        let short: Vec<_> = networks.iter().map(|one| (one["name"].as_str().unwrap(), one["signal"].as_u64().unwrap(), one["used"] == true, one["known"] == true)).collect();
        assert_eq!(short, [("Home", 100, true, true), ("Uni", 60, false, false), ("Café", 55, false, false)]);
        assert!(networks[1]["company"] == true && networks[2]["secured"] == false);
    }

    #[test]
    fn only_time_zones_are_accepted() {
        for zone in ["../../etc/passwd", "", "Africa/", "africa/cairo", "Africa/Cairo;x"] {
            assert_eq!(set_zone(zone), Err("Unknown time zone".into()), "{zone}");
        }
    }
}
