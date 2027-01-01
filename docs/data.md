# Where data lives

Everything that a person makes or chooses, where it is kept, and what an update, going back and a reset do to it. Whoever adds a new place for data adds it here, and to the trial in `image/test-keep.py`.

## The rules

1. **What a person made lies in the home folder.** The home folders are on a btrfs subvolume of their own, `@home`. An update and going back only touch the system, `@`, so they never see these files.
2. **What belongs to the computer lies in `/etc` and `/var`**, because Debian wants it there: users and passwords, networks, printers. These go along when the version changes, see `carry.rs` below.
3. **A file is replaced as a whole.** `safe::write` writes a new file, waits until the disk has it, and gives it the name of the old one. After a power cut there is the old file or the new one.
4. **A format has a number.** A newer version reads every older format, in small steps from each number to the next, and keeps a copy of the file from before the step. An older version keeps what it does not know and gives it back.
5. **A choice is never renamed or dropped** without reading the old one. `tests/states/` has the real saved states of older versions, and `tests/saved.test.js` opens each of them.

## What happens to it

|                             | Home folders `@home`                                                                                                          | The computer: users, networks, printers                                             | The system and its programs                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------ |
| Update                      | Not touched                                                                                                                   | Stays                                                                               | New, and the version from before is kept   |
| Power goes during an update | Not touched                                                                                                                   | Stays                                                                               | The version from before starts by itself   |
| Going back                  | Not touched                                                                                                                   | Goes along                                                                          | The older version                          |
| "Reset the settings"        | Files, notes, reminders, events and apps stay, the choices go back to the first ones                                          | Stays                                                                               | Not touched                                |
| Reset, "Keep My Files"      | Files, notes, reminders, events, contacts, saved servers and the Trash stay. All other hidden files are put aside for 30 days | Stays                                                                               | Not touched                                |
| Reset, "Remove Everything"  | Deleted for everybody, with all earlier versions                                                                              | The people and passwords stay. Networks, Bluetooth devices and printers are deleted | This version stays, older ones are deleted |
| Installing again            | Deleted, so make a backup first                                                                                               | Deleted                                                                             | New                                        |

## The desktop itself

The desktop is a page in the browser. What it keeps has two homes:

- **The storage of the browser**, in the profile `~/.config/universal-os/shell`. It is quick, but nobody promises that a new browser can read an old profile.
- **Files** in `~/.local/share/universal-os/desktop`, one for each part: `settings.json`, `notes.json`, `reminders.json`, `calendar.json`, `music.json`, `automations.json` and `apps.json`, and `wallpaper.jpg` and `lock.jpg` for pictures of one's own, behind the desktop and on the locked screen. The bridge writes them (`saved.rs`).

Each part has a number that goes up with every change. At the start, the higher number wins, for each part on its own (`core/saved.js`). So the desktop is complete again when the profile is empty, broken or from another browser. In `older/` are the last seven older ones of each part, usually one a day, one more when a file suddenly became much smaller, and a copy from before each new format. A file that cannot be read is put aside with `.broken` in its name and never deleted.

- **The browser changes**: a profile that a newer browser wrote is not opened by an older one after going back. The desktop then begins with a new profile and takes everything from the files (`profile.rs`). The old one stays next to it, as `shell.old`.
- **The profile is broken**: after three starts that ended within a minute, the same happens.
- **The address of the page changes**: the browser then shows an empty storage, and the files fill it.
- **The disk is full**: the old file stays, the page goes on with the storage of the browser, and the next change tries again.

## In the home folder

