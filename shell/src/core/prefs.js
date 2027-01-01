/** User preferences, saved in localStorage and observable by the shell. */
import { firstOnes } from '../data/automations.js';
import { pictureDefaults } from '../data/picture.js';
import { asFile, carry, decide, FORMAT, makeWriter, partOf, takePart } from './saved.js';

const KEY = 'universal-os';

/** The image says when the processor draws everything. With two cores the glass is too much then. */
const isWeak = () =>
  new URLSearchParams(globalThis.location?.search).get('graphics') === 'software' &&
  globalThis.navigator.hardwareConcurrency <= 2;

/** A real computer starts empty. The samples are only for the browser and the test app. */
const samples = (list) => (globalThis.host?.system ? [] : list);

export const defaults = {
  theme: 'auto',
  accent: 'blue',
  /** Used when `accent` is "custom". */
  accentHue: 255,
  accentShade: 75,
  wallpaper: 'dunes',
  /** Of the locked screen: '' is the wallpaper, 'own' a picture of the user. */
  lockWallpaper: '',
  /** In minutes. 0 keeps it. The next one comes from "all" of ours, or a folder of the user. */
  wallpaperEvery: 0,
  wallpaperFrom: 'all',
  wallpaperLast: 0,
  /** When "auto" is dark: "evening" is from 7 PM to 6 AM, "sun" from sunset, "own" from its times. */
  lookWhen: 'evening',
  lookFrom: '19:00',
  lookTo: '06:00',
  /** In minutes, 0 for never. The names are those in shell/saver.js. */
  saverAfter: 0,
  saver: 'clock',
  saverClock: true,
  saverLocks: false,
  /** What can be read on the locked screen. */
  lockNote: '',
  glass: 40,
  sidebarGlass: 50,
  windowTint: 0,
  iconStyle: 'default',
  folderColor: 'auto',
  highlight: 'auto',
  dockSize: 52,
  dockMagnify: true,
  dockHide: false,
  barHide: false,
  /** Apps that get the whole screen when they fill it, beside browsers, and those that never do. */
  fillApps: [],
  fillNever: [],
  /** Those of them that filled it when they were used last. They get the room before they open. */
  filled: [],
  dock: null,
  /** Files and folders beside the Trash. null means the first ones, see data/dock-items.js. */
  dockFiles: null,
  /** Developers have the terminal in the dock, until they take it out. */
  dockTerminal: true,
  /** Places of the icons for each size of the screen, see shell/desktop.js. */
  desktopPlaces: {},
  desktopSort: 'none',
  desktopSnap: true,
  desktopIconSize: 62,
  desktopDisks: true,
  /** Where windows were when they closed, by app: { x, y, width, height, tile } or { fill }. */
  windowPlaces: {},
  clipboardHistory: true,
  /** Signs that were used last in each tab of the emoji panel, and the colour of the skin, 0 to 5. */
  recentSigns: {},
  skinTone: 0,
  /** Lines under wrong words in our apps. */
  spelling: true,
  /** Short words that turn into longer ones, in our apps and, if wanted, in all. */
  replaceText: true,
  replaceEverywhere: false,
  replacements: [{ from: 'omw', to: 'on my way' }],
  /** Puts wrong words right when they end, and the own words, which are never wrong. */
  correctWords: false,
  correctLanguages: ['ar', 'en'],
  ownWords: [],
  minimizeEffect: 'genie',
  minimizeToIcon: false,
  stageManager: false,
  cornerTopLeft: 'none',
  cornerTopRight: 'none',
  cornerBottomLeft: 'none',
  cornerBottomRight: 'none',
  widgets: ['calendar', 'weather', 'reminders'],
  /** What stands in Notification Center beside the messages. */
  centerMonth: true,
  centerWeather: true,
  centerReminders: true,
  menuBattery: true,
  menuWifi: true,
  menuSound: false,
  /** The menus open as soon as the pointer rests on their titles. */
  menuHover: true,
  /** During airplane mode: { before, kept }, see data/airplane.js. */
  airplane: null,
  menuInput: true,
  /** The monitor in the menu bar. The names are the ones in data/monitor.js. */
  monitor: false,
  monitorShows: ['processor', 'memory', 'network'],
  monitorOrder: [],
  monitorStyle: 'number',
  monitorEvery: 2,
  captureKeys: true,
  reduceGlass: isWeak(),
  reduceMotion: false,
  /** The picture of the user: '', "sign:🦊", or a small copy of a photo. See shell/face.js. */
  userFace: '',
  /** Accessibility, see shell/assist.js. The size of text is in percent. */
  textSize: 100,
  boldText: false,
  moreContrast: false,
  invertColors: false,
  colorFilter: 'none',
  /** The first step of the zoom, in percent. A lens is only around the pointer. */
  zoomStart: 200,
  zoomLens: false,
  pointerSize: 24,
  pointerColor: '',
  shakePointer: true,
  /** "auto" is English. Other letters bring their own voice, see voiceFor in data/access.js. */
  speechVoice: 'auto',
  speechKind: '',
  speechRate: 175,
  speechPitch: 50,
  reader: false,
  monoSound: false,
  flashSound: false,
  /** Background sounds, see data/calm.js. Whether one plays is not kept. */
  calmSound: 'rain',
  calmLevel: 50,
  /** A voice says the time each so many minutes. */
  sayTime: '',
  stickyKeys: false,
  /** A key counts after this many milliseconds, or not a second time before they are over. */
  slowKeys: false,
  slowTime: 300,
  bounceKeys: false,
  bounceTime: 300,
  numpadPointer: false,
  dwellClick: false,
  dwellTime: 1000,
  screenKeyboard: false,
  /** Whether "My time" counts which app is in front. */
  screenTime: false,
  menuAccess: false,
  wifi: true,
  bluetooth: true,
  focus: false,
  /** The mode that `focus` turns on, and until when: a time, or 0. See data/focus-modes.js. */
  focusMode: 'dnd',
  focusUntil: 0,
  /** What the user changed, by mode, and the end of the time that was turned off by hand. */
  focusModes: {},
  focusSkipped: 0,
  focusAuto: { sharing: true, full: false, game: true },
  /** Banners of messages: where, how large, on what ground, and for how many seconds (0: until closed). */
  notices: true,
  noticePlace: 'center',
  noticeSize: 'medium',
  noticeLook: 'glass',
  noticeColor: '#0a4fb4',
  /** How much of what is behind can be seen, in percent. */
  noticeClear: 40,
  noticeSeconds: 5,
  noticeSound: true,
  noticeLocked: true,
  /** By app: "quiet" or "off". See shell/notice-rules.js. */
  noticeApps: {},
  /** Services of Messages that stay open in the background, by id. See data/messengers.js. */
  messagesAwake: [],
  /** Whether a service opens beside the list of Messages, or in a window of its own. */
  messagesBeside: true,
  /** The names of the apps that sent something. */
  noticeSeen: {},
  /** Folders that the user chose for kinds of things: kind → path. See data/places.js. */
  savePlaces: {},
  sortDownloads: false,
  /** Pictures and recordings of the screen. "folder" is the one for them, or "clipboard". */
  captureTo: 'folder',
  /** A saved picture of the screen is on the clipboard too. */
  captureCopy: true,
  captureTimer: 0,
  capturePointer: false,
  captureMicrophone: false,
  captureSound: true,
  captureSmall: true,
  captureClick: true,
  captureMode: 'screen',
  captureArea: null,
  /** Camera: how it shows and saves, the seconds it counts down, and the camera that was chosen. */
  cameraMirror: true,
  cameraFlip: false,
  cameraTimer: 0,
  cameraDevice: '',
  /** Clock, see data/alarms.js. */
  alarms: [],
  timers: [],
  worldClocks: [],
  stopwatch: null,
  /** Calculator: its kind, what it converts, what was worked out, and the rates of a day. */
  calcMode: 'basic',
  calcRadians: false,
  calcProgram: { base: 10, bits: 64, signed: true },
  calcConvert: { measure: 'length', units: {} },
  calcHistory: [],
  calcHistoryShown: false,
  calcRates: null,
  /** Only in the browser and in the test app, see data/contacts.js. */
  contacts: '',
  /** Albums of Photos, see data/albums.js, and the seconds for one picture of a slideshow. */
  photoAlbums: [],
  slideSeconds: 4,
  /** Music: lists of songs, and what is known about songs that were played or have a heart. */
  playlists: [],
  songMarks: {},
  /** See data/automations.js. */
  automations: firstOnes(),
  musicShuffle: false,
  /** "off", "all" or "one". */
  musicRepeat: 'off',
  /** A signature for pictures: lines of points from 0 to 1, and width : height. */
  signature: null,
  volume: 60,
  inputVolume: 60,
  brightness: 100,
  /** The light of the keyboard. The computer has the last word about it. */
  keyLight: 50,
  /** "evening" is from 7 PM to 6 AM. */
  nightLight: 'off',
  nightFrom: '21:00',
  nightTo: '07:00',
  /** Until this moment Night Light is the other way round. */
  nightTurned: 0,
  nightWarmth: 50,
  ...pictureDefaults,
  /** "best", "balanced" or "save", as it was chosen last in Displays. */
  quality: null,
  /** What Drivers has said already. See newsOf in data/drivers.js. */
  driversTold: [],
  /** What was said about updates, by kind. See shell/update-news.js. */
  updateNews: {},
  /** When a program stopped the last time that this was said. See shell/trouble-news.js. */
  troubleTold: {},
  /** In minutes. The lock follows the display, or is "never". */
  screenOff: 10,
  /** The display stays on until the user turns this off. */
  keepAwake: false,
  /** The tiles of Control Center, see shell/control-tiles.js. null means the first ones. */
  controls: null,
  lockAfter: 5,
  /** "half" of the time above, or minutes. Sleep counts from the last touch, and 0 is never. */
  screenOffBattery: 'half',
  sleepAfter: 0,
  sleepBattery: 30,
  /** Saves energy by itself below 20 percent. The other one is the mode from before. */
  /** The resource saver: 'off', 'balanced' or 'strong', and the apps that never sleep. */
  appRest: 'balanced',
  appRestNever: [],
  saverAlone: true,
  saverBefore: null,
  /** At 3 percent: "sleep", "off" or "nothing". */
  batteryLast: 'sleep',
  /** Days after which something in the Trash is deleted for good. 0 is never. */
  trashAfter: '0',
  /** Apps that open after signing in: [{ id, delay, on }], and the ones that were open last. */
  startApps: [],
  reopenApps: false,
  lastApps: [],
  /** The tabs of their windows, by app: { tabs, at }. See keptTabs in shell/tabs.js. */
  lastTabs: {},
  /** Shuts down, restarts or sleeps by itself: { what, time: "23:30", days: [0 to 6], on }. */
  offPlan: null,
  powerButton: 'off',
  lidClose: 'sleep',
  leftHanded: false,
  mouseSpeed: 0,
  mouseScroll: 100,
  mouseNatural: false,
  touchpadSpeed: 0,
  touchpadScroll: 100,
  touchpadNatural: true,
  touchpadTap: true,
  /** What opens the menu of a thing: on a touchpad '' (as it was made), 'fingers', 'right' or 'left'. */
  touchpadMenu: '',
  touchMenu: true,
  controlMenu: false,
  /** Two fingers sideways go back and forward: in the apps of the desktop, and on web pages. */
  swipeBack: true,
  swipeBackWeb: true,
  /** Changed shortcuts: id → keys. An empty list turns one off. See data/shortcuts.js. */
  shortcuts: {},
  /** { id, name, keys, kind: 'app' | 'file' | 'web', target } */
  ownShortcuts: [],
  /** What extra buttons of the mouse do, by the names in data/input-actions.js. */
  mouseButtons: {},
  /** The ones that were found by pressing them. They stay in the list, also without any work. */
  foundButtons: [],
  /** The same for buttons that send keys of a keyboard: keys → what they do, or ''. */
  mouseKeys: {},
  /** Keys with another meaning: code → code, "off", "switch" or "do:<action>". */
  keyRemap: {},
  /** "windows", "mac", or "apple" for a keyboard of Apple in Mac style. */
  keyStyle: 'windows',
  /** In milliseconds, and in letters per second. */
  keyDelay: 500,
  keyRate: 25,
  autoUpdates: true,
  mode: 'essential',
  memory: 2,
  installed: [],
  /** Programs of Windows that are web apps here, and were added once: see apps/things.js. */
  broughtPages: [],
  /** Installed apps that came from a search in a real store. */
  liveApps: {},
  /** Names and icons that the user gave to apps, see data/app-looks.js. */
  appLooks: {},
  /** The folder that icons were last taken from, see apps/icons-pane.js. */
  iconLibrary: '',
  /** The same for disks. */
  diskLooks: {},
  /** Apps that the list of apps and the search leave out. */
  hiddenApps: [],
  /** Apps with a heart in the Store, by their id. */
  favourites: {},
  /** Whether the user said that this Android is registered with Google. */
  playRegistered: false,
  /** Devices and spaces that are set up, by the names in `ways`. */
  connected: [],
  filesView: 'icons',
  /** What single folders look like, by their path, and what "Use for All Folders" chose. */
  filesLooks: {},
  filesLook: {},
  filesFoldersFirst: true,
  filesRelativeDates: true,
  filesEndings: true,
  filesHidden: false,
  filesPath: true,
  filesStatus: true,
  filesPreview: false,
  filesSidebar: true,
  /** What a new window begins with: "start" for the start page, or a folder as in the sidebar. */
  filesStart: 'start',
  /** Folders in the sidebar: names such as "documents", or paths. null means the first ones. */
  sidebarFavourites: null,
  /** What the sidebar leaves out, and which of its groups are folded. */
  sidebarHides: [],
  sidebarFolded: [],
  /** Folders that were open last, newest first. */
  recentFolders: [],
  /** { id, name, query }, see data/searches.js. */
  savedSearches: [],
  /** What Search looks through, see shell/search-finds.js. */
  searchFiles: true,
  searchInside: true,
  searchRecent: true,
  searchOwn: true,
  searchWeb: true,
  /** Paths of folders that a search of everything leaves out. */
  searchSkips: [],
  /** Exchange rates come from the internet, and only after a yes. */
  askRates: false,
  currencyRates: null,
  /** Whether Mail shows a message as its sender made it, and not only its text. */
  mailFormatted: false,
  /** Whether letters that answer each other stand in one row. */
  mailThreads: true,
  /** So many seconds a letter waits before it leaves, and can be taken back. */
  mailUndo: 10,
  /** What stands below new letters, by the account. */
  mailSignatures: {},
  /** Filters and blocked senders, see data/mail-rules.js. */
  mailRules: [],
  /** The automatic answer of each account: { on, since, until, subject, text, begun, told }. */
  mailAway: {},
  /** Texts that are written often: [{ id, name, subject, text }]. */
  mailTemplates: [],
  /** Letters that come back to the inbox: [{ account, id, time }]. */
  mailSnoozed: [],
  /** Letters that are sent later: [{ id, account, draft, answered, time }]. */
  mailScheduled: [],
  /** The last letter that the filters have seen, by the account: { validity, uid }. */
  mailSeen: {},
  /** Letters that are in no Drafts yet: [{ account, draft, answered, wasSent }]. */
  mailLetters: [],
  /** Text messages that were typed and not sent, see data/text-drafts.js. */
  textDrafts: [],
  /** Changes to a picture that were not saved when the desktop stopped, see photo-editor.js. */
  photoEdit: null,
  /** Drawing: the last tool with its sizes, colors of one's own, and what is shown. */
  drawingDesk: null,
  drawingColors: [],
  drawingLayers: true,
  drawingGrid: 0,
  editorWrap: true,
  editorSize: 14,
  /** The letters of the Text Editor, see data/font-look.js, and the families marked with a star. */
  editorLook: {},
  /** The same for the Terminal, and for text on pictures in Photos and Screenshot. */
  terminalLook: {},
  markLook: {},
  fontFavourites: [],
  /** Fonts for languages: script → family, see data/language-fonts.js. */
  languageFonts: {},
  /** Whether other apps use them too, such as browsers. */
  fontsEverywhere: true,
  /** Language & Region. "auto" is what is usual in the country, see core/region.js. */
  language: 'en',
  /** Whether the choices from the installation were taken over. */
  hasStarted: false,
  /** Whether the installation was shown after the start from the medium. */
  wasWelcomed: false,
  /** Two letters, such as EG. null is the country of the time zone. */
  region: null,
  firstDay: 'auto',
  dateOrder: 'auto',
  numbers: 'auto',
  currency: 'auto',
  temperature: 'auto',
  measurement: 'auto',
  paper: 'auto',
  /** Whether real apps get the same formats. */
  regionInApps: true,
  /** The clock in the menu bar. */
  clockHours: 'auto',
  clockSeconds: false,
  clockWeekday: true,
  clockDate: true,
  /** More clocks: names of time zones. */
  clocks: [],
  clocksInBar: false,
  /** A calendar beside ours, by its name in Intl, such as "islamic-umalqura". */
  secondCalendar: 'none',
  weekNumbers: false,
  events: [],
  /** The calendars with their names and colors, or null for the first three. */
  calendars: null,
  hiddenCalendars: [],
  reminders: samples([
    { text: 'Choose a wallpaper', done: true },
    { text: 'Test the Store on a 2 GB computer', done: false },
    { text: 'Write the first release notes', done: false },
  ]),
  /** Own lists of Reminders: { id, name, color }. A reminder without a list is in the first one. */
  reminderLists: [],
  /** Cities of the Weather window. The one that is shown everywhere is `weatherPlace`. */
  weatherPlaces: [],
  /** How something was scanned last. Each scanner takes what it can do. */
  scanChoice: { format: 'pdf', mode: 'color', resolution: 300, paper: 'whole', source: '' },
  /** Whose ways Tips shows: windows, mac, or both. */
  tipsFrom: '',
  /** Places of Maps: { name, more, lat, lon }, and what it showed last. */
  mapPlaces: [],
  mapView: { lat: 27, lon: 30, zoom: 4 },
  /** Words that were looked up last, and the languages from and to, where '' finds out. */
  dictionaryRecent: [],
  translateLanguages: ['', 'en'],
  /** Notes on the desktop, see data/stickies.js. */
  stickies: [],
  /** Folders of Notes: { id, name }. */
  noteFolders: [],
  /** Which note is which one in an account: { book, links }. See data/note-sync.js. */
  noteLinks: {},
  notes: samples([
    {
      id: 1,
      text: 'Interface ideas\n\nThe dock shows installed apps from every source.\nThe Store tells the truth before you install.',
    },
    {
      id: 2,
      text: 'Release checklist\n\nMeasure memory on a 2 GB computer.\nTest suspend and resume.',
    },
  ]),
};

