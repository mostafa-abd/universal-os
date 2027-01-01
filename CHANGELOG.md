# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.2.10] - 2027-01-01

### Added

- Opening a package for Debian (`.deb`) installs it, after a question that names its origin and asks for the password. Its app is in Apps like all others, and the Store removes it together with the parts that came along. Before, such a file opened as an archive. Packages of Chrome, Edge and others that the system knows come from the server of their developer, and Steam comes from the Store.
- A picture of the screen is on the clipboard at once, and it is saved as before. What is drawn on it or hidden in Screenshot replaces the copy too. Settings › Screenshots turns this off.

### Fixed

- The installer of a Windows program or game has an icon in the Dock also when it unpacks itself first and goes on under another name, as many do.
- A volume that was changed in the sound check can be undone, also when the check is started over at once.
- A window of Files, Notes or another app of the system that lay under an app stays there when another one is opened from the Dock. Before, it came in front of the app together with the new window, so Calculator seemed to open Files.
- The desktop is no longer seen bare for a moment, and the Dock no longer goes and comes back, when a window of the system is opened or chosen while an app fills the screen.
- When the window in front of an app is closed, the app is in front again, and not a window that lay under it. The window is seen until it has faded.
- An app no longer stays a picture that does nothing after the last window in front of it was closed or put away while the pointer was on the Dock or a menu was open.
- The Dock keeps its look while a window goes into it or comes out of it over an app that fills the screen.
- The card of an app that starts is seen also while another app is in front, for a moment and at most until the new window is there. Before, the other app covered it at once.
- The window of an app always moves when it opens, closes, goes into the Dock or comes out of it, and it starts at once. The compositor moves the window itself now. Before, the desktop came in front of the apps with a picture of the window, which took a quarter of a second, and in many cases nothing moved at all: when the app was closed or put away with a key, when other apps lay around it, or when it had no picture yet. The change is there after the computer was started again. The safe start leaves it out.

## [0.2.9] - 2026-12-31

### Added

- Before the memory is full, a message says which app uses most of it, so there is time to save something and to quit an app.
- An app that still runs but has no window any more can be quit and opened again from a message. Before, a click on it did nothing.
- An app that does not quit says so after some seconds, with a button that forces it to. Before, nothing happened when an app did not respond.
- After the computer stopped without being shut down, for example because it froze, a message offers a report with the last lines of the kernel. For that, the log is saved every 20 seconds instead of every five minutes.

### Changed

- Twice as much of the memory of apps can be compressed, so more apps fit before one has to be closed.
- While apps take all the memory, the desktop keeps the part that it needs, so the pointer, the Dock and the menus go on.
- On computers with the graphics of Intel from 2011 (HD Graphics 2000 and 3000), the graphics no longer go through the IOMMU, which is known to freeze some of them. `intel_iommu=` in `/etc/default/grub` decides otherwise.

### Fixed

- A link in a web app such as WhatsApp opens in the browser that System Settings names. Before, it opened in a second window of Brave.
- An app keeps its windows when it does not answer for a while, for example because the memory is full. Before, its connection to the screen could be cut after some hundred moves of the pointer.
- All parts of an app are in its own group from the start, so the resource saver and the guard of the memory see everything that it uses. Before, parts of a large app could be counted as the desktop.
- No old piece of another app, or of another tab, lies over the app in front when the pointer goes to the Dock or a menu opens around the time of a message.

## [0.2.8] - 2026-12-31

### Added

- Mail shows at the top of the list which account is open, and a press there changes to another one or to all of them together.
- An app that is put away, closed or made smaller with its own buttons moves into the Dock or fades out. For – and × of a small window this is a motion near its place, and an app that fills the screen behind it hides it.

### Changed

- The red, yellow and green buttons of Brave, Chrome and Edge stand beside the tabs, without a bar above them. Browsers from before change once. "Use system title bar and borders" in the settings of the browser brings the bar back, and a browser with a theme keeps it.
- The desktop needs less memory: its sounds have no process of their own any more, and the service behind it gives back what it does not use.

