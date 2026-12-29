//! The connections this computer knows, what the used ones are made of, and changes to them.

use super::{all, get, id, pairs, show};
use crate::device::{fields, nmcli};
use crate::run::Answer;
use serde_json::{json, Value};
use std::net::{IpAddr, Ipv4Addr};

/// Null for what is no connection of the user, such as the network of Android.
fn kind(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "802-11-wireless" => "wifi",
        "802-3-ethernet" => "cable",
        "gsm" | "cdma" => "mobile",
        "wireguard" | "vpn" => "vpn",
        "bluetooth" => "bluetooth",
        "pppoe" => "dsl",
        _ => return None,
    })
}

/// All connections, the last used first.
pub fn list() -> Answer<Value> {
    let text = nmcli(&["--fields", "UUID,TYPE,TIMESTAMP,AUTOCONNECT,AUTOCONNECT-PRIORITY,STATE,DEVICE,NAME", "connection"], 10)?;
    let mut list: Vec<Value> = text.lines().map(fields).filter_map(|line| {
        let [id, sort, time, auto, priority, state, device, name] = &line[..] else { return None };
        // A cable that was plugged in without any choice has a connection in memory only.
        Some(json!({
            "id": id, "kind": kind(sort)?, "name": name, "used": time.parse::<u64>().unwrap_or(0), "auto": auto == "yes",
            "priority": priority.parse::<i64>().unwrap_or(0), "on": state == "activated", "busy": state == "activating", "device": device,
            "hotspot": name == "Universal OS Hotspot",
        }))
    }).collect();
    list.sort_by_key(|link| (link["on"] != true, -link["priority"].as_i64().unwrap_or(0), std::cmp::Reverse(link["used"].as_u64())));
    Ok(list.into())
}

/// What the radio says about the network in use.
fn air(device: &str) -> Value {
    let text = nmcli(&["--fields", "IN-USE,SIGNAL,CHAN,FREQ,RATE,SECURITY,BSSID", "device", "wifi", "list", "ifname", device, "--rescan", "no"], 10).unwrap_or_default();
    let line = text.lines().map(fields).find(|line| line[0] == "*");
    let Some([_, signal, channel, frequency, rate, security, station]) = line.as_deref() else { return Value::Null };
    json!({
        "signal": signal.parse::<u8>().unwrap_or(0), "channel": channel, "frequency": frequency.split(' ').next(), "rate": rate, "security": security, "station": station,
    })
}

pub fn details(link: &str) -> Answer<Value> {
    let link = id(link)?;
    let about = show(link)?;
    let sort = kind(get(&about, "connection.type")).ok_or("This connection no longer exists")?;
    let wireless = |key: &str| get(&about, &format!("802-11-wireless.{key}"));
    let own = get(&about, "ipv4.method") == "manual";
    let mac = get(&about, if sort == "wifi" { "802-11-wireless.cloned-mac-address" } else { "802-3-ethernet.cloned-mac-address" });
    let device = get(&about, "GENERAL.DEVICES").to_owned();
    let mut answer = json!({
        "id": link, "kind": sort, "name": get(&about, "connection.id"), "auto": get(&about, "connection.autoconnect") == "yes",
        "metered": get(&about, "connection.metered"), "hidden": wireless("hidden") == "yes",
        "secured": !get(&about, "802-11-wireless-security.key-mgmt").is_empty(), "company": get(&about, "802-11-wireless-security.key-mgmt").contains("eap"),
        "user": get(&about, "802-1x.identity"),
        // How this computer names itself to the network. Without a word it is the real address.
        "mac": match mac { "stable" | "stable-ssid" => "stable", "random" => "random", _ => "real" },
        "own": own, "address": if own { get(&about, "ipv4.addresses") } else { "" }, "gateway": if own { get(&about, "ipv4.gateway") } else { "" },
        "dns": get(&about, "ipv4.dns").split([',', ' ']).filter(|part| !part.is_empty()).collect::<Vec<_>>(),
        "on": !device.is_empty(), "now": null,
    });
    if !device.is_empty() {
        let now = nmcli(&["--fields", "all", "device", "show", &device], 10).unwrap_or_default();
        let both = |four, six| [all(&now, four), all(&now, six)].concat();
        let (addresses, servers) = (both("IP4.ADDRESS", "IP6.ADDRESS"), both("IP4.DNS", "IP6.DNS"));
        answer["now"] = json!({
            "device": device, "addresses": addresses,
            "gateway": get(&now, "IP4.GATEWAY"), "gateway6": get(&now, "IP6.GATEWAY"),
            "dns": servers, "mac": get(&now, "GENERAL.HWADDR"),
            "speed": get(&now, "CAPABILITIES.SPEED"), "metered": get(&now, "GENERAL.METERED"), "maker": get(&now, "GENERAL.VENDOR"), "model": get(&now, "GENERAL.PRODUCT"),
            "driver": get(&now, "GENERAL.DRIVER"), "come": moved(&device, "rx_bytes"), "gone": moved(&device, "tx_bytes"), "air": if sort == "wifi" { air(&device) } else { Value::Null },
        });
    }
    Ok(answer)
}

