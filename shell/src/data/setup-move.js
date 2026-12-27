/**
 * Universal OS in the place of Windows: which partition does what, and what the person keeps. The
 * installer looks at the disk and gives a list. Without a word of the person, everything in it stays.
 */
import { t } from '../core/language.js';

const lower = (path) => path.toLowerCase();
const isInside = (path, folder) => lower(path).startsWith(`${lower(folder)}\\`);
export const nameOf = (path) => path.split('\\').filter(Boolean).at(-1) ?? path;

/** What becomes of each partition, in words for people. */
const fates = {
  windows: 'Becomes smaller, and remains with all its files until you remove it yourself',
  start: 'Starts Windows. Remains until you remove Windows yourself',
  files: 'Remains unchanged, with all its files',
  efi: 'Remains. The start files of Universal OS are added to it',
  reserved: 'Remains unchanged',
  recovery: 'Remains unchanged',
  locked: 'Remains unchanged. It is encrypted with BitLocker',
  other: 'Remains unchanged',
};
const kindNames = {
  windows: 'Windows',
  start: 'Start of Windows',
  files: 'Files',
  efi: 'Start of the computer (EFI)',
  reserved: 'Reserved by Windows',
  recovery: 'Recovery of Windows',
  locked: 'Encrypted partition',
};
export const fateOf = ({ kind }) => fates[kind] ?? fates.other;
export const partName = ({ kind, name, number }) =>
  name || (kindNames[kind] ?? `Partition ${number}`);

export const windowsIn = (looked) => looked?.parts.filter(({ kind }) => kind === 'windows') ?? [];

/** Whether the program in Windows has prepared this very Windows. */
export const hasPackage = (looked, number) => looked?.package?.windows === number;

/** The list that counts: the one of the program in Windows, or what the installer found itself. */
export const listOf = (looked, number) =>
  (hasPackage(looked, number) ? looked.package.list : null) ??
  windowsIn(looked).find((part) => part.number === number)?.list ?? { files: [], programs: [] };

/** The entries of a list by path. A list can have thousands of them, and every row asks. */
const known = new WeakMap();
function entriesOf(list) {
  if (!known.has(list))
    known.set(list, new Map(list.files.map(({ from, keep }) => [lower(from), keep !== false])));
  return known.get(list);
}

/** "c:\\users\\mona", "c:\\users" and "c:" */
function upFrom(path) {
  const names = lower(path).split('\\');
  return names.map((_, at) => names.slice(0, names.length - at).join('\\'));
}

/** Whether a path is kept. The longest path that somebody chose decides. */
export function isKept(path, list, choices) {
  const mine = new Map(Object.entries(choices).map(([from, keep]) => [lower(from), keep]));
  const entries = entriesOf(list);
  for (const place of upFrom(path)) {
    const keep = mine.get(place) ?? entries.get(place);
    if (keep !== undefined) return keep;
  }
  return true;
}

/** The entries that lie in no other one. Those inside are found where their folder is opened. */
export function topOf(list) {
  const entries = entriesOf(list);
  return list.files.filter(
    ({ from }) =>
      !upFrom(from)
        .slice(1)
        .some((place) => entries.has(place)),
  );
}

/**
 * A choice about a folder counts for everything in it, so older ones about its parts go. The list can
 * have entries inside of it too. Without the folder they go as well, and with it the list speaks again.
 */
export const choose = (choices, path, keep, list) => ({
  ...Object.fromEntries(Object.entries(choices).filter(([from]) => !isInside(from, path))),
  ...Object.fromEntries(
    list.files
      .filter((file) => !keep && file.keep !== false && isInside(file.from, path))
      .map(({ from }) => [from, false]),
  ),
  [path]: keep,
});

/** Only a part of a folder stays. */
export function isMixed(path, list, choices) {
  const keep = isKept(path, list, choices);
  const inside = `${lower(path)}\\`;
  const mine = new Map(Object.entries(choices).map(([from, other]) => [lower(from), other]));
  for (const all of [mine, entriesOf(list)])
    for (const [from, other] of all)
      if (from.startsWith(inside) && (mine.get(from) ?? other) !== keep) return true;
  return false;
}

/** What an open folder is on the page when the installer gave no answer about it. */
export const unreadFolder = { items: [], more: 0, unread: 1 };

/** For an open folder without any row. Nobody may take one that could not be read for an empty one. */
export const emptyText = ({ unread }) =>
  unread ? 'This folder could not be read' : 'This folder is empty';

/** The files in groups for the page: each person, the drive, and what belongs to programs. */
export function groupsOf(list) {
  const drive = list.from?.drive ?? 'C';
  const groups = new Map();
  const add = (title, file) => groups.set(title, [...(groups.get(title) ?? []), file]);
  for (const file of topOf(list)) {
    const [letter, first, person, third] = file.from.split('\\');
    const isPerson = lower(first ?? '') === 'users' && person;
    if (lower(letter) !== `${lower(drive)}:`) add('Other drives', file);
    else if (lower(first ?? '') === 'programdata' || (isPerson && lower(third ?? '') === 'appdata'))
      add('Data of programs', file);
    else add(isPerson ? `Files of ${person}` : `Drive ${drive}`, file);
  }
  const last = ['Data of programs', 'Other drives'];
  return [...groups].sort(([a], [b]) => last.indexOf(a) - last.indexOf(b));
}