### Fixed

- Letters in Mail open at once. Those without a Cc stayed on "Loading…", and a connection that was lost in silence kept the next letter waiting.
- The list of all accounts in Mail has the letters of every account from the start.
- An app that filled the screen when it was used last fills all of it at once, also below the Dock while the pointer rests there. Before, it left the place of the Dock free and was drawn again.
- An app that comes back from the Dock is always in front of the others.
- No menu and no name of an icon opens under a pointer that only rests where a button of an app was.

## [0.2.7] - 2026-12-30

### Added

- An app that is opened from the Dock or put away into it moves there also while other apps are open. When it is put away, this needs an app behind it that fills the screen.

### Fixed

- The desktop no longer flashes when the pointer comes quickly to the menu bar or the Dock, or when one of several apps is opened or put away from the Dock.
- A second press on the icon of an app puts it away also while the Dock is only there for a moment. Before, its picture stayed until the pointer left the Dock.
- The hidden Dock and menu bar come sooner while an app fills the screen.
- A press in an app that fills the screen is no longer taken for a press on the desktop, and opens none of the widgets there.
- A window that no longer fills the screen comes to lie between the menu bar and the Dock, not over them.
- The small pictures of windows, above the Dock and when an app moves into it, have no torn edges.
- The icons of apps from outside the Store are as large as the others.

## [0.2.6] - 2026-12-30

### Fixed

- Edge shows the letters of a font such as SF Pro in their usual width. Before, tabs and addresses had the wide ones.
- Letters in the windows of other apps, such as the tabs of browsers, are as large as those of the desktop.
- The name above an icon of the Dock no longer appears twice while an app is open.
- The number of new messages on an icon of the Dock is no longer too large while the pointer is elsewhere.

### Changed

- The dot below an open app in the Dock is white.

## [0.2.5] - 2026-12-30

### Added

- System Settings › Fonts: the fonts for languages count for all apps, also for browsers and apps from the store. A switch turns this off.
- The keys for sound and brightness show the new level for a moment, above all apps.

### Fixed

- The key that turns the sound off brings it back with the next press.

## [0.2.4] - 2026-12-30

### Added

- While a browser fills the screen, the menu bar and the Dock are hidden. They appear when the pointer touches the edge of the screen. System Settings › Desktop & Dock turns it off for a browser, or on for any other app.
- A press on the icon of an app with several windows shows all of them, and a press on one brings it to the front.

### Fixed

- A window of Universal OS stays in sight when an app opens over it, and the apps behind it stay where they are. Before, all of them came to the front together and covered it.
- Files can be dragged out of Files into an app that lies behind it. Files is in front again afterwards.
- Apps in the Dock keep their places when another one is used.
- umails opens a message without waiting for a list or a search that is still loading. After a break it notices a lost connection in 5 seconds instead of a minute.
- An app that is opened from the Dock no longer makes the other apps disappear. They stay behind it, whether it is a real app or one of Universal OS.
- A part of an old picture of the screen no longer appears at the top while the pointer is on the Dock or a menu is open.
- A Dell Latitude E6520 restarts by itself. Before, it could stay black until the power button was held.
- A window that is called back while it is still on its way into the Dock is there again. Before, it stayed open but could not be seen.

## [0.2.3] - 2026-12-30

### Added

- A press on the icon of the app in front puts its windows away.
- Installed apps come out of the Dock and go back into it with a movement, and a card with the icon shows that one is starting.
- System Settings › Fonts: a font of your own for each language, and one for the Terminal.
- System Settings › App Icons: a folder with pictures gives all apps other icons, by their names. Icon files of a Mac can be used too.

### Fixed