/** The bridge, which writes the files. Without it there is only localStorage. */
const { host } = globalThis;
const files = host?.takeSaved?.();
const before = read();
const { numbers, unread, late, aside, isBehind, data } = decide(before, files, defaults);

export const prefs = { ...structuredClone(defaults), ...data };
const listeners = [];

function read() {
  try {
    const all = JSON.parse(localStorage.getItem(KEY));
    return all && typeof all === 'object' && !Array.isArray(all) ? all : null;
  } catch {
    return null;
  }
}

let isSaved = true;
let onFailure = () => {};
/** Hears once when a change could not be saved, and again only after one was. */
export const onSaveFailure = (listener) => (onFailure = listener);

function tellResult(isGood) {
  if (isSaved && !isGood) setTimeout(onFailure);
  isSaved = isGood;
}

/** Whether the browser has no room for all of it. What it holds then is from before. */
let isTooMuch = false;
function store(all) {
  isTooMuch = true;
  localStorage.setItem(KEY, JSON.stringify({ ...all, saved: { format: FORMAT, numbers, unread } }));
  isTooMuch = false;
}
/** With all of it in the files, what is from before only goes on losing against them. */
function dropOld() {
  if (isTooMuch) localStorage.removeItem(KEY);
}
const fileOf = (part, all = prefs) =>
  asFile(FORMAT, numbers[part], takePart(all, part), unread[part]);
