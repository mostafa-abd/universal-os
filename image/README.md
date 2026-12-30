# Image

The image of Universal OS that starts on a computer. It is a small Debian 13 for 64-bit PCs, made with live-build. The result is one ISO file for a USB stick, a disc or a virtual computer, with a BIOS or with UEFI.

The first image was built on 22 December 2026, before the desktop was connected to the computer. It was started in a virtual computer with 1.5 GB of memory, with a BIOS and with UEFI. It has not been started on a real computer yet. That file had 570 MB, and the system used about 410 MB of memory with the desktop open. The image of 23 December has 835 MB. Installed on a virtual disk it takes 1.3 GB, and uses about 490 MB of memory with System Settings and Terminal open. The image of 24 December, with the programs of Office, has 1.27 GB. It uses about 820 MB of memory with nine windows open, among them the Store, Player, a document and a table.

## What is inside

| Part     | Choice                                                                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------------------------- |
| Start    | A picture of the letter U that becomes "Universal OS" (Plymouth), then straight to the desktop                              |
| Desktop  | labwc, a small Wayland compositor. It draws with the processor when there is no usable graphics                             |
| Shell    | One local page shown by Brave. A native shell takes its place later                                                         |
| Memory   | Swap is compressed and stays in memory (zram)                                                                               |
| Bridge   | A small program in Rust, the only way from the page to the computer. See [architecture](../docs/architecture.md#the-bridge) |
| Apps     | Flatpak with Flathub, each app in its own sandbox                                                                           |
| Devices  | NetworkManager, BlueZ and PipeWire                                                                                          |
| Security | AppArmor on, firewall closed for incoming connections, no SSH server, root locked, nothing reported                         |
| Install  | An installer for the whole disk or for free space next to Windows, with encryption. Not in use before you open it           |
| Updates  | An installed system takes the updates of Debian and Brave by itself and keeps the versions from before                      |

Brave shows the desktop, the web and the web apps, so there is only one browser engine. It supports all the CSS of the shell and runs with its sandbox on. The desktop has a profile of its own. Brave comes from the server of its makers, see [Brave](../docs/brave.md).

## Build

Use Ubuntu 26.04 or Debian 13. In Windows, use WSL 2. The build downloads about 400 MB. Its folder grows to 3 GB, and the script asks for 8 GB to be safe. The first build took about 15 minutes with a processor from 2011.

```sh
npm ci && npm run build   # in the main folder: makes dist/universal-os.html
cd image
./build.sh --check        # tells what is missing and how to install it
sudo ./build.sh           # makes out/universal-os-amd64.hybrid.iso
```

The page can also be built in Windows before the image is built in WSL.

Ubuntu has an old version of live-build that cannot make images for UEFI. The script asks for the package of Debian 13 and prints the commands to install it.

The work folder is `/var/tmp/universal-os-build`. Choose another one with `sudo env WORK=/folder ./build.sh`. It has to be on the disk of Linux, not under `/mnt/c`. Delete it to start from nothing.

## Try it

```sh
./test-qemu.sh            # BIOS
./test-qemu.sh --uefi     # UEFI
```

Both start a virtual computer with 2 GB of memory, 2 processors and no 3D graphics.

In Windows 10 and 11 Pro, `try-in-windows.ps1` makes a virtual computer with Hyper-V, which is much faster. It puts an icon on the desktop, and `-Remove` deletes it again. Start PowerShell as administrator:

```powershell
.\try-in-windows.ps1 -Folder D:\UniversalOS -Image .\out\universal-os-amd64.hybrid.iso
```

It needs 2 GB of free memory. If Hyper-V is off, the script says how to turn it on. That needs a restart of Windows. Tried in Windows 10 Pro on a laptop from 2011: the desktop was there less than 26 seconds after turning it on, from the image and with Secure Boot.

- **Safe graphics**: press Esc in the first second for the menu.
- **Text console**: Ctrl Alt F2. Ctrl Alt F1 goes back to the desktop.
- **Desktop hangs**: Ctrl Alt Backspace starts it again.
- **Turn off**: press the power button of the computer.

## Measure

In the text console, run `universal-os-measure`. It is a copy of `measure.sh` and prints the time of the start, the memory and disk in use, and the running services.

`./test-qemu.sh --measure` does the same without a window and prints the result.

Times from a virtual computer count only when it can use `/dev/kvm`. Without it the processor is emulated and everything is many times slower. The time to compare with the goal of 5 seconds comes from a real computer, and has to be taken from the power button, because the firmware and the boot loader are not in the numbers of the system.

## What works

Tried in the system built from these files, without real Wi-Fi, Bluetooth, sound or battery:

- Installing an app from the Store, and opening it from search. The first app also brings shared libraries, for VLC about 2.5 GB in all.
- Brave and Terminal, their windows, menus, minimizing, and menus and search above them.
- Files, Quick Look, copy and paste, Trash, Photos, Music, pictures of the screen, and Weather.
- Windows programs through Wine: an installer (`.exe`), an `.msi` file and a program without an installer, from opening the file to removing the program. Only with small test programs so far.
- The Store, Player, Phone, Archives, pictures of the screen and the shortcuts that open them, all with their windows open at the same time. The phone page was opened, no phone was linked.
- Mission Control with windows of real apps, as cards.
- Office: a new document with some text and an empty table, in windows that follow light and dark. Slides and PDF were opened.
- Several displays without a real screen: which one is the main one, beside or the same picture, size of text, going back after 15 seconds, and the choice after a new start. The display that turns off and wakes up again.
- Installing on a whole virtual disk with encryption, in virtual computers with a BIOS and with UEFI and Secure Boot. The new system asks for the password, starts from its own disk, keeps files after a restart, and locks its screen. A changed password opens the disk and the screen, and the old one is refused.
- Installing without encryption, with UEFI and Secure Boot. The password is asked before the desktop appears.
- Installing next to another system, with UEFI and Secure Boot: a disk with the partitions of Windows and 20 GB of files. After it, those partitions were the same, byte for byte, and Windows was in the menu of the start. The disk held no working Windows, so starting it from there was not tried.
- Replacing Windows, with [`test-move.py`](test-move.py), on a virtual disk with a copy of Windows Server and several partitions: the package made in Windows, the installation beside it with and without encryption, and the transfer of the files, a Windows program and the sign-ins of Edge. Then every file was compared by its checksum, Windows was removed, its space belonged to the system, and the files were the same after a restart. The power was cut while the system was copied, while the files were transferred and while Windows was removed, and each time the work continued. OneDrive files that are only online, Windows 11 and real computers were not tried.
- An app that takes all the memory: it is closed, the desktop stays, and a notification says so.
- Android without Google, on an installed system with 2 GB and with 4 GB of memory: it was downloaded and set up from the Store, F-Droid was installed and opened in a window, and the memory was free again after it was closed. There was no graphics card, so nothing is known about speed.
- Google Play as far as its button for signing in. Nobody registered a computer or signed in yet.
- The recovery key: it opens the disk at the start, and sets a new password in System Settings.
- An update from System Settings, from a small test server, and going back to the version from before it. The files stay, and the older version takes only the new password.
- A USB stick that is plugged in while the system runs: it appears in Files and on the desktop, and can be ejected.
- Recording the screen from the browser, in a virtual computer: the question, the picture, the sign in the menu bar and the button that stops it.
- The apps, with [`test-desktop.py`](test-desktop.py), in December 2026: every app and every page of System Settings opens without an error. Two windows of Files, aliases, ISO files, notes, drawings, music, automations, the correction of words, folders with a password and reports of problems did what they should. After the page of the desktop or the whole desktop was stopped by force, a drawing that was not saved came back.
- Calendar with your own events, which may repeat. The messages before an event are written, but were not seen on the system yet.

Written, but not tried on a computer with the hardware: Wi-Fi, Bluetooth, volume, brightness, battery, sleep, keys for volume and brightness, resolutions and refresh rates of real displays, Night Light, the settings of the mouse and the touchpad, the microphone, the lid and the power button.

Written and covered by unit tests, but not tried yet, not even in a virtual computer: signing in to Google Play, `.apk` files, and Mail, which was tried only with a small mail server inside its tests.

Visible, but not working yet. The system says so when they are used:

- Apps from a phone or a Mac
- Outlook.com in Mail. Microsoft lets only registered apps in, and Universal OS is not registered yet
- Bluetooth devices that ask for a code, and Wi-Fi of companies with a user name

## Install

After the start from the medium, the installation has the whole screen, and its steps are listed at the side. "Try Without Installing" opens the desktop and changes nothing on the computer. If the medium is still connected after installing, the installation says that the system is installed already. Afterwards, "Install Universal OS" is on the desktop of the live system and in Apps. The installation asks for the keyboard, the disk, your name and a password. Then it says what will be erased and waits for a tick. Until then nothing changes on any disk.

- **Erase the whole disk** makes a system that starts with a BIOS and with UEFI.
- **Replace Windows and keep what you choose** makes the partition of Windows smaller and installs into the room behind it. You choose the files and programs that you keep. All other partitions stay as they are. The files of Windows stay on the disk until you remove Windows in the new system, and until then you can go back to it. Shut Windows down before, turn BitLocker off, and have 16 GB free on its drive.
- **Install next to the existing system** uses free space of 16 GB or more on a disk with GPT, on a computer that started with UEFI. It changes no other partition.

The disk is encrypted unless you turn that off. The password is then asked before the system starts. The installer also shows a recovery key: write it down, because without the password or this key nobody can bring back your files. Use a virtual disk or an empty computer for now.

Not offered, with the reason shown: the medium that the live system runs from, disks in use, disks that can only be read, parts of a RAID, and disks under 16 GB. Removable disks are listed apart.

If something fails, the window says why.

After installing:

- **Menu of the start**: press Esc right after the computer was turned on. Next to Windows it is always shown for 5 seconds. More Options has safe graphics, the versions from before each update, and the settings of the computer.
- **Text console**: Ctrl Alt F2 asks for the name and the password.

## Files

| Path                      | Use                                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `auto/config`             | Options of live-build                                                                                                 |
| `config/package-lists/`   | Packages                                                                                                              |
| `config/archives/`        | Where Waydroid comes from, and nothing else                                                                           |
| `config/hooks/normal/`    | Steps that run inside the new system during the build. `2025-android` and `2030-apparmor` run again after each update |
| `package.sh`, `package/`  | Make the package `universal-os` from our own parts, see [releasing](../docs/releasing.md)                             |
| `make-keys.sh`            | Makes the two keys for updates, once, by the owner                                                                    |
| `repository.sh`           | Makes the signed place for updates                                                                                    |
| `package-in-debian.sh`    | Makes the same package in Debian 13, as every release does, and tries it as `test-processor.sh` does                  |
| `test-processor.sh`       | Tries whether the programs of the package run on every 64-bit processor, also on old ones                             |
| `test-updates.sh`         | Tries an update in a small system                                                                                     |
| `test-drivers.sh`         | Tries to install drivers in a small system, with the parts of written-down computers                                  |
| `config/includes.chroot/` | Files copied into the system as they are                                                                              |
| `config/bootloaders/`     | The start menu of the medium                                                                                          |

## Limits of this image

- Until it is installed on a disk, it runs from the medium and forgets everything at shutdown, also installed apps.
- Apps and files are kept in memory. A large app does not fit on a computer with little of it.
- NVIDIA graphics start with the free driver, and on newer cards the processor draws the desktop. Once installed, System Settings › Drivers can bring the driver of NVIDIA.
- The clock shows UTC until a place is chosen in System Settings.
- While Wi-Fi is joined, other programs of the same user could see its password for a moment. Apps from the Store cannot.
- A person at the computer can change the start options, as with every live system. In an installed system this is possible too, but an encrypted disk stays closed without the password.
- With Secure Boot, the installed system starts through the programs that Debian has signed. If another Debian or Ubuntu-like system on the same disk already uses the folder `EFI/debian`, Secure Boot has to be off to install next to it.
- To start quickly, the start-up image has only the drivers for common computers. If the medium is not found, set `MODULES=most` in `config/includes.chroot/etc/initramfs-tools/conf.d/universal-os`.
