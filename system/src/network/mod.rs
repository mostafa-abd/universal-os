//! Networks beyond a click in the menu bar: what a connection is made of, how it may be changed,
//! networks that hide or ask for a user name, VPN, a check that finds what is wrong, and a speed
//! test. NetworkManager does the work. What belongs to the whole computer, such as private DNS,
//! is asked of the warden.

pub mod address;
mod check;
mod join;
pub mod links;
mod proxy;
mod speed;
mod vpn;

pub use join::join_with;
pub use proxy::for_this_program;
pub use vpn::names as vpns;

use crate::device::nmcli;
use crate::run::{run_with, Answer};
use serde_json::Value;

pub fn call(name: &str, args: &[Value], tell: impl Fn(Value)) -> Answer<Value> {
    let text = |at: usize| args.get(at).and_then(Value::as_str).unwrap_or_default();
    let done = |()| Value::Null;
    match name {
        "net.list" => links::list(),
        "net.details" => links::details(text(0)),
        "net.change" => links::change(text(0), &args.get(1).cloned().unwrap_or_default()).map(done),
        "net.order" => links::order(args.first().unwrap_or(&Value::Null)).map(done),
        "net.forget" => id(text(0)).and_then(|id| nmcli(&["connection", "delete", "uuid", id], 20)).map(|_| Value::Null),
        "net.use" => id(text(0)).and_then(|id| nmcli(&["connection", "up", "uuid", id], 60)).map(|_| Value::Null),
        "net.leave" => id(text(0)).and_then(|id| nmcli(&["connection", "down", "uuid", id], 20)).map(|_| Value::Null),
        "net.secret" => crate::passwords::gate().and_then(|()| links::secret(text(0))),
        "net.join" => join::join(args.first().unwrap_or(&Value::Null)),
        "net.sign-in" => Ok(check::sign_in_page().map_or(Value::Null, Value::from)),
        "net.check" => check::check(tell),
        "net.fix" => check::fix(text(0)).map(done),
        "net.speed" => speed::test(tell),
        "net.stop" => {
            speed::stop();
            Ok(Value::Null)
        }
        "net.proxy" => Ok(proxy::state()),
        "net.set-proxy" => proxy::set(args.first().unwrap_or(&Value::Null)).map(done),
        "net.vpn" => vpn::import(text(0)),
        "net.vpn-text" => vpn::import_text(text(0), text(1)),
        "net.vpn-on" => vpn::turn_on(text(0), args.get(1).unwrap_or(&Value::Null)).map(done),
        "net.mobile" => join::mobile(args.first().unwrap_or(&Value::Null)),
        _ => Err(format!("Unknown request: {name}")),
    }
}

/// Connections are named by their number, because two can have the same name.
fn id(text: &str) -> Answer<&str> {
    let good = text.len() == 36 && text.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-');
    if good { Ok(text) } else { Err("This connection no longer exists".into()) }
}

/// "key:value" in each line. Here nmcli does not mark the colons of a value.
fn pairs(text: &str) -> impl Iterator<Item = (&str, &str)> {
    text.lines().filter_map(|line| line.split_once(':'))
}

fn get<'a>(text: &'a str, key: &str) -> &'a str {
    pairs(text).find(|(name, _)| *name == key).map_or("", |(_, value)| if value == "--" { "" } else { value })
}

/// "IP4.DNS[1]", "IP4.DNS[2]" and so on.
fn all<'a>(text: &'a str, key: &str) -> Vec<&'a str> {
    pairs(text).filter(|(name, _)| name.strip_prefix(key).is_some_and(|rest| rest.starts_with('['))).map(|(_, value)| value).collect()
}

fn show(id: &str) -> Answer<String> {
    nmcli(&["connection", "show", "uuid", id], 10)
}

/// The line of the editor of nmcli that sets a secret. Behind the key it drops spaces at both ends,
/// which belong to the password. In answer to its own question it keeps them.
fn secret_line(key: &str, secret: &str) -> String {
    let between = if secret.trim() == secret { ' ' } else { '\n' };
    format!("set {key}{between}{secret}\n")
}

/// Writes secrets into a connection. They go through a pipe, because every program can read the
/// arguments of another one.
fn keep_secrets(id: &str, secrets: &[(&str, &str)]) -> Answer<()> {
    let mut words = String::new();
    for (key, secret) in secrets {
        if secret.contains(['\n', '\r', '\0']) {
            return Err("The password is not correct".into());
        }
        words += &secret_line(key, secret);
    }
    words += "save persistent\nquit\n";
    let answer = run_with("nmcli", &["connection", "edit", "uuid", id], Some(&words), 20)?;
    match answer.lines().find(|line| line.contains("Error:")) {
        Some(line) if line.contains("psk") || line.contains("not a valid PSK") => Err("The password of a network must have at least 8 characters".into()),
        Some(line) => Err(line.split_once("Error:").map_or(line, |(_, reason)| reason).trim().to_owned()),
        None => Ok(()),
    }
}

/// What was made, by "Connection 'x' (1234-…) successfully added."
fn made(text: &str) -> Answer<String> {
    let words = text.split(['(', ')']).find(|word| id(word).is_ok());
    words.map(str::to_owned).ok_or_else(|| "The connection was not made".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spaces_around_a_password_are_kept() {
        assert_eq!(secret_line("a.psk", "two words"), "set a.psk two words\n");
        for secret in [" in front", "behind ", "  both  "] {
            assert_eq!(secret_line("a.psk", secret), format!("set a.psk\n{secret}\n"));
        }
    }

    #[test]
    fn answers_of_nmcli_are_read() {
        let text = "GENERAL.HWADDR:AA:BB:CC:DD:EE:FF\nIP4.GATEWAY:--\nIP4.DNS[1]:1.1.1.1\nIP4.DNS[2]:9.9.9.9\nIP4.DNSX:no\n";
        assert_eq!(get(text, "GENERAL.HWADDR"), "AA:BB:CC:DD:EE:FF");
        assert_eq!((get(text, "IP4.GATEWAY"), get(text, "x")), ("", ""));
        assert_eq!(all(text, "IP4.DNS"), ["1.1.1.1", "9.9.9.9"]);
        assert_eq!(made("Connection 'a (b)' (12345678-1234-1234-1234-123456789abc) successfully added.").unwrap(), "12345678-1234-1234-1234-123456789abc");
        assert!(made("Error").is_err() && id("--help").is_err());
    }
}