const writer = files
  ? makeWriter((part) => host.call('saved.write', part, fileOf(part)), {
      onResult(isGood) {
        tellResult(isGood);
        if (isGood) dropOld();
      },
    })
  : null;
export const saveNow = () => writer?.flush();

const lastWorks = [];
/** `work` is what an app puts off for a while, such as keeping a text that is not saved yet. */
export const beforeEnd = (work) => lastWorks.push(work);

const losses = [];
/**
 * `look` answers with a sentence about what would be lost at the end in spite of that, with a list
 * of them, or with nothing.
 */
export const beforeLoss = (look) => losses.push(look);
/** What a question about the end has to say. */
export const lostAtEnd = () => losses.flatMap((look) => look()).filter(Boolean);

/** Before the computer turns off or the user signs out. A disk that hangs does not hold it up. */
export async function saveAll(most = 5000) {
  let timer;
  await Promise.race([
    Promise.allSettled(lastWorks.map(async (work) => work())),
    new Promise((resolve) => (timer = setTimeout(resolve, most))),
  ]);
  clearTimeout(timer);
  await saveNow();
}

export function setPref(key, value) {
  prefs[key] = value;
  const part = partOf(key);
  numbers[part] += 1;
  try {
    store(prefs);
    if (!writer) tellResult(true);
  } catch {
    // The disk can be full, and private windows can refuse storage. The session works without it.
    if (!writer) tellResult(false);
  }
  writer?.soon(part);
  listeners.forEach((listener) => listener(key, value));
}