- The u store shows ucode. Every page and search with it stayed empty before.
- ucode is at the front of its category in the u store and among the recommended apps. The search in the Linux store finds it too.
- Real apps stay in sight behind a window of Universal OS that opens, and a press on them brings them back. Before, they disappeared.
- An app leaves the Dock when it is closed, unless it is kept there. Before, every installed app stayed.
- A press on the desktop puts all windows away at once, without a tile for each in the Dock.
- The widgets on the desktop keep their look while windows are open, and only the one that has something new is drawn again.
- A hidden menu bar or Dock slides in and out over an app, and no longer jumps.
- Icons that grow in the Dock, and their names, are in front of an app that is open. Before, it covered their upper part.
- The icons of the Dock are sharp. They were scaled down twice before.
- The buttons of windows are smaller, closer together and in plain colors, in all windows alike. Edge and Chrome from Flathub have the title bar of the system.
- Links open in the browser that was chosen in Settings, also when it comes from the Store. Before, they opened in Brave.
- A Wi-Fi password that begins or ends with a space is accepted.
- The pointer grows only when it is really shaken, not on a short way to and fro or while dragging.
- Files that apps save start in Downloads when the app names no folder.
- The u store looks for new apps when it is opened, and one entry that this version does not know no longer keeps the others away. New apps never need an update of the system.

## [0.2.2] - 2026-12-30

### Added

- A right click anywhere on the menu bar, or between the icons of the Dock, offers to hide the menu bar and the Dock.

### Fixed

- Windows of apps are in front again after unlocking, also when the display had turned off by itself before.
- A hidden Dock comes as soon as the pointer touches the lower edge, stays while the pointer is near it, and no longer appears and disappears by turns. Windows of apps stay in place behind it.
- The note about routers with a list of devices says that the address is the same as in Windows.

## [0.2.1] - 2026-12-30

### Fixed

- The update to 0.2.0 required a processor of 2013 or later. Programs run on every 64-bit processor again, and each version is tried on an old one before it is published.
- If the part of the system that watches an update cannot start itself, the previous version starts automatically.
- Software Update renews itself while it is open, and says when the part that installs updates does not respond.
- Weather can be used again after two quick clicks on the same city in the search results.

## [0.2.0] - 2026-12-29

### Added

- A start-up screen that begins with a U and becomes "Universal OS".
- Any theme color with its own shade, color in windows, sidebar transparency, and a button that puts the original look back.
- A read-only scanner for Windows that shows what can move to Universal OS, and how: programs, their settings, Steam games, and which programs are worth trying as they are.
- For iPhone and Mac apps, the App Store finds the Linux, web, Windows or Android version of the same maker, or a similar app.
- A tool that copies programs from Windows together with their data, and one that puts them in place.
- The Store says how each app runs, and can use your own phone, Mac or copy of Windows for apps that have no other way. Simulated for now.
- The first bootable image, tested in a virtual computer. It uses about 410 MB of memory with the desktop open.
- The start-up screen as a Plymouth theme, which the image shows while it starts.
- In the image, the desktop works with the real computer:
  - The Store installs, opens, updates and removes apps from Flathub, and web apps.
  - Windows of real apps are in the dock, the app switcher and the menu bar.
  - Files, Photos and Music show the user's own files, with copy, move, tags and Trash.
  - A real browser and a real Terminal.
  - Wi-Fi, Bluetooth, sound, brightness, battery, time zone, keyboard layouts, sleep, restart and shut down.
  - Weather for a city the user chooses, from MET Norway.
