/** Pictures of files, small as an icon and large as a preview. */
import { esc } from '../core/dom.js';
import { t } from '../core/language.js';
import { fileIcon, folderIcon } from '../art/icons.js';
import { appLook, fileLook, folderLook } from '../art/look-icons.js';
import { symbols } from '../art/symbols.js';
import { thumbnail } from '../art/wallpapers.js';
import { appName, firstIcon, iconFor } from '../data/apps.js';
import { findApp } from '../data/catalog.js';
import { familyOf } from '../data/file-families.js';
import { diskOf, folders, isLoaded, textOf, titleOf } from '../data/folders.js';
import { endOf, fileUrl } from '../data/home-files.js';
import { nameTag } from '../data/given-names.js';
import { thumbOf, waitForThumb } from '../data/thumbs.js';
import { drawable, readLook } from '../data/looks.js';
import { markOfPath } from '../data/places.js';
import { colorOf, isGivenName, tagsOf } from '../data/tags.js';

/** What people call these files. */
const words = {
  PDF: 'PDF document',
  DOC: 'Word document',
  DOCX: 'Word document',
  XLS: 'Excel spreadsheet',
  XLSX: 'Excel spreadsheet',
  EPUB: 'E-book',
  ...Object.fromEntries(['TTF', 'OTF', 'WOFF', 'WOFF2'].map((end) => [end, 'Font'])),
};
const byFamily = {
  picture: (end) => `${end} image`,
  video: (end) => `${end} video`,
  audio: (end) => `${end} audio`,
  archive: (end) => `${end} archive`,
  sheet: () => 'Spreadsheet',
  slides: () => 'Presentation',
};
const kinds = {
  launcher: () => 'App shortcut',
  folder: () => 'Folder',
  installer: (end) => (end === 'APK' ? 'Android app' : 'Windows app'),
  picture: (end) => `${end || 'PNG'} image`,
  audio: (end) => `${end} audio`,
  video: (end) => `${end} video`,
  text: (end) => (end && end !== 'TXT' ? `${end} text` : 'Plain text'),
  file: (end) =>
    words[end] ?? (byFamily[familyOf({ name: `a.${end}` })] ?? (() => 'Document'))(end),
  app: () => 'Application',
};

/** What a file is, in words. The end of its name is plain letters and digits. */
export const kindOf = (item) =>
  item.alias
    ? 'Alias'
    : item.lock
      ? `Folder with a password${item.lock === 'open' ? ', unlocked' : ''}`
      : kinds[item.kind](endOf(item.name));

/** Colors of file icons, by the end of the name or the kind. */
const colors = {
  PDF: '#d8352a',
  ODT: '#1c7fd6',
  DOC: '#1c7fd6',
  DOCX: '#1c7fd6',
  ODS: '#23803c',
  XLS: '#23803c',
  XLSX: '#23803c',
  ODP: '#d9681e',
  PPT: '#d9681e',
  PPTX: '#d9681e',
  ZIP: '#a07a1c',
  RAR: '#a07a1c',
  '7Z': '#a07a1c',
  TAR: '#a07a1c',
  GZ: '#a07a1c',
  XZ: '#a07a1c',
  audio: '#e0304f',
  video: '#d9541e',
  text: '#6b6f78',
  file: '#6b6f78',
};

const marks = { music: 'note', videos: 'play' };
const plainFolder = /^folder-/;
/** The symbol of a folder that every user has, or of a disk. Other folders carry none. */
export function markOf(place) {
  if (!place || plainFolder.test(place)) return null;
  if (folders[place]?.mark) return folders[place].mark;
  if (place.startsWith('disk-')) {
    const { disc, image } = diskOf(place) ?? {};
    return disc || image ? 'disc' : 'disk';
  }
  return marks[place] ?? place;
}

/** Installers are for Windows, unless their name ends like this. */
const installers = {
  APK: {
    color: '#2f9e62',
    about: 'Runs in the Android space of this computer. Not every app works.',
  },
  DEB: { color: '#b5305a', about: 'Installs a program for Linux, after asking for your password.' },
  EXE: {
    color: '#0a6ae0',
    about: 'Runs through Wine, in a space of its own. Not every program works.',
  },
};
const labelOf = ({ name }) => (endOf(name) in installers ? endOf(name) : 'EXE');

/** The small arrow of an alias, at the lower left corner of its icon. */
const arrow =
  '<g><rect x="2.500" y="41.500" width="20" height="20" rx="6" fill="#fff" stroke="#000" stroke-opacity=".22" stroke-width=".8"/><path d="M8 57.500c0-5 2.600-7.700 8-7.700m-3.600-4L16.600 49.800l-4.200 4" fill="none" stroke="#2b2d33" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/></g>';

const withArrow = (picture) => withSign(picture, arrow);
function withSign(picture, sign) {
  if (picture.startsWith('<svg')) return picture.replace(/<\/svg>\s*$/, `${sign}</svg>`);
  const source = /\ssrc="([^"]*)"/.exec(picture)?.[1];
  return `<svg class="icon" viewBox="0 0 64 64" aria-hidden="true"><image href="${source}" width="64" height="64"/>${sign}</svg>`;
}

