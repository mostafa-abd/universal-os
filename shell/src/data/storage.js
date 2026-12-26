/** What takes the room on a disk, and what a disk can become. Nothing here needs the screen. */
import { numberText } from '../core/region.js';
import { formatBytes } from './home-files.js';

/** [id, name, color, what is in it, action of its button, what the action gets, its words] */
export const kinds = [
  ['apps', 'Apps', '#0a84ff', 'Apps from Flathub with their data', 'store:open', '', 'Store…'],
  ['windows', 'Windows apps', '#5ac8fa', 'Windows programs with their spaces'],
  ['android', 'Android', '#30d158', 'Android with its apps and data'],
  ['pictures', 'Photos', '#ffcc00', 'Pictures in all your folders', 'files:go', 'pictures', 'Show'],
  ['videos', 'Videos', '#ff9f0a', 'Films in all your folders', 'files:go', 'videos', 'Show'],
  ['music', 'Music', '#ff2d55', 'Songs in all your folders', 'files:go', 'music', 'Show'],
  ['documents', 'Documents', '#af52de', 'All your other files', 'files:go', 'documents', 'Show'],
  [
    'downloads',
    'Downloads',
    '#ac8e68',
    'Files that you downloaded from the internet',
    'files:go',
    'downloads',
    'Show',
  ],
  ['trash', 'Trash', '#8e8e93', 'Deleted, but still using space', 'files:empty-ask', '', 'Empty…'],
  ['data', 'App data', '#64d2ff', 'Settings, mails and accounts of apps and of the browser'],
  [
    'cache',
    'Temporary files',
    '#98989d',
    'Copies that apps create again',
    'dock:open',
    'cleaner',
    'Clean Up…',
  ],
  [
    'system',
    'Universal OS',
    '#6e6e73',
    'The system, and the versions it keeps so that you can return to them',
  ],
];

/** The kinds with something in them, the largest first and the system last. */
export function shares({ parts, disk }) {
  const rows = kinds
    .map(([id, name, color, about, action, value, label]) => ({
      id,
      name,
      color,
      about,
      action,
      value,
      label,
      size: parts[id] ?? 0,
    }))
    .filter(({ size }) => size > 0);
  rows.sort((a, b) => (a.id === 'system') - (b.id === 'system') || b.size - a.size);
  return rows.map((row) => ({ ...row, part: disk ? (row.size / disk) * 100 : 0 }));
}

const YEAR = 365 * 24 * 3600;

/** `way` is "size", or "old" for what nobody opened for a year. */
export function bigFiles(files, way, now = Date.now() / 1000) {
  if (way !== 'old') return files;
  return files.filter(({ time }) => now - time > YEAR).sort((a, b) => a.time - b.time);
}

/** What goes away when only the first of each group stays. */
export const wasted = (twins) =>
  twins.reduce((sum, { size, files }) => sum + size * (files.length - 1), 0);

/* ---------- Disks ---------- */

const formats = {
  btrfs: 'Btrfs',
  ext4: 'ext4',
  ext3: 'ext3',
  ext2: 'ext2',
  vfat: 'FAT32',
  exfat: 'exFAT',
  ntfs: 'NTFS',
  apfs: 'APFS (Mac)',
  hfsplus: 'Mac OS Extended',
  iso9660: 'Disc',
  udf: 'Disc',
  xfs: 'XFS',
  f2fs: 'F2FS',
  swap: 'Memory on disk',
  crypto_LUKS: 'Encrypted',
  BitLocker: 'BitLocker',
};
export const formatName = (format) => (format ? (formats[format] ?? format) : 'Empty');

/** What a new disk can be, in the order in which most people need it. */
export const newFormats = [
  ['exfat', 'exFAT', 'For Windows, Mac and Linux. Suitable for almost every USB stick'],
  ['fat', 'FAT32', 'For cars, cameras and televisions. No file can be larger than 4 GB'],
  ['ntfs', 'NTFS', 'For Windows. A Mac can only read it'],
  ['ext4', 'ext4', 'For Linux only. Keeps all access rights of files'],
];

/**
 * Whether a disk or a part is still the one that was asked about. The next stick that is plugged in
 * gets the same "/dev/sdb". A part has its disk in `on`.
 */
export function isSame(one, other) {
  if (!one || !other) return false;
  const signs = ['device', 'drive', 'name', 'format', 'size'];
  if (signs.some((sign) => one[sign] !== other[sign])) return false;
  if (one.on || other.on) return isSame(one.on, other.on);
  const parts = ({ parts: list = [] }) =>
    JSON.stringify(list.map((part) => signs.map((sign) => part[sign])));
  return parts(one) === parts(other);
}

export const isLoose = ({ kind }) => kind === 'usb' || kind === 'card';

const kindNames = {
  usb: 'USB',
  card: 'Memory card',
  ssd: 'SSD',
  disk: 'Hard disk',
  disc: 'Disc drive',
};

export const aboutDisk = ({ kind, size, system }) =>
  [kindNames[kind], formatBytes(size), system ? 'this system' : ''].filter(Boolean).join(' · ');

const wearText = (used) =>
  used == null ? '' : `${Math.max(0, 100 - used)}% of its expected life is left`;

/** One line about the health, or an empty string when the disk says nothing about itself. */
export function healthLine(health) {
  if (!health) return '';
  const words = {
    good: 'Healthy',
    worn: `${health.broken} damaged places. Copy important files to another disk`,
    bad: 'This disk is failing. Copy all important files now',
  };
  const more = [
    wearText(health.used),
    health.hours ? `on for ${numberText(health.hours)} hours` : '',
    health.warm ? `${health.warm} °C` : '',
  ];
  return [words[health.state], ...more].filter(Boolean).join(' · ');
}

/** What the last check of the system's disk found. */
export function checkText(check) {
  if (!check)
    return 'Reads everything on it and compares it with its checksums. It has not been done yet';
  if (check.state === 'running') return `Checking… ${formatBytes(check.read)} read so far`;
  const what = check.lost
    ? `${check.lost} places are damaged. Copy important files and replace the disk`
    : check.errors
      ? `${check.errors} errors were found and repaired`
      : 'No problems were found';
  return check.state === 'finished' ? `${what} (${check.when})` : 'The last check was stopped';
}
