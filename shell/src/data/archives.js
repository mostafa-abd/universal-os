/** What the shell knows about archives. The work itself is done by system/src/archives. */

/** Files that a double click opens as an archive. A part of a larger one opens all of it. */
const ARCHIVE =
  /\.(zip|rar|7z|tar|tgz|tbz2?|txz|tzst|taz|tlz|gz|bz2|xz|zst|lzma|z|iso|cab|rpm|lzh|lha|arj|cpio|xar|wim|cbz|cbr|001|r\d\d|z\d\d)$/i;
/** These are archives too, but another app opens them. */
const INSIDE = /\.(jar|war|apk|deb|xpi|ipa|epub|docx|xlsx|pptx|od[tsp]|msi|pkg)$/i;

export const isArchive = (name) => ARCHIVE.test(name);
export const hasInside = (name) => INSIDE.test(name);

/** The same name that the bridge gives to a folder for an archive: "Photos.tar.gz" is "Photos". */
export function baseName(name) {
  const base = name
    .replace(/\.(part\d+\.rar|r\d\d|z\d\d|\d{3})$/i, '')
    .replace(ARCHIVE, '')
    .replace(INSIDE, '')
    .replace(/\.tar$/i, '')
    .replace(/^\.+/, '')
    .trim();
  return base || 'Archive';
}

/** `password` and `parts` say what a format can do, and `hides` whether names can be secret. */
export const formats = [
  { id: 'zip', name: 'ZIP', password: true, parts: true },
  { id: 'rar', name: 'RAR', password: true, parts: true, hides: true },
  { id: '7z', name: '7z', password: true, parts: true, hides: true },
  { id: 'tar.gz', name: 'tar.gz' },
  { id: 'tar.xz', name: 'tar.xz' },
  { id: 'tar.zst', name: 'tar.zst' },
];
export const formatOf = (id) => formats.find((format) => format.id === id) ?? formats[0];

export const levels = [
  [0, 'Fast'],
  [1, 'Normal'],
  [2, 'Smallest'],
];

export const partSizes = [
  [0, 'One file'],
  [10e6, 'Parts of 10 MB'],
  [25e6, 'Parts of 25 MB'],
  [100e6, 'Parts of 100 MB'],
  [700e6, 'Parts of 700 MB'],
  // FAT32 takes no larger files.
  [4e9, 'Parts of 4 GB'],
];

/** The suggested name for a new archive. A folder can have a dot in its name, "v1.2". */
export const nameFor = (items) =>
  items.length === 1
    ? items[0].kind === 'folder'
      ? items[0].name
      : items[0].name.replace(/(.)\.[^.]+$/, '$1')
    : 'Archive';

/** Why these options do not work, or nothing. */
export function problemOf({ name, format, password, again }) {
  if (!name) return 'Enter a name first.';
  if (name.startsWith('.') || name.includes('/'))
    return 'A name cannot begin with a dot or contain a slash.';
  if (!password) return '';
  if (password !== again) return 'The two passwords are not the same.';
  if (format === 'zip' && !/^[ -~]{1,99}$/.test(password))
    return 'In a ZIP file, a password can only contain Latin letters, digits and symbols. 7z accepts all characters.';
  return '';
}

/** Something so small that becomes so large is worth a question. */
export const isBomb = ({ size, packed }) => size > 5e9 && size > packed * 200;

/** "About 2 minutes left", or nothing while nobody can know it. */
export function timeLeft(percent, seconds) {
  if (!percent || percent < 2 || seconds < 3) return '';
  return leftText((seconds / percent) * (100 - percent));
}

/** So many seconds, as precise as a guess can be. */
export function leftText(left) {
  if (left < 8) return 'A few seconds left';
  if (left < 55) return `About ${Math.ceil(left / 10) * 10} seconds left`;
  const minutes = Math.round(left / 60);
  if (minutes < 2) return 'About a minute left';
  if (minutes < 60) return `About ${minutes} minutes left`;
  const hours = Math.round(minutes / 60);
  return hours < 2 ? 'About an hour left' : `About ${hours} hours left`;
}

const ofKeyboard = { us: 'en', ara: 'ar' };
/** The languages of the user, for the guess how old names are written. */
export const languagesOf = (layouts, languages) =>
  [
    ...new Set([
      ...layouts.map((layout) => ofKeyboard[layout] ?? layout),
      ...languages.map((language) => language.split('-')[0].toLowerCase()),
    ]),
  ].join(' ');

/** The folders on the way: "a/b" gives [["", name], ["a", "a"], ["a/b", "b"]]. */
export function wayInside(name, folder) {
  const steps = folder ? folder.split('/') : [];
  return [['', name], ...steps.map((step, i) => [steps.slice(0, i + 1).join('/'), step])];
}

/** What was left out, in one sentence, or nothing. */
export function leftOut({ missed = [], unsafe = 0 }) {
  const count = (number, one, many) => (number === 1 ? one : `${number} ${many}`);
  const parts = [];
  if (missed.length)
    parts.push(
      missed.length === 1
        ? `“${missed[0]}” is damaged and was left out`
        : `${missed.length} damaged items were left out`,
    );
  if (unsafe)
    parts.push(
      `${count(unsafe, 'One link that leads', 'links that lead')} to other places ${unsafe === 1 ? 'was' : 'were'} left out`,
    );
  return parts.length ? `${parts.join('. ')}.` : '';
}

/** What a look into an archive shows where there is no system. */
export const sample = {
  about: {
    id: 1,
    name: 'Holiday.zip',
    base: 'Holiday',
    parts: 1,
    folders: 2,
    files: 5,
    size: 14_830_000,
    packed: 12_100_000,
    locked: false,
    needsPassword: false,
    damaged: false,
    names: null,
  },
  items: [
    ['Pictures', 'folder', 0],
    ['Pictures/Beach.jpg', 'picture', 4_200_000],
    ['Pictures/Old town.jpg', 'picture', 3_900_000],
    ['Pictures/Harbour.jpg', 'picture', 5_100_000],
    ['Tickets', 'folder', 0],
    ['Tickets/Train.pdf', 'file', 1_620_000],
    ['List.txt', 'text', 10_000],
  ].map(([path, kind, bytes]) => ({
    path,
    kind,
    bytes,
    name: path.slice(path.lastIndexOf('/') + 1),
    modified: Date.UTC(2026, 6, 14, 9, 30),
  })),
};

/** The same answers that the bridge gives, about the sample. */
export const sampleList = (folder) =>
  sample.items.filter(({ path, name }) => path === (folder ? `${folder}/${name}` : name));
export const sampleFind = (words) =>
  sample.items.filter(({ name }) => name.toLowerCase().includes(words.toLowerCase()));