| What                                                                            | Where                                                                                            |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Settings, notes, sticky notes, reminders, events, the dock, places of icons     | `~/.local/share/universal-os/desktop/`                                                           |
| Keyboard, mouse, shortcuts                                                      | `~/.config/universal-os/input.json`, `~/.config/xkb/`                                            |
| Country, measures, accessibility, and the words on the locked screen            | `~/.config/universal-os/{region.json,access.json,lock-words}`                                    |
| Formats of the country for other apps, more fonts, voices                       | `~/.local/share/universal-os/{locale,extras}`                                                    |
| Own words, never marked as wrong. The copies are for other apps                 | `settings.json` of the desktop, `~/.config/enchant/`, `~/.hunspell_*`                            |
| Pointer in another size or color                                                | `~/.local/share/icons/Universal-Pointer/`                                                        |
| Displays, color profile                                                         | `~/.config/universal-os/displays.json`, `display.icc`                                            |
| Mail accounts with their passwords, readable only for the user                  | `~/.config/universal-os/mail/accounts.json`                                                      |
| Internet accounts: what each is used for, and their passwords or keys           | `~/.config/universal-os/accounts/accounts.json`, readable only for the user                      |
| Calendars, contacts and notes of accounts, with changes that were not sent yet  | `~/.local/share/universal-os/sync/`, readable only for the user                                  |
| Phones that were connected, and the key of this computer                        | `~/.config/universal-os/phone/`                                                                  |
| Picture and message of the lock screen                                          | `~/.config/universal-os/lock-picture`, `lock-note`                                               |
| Servers that were saved in Files, and their passwords                           | `~/.config/universal-os/servers/`, readable only for the user and never shown in Files           |
| Which files were opened last, for Recents                                       | `~/.local/share/universal-os/opened.json`. Files in a folder with a password are never in it     |
| What was pinned in the clipboard. All else of it is only in the memory          | `~/.local/share/universal-os/clipboard/`                                                         |
| Contacts, and the list as it was before the last change                         | `~/.local/share/universal-os/contacts.vcf`, `contacts.vcf.before`                                |
| Pictures in notes. Those of a locked note are not encrypted                     | `~/.local/share/universal-os/notes/`                                                             |
| Pictures as they were before the first change                                   | `~/.local/share/universal-os/originals/`                                                         |
| A drawing, or marks on a screenshot, not saved yet                              | `~/.local/share/universal-os/drawing/`. Of a picture in a folder with a password: in that folder |
| Photos, films and recordings that are being made                                | `~/.local/share/universal-os/takes/`                                                             |
| Which folders screenshots, recordings, photos and documents go to               | `~/.config/universal-os/places.json`, `~/.config/user-dirs.dirs`                                 |
| Fonts that somebody added                                                       | `~/.local/share/fonts/`                                                                          |
| Playlists, favorite songs, and how often each was played                        | `music.json` in `~/.local/share/universal-os/desktop/`                                           |
| Automations                                                                     | `automations.json` in `~/.local/share/universal-os/desktop/`                                     |
| What songs say about themselves. It is read again when it is gone               | `~/.cache/universal-os/songs.json`. Songs in a folder with a password are never in it            |
| Parts of maps that were looked at                                               | `~/.cache/universal-os/maps/`                                                                    |
| Sharing of the screen and the terminal: its keys and password                   | `~/.local/share/universal-os/remote/`                                                            |
| What each Windows app may reach                                                 | `rights.json` beside its drive in `~/.local/share/universal-os/windows/`                         |
| What each app from Flathub may reach                                            | `~/.local/share/flatpak/overrides/`                                                              |
| What programs from Debian and AppImages may reach, and their own entries        | `~/.local/share/universal-os/app-files/`                                                         |
| Which AppImages somebody agreed to start, by their SHA-256                      | `~/.local/share/universal-os/programs.json`                                                      |
| The home folder that such a program sees when it has a limit                    | `~/.local/share/universal-os/app-homes/`                                                         |
| Default apps                                                                    | `~/.config/mimeapps.list`, `~/.config/xdg-terminals.list`                                        |
| Terminal: its settings, and the folders of its tabs                             | `~/.config/universal-os/terminal.json`, `~/.local/share/universal-os/terminal-tabs.json`         |
| Letters                                                                         | `~/.config/fontconfig/conf.d/90-universal-os.conf`                                               |
| Folders with a password: how long they stay open, and work that was interrupted | `~/.config/universal-os/locked-folders.json`, `~/.local/share/universal-os/locked-folders/`      |
| The password for apps, only as a sealed secret                                  | `~/.config/universal-os/app-lock.json`, and a second copy in `~/.local/share/universal-os/`      |
| Passwords and keys that apps have saved, closed, and their key, closed too      | `~/.local/share/universal-os/secrets/`                                                           |
| Tags of files                                                                   | Attributes of the files themselves, `user.xdg.tags` as in other desktops                         |
| Names and colors of the tags                                                    | `~/.config/universal-os/tags.json`                                                               |
| Tags of files on disks that cannot hold them                                    | `~/.config/universal-os/disk-tags.json`                                                          |
| Icons that were changed, web apps, launchers                                    | `~/.local/share/universal-os/icons/`, `~/.local/share/applications/`, `~/.local/share/icons/`    |
| Icons of files, folders, aliases and disks                                      | `~/.local/share/universal-os/looks/`, `~/.local/share/universal-os/alias-icons.json`             |
| The browser, with what web apps keep                                            | `~/.config/BraveSoftware/Brave-Browser/`                                                         |
| Apps from the Store, and their data                                             | `~/.local/share/flatpak/`, `~/.var/app/`                                                         |
| Windows apps, each with its own drive. `brought.json` has the sums of what came | `~/.local/share/universal-os/windows/`. An update leaves what the person has changed since       |
| Helpers that are downloaded at first use                                        | `~/.local/share/universal-os/{rar,player,store,screen-text}/`                                    |
| Android apps and their data                                                     | `/home/.universal-os-android/`                                                                   |
| Choices for the backup, and its password                                        | `~/.config/universal-os/backup/`, readable only for the user and never shown in Files            |
| When the last backup was made                                                   | `~/.local/state/universal-os/backup.json`                                                        |
| Which programs stopped by themselves, for a report. Never sent by itself        | `~/.local/state/universal-os/crashes`. A new file begins when it is larger than 64 KB            |
| What is brought back from a backup at the next start                            | `~/.local/share/universal-os/bringing/`                                                          |
| The apps that belong to a backup, and those that are missing                    | `~/.local/share/universal-os/{backup-apps,wanted-apps}.json`                                     |
| Earlier versions of all home folders                                            | `/home/.versions/<seconds>/`                                                                     |
| What a reset has put aside, for 30 days                                         | `/home/.before-reset/<user>/`, only for root                                                     |
| The next big version of Debian while it waits. It can be downloaded again       | `/home/.next-base/`, deleted after the upgrade                                                   |
| Trash                                                                           | `~/.local/share/Trash/`, and `.Trash-1000` on other disks                                        |
| The program for servers on the internet, downloaded at first use                | `~/.local/share/universal-os/rclone/`                                                            |
| Small pictures of files, and pages of PDF files that Quick Look has shown       | `~/.cache/thumbnails/`, `~/.cache/universal-os/pages/`                                           |
| Files on their way to a server on the internet                                  | `~/.cache/universal-os/servers/`. Do not delete it while something is still sent                 |
| Only for speed, can be deleted                                                  | `~/.cache/`                                                                                      |