/// So many bytes went through a device since it was turned on.
fn moved(device: &str, way: &str) -> Option<u64> {
    let is_name = !device.is_empty() && device != ".." && !device.contains('/');
    is_name.then(|| std::fs::read_to_string(format!("/sys/class/net/{device}/statistics/{way}")).ok()?.trim().parse().ok())?
}

/* ---------- Changes ---------- */

/// "192.168.1.20/24", "192.168.1.20" with the usual size of a home, or with 255.255.255.0.
fn address(text: &str) -> Answer<String> {
    let bad = || "Enter an address such as 192.168.1.20".to_owned();
    let (address, size) = text.trim().split_once(['/', ' ']).unwrap_or((text.trim(), "24"));
    let address: Ipv4Addr = address.parse().map_err(|_| bad())?;
    let size = match size.trim().parse::<u32>() {
        Ok(size) => size,
        Err(_) => {
            let mask = u32::from(size.trim().parse::<Ipv4Addr>().map_err(|_| bad())?);
            if mask.leading_ones() + mask.trailing_zeros() != 32 {
                return Err(bad());
            }
            mask.leading_ones()
        }
    };
    let good = (1..=31).contains(&size) && !address.is_loopback() && !address.is_multicast() && !address.is_unspecified();
    if good { Ok(format!("{address}/{size}")) } else { Err(bad()) }
}

/// Servers for names, in two lists because IPv4 and IPv6 have their own.
fn servers(list: &Value) -> Answer<(String, String)> {
    let mut found: (Vec<String>, Vec<String>) = Default::default();
    for text in list.as_array().into_iter().flatten().filter_map(Value::as_str).filter(|text| !text.trim().is_empty()) {
        match text.trim().parse::<IpAddr>() {
            Ok(IpAddr::V4(address)) => found.0.push(address.to_string()),
            Ok(IpAddr::V6(address)) => found.1.push(address.to_string()),
            Err(_) => return Err(format!("\"{}\" is not the address of a server", text.trim())),
        }
    }
    Ok((found.0.join(" "), found.1.join(" ")))
}

/// The words for nmcli, as pairs. `sort` is the kind of the connection.
fn words(changes: &Value, sort: &str) -> Answer<Vec<(&'static str, String)>> {
    let mut words: Vec<(&str, String)> = Vec::new();
    let mut add = |key, value: &str| words.push((key, value.to_owned()));
    if let Some(auto) = changes["auto"].as_bool() {
        add("connection.autoconnect", if auto { "yes" } else { "no" });
    }
    if let Some(metered) = changes["metered"].as_str() {
        add("connection.metered", match metered { "yes" => "yes", "no" => "no", _ => "unknown" });
    }
    if let Some(mac) = changes["mac"].as_str() {
        let value = match mac { "stable" => "stable", "random" => "random", _ => "permanent" };
        match sort {
            "wifi" => add("802-11-wireless.cloned-mac-address", value),
            "cable" => add("802-3-ethernet.cloned-mac-address", value),
            _ => return Err("Unknown request".into()),
        }
    }
    if let Some(own) = changes["own"].as_bool() {
        let gateway = changes["gateway"].as_str().unwrap_or_default().trim();
        if own {
            let address = address(changes["address"].as_str().unwrap_or_default())?;
            if !gateway.is_empty() && gateway.parse::<Ipv4Addr>().is_err() {
                return Err("Enter the address of the router, such as 192.168.1.1".into());
            }
            add("ipv4.addresses", &address);
            add("ipv4.gateway", gateway);
            add("ipv4.method", "manual");
        } else {
            add("ipv4.method", "auto");
            add("ipv4.addresses", "");
            add("ipv4.gateway", "");
        }
    }
    if changes["dns"].is_array() {
        let (four, six) = servers(&changes["dns"])?;
        let is_own = if four.is_empty() && six.is_empty() { "no" } else { "yes" };
        add("ipv4.dns", &four);
        add("ipv6.dns", &six);
        // Otherwise the servers of the network would still be asked too.
        add("ipv4.ignore-auto-dns", is_own);
        add("ipv6.ignore-auto-dns", is_own);
    }
    Ok(words)
}

pub fn change(link: &str, changes: &Value) -> Answer<()> {
    let link = id(link)?;
    let about = show(link)?;
    let words = words(changes, kind(get(&about, "connection.type")).unwrap_or_default())?;
    if words.is_empty() {
        return Ok(());
    }
    let args: Vec<&str> = ["connection", "modify", "uuid", link].into_iter().chain(words.iter().flat_map(|(key, value)| [*key, value.as_str()])).collect();
    nmcli(&args, 15)?;
    let device = get(&about, "GENERAL.DEVICES");
    // Whether it joins by itself says nothing about now.
    if device.is_empty() || words.iter().all(|(key, _)| *key == "connection.autoconnect") {
        return Ok(());
    }
    let needs_start = words.iter().any(|(key, _)| key.ends_with("cloned-mac-address"));
    if needs_start || nmcli(&["device", "reapply", device], 20).is_err() {
        nmcli(&["connection", "up", "uuid", link], 60)?;
    }
    Ok(())
}

