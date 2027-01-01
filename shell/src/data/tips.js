/**
 * "What do you want to do?" for people who come from Windows or a Mac.
 *
 * ask      what somebody wants to do, in their words
 * how      the way here. {key:ID} becomes the keys that the shortcut has now, {Space} a drawn key
 * windows  the way there, also what the search finds
 * mac      the same
 * go       a button that opens the place: [label, action, value]
 * needs    a tip is only shown where this is there: "key:ID", "pane:ID" or "app:ID"
 */
import { findShortcut } from './shortcuts.js';
import { settingsPanes } from './settings-panes.js';
import { systemApps } from './system-apps.js';

export const tipGroups = {
  start: ['First Steps', 'star'],
  files: ['Files & Folders', 'folder'],
  windows: ['Windows & Desktops', 'stage'],
  pictures: ['Pictures & Sound', 'pictures'],
  write: ['Writing & Office', 'compose'],
  apps: ['Apps', 'applications'],
  web: ['Internet & Phone', 'web'],
  safe: ['Care & Safety', 'lock'],
};

const tip = (group, id, ask, how, windows, mac, go, needs = '') => ({
  ...{ group, id, ask, how, windows, mac, go, needs },
});

export const allTips = [
  tip(
    ...['start', 'find', 'Find an app, a setting or a sum'],
    'Press {key:search} and type. The first result opens with {Enter}.',
    'The Windows key, or Windows + S',
    'Spotlight, with ⌘ Space',
    ['Search', 'search', ''],
  ),
  tip(
    ...['start', 'all-apps', 'See all apps'],
    'Press {key:launcher}, or click Apps in the Dock.',
    'The Start menu',
    'Launchpad, or Applications in the Finder',
    ['Show Apps', 'launcher', ''],
  ),
  tip(
    ...['start', 'settings', 'Change a setting'],
    'Open System Settings in the Dock. The field at the top finds a setting by its name.',
    'Settings, or the Control Panel',
    'System Settings',
    ['Open Settings', 'window:open', 'settings'],
  ),
  tip(
    ...['start', 'quick', 'Turn on Wi-Fi, Bluetooth or the dark look quickly'],
    'Click the two switches at the right of the menu bar. This opens Control Center.',
    'Quick settings, with Windows + A',
    'Control Center',
    ['Open Wi-Fi Settings', 'settings:open', 'wifi'],
  ),
  tip(
    ...['start', 'keys', 'Use the keys I know'],
    'Choose Windows style, where Ctrl C copies, or Mac style. Every shortcut can be changed too.',
    'Ctrl C, Ctrl V, Alt Tab',
    '⌘ C, ⌘ V, ⌘ Tab',
    ['Choose the Style', 'settings:open', 'keys'],
  ),
  tip(
    ...['start', 'language', 'Type in another language'],
    'Add a keyboard in Settings. {key:input-next} changes to the next one, and the menu bar shows which one is active.',
    'Windows + Space, or Alt Shift',
    'Input Sources, with the globe key',
    ['Add a Keyboard', 'settings:open', 'input-sources'],
  ),
  tip(
    ...['start', 'dark', 'Use a dark look, or change the color'],
    'Choose light, dark or a color in Settings, under Appearance.',
    'Personalization › Colors',
    'System Settings › Appearance',
    ['Open Appearance', 'settings:open', 'appearance'],
  ),
  tip(
    ...['start', 'wallpaper', 'Change the picture of the desktop'],
    'Click the desktop with the right button and choose Change Wallpaper. A picture in Files can be set from its own menu.',
    'Personalization › Background',
    'System Settings › Wallpaper',
    ['Choose a Wallpaper', 'settings:open', 'wallpaper'],
  ),
  tip(
    ...['start', 'text-size', 'Make everything larger'],
    'Choose another size in Settings, under Displays.',
    'Display › Scale',
    'Displays › Larger Text',
    ['Open Displays', 'settings:open', 'displays'],
  ),
  tip(
    ...['start', 'off', 'Shut down, restart or sleep'],
    'Open the menu with the round icon, on the left of the menu bar.',
    'Start › Power',
    'The Apple menu',
    ['Power Settings', 'settings:open', 'power'],
  ),

  tip(
    ...['files', 'open', 'See my files'],
    'Open Files, the first icon in the Dock. Your folders are on the left.',
    'File Explorer, with Windows + E',
    'The Finder',
    ['Open Files', 'files:go', 'home'],
  ),
  tip(
    ...['files', 'new-folder', 'Make a new folder'],
    'Click an empty area with the right button and choose New Folder. In Files, {key:files-new} does it too.',
    'Right-click › New › Folder, or Ctrl Shift N',
    'New Folder, with ⇧⌘N',
    ['Open Files', 'files:go', 'documents'],
  ),
  tip(
    ...['files', 'rename', 'Give a file or folder another name'],
    'Select it and press {Enter}, or click it with the right button and choose Rename.',
    'F2',
    'Return',
    ['Open Files', 'files:go', 'documents'],
  ),
  tip(
    ...['files', 'look', 'View a file without opening it'],
    'Select it and press {Space}. {Space} again closes it.',
    'The preview pane of File Explorer',
    'Quick Look, with Space',
    ['Open Pictures', 'files:go', 'pictures'],
  ),
  tip(
    ...['files', 'copy', 'Copy or move a file'],
    'Copy it with {key:copy}, go to the other folder and press {key:paste}. Drag it to move it, and hold Ctrl to copy it.',
    'Ctrl C and Ctrl V, or drag it',
    '⌘C and ⌘V, or drag it',
    ['Open Files', 'files:go', 'documents'],
  ),
  tip(
    ...['files', 'back', 'Restore a deleted file'],
    'Open the Trash at the end of the Dock, click the file with the right button and restore it.',
    'The Recycle Bin',
    'The Trash',
    ['Open the Trash', 'files:go', 'trash'],
  ),
  tip(
    ...['files', 'zip', 'Compress files into one, or extract a ZIP'],
    'Click with the right button and choose Compress. A double-click opens a ZIP, RAR or 7z file.',
    'Compress to ZIP file, or WinRAR',
    'Compress',
    ['Open Archives', 'window:open', 'archives'],
  ),
  tip(
    ...['files', 'open-with', 'Choose which app opens a file'],
    'Click the file with the right button and choose Open With. Settings has the choice for every type of file.',
    'Open with, and Default apps',
    'Open With, and Change All in Get Info',
    ['Open Default Apps', 'settings:open', 'defaults'],
  ),
  tip(
    ...['files', 'saved', 'Choose where new screenshots, films and scans are saved'],
    'Each type has a folder of its own. You can change them in Settings, under Saved Files.',
    'The Location tab of a folder',
    'The Options of Screenshot',
    ['Open Saved Files', 'settings:open', 'places'],
  ),
  tip(
    ...['files', 'eject', 'Remove a USB stick'],
    'First click the arrow beside its name in Files, and disconnect it afterwards.',
    'Safely remove hardware',
    'Eject',
    ['Open Files', 'files:go', 'home'],
  ),
  tip(
    ...['files', 'icon', 'Give a folder another icon'],
    'Click it with the right button and choose Change Icon.',
    'Properties › Customize › Change Icon',
    'Paste a picture in Get Info',
    ['Open Files', 'files:go', 'documents'],
    'action:files:icon',
  ),
  tip(
    ...['files', 'network', 'Open a shared folder of another computer'],
    'Open Network in Files, or press {key:files-connect} and type the address.',
    'Network in File Explorer',
    'Connect to Server, with ⌘K',
    ['Open Network', 'files:go', 'network'],
    'key:files-network',
  ),

  tip(
    ...['windows', 'switch', 'Go to another open app'],
    'Hold the first key of {key:next-app} and press the second one until the app is chosen.',
    'Alt Tab',
    '⌘ Tab',
    ['Show All Windows', 'mission-control', ''],
  ),
  tip(
    ...['windows', 'all', 'See all open windows'],
    'Press {key:mission-control}. The desktops are at the top, and the plus button creates a new one.',
    'Task View, with Windows + Tab',
    'Mission Control',
    ['Show All Windows', 'mission-control', ''],
  ),
  tip(
    ...['windows', 'half', 'Place two windows side by side'],
    'Drag a window to the left or right edge of the screen, or rest the pointer on its green button.',
    'Snap, with Windows + an arrow',
    'The green button',
    ['Desktop Settings', 'settings:open', 'dock'],
  ),
  tip(
    ...['windows', 'close', 'Close, hide or enlarge a window'],
    'The red button closes it, the yellow one moves it to the Dock, and the green one fills the screen.',
    'The three buttons at the top right',
    'The three buttons at the top left',
    ['Desktop Settings', 'settings:open', 'dock'],
  ),
  tip(
    ...['windows', 'stuck', 'Close an app that does not respond'],
    'Press {key:force-quit}, choose the app and force it to quit.',
    'Task Manager, with Ctrl Shift Esc',
    'Force Quit, with ⌥⌘ Esc',
    ['Show Open Apps', 'force-quit', ''],
  ),
  tip(
    ...['windows', 'automations', 'Perform several actions with one press'],
    'Open Automations and choose the steps, such as opening two apps, placing them side by side and turning on Focus. Start it from the app, Control Center, the Dock, the desktop, Search or with keys.',
    'Power Automate',
    'Shortcuts',
    ['Open Automations', 'window:open', 'automations'],
  ),
  tip(
    ...['windows', 'desktop', 'See the desktop'],
    'Press {key:show-desktop}. The same keys show the windows again.',
    'Windows + D',
    'F11, or spread your fingers',
    ['Desktop Settings', 'settings:open', 'dock'],
  ),
  tip(
    ...['windows', 'dock', 'Keep an app in the Dock'],
    'Click the app with the right button and choose Keep in Dock, or drag it there.',
    'Pin to taskbar',
    'Options › Keep in Dock',
    ['Dock Settings', 'settings:open', 'dock'],
  ),
  tip(
    ...['windows', 'widgets', 'Show the weather or a calendar on the desktop'],
    'Click the desktop with the right button and choose Edit Widgets.',
    'Widgets',
    'Edit Widgets',
    ['Desktop Settings', 'settings:open', 'dock'],
  ),

  tip(
    ...['pictures', 'shot', 'Take a picture of the screen'],
    'Press {key:picture} for the whole screen, or {key:picture-area} for a part. The picture is saved in Pictures › Screenshots, and you can paste it at once.',
    'Print Screen, or the Snipping Tool',
    '⇧⌘3 and ⇧⌘4',
    ['Open the Tools', 'capture:tools', ''],
  ),
  tip(
    ...['pictures', 'record', 'Record the screen'],
    'Press {key:picture-tools} and choose a recording. A click on the icon in the menu bar ends it.',
    'The Snipping Tool, or the Game Bar',
    '⇧⌘5',
    ['Open the Tools', 'capture:tools', ''],
  ),
  tip(
    ...['pictures', 'camera', 'Take a photo or a film of myself'],
    'Open Camera. A timer of 3 or 10 seconds gives you time to prepare.',
    'Camera',
    'Photo Booth',
    ['Open Camera', 'window:open', 'camera'],
  ),
  tip(
    ...['pictures', 'voice', 'Record my voice'],
    'Open Voice Recorder and press the red button. You can cut the beginning and the end afterwards.',
    'Sound Recorder',
    'Voice Memos',
    ['Open Voice Recorder', 'window:open', 'voice'],
  ),
  tip(
    ...['pictures', 'edit', 'Crop, turn or draw on a photo'],
    'Open the photo and press {key:photos-edit}. The original picture is kept.',
    'Photos or Paint',
    'Photos or Preview',
    ['Open Photos', 'window:open', 'photos'],
  ),
  tip(
    ...['pictures', 'draw', 'Draw and paint'],
    'Open Drawing. Each tool has a letter, such as B for the brush, and the right button uses the second color. A pen for the display draws thin and wide lines by pressure.',
    'Paint',
    'Markup in Preview',
    ['Open Drawing', 'window:open', 'drawing'],
  ),
  tip(
    ...['pictures', 'import', 'Import the photos from a camera or card'],
    'Insert the card and open Photos. The card is on the left, and Import All copies all new pictures. Cameras connected by cable work if they are shown as a disk.',
    'Photos › Import',
    'Photos › Import, or Image Capture',
    ['Open Photos', 'window:open', 'photos'],
  ),
  tip(
    ...['pictures', 'playlists', 'Make a playlist'],
    'Open Music and press the plus beside Playlists. Drag songs into it, also from Files. A smart playlist is filled automatically by rules, such as an artist or a year.',
    'Media Player',
    'Music › New Playlist',
    ['Open Music', 'window:open', 'music'],
  ),
  tip(
    ...['pictures', 'sound', 'Choose the speakers or the microphone'],
    'Click the speaker in the menu bar, or open Sound in Settings.',
    'The speaker in the taskbar',
    'Sound in Control Center',
    ['Open Sound', 'settings:open', 'sound'],
  ),

  tip(
    ...['write', 'word', 'Write a letter, or open a file of Word or Excel'],
    'Open Office. It opens and saves the files of Word, Excel and PowerPoint.',
    'Word, Excel, PowerPoint',
    'Pages, Numbers, Keynote',
    ['Open Office', 'window:open', 'office'],
  ),
  tip(
    ...['write', 'text', 'Write simple text'],
    'Open Text Editor. It asks before it closes something that was not saved.',
    'Notepad',
    'TextEdit',
    ['Open Text Editor', 'window:open', 'editor'],
  ),
  tip(
    ...['write', 'sticky', 'Place a note on the desktop'],
    'Click the desktop with the right button and choose New Sticky Note.',
    'Sticky Notes',
    'Stickies',
    ['Stick a Note', 'stickies:new', ''],
  ),
  tip(
    ...['write', 'note', 'Write down an idea, or a list to tick off'],
    'Open Notes. Lists, pictures and folders are in its toolbar.',
    'OneNote, or Sticky Notes',
    'Notes',
    ['Open Notes', 'window:open', 'notes'],
  ),
  tip(
    ...['write', 'remind', 'Be reminded of something'],
    'Open Reminders and type “Call Mom tomorrow at 5”. The day and the time are recognized.',
    'Microsoft To Do',
    'Reminders',
    ['Open Reminders', 'window:open', 'reminders'],
  ),
  tip(
    ...['write', 'birthday', 'See the birthdays of your friends'],
    'Enter it on the card of the person in Contacts. Calendar shows it each year.',
    'Outlook',
    'Contacts and Calendar',
    ['Open Contacts', 'window:open', 'contacts'],
  ),
  tip(
    ...['write', 'translate', 'Translate something, or look up a word'],
    'Open Dictionary and choose Translate.',
    'Translator',
    'Translate, or Look Up',
    ['Open Dictionary', 'window:open', 'dictionary'],
  ),
  tip(
    ...['write', 'font', 'Add a font'],
    'Open the font file and choose Add Font.',
    'Install in the menu of a font',
    'Font Book',
    ['Open Fonts', 'window:open', 'fonts'],
  ),
  tip(
    ...['write', 'emoji', 'Type an emoji or a special character'],
    'Press {key:insert-emoji}, and click the emoji you want.',
    'Windows + .',
    '⌃⌘ Space',
    ['Show Emoji', 'insert:emoji', ''],
    'key:insert-emoji',
  ),
  tip(
    ...['write', 'copies', 'Paste an item that I copied earlier'],
    'Press {key:insert-copies}, and choose it from the list.',
    'Windows + V',
    'Clipboard in Spotlight',
    ['Show the List', 'insert:copies', ''],
    'key:insert-copies',
  ),

  tip(
    ...['apps', 'get', 'Install a new app'],
    'Open the Store and search. For every app, it shows where it comes from and whether it runs here.',
    'The Microsoft Store, or a website',
    'The App Store',
    ['Open the Store', 'window:open', 'store'],
  ),
  tip(
    ...['apps', 'exe', 'Open a program of Windows'],
    'Open its .exe or .msi file in Files. The first time, the parts for Windows programs are downloaded. Not every program runs.',
    'Double-click the file',
    'A virtual computer',
    ['Open Downloads', 'files:go', 'downloads'],
  ),
  tip(
    ...['apps', 'remove', 'Remove an app'],
    'Find it in Apps, click it with the right button and choose Remove App. You first see what will be removed with it.',
    'Settings › Apps › Uninstall',
    'Drag it to the Trash',
    ['Show Apps', 'launcher', ''],
  ),
  tip(
    ...['apps', 'default', 'Use another browser or mail app'],
    'Choose it in Settings, under Default Apps.',
    'Settings › Default apps',
    'Desktop & Dock › Default web browser',
    ['Open Default Apps', 'settings:open', 'defaults'],
  ),
  tip(
    ...['apps', 'slow', 'See what makes the computer slow'],
    'Open Activity. It shows which apps use the processor and the memory.',
    'Task Manager',
    'Activity Monitor',
    ['Open Activity', 'window:open', 'activity'],
  ),
  tip(
    ...['apps', 'alarm', 'Set an alarm or a timer'],
    'Open Clock. An alarm can wake the computer from sleep, if the computer supports it.',
    'Clock',
    'Clock',
    ['Open Clock', 'window:open', 'clock'],
  ),
  tip(
    ...['apps', 'sum', 'Calculate something, or convert money and lengths'],
    'Type a sum into Search, or open Calculator. Its Convert page has units and money.',
    'Calculator',
    'Calculator, or Spotlight',
    ['Open Calculator', 'window:open', 'calculator'],
  ),

  tip(
    ...['web', 'wifi', 'Connect to Wi-Fi'],
    'Click the Wi-Fi icon in the menu bar and choose your network.',
    'The network icon in the taskbar',
    'The Wi-Fi menu',
    ['Open Wi-Fi', 'settings:open', 'wifi'],
  ),
  tip(
    ...['web', 'bluetooth', 'Connect headphones or a mouse without a cable'],
    'Turn on the pairing mode of the device, and choose it in Settings, under Bluetooth.',
    'Bluetooth & devices',
    'Bluetooth',
    ['Open Bluetooth', 'settings:open', 'bluetooth'],
  ),
  tip(
    ...['web', 'phone', 'Send files between phone and computer'],
    'Open Phone and add your phone. It explains what the phone needs.',
    'Phone Link, or Nearby Sharing',
    'AirDrop',
    ['Open Phone', 'window:open', 'phone'],
  ),
  tip(...['web', 'mail', 'Read my mail'], 'Open umails and add your account.', 'Outlook', 'Mail', [
    'Open umails',
    'window:open',
    'mail',
  ]),
  tip(
    ...['web', 'way', 'Find the way to a place'],
    'Open Maps, search for the place and choose Directions.',
    'A map in the browser',
    'Maps',
    ['Open Maps', 'window:open', 'maps'],
  ),
  tip(
    ...['web', 'print', 'Add a printer'],
    'Settings, under Printers & Scanners, finds printers in the network and those connected by cable.',
    'Bluetooth & devices › Printers & scanners',
    'Printers & Scanners',
    ['Open Printers', 'settings:open', 'printers'],
    'pane:printers',
  ),
  tip(
    ...['web', 'scan', 'Scan a letter or a photo'],
    'Open Scanner. It saves a PDF or a picture in Documents › Scans.',
    'Windows Scan',
    'Image Capture',
    ['Open Scanner', 'window:open', 'scanner'],
    'app:scanner',
  ),

  tip(
    ...['safe', 'lock', 'Lock the screen when I leave'],
    'Press {key:lock}. Your apps stay open.',
    'Windows + L',
    '⌃⌘Q',
    ['Power & Lock', 'settings:open', 'power'],
  ),
  tip(
    ...['safe', 'password', 'Change my password'],
    'Open Users & Password in Settings.',
    'Accounts › Sign-in options',
    'Users & Groups',
    ['Open Users', 'settings:open', 'users'],
  ),
  tip(
    ...['safe', 'space', 'Free space on the disk'],
    'Open Cleaner. It shows what can be removed before it deletes anything.',
    'Storage Sense, or Disk Cleanup',
    'General › Storage',
    ['Open Cleaner', 'window:open', 'cleaner'],
  ),
  tip(
    ...['safe', 'quiet', 'Pause messages for some time'],
    'Turn on Focus in Control Center or in Settings.',
    'Do not disturb',
    'Focus',
    ['Open Focus', 'settings:open', 'focus'],
  ),
  tip(
    ...['safe', 'drivers', 'Find out why a part of the computer does not work'],
    'Open Drivers in Settings. The page shows every part, and what is missing.',
    'Device Manager',
    'System Information',
    ['Open Drivers', 'settings:open', 'drivers'],
  ),
  tip(
    ...['safe', 'backup', 'Keep a copy of my files'],
    'Connect a disk and turn on Backup in Settings.',
    'File History, or Windows Backup',
    'Time Machine',
    ['Open Backup', 'settings:open', 'backup'],
    'pane:backup',
  ),
];

