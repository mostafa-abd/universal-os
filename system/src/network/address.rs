//! The address that the maker gave the adapters of this computer. A router that admits only known
//! devices has a list of these. The one that is in use can be another one, made up for a network
//! or for a search, so it is of no use for that list.

use serde_json::{json, Value};
use std::fs::{read_dir, read_to_string};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::Path;

const SIOCETHTOOL: libc::c_ulong = 0x8946;
const ETHTOOL_GPERMADDR: u32 = 0x20;

#[repr(C)]
struct Asked {
    command: u32,
    size: u32,
    address: [u8; 32],
}

/// `struct ifreq` of the kernel, with a pointer as its second part.
#[repr(C)]
struct Request {
    name: [u8; libc::IFNAMSIZ],
    asked: *mut Asked,
    rest: [u8; 16],
}

fn from_driver(device: &str) -> Option<String> {
    let mut asked = Asked { command: ETHTOOL_GPERMADDR, size: 32, address: [0; 32] };
    let mut request = Request { name: [0; libc::IFNAMSIZ], asked: &mut asked, rest: [0; 16] };
    if device.len() >= libc::IFNAMSIZ {
        return None;
    }
    request.name[..device.len()].copy_from_slice(device.as_bytes());
    let socket = unsafe { libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0) };
    if socket < 0 {
        return None;
    }
    let socket = unsafe { OwnedFd::from_raw_fd(socket) };
    if unsafe { libc::ioctl(socket.as_raw_fd(), SIOCETHTOOL as _, &mut request) } != 0 {
        return None;
    }
    written(asked.address.get(..asked.size as usize)?)
}

/// "A4:4E:31:0C:12:7F". One of only zeros is what a driver says that does not know it.
fn written(bytes: &[u8]) -> Option<String> {
    let is_known = bytes.len() == 6 && bytes.iter().any(|byte| *byte != 0);
    is_known.then(|| bytes.iter().map(|byte| format!("{byte:02X}")).collect::<Vec<_>>().join(":"))
}

/// What the system has now, when that is the one of the maker.
fn from_system(folder: &Path) -> Option<String> {
    let read = |name: &str| Some(read_to_string(folder.join(name)).ok()?.trim().to_owned());
    (read("addr_assign_type")? == "0").then(|| read("address")).flatten().map(|address| address.to_uppercase())
}

/// { wifi, cable }, each null without such an adapter.
pub fn own() -> Value {
    let mut found = json!({ "wifi": null, "cable": null });
    let mut devices: Vec<_> = read_dir("/sys/class/net").into_iter().flatten().flatten().map(|entry| entry.path()).collect();
    devices.sort();
    for folder in devices {
        // What programs made up, such as bridges and VPNs, has no device behind it.
        let is_cable = || read_to_string(folder.join("type")).is_ok_and(|kind| kind.trim() == "1");
        let kind = if !folder.join("device").exists() { continue } else if folder.join("phy80211").exists() { "wifi" } else if is_cable() { "cable" } else { continue };
        let name = folder.file_name().and_then(|name| name.to_str()).unwrap_or_default();
        if found[kind].is_null() {
            found[kind] = from_driver(name).or_else(|| from_system(&folder)).into();
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_written_as_routers_write_it() {
        assert_eq!(written(&[0xA4, 0x4E, 0x31, 0x0C, 0x12, 0x7F]).as_deref(), Some("A4:4E:31:0C:12:7F"));
        assert_eq!(written(&[0; 6]), None);
        assert_eq!(written(&[1, 2]), None);
        assert_eq!(from_driver("no-such-device"), None);
    }

    #[test]
    fn a_made_up_address_is_not_shown_as_the_one_of_the_maker() {
        let folder = std::env::temp_dir().join(format!("uos-address-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("address"), "a4:4e:31:0c:12:7f\n").unwrap();
        std::fs::write(folder.join("addr_assign_type"), "0\n").unwrap();
        assert_eq!(from_system(&folder).as_deref(), Some("A4:4E:31:0C:12:7F"));
        std::fs::write(folder.join("addr_assign_type"), "3\n").unwrap();
        assert_eq!(from_system(&folder), None);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
