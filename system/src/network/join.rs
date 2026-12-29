//! Joining a network that does not show its name, one of a company or a university that asks for
//! a user name, and the internet of a SIM card.

use super::{get, keep_secrets, made};
use crate::device::{fields, nmcli};
use crate::run::Answer;
use serde_json::{json, Value};

fn field<'a>(wish: &'a Value, key: &str) -> &'a str {
    wish[key].as_str().unwrap_or_default()
}

fn good_name(name: &str) -> Answer<&str> {
    let good = !name.is_empty() && name.len() <= 32 && !name.starts_with('-') && !name.chars().any(char::is_control);
    if good { Ok(name) } else { Err("This is not a valid name for a network".into()) }
}

/// Everything but the passwords. `wish` has name, hidden, security, user, way and server.
fn words(wish: &Value) -> Answer<Vec<String>> {
    let name = good_name(field(wish, "name"))?;
    let mut words: Vec<String> = ["connection", "add", "type", "wifi", "con-name", name, "ssid", name, "connection.autoconnect", "no"].map(String::from).into();
    let mut add = |key: &str, value: &str| words.extend([key.to_owned(), value.to_owned()]);
    if wish["hidden"] == true {
        add("802-11-wireless.hidden", "yes");
    }
    match field(wish, "security") {
        // Everybody can join it, and could follow a computer from one such place to the next.
        "none" => add("802-11-wireless.cloned-mac-address", "stable"),
        "wpa" => add("802-11-wireless-security.key-mgmt", "wpa-psk"),
        "wpa3" => add("802-11-wireless-security.key-mgmt", "sae"),
        "wep" => add("802-11-wireless-security.key-mgmt", "none"),
        "company" => {
            let user = field(wish, "user");
            if user.is_empty() || user.len() > 200 || user.chars().any(char::is_control) {
                return Err("This network requires a user name".into());
            }
            add("802-11-wireless-security.key-mgmt", "wpa-eap");
            let (way, inside) = match field(wish, "way") {
                "ttls" => ("ttls", "pap"),
                "ttls-mschap" => ("ttls", "mschapv2"),
                _ => ("peap", "mschapv2"),
            };
            add("802-1x.eap", way);
            add("802-1x.phase2-auth", inside);
            add("802-1x.identity", user);
            // With the name of the server, a false network cannot get the password.
            let server = field(wish, "server").trim();
            if !server.is_empty() {
                if server.len() > 200 || !server.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte)) {
                    return Err("This is not the name of a server".into());
                }
                add("802-1x.system-ca-certs", "yes");
                add("802-1x.domain-suffix-match", server);
            }
        }
        _ => return Err("Unknown request".into()),
    }
    Ok(words)
}

fn plain(reason: String, company: bool) -> String {
    if reason.contains("could not be found") || reason.contains("not find") || reason.contains("No suitable device") {
        "No network with this name is in range".into()
    } else if reason.contains("supplicant") || reason.contains("802.1X") || reason.contains("timed out") {
        let check = if company { "The network did not accept this computer. Check the user name and the password" } else { "The network did not accept this computer. Check the password" };
        check.into()
    } else {
        reason
    }
}

/// A router has 45 seconds to assign an address. The waiting is longer, so that the real reason
/// comes when it does not.
fn up(link: &str, company: bool) -> Answer<String> {
    nmcli(&["--wait", "65", "connection", "up", "uuid", link], 75).map_err(|reason| plain(reason, company))
}

/// Makes the connection and uses it. One that does not work is not kept.
pub fn join(wish: &Value) -> Answer<Value> {
    let words = words(wish)?;
    let link = made(&nmcli(&words.iter().map(String::as_str).collect::<Vec<_>>(), 15)?)?;
    let password = field(wish, "password");
    let result = match field(wish, "security") {
        "none" => Ok(()),
        "company" => keep_secrets(&link, &[("802-1x.password", password)]),
        "wep" => keep_secrets(&link, &[("802-11-wireless-security.wep-key0", password)]),
        _ => keep_secrets(&link, &[("802-11-wireless-security.psk", password)]),
    };
    // A hidden network is only found when it is called by its name.
    let result = result.and_then(|()| {
        let _ = nmcli(&["device", "wifi", "rescan", "ssid", field(wish, "name")], 10);
        up(&link, field(wish, "security") == "company")
    });
    if let Err(reason) = result {
        let _ = nmcli(&["connection", "delete", "uuid", &link], 15);
        return Err(reason);
    }
    nmcli(&["connection", "modify", "uuid", &link, "connection.autoconnect", "yes"], 15)?;
    Ok(json!({ "id": link }))
}

/// How a network that is near is protected, by the words of nmcli such as "WPA2 WPA3".
fn security(words: &str) -> &'static str {
    let has = |word: &str| words.split(' ').any(|one| one == word);
    if words.is_empty() || words == "--" { "none" } else if has("WPA3") && !has("WPA2") && !has("WPA1") { "wpa3" } else if has("WEP") { "wep" } else { "wpa" }
}

