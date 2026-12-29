/** The questions of the installer and what follows from the answers. Nothing here changes a disk. */
import { offsetOf } from '../core/event-zones.js';
import { listed, t } from '../core/language.js';
import { countryOfZone, isCountry, zonesOf } from './regions.js';
import { zoneNamed } from './zone-files.js';
import { systemName } from './zones.js';

const allSteps = [
  'language',
  'keyboard',
  'access',
  'fit',
  'network',
  'disk',
  'files',
  'programs',
  'user',
  'key',
  'summary',
];
/** The recovery key opens an encrypted disk, so without encryption there is none. */
export const stepsFor = ({ encrypt, mode }) =>
  allSteps.filter(
    (step) =>
      (encrypt || step !== 'key') && (mode === 'replace' || !['files', 'programs'].includes(step)),
  );

/** The steps in a few words, for the list beside the questions. */
export const stepNames = {
  language: 'Language',
  keyboard: 'Keyboard',
  access: 'Ease of Use',
  fit: 'Compatibility',
  network: 'Internet',
  disk: 'Where to Install',
  files: 'Files',
  programs: 'Programs',
  user: 'Account',
  key: 'Recovery Key',
  summary: 'Installation',
};

/** The same limits as in the installer itself: system/src/bin/universal-os-installer/request.rs */
export const SHORTEST_PASSWORD = 8;
const LONGEST_PASSWORD = 128;

/** What the installer does right now, in words for people. */
export const work = {
  check: 'Checking the disk again',
  save: 'Saving what is needed to return to Windows',
  shrink: 'Making the partition of Windows smaller',
  divide: 'Dividing the disk',
  encrypt: 'Encrypting the disk',
  format: 'Preparing the disk',
  copy: 'Copying the system',
  settle: 'Setting up your account',
  start: 'Preparing the start of the computer',
  updates: 'Searching for updates and drivers, and downloading them',
  renew: 'Installing the updates and drivers',
  finish: 'Finishing',
};

export const sizeOf = (bytes) =>
  bytes >= 1e12
    ? `${(bytes / 1e12).toFixed(1).replace('.0', '')} TB`
    : bytes >= 1e9 || !bytes
      ? `${Math.round(bytes / 1e9)} GB`
      : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

/** "Mona Adel" becomes "mona". Letters that an account name cannot have are left out. */
export function suggestUser(name) {
  const plain = name
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, '')
    .trim();
  return (plain.split(/[ -]+/)[0] ?? '').replace(/^[0-9]+/, '').slice(0, 31);
}

/** Account and computer names have only small letters and no spaces, so nobody has to know that. */
export const asSystemName = (text) => text.toLowerCase().replace(/[ _]/g, '-');
/** The same when the typing is over: a space at the end is no part of the name. */
export const systemNameOf = (text) => asSystemName(text).replace(/^-+|-+$/g, '');

