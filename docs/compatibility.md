# Running every app

The aim is one system for apps from Linux, Windows, Android, iPhone and Mac. No single technique can do that, so the Store tries several, one after the other, and picks the first that works for the app and the computer.

> **Status:** this is the plan. In the image, Linux and web apps are installed today, and Windows programs are opened through Wine. Android apps run through Waydroid: in a virtual computer, F-Droid was installed and opened, and Google Play opened and asked for an account. Nobody signed in yet. [Tested apps](app-tests.md) has the results for Linux, web and Windows apps. The rest has not been built.

## The five ways

| Way                              | What happens                                                                               | What it costs                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| 1. **Directly**                  | The app has a Linux version                                                                | Only the app itself                                           |
| 2. **Through a translation**     | Wine and Proton for Windows, Waydroid for Android. Same kernel, no emulator                | A little more memory, only while an app is open               |
| 3. **From a device you own**     | The app runs on your phone or Mac. Its window, mouse and keyboard are on the computer      | A video stream. The device has to be nearby and turned on     |
| 4. **On the web**                | The official web version opens in a window of its own                                      | A browser page                                                |
| 5. **In a real copy of Windows** | A virtual machine starts for one app and stops after it. Optional, never set up by default | At least 4 GB of memory for Windows, 32 GB of disk, a license |

