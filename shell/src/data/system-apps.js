import { installed, system } from '../core/system.js';

/** The prototype has a small browser of its own. The real system has Brave, with the icon it brings. */
const browser = system
  ? { name: 'Brave', image: 'file:///opt/brave.com/brave/product_logo_256.png' }
  : { name: 'Browser' };

/**
 * Built-in apps: name, icon colors and the size of a new window. `words` are what people from other
 * systems may search for.
 */
export const systemApps = {
  files: {
    name: 'Files',
    colors: ['#5fc3ff', '#0a7cf5'],
    size: [800, 490],
    words: 'finder explorer',
  },
  apps: { name: 'Apps', colors: ['#ffffff', '#eceef2'] },
  browser: {
    ...browser,
    colors: ['#ffffff', '#e9ecf2'],
    size: [960, 620],
    words: 'browser internet web brave',
  },
  messages: { name: 'Messages', colors: ['#6bea78', '#1cc13f'], size: [860, 560] },
  phone: {
    name: 'Phone',
    colors: ['#5fe08a', '#12a84a'],
    size: [980, 640],
    words: 'android iphone calls sms bluetooth nearby share airdrop quick hotspot link continuity',
  },
  mail: {
    name: 'umails',
    colors: ['#3fb2ff', '#0a6ff5'],
    size: [1040, 600],
    words: 'mail email e-mail inbox gmail hotmail outlook yahoo letters',
  },
  photos: { name: 'Photos', colors: ['#8ad4ff', '#4f78f2'], size: [960, 600] },
  drawing: {
    name: 'Drawing',
    colors: ['#ffffff', '#eceaf4'],
    size: [1040, 660],
    words: 'paint draw sketch brush pencil mspaint picture image canvas',
  },
  camera: {
    name: 'Camera',
    colors: ['#ffe58a', '#ffb515'],
    size: [800, 600],
    words: 'photo booth webcam selfie picture video film',
  },
  voice: {
    name: 'Voice Recorder',
    colors: ['#ff9a70', '#ea4326'],
    size: [820, 540],
    words: 'voice memos sound record microphone audio dictaphone',
  },
  clock: {
    name: 'Clock',
    colors: ['#5b6478', '#1d212d'],
    size: [680, 520],
    words: 'alarm wake timer countdown stopwatch world clock time zone',
  },
  contacts: {
    name: 'Contacts',
    colors: ['#e8c79c', '#b4834d'],
    size: [940, 600],
    words: 'people address book vcard phone numbers friends',
  },
  calendar: { name: 'Calendar', colors: ['#ffffff', '#f3f3f5'], size: [1040, 620] },
  reminders: { name: 'Reminders', colors: ['#ffffff', '#f1f1f4'], size: [780, 560] },
  notes: { name: 'Notes', colors: ['#ffffff', '#f1f1f4'], size: [940, 580] },
  stickies: {
    name: 'Sticky Notes',
    colors: ['#ffffff', '#e8ebf2'],
    size: [560, 420],
    words: 'stickies post-it memo desktop note',
  },
  dictionary: {
    name: 'Dictionary',
    colors: ['#ffffff', '#ece9e4'],
    size: [800, 540],
    words: 'translate translator translation language meaning word thesaurus wiktionary',
  },
  fonts: {
    name: 'Fonts',
    colors: ['#8d97ae', '#4a5268'],
    size: [1000, 620],
    words: 'font book typeface letters ttf otf install',
  },
  office: {
    name: 'Office',
    colors: ['#ffffff', '#e6eaf2'],
    // As large as a document needs it, since one takes the place of this page.
    size: [1180, 760],
    words: 'microsoft 365 word excel powerpoint documents',
  },
  writer: {
    name: 'Word Processor',
    colors: ['#6fb1ff', '#1a5fe6'],
    size: [560, 420],
    words: 'word docx document letter',
  },
  tables: {
    name: 'Tables',
    colors: ['#63e08d', '#0f9a4c'],
    size: [560, 420],
    words: 'excel xlsx csv spreadsheet sheets numbers',
  },
  slides: {
    name: 'Slides',
    colors: ['#ffb45f', '#ee6410'],
    size: [560, 420],
    words: 'powerpoint pptx presentation keynote',
  },
  pdf: {
    name: 'PDF',
    colors: ['#ff8a7d', '#dc2a26'],
    size: [560, 420],
    words: 'acrobat reader sign form preview',
  },
  editor: {
    name: 'Text Editor',
    colors: ['#ffffff', '#eceef3'],
    size: [760, 560],
    words: 'notepad',
  },
  archives: {
    name: 'Archives',
    colors: ['#ffc65c', '#f08c12'],
    size: [780, 500],
    words: 'zip rar 7z winrar compress extract unpack',
  },
  automations: {
    name: 'Automations',
    colors: ['#8f8bff', '#4b3fd8'],
    size: [900, 640],
    words: 'shortcuts macro workflow routine steps schedule automator',
  },
  weather: { name: 'Weather', colors: ['#5ab8f5', '#1c66d2'], size: [940, 620] },
  maps: {
    name: 'Maps',
    colors: ['#a6e88f', '#35ad5c'],
    size: [1040, 660],
    words: 'google directions route navigation street city openstreetmap place',
  },
  music: { name: 'Music', colors: ['#ff6379', '#f0203f'], size: [960, 600] },
  player: {
    name: 'Player',
    colors: ['#c58bff', '#5a24dc'],
    size: [860, 520],
    words: 'video movie film music media vlc mp4',
  },
  store: {
    name: 'u store',
    colors: ['#3fb8ff', '#0a6cf0'],
    size: [1000, 640],
    words: 'store app shop market install download microsoft google play',
  },
  calculator: { name: 'Calculator', colors: ['#6a6d75', '#2c2e33'], size: [248, 420] },
  terminal: {
    name: 'Terminal',
    colors: ['#2e2f33', '#0b0c0e'],
    size: [640, 410],
    words: 'command prompt console',
  },
  activity: {
    name: 'Activity',
    colors: ['#3d434e', '#14171d'],
    size: [780, 580],
    words: 'task manager processes monitor',
  },
  cleaner: {
    name: 'Cleaner',
    colors: ['#62e2c9', '#0b97b4'],
    size: [540, 660],
    words: 'performance speed disk space storage memory',
  },
  things: {
    name: 'Bring Your Things',
    colors: ['#8fd0ff', '#2f6fe4'],
    size: [720, 700],
    words:
      'windows move migrate transfer import old computer browser bookmarks passwords sign in edge chrome',
  },
  past: {
    name: 'Earlier Versions',
    colors: ['#8f7bff', '#4a35c9'],
    size: [860, 600],
    hidden: !installed,
    words: 'time machine file history previous versions restore recover undelete backup',
  },
  screenshot: {
    name: 'Screenshot',
    colors: ['#8e97a8', '#4a5262'],
    size: [860, 600],
    words: 'screen picture capture record recorder snipping tool print',
  },
  settings: {
    name: 'System Settings',
    colors: ['#b4b8c0', '#6f737b'],
    size: [740, 690],
    words: 'control panel preferences',
  },
  scanner: {
    name: 'Scanner',
    colors: ['#9ee7dc', '#1d9d95'],
    size: [760, 600],
    words: 'scan paper document fax image capture',
  },
  tips: {
    name: 'Tips',
    colors: ['#ffcf70', '#f59317'],
    size: [860, 600],
    words: 'help how to guide tutorial beginner learn windows mac switch',
  },
  /** Gone once the system is on a disk. */
  setup: {
    name: 'Install Universal OS',
    colors: ['#5fd0ff', '#0a6cf0'],
    size: [560, 610],
    hidden: installed,
  },
  /** Shown while a Windows is waiting on the disk, see apps/old-windows.js. */
  'old-windows': {
    name: 'Remove Windows',
    colors: ['#7fb7ff', '#3566d6'],
    size: [620, 640],
    hidden: true,
    words: 'old windows erase delete partition space go back return',
  },
  info: { name: 'Info', colors: ['#aeb1b8', '#74777e'], size: [300, 560], hidden: true },
  about: {
    name: 'About This Computer',
    colors: ['#aeb1b8', '#74777e'],
    size: [290, 450],
    hidden: true,
  },
  report: {
    name: 'Report a Problem',
    colors: ['#ffb34d', '#f06a1f'],
    size: [560, 640],
    hidden: true,
  },
};

/** An app can have several windows: the first has the id of the app, the next ones `files:2`. */
export const appOf = (id) => /^([a-z]+):\d+$/.exec(id)?.[1] ?? id;

export const dockApps = [
  'files',
  'apps',
  'browser',
  'messages',
  'mail',
  'photos',
  'calendar',
  'reminders',
  'notes',
  'office',
  'weather',
  'music',
  'calculator',
  'store',
  'settings',
];