if (writer) {
  // Both homes are the same again from here on.
  const isAside = Promise.all(
    aside.map((part) =>
      host.call('saved.aside', part, asFile(FORMAT, numbers[part], takePart(before, part))),
    ),
  );
  for (const part of late) {
    numbers[part] += 1;
    writer.soon(part);
  }
  try {
    if (late.length || isBehind) store(prefs);
  } catch {
    // The files are enough.
  }
  isAside.then(() => late.length || dropOld()).catch(() => {});
}

export const onPrefChange = (listener) => listeners.push(listener);

/**
 * What the user made or installed. It is saved with the settings, but it is none. What has a file of
 * its own, such as notes, events and automations, is not in this list, because all of it is kept.
 * reset.rs in the keeper has the same list, because "Keep My Files" keeps these too.
 */
export const CONTENT = [
  'mailLetters',
  'mailSignatures',
  'mailRules',
  'mailAway',
  'mailTemplates',
  'mailSnoozed',
  'mailScheduled',
  'textDrafts',
  'photoEdit',
  'mapPlaces',
  'weatherPlaces',
  'appLooks',
  'diskLooks',
  'favoritePhotos',
  'photoAlbums',
  'savedSearches',
  'alarms',
  'timers',
  'worldClocks',
  'stopwatch',
  'calcHistory',
  'signature',
  'contacts',
  'replacements',
  'ownWords',
  'drawingColors',
  'fontFavourites',
  'broughtPages',
  'userFace',
];
const isContent = (key) => partOf(key) !== 'settings' || CONTENT.includes(key);