/** Whether the part that a tip is about is in this version. `hasAction` answers for actions. */
export function isThere({ needs }, hasAction = () => false) {
  if (!needs) return true;
  const at = needs.indexOf(':');
  const [kind, id] = [needs.slice(0, at), needs.slice(at + 1)];
  if (kind === 'key') return Boolean(findShortcut(id));
  if (kind === 'pane') return settingsPanes.some((pane) => pane.id === id);
  if (kind === 'app') return Object.hasOwn(systemApps, id);
  return kind === 'action' && hasAction(id);
}

const plain = (text) => text.toLowerCase();

/** Tips with all of the words, those with the words in the question first. */
export function findTips(tips, query) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return tips;
  const rank = ({ ask, how, windows, mac, go, group }) => {
    const all = plain([ask, how, windows, mac, go[0], tipGroups[group][0]].join(' '));
    if (!words.every((word) => all.includes(word))) return 0;
    return words.every((word) => plain(ask).includes(word)) ? 3 : 1;
  };
  return tips
    .map((one) => [rank(one), one])
    .filter(([points]) => points)
    .sort(([a], [b]) => b - a)
    .map(([, one]) => one);
}

/** The text of a tip as [text, keys, text, keys, …]. Every second part is in braces. */
export const partsOfTip = (text) => text.split(/\{([^}]*)\}/);
