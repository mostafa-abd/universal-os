# Architecture

## The operating system

[The image](../image/README.md) starts all of this, and the installer puts it on a disk. Each part below says what was tried and where. The choices serve the [goals](goals.md), which also list what can be promised and what cannot.

| Layer        | Choice                    | Why                                                                            |
| ------------ | ------------------------- | ------------------------------------------------------------------------------ |
| Base         | Debian 13, minimal        | Stable, wide hardware support, long security updates                           |
| Compositor   | labwc (Wayland)           | Small, and works without a graphics card                                       |
| Desktop      | A page in Brave           | Drawn by the browser that is there anyway, so it needs no toolkit of its own   |
| Bridge       | Rust, one static program  | Memory safety. The page reaches the computer only through its list of requests |
| Linux apps   | Flatpak and Flathub       | Each app has its own files and says which rights it wants                      |
| Windows apps | Wine                      | Runs apps on the same kernel, without a virtual machine                        |
| Android apps | Waydroid                  | Runs Android in a container on the same kernel                                 |
| Security     | AppArmor, nftables, LUKS2 | Apps are limited, nobody comes in from the network, and the disk is encrypted  |
| Memory       | zram                      | Compressed swap for computers with little memory                               |
| Updates      | btrfs snapshots           | A failed update does not break the computer                                    |

A desktop without a browser below it, in Rust and GTK 4, is [planned](roadmap.md).

### Limits we accept

- No compatibility layer runs every app, so the Store shows a rating for each one. [Running every app](compatibility.md) has the details.
- Wine and the Android container run only while one of their apps is open. The first app therefore takes longer to start.
- An app with a license that does not fit ours, such as LibreOffice, stays a separate program and is never built into the system. The programs of [Office](office.md) are a package of their own too, with their own licenses.

## The shell

The desktop in `shell/` is plain HTML, CSS and JavaScript modules. In the image it works with the real computer. Opened in any browser, it shows samples, which is how the design is tried.

```
index.html
└── src/main.js            starts every module and links them
    ├── core/              no knowledge of the shell
    ├── data/ and art/     content and drawings
    ├── shell/             the desktop itself
    └── apps/              what goes inside windows
```

### Actions

Markup never has inline listeners. A clickable element carries `data-action` and `data-value`, and one listener in `core/actions.js` finds the handler that a module registered under that name.

### Panels of the menu bar and the dock

`shell/bar-panel.js` is one panel for everything that opens from a sign of the menu bar or from the dock. Whoever opens it gives a function that returns its markup, and asks for a new drawing when something changed. So there is one place for its position, for the keys and for closing it.

`data/overflow.js` decides what goes behind an arrow. The dock leaves out what is not open first. `shell/bar-room.js` measures the menu bar only when one of its signs changes its size.

The lists under the signs for Wi-Fi, battery and sound (`shell/quick-lists.js`) draw what the panes of System Settings know. They ask for news only while they are open.

Airplane mode is a setting, `airplane`, with the radios that were on before (`data/airplane.js`). It is written before anything is turned off, so a restart in between loses nothing. `radios.rs` turns them off. NetworkManager keeps its two switches, and the Bluetooth adapter is blocked in the kernel, or it would come on with the next start. The bridge also holds `/dev/rfkill` open and asks the kernel to leave the keys for radios to it.

The light of the keyboard (`key_light.rs`) is a lamp of the kernel, and logind changes it, so nothing here needs more rights. Its keys never reach the page, so they also work on a locked screen.

The menu of an icon asks the bridge only when it opens (`app_menu.rs`). The files come from the list of Recents, and those of Office also from its own list. The actions come from the entry of the app. Their line is read as words, never by a shell, and the page only names an action.

**Back and forward.** A button of the bar says `way: 'back'` or `'forward'`. `shell/ways.js` presses it for two fingers that move sideways (`core/pull.js` tells them from scrolling, and a list that can scroll to that side comes first) and for the side buttons of a mouse. On web pages the browser does it. Its start script turns that off as long as `~/.config/universal-os/no-swipe` is there.

**Services.** `shell/services.js` fills the menu for the text that was marked when the menu opened, and an app adds rows for its files (`services` in `menus()`). Another app only tells its marked text after a service was chosen, through the primary selection.

### Preferences

`core/prefs.js` holds every saved choice. `setPref()` saves and then notifies `main.js`, which redraws what changed. Sliders are the exception: they update a CSS variable and do not rebuild the page while they move.

On the system, every part is also a file in the home folder, with a number for its format. `core/saved.js` chooses the newer one at the start and carries old formats over. See [where data lives](data.md).

### Windows

`shell/windows.js` owns position, order and focus. It asks an app for a view, `{ title, sidebar, middle, tools, body, footer }`, and draws the frame around it, so every window looks and behaves the same.

Mission Control, Stage Manager and Show Desktop do not move windows themselves. Each adds a function to `poses` that returns a transform for a window, or nothing. `repose()` then animates every window to its pose, so the features cannot fight over a window.

A window has the id of its app. Files can have several windows: the first is `files`, the next ones `files:2` and `files:3`, and `appOf` in `data/system-apps.js` gives the app of any of them. The dock, the app switcher and the menus count apps, and everything that moves a window works with its id. `apps/files.js` keeps one state for each window, and what a menu or a key does belongs to the one that was used last.

### Tabs

Every app with tabs uses `shell/tabs.js`. The tab in front uses the state of its app, and every other tab is only a copy of such a state: it draws nothing, asks nothing, and is brought up to date when it comes to the front. An app may take out of the copy what is large and can be read again. Mail does this with letters and long lists. When apps open again after a restart, each tab comes back from a few words, such as the number of a note. They are in the settings as `lastTabs`, and no text of a note or a letter is among them.

- **Mail** writes each letter in its own tab. Closing the tab or the window puts the letter into Drafts first, and stays open when that fails.
- **Photos** has one editor for pictures, which belongs to the tab where it was started.

### The terminal

The Terminal app is a program of its own, because a shell has to go on when the desktop starts again. It is in `terminal/`: Python and GTK, with the part of GNOME that draws the letters (VTE). All windows are one process, and every tab has a shell of its own.

- Closing a tab or a window looks at which program is in front in it. When that is not the shell itself, it asks first.
- `terminal.rs` starts it and writes what it needs to know to `~/.config/universal-os/terminal.json`: the language and whether apps open again. The app reads the file again when it changes. Its texts come from the files in `shell/languages`.
- When apps open again after a restart, it writes down the folders of its tabs, a few seconds after a change. A folder with a password is never among them. What was on the screen is not kept.
- Before, the terminal was `foot`. Who has it can go on with it, and the desktop still knows its windows.

`python3 -m unittest discover -s terminal/tests -t .` tries the parts that need no display.

### Office, one app in one window

The page of Office belongs to the shell, and a document to one of four programs. So one window takes the place of another, and the new one is drawn before the old one goes. `shell/office-window.js` leads this, and `real-windows.js` counts the windows of the four programs as windows of Office.

- **From the page to a document.** `office.place` writes the place, the size and the look of the page down. The bridge makes a rule for the compositor of it, so the document opens there. The programs read the size and the look from the file `office` in the folder of the session, so the first picture is right.
- **From a document to the page.** The button with the house, and the last document that closes, start `bridge --open-app office` with the size of the window and the place of the pointer in it. No program may know where its window is. The shell finds it out by the pointer, which is at the same place of the page a moment later.
- **One window for all documents of a kind.** The first start of a program listens at `office-writer`, `office-tables`, `office-slides` or `office-pdf` in the folder of the session. A later start gives its files to it and ends. Then the documents are tabs. The code is in `office/window/`, and without the folder of the session it does nothing.

An older bridge ignores the size, and an older package does not read the file. Both then work as they did before.

### Desktops

`shell/spaces.js` holds the row of desktops as plain data. A full screen window gets a desktop of its own. During a slide, `shell/scene.js` draws a second wallpaper next to the first, and one spring moves both together with their windows.

### Pictures of windows

`core/snapshot.js` turns a window into a picture, which the genie effect, the dock shelf and the thumbnails use. It is taken when the pointer reaches the window buttons, so that minimizing starts at once.

### The bridge

In the image, the page is shown by [Brave](brave.md), and `system/` is the program around it. It starts Brave as its child and talks to it through a pipe, so there is no port that another program could connect to. The page gets an object called `host` with two functions: `call(name, ...values)` asks for something, and `on(event, listener)` hears news. Every request is in one list in `system/src/main.rs`. All else is refused.

- Values are checked in Rust and passed to other programs one by one, never through a command line. Paths outside the home folder are refused.
- Only the page of the shell gets `host`. When another page is shown in its place, the bridge ends the session.
- The page may run only its own script. The build writes the script's fingerprint into the page.

`core/system.js` is the only module that knows about `host`. Without it, the shell shows samples.

### Disks that are plugged in

`system/src/disks.rs` hears from the kernel about new disks and asks udisks2 to mount them, never while the screen is locked. Disks that can be pulled out are shown, and never a drive that the system uses. Of the disks inside the computer, only the drives for files that Windows made are shown (NTFS and exFAT, from 1 GB on), also when they lie on the disk of the system. A rule of polkit lets people who manage the computer open them. Before such a drive is shown, it is opened once only for reading: the drive of a Windows itself stays closed and hidden. They open with ntfs-3g, cannot be ejected, renamed or erased in Files, and are left alone while the system runs from a stick. No program starts from such a disk, and links on it lead nowhere. The page names files on them as `/disk:3/folder/file`. The number is never used again, and every path is checked after its links were followed. `carry.rs` copies between disks: nothing is replaced, half a copy is removed, and an original is deleted only after its copy was written.

A double click on an ISO or IMG file shows it as a disk. `udisksctl` makes a loop device of it that can only be read, and it is mounted with the same rules as a stick. Only images that the same person opened are listed, never those of the system. Ejecting takes the device away again, also when the stick is ejected on which the file lies.

### Views in Files

A folder is listed once by `files.list`, and the shell sorts, groups and draws it. `data/folders.js` keeps how each folder looks in one pref with a limit, so a folder without its own look follows the general one. The two panes are the same code with another place. New parts are in modules of their own: `file-views.js` (icons, list, columns, gallery), `file-arrange.js` (sorting and groups), `file-layout.js` (path bar, status bar, preview), `file-sidebar.js`, `file-start.js` (the start page), `file-search.js` and `file-path.js`.