- Windows programs: `.exe` and `.msi` files open from Files through Wine, each in a space that sees nothing of the user's files.
- Android apps through Waydroid, with Google Play or without it: from the Store, from F-Droid and from `.apk` files. Android is downloaded only when the first app is wanted, and stops with the last one. Tried in a virtual computer with F-Droid, and Google Play opened there.
- A recovery key for encrypted disks. The installer shows it once. It opens the disk when the password is forgotten and sets a new one, and System Settings can replace it. At the start, **Forgot your password?** shows a box for each part of the key.
- Text Editor, for plain text, Markdown, logs and source code: tabs, find and replace, undo, and lines that run from right to left. It asks before it closes unsaved text, notices when another program changed the file, and brings unsaved text back after a crash. Files over 2 MB or in another encoding than UTF-8 are not opened. Not tried on a computer yet.
- Files opens USB sticks, external disks and discs, also encrypted ones. It says when a disk can be pulled out, which program still uses it, and when it was pulled out too early. Each disk has its own Trash. Where that is not possible, Files asks before it deletes for good.
- Activity shows which apps and processes use the processor and the memory, with totals for swap, disk and network, and can quit them. It measures nothing while its window is closed or hidden. Not tried on a computer yet.
- Removing an app takes everything that belongs to it along: its data, settings, rights, start entries, and the parts that no other app needs. Before that, it shows how much room each part takes. The data of a Linux app can stay, and documents in the space of a Windows program move to your Documents unless you choose to delete them.
- Each web app keeps its sign-in and data apart from the Browser and from other web apps, and they leave with the app.
- Cleaner makes room on the disk: temporary files, parts that no app needs, data of apps that are gone, and the Trash. It shows the sizes first, never lists your own files, and says how much really became free. It also shows the open apps that use the most memory, and has one switch for a lighter look.
- An installed system updates its apps once a day by itself. It waits while the connection costs money or the battery is low, and System Settings can turn it off. Not tried on a computer yet.
- Any picture of yours as the wallpaper, from Photos or Files.
- Several files at once in Files and on the desktop: choose them with Ctrl, Shift, a box or Select All, then copy, move, duplicate, tag, delete or put them back together.
- Files can be dragged to folders, the sidebar, the desktop and the Trash. With Ctrl they are copied.
- **umails**, a program for mail with real accounts (IMAP and SMTP), for every provider that offers them and for addresses of your own domain:
  - One inbox for all accounts, conversations, folders and labels, Flagged, Junk and Trash, and Snooze for messages that come back later.
  - Several messages at once, and Undo after moving, deleting and sending.
  - Search by sender, subject, date and files, filters that sort by themselves, blocked senders and automatic replies.
  - Writing with bold words, colors, lists, links and pictures, with signatures, templates and Send Later.
  - Formatted messages are shown in a frame that may do nothing. Not tried with a real provider yet, and Outlook.com does not work.