/// A network from the list. When it is known already, only the password is new, and the one from
/// before comes back when the new one is wrong. Without a password it is joined as it is known.
pub fn join_with(name: &str, password: &str) -> Answer<Value> {
    let known = nmcli(&["--fields", "UUID,TYPE,NAME", "connection"], 10)?;
    let known = known.lines().map(fields).find(|line| line.len() > 2 && line[1].contains("wireless") && line[2..].concat() == name).map(|line| line[0].clone());
    let Some(link) = known else {
        let near = nmcli(&["--fields", "SECURITY,SSID", "device", "wifi", "list", "--rescan", "no"], 15).unwrap_or_default();
        let words = near.lines().map(fields).find(|line| line[1..].concat() == name).map(|line| line[0].clone()).unwrap_or_default();
        let security = match security(&words) {
            // It is out of range now, but the person was asked for a password.
            "none" if !password.is_empty() => "wpa",
            security if security != "none" && password.is_empty() => return Err("This network needs a password.".into()),
            security => security,
        };
        return join(&json!({ "name": name, "security": security, "password": password }));
    };
    if password.is_empty() {
        return up(&link, false).map(|_| json!({ "id": link }));
    }
    let key = "802-11-wireless-security.psk";
    let before = nmcli(&["--show-secrets", "connection", "show", "uuid", &link], 10).unwrap_or_default();
    let before = get(&before, key);
    keep_secrets(&link, &[(key, password)])?;
    if let Err(reason) = up(&link, false) {
        if !before.is_empty() {
            let _ = keep_secrets(&link, &[(key, before)]);
        }
        return Err(reason);
    }
    Ok(json!({ "id": link }))
}

/// The internet of a SIM card. The words that the phone company gives, and the PIN of the card.
pub fn mobile(wish: &Value) -> Answer<Value> {
    let (point, user) = (field(wish, "point").trim(), field(wish, "user").trim());
    let good = |text: &str| text.len() <= 100 && !text.starts_with('-') && text.bytes().all(|byte| byte.is_ascii_graphic());
    if !good(point) || !good(user) {
        return Err("This is not a value that a phone company provides".into());
    }
    let mut args = vec!["connection", "add", "type", "gsm", "con-name", "Mobile internet", "ifname", "*", "connection.metered", "yes"];
    // Without a name, ModemManager knows the right one for most companies.
    if point.is_empty() { args.extend(["gsm.auto-config", "yes"]) } else { args.extend(["gsm.apn", point]) }
    if !user.is_empty() {
        args.extend(["gsm.username", user]);
    }
    let link = made(&nmcli(&args, 15)?)?;
    let secrets: Vec<(&str, &str)> = [("gsm.pin", field(wish, "pin")), ("gsm.password", field(wish, "password"))].into_iter().filter(|(_, secret)| !secret.is_empty()).collect();
    let result = if secrets.is_empty() { Ok(()) } else { keep_secrets(&link, &secrets) };
    let result = result.and_then(|()| nmcli(&["--wait", "60", "connection", "up", "uuid", &link], 75));
    if let Err(reason) = result {
        // Another try with a wrong PIN could lock the card.
        let _ = nmcli(&["connection", "delete", "uuid", &link], 15);
        return Err(reason);
    }
    Ok(json!({ "id": link }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_protection_is_read_from_the_list() {
        for (words, kind) in [("WPA2", "wpa"), ("WPA2 WPA3", "wpa"), ("WPA3", "wpa3"), ("WPA1 WPA2", "wpa"), ("WEP", "wep"), ("", "none"), ("--", "none")] {
            assert_eq!(security(words), kind, "{words}");
        }
    }

    #[test]
    fn a_wish_becomes_words_without_the_password() {
        let words = |wish: Value| words(&wish).map(|words| words[10..].join(" "));
        assert_eq!(words(json!({ "name": "Home: 1", "security": "wpa", "hidden": true, "password": "secret" })).unwrap(), "802-11-wireless.hidden yes 802-11-wireless-security.key-mgmt wpa-psk");
        let company = words(json!({ "name": "Uni", "security": "company", "user": "mona", "server": "radius.example.org", "password": "secret" })).unwrap();
        assert!(company.contains("802-1x.eap peap") && company.contains("802-1x.domain-suffix-match radius.example.org") && !company.contains("secret"));
        assert_eq!(words(json!({ "name": "Café", "security": "none" })).unwrap(), "802-11-wireless.cloned-mac-address stable");
        for bad in [json!({ "name": "", "security": "wpa" }), json!({ "name": "--x", "security": "wpa" }), json!({ "name": "a", "security": "x" }), json!({ "name": "a", "security": "company" }), json!({ "name": "a", "security": "company", "user": "a", "server": "a b" })] {
            assert!(words(bad.clone()).is_err(), "{bad}");
        }
    }
}
