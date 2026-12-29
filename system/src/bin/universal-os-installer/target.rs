//! What makes a copy of the live system a system of its own: its settings, and the commands that
//! run inside of it. Like the plan, this only builds text and commands.

use crate::plan::{Command, Efi, Ids, OPENED, ROOT_OPTIONS};
use crate::request::Request;
use serde_json::json;

/// A file of the package "universal-os". cryptsetup copies it into the start image.
const UNLOCK: &str = "/usr/lib/universal-os/unlock";

pub struct File {
    pub path: &'static str,
    pub text: String,
}

fn command(parts: &[&str]) -> Command {
    parts.iter().map(|part| (*part).to_owned()).collect()
}

/// The start options say which version of the system is "/", so an older one can start too.
fn fstab(ids: &Ids) -> String {
    format!(
        "# The start options choose the subvolume of /, so that an older version can start as well.\n\
         UUID={root} / btrfs {ROOT_OPTIONS} 0 0\n\
         UUID={root} /home btrfs {ROOT_OPTIONS},subvol=@home 0 0\n\
         UUID={boot} /boot ext4 noatime 0 2\n\
         UUID={efi} /boot/efi vfat umask=0077 0 2\n",
        root = ids.root,
        boot = ids.boot,
        efi = ids.efi,
    )
}

/// tries=0: ask until the password is right, instead of ending in a text console. The keyscript
/// asks, and also takes the recovery key.
fn crypttab(ids: &Ids) -> String {
    format!("{OPENED} UUID={} none luks,discard,initramfs,tries=0,keyscript={UNLOCK}\n", ids.luks)
}

fn keyboard(layouts: &[String]) -> String {
    // The number pad always writes numbers, as on the desktop: `NUMBERS` in keyboard.rs.
    let options = if layouts.len() > 1 { "grp:alt_shift_toggle,numpad:mac" } else { "numpad:mac" };
    // "us(dvorak)" is the layout "us" in the variant "dvorak".
    let (names, variants): (Vec<&str>, Vec<&str>) = layouts.iter().map(|id| id.trim_end_matches(')').split_once('(').unwrap_or((id, ""))).unzip();
    format!(
        "XKBMODEL=\"pc105\"\nXKBLAYOUT=\"{}\"\nXKBVARIANT=\"{}\"\nXKBOPTIONS=\"{options}\"\nBACKSPACE=\"guess\"\n",
        names.join(","), variants.join(","),
    )
}

/// Next to Windows the menu is shown, because it is the way back to Windows.
fn grub(with_windows: bool) -> String {
    let (style, seconds) = if with_windows { ("menu", 5) } else { ("hidden", 1) };
    format!(
        "# Hidden: press Esc in the first second for the menu.\n\
         GRUB_DEFAULT=0\n\
         GRUB_TIMEOUT_STYLE={style}\n\
         GRUB_TIMEOUT={seconds}\n\
         GRUB_DISTRIBUTOR=\"Universal OS\"\n\
         GRUB_CMDLINE_LINUX_DEFAULT=\"quiet splash loglevel=3 udev.log_level=3 vt.global_cursor_default=0\"\n\
         GRUB_GFXPAYLOAD_LINUX=keep\n\
         GRUB_DISABLE_RECOVERY=true\n\
         GRUB_DISABLE_OS_PROBER=true\n"
    )
}

/// The notes of the start menu, as "grub-editenv" writes them: always 1024 bytes. The menu passes the
/// language on to the page that asks for the password, and the keeper changes it later.
fn menu_notes(language: &str) -> String {
    format!("{:#<1024}", format!("# GRUB Environment Block\nuos_language={language}\n"))
}

/// Windows keeps the clock of the board in local time. Without this line each system would set it
/// wrong for the other one, by the hours of the time zone.
fn board_clock(windows: bool) -> String {
    format!("0.0 0 0.0\n0\n{}\n", if windows { "LOCAL" } else { "UTC" })
}