- A Calendar that keeps your own events, repeats them and announces them.
- Drivers for common Wi-Fi, Bluetooth and sound chips in the image.
- Settings for displays: resolution, refresh rate, size of text, which one is the main one, a second one beside it, with the same picture or off, and Night Light. A change goes back by itself after 15 seconds unless you keep it.
- Settings for the mouse and the touchpad: speed, scrolling, tap to click and swapped buttons.
- The display turns off after a time without use and the screen locks after that. The power button and the lid do what you choose.
- Sound comes out of and goes into the device you choose, with a volume for the input.
- An installer in the image, for a whole disk or for free space next to Windows, with disk encryption. It says what will be erased and asks before it changes anything. Tried on virtual disks: a whole one, and one with the partitions of Windows.
- A start menu that is black like the start-up screen, with Universal OS, Windows and one page for everything else.
- A lock that the compositor itself keeps: no window and no key gets past it, on any display, also when the program that asks for the password dies. Not tried on a computer yet.
- In an installed system: a password that also opens the disk, a screen that is locked with it, and updates that keep the version from before.
- **Messages** has the text messages of your linked phone: read, search, write, and answer from the notification. WhatsApp, Telegram and other services open beside its list, on their own official pages, with the number of new messages and the last line. You choose which ones stay awake. Not tried with a real phone yet.
- Force Quit ends real programs that hang: Linux apps, Windows programs, Android and the browser. `Ctrl` `Shift` `Esc` opens it too.
- The desktop asks before an app records the screen, and the menu bar shows it as long as one does, with a way to stop it.
- Android is started only by the helper of the system, with fixed folders, and its data is separate from the home folder.
- An Android app that is updated from a file opens again, an app opened while Android stops now opens, and a slow app gets two minutes for its first window.
- New versions of Universal OS itself can reach installed systems as a signed package, in the same update as Debian. If one of the two servers fails, the other part still arrives, and System Settings says what is missing. The first signed release is not out yet, and systems installed from earlier images have to be installed again.
- Settings and About show the version that is installed.
- Less glass from the start on computers with two processor cores and no usable graphics card.
- **u store.** One store with a place for each system: chosen apps and our own, Linux apps, Google Play, the Microsoft Store, the App Store and web apps. Search in one or in all, see size, rights and pictures of an app, and find what is installed, what has an update and your favourites.
- Programs from winget and the Microsoft Store install without questions, after their checksum is compared. Google Play is set up in three guided steps. Not tried with a real Google account yet.
- The Store looks at the free space before it loads an app, and explains errors in plain words. Apps are opened in a test every week, and the Store shows the result.
- **Keys and mouse.** Every shortcut can be changed or turned off, and keys of your own open an app, a file, a folder or a website. All keyboard layouts of Linux, with the current one in the menu bar. Single keys and the extra buttons of a mouse can do something else. New keys go back after 15 seconds unless you keep them.
- **Office**: documents, tables, slides and PDF, four programs of our own that open and save the files of Word, Excel and PowerPoint, with Arabic. They ask before saving would lose a part of a file. Documents are tabs in one window, and unsaved work comes back after a crash. LibreOffice, ONLYOFFICE and the web apps of Microsoft and Google are one click away.
- **ucode**, our changed build of the code editor RSCode: Arabic in code as in VS Code, about a third of its memory, and little work for the processor without a graphics card. It takes over settings, keys, snippets and extensions from VS Code and VSCodium. It is in the Store.
- **Pictures and recordings of the screen**, of a window or of an area, with a timer, tools to draw on them, and sound.
- **Messages** of all apps appear at the top centre, with their buttons. Place, size, background, time and sound can be changed, also for one app.
- **Desktop.** Icons stay where you put them, in the size you like. Aliases and app launchers can be anywhere, and any app, file or folder can stay in the dock.
- Default Apps: choose which app opens each kind of file and link. Files that other programs open reach the built-in apps too.
- **Archives.** Files compresses to ZIP, RAR, 7z and tar.gz, with a password and in parts, and the app Archives shows what is inside and takes out single files. RAR files are made with the program of its makers, which is free for 40 days and needs their licence after that.
- **Player** for films and music, with an equalizer, subtitles, playlists, speed, and a small window on top. Control Center shows what plays in any app.
- **Phone** links phones and computers for files, messages, calls, notifications and the clipboard. Files also go over LocalSend, Bluetooth, or a page that any browser opens. This computer can be a hotspot. Not tried with a real phone yet.
- **Drivers** in System Settings shows every part of the computer and its state, finds problems and fixes them. Free firmware comes by itself, and other drivers after a yes. When the first start with a new driver fails, the old one comes back.
- Displays: brightness up to 200%, where everything above 100% is done in the picture, brightness of external monitors, contrast, gamma, warmth, color profiles, and sharpness of text.
- Windows of installed apps are in Mission Control too, as cards with their icon and title.
- A monitor in the menu bar for processor, memory, graphics, network, disk, temperature and power.
- **Files.** Rename with `F2`, a slow click or the menu, also many files at once, apps and disks. Folders, files, disks and apps can have another icon. File work can be undone and done again. New files come from templates. Copies show their progress, can pause, and ask when a name is taken. Get Info shows size, rights, comments and checksums, and can make a file read-only. Pictures can be turned, converted and bound into a PDF from the menu.
- **Private things.** A folder can have a password. Its files and their names are really encrypted, and a recovery key on paper opens it when the password is forgotten. Apps can ask for a password before they open, notes can be locked, and folders and apps can be hidden. A PIN can unlock the screen.
- **Nothing gets lost.** Backup to a USB disk by the hour or the day, also with a password. Earlier versions of files, in the right-click menu and on a page that goes back in time. All settings can be saved in a file. The computer can be reset with or without your files. Not tried with a real USB disk yet.
- **Finding things.** Search looks at names and at the words inside files, with filters and saved searches, and answers units, currencies, settings and actions. Files sorts and groups in every view and remembers it for each folder, has columns, two folders beside each other and a preview. Quick Look shows many more kinds of files, several at once and in full screen. Files connects to Windows shares, SFTP, WebDAV and FTP. Not tried with a real Windows computer yet.
- **New apps:** Camera, Voice Recorder, Clock, Contacts, Sticky Notes, Dictionary, Fonts, Maps, Scanner and Tips.
- **Photos** edits, converts and has albums, and the original can always come back. **Notes** has folders, pictures, checklists and keeps deleted notes for 30 days. **Reminders** has lists, repeats, steps, and understands "tomorrow at 5". **Calculator** is also one for science, programmers, units, money and dates.
- Screenshots, recordings, photos and scans each have a folder of their own, and **Saved Files** in System Settings changes them.
- **Printing and scanning:** print from the built-in apps, save as PDF, see the ink, share a printer. Not tried with a real printer or scanner yet.
- **Network and safety:** VPN, a firewall, private DNS, a check that says why the internet does not work, and a speed test. Folders, the screen and the terminal can be shared with other computers. System Settings shows what every app may do, the menu bar shows when the camera or the microphone is used, and a scanner looks for bad files.
- **Storage and energy:** what takes room, tools for disks, a Trash that empties itself, apps that open at the start, energy modes, a charge limit, and times for starting and turning off. Not tried with a real battery yet.
- **Several people** on one computer, with a picture and a password each, as administrator or with a standard account, and a guest who leaves nothing behind. Screen Time shows how the computer is used, and children can have limits, without the internet.
- **Arabic everywhere,** from right to left, also while installing and on the locked screen. Dates, numbers, measures and the first day of the week follow the region, with a second calendar and world clocks.
- **Easier to see, hear and use:** zoom, a screen reader for the desktop, texts read aloud, color filters, a keyboard on the screen, slow keys, and a click by waiting.
- **Windows side by side.** Windows of all apps go to halves, thirds and other desktops with the usual keys. Desktops can have names.
- **Copy and paste:** a history of what was copied, emoji and symbols, and pasting as plain text. Text, QR codes and colors can be copied from the screen, and things on it measured. Short words become long ones while you type.
- **Calm and look:** several Focus modes with times and exceptions, a volume for each app, a screen saver, wallpapers that change, light and dark by the time of day, and more widgets.
- **Dock and menu bar.** Icons without room are behind an arrow. Rest the pointer on an app to see its windows, and right-click it for its last files and its own actions. The clock shows the month with today's events. Network, battery and sound open as small lists. Notifications of one app are one pile.
- **Airplane mode** turns off Wi-Fi, Bluetooth and mobile internet, and brings back what was on before. The light of the keyboard has a slider and its keys work. Not tried on a real computer yet.
- Night Light at your own times, a picture of its own for the locked screen, and eight more wallpapers for day and night.
- **Resource Saver.** Apps that you do not see sleep, give back a part of their memory, and wake up when you need them. System Settings has the levels and exceptions.
- An app that takes all the memory is closed before the whole computer stands still. A notice says which one it was, and can open it again.
- **Activity** shows the disk, the network and the graphics card for each app, and every core of the processor.
- **Passwords.** All saved passwords are on one page of System Settings, behind your password or PIN. Brave keeps passwords and sign-ins closed with a key of your account.
- **Files and photos of apps.** Choose which folders each app may reach. The page says for which kinds of apps this works.
- Forgot your PIN? Type your password on the locked screen and choose a new one. Pages say what only a person who manages the computer can change.
- Open locked folders are always in the backup, encrypted. Printing, sharing and other added parts keep running after going back a version. The question about files with the same name shows the full names.
- **Files** can have several windows, each with its own tabs, and opens with a start page: folders, favourites, recent files and disks. Select None and Invert Selection are in the Edit menu. Aliases work on USB sticks and other disks, and an ISO or IMG file opens as a disk with a double click.
- One window for opening and saving in the built-in apps, in apps from Flathub, in browsers and in GTK programs, with favourites, recent folders, search and a new folder. The same Share menu is everywhere, also in Quick Look, and it can send to Notes, as a text message through your phone, and to the messengers that you use.
- Drag files, pictures and texts between Files, the desktop and other apps. Not tried on a real computer yet.
- **Calendar**: places, notes, links, several reminders, own calendars, repeats that end, changing one event of a row, .ics files, and invitations by mail.
- **Internet Accounts.** Add an account once and use it in Mail, Calendar and Contacts, also without a network. It works with CalDAV and CardDAV servers. Google is only for Mail for now, with an app password, and Microsoft does not work yet.
- **Notes**: save notes and folders as PDF, Markdown, web page or text, and bring such files in.
- **Drawing**: draw and paint with brushes, shapes, text and layers. A drawing you did not save is back after a crash.
- **Music**: your songs by album, artist and genre, with playlists, smart playlists, favourites and what plays next.
- **Automations**: do several things with one press, or let them start by themselves.
- **Correction.** Wrong Arabic and English words can be put right while you write. It is off at first, under Keyboard › Text Replacements and Correction.
- **Emoji** in 3D, with all of Unicode 18.
- **Mouse and touchpad.** You choose what a right click is. Two fingers sideways, or the side buttons of a mouse, go back and forward. Not tried on a real computer yet.
- One panel for fonts in Notes, Sticky Notes, Text Editor, Mail, the Terminal, Drawing, and for text on pictures. The menu **Services** does something with marked text or files: search, look up, translate, note, mail, speak, count, compress.
- **Installing.** Join a Wi-Fi network while installing, and the new system keeps it. Updates and drivers can come before the first start. A check says whether the computer fits, also as a small tool for Windows.
- **The next Debian.** The system can move to the next big version of Debian by itself when it is ready, and goes back if something fails.
- When the page of the desktop stops by itself, it comes back within seconds, and the programs that are open stay open.
- **Tags.** Files and folders can have several tags, with names and colors of your own. Choose which ones are in the sidebar.
- **Show Desktop** clears the windows of installed apps too, and brings all of them back as they were. The app switcher and the preview over the dock show a picture of each window.
- **Tabs** in Notes, Mail, Photos and the Terminal, which come back after a restart. The Terminal is a new one: each tab has its own shell, and it asks before it closes something that is still running.
- **Notes on your phone**, through a mail account for iPhone, iPad and Mac, or through Nextcloud. This is off until you switch it on, and locked notes never leave the computer. Not tried with a real account yet.
- **Spelling.** Wrong words get a red line in the built-in apps, in the languages of your keyboards. Right-click one for suggestions, or to add it to your own words. The Dictionary explains many words without the internet.
- **Sound Check** finds out why you hear nothing or why others do not hear you, tests your microphone, and can undo what it changed. Not tried with real sound hardware yet.
- Before a downloaded program opens for the first time, you see where it came from, and who made it if its signature says so. AppImages open with a double click, after a question.
- **Replace Windows and keep what you choose.** "Move to Universal OS" runs in Windows and lets you choose the files, the programs, and which of them bring their data and sign-ins. The installer then puts the system behind Windows on the same disk, and "Bring Your Things" fetches what you chose. Windows stays until every file has been compared and you say that it can go. Until then you can go back to it. Tried on virtual disks, not on a real computer yet.
- **Sign-ins between browsers.** An extension takes the sign-ins of a browser profile into an encrypted file, and another browser reads it, in both directions.
- **Reports of problems.** When the desktop had a problem, you can make a report. It is shown whole before you send it, and nothing is sent by itself.
- Software Update has a page of its own: what is new, the history, a pause, and the way back to the version before. Every release has to pass a test that fills a virtual computer like a person would, updates it, cuts its power in the middle, and looks for everything again.
- **Picture themes** for videos, for the browser or for the whole system, and a brightness up to 200%. The refresh rate of each display can be chosen.
- **Every mouse button** can press any keys that you record, or do something in the system.
- **Chrome, Edge, Claude** and other programs of their makers are apps like all others, with the same round window buttons.
- **Installing** has the whole screen, step by step and in your language, and the start asks for the password of an encrypted disk with an eye that shows it.
- **Wi-Fi.** The list of networks is one press away in the menu bar and in Control Center, also for hidden networks. While you enter a network, you see the address of the computer for routers that admit only known devices.
- Choose whether the menu bar, the dock, both or neither stay on the screen.