The first four need no emulator and no virtual machine. The fifth is the last resort, for a strong computer and a program that has no other way. The numbers for it come from [WinBoat](https://github.com/winboat-org/winboat), a project that already works this way.

## What this gives each system

| Apps    | First choice             | When that fails                                                       | What stays out of reach                                                   |
| ------- | ------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Linux   | Directly                 |                                                                       |                                                                           |
| Windows | Linux version, then Wine | Web, then a real copy of Windows                                      | Games whose anti-cheat refuses both Wine and virtual machines             |
| Android | Waydroid                 | Your Android phone, which also has Google Play                        | Apps that block screen sharing, such as most banking apps                 |
| iPhone  | Your iPhone, or the web  |                                                                       | Apps without a web version, for people without an iPhone. Protected video |
| Mac     | Linux or Windows version | Your Mac, or [Darling](https://www.darlinghq.org) for the few it runs | Mac-only apps, for people without a Mac                                   |

### Windows programs

Open an `.exe` or `.msi` file in Files. The first time, Universal OS downloads [Wine from Flathub](https://flathub.org/apps/org.winehq.Wine): about 1 GB, or 350 MB when another app already brought the same base. It is not a part of the image.

- **A space for each installer.** A space is a small Windows folder that takes about 400 MB. A program sees its own space, the network, the screen and the sound. It does not see your files or other spaces, and it cannot use the camera.
- **The folder of a program can come along.** When the file lies in a folder of its own, Universal OS offers to copy the files next to it into the space too. Folders like Downloads are never copied.
- **What a program saves stays in its space.** It is deleted together with the program. There is no way yet to open one of your own documents in a Windows program.
- **Installed programs are apps like all others.** They are found through the shortcuts that the installer made. Uninstallers, help and links to websites are left out. A program without an installer is copied into its space.
- **32-bit programs work without extra parts**, because this version of Wine (`stable-26.08`) translates them itself.

The limits today:

- Wine does not run every program. Drivers, some copy protection, and most anti-cheat do not work.
- Programs of the same installer share a space, and only one of them can be open at a time.
- Windows programs use the older X11 screen. Such a program can see the windows and keys of other X11 programs that are open at the same time, but not those of the shell or of Wayland apps.
- The network is always allowed. There is no switch for it yet.

### Android apps today

Everything here was written from the documentation and the source of [Waydroid](https://waydro.id) and is covered by unit tests. It has not run on a computer yet.

Waydroid runs a real Android (LineageOS 20, which is Android 13) in a container on the same kernel. Only the program is in the image, about 11 MB to download and 38 MB on the disk. Android itself is downloaded from the servers of the Waydroid project when you want the first app, in the Store under Google Play or by opening an `.apk` file in Files. You choose the kind:

| Kind             | Download | On the disk | Free space it asks for | Where apps come from                                                  |
| ---------------- | -------- | ----------- | ---------------------- | --------------------------------------------------------------------- |
| Without Google   | 1.0 GB   | 2.4 GB      | 4 GB                   | [F-Droid](https://f-droid.org), a store of free apps, or `.apk` files |
| With Google Play | 1.4 GB   | 3.2 GB      | 5 GB                   | Google Play, with your own account, and all of the above              |

Sizes are of 23 December 2026, for 64-bit computers. Waydroid checks each download with the SHA-256 from its own server.

- **Installed apps are apps like all others**, with their name and icon in the dock, Apps, search and the Store. Each opens in a window of its own.
- **Android runs only while it is needed.** It starts with the first app, which takes a while, and stops a minute after the last window was closed. Messages for an app do not arrive after that. A store inside Android has to stay open until its download is done.
- **Google Play needs one more step.** Google does not know this Android, so you [register it](https://docs.waydro.id/faq/google-play-certification) once with your own account. The Store leads through it: it copies the number and opens the page. In its first minutes Google Play updates itself, and its window closes once for that. We ship no files of Google.
- **F-Droid** is one version whose SHA-256 is written in our source. Anything else is refused. After that it updates itself.
- **An `.apk` is looked at first.** An app that was made only for the processors of phones (ARM) is refused before anything is downloaded.
- **Updates**: Update in the Store gets a newer Android, if there is one. It does not come by itself.

What a computer needs. If something is missing, the Store says what:

- A processor with SSSE3. Without SSE4.2 it gets the 32-bit Android, which runs only 32-bit apps.
- The binder module of the kernel, which Debian has.
- 2 GB of memory at least. The Waydroid project names no number, so under 4 GB the Store warns that it will be slow.
- An installed system in most cases. Without one, everything is kept in memory, which is rarely enough.
- A graphics card is not needed. With Intel and AMD graphics, apps are drawn by it. On all others the processor draws, which is slow and too little for most games.

The limits today:

- Many apps exist only for ARM, and we add no translation for them. Apps that check the device, such as most banking apps, refuse to run.
- Android has files of its own. There is no way yet to open one of your documents in an Android app.
- The container is weaker than a sandbox for Linux apps. [The security policy](../SECURITY.md) says how.

### Android phone

[scrcpy](https://github.com/Genymobile/scrcpy) opens an app from the phone on a [screen of its own](https://sources.debian.org/src/scrcpy/3.3.4-1/doc/virtual_display.md), so the app gets a normal window while the phone stays free. It is open source and part of Debian. The app runs on a certified phone with its own Google Play.

Apps that forbid screenshots, such as most banking apps, [stay black](https://github.com/Genymobile/scrcpy/issues/36) on the computer. For those, the way is the bank's website.

### iPhone

The iPhone sends its screen over AirPlay, and the computer acts as a Bluetooth mouse and keyboard. Nothing is installed on the phone. [Several](https://github.com/jdlorentzen/iPhone_on_Linux) [projects](https://github.com/0x0elliot/phoneuse) do this on Linux today. Apple does not support it, an iOS update can break it, and it shows the whole screen, one app at a time.

### Mac

macOS has screen sharing built in, and a Linux computer can connect to it. Apple's license allows macOS on Apple computers only, so we never run macOS itself.

## A store for each system

Every system has its own store here, with its own icon and from the start. A search in one of them asks its real catalog, the search in the sidebar asks all of them, and an app opens from the dock like any other.

| Store           | What you see                                                                                      | Where apps come from                                                              |
| --------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| u store         | Chosen apps and our own, from [one file](uos-store.md) in this repository                         | Flathub, or a file of a release with its checksum                                 |
| Linux apps      | All of [Flathub](https://flathub.org), with its lists and categories                              | Flathub                                                                           |
| Google Play     | Its public pages in our window, and the real Google Play in the Android space                     | Google, with your own account                                                     |
| Microsoft Store | Its catalog and the list of [winget](https://github.com/microsoft/winget-pkgs), in our own window | The maker's own installer, checked against the checksum in the list, through Wine |
| App Store       | Its catalog for iPhone and Mac, in our own window                                                 | A version of the same app that runs here                                          |
| Web apps        | Official websites                                                                                 | They open in a window of their own                                                |

Before an app is loaded, the Store asks what it needs together with its missing parts, and compares that with the free space. A system that runs from memory has little of it, and says so.

**Microsoft Store.** Microsoft's own store app is a package that only Windows can open, so it does not run in Wine, and a Microsoft account cannot sign in here. Entries with an ordinary installer (their numbers begin with `XP`) and all programs of winget are installed without questions, each in a Wine space of its own. On 24 December 2026, [our tests](app-tests.md) installed and opened 21 of 30 known programs that way. For the others the Store looks for another version of the same app.

### The same app, in a version that runs here

Apps for iPhone and Mac cannot be installed on another system, and nobody has a working way around that. But most of them exist in a version that can. So the App Store here looks for that version, and offers in this order what runs on this computer alone:

1. **Linux version** from Flathub.
2. **Web version**, from a [short list](../stores/web-apps.js) of official sites.
3. **Windows version** through Wine.
4. **Android version.** Makers name their own Android apps in a public file on their site ([Digital Asset Links](https://developers.google.com/digital-asset-links)). The name is then compared with the page in Google Play.
5. **Windows version** in the Windows space.
6. **A similar app**, for the few Apple programs that exist only for Mac, such as Final Cut Pro.

If nothing is found, the user can look in Google Play. The own iPhone or Mac comes last, because it needs that device: the app runs there and only its screen shows here.

A match needs the same name **and** the same maker, because anyone can publish an app with a famous name. When the maker cannot be confirmed, the Store says so.

Measured on 22 December 2026 with the most popular free apps of Apple's charts. "Found" means that a version exists, not that it was tested on Universal OS:

| Chart                           | Apps | Version found |
| ------------------------------- | ---- | ------------- |
| iPhone, United States and Egypt | 166  | 103           |
| Mac, United States              | 98   | 29            |

Most of what is missing for Mac are extensions for Safari and tools for macOS itself.

[`stores/`](../stores/index.js) does this today, with the real catalogs:

```sh
node stores/cli.mjs apple whatsapp       # search one store
node stores/cli.mjs versions telegram    # find iPhone and Mac apps in the other stores
```

A search sends the words and a country code to the store that is asked, and nothing else. Only when someone presses Get on an app, the site of its maker and Google Play are asked about that app. The desktop app uses the same code, and installing is simulated there. In the image, Linux and web apps and Windows programs are really installed, and an Android app is installed by Google Play itself, which the Store opens at the right page. The page of an app asks its store about that app, and the front of a store asks for its lists.

### Before a public release

- **Google Play** cannot come preinstalled without a [license from Google](https://www.android.com/gms/), which makers of certified devices can apply for. Until then the user adds it, through [Waydroid's own steps](https://docs.waydro.id/faq/google-play-certification), and registers the device once.
- **App Store**: Apple allows its [search service](https://performance-partners.apple.com/search-api) and the app icons for promoting its store. Whether our use fits has to be cleared with Apple. That includes the icons of web apps whose own site has none that fills a tile.
- **Microsoft Store**: its catalog service is public but made for winget, so our use needs Microsoft's consent. The [winget list](https://github.com/microsoft/winget-pkgs) has an MIT license and is the way without that question.
- The names and logos belong to their owners. We use the names only to say which catalog is shown, and draw our own icons.

## Bringing installed programs along

A program moves **together with its data**: chats, projects, profiles, saves and settings. [Moving from Windows](migration.md) describes the rest of the journey.

1. **Linux version, with the old data.** The data goes where the new version looks for it, so it opens the way it was left.
2. **The Windows program itself, with its data.** The program, its data and its registry keys keep their folders in a private Wine space. This works for simple programs and fails for some with drivers, services or strict activation.
3. **The whole old Windows.** On a strong computer, the old Windows can start inside the Windows space, with every program, login and file as it was. This is the answer for data that only Windows can open. Windows may ask to be activated again, and hardware drivers and anti-cheat still do not work there.
4. **Games** of Steam are copied and then checked by Steam, so most of a game is not downloaded again.

## What nobody can promise

- An app that is made to refuse other systems will refuse. This is true for some games, and for apps that check the device.
- An iPhone app needs an iPhone, and a Mac-only app needs a Mac.
- Ways 2, 3 and 5 depend on other people's work, and an update can break an app until it is fixed.

So the Store never says that everything works. It says which way it will use, what that needs, and what [our tests](app-tests.md) saw.