/// The first in the list is joined first when several are near.
pub fn order(list: &Value) -> Answer<()> {
    let ids: Vec<&str> = list.as_array().into_iter().flatten().filter_map(Value::as_str).take(200).map(id).collect::<Answer<_>>()?;
    for (at, link) in ids.iter().enumerate() {
        nmcli(&["connection", "modify", "uuid", link, "connection.autoconnect-priority", &(ids.len() - at).to_string()], 10)?;
    }
    Ok(())
}

/// The password of a Wi-Fi network, for the owner and for the picture that a phone can read.
pub fn secret(link: &str) -> Answer<Value> {
    let text = nmcli(&["--show-secrets", "connection", "show", "uuid", id(link)?], 10)?;
    let name = get(&text, "802-11-wireless.ssid");
    if name.is_empty() {
        return Err("Only Wi-Fi networks can be shared".into());
    }
    let way = get(&text, "802-11-wireless-security.key-mgmt");
    let password = match way {
        "wpa-psk" | "sae" => get(&text, "802-11-wireless-security.psk"),
        "none" => pairs(&text).find(|(key, value)| key.starts_with("802-11-wireless-security.wep-key") && *key != "802-11-wireless-security.wep-key-type" && !value.is_empty()).map_or("", |(_, value)| value),
        _ => "",
    };
    if password.is_empty() && !["", "owe"].contains(&way) {
        return Err(if way.contains("eap") { "Everyone has their own password for this network" } else { "The password of this network is not stored here" }.into());
    }
    let hidden = get(&text, "802-11-wireless.hidden") == "yes";
    Ok(json!({ "name": name, "password": password, "hidden": hidden, "code": code(name, password, way, hidden) }))
}

/// The words that cameras of phones know: WIFI:T:WPA;S:name;P:password;;
fn code(name: &str, password: &str, way: &str, hidden: bool) -> String {
    let mark = |text: &str| text.chars().flat_map(|letter| [if "\\;,\":".contains(letter) { Some('\\') } else { None }, Some(letter)]).flatten().collect::<String>();
    let kind = match way { "wpa-psk" | "sae" => "WPA", "none" => "WEP", _ => "nopass" };
    let hidden = if hidden { "H:true;" } else { "" };
    let password = if password.is_empty() { String::new() } else { format!("P:{};", mark(password)) };
    format!("WIFI:T:{kind};S:{};{password}{hidden};", mark(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_checked() {
        assert_eq!(address("192.168.1.20").unwrap(), "192.168.1.20/24");
        assert_eq!(address(" 10.0.0.2/8 ").unwrap(), "10.0.0.2/8");
        assert_eq!(address("10.0.0.2/255.255.0.0").unwrap(), "10.0.0.2/16");
        for bad in ["", "300.1.1.1", "127.0.0.1", "10.0.0.2/255.0.255.0", "10.0.0.2/40", "10.0.0.2/24 x"] {
            assert!(address(bad).is_err(), "{bad}");
        }
        assert_eq!(servers(&json!(["1.1.1.1", " ", "2606:4700:4700::1111"])).unwrap(), ("1.1.1.1".into(), "2606:4700:4700::1111".into()));
        assert!(servers(&json!(["dns.example"])).is_err());
    }

    #[test]
    fn changes_become_words() {
        let words = |changes: Value| words(&changes, "wifi").unwrap().into_iter().map(|(key, value)| format!("{key}={value}")).collect::<Vec<_>>();
        assert_eq!(words(json!({ "auto": false, "metered": "x" })), ["connection.autoconnect=no", "connection.metered=unknown"]);
        assert_eq!(words(json!({ "mac": "real" })), ["802-11-wireless.cloned-mac-address=permanent"]);
        assert_eq!(words(json!({ "mac": "stable" })), ["802-11-wireless.cloned-mac-address=stable"]);
        assert_eq!(words(json!({ "own": true, "address": "10.0.0.5", "gateway": "" })), ["ipv4.addresses=10.0.0.5/24", "ipv4.gateway=", "ipv4.method=manual"]);
        assert_eq!(words(json!({ "dns": [] })), ["ipv4.dns=", "ipv6.dns=", "ipv4.ignore-auto-dns=no", "ipv6.ignore-auto-dns=no"]);
        assert!(words(json!({ "x": 1 })).is_empty());
    }

    #[test]
    fn a_phone_can_read_the_code() {
        assert_eq!(code("Home; 5G", "a\\b:c", "sae", false), "WIFI:T:WPA;S:Home\\; 5G;P:a\\\\b\\:c;;");
        assert_eq!(code("Café", "", "", true), "WIFI:T:nopass;S:Café;H:true;;");
    }
}