### Changed

- Brave is the browser, and the engine of the desktop and of web apps. It blocks ads and trackers. Data of the browser before it moves along.
- Apps from Linux, Windows and Android have the same round window buttons, except those that draw their own bar.
- The green button fills the space between the menu bar and the dock. Full screen has its own keys and stands in the View menu.
- A click on the desktop puts all windows into the dock.
- Apps shows every app once, in one panel, and marks what can still be installed. All icons share one style, and web apps show their real one.

### Fixed

- Keys that belong to the browser, such as reload and close, no longer do that to the whole desktop.
- System Settings does not open by itself any more when the desktop starts.
- Cleaner counts and removes what a stopped download leaves behind.
- Apps in full screen can be seen.
- Typing goes on in the right window after a change of the desktop or the window.
- Messages of the built-in apps appear above the windows, and Enter answers a question with the blue button.
- A desktop that is hidden, such as that of another person, does not turn off the displays.
- Programs that do not come from Flathub, such as Tables, are told whether the desktop is light or dark. The portal, which answers such questions, refused them.
- Drawing no longer stops reacting to clicks.
- The marks of Find in the Text Editor are in the right place in an Arabic interface.
- When the language file cannot be read, the desktop stays in English instead of asking for it again and again.

## [0.1.0] - 2026-12-22

