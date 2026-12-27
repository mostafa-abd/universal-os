/** The start page of Files: the main folders, favorites, the files that were opened last, and disks. */
import { esc, on } from '../core/dom.js';
import { SYSTEM_DISK } from '../data/app-looks.js';
import { listDisks } from '../data/disks.js';
import { openedAt } from '../data/file-history.js';
import { addPlace, folders, refOf } from '../data/folders.js';
import { roomOn } from '../data/free-space.js';
import { asWritten, isGivenPlace } from '../data/given-names.js';
import { formatBytes } from '../data/home-files.js';
import { firstFavourites, placeOfEntry } from '../data/sidebar-places.js';
import { drawsThumbsAt } from '../data/thumbs.js';
import { diskTarget, placeOfDisk, systemDiskName } from './file-disks.js';
import { diskPicture } from './file-icons.js';
import { favourites } from './file-sidebar.js';
import { smallPicture } from './previews.js';

export const START = 'start';
const RECENT = 12;
/** A disk with less room than this part of it is shown as nearly full. */
const LITTLE = 0.1;

let fileButton = () => '';

/** The files that were opened last, the newest first. */
export const startItems = () =>
  [...(folders.recents?.items ?? [])]
    .sort((a, b) => (openedAt(b) ?? 0) - (openedAt(a) ?? 0))
    .slice(0, RECENT);
export const startRefs = () => startItems().map((item) => refOf('recents', item));

const section = (title, body) => (body ? `<section><h3>${title}</h3>${body}</section>` : '');

const folderTile = (place) => {
  const { name, look } = folders[place];
  const picture = smallPicture({ kind: 'folder', name, look, target: place });
  return `<button ${on('files:go', place)}>${picture}<span${asWritten(isGivenPlace(place))}>${esc(name)}</span></button>`;
};
const tiles = (places) =>
  places.length ? `<div class="start-folders">${places.map(folderTile).join('')}</div>` : '';

/** How much room is left, as a bar and in words. */
function roomText(place) {
  const room = roomOn(place);
  if (!room) return '';
  const { free, total } = room;
  const used = Math.min(100, Math.max(0, (1 - free / total) * 100));
  return `<i class="room ${free / total < LITTLE ? 'little' : ''}"><i style="width:${used.toFixed(1)}%"></i></i><small>${formatBytes(free)} of ${formatBytes(total)} free</small>`;
}
const diskTile = (id, name, picture, action, room) =>
  `<button data-disk="${id}" ${on(...action)}>${picture}<span><b dir="auto" data-ours>${name}</b>${room}</span></button>`;

function draw() {
  const main = firstFavourites.filter((place) => folders[place]);
  const own = favourites()
    .map(placeOfEntry)
    .filter((place) => place && !main.includes(place));
  const recent = startItems();
  drawsThumbsAt(64);
  const files = recent.map((item) => fileButton('recents', item)).join('');
  const disks = listDisks().map((disk) =>
    diskTile(
      disk.id,
      esc(disk.name),
      diskPicture(disk),
      diskTarget(disk),
      disk.state === 'ready' ? roomText(placeOfDisk(disk.id)) : `<small>${esc(disk.note)}</small>`,
    ),
  );
  const system = diskTile(
    SYSTEM_DISK,
    systemDiskName(),
    diskPicture(),
    ['files:go', 'home'],
    roomText('home'),
  );
  return `<div class="start-place" data-key="start">${section('Folders', tiles(main))}${section(
    'Favorites',
    tiles(own),
  )}${section(
    'Recent Files',
    files
      ? `<div class="file-grid" style="--icon:64px;--text-size:13px">${files}</div>`
      : '<p>Files that you open are listed here.</p>',
  )}${section('Disks', `<div class="start-disks">${system}${disks.join('')}</div>`)}</div>`;
}

/** `button(place, item)` draws one file. */
export function initStart({ button }) {
  fileButton = button;
  const status = () => {
    const count = startItems().length;
    return count === 1 ? '1 recent file' : `${count} recent files`;
  };
  addPlace(START, { name: 'Start', mark: 'gallery', look: START, draw, status });
}