/// Files that are written into the new system. None of them holds a password. Files of the package
/// "universal-os" are left alone, or updates could not change them any more. `windows` tells that
/// one stays in this computer.
pub fn files(request: &Request, ids: &Ids, efi: Option<&Efi>, windows: bool, machine: &str, day: &str) -> Vec<File> {
    let facts = json!({
        "user": request.user, "name": request.name, "encrypted": request.encrypt, "luks": ids.luks, "day": day,
        "efi": efi.map(|efi| json!({ "folder": efi.folder, "signed": efi.signed, "fallback": efi.fallback })),
        "start": { "language": request.language, "region": request.region, "helps": request.helps },
    });
    // Only on an EFI partition that is shared, the new system does not also take the common place.
    let with_windows = efi.is_some_and(|efi| !efi.fallback);
    let mut files = vec![
        File { path: "etc/universal-os/installed.json", text: format!("{facts}\n") },
        File { path: "etc/fstab", text: fstab(ids) },
        File { path: "etc/crypttab", text: if request.encrypt { crypttab(ids) } else { String::new() } },
        File { path: "etc/hostname", text: format!("{}\n", request.host) },
        File {
            path: "etc/hosts",
            text: format!(
                "127.0.0.1\tlocalhost\n127.0.1.1\t{}\n::1\tlocalhost ip6-localhost ip6-loopback\n\
                 ff02::1\tip6-allnodes\nff02::2\tip6-allrouters\n",
                request.host
            ),
        },
        File { path: "etc/machine-id", text: format!("{machine}\n") },
        File { path: "etc/adjtime", text: board_clock(windows) },
        File { path: "etc/timezone", text: format!("{}\n", request.zone) },
        File { path: "etc/default/locale", text: "LANG=C.UTF-8\n".into() },
        File { path: "etc/default/keyboard", text: keyboard(&request.layouts) },
        File { path: "etc/default/grub.d/universal-os.cfg", text: grub(with_windows) },
        File { path: "boot/grub/grubenv", text: menu_notes(&request.language) },
        File {
            path: "etc/systemd/system/universal-os.service.d/installed.conf",
            text: format!("[Service]\nUser={}\n", request.user),
        },
    ];
    if !request.encrypt {
        // Nobody has typed the password yet when the desktop appears.
        files.push(File {
            path: "etc/tmpfiles.d/universal-os-locked.conf",
            text: "# The screen is locked from the start.\nf! /run/universal-os/locked 0644 root root -\n".into(),
        });
    }
    files
}

/// Parts of the live system that an installed one must not have.
pub const UNWANTED: [&str; 15] = [
    "etc/systemd/journald.conf.d/zz-universal-os-live.conf",
    "etc/systemd/system.conf.d/zz-universal-os-live.conf",
    // Opens the text console without a password.
    "etc/systemd/system/getty@tty2.service.d",
    "etc/systemd/system/universal-os-measure.service",
    "etc/systemd/system/universal-os-measure.timer",
    "etc/systemd/system/timers.target.wants/universal-os-measure.timer",
    "etc/systemd/system/universal-os-installer.service",
    "etc/systemd/system/universal-os-installer.socket",
    "etc/systemd/system/sockets.target.wants/universal-os-installer.socket",
    "etc/systemd/system/universal-os-leave-off.service",
    "etc/systemd/system/universal-os-leave-restart.service",
    "etc/systemd/system/poweroff.target.wants/universal-os-leave-off.service",
    "etc/systemd/system/reboot.target.wants/universal-os-leave-restart.service",
    "usr/libexec/universal-os/installer",
    "var/lib/systemd/random-seed",
];

/// Turns the copy of the live system into one with a user of its own.
pub fn settle(request: &Request) -> Vec<Command> {
    vec![
        command(&["dpkg", "--purge", "live-boot", "live-boot-initramfs-tools"]),
        command(&["userdel", "--force", "--remove", "live"]),
        command(&[
            "useradd", "--uid", "1000", "--user-group", "--groups", "netdev,bluetooth", "--create-home", "--shell",
            "/bin/bash", "--comment", &request.name, &request.user,
        ]),
        command(&["chmod", "0700", &format!("/home/{}", request.user)]),
        command(&["passwd", "--lock", "root"]),
        command(&["systemctl", "unmask", "fstrim.timer"]),
        command(&[
            "systemctl", "enable", "fstrim.timer", "keyboard-setup.service", "console-setup.service",
            "universal-os-update.timer",
        ]),
    ]
}