/** How a program comes along. Only what was tried on this computer is a promise. */
const ways = {
  linux: ({ target }) =>
    target ? `${target} for Linux is installed` : 'The version for Linux is installed',
  wine: () => 'The version for Windows is used',
  web: () => 'It opens as a page in the browser',
  alternative: ({ target, offer }) =>
    `${offer || target || t('A similar program')} takes its place`,
};
const signIns = {
  ready: 'You should remain signed in',
  ask: 'You sign in once',
  unknown: 'If it has an account, you may have to sign in once',
};
export function describeProgram(program) {
  if (program.expect === 'no') return program.why || 'This program cannot be used here';
  // Nobody knows whether such a program has an account at all.
  if (program.again) return 'The version for Windows must be installed again';
  if (!ways[program.way]) return 'The version for Windows is tried';
  // Some are only tried, and have no account.
  if (program.account === false) return t(ways[program.way](program));
  const says = program.signin || program.stays || program.expect === 'ask';
  const sign = program.why?.startsWith('It is not known') ? 'unknown' : program.expect;
  return [ways[program.way](program), says ? signIns[sign] : ''].filter(Boolean).map(t).join('. ');
}

/** Whether passwords are saved in this browser, or can be. Only Windows itself can open them. */
export const hasPasswords = ({ locked }) =>
  Boolean(locked?.some((path) => path.endsWith('\\Login Data')));

/** Whether a program and its data come along, after the choices of the person. */
export function programNow(program, choices) {
  const { keep, data } = { keep: program.keep, data: program.data, ...choices[program.id] };
  return { keep: keep !== false, data: keep !== false && data !== false };
}

/** What needs the most room, for the page before the last button. What was left out there stays in the
 * list, so that it can be taken back. `before` is the list that the page shows already. */
export const largest = (room, before = []) => {
  const now = room.items.slice(0, 5);
  const isIn = (all, one) => all.some((other) => idOf(other) === idOf(one));
  return before.length ? [...before, ...now.filter((one) => !isIn(before, one))].slice(0, 8) : now;
};
export const idOf = ({ kind, id, from }) => `${kind}:${id ?? lower(from)}`;

/** What the installer gets: only what the person has chosen. The rest stays as in its list. */
export const movingFor = ({ files, programs }) => ({
  files: Object.entries(files).map(([from, keep]) => ({ from, keep })),
  programs: Object.entries(programs).map(([id, choice]) => ({ id, ...choice })),
});

/** For the demo in the browser. */
export const sampleLook = {
  parts: [
    { number: 1, name: 'System Reserved', size: 52e6, kind: 'start', problem: null },
    {
      number: 2,
      name: '',
      size: 136e9,
      kind: 'windows',
      problem: null,
      back: false,
      list: {
        from: { drive: 'C' },
        files: ['Desktop', 'Documents', 'Pictures', 'Videos']
          .map((name) => ({ from: `C:\\Users\\Mona\\${name}`, keep: true }))
          .concat({ from: 'C:\\Projects', keep: true }),
        programs: [
          {
            id: 'sample-browser',
            name: 'Sample Browser',
            keep: true,
            data: true,
            way: 'linux',
            target: 'Sample Browser',
            expect: 'ask',
            locked: ['C:\\Users\\Mona\\Sample Browser\\User Data\\Default\\Login Data'],
          },
          {
            id: 'sample-tool',
            name: 'Sample Tool',
            keep: true,
            data: true,
            way: 'wine',
            expect: 'ready',
          },
        ],
      },
    },
    { number: 3, name: 'Data', size: 44e9, kind: 'files', problem: null },
    { number: 4, name: 'Work', size: 76e9, kind: 'files', problem: null },
  ],
  package: null,
};
export const sampleSizes = {
  'C:\\Users\\Mona\\Desktop': 2e8,
  'C:\\Users\\Mona\\Documents': 3e9,
  'C:\\Users\\Mona\\Pictures': 12e9,
  'C:\\Users\\Mona\\Videos': 9e9,
  'C:\\Projects': 4e9,
};
export const sampleRoom = (left) => {
  const items = Object.entries(sampleSizes)
    .filter(([from]) => !left.includes(from))
    .map(([from, bytes]) => ({ kind: 'file', from, bytes }))
    .sort((a, b) => b.bytes - a.bytes);
  const moving = items.reduce((sum, { bytes }) => sum + bytes, 0);
  const required = Math.max(16e9, 12e9 + moving * 1.02);
  return { required, available: 34e9, fits: required <= 34e9, moving, items, away: [], later: 6e9 };
};
export const sampleInside = (path) => ({
  items: ['Family', 'Travel'].map((name) => ({ from: `${path}\\${name}`, folder: true })),
  more: 0,
});
