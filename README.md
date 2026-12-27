<div align="center">

# Universal OS

**A lightweight desktop operating system with a Mac-like look, made to run apps from Linux, Windows, Android and the web in one place.**

Built for old computers too: the target is 2 GB of memory and no graphics card.

[![CI](https://github.com/mostafa-abd/universal-os/actions/workflows/ci.yml/badge.svg)](https://github.com/mostafa-abd/universal-os/actions/workflows/ci.yml)
![Status: early development](https://img.shields.io/badge/status-early_development-orange)
![Base: Debian 13](https://img.shields.io/badge/base-Debian_13-a80030)
![Bridge: Rust](https://img.shields.io/badge/bridge-Rust-b7410e)

[Features](#features) · [What works today](#what-works-today) · [Try it](#try-it) · [Coming from another system](#coming-from-another-system) · [Roadmap](docs/roadmap.md) · [Discussions](https://github.com/mostafa-abd/universal-os/discussions)

![The Universal OS desktop with a menu bar, widgets, a dock and all apps](docs/images/desktop-light.jpg)

</div>

> [!WARNING]
> Universal OS is in early development. It has run in virtual computers only, not on a real one yet. Do not install it on a computer with data you need.

## Why Universal OS

Your apps are spread over different systems, and new versions of those systems leave good computers behind. Universal OS wants to solve both:

- **One home for your apps.** One Store and one search for Linux, Windows, Android and web apps. Each app opens from the same dock, in a window of its own.
- **A desktop that feels finished.** A menu bar, a dock, widgets, Mission Control, Quick Look and smooth motion, ready from the first start.
- **Light.** Built on a small Debian 13, with less glass on computers without a graphics card.
- **Private.** Nothing about you is reported, apps are confined, and the disk can be encrypted.
- **Honest.** The system says when an app cannot run here, and this page says what does not work yet.

## Features

### Apps from many systems

![The Store with a place for each system, and apps that were tested](docs/images/store.jpg)

| Apps               | How they run                                                                                                                                                                              | Today                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Linux**          | Directly, from [Flathub](https://flathub.org), each in a sandbox                                                                                                                          | 97 of 101 tested apps opened                                                                            |
| **Web**            | In windows of their own, with their real icon                                                                                                                                             | 65 of 65 tested websites opened                                                                         |
| **Windows**        | `.exe` and `.msi` files, winget and the Microsoft Store, through [Wine](https://www.winehq.org) without a virtual machine. Each installer gets a private space that cannot see your files | 21 of 30 known programs were installed and opened                                                       |
| **Android**        | Through [Waydroid](https://waydro.id), with Google Play or without it                                                                                                                     | F-Droid was installed and opened, also with 2 GB of memory. Google Play opened and asked for an account |
| **iPhone and Mac** | The App Store here finds a Linux, web, Windows or Android version from the same maker. Using the app from your own iPhone or Mac is planned                                               | The search works. The apps themselves do not run here                                                   |

The numbers come from [a test that really opens the apps](docs/app-tests.md) every week, without a graphics card. [Running every app](docs/compatibility.md) explains each way and its limits.

### A desktop you already know

![Mission Control with windows of the system and of installed apps](docs/images/mission-control.jpg)

- **Windows:** Mission Control, several desktops, Stage Manager, tiling at the edges, full screen, tabs, an app switcher with a picture of each window, and Show Desktop
- **Files:** tabs and several windows, tags with names and colors of your own, one window to open and save in most apps, Trash, drag and drop between apps, undo, own icons for folders, and copies that show their progress and can pause. ZIP, RAR and 7z archives, with a password if you like. USB sticks, external disks, discs and ISO files open by themselves, with an eject button. FAT32, exFAT, NTFS, ext4 and encrypted (LUKS) disks were tried in a virtual computer
- **Office:** documents, tables, slides and PDF that open and save the files of Word, Excel and PowerPoint, also in Arabic. [What works and what is missing](docs/office.md) is written down, and a program asks before it would lose a part of your file.
- **Code:** [ucode](docs/code-editor.md) looks and works like VS Code, shows Arabic in code correctly, and used about a third of the memory of VS Code when we measured both. It is in the Store.
- **Finding things:** one search for apps, the Store, settings, and the names and words inside your files. It also answers sums, units and currencies. An Apps view, and Quick Look with the space bar
- **Pictures and recordings** of the screen, a window or an area, with tools to draw on them
- **Your day:** calendars with invitations and reminders, contacts, mail, and notes with pictures and checklists. Accounts with CalDAV and CardDAV servers keep calendars and contacts the same on your other devices, and notes can go to your phone through a mail account or Nextcloud
- **Messages:** the text messages of your linked phone, with WhatsApp, Telegram and others beside the list on their own official pages. Written, and waiting for a test with a real phone
- **Drawing and music:** paint with brushes, shapes, text and layers, and play your songs by album, artist, genre or playlist
- **Automations:** several steps with one press, or at a time, in a Wi-Fi network or with a low battery
- **Phones and other computers:** files, messages, calls, notifications and a shared clipboard, over Wi-Fi, Bluetooth or a cable. Written, and waiting for a test with a real phone
- **Backup and earlier versions:** to a USB disk by the hour or the day, a page that goes back in time for one file or a folder, and updates that can be taken back
- **Clean removal:** an app leaves with its data, its settings and the parts that only it needed. You see the sizes first, and choose what stays
- **Cleaner:** one button for temporary files, with real numbers, and a list of the apps that use the most memory
- **Resource Saver:** apps that you do not see sleep, give back a part of their memory, and wake up when you need them
- **Dock and menu bar:** keep any app, file or folder in the dock, full menus for the built-in apps, Control Center, widgets, messages where you want them, and a monitor for processor, memory and temperature
- **Your look:** light and dark, any theme color, glass from clear to tinted, icon styles, 3D emoji, and your own picture as the wallpaper
- **Arabic everywhere,** from right to left, also while installing and on the locked screen, with a correction for words while you write, a red line under wrong ones, and a dictionary that needs no internet
- **Familiar keys:** [shortcuts](docs/shortcuts.md) like on a Mac or like on Windows, and every shortcut, key and extra mouse button can be changed
- **Sound Check** finds out why you hear nothing or why others do not hear you, and tests your microphone. Not tried with real sound hardware yet
- **Drivers:** one page shows every part of the computer, finds what is missing and fixes it. If a new driver breaks the start, the old one comes back

Stage Manager and tabs work with the built-in apps today. Windows of installed apps are in the dock, the app switcher, the menu bar and, as cards with their icon, in Mission Control.

![Dark appearance with System Settings and Control Center](docs/images/desktop-dark.jpg)

### Apps that come with it

Files, Archives, Browser (Brave), Office, Mail, Calendar, Contacts, Reminders, Notes, Sticky Notes, Photos, Camera, Drawing, Music, Player, Voice Recorder, Phone, Messages, Text Editor, Dictionary, Maps, Weather, Clock, Calculator, Fonts, Scanner, Screenshot, Automations, Terminal, Activity, Cleaner, Earlier Versions, Tips, Store and System Settings.

### Security and privacy

- Disk encryption with one password for the disk and the screen lock, and a recovery key for the day you forget it
- [Folders, apps and notes with a password](docs/features/vault.md). Folders and notes are really encrypted, with a recovery key for the day you forget it
- A browser that blocks ads and trackers from the start
- Linux apps in sandboxes, and a private space for each Windows installer. You choose which folders an app may reach
- One page for all saved passwords, behind your password or PIN
- Before a downloaded program opens for the first time, you see where it came from, and who made it if its signature says so
- A firewall that refuses connections from outside, AppArmor on, and no remote login
- System updates that install by themselves and keep earlier versions to go back to. Signed updates of Universal OS itself are built and tried on a small test system, and start with the first release
- No telemetry

[The security policy](SECURITY.md) also names the known limits. Nobody outside the project has reviewed it yet.

## What works today

![The desktop of a system installed on an encrypted virtual disk](docs/images/installed-system.jpg)

_Universal OS after it was installed on an encrypted virtual disk and started from it. All pictures on this page are from the running system in a virtual computer._

| State                              | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tried in virtual computers**     | Start with a BIOS and with UEFI, Store with Linux and web apps, small Windows programs, Files, Photos, Browser, Terminal, Weather, installing on a whole disk with and without encryption, a BIOS, UEFI and Secure Boot, installing next to Windows, replacing Windows with the chosen files, programs and sign-ins kept, Android without Google, the recovery key, an update and going back to the version before it, USB sticks, the screen lock, recording the screen after a question |
| **Written, not tried on hardware** | Wi-Fi, Bluetooth, sound, brightness, battery, sleep, several displays, Night Light, mouse and touchpad settings and gestures, airplane mode, NVIDIA and other drivers, linking a phone                                                                                                                                                                                                                                                                                                    |
| **Written, not tried yet**         | Signing in to Google Play, mail, calendars and contacts with a real provider, backup to a real USB disk                                                                                                                                                                                                                                                                                                                                                                                   |
| **Not working yet**                | Apps from your phone or Mac, calendars and contacts from Google and Microsoft, ARM computers                                                                                                                                                                                                                                                                                                                                                                                              |

The [full list](image/README.md#what-works) is kept up to date.

## Try it

**The interface, in a minute.** It runs in your browser with sample data and changes nothing on your computer. You need [Node.js](https://nodejs.org) 20 or newer.

```sh
git clone https://github.com/mostafa-abd/universal-os.git
cd universal-os
npm ci
npm run dev
```

Open <http://localhost:8765>. There is also an [app for full screen](docs/try-the-app.md).

**The whole system, in a virtual computer.** There is no download yet, so you build the image yourself on Ubuntu, Debian or WSL 2. [Build the image](image/README.md#build) has the steps. It took about 15 minutes on a processor from 2011.

## Coming from another system

Universal OS is not ready to replace your main system yet. This is what the move is meant to look like, and how far each part is.

**From Windows.** [A small check](docs/requirements.md) says whether your computer fits, before you download anything. Your files stay files, and many Windows programs can open through Wine. The installer can use free space next to Windows, or [replace Windows](docs/migration.md): it finds your files and programs by itself, and you choose which of them stay, each program with or without its data. An optional tool in Windows also takes along the sign-ins of browsers that Windows has locked. Windows stays on the disk until every file was compared and you remove it yourself. So far this was tried in virtual computers only. Games with strict anti-cheat, and programs that need their own drivers, will not work.

**From a Mac.** The dock, menu bar, Mission Control and shortcuts are where you expect them. Programs made only for macOS do not run. The Store looks for another version from the same maker.

**From another Linux distribution.** Below is Debian 13 with Wayland, Flatpak, PipeWire and NetworkManager. The difference is on top: one desktop, one Store that also covers other systems, and settings that do not need a terminal.

## How it is built

```mermaid
flowchart TD
  Shell["Shell: desktop, dock, Store and built-in apps"] --> Bridge["Bridge in Rust, the only way to the computer"]
  Bridge --> Apps["Flatpak, Wine, Waydroid"]
  Bridge --> Devices["NetworkManager, BlueZ, PipeWire"]
  Apps --> Labwc["labwc, a small Wayland compositor"]
  Shell --> Labwc
  Labwc --> Debian["Debian 13 and the Linux kernel"]
  Devices --> Debian
```

The shell is a page in Brave for now. A native one in Rust and GTK 4 is [planned](docs/roadmap.md). [Architecture](docs/architecture.md) has the details.

<details>
<summary><b>Folders</b></summary>

| Path              | Contents                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shell/src/core`  | DOM helpers, actions, preferences, and logic without a DOM                                                                                                                                                                                                                                                                                                                                                     |
| `shell/src/shell` | Windows, dock, menu bar, search, Control Center and overlays                                                                                                                                                                                                                                                                                                                                                   |
| `shell/src/apps`  | One file for each built-in app                                                                                                                                                                                                                                                                                                                                                                                 |
| `shell/src/art`   | Icons, symbols and wallpapers, all drawn in code                                                                                                                                                                                                                                                                                                                                                               |
| `shell/src/data`  | App catalog, settings list and sample content                                                                                                                                                                                                                                                                                                                                                                  |
| `shell/styles`    | Design tokens and styles                                                                                                                                                                                                                                                                                                                                                                                       |
| `desktop`         | The app that shows the shell in full screen                                                                                                                                                                                                                                                                                                                                                                    |
| `system`          | The program that connects the shell with the computer, in Rust                                                                                                                                                                                                                                                                                                                                                 |
| `image`           | Builds the bootable image, with its start-up screen                                                                                                                                                                                                                                                                                                                                                            |
| `office`          | Builds the programs of Office from their public sources, with our changes                                                                                                                                                                                                                                                                                                                                      |
| `apps/code`       | Builds the code editor from the public source of RSCode, with our changes                                                                                                                                                                                                                                                                                                                                      |
| `player`          | Our controls for the player, which is mpv below                                                                                                                                                                                                                                                                                                                                                                |
| `migration`       | Tools that show what can move from Windows, and move programs with their data                                                                                                                                                                                                                                                                                                                                  |
| `stores`          | Search in the real catalogs of other stores                                                                                                                                                                                                                                                                                                                                                                    |
| `scripts`         | Development server, single-file build and the start-up screen                                                                                                                                                                                                                                                                                                                                                  |
| `tests`           | Unit tests                                                                                                                                                                                                                                                                                                                                                                                                     |
| `docs`            | [What a computer needs](docs/requirements.md), [goals](docs/goals.md), [architecture](docs/architecture.md), [design](docs/design.md), [roadmap](docs/roadmap.md), [running every app](docs/compatibility.md), [shortcuts](docs/shortcuts.md), [phones](docs/phone.md), [Office](docs/office.md), [the uos Store](docs/uos-store.md), [app tests](docs/app-tests.md), [moving from Windows](docs/migration.md) |

</details>

## Take part

- **Star the project** to follow it, and to help others find it.
- **Tell us about your computer**, above all an old one, in [Discussions](https://github.com/mostafa-abd/universal-os/discussions).
- **Report a problem** in [Issues](https://github.com/mostafa-abd/universal-os/issues). For security problems, follow [SECURITY.md](SECURITY.md).
- **Send a change.** [CONTRIBUTING.md](CONTRIBUTING.md) says how.

## License

Copyright © 2026 Mostafa Abd. The source is public, and you may read it, run it to try it, open issues and send changes. You may not sell it, publish your own version, or use it in another project without written permission. So it is source-available, not open source. The full terms are in [LICENSE](LICENSE).

All icons, symbols and wallpapers here were drawn for this project. The emoji are pictures of [Fluent Emoji](https://github.com/microsoft/fluentui-emoji) (MIT License) and [Noto Emoji](https://github.com/googlefonts/noto-emoji) (SIL Open Font License). Universal OS is independent and not affiliated with Apple, Microsoft, Google or any other company. Product names belong to their owners.