/// "name:password", the only thing that chpasswd reads. It goes through stdin.
pub fn password_line(request: &Request) -> String {
    format!("{}:{}\n", request.user, request.password)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan;
    use crate::request;

    fn request(change: &[(&str, serde_json::Value)]) -> Request {
        let mut value = request::tests::sample();
        for (key, new) in change {
            value[*key] = new.clone();
        }
        Request::read(&value, &[]).ok().unwrap()
    }

    fn ids() -> Ids {
        Ids { root: "R".into(), luks: "L".into(), boot: "B".into(), efi: "12AB-34CD".into() }
    }

    fn text(request: &Request, path: &str) -> Option<String> {
        let efi = plan::efi(request.mode, false, true).ok();
        let files = files(request, &ids(), efi.as_ref(), false, "0123", "2026-12-23");
        files.into_iter().find(|file| file.path == path).map(|file| file.text)
    }

    #[test]
    fn an_encrypted_system_asks_before_it_starts() {
        let request = request(&[]);
        assert_eq!(text(&request, "etc/crypttab").unwrap(), "system UUID=L none luks,discard,initramfs,tries=0,keyscript=/usr/lib/universal-os/unlock\n");
        let image = concat!(env!("CARGO_MANIFEST_DIR"), "/../image/config/includes.chroot");
        assert!(std::path::Path::new(&format!("{image}{UNLOCK}")).is_file());
        assert_eq!(text(&request, "etc/tmpfiles.d/universal-os-locked.conf"), None);
        let fstab = text(&request, "etc/fstab").unwrap();
        assert!(fstab.contains("UUID=R / btrfs noatime,compress=zstd:1 0 0\n"), "{fstab}");
        assert!(fstab.contains("UUID=R /home btrfs noatime,compress=zstd:1,subvol=@home 0 0\n"));
    }

    #[test]
    fn the_start_knows_the_language() {
        let notes = text(&request(&[]), "boot/grub/grubenv").unwrap();
        assert_eq!(notes.len(), 1024);
        assert!(notes.starts_with("# GRUB Environment Block\nuos_language=ar\n###") && notes.ends_with('#'));
    }

    #[test]
    fn without_encryption_the_screen_starts_locked() {
        let request = request(&[("encrypt", false.into())]);
        assert_eq!(text(&request, "etc/crypttab").unwrap(), "");
        assert!(text(&request, "etc/tmpfiles.d/universal-os-locked.conf").unwrap().contains("/run/universal-os/locked"));
    }

    #[test]
    fn no_file_and_no_command_holds_the_password() {
        let request = request(&[]);
        for file in files(&request, &ids(), None, false, "0123", "2026-12-23") {
            assert!(!file.text.contains(&request.password), "{}", file.path);
            let key = request.key.as_ref().unwrap();
            assert!(!file.text.contains(key.passphrase()) && !file.text.contains(&key.shown()), "{}", file.path);
        }
        assert!(settle(&request).iter().flatten().all(|part| !part.contains(&request.password)));
        assert_eq!(password_line(&request), "mona:correct horse\n");
    }

    #[test]
    fn the_new_system_belongs_to_its_user() {
        let request = request(&[]);
        let unit = text(&request, "etc/systemd/system/universal-os.service.d/installed.conf").unwrap();
        assert_eq!(unit, "[Service]\nUser=mona\n");
        let commands = settle(&request);
        let add = commands.iter().find(|command| command[0] == "useradd").unwrap();
        assert!(add.ends_with(&["--comment".into(), "Mona Adel".into(), "mona".into()]));
        assert!(add.contains(&"netdev,bluetooth".to_owned()));
        assert!(UNWANTED.iter().any(|path| path.contains("getty@tty2")), "the console must ask for the password");
        assert!(UNWANTED.iter().all(|path| !path.starts_with('/') && !path.contains("..")));
    }

    #[test]
    fn files_of_the_package_are_left_to_its_updates() {
        let image = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../image");
        let list = std::fs::read_to_string(image.join("package/only-in-image")).unwrap();
        let live = list.split("\n\n").find(|part| part.starts_with("# The live system only")).unwrap();
        let request = request(&[]);
        let written: Vec<&str> = files(&request, &ids(), None, true, "0", "").iter().map(|file| file.path).collect();
        for path in live.lines().filter(|line| !line.starts_with('#')) {
            assert!(UNWANTED.contains(&path) || written.contains(&path), "{path} would stay in an installed system");
        }
        for path in written.iter().chain(&UNWANTED) {
            let ours = image.join("config/includes.chroot").join(path).exists();
            assert!(!ours || list.lines().any(|line| line == *path), "{path} belongs to the package");
        }
    }

    #[test]
    fn the_clock_of_the_board_is_shared_with_windows() {
        let clock = |windows| {
            let files = files(&request(&[]), &ids(), None, windows, "0", "");
            files.into_iter().find(|file| file.path == "etc/adjtime").unwrap().text
        };
        assert_eq!((clock(true).lines().nth(2), clock(false).lines().nth(2)), (Some("LOCAL"), Some("UTC")));
    }

    #[test]
    fn the_way_back_to_windows_stays_visible() {
        let beside = text(&request(&[("mode", "beside".into())]), "etc/default/grub.d/universal-os.cfg").unwrap();
        assert!(beside.contains("GRUB_TIMEOUT_STYLE=menu\nGRUB_TIMEOUT=5\n"));
        let whole = text(&request(&[]), "etc/default/grub.d/universal-os.cfg").unwrap();
        assert!(whole.contains("GRUB_TIMEOUT_STYLE=hidden\nGRUB_TIMEOUT=1\n"));
    }

    #[test]
    fn the_keyboard_of_the_password_comes_first() {
        let keys = text(&request(&[]), "etc/default/keyboard").unwrap();
        assert!(keys.contains("XKBLAYOUT=\"us,ara\"\nXKBVARIANT=\",\"\n") && keys.contains("XKBOPTIONS=\"grp:alt_shift_toggle,numpad:mac\"\n"));
        let keys = text(&request(&[("layouts", serde_json::json!(["de"]))]), "etc/default/keyboard").unwrap();
        assert!(keys.contains("XKBLAYOUT=\"de\"\n") && keys.contains("XKBOPTIONS=\"numpad:mac\"\n"));
        assert!(keyboard(&["us".into(), "ara(mac)".into()]).contains("XKBLAYOUT=\"us,ara\"\nXKBVARIANT=\",mac\"\n"));
    }
}
