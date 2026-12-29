# Security policy

The project has no supported release yet. The image is for tests only. The live system has no password.

A system installed on a disk has a password, disk encryption and updates. This part is new and has not been reviewed by others, so do not trust it with important data yet. Known limits:

- `/boot` is not encrypted. Somebody who has the computer in their hands twice could change it in between and learn the password. Secure Boot does not prevent this, because the start image (initramfs) is not signed.
- Updates of Universal OS itself are signed with a key that is used only after the owner approves. Computers trust two keys, only for our server and only for packages named `universal-os` or `universal-os-…`. An old state is refused after 90 days. Whoever has the GitHub account and that approval could still send programs to all computers. An image built without keys gets no updates of our own parts. The image itself is not signed.
- The lock of the screen is a program of our own, which nobody else has reviewed. If you forget the password while the screen is locked and the disk is encrypted, restart and use the recovery key. The lock itself does not ask for the key yet. A program without a sandbox can lock the screen itself or draw something that looks like the lock.
- The recovery key opens an encrypted disk without the password, and can set a new one. It has 128 random bits, is shown once and is stored nowhere. Whoever finds the paper and has the computer can read everything. If you lose both the key and the password, the files are lost. A new key in System Settings ends the old one, but not for a copy of the disk that somebody made before. Without encryption there is no key.
- An app from Flathub can record the screen only after the desktop asked you. A program without a sandbox, such as one started in the Terminal, can do it without a question.
- The screen locks by itself only some time after the displays turned off, 15 minutes without use unless you change it. It stays open while an app asks to keep the screen on, or plays sound in a full-screen window.
- A program of the user can ask for the same: it can keep the screen from locking as long as it runs.

Known limits of Windows programs, which run in a space of their own and do not see the files of the user:

- They use the older X11 screen, so they can see windows and keys of other X11 programs that are open at the same time.
- They can always use the network.
- A program from the Microsoft Store or winget runs only when its file has the checksum of the list. The list of winget comes over HTTPS from Microsoft. Its own signature is not checked.

The uos Store is a list in this repository, which every computer reads over HTTPS once a day. It can only name apps of Flathub, websites, and files of releases on GitHub with size and SHA-256, and the bridge checks each entry again. The list itself is not signed yet. Until it is, whoever can write to the main branch can also offer another file to everybody, but nothing is installed before the user presses Get.

Known limits of Android apps. Until the user sets up Android, nothing of it runs:

- Android runs in a container without a user namespace: root in Android is root for the kernel, with fewer rights. The AppArmor profiles of Waydroid only write notes, so they are off. An app that breaks out of Android itself is therefore more dangerous than one that breaks out of a Flatpak.
- The container has the whole Wayland connection of the desktop, through which it could also see the screen, and the devices for cameras and graphics.
- Only a small helper that runs as root can set up or start Android, and it takes no paths. The data of Android can be read only by root.
- A program of the user can talk to a running Android and control it, also its apps and their settings. While Android was started once, the devices for cameras and graphics are open to all programs until the next restart.
- Google Play and Android come from the servers of the Waydroid project over HTTPS, with checksums from the same server and no separate signature.
- Android gets newer versions only when the user asks for them in the Store.
- Waydroid comes from trixie-backports, which the security team of Debian does not look after.

## Archives

An archive can come from anybody, and the programs that read archives had many mistakes over the years. So:

- They run in a closed room (bubblewrap) without network and without rights. They see the files that they work on, the folder for the result and the programs in `/usr`, and nothing else of your files.
- Nothing in an archive is started, also not when you open a file to look at it. What you look at is a copy that can only be read.
- Files never land outside of the folder that you chose. Links that lead out of it are left out, and the desktop says so.
- A very small archive that would become very large asks first. Every extraction stops before the disk is full.
- The program that makes RAR files is not open source. It comes from Debian only when you ask for it, and works in the same closed room.

A folder with a password is encrypted with gocryptfs, file by file, with the names. The number of files, their sizes and their dates stay visible. While the folder is open, every program that may read your home folder can read it. The password of an app is only a question, except for apps from Flathub, whose data can be encrypted. Earlier versions and backups from before the lock stay readable until they are deleted.

A password for a ZIP file uses AES-256, but the names of the files stay readable. 7z and RAR can hide the names too.

## Mail

A letter is written by a stranger and shown inside the page that controls the computer. So:

