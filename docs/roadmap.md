# Roadmap

Order matters more than dates here. [Goals](goals.md) says what each part has to reach and how it is checked.

## 1. Interface prototype (now)

- [x] Desktop, windows, dock, search, settings and built-in apps
- [x] A mode without glass for old computers
- [x] Design approved as version 0.1.0, to be improved over time
- [x] Start-up screen
- [x] More control over colors, shades and transparency
- [x] Shortcuts, keys and mouse buttons that everybody can change
- [ ] Right-to-left layout and Arabic

## 2. First bootable image

- [x] Minimal Debian 13 image with labwc
- [x] The prototype on top of it for now, to see the whole start
- [x] Real files, networks, sound, power and app windows, through a small program in Rust
- [ ] Start it on real computers, first from a USB stick
- [ ] Measure start time, memory and disk use on a 2 GB computer
- [ ] Publish the results and the way they were measured

## 3. Native shell

- [ ] Menu bar, dock and settings in Rust and GTK 4
- [ ] Real windows in Stage Manager, and with their picture in Mission Control and the dock

## 4. Store and compatibility

- [x] Store with Linux apps and web apps
- [x] Windows apps through Wine, each in a private space
- [x] Remove an app with everything that belongs to it, and a Cleaner for the disk
- [ ] Android apps through Waydroid, with a button that adds Google Play
- [ ] Apps from the user's own phone or Mac, in normal windows
- [ ] Phones and other computers: files, messages, calls and hotspot, written and waiting for a test with a real phone
- [x] A store for each system: our own, Linux apps, Google Play, Microsoft Store, App Store and web apps
- [x] Tests that really open the apps every week, instead of samples
- [x] Choose an office suite: four programs of our own for documents, tables, slides and PDF, see [Office](office.md)
- [x] A code editor that is lighter than VS Code, see [ucode](code-editor.md)

## 5. Moving in

- [x] A scanner that shows what can move from Windows
- [x] Installer for a whole disk or for free space, written and tested without a disk
- [x] Install on a whole virtual disk with encryption, and start from it
- [ ] Test the other ways to install, and real disks
- [x] Make room next to Windows without leaving the installer
- [x] Replace Windows and keep the chosen files, tried in virtual computers only
- [x] Bring programs together with their data and their sign-ins, tried in virtual computers only
- [ ] Replace Windows on real computers
- [ ] Start the old Windows inside the Windows space
- [x] Disk encryption, password, and updates with rollback, tried in virtual computers only
- [ ] Updates of the desktop itself, signed

## 6. First public release

- [ ] The general edition, tested on old and new computers
- [ ] License for users, reviewed by a lawyer

## Later

- [ ] Editions for developers, streamers and gamers
