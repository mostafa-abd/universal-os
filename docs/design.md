# Design

The desktop follows familiar conventions: a menu bar at the top, a dock at the bottom, window buttons on the left, and translucent surfaces. All artwork is original. Text uses [Inter](https://rsms.me/inter/), a free font under the SIL Open Font License; its license is in `shell/fonts/OFL.txt`. The Arabic weekdays on the icon of Calendar are outlines of Noto Sans Arabic, under the same license.

## Sizes

| Element             | Size                                   |
| ------------------- | -------------------------------------- |
| Menu bar            | 28 px high, 13 px text                 |
| Window corner       | 18 px                                  |
| Toolbar             | 52 px high                             |
| Sidebar             | 232 px wide, 32 px rows                |
| Window buttons      | 12 px, 20 px apart, plain colors       |
| Dock                | 76 px high, icons 60 px apart          |
| Desktop widget      | 165 px square, 24 px corner, 16 px gap |
| Control Center tile | 63 px high, 13 px gap                  |

## Menus and tabs

Menus are the clearest glass in the system. Rows are 24 px high, a check mark has its own column only in menus that need one, and just a few rows have an icon. A shortcut is written once, on its menu row, and the keyboard looks it up there. So a menu can never show a shortcut that does nothing.

Tabs sit in a sunken track under the toolbar. The light capsule slides to the tab in front, while the page changes at once, because a tab is a place and not a step.

## Icons

Each icon is a lit tile with a thing standing on it. Light comes from above: every thing has a bright rim, a face that gets darker downwards, a side below it, and a soft shadow on the tile. The parts for this are in `art/light.js`, the drawings in `art/app-art.js`, and folders, files, disks and the trash in `art/things.js`. They follow the same style as other systems, but never their drawings.

A drawing has shadows and many shapes, which is too much work for a computer without a graphics card. So `art/bake.js` turns each one into points once, when there is time. Until then the drawing itself is shown.

The picture of an app from outside gets the same tile and the same light. Empty room around it is cut away, so all of them have the same size, and a picture that is a tile already covers ours. An app without a picture shows the first letter of its name, never the sign of its kind.

The list of apps is one panel: the search field, the kinds, the apps, and below a line the stores to get more. Every app is in it once, and only kinds that have apps are offered.

## Glass

Glass is a tint over a blurred background, with a thin bright edge. The **Liquid glass** slider changes the tint. **Reduce glass** replaces every translucent surface with a solid one and removes all blur, which is the right choice without a graphics card. Sidebars use a small blurred copy of the wallpaper instead of a live blur: it looks the same and is never drawn again while something moves.

The dock and the Control Center tiles also bend what is behind their rim, like a thick lens. `art/refraction.js` draws the map for it. Only browsers made from Chromium, such as Brave, can do this to a backdrop. The others show the plain blur.

## Window buttons

Red, yellow and green, round, on the left, in every window. Each kind of app gets them in another way, because the bar of a window is drawn by whoever makes the window:

| Apps                                            | Who draws the bar | Where our look is                                        |
| ----------------------------------------------- | ----------------- | -------------------------------------------------------- |
| Our own                                         | The shell         | `shell/styles/windows.css`                               |
| Web apps, Qt, SDL, Java, most of Electron, Wine | labwc             | `usr/share/themes/Universal-OS*/labwc` in the image      |
| GTK 3 and 4, also from Flathub                  | The app           | `usr/share/universal-os/gtk`, copied by `frames.rs`      |
| Brave, Chrome, Edge, beside their tabs          | The browser       | The same file for GTK, from which they take the buttons  |
| Android                                         | Android           | `image/android-frames`, an overlay over its own drawings |
| Electron that places its own, such as Claude    | The app           | `usr/share/universal-os/signs`, given by `frames.rs`     |

All of them have circles of 14 points with 23 points from one to the next, the same three colors, and gray circles in a window that is not in front. `windows.css` is the original: after a change there, change the others too.

- labwc shows the sign only on the button under the pointer. In our own windows and in GTK 4 all three appear together.
- The style for GTK goes to `~/.config/gtk-3.0/gtk.css` and `gtk-4.0`. A file of the user in its place is never touched. Apps from Flathub are allowed to read these two folders for it.
- The overlay for Android is a small app without code, `frames.apk`. After a change in `image/android-frames`, run `build.sh` there and commit both. It counts only for Android 13, the version that Waydroid brings. With another one, Android keeps its own buttons until the overlay was tried there and has the new number in `AndroidManifest.xml`.
- Electron takes the buttons it places itself from the icon theme. Only programs made with Electron get ours, because elsewhere the same sign closes a tab or a search. They have 37 points from one to the next and a gray ring, and they keep their colors in the back. The dots are lines with round ends, as GTK gives a color of its own to everything that is filled.
- Some apps paint a whole bar of their own. VS Code and Obsidian have a setting for the bar of the system, and `frames.rs` turns it on when they are installed. Telegram and Firefox have one too, but keep it where only they can change it: "Use system window frame" and "Title Bar". Discord has none.

## Color

The theme color is one of eight, or any color made from two sliders, hue and shade. Shades stop before white text on them becomes hard to read. **Color in windows** mixes up to 16% of the theme color into every surface, and **Sidebar transparency** lets more of the wallpaper through. **Original look** puts all of it back.

## Motion

Movement uses springs, described by a duration and a bounce. The values are in `core/motion.js`. They were tuned by eye, not measured on another system.

| Spring     | Duration | Bounce | Used for                               |
| ---------- | -------- | ------ | -------------------------------------- |
| `window`   | 0.34 s   | 0.12   | Opening a window                       |
| `glide`    | 0.42 s   | 0.06   | Tiling, full screen, banners           |
| `overview` | 0.46 s   | 0.04   | Mission Control, Stage Manager         |
| `space`    | 0.50 s   | 0      | Sliding between desktops               |
| `panel`    | 0.36 s   | 0.20   | Menus, dialogs, search                 |
| `bouncy`   | 0.50 s   | 0.34   | Small things that appear, such as tags |

Minimizing pours a picture of the window into the dock in 460 ms. Dock icons grow around the pointer, and the icon under the pointer stays under it. A slide between desktops can be turned around halfway and keeps its speed.

Without a graphics card the processor draws every frame, and its time goes into pixels that lie on top of each other. So in Mission Control the wide shadows, the live glass of the dock and the widgets rest until the windows have arrived, and the thumbnails get their windows after that. On a 2011 laptop without graphics acceleration this gives 60 frames per second with two windows, and about 50 with three large ones.

The start-up screen is black with a U that draws itself, moves aside and becomes "Universal OS" above a thin bar. The words never hold up the start: when the desktop is ready first, they stop. The password of an encrypted disk takes the place of the bar, in the language of the desktop. A line below the field opens a second page with a numbered box for each group of the recovery key. Only the whole key is judged, after Enter. Plymouth knows no mouse, so `universal-os-pointer` tells it where to draw the white arrow and types what a click means. Tab and Enter do the same without a mouse.

**Reduce motion**, in the shell or in the system, turns all of it off.

## Words

Use short, plain sentences. Say what a button does. Never show a rating or a number as real when it is a sample.
