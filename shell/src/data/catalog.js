import { glyphs } from '../art/glyphs.js';
import { system } from '../core/system.js';
import { computerMemory } from './computer.js';
import { findLiveApp } from './live-apps.js';
import { isWindowsProgram, windowsId } from './store-ids.js';
import { testOf } from './tested.js';

/**
 * Sample Store catalog. Ratings are placeholders until each app has been tested
 * on real hardware, and Universal OS itself does not show them. `memory` is the smallest computer, in GB, the app suits.
 * `way` says how it runs, when that is not the usual way of its source.
 */
export const catalog = [
  {
    id: 'play',
    name: 'Google Play',
    about: 'The real store, with your own Google account',
    source: 'android',
    glyph: 'store-android',
    memory: 4,
    limits: 'you register this computer with Google once',
  },
  {
    id: 'msstore',
    name: 'Microsoft Store',
    about: 'The real store, for apps that only it has',
    source: 'windows',
    glyph: 'store-windows',
    memory: 8,
    way: 'windowsSpace',
  },
  {
    id: 'appstore',
    name: 'App Store',
    about: 'The real store, on your own iPhone',
    source: 'apple',
    glyph: 'store-apple',
    memory: 2,
    way: 'iphone',
  },
  {
    id: 'vlc',
    name: 'VLC',
    about: 'Video and music player',
    source: 'linux',
    glyph: 'play',
    color: '#ee7a1a',
    memory: 2,
  },
  {
    id: 'libreoffice',
    name: 'LibreOffice',
    about: 'Documents, sheets and slides',
    source: 'linux',
    glyph: 'doc',
    color: '#1c7fd6',
    memory: 2,
  },
  {
    id: 'npp',
    name: 'Notepad++',
    about: 'Lightweight text editor',
    source: 'windows',
    glyph: 'pen',
    color: '#3fa34a',
    memory: 2,
  },
  {
    id: '7z',
    name: '7-Zip',
    about: 'Compress and extract files',
    source: 'windows',
    glyph: 'zip',
    color: '#c48a1c',
    memory: 2,
  },
  {
    id: 'wa',
    name: 'WhatsApp Web',
    page: 'https://web.whatsapp.com/',
    about: 'Chats from the web version',
    source: 'web',
    glyph: 'messages',
    color: '#1fae5b',
    memory: 2,
  },
  {
    id: 'photopea',
    name: 'Photopea',
    page: 'https://www.photopea.com/',
    about: 'Photo editing in the browser',
    source: 'web',
    glyph: 'brush',
    color: '#159a8c',
    memory: 4,
  },
  {
    id: 'gimp',
    name: 'GIMP',
    about: 'Photo editing',
    source: 'linux',
    glyph: 'brush',
    color: '#8a6b45',
    memory: 4,
  },
  {
    id: 'code',
    name: 'VS Code',
    about: 'Code editor',
    source: 'linux',
    glyph: 'code',
    color: '#1b7bd0',
    memory: 4,
  },
  {
    id: 'tg',
    name: 'Telegram',
    about: 'Chats from the Android version',
    source: 'android',
    glyph: 'messages',
    color: '#2b9fe0',
    memory: 4,
    limits: 'first launch is slower',
  },
  {
    id: 'krita',
    name: 'Krita',
    about: 'Digital painting',
    source: 'linux',
    glyph: 'brush',
    color: '#cf3f8c',
    memory: 8,
  },
  {
    id: 'kden',
    name: 'Kdenlive',
    about: 'Video editing',
    source: 'linux',
    glyph: 'film',
    color: '#4a62b8',
    memory: 8,
  },
  {
    id: 'steam',
    name: 'Steam',
    about: 'Linux and Windows games',
    source: 'linux',
    glyph: 'game',
    color: '#24344f',
    memory: 8,
    limits: 'some anti-cheat games will not run',
  },
  {
    id: 'blender',
    name: 'Blender',
    about: '3D design',
    source: 'linux',
    glyph: 'cube',
    color: '#e97b1e',
    memory: 16,
  },
  {
    id: 'ps',
    name: 'Photoshop',
    about: 'Photo editing from Adobe',
    source: 'windows',
    glyph: 'brush',
    color: '#154f86',
    memory: 8,
    way: 'windowsSpace',
    alternative: 'photopea',
  },
  {
    id: 'val',
    name: 'Valorant',
    about: 'Online shooter',
    source: 'windows',
    glyph: 'game',
    color: '#cf3340',
    memory: 8,
    unsupported: 'its anti-cheat blocks other systems',
    alternative: 'steam',
  },
  {
    id: 'bank',
    name: 'Banking apps',
    about: 'Android banking apps',
    source: 'android',
    glyph: 'bank',
    color: '#23705a',
    memory: 4,
    unsupported: 'most block other systems, use the bank website',
  },
  {
    id: 'fcp',
    name: 'Final Cut Pro',
    about: 'Video editing for Mac',
    source: 'apple',
    glyph: 'film',
    color: '#6b3a8f',
    memory: 2,
    way: 'mac',
    alternative: 'kden',
  },
  {
    id: 'garage',
    name: 'GarageBand',
    about: 'Music making for iPhone',
    source: 'apple',
    glyph: 'music',
    color: '#d9622b',
    memory: 2,
    way: 'iphone',
  },
  {
    id: 'phoneapps',
    name: 'Phone apps',
    about: 'Any app on your Android phone',
    source: 'android',
    glyph: 'phone',
    memory: 2,
    way: 'phone',
  },
];