- The bridge never reads a letter and never talks to a mail server. A second process does (`universal-os-bridge --mail`), and only while there is an account. It is written in Rust and may read only `/etc` (certificates, names of servers) and the folders of Mail and of the [accounts](#internet-accounts) (Landlock). A letter that breaks a parser ends this process and not the desktop. Letters, names, headers, nested parts and files have limits. The limits for files do not cover the network: a letter that took over this process could still send something out, also the passwords of Mail.
- Connections are always encrypted, with TLS from the start or STARTTLS that cannot be left out. The certificate is always checked against the authorities of the system, and there is no button to go on without it. The password is sent only after that.
- Mail shows the text of a letter, escaped like every other text. "Show Formatted" shows the HTML in an `<iframe sandbox="">` without any permission: no scripts, no forms, no windows, no way to the page around it, and no `host`. Before that, `shell/src/data/mail-page.js` copies only known elements and attributes. A policy inside the frame forbids everything but styles and pictures that came with the letter. We chose this over cleaned HTML in the page itself, because one mistake in the cleaning would have given a stranger the computer.
- What you write is part of the page, because you write on it. So a draft from the server, and everything that is pasted, is written anew before that (`shell/src/data/letter-text.js`): only words, a few elements, colors, links of the kinds below, and pictures that are inside of the text itself. Nothing is copied as it came, and nothing is loaded.
- Pictures from the internet tell the sender that you read the letter, and from where. They are loaded only after "Load Pictures", only over HTTPS, and only for this letter.
- The frame cannot open a link. The bridge sees which one was clicked, and the shell shows the real address and asks. Only `http`, `https` and `mailto` work, and pages open in the real browser.
- Files are saved in Downloads only when you ask, under a cleaned name, never over another file, and nothing opens by itself.

The passwords of mail accounts are in `~/.config/universal-os/mail/accounts.json`, and those of all internet accounts in `~/.config/universal-os/accounts/accounts.json`. Only the user may read them, and the disk is encrypted if you chose that. What this means: without disk encryption, somebody with the disk can read these passwords, and so can every program that may read your home folder. Where a provider offers app passwords, use one, because it can be taken back alone. The page of Mail never gets a stored password, and no password is in a log, an error or a command. Only Passwords in System Settings can show one, after the password or the PIN of the account.

Letters are not stored on the computer. Mail asks the server each time.

## Internet accounts

Calendars, contacts and notes of accounts are fetched by the process of Mail, with the same limits.

- Everything goes over TLS. A password is sent only after the server asked for one, and only to a server that the person has seen in the dialog or that is in the same domain. When a server sends somewhere else, the account is not added, and the message names the other server.
- To find the servers of an address, the name service is asked about the part after the @, and the server of that name is asked whether it has calendars. Neither hears who asks.
- Who signs in on a website does it in the browser. The answer comes to a door that only this computer can reach, with a number that nobody else knows, and it is worth nothing without a second secret that never left the process (PKCE). The long key is in the file of the accounts, the short ones only in the memory.
- Notes go to a server only after somebody chose the account for them. Whoever runs that server can read them. Locked notes are never sent. One that is locked later is removed there, but a server can keep older copies.
- What a server sends is text of strangers. Sizes, depth and numbers of things have limits, and the page shows it escaped.

## Servers in Files

- The passwords of servers are in `~/.config/universal-os/servers`, one file each that only the user may read, for the same reasons as those of [Mail](#mail). For WebDAV, FTP and the disks of companies they are in the form of rclone, which only hides them from a glance and is no encryption. For Google Drive, OneDrive and Dropbox it is a key and not the password, and it can be taken back on the page of the company. Without **Remember this password** it lies in memory until the computer turns off.
- The page never gets a password back, and none is in a log, an error or a command.
- Shared folders of Windows are connected by the kernel, which only listens to root. `universal-os-shares` does this and nothing else. It checks the server, the folder, the name and the password, takes no options and no place, and may only mount. systemd takes every other right from it.
- Nothing on a server runs with more rights, and links that lead out of it are not followed. Files that come from there are read in the same closed room as all others.
- Whoever holds the network of `http://` or `ftp://` can read the password. The window says so.
- Network looks for other computers only while it is open. It tells the network that somebody looks for shared folders, and nothing else.

## Reporting a vulnerability

Please do not describe a vulnerability in a public issue. Open the repository's **Security** tab and choose **Report a vulnerability**. If that option is missing, open an issue that only asks for a private contact, without any details.

Include what you did, what happened, and which version or commit you used.