A program that is added later and keeps something in a hidden folder that a person would call "my file" has to name that place in `MADE` in `reset.rs` of the keeper. Otherwise "Keep My Files" puts it aside.

Files in a folder with a password leave nothing outside of it: their small pictures and pages are only in the memory while the folder is open, the player does not remember them, and Recents and the search forget them when it closes.

Tags stay when a file is moved, copied, renamed or put in the Trash. Disks with FAT or exFAT and some servers cannot hold them. For files there, this computer keeps the tags in a list of its own and says so once: they show here each time the disk is plugged in, and other computers do not show them. If a file on such a disk is moved or renamed by another computer, its tags here are lost. Mails do not carry tags.

An older version of the system knows one label for each file and still finds it: the first of the six given tags is written in the old place too. A label that it changes counts when the newer version is back.

## Copies

There are three kinds, and each helps with something else:

1. **The older copies of settings and notes**, in `~/.local/share/universal-os/desktop/older/`. For a choice or a note that went wrong. System Settings > Backup shows them.
2. **Earlier versions**, in `/home/.versions/`. Once an hour the keeper takes a read-only btrfs snapshot of all home folders (`past.rs`). It keeps those of the last 24 hours and one for each of the last 30 days that have one, and fewer when the disk gets full. They only take the room of what has changed. A person sees only the own ones, and nobody can change them. They do not help when the disk breaks.
3. **The backup** on another disk (`system/src/backup/`), made by restic as the user. It takes the files from an earlier version, so nothing changes while it is copied. On the disk it is the folder `Universal OS Backups/<user> on <computer>`, with a `README.txt` that says how to open it on any other computer. Hourly ones stay for a day, daily ones for a month, weekly ones as long as there is room. Files that could not be read are counted, and Settings › Backup names the first one.

Not in the backup: the Trash, caches, apps from the Store (a list of them is kept, with everything that they have saved), Android apps, folders that the user leaves out, and the system itself.

**Restore Everything** writes the files at once. A file that is there already and different becomes the one from the backup, and nothing is deleted. Settings and what apps have saved cannot be replaced while those apps run. They are made ready in `bringing/`, checked, and take their places at the next start before the desktop does. What was there before stays in `bringing/old` for a week, also when a second version is brought back in that time.

## In the system

These go along when somebody goes back to an older version, and when an update is taken back (`carry.rs` in the keeper). It copies them when the version that is left shuts down, and at the shutdown between an update and its first start, so what was changed last counts. A power cut instead of that shutdown leaves them as they were before the update.