export const sources = {
  linux: 'Linux',
  windows: 'Windows',
  android: 'Android',
  web: 'Web',
  apple: 'Apple',
};

/**
 * One store for each system. `real` is what has its icon: the store of the maker itself, or a mark
 * for the stores that have no program of their own. `search` is the name of its catalog for a live
 * search.
 */
export const storeOf = {
  uos: { name: 'Universal OS', real: 'store-uos' },
  linux: { name: 'Linux apps', real: 'store-linux', search: 'linux' },
  android: { name: 'Google Play', real: 'play', search: 'android' },
  windows: { name: 'Microsoft Store', real: 'msstore', search: 'microsoft' },
  apple: { name: 'App Store', real: 'appstore', search: 'apple' },
  web: { name: 'Web apps', real: 'store-web' },
};

const mark = (id, name, about, source, color) => ({
  id: `store-${id}`,
  name,
  about,
  source,
  glyph: glyphs[`store-${id}`] ? `store-${id}` : 'store',
  color,
  memory: 2,
});
const marks = [
  mark('uos', 'Universal OS', 'Recommended apps, and our own', 'linux', '#5b57e6'),
  mark('linux', 'Linux apps', 'All of Flathub', 'linux', '#e98a1c'),
  mark('web', 'Web apps', 'Websites in a window of their own', 'web', '#9446e0'),
];

/**
 * How an app runs. Ways with `setup` need something of the user's first:
 * a device they own, or a copy of Windows. docs/compatibility.md has the plan.
 */
export const ways = {
  direct: { about: 'It runs directly on this system.', short: 'runs directly' },
  wine: {
    about: 'It runs through Wine, without an emulator.',
    short: 'runs through Wine',
  },
  container: {
    about: 'It runs in the Android space, without an emulator.',
    short: 'runs in the Android space',
    hint: 'Runs in the Android space',
  },
  web: {
    about: 'It opens the official web version in its own window.',
    short: 'opens in its own window',
    hint: 'Opens in its own window',
  },
  phone: {
    about: 'It runs on your Android phone and opens here in its own window.',
    reason: 'opens from your Android phone',
    setup: {
      name: 'Android phone',
      icon: 'android',
      title: 'Connect your Android phone?',
      text: 'Its apps, with its own Google Play, open here in their own windows. Keep the phone nearby. Apps that do not allow screenshots stay black.',
      button: 'Connect',
    },
  },
  iphone: {
    about: 'It runs on your iPhone. The screen of the phone opens here.',
    reason: 'opens from your iPhone',
    setup: {
      name: 'iPhone',
      icon: 'android',
      title: 'Connect your iPhone?',
      text: 'The screen of your iPhone opens here, one app at a time, and you use it with your mouse and keyboard. Keep the phone nearby.',
      button: 'Connect',
    },
  },
  mac: {
    about: 'It runs on your Mac. The screen of the Mac opens here.',
    reason: 'opens from your Mac',
    setup: {
      name: 'Mac',
      icon: 'laptop',
      title: 'Connect your Mac?',
      text: 'The screen of your Mac opens here in a window. The Mac must be turned on and in the same network.',
      button: 'Connect',
    },
  },
  windowsSpace: {
    about: 'It runs in a real copy of Windows that starts with it and stops after it.',
    reason: 'opens in a real copy of Windows',
    setup: {
      name: 'Windows space',
      icon: 'windowsApp',
      memory: 8,
      title: 'Set up the Windows space?',
      text: 'For the few programs that need a real Windows. It takes 32 GB of disk, at least 4 GB of memory while a program is open, and your own Windows license.',
      button: 'Set Up',
    },
  },
};