/** The sign of a folder with a password, at the lower right corner. An open one has an open lock. */
const locks = {
  locked: ['#2b2d33', 'M48.300 51v-2.300a3.700 3.700 0 0 1 7.400 0V51'],
  open: ['#1f8f45', 'M48.300 51v-3.300a3.700 3.700 0 0 1 7.200-1.200'],
};
export function withLock(picture, state) {
  const [color, bow] = locks[state] ?? locks.locked;
  const sign = `<g><circle cx="52" cy="51" r="10.500" fill="#fff" stroke="#000" stroke-opacity=".22" stroke-width=".8"/><rect x="46.300" y="50.500" width="11.400" height="7.600" rx="2" fill="${color}"/><path d="${bow}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/></g>`;
  return withSign(picture, sign);
}

/** An alias looks like its original, with an arrow. So does an app that lies in a folder. */
export function smallPicture(item) {
  const picture = plainPicture(item);
  if (item.alias || item.kind === 'launcher') return withArrow(picture);
  return item.lock ? withLock(picture, item.lock) : picture;
}

/** The icon that the user gave to the item, or its first one. */
function plainPicture(item) {
  const look = readLook(item.look);
  if (!look) return firstPicture(item);
  const first = () => firstPicture(item);
  if (item.kind === 'folder')
    return folderLook(drawable(look), first, symbols[markOf(item.target)]);
  if (item.kind === 'launcher')
    return appLook(drawable(look), (color) => firstIcon(item.target, color));
  return fileLook(drawable(look), first, item.label?.slice(0, 4));
}

export function firstPicture(item) {
  if (item.kind === 'launcher') return iconFor(item.target);
  if (item.kind === 'folder') return folderIcon(markOfPath(item.path) ?? markOf(item.target));
  if (item.kind === 'app') return iconFor(item.target);
  if (item.kind === 'installer') return fileIcon(labelOf(item), installers[labelOf(item)].color);
  if (item.kind === 'picture' && !item.path) return `<img src="${thumbnail(item.target)}" alt="">`;
  const thumb = thumbOf(item);
  if (thumb) return thumb;
  const label = item.label || (item.kind === 'text' ? 'TXT' : '');
  return waitForThumb(
    item,
    fileIcon(label.slice(0, 4), item.color ?? colors[label] ?? colors[item.kind]),
  );
}

/** The color of a tag. One without a color is a ring. */
export const tagDot = (tag) =>
  `<i class="tag ${colorOf(tag) ? '' : 'no-color'}" style="--color:${colorOf(tag) || 'transparent'}"></i>`;
/** More of them would leave no room for the name. */
const MOST_DOTS = 3;
/** The dots of a file, beside its name. */
export function tagDots(item) {
  const all = tagsOf(item);
  if (!all.length) return '';
  const names = all.map((tag) => (isGivenName(tag) ? t(tag.name) : tag.name)).join(', ');
  return `<i class="tag-dots" role="img" aria-label="${esc(names)}" title="${esc(names)}" translate="no">${all.slice(0, MOST_DOTS).map(tagDot).join('')}</i>`;
}
/** The name of a tag. What people wrote themselves is not translated. */
export const tagName = (tag) =>
  isGivenName(tag) ? tag.name : `<span dir="auto" translate="no">${esc(tag.name)}</span>`;
export const tagWords = (item) =>
  tagsOf(item)
    .map((tag) => `<span class="tag-word">${tagName(tag)}</span>`)
    .join(', ');

/** How much is in a folder. Nobody knows it of a locked one. */
export const countItems = ({ target: place, lock }) => {
  if (lock === 'locked') return 'Locked';
  if (!place || !isLoaded(place)) return '--';
  const count = folders[place].items.length;
  return `${count} item${count === 1 ? '' : 's'}`;
};

function detailOf(item) {
  if (item.kind === 'folder') return countItems(item);
  if (item.kind === 'app') return 'Universal OS';
  if (item.kind === 'launcher') return `Opens ${appName(item.target)}`;
  if (item.kind !== 'installer') return item.size;
  return item.path
    ? `${item.size}<br>${installers[labelOf(item)].about}`
    : `${findApp(item.target).name} · ${item.size}`;
}

export function largePreview(item) {
  if (item.kind === 'picture') {
    const source = item.path ? esc(fileUrl(item.path)) : thumbnail(item.target);
    return `<img class="photo" src="${source}" alt="${esc(item.name)}">`;
  }
  if (item.kind === 'video')
    return `<video class="photo" src="${esc(fileUrl(item.path))}" controls preload="metadata"></video>`;
  if (item.kind === 'audio')
    return `<div class="plain">${smallPicture(item)}<div>${nameTag('h2', item, item.name)}<p>${kindOf(item)}<br>${item.size}</p><audio src="${esc(fileUrl(item.path))}" controls preload="metadata"></audio></div></div>`;
  if (item.kind === 'text' || item.text)
    return `<div class="sheet ${item.path ? 'raw' : ''}">${esc(textOf(item) ?? 'Reading…')}</div>`;
  if (item.table)
    return `<div class="sheet"><table>${item.table.map((cells) => `<tr>${cells.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</table></div>`;
  if (item.video) return '<div class="video"><span></span><small>Sample video</small></div>';
  const art = item.kind === 'installer' && !item.path ? iconFor(item.target) : smallPicture(item);
  return `<div class="plain">${art}<div>${nameTag('h2', item, titleOf(item))}<p>${kindOf(item)}<br>${detailOf(item)}</p></div></div>`;
}