The first approved version of the interface. It is still a prototype: there is no bootable image yet.

### Added

- Interactive prototype of the desktop: menu bar, dock, widgets, windows, search, Apps, Control Center, Notification Center, Mission Control, app switcher and lock screen.
- Mission Control that stays smooth without a graphics card, because it draws only what has to move.
- Several desktops that slide, with thumbnails in Mission Control and windows that can be dragged between them.
- Stage Manager, Show Desktop, hot corners, Quick Look, context menus and a Downloads stack.
- Files with icon, list, column and gallery views, renaming, tags, Get Info and a Trash that can put items back.
- A dock that can be rearranged and shows minimized windows, and widgets that can be added and removed.
- Spring motion, a genie effect drawn from the real window, and glass that bends what is behind it.
- An app that shows the prototype in full screen, with startup, restart and shut down.
- Page transitions inside windows, sliding tabs, and a dock that grows smoothly under the pointer.
- Sidebars of frosted wallpaper instead of a live blur, so computers without a graphics card stay smooth.
- Window tiling and full screen that grow and shrink in one movement, and genie and scale effects for minimizing, also straight from full screen.
- Built-in apps: Files, Browser, Messages, Mail, Photos, Calendar, Reminders, Notes, Weather, Music, Calculator, Store, Terminal and System Settings.
- Tabs in Files, Browser and Terminal that can be dragged, with a view of all tabs.
- Complete menus with submenus and check marks, for every app.
- Mac shortcuts on any keyboard, a Keyboard page in System Settings, Hide, Force Quit, and a view of the windows of one app.
- Sideways scrolling on a touchpad moves between desktops.
- App icons drawn again with layers, light edges and squarer corners.
- Light and dark appearance, accent colors, icon styles, and a mode without glass for old computers.
- Source-available license and terms for contributions.
- Single-file build, unit tests and continuous integration.