const usualWay = {
  linux: 'direct',
  windows: 'wine',
  android: 'container',
  web: 'web',
  apple: 'mac',
};

export const wayOf = (app) => app.way ?? usualWay[app.source];

export const memoryOptions = [2, 4, 8, 16];

export const deviceNames = {
  2: 'Old computer, no graphics card',
  4: 'Mid-range computer',
  8: 'Modern computer with a graphics card',
  16: 'Powerful computer with a graphics card',
};

/** What each usage mode adds on top of the same light base. */
export const modes = {
  essential: { name: 'Essential', about: 'Browsing, writing and video.', memory: 2, apps: [] },
  developer: {
    name: 'Developer',
    about: 'Code editor, terminal and tools.',
    memory: 8,
    apps: ['code'],
  },
  gamer: {
    name: 'Gamer',
    about: 'Steam, with the computer at full speed.',
    memory: 8,
    apps: ['steam'],
  },
  creative: {
    name: 'Creative',
    about: 'Painting, video and 3D.',
    memory: 16,
    apps: ['gimp', 'krita', 'kden', 'blender'],
  },
};

/** What this project drew an icon for: known apps, and the stores without a program of their own. */
export const findSample = (id) => [...catalog, ...marks].find((app) => app.id === id);

/** The real app comes first, with its own name and icon. Web apps have none. */
export function findApp(id) {
  const sample = findSample(id);
  return sample?.source === 'web' ? sample : (findLiveApp(id) ?? sample);
}

/** Ways that work on Universal OS today. Elsewhere all of them are shown as they are planned. */
export const canStart = (app) =>
  !system ||
  isWindowsProgram(app.id) ||
  Boolean(windowsId(app.id)) ||
  ['direct', 'web', 'container'].includes(wayOf(app));

/** What to call a version of an app. The two systems of Apple need different devices. */
export const versionName = (way) =>
  ({
    direct: 'Linux version',
    web: 'Web version',
    wine: 'Windows version',
    windowsSpace: 'Windows version',
    container: 'Android version',
    iphone: 'On your iPhone',
    mac: 'On your Mac',
  })[way];

const short = (count) => (count >= 9950 ? `${Math.round(count / 1000)}K` : String(count));

/** What is known about an app that was not tested. All of it is true, and none of it is a promise. */
export function knownAbout(app) {
  const way = wayOf(app);
  if (way !== 'direct') return ways[way].hint ?? ways[way].short;
  const maker = app.verified ? 'From its developer' : 'By volunteers';
  if (app.installs >= 100) return `${maker} · ${short(app.installs)} a month`;
  return app.verified === undefined ? '' : maker;
}

/** What the tests saw comes first. What they did not see is not called good or bad. */
function rateReal(app, memory) {
  if (!canStart(app)) {
    const reason =
      wayOf(app) === 'windowsSpace'
        ? 'it needs a real copy of Windows'
        : wayOf(app) === 'phone'
          ? 'a phone cannot be connected in this version'
          : `${sources[app.source]} apps cannot start here`;
    return { level: 'no', label: 'Not for this computer', reason };
  }
  const test = testOf(app.from ?? app.id);
  const heavy = memory < app.memory ? 'may be slow on this computer' : '';
  if (test?.works)
    return { level: 'ok', label: test.label, reason: test.reason || heavy || (app.limits ?? '') };
  if (test) return { level: 'limited', label: test.label, reason: test.reason };
  const [label = '', ...more] = [knownAbout(app), app.limits, heavy].filter(Boolean);
  return {
    level: '',
    label: label.replace(/^\w/, (letter) => letter.toUpperCase()),
    reason: more.join(' · '),
  };
}

/** Tells the user how an app will behave on this computer before they install it. */
export function rate(app, memory = computerMemory()) {
  if (app.unsupported) return { level: 'no', label: 'Not supported', reason: app.unsupported };
  if (system) return rateReal(app, memory);
  if (memory < app.memory) {
    return { level: 'no', label: 'Not for this computer', reason: `needs ${app.memory} GB` };
  }
  if (app.live || testOf(app.id)) return rateReal(app, memory);
  const { reason } = ways[wayOf(app)];
  if (reason) return { level: 'limited', label: 'Works with limitations', reason };
  if (app.limits) return { level: 'limited', label: 'Works with limitations', reason: app.limits };
  return { level: 'ok', label: 'Works well', reason: '' };
}