| What                                                                                                         | Where                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Users, their names and passwords                                                                             | `/etc/passwd`, `shadow`, `group`, `gshadow`, `subuid`, `subgid`: only the people and root, not the users of services. Who only has a standard account stays one |
| Pictures of the people, limits for children and how the time was used, whether the start asks who is there   | `/var/lib/universal-os/{faces,family}/`, `/etc/universal-os/family.json`, `/etc/universal-os/family/`, `/etc/tmpfiles.d/universal-os-locked.conf`               |
| The PINs for the screen, one for each person, mixed like a password                                          | `/var/lib/universal-os/pin.json`                                                                                                                                |
| The keys of saved passwords, one for each person                                                             | `/var/lib/universal-os/secrets.json`                                                                                                                            |
| Wi-Fi and other networks                                                                                     | `/etc/NetworkManager/system-connections/`                                                                                                                       |
| Bluetooth devices                                                                                            | `/var/lib/bluetooth/`                                                                                                                                           |
| The passwords for sharing folders                                                                            | `/var/lib/samba/private/passdb.tdb`                                                                                                                             |
| Printers                                                                                                     | `/etc/cups/printers.conf`, `classes.conf`, `ppd/`                                                                                                               |
| Firewall, private DNS, proxy, energy, shared folders and the parts that are on. What was closed stays closed | `/var/lib/universal-os/choices.json`, `/etc/universal-os/firewall.d/choices.nft`, `/etc/samba/smb.conf`                                                         |
| Language, keyboard before the sign-in, time zone, clock, name of the computer                                | `/etc/default/{keyboard,locale}`, `locale.conf`, `localtime`, `timezone`, `adjtime`, `hostname`, `hosts`                                                        |

These belong to one version, and change with it:

| What                                                                                                                                                                           | Where                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Packages of Debian that were added in the Terminal, as an optional part or from a `.deb` file with the list in `/var/lib/universal-os/packages.json`, and `/opt`, `/usr/local` | The version                                                                                                     |
| Files in `/etc` that were changed by hand                                                                                                                                      | The version. An update never overwrites them                                                                    |
| Drivers                                                                                                                                                                        | The version, because they belong to its kernel. What did not work is remembered in `/boot` for all of them      |
| The system for Android                                                                                                                                                         | `/var/lib/waydroid`. It is downloaded again when it is missing. The apps and their data are in the home folders |

And these are about the versions themselves: `/var/lib/universal-os/update.json` with the choices and the history of updates, `base.json` beside it with what is known about the next Debian, `/boot/universal-os/` with the kernel of each version that is kept, and `/boot/universal-os/trial` with the notes for an update that has not proved itself yet. The password of the disk is in the disk itself (LUKS), and no version can change it by accident.

While an old Windows waits on the disk, `/var/lib/universal-os/windows/` has the notes about it: which partition it is, what is kept of it, and both ends of the disk from before. They go when Windows is erased, except for the list of what was kept. Whoever goes back to an older version takes these notes along, because the disk is the same for every version.

## Starting again

"Reset this computer" (`reset.rs` in the keeper) asks for the password, leaves a note in `/var/lib/universal-os/reset.json`, and works at the next start before the desktop, networks and Android (`universal-os-reset.service`). A note that is older than an hour is thrown away. After a power cut it goes on where it was.

- **Keep My Files**: everything in the home folder whose name begins with a point moves to `/home/.before-reset/`. Moving is one step for each folder and needs no room. What the user made moves back (`MADE`). What lies between the settings, such as albums, alarms and letters that were not sent, is written into new settings (`CONTENT`, the same list as in `core/prefs.js`). "Bring Back" does the same the other way round, and what was made since then stays. A reset that is interrupted three times is taken back. While what was put aside can have the only copy of something that was made, nothing deletes it, also not after a month: it goes home first. When both places have the same file, lists such as notes become one, and of other files both stay. It concerns only the account of the person who asks. Android goes along with the first account, because it belongs to that one.
- **Remove Everything**, only for people who manage this computer: also deletes the earlier versions, the files of everybody on this computer, and the older versions of the system, because the networks are in them too. It does not overwrite the disk. On a disk without encryption, special programs may still find something.

## The proof

- `tests/saved.test.js` and `tests/prefs.test.js`: the storage and the files, with states of older versions.
- `image/test-updates.sh`: a small Debian with btrfs is updated, stopped in the middle, taken back and forth.
- `reset.rs` and `backup/` have tests of their own. One of them makes a real backup with restic, damages things, and brings everything back: on a disk, on a shared folder of Windows, and over SFTP.
- `image/test-keep.py`: a virtual computer gets the image of the last version and is filled like by a person. It is updated to the new version, compared, taken back, compared again, and loses its power at four moments of an update. Another one makes a backup on a USB disk with keyboard and mouse and gets everything back from it, and a third is reset in both ways. The workflow "Updates keep everything" runs it, and every release waits for it.