/** The first thing that is wrong with these answers, or an empty text. */
export function problemWith({ name, user, password, again, host }) {
  if (!name.trim()) return 'Enter your name.';
  if (/[:,=\\"]/.test(name) || name.trim().length > 64)
    return 'The name is too long or contains a character that cannot be used.';
  if (!/^[a-z]([a-z0-9-]{0,29}[a-z0-9])?$/.test(user))
    return 'The account name may contain only lowercase English letters, numbers and dashes, and must begin with a letter.';
  if (['root', 'live', 'guest'].includes(user))
    return 'This account name is reserved for the system.';
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(host))
    return 'The computer name may contain only lowercase English letters, numbers and dashes.';
  return problemWithPassword(password, again);
}

export function problemWithPassword(password, again) {
  if (password.length < SHORTEST_PASSWORD)
    return `The password must have at least ${SHORTEST_PASSWORD} characters.`;
  // The question at the start of the computer knows no other letters.
  if (!/^[ -~]*$/.test(password) || password.length > LONGEST_PASSWORD)
    return 'Use only English letters, numbers and symbols in the password. It is also requested before the system starts, where other letters cannot be typed.';
  if (password !== again) return 'The two passwords are not identical.';
  return '';
}

export const isEmpty = ({ contents }) => contents.length === 1 && contents[0] === 'Empty';

export const hasWindows = ({ contents }) => contents.some((name) => name.startsWith('Windows'));

/** Also where Universal OS has the place of Windows already, because there the way back begins. */
export const canReplace = ({ replace }) => !replace?.problem || Boolean(replace.back);

/**
 * What is chosen for a disk before the person decides. Where Windows is, it is what keeps the files.
 * Only an empty disk is erased without being asked for it. Everything else is a question: ''.
 */
export function modeFor(disk) {
  if (hasWindows(disk) && !disk.replace?.problem) return 'replace';
  return isEmpty(disk) ? 'whole' : '';
}

/**
 * The disk that is chosen before anybody chose one: the only one inside the computer, and only where
 * Windows and its files are kept. A disk that would be erased is always chosen by the person.
 */
export function firstChoice(disks) {
  const inside = disks.filter(({ removable }) => !removable);
  const [disk] = inside;
  return inside.length === 1 && !disk.problem && modeFor(disk) === 'replace'
    ? { disk: disk.id, mode: 'replace' }
    : { disk: null, mode: '' };
}

/**
 * What is still chosen after the disks were read again. When the way that was chosen is not possible any
 * more, no disk is chosen: erasing never takes the place of another answer by itself.
 */
export function choiceAfter(disk, mode) {
  const isPossible = {
    '': true,
    whole: true,
    beside: disk?.beside?.free,
    replace: disk && canReplace(disk),
  };
  return disk && !disk.problem && isPossible[mode]
    ? { disk: disk.id, mode }
    : { disk: null, mode: '' };
}

/** What is on a disk, in a few words. */
export const describeDisk = (disk) =>
  isEmpty(disk)
    ? 'Empty'
    : `Contains ${listed(disk.contents).replace(/^An? /, (word) => word.toLowerCase())}`;

/** What happens to the disk, in clear words, before anything happens. */
export function warningFor(disk, mode) {
  const name = `${disk.model} · ${t(sizeOf(disk.size))}`;
  if (mode === 'replace')
    return {
      title: 'What happens next',
      text: name,
      points: [
        'From now on, this computer starts Universal OS instead of Windows.',
        'The files and programs that you chose come with you to Universal OS after its first start.',
        'Windows is not deleted. It stays on the disk with all its files until you remove it yourself, and until then you can return to it.',
        'Your other partitions remain as they are.',
        'Before you continue, copy your most important files to another device.',
      ],
      confirm: 'I understand that this computer will start Universal OS instead of Windows',
      button: 'Replace Windows',
    };
  if (mode === 'beside')
    return {
      title: 'The free space of this disk will be used',
      text: `Universal OS is installed into ${t(sizeOf(disk.beside.free))} of free space on ${name}. The existing contents remain: ${listed(disk.contents)}. Nevertheless, make a copy of important files first.`,
      confirm: 'I have a copy of my important files',
      button: 'Install',
    };
  return {
    title: 'Everything on this disk will be erased',
    text: isEmpty(disk)
      ? `${name}. It appears to be empty, but it may contain data that this system does not recognize.`
      : `${name}. You will lose: ${listed(disk.contents)}, with all files and programs. They cannot be recovered.`,
    confirm: 'I understand that everything on this disk will be erased',
    button: 'Erase and Install',
  };
}

/** What the installer gets. It checks everything again by itself. */
export const requestFor = (answers, disk, layouts) => ({
  disk: disk.id,
  size: disk.size,
  state: disk.state,
  removable: disk.removable,
  mode: answers.mode,
  // The number of its partition, and what the person keeps of it.
  ...(answers.mode === 'replace' && { windows: answers.windows, moving: answers.moving }),
  confirmed: answers.confirmed,
  name: answers.name.trim(),
  user: answers.user,
  password: answers.password,
  encrypt: answers.encrypt,
  key: answers.encrypt ? answers.key : null,
  zone: answers.zone,
  layouts,
  language: answers.language,
  region: answers.region,
  helps: answers.helps,
  // Without a network there is nothing to load.
  updates: Boolean(answers.updates && answers.online),
  host: answers.host,
});

const YEAR = 2026;
/** Two places whose clocks show the same in winter and in summer. */
const agree = (one, other) =>
  [0, 6].every((month) => {
    const time = Date.UTC(YEAR, month, 15);
    return offsetOf(one, time) === offsetOf(other, time);
  });

/**
 * The country and the time zone that the Windows on a disk was set to, or null. Its time zone counts
 * more than its country, which many people never set.
 */
export function regionOfWindows({ zone: name = '', country = '' } = {}) {
  const zone = zoneNamed(name);
  if (!zone) return null;
  const own = isCountry(country) ? zonesOf(country).map(systemName) : [];
  const same = own.includes(zone) ? zone : own.find((other) => agree(other, zone));
  if (same) return { country, zone: same };
  const place = countryOfZone(zone);
  return place && { country: place, zone };
}

/** How the computer is connected right now, for the page about the network. */
export function describeNetwork(network) {
  if (!network) return { state: 'Looking…', online: false };
  if (network.wired) return { state: 'Connected with a cable', online: true };
  if (network.name) return { state: `Connected to “${network.name}”`, online: true };
  return { state: 'Not connected', online: false };
}

/** What became of the updates, for the last page. */
export const updateNews = {
  new: 'The newest updates and drivers are already included.',
  none: 'No newer updates were available.',
  later: 'The updates were not installed. They are installed automatically after the start.',
};

export const sampleNetworks = [
  { name: 'Sample Home', signal: 82, secured: true },
  { name: 'Sample Café', signal: 47, secured: false },
];

/** Disks for the browser and the test app, where nothing can be installed. */
export const sampleDisks = [
  {
    id: 'sample-1',
    size: 512e9,
    state: 'sample',
    model: 'Sample SSD',
    name: 'nvme0n1',
    removable: false,
    contents: ['Windows', 'Files'],
    problem: null,
    bitlocker: false,
    beside: { free: 120e9 },
    replace: { problem: null, back: false },
  },
  {
    id: 'sample-2',
    size: 1e12,
    state: 'sample',
    model: 'Sample Hard Disk',
    name: 'sda',
    removable: false,
    contents: ['Empty'],
    problem: null,
    bitlocker: false,
    beside: { problem: 'This disk has no EFI partition for starting the computer' },
    replace: { problem: 'There is no Windows on this disk', back: false },
  },
  {
    id: 'sample-3',
    size: 32e9,
    state: 'sample',
    model: 'Sample USB Stick',
    name: 'sdb',
    removable: true,
    contents: ['Files'],
    problem: 'Universal OS is running from this disk',
    bitlocker: false,
    beside: {
      problem: 'This disk has an old type of partition table. It can only be erased completely',
    },
    replace: { problem: 'There is no Windows on this disk', back: false },
  },
];