/**
 * Opens the page anew. The bridge does it, because the files that a page begins with are read before
 * it: the ones of this page are from its start.
 */
async function openAgain() {
  if (!writer) return location.reload();
  await host.call('page.again').catch(() => location.reload());
}

/** Puts back the settings and nothing else. */
export async function resetPrefs() {
  // The page begins anew, so this is an end for a text or a picture that is not saved yet.
  await saveAll();
  const kept = Object.fromEntries(Object.entries(prefs).filter(([key]) => isContent(key)));
  numbers.settings += 1;
  if (writer) await host.call('saved.write', 'settings', fileOf('settings', kept)).catch(() => {});
  try {
    store(kept);
  } catch {
    // Better all stays as it was than that notes are lost.
  }
  await openAgain();
}

/** All parts as they are now: { settings: { format, data }, … }. */
export const partsNow = () =>
  Object.fromEntries(
    Object.keys(numbers).map((part) => [part, { format: FORMAT, data: takePart(prefs, part) }]),
  );

/** Puts parts from a file or from an older copy in the place of the present ones, which are put aside. */
export async function takeOver(parts) {
  await saveAll();
  const all = { ...prefs };
  const names = Object.keys(parts).filter((part) => parts[part] && part in numbers);
  for (const part of names) {
    if (writer) await host.call('saved.aside', part, fileOf(part));
    for (const key of Object.keys(takePart(all, part))) delete all[key];
  }
  for (const part of names) {
    const taken = carry(parts[part], defaults, part);
    // A key of another part would come to a wrong place.
    Object.assign(all, takePart(taken.data, part));
    unread[part] = taken.unread;
    numbers[part] += 1;
  }
  if (writer) for (const part of names) await host.call('saved.write', part, fileOf(part, all));
  try {
    store(all);
  } catch (error) {
    if (!writer) throw error;
  }
  await openAgain();
}

export const reducedMotion = () =>
  prefs.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches;

export function isDark() {
  const forced = prefs.theme === 'auto' ? document.documentElement.dataset.theme : prefs.theme;
  return forced ? forced === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
}