Small pictures are where all desktops keep them, in `~/.cache/thumbnails`, so the ones of other programs count too. `thumbs.rs` makes at most two at a time, and only for what is on the screen: ffmpeg for photos, films and covers of music, poppler for PDF files, and libheif for photos of iPhones. Documents of LibreOffice bring their own picture. A large picture for Quick Look is made when it is asked for. The programs work in the closed room of the [archives](#archives), because the files come from anybody.

### Tags

`system/src/tags` keeps the names of the tags at the file, in `user.xdg.tags`, and the book `tags.json` knows the name and color of each tag, and which names it had before. A new name is therefore right at once for every file, also on a disk that is not plugged in or in a backup. Afterwards a walk with low priority writes the new names at the files, for other programs, and goes on after a restart. Names that the book does not know come from another desktop: they are shown without a color and stay as they are.

`tags/apart.rs` is the list for disks without extended attributes, by the UUID of the disk and the path. `carry.rs`, `files.rs` and `transfer.rs` tell it when an item gets another place or is deleted. The page has the tags in `data/tags.js`, and all that is shown of them in `apps/file-tags.js`.

### Searching

There is no index and no program in the background. `system/src/search/` walks the folders when somebody asks, with the lowest priority for the processor and the disk. It looks at all names first and then opens the files that can have words, the newest first. It reads text, web pages, RTF, Word, Excel, PowerPoint, LibreOffice and e-books itself, and PDF files with `pdftotext` in the closed room. Documents come from everywhere, so they are read in a second process of the bridge (`system/src/reader.rs`, `--reader`), as are the signatures of programs: a file that nobody could foresee ends that process and not the desktop. It starts with the first file and ends half a minute after the last one. Capital letters, accents and the forms of Arabic letters make no difference.

We measured it with 220,000 files on a virtual computer with two processors and a cold disk:

| Search                                           | First result | All results | Again        | Most memory |
| ------------------------------------------------ | ------------ | ----------- | ------------ | ----------- |
| A name                                           | 0.4 s        | 1.8 s       | 0.2 s        | 8 MB        |
| A kind and a date                                | 0.2 s        | 1.8 s       | Not measured | 8 MB        |
| Words in 10,500 documents, 500 of them PDF files | 2.1 s        | 14 s        | 3 s          | 49 MB       |

In another run the same virtual computer needed 4.8 seconds for the name and 20 for the words.

An index would answer the last one faster, but it would cost memory and work all day. A home folder with far more documents, or on an old hard disk, is slower than this.

### Phones and other computers

`system/src/phone/` finds and links other devices, and carries files, messages and calls. All of it runs in a second process, which starts when a device is linked or the app Phone is open, and which can reach only its own folder. Doors in the firewall are opened by a helper, two minutes at a time. [phone.md](phone.md) has the details.

### Conversations

Messages (`shell/src/apps/messages.js`) has the text messages of a linked phone, see [phone.md](phone.md), and the services that people use, such as WhatsApp and Telegram. A service stays its own official page, a web app with a profile of its own. Nothing is put into the page or read from it.

- **Beside the list.** A window of a real app lies above the page of the shell, and the compositor cannot hold it inside another window. So Messages becomes the list in one third of the screen, and the service gets the rest (`apps/messages-beside.js`). `pairWith` in `shell/real-windows.js` lets both come to the front together, while other apps stay behind them. They are also put away, closed and moved to another desktop together. When Messages is dragged away, or on a small screen, the service is a window like any other.
- **What is new.** The number comes from the title of the window, such as "(3) WhatsApp", and the last line from the notification that the page sends to the system anyway (`data/chats.js`). It is only kept in memory.
- **Awake or closed.** A service closes with Messages and needs no memory then, but it also brings no messages. The person can choose services that stay awake. They open in the background after signing in, and the resource saver leaves the browser awake for them.

### Sharing as a message

`apps/share.js` is the one Share menu, and `data/sharing.js` knows what fits where. The services in the menu bar offer the same for text that is marked. A text message opens in the app with the text filled in, and leaves through a linked phone after somebody chose a receiver and pressed Send. It has no pictures, because KDE Connect does not deliver them reliably.

Messengers show only when they are installed here. WhatsApp and Telegram have an address that takes a text and asks who gets it. For all others, and for files, the bridge puts the text or the files on the clipboard, the service opens, and a message says that they are ready to be pasted. Files are there as `text/uri-list`, which a page in Brave receives as real files.

### Servers

`system/src/servers/` connects shared folders of Windows and network disks, SFTP, WebDAV, FTP and the disks of companies. A connected one is a disk like the others and is named `/disk:2000001/folder/file`. Its number stays the same for ever. [servers.md](servers.md) has the details.

### Text files

`system/src/text.rs` opens and saves text for Text Editor, with the same checks for paths as Files. A file is never written in place: the new text goes to a file beside it, which gets the owner, rights and attributes of the old one and then takes its name. The page gets a mark of the content with each file and sends it back when it saves. If the file has another mark by then, nothing is written and the app asks. Unsaved text is kept in `~/.local/share/universal-os/text-editor` until it is saved or thrown away. When a kept text is damaged, it gets the end `.damaged` and the app says where it is.

### Opening and saving

`apps/file-dialog.js` is the one window in which all apps of the shell choose files. `chooseFile`, `chooseFiles`, `chooseFolder`, `chooseAnything` and `chooseTarget` open it and answer with the path, or with null when it was closed. It asks by itself before a file is replaced, and the app then moves the old one to the Trash before it writes.

Installed apps get the same window through the portal for files of xdg-desktop-portal. `system/src/picker/` is its other end: the desktop holds the name `org.freedesktop.impl.portal.desktop.universal_os` on the bus of the session, `wish.rs` reads what an app asks for, `mod.rs` checks what the page answers, and `apps/files-for-apps.js` shows one question after the other. The window belongs to the layer for dialogs, so it comes before the app, and the app has the keyboard again when it closes. The answer of the page has to be a place that the person may use: nothing in a closed folder with a password, and for an app from Flathub never the whole home folder.

When the page does not take a question within 8 seconds, or no desktop runs, the window of GTK opens instead (`service.rs`, and `bridge --picker`, which D-Bus starts when nobody holds the name). So an app never waits for a window that does not come. Flatpak, GTK 4 and browsers ask the portal by themselves. The session sets `GTK_USE_PORTAL` and `QT_QPA_PLATFORMTHEME` for GTK 3 and Qt. A Qt program from Debian follows that only with the package `qt6-xdgdesktopportal-platformtheme`, which is not in the image because it needs all of Qt. Programs that draw such a window themselves keep it, and so do Windows programs, because Wine has no way to the portal.

### Aliases and launchers

An alias is a symbolic link and an app on the desktop is a `.desktop` file, both made by `system/src/alias.rs`, so other programs understand them. The shell never runs the command in a `.desktop` file. It reads which app the file stands for, and opens that app itself when it is installed. A file that no installed app belongs to is shown as a plain file.

Links are not followed on other disks, and FAT and exFAT cannot hold any. There an alias is a small `.desktop` file of the type `Link`. `X-Universal-OS-Original` says where the original is: by its place on the same disk, or by its place in the home folder. It passes the same checks as every path of the page, so an alias from somebody else cannot lead out of these. Windows shows it as a plain file.

The places of icons on the desktop are kept for each size of the screen (`shell/src/data/desktop-places.js`). An icon that would be outside of the screen comes back into view, and its old place counts again when the old screen is back.

### Dragging between apps

Inside the shell, files follow the pointer by themselves (`file-drag.js`), which works with keys, springs and the dock. Real apps only take part in a drag of the compositor. The browser can begin one, but only with a new press of the button, and a page can neither offer files nor see where dropped ones are. `shell/outside-drag.js` and `system/src/drag.rs` fill these gaps:

- **Out.** When a drag begins, the bridge puts the files into the hidden field `#drag-files` through the DevTools pipe. Files of such a field leave the browser as `text/uri-list`, and through the document portal for apps in a closed room. When the pointer leaves the windows of the shell where apps can be seen, or rests on the icon of an open app in the dock, the virtual pointer of the bridge (`hand.rs`) lets go and presses again. That press lands on `#drag-out`, whose `dragstart` carries the files on, always as copies. If the button was let go by hand in between, the page notices and the bridge lets go as well.
- **In.** `apps/outside-files.js` hears `dragover` and `drop`. The page keeps the dropped files, and the bridge asks the browser for the path of each. Files of the user are copied as usual, with undo. Files from elsewhere are copied by the bridge, which knows them by their number only. Pictures out of a web page have no place, so their bytes are written, up to 32 MB. A text becomes a text file.
- **Our own apps.** `apps/drop-apps.js` lists the windows that take files: a letter in Mail, an open note, Text Editor. Photos stands for the Pictures folder.

Old apps for X11, and with them Windows programs, get files from here, but the compositor cannot carry a drag out of them. Copy and paste works there.

### Keys for sound and brightness

The compositor passes these keys to the bridge, and the page changes the level. `shell/level-card.js` then shows it on a card above all windows for a moment, the same way as messages. The key that turns the sound off brings back the volume from before (`data/levels.js`).

### Default apps

`system/src/defaults.rs` decides which app opens a file or a link, by the same rules as GLib and `xdg-open`: first `mimeapps.list` of the user, then the one of the system, then any app whose entry names the type. Choices are written to `~/.config/mimeapps.list`, so all other programs follow them too. `xdg-open` is a small script of ours in `/usr/local/bin` that hands over to `gio open`, because the one of Debian finds no type without more packages and then opens files in the browser. The terminal is kept in `~/.config/xdg-terminals.list`.

The apps of the shell have entries as well, `universal-os-*.desktop`. They start `bridge --open <file or link>`, which passes it to the running bridge through a socket that only the user can reach (`handover.rs`). There it is checked: only files that Files can show, only a few kinds of links, and only names that an app can have. While the screen is locked it waits.

- **Windows programs** see only their own space. `wine/given.rs` puts a copy of the file into it and writes back what the program saves. When the file was changed from somewhere else too, both versions stay.
- **Android apps** can be given links, but Android has no way to the files of the user.

### The player

`mpv` plays films and songs. It comes from Debian as it is, and the scripts in `player/` draw the whole window on top of the picture: the buttons of the window, the controls, the panes and the menus. Nothing of the page is needed for it, so a film costs no second browser.

- `main.lua` puts the parts together. `lib/` draws and knows no film, `parts/` changes what mpv does, and `views/` is what can be seen. `actions.lua` lists everything the player can do, with its keys. The keys, its menus and the menu bar of the shell all use that list.
- `system/src/player.rs` starts mpv and talks to it on a socket in the folder of the session. The page can ask for files of the user, for an action by its name, for a time and for a volume, and never for a command of mpv.
- **Music** in the shell is the library (see below). Its songs play in the same program, without a window, and go on when Music is closed. The button beside the song opens the window with the cover, the lyrics and the equalizer. Ten minutes after the last sound the program ends.
- `playing.rs` hears over D-Bus (MPRIS) what plays in the browser and other apps. Control Center and the keys for music go to our player first, then to the app that played last.
- Where the graphics card cannot help, mpv hands its pictures to the compositor without OpenGL (`wlshm`), and colors, sharpness and HDR become filters of FFmpeg.
- On top and in the corner are matters of labwc. The player presses keys that no keyboard has, and `rc.xml` answers them for its window only.
- The picture follows the sound, so a sound card that hangs would stop every film. After three seconds without progress the player goes on without sound and says so.
- `yt-dlp` is not in the image. The player fetches it from its makers when the user asks for it, and checks it against their list of checksums. That list comes from the same place, so it finds broken downloads and not a break-in there.

`lua5.2 player/tests/all.lua` tries the parts without mpv, and `python3 player/tests/live.py` runs every action in mpv without a screen.

### Removing apps

`apps.weigh`, `wine.weigh` and `web.weigh` count what belongs to an app before the question is shown. A file with several names counts once, and links are not followed.

- **Linux:** the app is ended first, because an open one would write its data anew. After the app and its data, `traces.rs` deletes its extra rights, its entries among the default apps and the start entries, and Flatpak drops the parts that no other app needs.
- **Windows:** the whole space of the program goes. When the documents in it are kept, they move to a new folder in Documents first, and if one of them cannot be moved, nothing is deleted. Wine can leave with the last program.
- **Web:** each web app has a profile of its own in Brave (`web_apps.rs`), named `app-` and its id. A profile cannot be deleted while Brave is open, so a note is left, and the profile goes as soon as Brave is closed. A link to another site opens in the profile of the web app it was in.

### Cleaner

`clean.look` only counts. `clean.start` deletes what the page names, and works out the files itself: caches of apps that are closed, temporary files in spaces where nothing runs, parts that no app needs, data without an app, and the Trash. An install that stops halfway leaves such parts behind, and Flatpak itself says which ones they are. While an install runs they are neither counted nor removed, because its app may still need them. Prepared fonts and shaders stay, because apps would start slower without them. What was freed is the difference in free room on the disk before and after.

### Activity

`system/src/processes.rs` reads `/proc` when the page asks, which is every three seconds while the window of Activity can be seen. It returns counters that only grow, and the page works out the use between two looks. The memory of a process is what belongs to it alone, in memory or in swap, so shared memory is not counted several times. A process is ended only if it belongs to the user, is not a part of the desktop, and still has the start time that the list showed.

`system/src/activity.rs` adds the details that only this window shows. They begin with its first look and end with `activity.done`, or after twelve seconds without a look.

- **Each core** comes from `/proc/stat`.
- **The disk** of an app is what the kernel counts for its group of processes (`cgroup.rs`), and for a process without a group of its own what `/proc` tells about it.
- **The network** of an app is counted by two small programs in the kernel that `universal-os-warden` loads (`traffic.rs`). They add up the length of the packets for each group of processes, without looking into them. They hang on open files of the helper, so they are gone when it ends, whatever ends it. Everybody hears only about their own apps, and one sum for the system.
- **The graphics card** is told for each app by the drivers i915, xe and amdgpu. With another one the window shows what is known for all together, or says that the driver does not tell it.

### Resource saver

Open apps that nobody sees cost almost nothing. The page says which windows can be seen (`shell/rest.js`), and `system/src/rest/` does the rest in the bridge, also while no window of System Settings or Cleaner is open.

- **Groups.** Every app has a group of processes of its own (a systemd scope named `uos-app-…`). An app that the bridge starts waits a moment until it is in its group, because the kernel does not move memory that was already used, and what it starts before that would stay in the group of the desktop. systemd answers before it has moved anything, so `scopes.rs` looks where the processes are. Apps from Flathub bring a group, and Android is one group. Whatever started in another way is moved when its window appears.
- **Steps.** The app in front gets three times the usual share of the processor and the disk. One that is hidden for ten seconds gets less. After three minutes (45 seconds with Strong, or when less than a quarter of the memory is free) it is stopped with `cgroup.freeze`, and `memory.reclaim` moves a part of its memory into zram, more when the computer is short of memory. The saver never ends an app.
- **Who stays awake.** `checks.rs` looks just before: sound, camera, microphone and recordings (PipeWire), a connection to another computer, work of the processor or the disk in the last minute, a printer that prints, a program in a terminal, and processes of others in the same group. Then there are apps for messages, mail, alarms and copies, the app that something was copied in, a window that asks something or says that it is not saved, and the exceptions of the user. A sound that belongs to nobody we know keeps everybody awake.
- **Waking.** The pointer over an icon of the dock or a card of the overview, the switcher, a click, a file, a message on D-Bus and a second start all wake an app. The compositor also tells the bridge which window has the keys, before the page knows. Every ten minutes a sleeping app is awake for one second, so what waits for it does not pile up, and it is looked at again.
- **Full memory.** When apps only wait for memory for 15 seconds, or swap is full too, `systemd-oomd` closes the one that takes most of it. It looks only at the groups of apps, never at the desktop. `full.rs` hears of it, and a notice names the app. The browser that shows the desktop puts itself among the apps, so the bridge moves it out again, to `session.slice` (`rest/full.rs`). A mark at its group would not be enough: `systemd-oomd` ignores the mark of a user when swap is full.
- **Before it is full.** The kernel tells the bridge when programs wait for memory again and again (`/proc/pressure/memory`), so nothing runs until then. When little memory or swap is left as well, a notice names the biggest app, at most every five minutes (`warn` in `rest/full.rs`).
- **The memory of the desktop.** The groups of the page, the compositor and the bridge have `MemoryLow`, 13 % of the memory together. While apps take all of it, the kernel looks for more among the apps first. It is no limit, and what the desktop does not use is free for apps. Every group above needs it too, which is why there are files for `user.slice`, `user-.slice`, `user@.service`, `session-.scope` and `session.slice`.
- **Windows of an app that does not listen.** The compositor writes to each app what happens to its windows. The library of Wayland keeps 4096 bytes for an app that does not read, and then cuts the line: the app runs on without a window. That is some hundred moves of the pointer. The session loads `system/patience/patience.c` into labwc, which makes it 1 MB, as Mutter and KWin do. `system/patience/test.sh` counts the moves with and without it, and fails when labwc does it by itself one day.
- **Windows of the shell under an app.** The page is one surface, so it is in front of all apps or behind all of them. A window of the shell that an app came in front of stays under it all the same (`under` in `shell/real-windows.js`): when the page comes to the front for another window, the picture of the apps behind it shows that window where it was, and the page does not draw it (`sunk`). A press on it there, its icon in the Dock or the switcher bring it up. When the last window in front of the apps goes, the apps come back themselves (`returnLow`).
- **Windows of apps that move.** The page can only show a picture of an app while it is in front of all apps, and coming there takes a quarter of a second. So the compositor moves the windows of apps itself: open, close, into the Dock and out of it. labwc 0.8 moves nothing, and the session loads `system/motion/motion.c` into it, as it does with `patience.c`. That listens to four things that labwc tells wlroots: a window is shown or hidden, it gets its name for the Dock, it is put away or taken out, and it comes to the front. What moves is a copy of the parts of the window in the scene of wlroots, with the pictures that the window had last, so an app that is gone already still closes. labwc knows nothing of it. The page writes the place of each icon of the Dock through the bridge (`windows.spots`, a file in the folder of the session), with a first line that says whether anything may move, so "Reduce motion" holds here too. The library reads the parts of a window as wlroots 0.18 lays them out, so it does nothing with another wlroots, and it sets `UNIVERSAL_OS_MOTION` only when it works: the script that starts the page passes that on as `motion=compositor`, and only then the page leaves these movements alone (`compositorMoves` in `core/system.js`). While the page is in front, for a menu or the Dock, it still moves a picture, because then the window is behind it. The shell's own window, windows without a name and the helpers never move. The safe start loads none of it. `system/motion/test.sh` opens, puts away, takes out and closes windows in labwc without a screen, also in a hurry, and fails when labwc stops calling one of the four.
- **An app without a window.** When a click brings no window within twelve seconds and the app ran before the click, a notice offers to quit it and to open it again (`shell/no-window.js`).
- **An app that does not quit.** An app that hangs reads the wish to close only when it goes on. When a window is still there eight seconds after Quit, and the app opened no window to ask something, a notice offers to show it or to force it to quit (`shell/stays-open.js`).
- **How much is packed.** zram may take as much as the computer has memory, up to 8 GB, counted before the packing. On a computer with 8 GB, 3.7 GB of apps lay there in 1.2 GB. With half the size it was full while there was still much to pack, and `systemd-oomd` closed apps for it.
- **What the system leaves free.** Because of large pages, the kernel keeps 66 MB of a computer with 2 GB for itself, and it counts more than that as not available. It keeps 16 MB here (`90-universal-os.conf`). Large pages stay on: without them the desktop would need 13 MB less, but packing files took about 10 % longer. The browser that draws the desktop starts no second page process in advance, and its part for sound only when something plays or the Camera is open. Together this took the desktop from about 550 MB to about 450 MB in the same trial, 25 MB of them for the trial itself (`little_memory` in `image/test-desktop.py`).
- **Safety.** A bridge that starts wakes everything first. When the desktop ends for any reason, systemd runs `wake-apps`, and also before a user is logged out. Before the computer sleeps, restarts or turns off, all apps are awake.
- **Other people.** Each bridge only touches the apps of its own user. While somebody else has the screen, all windows count as hidden, and the same rules decide.

The desktop, the compositor, sound and the portals are in other groups, which are never touched. `image/test-saver.py` measures all of this in a virtual computer.

### Monitor

`system/src/monitor.rs` reads the values for the monitor in the menu bar. One thread keeps a few files of `/proc` and `/sys` open, reads them again every 1, 2 or 5 seconds and sends one event, `monitor`, with everything that was asked for. There is no thread while the monitor is off, and it sleeps while the displays are off or the screen is locked. `monitor.sources` says what the computer can tell. The use of the graphics comes from its driver, and where the driver does not tell it, System Settings shows the reason instead of a switch. The page (`shell/src/shell/monitor.js`) remembers the last five minutes for the graphs. It asks for the list of programs only while the panel is open.

### Archives

`system/src/archives/` opens, extracts and makes archives. It has no code of its own for the formats: 7-Zip and bsdtar from Debian do the work, `look.rs` finds the kind by the first bytes of the file, and each of the two gets the formats that it is better at.

- **The room.** `room.rs` runs every tool with bubblewrap: no network, no rights, no other files than the archive (which can only be read) and the folder for the result. The tools never get a password as an argument, because every program can read those.
- **Taking out.** `out.rs` lets the tool write into a hidden folder next to the target. Links that lead out of it, devices and rights that nobody should get are removed there. Only then do the items move to their place, under a free name. A stopped job leaves nothing.
- **Names.** Old ZIP files do not say how their names are written. `names.rs` guesses from the letters and the languages of the user, and the window has a menu to choose another way.
- **Making.** `make.rs` writes next to the target under a hidden name, and the archive gets its name when it is complete. 7-Zip may use a quarter of the memory.
- **RAR.** Everybody may open RAR files, but only the program of their makers can make them, and its licence does not let us put it into the image. `rar.rs` gets it from Debian when the user asks for it, for this user alone. apt checks the signature. It is a trial of 40 days, and then it needs a key that the user buys.

Long work sends the event `archive` with a percentage, and `archives.stop` ends it. Archives are opened by `archives:open` with a path, also from other apps, through `universal-os-archives.desktop`.

### Helpers with more rights

The desktop, the bridge and all apps run as the user, without any way to become root. Six small programs do what needs root. systemd starts each one when the bridge opens its socket. Only people with an account on this computer may ask, and what changes the computer for everybody needs an account that manages it. The one for Android answers only the first account.

| Program                  | Where                | What it does                                                                                                                          |
| ------------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `universal-os-installer` | Only the live system | Lists the disks and installs                                                                                                          |
| `universal-os-keeper`    | Only installed       | Accounts, passwords, the recovery key and limits, locks the screen, updates, goes back, installs drivers, looks after the old Windows |
| `universal-os-android`   | Both                 | Sets up Android, starts, stops and removes it, and installs its apps                                                                  |
| `universal-os-doors`     | Both                 | Opens named doors of the firewall for two minutes, for linked devices                                                                 |
| `universal-os-shares`    | Both                 | Connects shared folders of other computers, always below its own folder in `/run`                                                     |
| `universal-os-warden`    | Both                 | Firewall, name, private DNS, energy, printers, shared folders, erasing and writing disks, optional parts                              |

A request is one line of JSON, and news and the answer come back as lines. The bridge only passes them on, and the helper checks everything again. A password goes only through these sockets and through the input of other programs. It is never in a command, a file on a disk or a log.

### What belongs to the whole computer

`universal-os-warden` changes what System Settings offers for the computer and not for the user. The page asks with `computer.ask`, and `computer.state` tells everything that was chosen. The choices are in `/var/lib/universal-os`, so an older version of the system that is started again has its own.

- **What it takes.** Each request has fixed words and checked values, never a command or a path of the system. What opens this computer to others, or erases a disk inside it, needs the password, and the page asks for it when the answer is `password`.
- **Optional parts** (`extras.rs`). Printing, drivers for older printers and scanners, shared folders, the remote terminal, the shared screen, mobile internet and the scanner for bad files come from Debian when somebody turns them on. What may come is a fixed list. The work goes on in a service of its own when the desktop ends, and it waits for updates and drivers.
- **Firewall** (`firewall.rs`). No one from the internet can connect. Ports that were opened are only open for devices in the same network. The rules are loaded before the network starts.
- **Shared folders** (`shares.rs`). Samba lets one user in, with a password of its own, and never without one.
- **Shared printers** (`printers.rs`). CUPS runs all the time and is open to the own network only while they are shared. Its pages for changing something stay closed for others.
- **Disks** (`sticks.rs`). Whatever is mounted, unlocked or part of a group of disks counts as in use and is refused. An image that was written is read again and compared.
- **Schedule for turning on and off** (`wake.rs`). The clock on the board knows only one moment, so the next one is set at every start and shutdown.

### Networks

`system/src/network/` works through NetworkManager. `links.rs` tells what a connection is made of and changes it, `join.rs` joins networks that hide or ask for a user name, `vpn.rs` takes the files of WireGuard and OpenVPN, `check.rs` finds why there is no internet, one step after the other, and `speed.rs` measures. Passwords go through a pipe and never into a command. Nothing of it runs before somebody opens a page of Settings. `proxy.rs` writes the proxy for Brave, apps from Flathub, this program and the updates.

### Printing and scanning

`printing/` makes a PDF of everything that is printed. Brave draws it without scripts and without a network, so our apps can print and save a PDF also when printing was never added. The bridge asks it over a private pipe (`drawing.rs`): its own switch `--print-to-pdf` never ends in Brave. CUPS then takes the PDF. `scanning/` speaks eSCL with scanners of the last ten years, and uses SANE for older ones. `dnssd.rs` asks the devices in the network what they offer, only while a list of them is open.

### Storage

`storage.rs` adds up what takes the room, by the folders and the kinds of files. `storage.twins` compares larger files by size, then by their beginning, then completely, and deletes nothing. `disk_tools.rs` tells which disks there are and how healthy they are. `storage.tidy` deletes for good what is in the Trash longer than the user chose, and only in the home folder.

### What starts by itself

`startup.rs` reads what apps from Flathub ask for in `~/.config/autostart`. The own list of the user is a preference (`startApps`), so Windows, Android and web apps can be in it too. Apps start once for each time that somebody signs in, and not again when only the desktop started anew.

### Permissions of apps

`app_rights.rs` reads and changes them where each kind of app keeps them: overrides of Flatpak and the list of the portals, the profile of a web app, and `rights.json` in the space of a Windows program. `uses.rs` hears from the kernel when a camera or a microphone is opened, and tells the page who uses it.

### Files of apps

- System Settings › Privacy has a page Files and a page Photos. Each app reaches all files, some folders, or only what is opened with it. Nothing changes until a person chooses something else.
- For apps from Flathub this is a list of places in their overrides (`app_files/flatpak.rs`). The page says when such an app may start programs outside of its space, because the limit does not hold then.
- Programs from Debian, AppImages and others have no sandbox. Without a limit they start as in every Linux. With one, `app_files/mod.rs` puts a copy of their entry into `~/.local/share/applications`, which starts them through `universal-os-bridge --within`. All that starts apps looks there first: the dock, files, links and `gio`. The program also gets a D-Bus service file and a command for the terminal that lead there, and what it starts by itself at login goes the same way. Typing the whole path of a program goes past all of this.
- `app_files/within.rs` makes a room with bubblewrap: the system can be read, and the home folder is an empty one of its own, with its old settings and the chosen folders in their places. It has its own processes. Of D-Bus it gets only the portals and messages, through `xdg-dbus-proxy`, so it cannot ask systemd to start something outside and cannot read saved passwords. The compositor gives it a door for limited programs, without the clipboard in secret, pictures of the screen and pressing keys.
- A file that is opened with such a program by hand goes through the portal for documents, as with Flathub. So the program gets this one file, and can save it.
- Windows programs, web apps and Android see only their own space and what they are given. Their pages say so and have no switch.

### Security

`safety.rs` tells whether Secure Boot is on, makes the fingerprint of a file, reads where a download came from, and looks through files with ClamAV when somebody asks. `remote.rs` starts wayvnc as the user, with keys and a password in `~/.local/share/universal-os/remote`. The warden opens its door in the firewall, and a sign stays in the menu bar as long as it runs.

`publisher/` says who made a downloaded program. For `.exe` and `.msi` the signature has to fit the file, and its certificate has to lead to one that Debian trusts, for signing programs, at the time of its stamp. Only then the page tells a name as a fact. Certificates that were taken back are not looked up, because that would tell somebody which program was opened. Debian has only the roots that are for web pages too. The ones of Microsoft, which also stand for many small makers, and the newer one of Sectigo are missing, so programs under them say "cannot check by whom". Android apps and AppImages carry a certificate or a key that their maker made alone. The signature shows whether the file was changed, and the page says that nobody has checked the name. All of it is read by own code with limits, except the signature of an AppImage, which `gpgv` checks.

`programs.rs` starts AppImages. The first time, the page asks and says from which site the file came, when, and who made it. The bridge starts only a file that somebody agreed to, which it knows by its SHA-256, so a changed file is asked about again. A child who may not install apps cannot start one, and a limit for its files counts here too. Scripts open in the editor.

A package for Debian (`.deb`) can change the whole system while it is installed, so it needs the password of somebody who manages the computer. `packages.rs` reads what the file says about itself, and the page shows that with its origin. The keeper (`packages.rs` there) makes a copy with the rights of the person who asks, and goes on only when its SHA-256 is the one that the page has shown. Then apt installs it with the parts that it requires from Debian, and may remove nothing for it. `/var/lib/universal-os/packages.json` lists what came in this way and what came along, and only that can be removed again. Nothing looks for new versions of these packages: a newer file takes the place of the older one. Some packages add a server of their maker to apt. Its key would count for every server, and a server that is away would stop the updates of the system, so the keeper deletes those files. The makers in `browsers.rs` are known with their keys, so their packages come from their servers and get updates. Steam needs parts of 32 bits that the system does not have, so the page offers the one from Flathub.

### Installing

1. The disk is chosen by a name that stays the same, its size, and a mark of its partition table. All three are checked again right before the first change. If anything differs, nothing is written.
2. The plan is worked out first, as plain data in `plan.rs`, with tests. Only `install.rs` starts programs that write.
3. The files come from the compressed system on the medium. Then the copy gets its own user, name, keys and start menu.
4. The networks that were joined in the live system are copied too, with their passwords and only readable for root (`networks.rs`). Hotspots and networks of programs are left out.
5. When the new system can start, updates and free drivers come into it, if there is a network and the user wants them (`updates.rs`). The installer may not use the network, because it has read the password. So a unit of its own enters the new system and starts the keeper there (`keeper --first`), which does the same update as later: the same servers, keys and pins, a snapshot before it, and a first start that is a trial. A network that breaks off or a press on Skip ends the download, and the timer of the installed system tries it again. When the power goes, the version without the updates starts.

| Partition | Size     | What                                                                |
| --------- | -------- | ------------------------------------------------------------------- |
| 1         | 1 MB     | Start with a BIOS                                                   |
| 2         | 512 MB   | EFI, start with UEFI. Next to Windows, its own one is used          |
| 3         | 1 GB     | `/boot`, ext4, not encrypted                                        |
| 4         | the rest | LUKS2 with Argon2id, in it btrfs with `@`, `@home` and `@snapshots` |

`/boot` is open, so GRUB never needs the password, and it can be asked with the picture of the start. One guess of the password needs 256 MB of memory. That is little enough for a computer with 1 GB.

The menu of the start is made by `/etc/grub.d/09_universal-os` alone, and the scripts of Debian beside it are turned off (`setup.d/2035-start-menu`). It also adds `intel_iommu=igfx_off` on a computer with the graphics of Sandy Bridge, which are known to freeze behind an IOMMU. With Secure Boot GRUB takes only programs and fonts that Debian signed, but any picture. So `scripts/start-menu.mjs` draws the names of the first page as pictures, and the second page uses the font of GRUB.

#### In the place of Windows

The partition of Windows becomes smaller, and Universal OS goes into the room behind it. All other partitions keep their place and content, also on a disk with an old kind of table and four main partitions. Nothing of Windows is deleted except its page and sleep files. The steps are in an order that leaves a computer that starts:

1. **Keep the way back** (`undo.rs`). Both ends of the disk, with the partition table, are saved on the partition of Windows and later in the new system too.
2. **Make room** (`careful.rs`). The programs for NTFS work on a disk that the installer itself holds out to them. What they write into free places goes to the real partition, and everything else waits. At the end a note about these changes is written, and then the changes. When the power goes in between, the installer finishes them at its next start.
3. **Install on a disk that is put together** (`stage.rs`): its two ends with the new table are in memory, and the middle is the real disk. So the real table stays as it was all the time.
4. **Take over** (`swap.rs`). The new table is written with the first sector last. Before that one write Windows starts, and after it Universal OS.

The installer refuses, with the reason: BitLocker, a Windows that sleeps or wants to check its drive, extended partitions, dynamic disks, and too little room. `moving.rs` lists the files and programs that the person can keep, or reads the list of the program for Windows. What nobody decided about is kept.

Before the last button, the page shows how much space is required and available, and what takes the most of it (`Load` in `moving.rs`, `Room` in `replace.rs`). What does not fit never starts. The program for Windows and the program that moves the files count in the same way:

- **Required** = 12 GB for the system + (every kept file on the drive of Windows, each once among the kept files + every part of a kept program + `data/`, `files/`, `signin/` and `locked/` of the package) + 2 percent, and at least 16 GB. A part is counted either from the package or from its drive, never from both. Files of a part that are kept files on the drive of Windows too do not count again, because the second one is a clone on btrfs. Without its data, only the program itself counts.
- Parts on another drive that stays in the computer do not count, unless they are in the package. The drive stays as it is, and they are copied when there is room, at the latest after Windows was removed. The page names their size (`later`). Parts on a drive that can be pulled out count, because it can be gone later. When the partition is not found, the page names the program and the drive. They can be fetched later, and do not stop the installation.
- **Available** = the partition of Windows − what its files need when the page and sleep files are gone − 2 GB that stay free for Windows.

The new system knows the old Windows from `/var/lib/universal-os/windows/`. `windows.rs` in the keeper shows its files for reading only, goes back to it, or erases it after the last yes. Windows can only go after a comparison of the content of every kept file without a problem, and after a last look right before it. The keeper looks for the files itself (`kept.rs`) and does not rely on the program that moved them. What cannot be read, what only Windows can open, and links whose target is unknown keep Windows too, until the person decides about them. The window for this is `apps/old-windows.js`. Then the room joins the file system of the system. On an encrypted disk it gets a lock of its own, whose key lies behind the password of the disk (`joined.rs`), and the start image opens it. When no Windows is left on any disk (`has_windows.rs` looks into the partitions), the clock of the board runs in UTC from then on.

#### Whether the computer fits

Before the questions about the disk, the installer says whether the computer fits (`fit.rs`, also in System Settings). What counts is a table, `system/data/fit.json`: of each part, the first rule that is true. `migration/windows/Check-Computer.cmd` is the same for Windows, one file that carries a copy of the table (`scripts/fit-check.mjs` puts it there). Both are tested with the same made-up computers, `system/data/fit-cases.json`.

### Password and lock

- The password of the user is also the one of the disk. A change adds the new one to the disk, sets it for the user, and only then removes the old one.
- The older versions of the system in the start menu get the new password too. None of them opens with the old one.
- An encrypted disk also has a recovery key in a slot of its own (`recovery_key.rs`, `luks.rs`). A mark in the header of the disk says which slot it is, and since when. Its slot is quick to check, because nobody can guess 128 random bits.
- `/etc/crypttab` names `usr/lib/universal-os/unlock`, which asks at the start. It takes the key with or without dashes and capitals, and passes a password on as it was typed.
- With the key, the keeper sets a new password for the disk, the user and the older versions, also on a locked screen. Wrong keys count like wrong passwords.
- Something new always opens the disk before something old stops. After a change, only the new password and the recovery key are left, also if somebody had added another password by hand.
- After three wrong passwords there is a wait, up to a minute.
- With an encrypted disk the desktop opens right after the start, because the password was just typed. Without encryption it starts locked.
- The compositor does the locking (`ext-session-lock-v1`). A small program, `universal-os-lock`, asks for it and draws the clock and the field on every display. Meanwhile the compositor shows no other window and gives keys to none. It goes on hiding everything when the program dies, and the bridge starts it again (`lock.rs`).
- The program knows nothing about right and wrong. It sends the password to the keeper. The typed password is in memory that is never written to a disk, and it is wiped. The keeper alone removes `/run/universal-os/locked`, and as long as that file is there, the screen stays locked, also after a restart of the desktop.
- It does without a library for windows or text, so it starts quickly and needs little memory. The page wrote its picture before, a small blurred copy of the wallpaper or a sharp one that was chosen for the lock (`shell/lock-picture.js`), and also the words in another language and the way the date is written (`lock-words.js`); without them it speaks English.
- While the screen is locked, only the keys for sound, brightness and power work. The bridge lets questions about files and apps wait. Before the computer sleeps, it waits a moment until the lock is on the displays.
- A PIN of 4 to 12 digits can stand in for the password, but only here (`universal-os-keeper/pin.rs`). A try is counted before it is compared. After five wrong ones the PIN does not count until the password was right. "Forgot PIN?" below the field asks for the password and then for a new PIN, twice, or opens the screen and leaves that for later. The lock keeps the password for this in the same memory as what is typed, for two minutes at most.

### Folders with a password

- [gocryptfs](https://nuetzlich.net/gocryptfs/) encrypts them (`system/src/vault/`). It works file by file, so a crash touches only the file that was being written, and no size has to be chosen before.
- The encrypted files lie in the folder itself, in `.locked`. When it is opened, the plain files are mounted over the same folder, so it keeps its path for every app. A closed folder looks empty, and nothing can be written into it.
- The desktop may not start programs of root, and mounting needs one. So the systemd of the user starts it. The password goes through a pipe.
- Setting a password makes an encrypted copy, closes it, reads it back and compares it with the originals. Then both folders change places in one step of the kernel, and only then the originals are deleted. After a power cut, `convert.rs` sees from the folders how far it came. When it is not sure, both stay and the user is told.
- A folder closes with the screen, before sleep, after some time without use, or by hand. One in which an app still has files open stays open, and the user is told, because closing it could lose something.
- Files that are thrown away in an open folder go into a Trash inside of it, and the text editor keeps unsaved text there too. The lists of recent items and the small pictures forget a folder when it is locked. What was deleted before stays on an SSD, and in older versions of the system, until it is overwritten. Only an encrypted disk hides that.
- What was kept before a lock stays readable: earlier versions of the home folder in `/home/.versions`, and backups. The page says so when there are versions, and offers to delete them all. Later ones hold only the encrypted files, because the open folder is a mount of its own. A backup does too: it reads such a version or, where there is none, a view of the home folders without what is mounted in them (`run-homes.mount`). While a folder is being encrypted, its plain files lie next to it in `.universal-os-lock-*`, which a backup can leave out: the folder itself is always whole.
- A folder also opens without Universal OS. `.locked` has a file that says how.
- Hiding a folder sets the mark `user.universal-os.hidden` on it. That tidies up, and protects nothing.

### Apps and notes with a password

- One password is for all apps (`system/src/app_lock.rs`). It opens a random secret, so a new password changes one small file. The file is kept twice.
- The bridge refuses to start a locked app, whoever asks. The page then shows the question. Apps of the shell show it in their window, and the window of a real app that opened in another way is put away until the password was right.
- For an app from Flathub, the folder with its data can be a locked folder too. It is open only while the app runs. For all other apps the password is only a question: whoever has the disk can read their files.
- A locked note is encrypted in the page before it is saved (`data/note-lock.js`). Each note carries the sealed key that its password opens, so no reset and no older version can part them. What was saved before the lock can stay in the store of the browser for a while. An empty note can be locked first, and then only its first line is ever saved as plain text.

### Saved passwords

- Apps find a place for passwords under the name `org.freedesktop.secrets` (`system/src/secrets/service.rs`). The bridge answers there itself, so no further program runs. It has one collection, and everything in it is one closed file, `~/.local/share/universal-os/secrets/items.json`.
- The key of this file is with the keeper (`universal-os-keeper/secrets.rs`), closed with the password of the account. The keeper opens it when the password is typed on the locked screen, so nobody is asked twice. On an encrypted disk, and on a computer that starts without a question, no password is typed then. There the key also lies in a file that only root can read.
- A new password closes the key anew. The home folder has a copy of the closed key, so a backup is complete. On another computer the password from before opens it, and System Settings › Passwords asks for that once.
- While the key is not there, apps hear that the store does not answer. They never get a new empty one in its place, and a damaged file is never written over.
- The key of Brave is given only to the program in `/opt/brave.com/`. Every other secret can be read by every program of the same person that may use the bus, as with other stores of this kind.
- System Settings › Passwords gets only names (`system/src/passwords.rs`). The logins of Brave are read from its own files with a small reader for SQLite, and never written there, except to change their key once. A password is shown after the password or the PIN of the account, which then counts for two minutes or until the screen is locked. A copied one stays out of the history of the clipboard.

### Moving from Windows

The app "Bring Your Things" (`shell/src/apps/things.js`, bridge `system/src/moving/`) takes what was chosen in the installer, or a folder "Universal OS Move", which "Move to Universal OS" made in Windows, and puts everything in place. It opens by itself once, on the first desktop that finds such a folder on any mounted disk, and is in System Settings after that.

- **Without a package** the installer makes the same list itself (`universal-os-installer/programs.rs`). It reads the registry of the Windows on the disk out of its files with a small reader (`system/src/hive.rs`), which never writes and takes every number in them only for a claim. The programs are matched with `migration/app-map.json`, as in Windows. Many programs do not name their folder in the list of Windows. Then their picture, their uninstaller, and the notes of the installer of Windows (MSI) show it (`program_folder.rs`), and a folder without a file that can be started comes along like data. Each part says where it lies on the old partition, and the bridge takes it from there, without caches and without the files that Windows has locked for one computer (`system/src/left_out.rs`).
- **The package** is only read. Each path in it has to stay inside of it, links are refused, and each file is compared with its sha256 while it is copied.
- **Nothing is overwritten.** What is there already gets "before-move" in its name. A file is written beside its place first and then renamed, so a power cut leaves a whole file or none. The state of each program is in `~/.local/share/universal-os/move/state.json`, and the work goes on after a new start of the desktop.
- **Programs**: a table in `work.rs` says which Linux version takes the place of which program. Those from the Store come from Flathub. Chrome, Edge, Claude, Claude Code, Antigravity and TeamViewer come from the servers of their makers, through the keeper (`browsers.rs` there), which only uses a key with the number that is written in it. Git, GitHub CLI, Node.js and Docker come from Debian in the same way. Later updates come with those of the system. Any other program gets a Windows space of its own, with its folders and its part of the registry.
- **States are true.** `ready` means that everything was compared, and that nobody has to look at it. Where only a person can see whether it works, the state is `ask` until that person says so.
- **Sign-ins** come from a file `.uosmove`, which the extension for moving wrote and closed with a password. The bridge opens it in memory, starts the chosen browser without a window, gives it the cookies through a pipe, and asks it afterwards which ones it kept. Nothing of the content is written to a disk or a log. The person can delete the file when everything was looked at.
- **Profiles**: each profile of the old browser gets one of its own here, with its name, so that two accounts of one site stay apart. Which one it is stands in `state.json`, and a newer package of the same computer uses the same ones. What sites have saved goes only into a profile that has nothing of that yet. Passwords go through the page of the browser for them. An entry that is there already stays as it is, and after a new start of the browser they are counted.
- **Protected items** (`locked.rs`) are files that open an account, such as keys and the sign-in of GitHub CLI. They are closed with the password from Windows, and so are their names. The checksum of a whole file is compared before a byte of it is opened. A file goes straight to its place with rights only for its owner. Tokens and passwords stay in memory. Until the password is given, the window says that they are missing.
- **The installer** can leave answers in `/var/lib/universal-os/windows/move.json`. They count instead of those in the folder from Windows, and without such a folder they are the only list. Before anything begins, the keeper opens the Windows drive for reading.
- **Between browsers** bookmarks and history go through the interfaces of the browsers, after the password or the PIN of the account. Sign-ins only leave a browser through the extension, and passwords only through the export of the browser itself. Chrome and Edge let no other program put anything into their usual profile. For them the bridge lays a small extension with the closed file into the folder "Sign-Ins to Add" (`hand.rs`, `put/`), and the person adds it to the browser. Its page asks for the password, opens the file in memory, adds everything, asks the browser which cookies it kept, and removes itself. The folder goes away after that. The bridge cannot look into that browser, so it only repeats what the person said.
- **Files that stayed on the Windows drive** are copied, compared and written down in `kept.json` and `kept.sha256` in the same folder. `complete` in it is true only when nothing is left that nobody has decided about, and it is taken back as soon as a new round begins. A program that waits, a part of it that was not found, sign-ins that were not opened, a file that Windows could not copy, and the folders of programs that were not chosen are all in that list, until they are in place or the person says that they may go. `programs` says the state of each program, and `known` names what does not come along and needs no answer: what the person left out, what can be downloaded again, and what Windows locked for one computer. When the person reports that something is missing, `complete` is false again. The helper that erases the old partition reads this, and nothing in the bridge can erase it.
- **Which entry decides**: the longest path that has an entry. A folder inside of a kept one can have another place or stay behind, and then the folder around it does not bring it. Two entries with the same new place get two places, the same ones in every round, and `to` in `kept.json` names them.
- **Two computers, one home folder**: the notes in `move` are about one Windows. The package of another one gets notes of its own, and the first ones wait in `move-<serial>` until it is their turn again. The keeper looks in both. While a Windows waits on this computer, its own things come first.
- **Whatever would keep Windows has a line in `left`**, with its own path, so that the person can decide about it. "It cannot be read" is never taken for "it is not there". A link is no loss when it leads to something that has an entry or a line of its own, to another drive, or to nothing; such a link is only named in `known`. Every other link, a file that only Windows can open, a name that is not text, and two names that differ only in capital letters have a line. The keeper has the same rules in `kept.rs` and looks at every file itself before it erases anything. Only the whole drive cannot be given away.
- **A kept folder comes along completely.** When the package is older than the drive, or left something out that can be downloaded again, the rest comes from the drive. A damaged file in the package is replaced from there too, and a damaged part does not stop the others.
- **What is needed twice takes its room once.** A part of a program can lie in a folder that the person keeps. The second copy shares the room of the first one (`shared.rs`, FICLONE of btrfs), whichever comes first. The original decides whether they are the same, and the new file is read again like every other. They stay two files: when one changes, the other does not. Where the disk cannot do this, it is an ordinary copy.
- **What the person changed here stays.** A file that came before and is newer than the original is not copied again.
- **A newer package** also brings the settings of a Windows program that is here already. They are added to the registry of its space, and the registry as it was stays beside it as `user.reg.before-move`. Settings that Wine did not take are in `missing` until they are there.
- **Names that are too long** for the disk here get a short form with a checksum (`long_name.rs`). The window says how many there were.
- **When the disk is full**, nothing half written counts. `state.json` says in `short` how much is missing, the window asks for that much, and the work goes on by itself when there is room.
- **Parts of programs on other drives come last**, after the kept files and everything from the package and the partition of Windows. Removing Windows does not touch those drives, so such a part is never in `left` and does not make `complete` false. Each one is in the list `later` of its program in `state.json`, with its size and the reason, and the window shows it under "Still to Come" until it is here. While it waits for room, nothing half of it stays on the disk, and its program is `waiting` and does not open. It goes on by itself when there is room, at the next start of the desktop, or with "Transfer Now". `later.json` beside it holds what is needed for that, because the package can go away together with Windows. A Windows program with such a part has its space and its settings already, but becomes a program only when all of it is there. When a drive is not there or cannot be read, the window says so, and the part stays on the list.
- **Drives inside the computer**, such as D and E, are open like in Files, see "Disks that are plugged in". The folder from Windows also says which letter each of them had, so they keep the names that the person knows (`old-letters.json`).

### Accounts

- The first account has the desktop that starts with the computer. Everybody else has `universal-os-user@.service`, on a console of their own. The keeper starts it after the right password, shows that console and locks the others (`sessions.rs`). A second open desktop needs about as much memory as the first, so one that nobody has used yet ends at once. When a desktop cannot start, systemd gives up after five times and `universal-os-back@.service` shows the first one again, locked.
- The locked screen shows everybody when there is more than one account. It only passes on the name and the password. While the screen of somebody has to wait after wrong passwords, a button below the field leads to the locked screen of the first account, where everybody can sign in without that wait.
- Accounts are made, changed and removed by `household.rs`. Each request that touches somebody else needs the password of a person who manages the computer, and the lists of names and groups come from fixed words only.
- On an encrypted disk each person can have a slot of their own (`luks.rs`), so nobody has to share a password. A mark in the header says whose slot it is.
- The guest has no password. The home folder of the guest lies in memory (`home-guest.mount`) and is gone with the desktop.
- "Sign in by itself" only leaves out the question at the start. With an encrypted disk its password is asked before that, and Settings says so.

### Limits for children

`family.rs` of the keeper keeps the rules in `/etc/universal-os/family.json`. A timer counts a minute, but only while the desktop of somebody with limits is open. What that person may know lies in `/run`, where the bridge reads it and refuses apps that are not allowed. When the time is over the desktop is locked, and the password of a parent gives half an hour. Rules that cannot be read are not taken for "no rules": then only a parent opens the desktop of a standard account, until the limits are chosen again. Accounts that manage the computer never have any. Rules for sites are a policy of Brave, which systemd puts over an empty file in the desktop of this person alone. Nothing of it leaves the computer.

The own week in Screen Time is counted by the page (`usage.js`) and stays in its storage. It is off until somebody turns it on.

### Accessibility

- `access.rs` keeps the choice in `~/.config/universal-os/access.json`, so it holds from the first moment, also on the locked screen.
- **Zoom** is the magnifier of labwc. **Colors** are turned by the graphics card (`tone.rs`), or by the page where that cannot be.
- **Colored pointers** are copies of the ones in the image, made by the bridge in the size that was chosen (`pointer_look.rs`). **Text and contrast** reach other apps through the settings of GNOME, which most of them ask.
- **The number keys as a mouse** and **clicks by resting** come from a virtual pointer of the bridge (`hand.rs`).
- **Slow keys and bounce keys** (`slow_keys.rs` of the keeper): labwc has neither. A program takes the keys of all keyboards and passes on the ones that count. It runs only while somebody wants it, and when it ends, the kernel gives the keyboards back.
- **Reading aloud** uses eSpeak NG, which `extras.rs` gets from Debian at the first use, for this person alone.
- **The keyboard on the screen** is the program of the locked screen, started with `--keyboard`. It lies above everything, also above the shell, which fills the screen. The bridge tells it what stands on each key of the layouts that were chosen (`screen_keyboard.rs`). On the locked screen it is always in the corner.

### Language, region and time

[Languages](languages.md) says how the interface is translated. `region.rs` writes the formats that were chosen into a locale of this person for other apps, made with sources that come from Debian at the first use. The clock and the time zone belong to the computer, so systemd asks polkit, and only the person at the computer gets a yes.

### Recording the screen

An app cannot see the screen by itself. It asks the portal, which asks `xdg-desktop-portal-wlr`, and that starts `bridge --share-screen`. The bridge lets the page show the question and prints the display that the user chose. Without a yes within a minute, or while the screen is locked, it prints nothing, and nothing is recorded (`system/src/sharing.rs`). Each recording needs a new yes.

The portal answers only programs that have no more rights than itself. Therefore `libexec/universal-os/session` starts the desktop without the right to wake the computer, which Debian would give it.

### Above all windows

Messages, the tools for pictures and the small picture afterwards have to be above the windows of real apps, where the page cannot draw. They are cards. The page draws the words and icons of a card on a canvas (`shell/paper.js`), so Arabic, emoji and icons look like everywhere else, and gives it to the bridge with the places that can be clicked (`shell/cards.js`). A small program, `universal-os-overlay`, puts the card on a surface above all windows (`wlr-layer-shell`) and adds the glass, the shadow, the motion, and swiping away.

- The overlay takes the keyboard only while the user picks a part of the screen, never for a message.
- It draws with the processor, without a library for windows, and only while something moves. The glass is made from one copy of the screen behind the card, so it stands still.
- A still picture of the apps, for example under the Dock, would keep a card that has gone. So the page puts the same copy over it, but only while the same apps are in front and the copy is younger than ten seconds.
- The bridge starts it for the first card. It ends after eight seconds without one, so it needs no memory most of the time (`system/src/overlay.rs`).
- Only the bridge starts it and speaks with it. A click comes back as the number of the card and the name of the place. Which file a card stands for says the bridge, not the page.
- In a browser the page shows the same drawings itself.

### Messages

The bridge is the program that apps tell their messages to (`org.freedesktop.Notifications`, in `system/src/notices.rs` and `bus.rs`). It reads and shortens them, takes the marks for bold and links away, and makes pictures small. The page keeps the messages, decides by the settings what happens with each (`shell/notice-rules.js`), and shows them like its own. So the banners of real apps and of the shell are the same, and all of them stay in Notification Center. An answer of the user goes back to the app that asked.

On a locked screen nothing of a message is shown. If the user wants it, the lock says how many came.

### Pictures and recordings

`shell/capture.js` has the tools, and `system/src/capture.rs` does the work.

- **Pictures**: `grim` copies the screen, and the overlay cuts out the part, rounds the corners of a window and writes the PNG file. While the user picks a part, the screen goes on living below. A window is taken alone: the overlay puts a plain sheet behind it, so its shadow is right on every ground. `wl-copy` puts the finished file on the clipboard. When it is changed in Screenshot and the clipboard still has it, the changed one takes its place.
- **Which window is under the pointer** no protocol says. The overlay presses a button that hardly a mouse has, and `rc.xml` lets this button choose the window, so the compositor finds it.
- **Recordings**: `wf-recorder` writes MP4 with H.264 and AAC, which plays everywhere. A graphics chip does the work if it can. Without one, x264 uses its fastest setting and fewer pictures a second on small processors. Frames where nothing changes are not recorded.
- The microphone and the sound of the computer come together with a link of PipeWire that ends with the recording.
- The menu bar shows a red button with the time for as long as it records. A recording ends as soon as the screen is locked, and none starts on a locked screen.
- The app Screenshot draws on a picture. Its steps can be taken back until it is saved. What the tool for hiding covers is gone from the saved file.

### Where things are kept

Each kind of thing has a folder of its own, as `system/src/save_places.rs` and `shell/data/places.js` list them: screenshots in Pictures › Screenshots, recordings of the screen in Videos › Screen Recordings, what the camera, the microphone and the scanner make, and what a phone sends. A folder is made when the first file comes.

- Settings › Saved Files changes each of them. The choice is a preference of the page, which tells it to the bridge at the start. The bridge writes it to `~/.config/universal-os/places.json` too, because a phone can send something before the page is there. It takes only folders inside the home folder, and a chosen one that is gone does not count.
- `~/.config/user-dirs.dirs` tells real apps where Pictures, Downloads and the others are. The bridge writes it once and then reads it, so a change there counts for both.
- Older versions put screenshots on the desktop. They are counted by their exact names, and moved only when the user says so.
- Downloads can be sorted by kind (`downloads.rs`). It is off at first. While it is on, the kernel tells about new files, and one that is empty or still growing waits.

### Sound Check

`apps/sound-check.js` asks one question at a time, and `data/sound-check.js` knows what can be wrong and in which order. `sound_check.rs` looks at everything at once and changes nothing: the chosen device, its plug, its volume, apps that play to another device, the mode of Bluetooth headphones, and whether PipeWire answers.

- Something is only changed after a click, and each change keeps how it was, so it can be undone until the desktop starts again. A device that was tried and not heard is left again by itself.
- The test of the microphone listens for five seconds without the filters of the browser. The microphone is closed before the recording is played, and also when somebody leaves the page. The recording is only in the memory of the page.

### Camera and microphone

Camera and Voice Recorder are part of the page (`apps/camera.js`, `apps/voice.js`), so nothing starts for them before they are opened. Brave shows the camera and records.

- The page may use the camera and the microphone only while one of the two apps needs them: `takes.allow` asks the bridge, which gives Brave the permission through its pipe, and `takes.close` takes it back. Behind the lock nothing new can be recorded.
- A recording goes to the bridge each second (`takes.rs`) and is written to `~/.local/share/universal-os/takes`. At the end ffmpeg packs it as MP4 or M4A in the folder for its kind. The picture stays as Brave made it, only the sound becomes AAC. What a power cut leaves there is finished when the app opens the next time.
- The camera is off while its window is hidden, minimized or behind the lock. A voice recording goes on, and the menu bar shows it.

### Clock

Alarms, timers, the stopwatch and the cities are preferences, so an update and a reset keep them. `data/alarms.js` works out when something rings, and `shell/alarm-service.js` waits for it, also while the app is closed. Without an alarm or a timer nothing runs.

- `clock.next` tells the bridge the next moment (`waking.rs`). Only when the computer goes to sleep does the bridge ask the keeper to set the alarm of the clock on the board (`/sys/class/rtc/rtc0/wakealarm`), some seconds before. The keeper takes a number of seconds and nothing else. Turning off takes the time back, so an alarm never starts a computer. A system that is not installed has no keeper, and Clock says that an alarm does not wake it.
- While something rings, `clock.ring` turns the displays on and keeps the computer awake, also with a closed lid, for ten minutes at most. The sound comes from the page. A volume below 30% is raised and put back afterwards.
- The locked screen says that an alarm is ringing, but not its name. Escape or a key for the volume silences it: an alarm comes back after nine minutes, a timer does not. Nobody has to be there for ever: an alarm rings three times and is then told in a message.

### Contacts

All people are one file of vCards, `~/.local/share/universal-os/contacts.vcf`, and the version before it stays beside it as `contacts.vcf.before`. The bridge writes the file whole and keeps it private (`contacts.rs`). `data/vcard.js` reads the versions 2.1, 3.0 and 4.0 and writes 3.0. Lines that Contacts does not show are kept, so a card from another address book leaves as it came. `data/contacts.js` reads the file when somebody needs a name first: Contacts, a new letter in Mail, or the calls in Phone. Calendar reads the birthdays from there while it is open (`data/birthdays.js`) and keeps no copy.

### Calculator

`core/formula.js` reads a whole formula with its own small parser, `core/programmer.js` counts with whole numbers of 8 to 64 bits, and `data/units.js` knows the units. None of them uses `eval`. Money is changed with a free public list of rates that is asked at most every six hours, and only while the money page is open. The rates stay in the settings, so the page also works without the internet and says from which day they are.

### Calendar

An event keeps its day as `YYYY-MM-DD` and its time as minutes after midnight, and has only the fields that somebody filled in (`core/events.js`). `core/repeats.js` counts the days of a row, with the rules of RFC 5545. When one event of a row is changed, it becomes an event of its own that knows its row, and the row leaves out that day (`core/series.js`). A version of the system from before this shows both at the right time.

`data/event-files.js` reads and writes iCalendar. Lines that Calendar does not know are kept and written again. Rows from another time zone stay in it, because its summer can begin on another day (`core/event-zones.js`, `data/zone-files.js`).

An invitation is a letter with the event in a second part (iTIP and iMIP, RFC 5546 and 6047). `data/invitations.js` decides who has to hear about a change, and `apps/invitations.js` always asks before it sends. An answer counts only for the person whose address it came from, and an event can only be changed or canceled by its organizer. The address of a sender can be forged, so an event only comes into the calendar, or leaves it, with a click.

### Reminders

`data/reminders.js` holds the rules: what repeats when, what is late, and which day and time a sentence such as "Call Mom tomorrow at 5" means. A reminder keeps its day as `YYYY-MM-DD` and its time as minutes after midnight, so it stays right when the time zone changes. `shell/reminder-service.js` tells about them, also when the app is closed. It has one timer, and only while something is still to be told. Each reminder remembers the moment it was told for, so a restart does not tell it twice.

### Notes

A note stays one text, with few signs much like Markdown, so nothing is locked in a format of its own. `core/note-text.js` turns the text into the page that is written on and back. Notes from before have no `format`: their signs are shown exactly as they were typed, and only the next change writes them in the new way. `apps/note-editor.js` keeps the page itself outside of what the window redraws, so the caret and Undo stay. Folders are a list in the settings, and deleted notes stay for 30 days.

Pictures lie in `~/.local/share/universal-os/notes`, each named after a number made from its bytes (`notes.rs`). They are made at most 1600 pixels large first. The last note that shows a picture takes it along when it is deleted for good.

`data/note-files.js` writes notes as Markdown, HTML and text and reads Markdown, and `apps/note-files.js` asks for the place and reads web pages. A note with pictures, or several notes, become a folder with the pictures beside them. A file that comes in can only bring pictures from its own folder, and nothing is loaded from the internet. A locked note can only be taken out while it is open.

Notes on other devices go through an internet account that is there already, once somebody chose it (`online/notes.rs`): through the folder "Notes" of a mail account, as iPhone, iPad and Mac keep notes there, or through the app Notes of a Nextcloud. The notes themselves stay in the settings. For each note that goes out, `noteLinks` has the name of the one there and what both sides had last, so it is known which side changed. `data/note-sync.js` compares, and `apps/note-sync.js` asks, five seconds after the last change here and when the account brought something. Rules:

- Changes of the server come in line by line. A line that is the same there stays as it is here, and so do pictures, which the server never gets.
- Changed on both sides, the note becomes two. The same happens when a note of the server has something that would be lost, such as a picture.
- A note that was deleted there goes to Recently Deleted. When five or more go at once and none is left, they are sent again, because then the place there is another one.
- A locked note is never sent, and one that is locked later is removed there.

### Sticky notes

They lie in a layer of the desktop, below all windows (`shell/stickies.js`), and are a list in the settings. A note keeps its own place, and on a smaller screen it is only shown where it can still be taken. The window of the app lists all of them.

### Dictionary and Weather

Many words are known without the internet. `lookup.rs` finds them in the files of three packages from Debian: WordNet for English, FreeDict from English to Arabic, which is also read the other way round, and a list of similar Arabic words. It searches the files on the disk and keeps nothing in the memory. **Look Up** in the menu of a word asks only there.

Everything else comes from services on the internet that need no account, through `web.fetch`, and the window names them. The meanings of words come from Wiktionary, the translations from the machine of MyMemory, and the weather from MET Norway. A text is only sent when the user presses Translate, in pieces of at most 450 bytes. Everything that comes back is treated as text and never as a page.

### Fonts

`fonts.rs` lists the fonts by family with `fc-list` and copies a new one to `~/.local/share/fonts`, where all apps look. Only files that say of themselves that they are TrueType or OpenType are taken. A removed font goes to the Trash. The engine of the page sees a new font only after its next start, so the window gets the letters of fonts that the user added from the bridge.

The fonts for languages (`data/language-fonts.js`) are for the page and for all apps. Apps ask fontconfig, so `font_choice.rs` writes a rule to `~/.config/fontconfig/conf.d/91-universal-os-fonts.conf` that puts them first where an app asks for the font of the system, or for one of those that most computers have, such as Arial. Apps from Flathub have settings of their own, so each gets a copy: when the choice changes, when the desktop starts, and before the app starts. Office does not follow the rule for the names in documents, or their lines would break elsewhere. fontconfig cannot use a font for some of its letters only. So the font for English letters comes first, and one that has the letters of other languages too draws those as well. The rule also hides wide and narrow letters of the chosen fonts, because Edge takes the wide ones of a variable font for the usual.

The panel for fonts (`shell/font-panel.js`) knows nothing about the text it changes. An app registers how to read and write its look (`useFontPanel`), and `data/font-look.js` checks every value before it becomes a style. What a font can do is read from its tables GSUB and GPOS. The Terminal offers only fonts whose letters are all equally wide, and its choice goes through `terminal-settings.js` into the file of the Terminal.

A letter with a look of its own (`mail/look.rs`) is sent twice in one: as plain text, and as HTML with the font, similar fonts for whoever does not have it, and nothing that has to be loaded. The same goes for a letter with bold words, lists, links or pictures: `data/letter-text.js` turns the sheet of `apps/mail-sheet.js` into a few elements and into plain text, and `look.rs` makes a part of its own out of each picture. A letter without any of this stays plain text.

### Maps

The map is made of the pictures of openstreetmap.org. A page from the disk may not ask for them itself, so `maps.rs` does: only for a zoom step, a column and a row, never for an address. They stay in `~/.cache/universal-os/maps` for two weeks to two months and never take more than 150 MB. Places come from Nominatim and ways from the servers of FOSSGIS. Both are asked when someone presses Enter or a button, not while typing. `geo:` links and the addresses of contacts open here.

### Tips

`data/tips.js` holds what people want to do, the way here, and the way on Windows and on a Mac, which the search also finds. A tip names a shortcut by its id, so it shows the keys that the user has now. `needs` names a shortcut, a page of Settings, an app or an action, and the tip only appears in a version that has it. A test checks that every button leads somewhere.

### Reports of problems

When the page of the desktop stops by itself, the bridge loads it again, and the programs that are open stay open. If it stops more than three times in one minute, the whole desktop starts again.

When a program of the desktop stops by itself, it leaves one line in `~/.local/state/universal-os/crashes`: which program, when, and where in its code (`crash.rs`, in the bridge, Mail, Phone, the player, the lock and what lies above all windows). It opens that file at its start, so a program that gave up its rights for files can still write there. For the services of the system, systemd writes down how they end. A computer that froze or lost its power has a start in the journal without a shutdown at its end, and the report has the last lines of the kernel. The journal goes to the disk every 20 seconds, so these are there. The keeper reads both for people who manage the computer (`trouble.rs`), and in the live system the bridge reads it itself. `shell/trouble-news.js` asks soon after the start and once an hour, and names each program at most once a day.

`report.rs` writes the report: the version, the model of the computer, and the last lines of that program. `clean.rs` first takes out names of people, computers and networks that this computer knows, then paths, names of files, addresses, everything in quotes, what follows a word such as "password", and long numbers. When in doubt, a word goes. The app `report` shows all of it, the person can change it, and chooses a way: the page for new issues on GitHub with the text in its address, a file, or the clipboard. Nothing is sent without that. A letter becomes a fourth way when `REPORT_MAIL` in `data/report.js` has an address.

### Scanner

The window asks the bridge for `scan.list`, `scan.start` and `scan.stop`, and gets `scan` events while a page comes in. Pages that cannot be saved, for example on a full disk, stay in memory: `scan.save` tries again or takes another folder, `scan.forget` deletes them, and nothing new is scanned before that. `data/scanning.js` turns the numbers of a scanner into words and leaves out what it cannot do. A scan goes to the folder for scans. A bridge that knows nothing of scanners is named as such in the window.

### Photos

Photos shows what is in the Pictures folder. Albums and favorites are lists of paths in the settings, so no picture is copied for them. `core/picture-edit.js` keeps an edit as numbers (light, filter, cut, turn, marks) and `apps/photo-editor.js` draws them on a canvas, so every step can be undone until the picture is saved. `system/src/pictures.rs` writes the file: it keeps the time, the place and the camera that a photo tells about, and before the first change it puts the first version into `~/.local/share/universal-os/originals`, from where "Revert" takes it back. Pictures can be written as JPEG, PNG and WebP, and as a PDF that `core/picture-pdf.js` puts together. A picture of any other kind is saved beside the old one as PNG.

A disk with a folder called `DCIM` shows up in the sidebar as a camera. Importing copies by day into Pictures and Videos, leaves out what is here already, and deletes nothing on the card.

### Music

`songs.rs` lists the songs of the Music folder and asks `ffprobe` what each says about itself, with low priority and for at most a second and a half at a time, so the page can stop when its window closes. The answers are in a cache with the size and time of each file. Everything still works without it, and a broken one is thrown away.

`data/tracks.js` makes albums, artists and genres of that, and names of files and folders fill what is missing. `data/playlists.js` has all that lists do, without the page and the bridge. A list by hand keeps the path of each song with its name, artist, length and size. So a song that moved is found again by the same file name and size, or by the same name, artist and nearly the same length, and only when exactly one song fits. A move in Files is followed at once. A smart list keeps only its rules. A play counts after half of the song or four minutes.

What plays next is the list of mpv itself. The page shows a window of it and asks for changes, so it is right also when the window of Music was closed.

### Drawing

Drawing has one picture with up to eight layers, fewer on a small computer or for a large picture. `core/drawing.js` has everything that needs no page: smooth strokes, filling, shapes along a ruler, and the steps back. `core/drawing-picture.js` keeps the layers on canvases that stay with the processor. A stroke is painted on a sheet of its own first, and only the part of the window that changed is painted again. A step back keeps the squares of 128 dots that changed, packed, and the oldest steps go when all of them need more than 48 MB (on 2 GB), 96 MB or 200 MB.

`system/src/drawing.rs` keeps a drawing that is not saved, with a PNG file for each layer, and only the layers that changed are written again. It is gone when the drawing is saved or thrown away. Files are read and written with `system/src/pictures.rs`, so the first version of a picture is kept here too. A saved file has no layers.

### Words while writing

- `shell/replace.js` hears what is typed in the apps of the desktop, and `replace.rs` does the same for other apps as an input method: the app tells what stands before the cursor and takes text in return. Fields for passwords, addresses and commands are left alone, and nothing that is typed is kept.
- **Correction** (`data/correction.js`, `correct.rs`) changes a word when it ends, and only when it is one small step away from a frequent word: another alef, ه for ة or ى for ي at the end, a doubled letter, two letters in the wrong order, or the key beside the right one. What must not be changed although it is so near (other right words, Egyptian Arabic, names, and mistakes with two possible corrections) was found out beforehand and is in `shell/words`. `scripts/words.py` makes these lists, about 1.1 MB for Arabic and 0.1 MB for English. They are only in the memory while the switch is on.
- Both programs are tested with the same mistakes and right words, in `tests/words`.
- **Spelling** (`shell/spelling.js`, `data/spelling.js`, `spelling.rs`) puts a red line under wrong words where people write sentences. Fields for addresses, code, passwords and commands have none. A text field cannot mark parts of its text, so the same text lies over it, transparent, and only its lines show. Of a long text only the paragraphs that can be seen are copied. It looks a moment after the last key, and asks the bridge only about words it has not judged yet.
- The bridge asks Hunspell with the dictionaries of Debian, adds what `shell/words/*-more.txt` knows (names, new words, the Arabic of every day) and what Correction calls a clear mistake. Hunspell ends two minutes after the last question. The languages are those of the keyboards. Arabic and English are in the image, and Settings gets the others with `extras.rs`.
- Words of one's own are a choice of the desktop. The bridge copies them to the lists of Enchant and Hunspell, and links the dictionaries there, so apps with GTK and Qt know both. Apps from Flathub get their languages from Flatpak. Brave checks web pages with its own dictionary, which knows English and no Arabic, and neither it nor the programs of Office read the own words.

### Displays, pointer and time without use

The bridge speaks a few Wayland protocols of wlroots by itself (`system/src/wayland.rs`), so no other tool has to run for them.

- **Displays** (`displays.rs`, the rules in `displays_plan.rs`): the choice is kept for each set of connected displays in `~/.config/universal-os/displays.json`, and applied before the browser starts. The bridge counts the 15 seconds of a new picture, so it also goes back when nobody can see the question.
- **Brighter, warmer and clearer** (`tone.rs`): one table for red, green and blue that the graphics card applies to everything, through the protocol of Night Light. Brightness above 100%, Night Light, contrast, middle tones, color warmth and the calibration of a color profile all go into this one table, so it costs nothing while it is used. Above 100% the lamp is at its brightest and the table lifts dark and middle tones. Black and white stay where they are, so nothing is cut off. `shell/picture.js` sends the numbers. When Night Light follows the clock, a click in Control Center does not end its times. `nightTurned` keeps until when it is the other way round.
- Graphics that take no table, as in many virtual computers, are asked once at the start. Settings says so then. The desktop and Player get brighter or darker by themselves, and the windows of other apps stay as they are.
- **The first picture** (`curtain.rs`): the window of the browser is gray before it has a page. The bridge holds a surface above everything from its own start until the page says that it is drawn (`page.shown`), at most 30 seconds. It shows the name of the system on black where the start screen had it, with a light that goes along the line. Its pictures have an alpha channel although nothing shines through, because the compositor asks a window that is completely covered for no new pictures. After the start from a medium that is when the installation is open.
- **Picture themes** (`data/picture-themes.js`, `picture_look.rs`): colors, edges and motion for videos only, for the browser only, or for the whole system. For the whole system the table does contrast and warmth, and the desktop, Brave and Player add the stronger colors themselves. Brave gets a small extension in `~/.local/share/universal-os/picture`, which its start script names only while the folder is there. Player reads `theme.json` and hears of changes while it plays. The display keeps its resolution and its refresh rate, and Settings says so.
- **The lamp of monitors** (`ddc.rs`): DDC/CI over the cable, written and read by the bridge. A udev rule gives the person at the computer the wires of the graphics cards, and no others.
- **Text** (`font_look.rs`): four looks are written as a file for fontconfig. Programs read it when they start.
- labwc 0.8 has no way to change how vivid colors are, and none to use the reserve of HDR displays. When it does, `tone.rs` is the place for it. Until then only the desktop, Brave and Player have stronger colors.
- The desktop is one window, so the menu bar and the dock are on the main display only. Apps can use the others. The lock is on all of them.
- **Mouse and touchpad** (`pointer.rs`): the bridge writes numbers and fixed words into its copy of `rc.xml`, and labwc reads it again.
- **Right click**: which side or how many fingers open a menu is `clickMethod` and `leftHanded` of labwc, for the touchpad apart from the mouse. `Ctrl` with a click is a `<mousebind>` that lets the bridge press the right button (`hand.rs`).
- **Time without use** (`idle.rs`): labwc keeps the time and tells the bridge once. Nothing looks again and again. On battery the display turns off in half the time.
- **Power button and lid** (`buttons.rs`): systemd does its usual work. Only for another choice the bridge holds that button back.

### Keyboard and buttons of the mouse

The page keeps the choices and sends all of them at once (`keyboard.set`). The shortcuts are data in `shell/src/data/shortcuts.js`, and a test compares them with the `rc.xml` of the image, which counts until the page has said something else.

- `keyboard.rs` checks every key and name against its own tables (`keys.rs`). Only then it writes `<keybind>` and `<mousebind>` into its copy of `rc.xml`. No text of the page gets into that file. A button that sends keys can press other keys, but never keys that press more. Which app, file or website a shortcut opens stays in the page. The compositor only calls `bridge --key own-1`.
- The choice is also in `~/.config/universal-os/input.json`. The session runs `bridge --prepare` before labwc starts, so the keys are there from the first moment.
- **Changed keys** (`xkb.rs`): a process of its own (`bridge --keymap`) compiles the keymap of the chosen layouts with `libxkbcommon`, so a mistake in there cannot stop the desktop. The bridge changes the symbols of single keys, lets it be compiled once more as a check, and puts it into `~/.config/xkb` as rules with a name of their own. labwc, Xwayland and the lock screen get it from there. A key with an action sends one of the signs F25 to F35, which no keyboard has.
- New keys are on trial for 15 seconds. The bridge counts, so they also go back when nobody can type or see the question.
- **Any number of buttons** (`mouse.rs`): labwc knows eight buttons by name. The others have a number, and the warden listens to them (`buttons.rs` there), only while one of them has work or is looked for. It tells the number of such a button and nothing else: no movement, no key, and nothing while the screen is locked or belongs to somebody else. Many a mouse says that it has sixteen buttons and has three, so a button with a number is only shown once it was pressed.
- The bridge has a virtual keyboard (`virtual_keyboard.rs`). It presses the keys for a button of the mouse, and hears which layout is on. That is what the menu bar shows.
- One layout must have English letters, for passwords and shortcuts. If none has, the bridge adds English.

### Automations

An automation is a list of steps in the settings of the person (`data/automations.js`, with tests and without the page). `automation-run.js` does one step after the other, and `automation-steps.js` says what each does. A step uses the same requests as the button for it, so limits for children, passwords of apps and the rights of an account count here too. No step runs a command. Before anything begins, every step is looked at for what is missing. A step that fails ends the automation, and a message names it.

For pictures, smaller copies are made beside the files. Renamed files can be undone in Files. A later step for files gets what the one before has made.

It can start at a time, after signing in, with one more display, in a Wi-Fi network or when the battery gets low. The page looks at the clock only while an automation has a time, and hears the rest from the bridge. Behind a locked screen it waits for the unlocking, for up to an hour. The same one does not start by itself twice within a minute.

`automation-3` can stand where the id of an app stands: in the Dock, on the desktop and in Control Center (`data/automation-apps.js`).

### Updates

An installed system looks for updates of Debian ten minutes after the start and then four times a day. Before it installs any, it keeps a snapshot of the system. The files of the user are not part of it. The three newest snapshots are in the start menu and in System Settings, where one can become the normal system again. Each keeps its own kernel and start image, because an update can replace them. After going back, updates pause for a week, or until somebody presses Update Now.

- **When** (`when.rs` in the keeper): not on battery below 40%, not over a connection that costs money unless that is allowed, not with too little room, and not during a pause. A person can choose Tonight, Later, or a pause of up to four weeks. The page shows the size, the progress and the history. Nothing restarts automatically.
- **An update that is cut off** (`trial.rs`): while packages are installed, the start menu is set to the version from before. So after a power cut that one starts, becomes the normal one, and the half update is thrown away.
- **The first start** after an update is a trial. If the desktop does not ask the keeper within a few minutes, twice, the version from before comes back by itself and says why.
- **Going back** takes users, networks, printers and the clock along (`carry.rs`). [Where data lives](data.md) has the whole list.
- Everything we make ourselves is the package `universal-os`, and the image is built from it. It comes from our own signed server, which may bring only packages of that name. The keeper asks both servers in one update with one snapshot, and goes on with one if the other fails.
- Our defaults lie in `/usr`. A file of the same name in `/etc` wins and is never touched. Nothing is restarted, so new helpers must understand the page of the version before. See [releasing](releasing.md).
- **What is new** comes from `CHANGELOG.md`, which is in the package. The desktop offers it once after the restart (`shell/update-news.js`).

### The next big version of Debian

When Debian 14 is there, Software Update can bring it (`base.rs` in the keeper). One step at a time, and only after a release of ours has said that it is ready: the field `Universal-OS-Bases` of the package is in the list that our key signs.

1. **Check and download**, while the desktop goes on. The keeper makes settings of apt for the new version in `/home/.next-base`, and the real ones stay. Only the servers of Debian follow. Those of others are left as they are, and the page names them. It asks apt what would happen, and stops when a part of ours would be removed, when there is too little room, or without power from outside. The page names the programs that would go.
2. **The upgrade** runs in a start of its own, without the desktop and without a network (`system-update.target` of systemd, `universal-os-base-offline.service`). The version from before is kept first, and the start menu is set to it until the last file is there. So a power cut leads to the old version, as with every update. The start screen shows how far it is.
3. **The first start** is a trial, as after an update. If no desktop comes, the version from before does.
4. **The way back**: that version stays for 28 days next to the three newest ones, unless the disk gets full. The newest kept version stays in any case.

`image/test-base.py` does all of this in a virtual computer, with Debian testing as the next version: the way there, the way back by hand, a power cut in the middle, and a new version that shows no desktop.

### Copies, and starting again

`docs/data.md` says what is kept where. The parts:

- **Earlier versions**: the keeper takes a read-only snapshot of `@home` once an hour (`past.rs` in the keeper, `universal-os-files.timer`). The bridge reads them as the user, and puts them together with the ones on the backup disk (`system/src/past.rs`).
- **Backup** (`system/src/backup/`): the bridge runs restic as the user, with the lowest priority, so root has nothing to do with the disk. A thread sleeps until one is due, and while no backup is set up it never wakes. The password of the backup goes to restic in its environment, never as an argument. For looking, restic shows the backup as a folder (FUSE), which is closed after ten minutes without use and before the disk is ejected. A disk is known by the number of its file system, and a server by its number in Files. A server is connected for the backup and left again afterwards.
- **Reset**: `reset.rs` in the keeper, at the start and before the desktop.

### Updates of apps

Apps are updated apart from this, by the bridge and as the user (`app_updates.rs`). Once a day it asks Flathub for new versions with the lowest priority for the processor and the disk. It waits for a connection that does not cost money, enough battery and 1.5 GB of free space, and after a failure for three hours. A live system keeps its files in the memory, so nothing is updated there. Like the button in the Store, an update accepts new permissions that an app asks for.

### Drivers

The kernel of Debian holds almost all drivers. What is missing in practice is firmware, a newer kernel, or one of a few drivers that are not free. System Settings › Drivers shows every part and what it needs.

- **Searching** (`hardware.rs`, `drivers.rs`): the bridge reads the parts, their names and their drivers from `/sys`, without another program. Only root may read which firmware the kernel did not find, so `universal-os-hardware.service` writes that down after each start. It also chooses another way to restart on the few computers that would stay black (`repair.rs`).
- **Knowing** (`driver_tables.rs`, `system/data/`): `scripts/driver-tables.mjs` makes two small tables from Debian's own lists. They say which package holds a firmware file, and which package or newer kernel knows a device. Run it again for a new version of Debian. `test-computers.json` holds the parts of 13 computers and what has to be said about them. They were written down from public lists, not recorded.
- **Doing** (`repair.rs` in the keeper): the bridge may only send words such as `nvidia` or `firmware:firmware-realtek`. The keeper looks at the computer itself and does nothing that no part needs. It turns each word into a fixed list of packages. Other places of Debian (`contrib`, `non-free`, backports) are added only when a word needs them, and pinned so that nothing else comes from there.
- **By itself**: together with the updates, so also soon after installing, it brings free firmware and a newer kernel when a part needs them. Drivers that are not free wait for a yes. The desktop says once that there is one.
- **The first start** with a new kernel or graphics driver is a trial. A snapshot is kept before. The start menu counts one try. If the desktop does not ask the keeper within a few minutes, the computer starts the version from before, makes it the normal one again and remembers what did not work. That also works when the kernel does not start at all, after turning the computer off and on.
- **Secure Boot**: drivers that are built on the computer are signed with a key that is made there. Only a person at the keyboard can add it, so Settings shows the steps and a code for it.
- **Firmware of the computer** comes through `fwupd`, which is installed when somebody looks for it. Each device needs its own yes.

`image/test-drivers.sh` installs all of this into a small Debian system with written-down computers. It needs root, btrfs and about 10 GB, and downloads about 1.5 GB. The workflow "Updates keep everything" runs it.

### The Store

The page of the Store has no network. Lists and pages come through `web.fetch` and are read by `stores/`, and everything about this computer comes from the bridge:

- `store.rs` asks Flatpak what an app and its missing parts need, how much room there is, what each app takes and which have a new version. It also keeps the newest [catalogue of u store](uos-store.md) and the [results of the tests](app-tests.md), and installs files of releases.
- `windows_store.rs` runs a small Python program (`windows-catalogue`), which reads the lists of winget and of the Microsoft Store and loads an installer. It is run only with the checksum of the list.
- `apps.rs` watches the folder where Flatpak puts the entries of apps, so an app that is installed or removed in a terminal shows up without a restart.
- Flatpak keeps 500 MB of a disk free, and 200 MB when the system runs from memory. Translations come only for the languages of the user.

### Windows of real apps

Real apps have their own windows, which labwc draws above the page. `shell/real-windows.js` puts them into the dock, the app switcher and the menu bar. The page cannot draw over them, so it comes to the front when a menu, a search or Control Center opens, and shows a picture of the screen behind it. When the menu closes, the apps come back in the same order.

A real app does not share its menus. The rows in the menu bar press the keys that the app knows for them, from a fixed list in `system/src/windows.rs`.

While a window of the shell itself is chosen, all real apps are behind the shell, and a picture of them (`#apps-low`) lies behind its windows in their place. A press on the picture brings them back. An app that opens or is chosen then comes in front of the page alone, and the others stay behind it (`low`). So a window of the shell can lie between two apps. The picture must not show an app that can be moved away from it, nor a window of the shell. So it is made again when that would be so: for less than a fifth of a second the apps that belong in it are in front, and the windows of the shell are hidden. Two windows of the shell with an app between them are the one order that is not possible. The native shell removes this limit.

Files that are dragged out over that picture bring the apps in it to the front, as only a real window can take them. After the drop the window of the shell is in front again (`reachApps`).

An app that fills the screen can have all of it, without the menu bar and the dock (`shell/room.js`). Browsers do from the start, and Settings keeps what was changed (`fillApps`, `fillNever`). What counts is the app that fills the screen, also when a smaller window lies above it, so nothing moves when that one is used. Which apps filled it when they were used last is kept too (`filled`), so the room is there before such an app opens or comes back, and it is not drawn twice.

labwc only shows a window or not, so `shell/real-motion.js` moves the last small picture of an app out of the dock and into it. An app that fills the room moves to its exact place. For a smaller one it is the place that it had when its picture was made (`windows.places`), or the middle when nobody knows.

The compositor draws apps above the page and has no motion of its own, and the page hears of a button of an app only after the window is gone. So the last picture of an app that fills the room waits right under it (`rememberFront`), and what is seen in the first moment is that picture, which then moves or fades. This has limits: the motion is below all other apps that are open, and a window that gets large by its own button is large before the page knows.

Grown icons of the dock are higher than the room that windows leave for it. While the pointer rests on the dock the page is over the apps, with their picture (`dock-grows`), and the icons grow only then.

Show Desktop uses the same way: the page comes to the front without a picture, so nothing happens to the windows behind it, and the second press raises them again in their order. Only windows that the page cannot cover are put away for that time, those of other displays and those that stay above everything. The bridge remembers them and which window had the keys (`windows.desktop`), so they also come back when the page starts again. From a full screen space the way leads to the desktop next to it, and back.

The compositor knows nothing of the row of desktops, so the page keeps which window is on which desktop (`shell/real-spaces.js`), and only brings those of the one on the screen forward. A real app in full screen has a space of its own, whoever asked for it: the app, `⌃⌘F` or its menu. The green button only fills the place between the menu bar and the dock, so both stay there and nothing slides. A new window of another app opens on the desktop then, and a dialog of the same app stays above it.

An app in full screen covers the whole display and gets everything that the pointer does. So the overlay puts a line at the top and at the bottom that is one point high and cannot be seen (`windows.edges`). When the pointer stays there, the page comes to the front with the menu bar and a title bar, or with the dock (`shell/real-full.js`). The same line brings back a dock that hides. While the spaces slide, and in Mission Control, the last picture of the app stands in for it.

`shell/window-pictures.js` makes the small pictures of windows for the app switcher and for the preview over the dock (`shell/dock-peek.js`), and only while one of them is open. A window of the shell is a small copy of its elements. Those of real apps come from the bridge (`system/src/window_pictures.rs`).

labwc 0.8 only copies whole displays, and does not tell where a window is. So two nearly clear windows of the bridge fill the display for a moment, one right behind the window in front and one right above it. The display is copied twice, once while they add a trace of blue and of red, and once without. What got only the red lies between them and is the window. What lies above or behind it got none, or both, and is left out.

- **When.** Shortly after a window came to the front, when nobody touched anything for two seconds, and when the switcher or the preview opens, or the window is minimized. Nothing runs in between. So a window that is behind others shows how it looked when it was in front the last time.
- **How much.** At most 440 × 300 points each, 16 pictures and 3 MB, only in memory. A picture goes with its window.
- **Which not.** The page tells the bridge which windows may have one (`windows.pictured`), and apps with a password are never among them. None is made while the screen is locked or recorded. Private windows of browsers have none. Brave only names them in the title of the first page, so a second window of a browser that opened with any other page has none either. A window that always stays on top has none, and one that is mostly covered by such a window keeps the picture from before.

While a real app has the keys, the page does not hear that `⌥` is let go. The compositor tells every program which of these keys are held, so the bridge follows them and says when the app switcher has to switch.

### Windows programs

`system/src/wine.rs` runs Wine from Flathub with `flatpak run --sandbox`, which takes every right away, and then gives back the network, the screen, the sound and one folder. That folder is the space of the program: `~/.local/share/universal-os/windows/<name>/wine`. The list of its programs and their icons lie next to it, where the program cannot change them.

### Mail

`system/src/mail/` is a second process of the bridge, started as `universal-os-bridge --mail` while there is an account. The two talk in lines of JSON. It keeps one connection per account to wait for new letters (IMAP IDLE, or a look every five minutes) and one for questions. A letter that is opened while that one is busy gets a second one, so it does not wait for lists and searches. The bridge starts it again when it ends, finds the servers for a new address, and carries files between the folder of Mail and those of the user.

- TLS is done by `rustls`, letters are read by `mail-parser` and written by `mail-builder`. The small parts of IMAP and SMTP that Mail needs are our own, with tests against a small mail server inside the tests.
- Letters are not stored on the computer. The list asks for 40 at a time, with the beginning of each text, and large files are fetched only when they are saved.
- To find the servers, only the part of the address after the @ goes to `autoconfig.thunderbird.net` and to the provider itself.
- In the shell, `data/mail-ask.js` asks the bridge, or without it `data/mail-samples.js`. `apps/mail.js` does not know the difference.

How a hostile letter is kept away from the computer, and where the passwords are, is in [SECURITY.md](../SECURITY.md#mail).

### Internet accounts

An account is added once, in System Settings › Internet Accounts, and Mail, Calendar, Contacts and Notes use it, each with a switch. `system/src/online/` does this in the process of Mail, which has the passwords already. The bridge itself only finds servers by their names, opens the browser for signing in, and says when it is time.

- **The file** of the accounts is new (`online/accounts.rs`). The one of Mail stays as it was and says what Mail uses, so an older version of the system still finds its accounts, and what it changes there counts. An account that is only signed in to on a website has no password, so only the new file has it.
- **Finding**: known providers, entries of the domain (SRV, RFC 6764) and `.well-known`. The password goes only to servers that were shown to the person or are in the same domain, only over TLS, and only after the server asked for one.
- **Calendars** (CalDAV) and **address books** (CardDAV) are asked in one look whether something changed. Then only the changes come (RFC 6578), or the marks of all things where a server does not know that way. `online/dav.rs` has the requests, `online/http.rs` a small client over the connections of Mail.
- **Without a network** everything can be read and changed. Each calendar and address book is one file (`online/store.rs`) with the texts as the server has them, and with the changes that wait. Unknown lines stay when something is changed.
- **Conflicts**: a change is only taken when the server still has what was changed here. Otherwise both stay: the one of the server in its place and ours as a new one. What was deleted here and changed there comes back.
- **When**: 25 seconds after the start, then every 15 minutes, every two hours where the internet costs by its use, right after a change from here, and not while the display is off. A wrong password is not tried again by itself.
- **Websites** (`online/oauth.rs`): Google and Microsoft let in only programs that they know. Their numbers go into `online/clients.json`. While it is empty, this way is not offered, Google works for Mail with an app password, and Microsoft does not work. The browser shows the page, and the answer comes back to a door on this computer, with PKCE. Short tokens are only in the memory.
- In the shell, `data/synced.js` makes events out of the files and finds out which ones have to be written after a change, and `data/contacts.js` does the same for people. `data/online-samples.js` answers in the prototype.

### Android apps

Waydroid has a service that runs as root and a part that runs as the user. The bridge (`system/src/android.rs`) runs the second one, opens apps, and stops everything when no window of Android is left. `universal-os-android` does the rest: the download, the settings, starting, waking and stopping Android, `pm install` inside it, copies of the icons, and removing it. Its nine requests carry no names, paths or commands. An app that waits to be installed lies at one fixed place.

- Only root may talk to the service of Waydroid. The helper alone decides what the container gets: the data of Android, which only root may enter (`/home/.universal-os-android`), and the screen and the sound of the user.
- Both parts of Waydroid start through `libexec/universal-os/waydroid`, which changes a few places of the package while it runs. If a new version does not fit, it does not start.
- The service of Waydroid can start only after the helper has prepared a start. The services of LXC never start.
- Windows of Android have the name `waydroid.` and the package. Labels and icons come from apps, so they are cleaned, and links in the data of Android are never followed.
- Android gets its own network. The firewall lets it out, lets nothing in, and lets it ask this computer only for an address and for names.
- Where the desktop is drawn by the processor, Android is too. The helper writes that into the settings before each start.

### The app

`desktop/` shows the built page in a full screen window without a browser around it, so every shortcut reaches the shell. It uses [Electron](https://www.electronjs.org) and exists only to try the prototype on a normal computer. It is not part of the operating system: the native shell replaces it. The page can ask the app to close, to paste, and to search the catalogs of the stores.

### Pictures of apps

`data/app-pictures.js` knows where the picture of an app is. Linux, Windows and Android apps bring theirs along, and a web app has the one of its site. `scripts/web-icons.mjs` looks for those of every site in `stores/web-apps.js` and writes `stores/web-icons.js`; with `--check` it tells which addresses are gone. A site often has only a small sign, and then the picture of the same app by the same maker in the App Store is used. No picture is part of this project.

When a web app is installed, the bridge (`system/src/icons.rs`) fetches its picture, looks at what is in the file and not at its name, and keeps it in `~/.local/share/universal-os/icons`, so it is there without a network too. If the known address is gone, the site itself is asked. The picture leaves with the app. A page cannot read the points of a file, so the bridge also hands over pictures, but only from the folders of apps and only when they are one.

### Wallpapers

Wallpapers are computed in code and drawn once on a canvas. After that they cost the same as any picture.
