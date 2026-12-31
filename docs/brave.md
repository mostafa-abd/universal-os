# Brave

Brave is the only browser engine of the system. The desktop is a page in it, the app Brave is it, and each web app is a window of it. Before, Chromium from Debian did all of this.

## Where it comes from

Debian has no Brave, so the package `brave-browser` comes from the server of its makers, `brave-browser-apt-release.s3.brave.com`.

- **Key**: `image/config/archives/universal-os-brave.key.chroot` holds the three keys of "Brave Linux Release" that sign this server. Their fingerprints were compared with the ones on [brave.com/signing-keys](https://brave.com/signing-keys/) on 24 December 2026:

  ```
  DBF1 A116 C220 B8C7 164F  9823 0686 B784 2003 8257
  47D3 2A74 E9A9 E013 A4B4  926C 68D5 13D3 6A73 CD96
  B2A3 DCA3 50E6 7256 740D  F904 DE4E C67B E4B0 DCA0
  ```

  This file is used only while the image is built. In an installed system the package `brave-keyring` brings the keys, also new ones before the old ones end. They count only for the server of Brave: a file in `/etc/apt/sources.list.d`, turned off, tells that package not to make apt trust them for all servers.

- **Only Brave**: from this server apt takes the packages `brave-browser` and `brave-keyring`, and nothing else (`universal-os-brave.pref.chroot` for the build, `/etc/apt/preferences.d/universal-os.pref` in the system).
- **Updates**: the keeper asks this server in the same update as Debian and our own, with one snapshot for all. If it does not answer, or sends something that is not signed with these keys, the others go on and System Settings says that Brave could not be updated. `/usr/share/universal-os/brave.sources` has the address, because only the keeper updates.

An update of Brave is a download of about 160 MB, and there is one almost every week.

## What we set

Brave itself is not changed. All of this is done with the settings that it offers for this purpose.

- `/etc/brave/policies/recommended/universal-os.json` turns on the Memory Saver: a tab that was not used for some time gives its memory back, and loads again when it is chosen. The user can change it in the settings of Brave.
- `/etc/brave/policies/managed/universal-os.json` turns off what earns money or reports: Rewards, Wallet, VPN, Talk, News, Leo and other AI, the usage statistics, the daily ping and Web Discovery. The user cannot turn these on without changing that file.
- `/usr/share/universal-os/brave-first-settings.json` is what a new profile starts with: the buttons of the window beside the tabs, in the colors of GTK, no welcome page, no sponsored pictures, no guesses while typing an address, and no offers to save addresses. The user can change all of it in the settings of Brave.
- Until version 0.2.7 profiles started with the title bar of the system. `join_bars` in `system/src/engine.rs` changes them once, also those of Chrome and Edge, and leaves the file `Universal OS Bars` in the data folder, so what the person chooses after that stays. A profile with a theme keeps the bar, because the buttons only look like ours in the colors of GTK. Web apps have no tabs and keep it too.
- Passwords: Brave offers to save them, in new accounts from the start. They are closed with a key that lies in the store of the bridge (`org.freedesktop.secrets`, see "Saved passwords" in [architecture.md](architecture.md)), and so are the cookies that keep the user signed in. The store gives this key to no other program. Passwords from before there was a store stay readable for Brave. The bridge closes them with the new key when the desktop starts and Brave is not open: it writes a second file, reads every password in it again, and only then puts it in the place of the old one.
- Sites can stay signed in when Brave closes, if the person turns that on in "Bring Your Things". Then `~/.config/universal-os/stay-signed-in` is there, and the start script and the setting "Continue where you left off" keep the cookies that would end with the window.
- Ads and trackers are blocked as Brave does it from the start, also in web apps. The lists for that arrive in the first minute after the first start, so component updates are allowed. The desktop does not load them.

## What it costs

Measured on 24 December 2026 in a Debian 13 without a screen and without a graphics card, with the page of the desktop, three times each:

|                               | Chromium 156 from Debian | Brave 1.101   |
| ----------------------------- | ------------------------ | ------------- |
| Download with all it needs    | 127 MB                   | 163 MB        |
| On the disk                   | 410 MB                   | 521 MB        |
| Until the page of the desktop | 0.3 to 0.6 s             | 0.3 to 0.6 s  |
| Memory of the desktop         | 395 to 400 MB            | 387 to 390 MB |

The Brave of the user also keeps about 60 MB of lists and parts that it loads itself.

## How it is started

| What    | By                                   | Profile                                                  |
| ------- | ------------------------------------ | -------------------------------------------------------- |
| Desktop | `/usr/libexec/universal-os/shell`    | A data folder of its own, `~/.config/universal-os/shell` |
| Brave   | `/usr/libexec/universal-os/browser`  | `Default` in `~/.config/BraveSoftware/Brave-Browser`     |
| Web app | The same, with the name of a profile | `app-` and the id of the web app, in the same folder     |

Links in other apps open through `/usr/local/share/applications/brave-browser.desktop`, which takes the place of the entry of the package. With the entry of the package, a link could open in the profile of the web app that was used last.

## Links in web apps

A link in a web app that wants a new tab would open a normal window of Brave with the profile of that web app, whatever browser System Settings names. So the start script also loads a small extension from `/usr/share/universal-os/links`. In a web app it takes such a press, and Brave starts the bridge for it ([native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), `/etc/opt/chrome/native-messaging-hosts/org.universal_os.links.json`). The bridge that runs opens the link as any other page: in the chosen browser, or in the profile of the user, and with the rules of a family (`system/src/handover.rs`).

- These stay in the web app: pages of the same address, links without a new tab, downloads, links with `rel="opener"`, and windows that the page opens with `window.open`, because a sign-in answers the page that opened it.
- Windows with tabs are left alone. The extension is there in every window, because all profiles share one Brave.
- If the bridge does not answer, Brave opens the link as before.
- Brave names an extension after the place of its folder, and only this name may start the bridge. `tests/web-app-links.test.js` compares the places that have it. Brave 1.101 looks for that file in the folder of Chrome, `/etc/opt/chrome`, and has none of its own in `/etc`.

`system/src/engine.rs` prepares the folder when the desktop starts. If there is a folder of the Chromium from before and none of Brave, it becomes the folder of Brave, with bookmarks, history and all sign-ins. If both exist, the old one stays where it is.

## The name and the icon

The app is called Brave and has its own icon. The desktop reads the icon from the files of the package (`/opt/brave.com/brave/product_logo_256.png`), so the picture is not a part of this repository.

Brave's code is under the Mozilla Public License 2.0, but its name and its logo are trademarks of Brave Software. Their [terms](https://brave.com/terms-of-use/) do not say whether an operating system may bring Brave. A member of Brave's team [answered that question in their forum](https://community.brave.app/t/can-i-use-brave-for-my-operating-system/327127) in 2022: it may be brought along and be the main browser as long as it is not modified, and whoever does not use their server has to bring updates quickly. So the package is taken as it is, from their server, with their updates, and only the settings above are ours. That is an answer in a forum and not a contract. Before the system is given to many people, it would be good to ask Brave in writing.
