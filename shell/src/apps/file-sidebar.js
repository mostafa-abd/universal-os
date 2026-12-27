/**
 * The sidebar of Files: Recents, the folders that the user keeps there, tags, saved searches,
 * disks and servers. Folders are dragged into it, up and down in it, and out of it.
 */
import { registerActions } from '../core/actions.js';
import { $$, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { symbol } from '../art/icons.js';
import { diskOf, folders, onFileMove } from '../data/folders.js';
import { asWritten, isGivenPlace } from '../data/given-names.js';
import {
  carryEntries,
  entryFor,
  entryOf,
  firstFavourites,
  placeOfEntry,
  putEntries,
} from '../data/sidebar-places.js';
import { allTags, colorOf, isGivenName } from '../data/tags.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item as menuItem, line } from '../shell/menu.js';
import { diskMenu, diskRows } from './file-disks.js';
import { openRows } from './file-rows.js';
import { tagActions } from './file-tags.js';
import { markOf } from './previews.js';
import { sidebarNav } from './ui.js';

let draw = () => {};

export const favourites = () => prefs.sidebarFavourites ?? firstFavourites;
const keep = (list) => {
  setPref('sidebarFavourites', list);
  draw();
};
export const isInSidebar = (place) => favourites().includes(entryOf(place));

export const hides = (id) => prefs.sidebarHides.includes(id);
export function toggleHidden(id) {
  const { sidebarHides: list } = prefs;
  setPref('sidebarHides', hides(id) ? list.filter((one) => one !== id) : [...list, id]);
  draw();
}

/* ---------- Drawing ---------- */

function row({ action = 'files:go', value, name, icon, selected, side, count, entry, own }) {
  const main = `<button ${on(action, value)} ${entry ? `data-favourite="${esc(entry)}"` : ''} ${selected ? 'aria-current="page"' : ''}>${icon}<span${asWritten(own)}>${esc(name)}</span>${count == null ? '' : `<small>${count}</small>`}</button>`;
  return side
    ? `<div class="nav-row">${main}<button class="nav-side" ${on(side.action, side.value)} aria-label="${esc(side.label)}" title="${esc(side.label)}">${symbol(side.icon, 2)}</button></div>`
    : main;
}

/** A group of rows. A click on its name folds it. */
function group(id, name, rows) {
  if (!rows.length) return '';
  const folded = prefs.sidebarFolded.includes(id);
  return `<h3><button class="nav-fold" ${on('files:fold', id)} aria-expanded="${!folded}"><span>${name}</span>${symbol('chevron', 2.6)}</button></h3>${folded ? '' : rows.map(row).join('')}`;
}

const plainRow = (place, current, more = {}) => ({
  value: place,
  name: folders[place].name,
  icon: symbol(markOf(place) ?? 'folder'),
  selected: place === current,
  own: isGivenPlace(place),
  ...more,
});

const tagRow = (tag, current) =>
  plainRow(`tag-${tag.id}`, current, {
    icon: `<i class="tag-ring ${colorOf(tag) ? '' : 'no-color'}" style="--color:${colorOf(tag) || 'transparent'}"></i>`,
    own: !isGivenName(tag),
  });

export function drawSidebar(current) {
  const fixed = (id) => folders[id] && !hides(id);
  const own = favourites()
    .map((entry) => [entry, placeOfEntry(entry)])
    .filter(([, place]) => place)
    .map(([entry, place]) => plainRow(place, current, { entry }));
  const searches = prefs.savedSearches
    .filter(({ id }) => folders[`saved-${id}`])
    .map(({ id }) => plainRow(`saved-${id}`, current));
  const shownTags = allTags().filter(({ id }) => fixed(`tag-${id}`));
  return sidebarNav(
    group('favorites', 'Favorites', [
      ...(fixed('start') ? [plainRow('start', current)] : []),
      ...(fixed('recents') ? [plainRow('recents', current)] : []),
      ...own,
    ]) +
      group('searches', 'Searches', searches) +
      group('locations', 'Locations', [
        ...(fixed('home') ? [plainRow('home', current)] : []),
        ...diskRows(current),
        ...(fixed('network') ? [plainRow('network', current)] : []),
        ...(fixed('trash') ? [plainRow('trash', current)] : []),
      ]) +
      (hides('tags')
        ? ''
        : group(
            'tags',
            'Tags',
            shownTags.map((tag) => tagRow(tag, current)),
          )),
  );
}

/* ---------- Changing it ---------- */

/** Puts folders into the sidebar, by their paths. */
export function addFavourites(paths, at) {
  keep(putEntries(favourites(), paths.map(entryFor), at));
}

const change = menuItem('Customize Sidebar…', 'settings:open', 'files');

function rowMenu(place, entry) {
  const disk = diskOf(place);
  if (disk && !entry && folders[place].path === `/disk:${disk.id}`) return diskMenu(disk.id);
  const own = place.startsWith('saved-');
  return (
    menuItem('Open', 'files:go', place) +
    openRows(place) +
    line +
    (own
      ? menuItem('Rename…', 'searches:rename', place) +
        menuItem('Delete Search', 'searches:delete', place, { icon: 'trash' })
      : place === 'recents'
        ? menuItem('Clear Recents', 'files:forget') + menuItem('Hide', 'files:hide-row', place)
        : place === 'trash'
          ? menuItem('Empty Trash…', 'files:empty-ask', '', {
              disabled: !folders.trash.items.length,
            }) + menuItem('Hide', 'files:hide-row', place)
          : entry
            ? menuItem('Remove from Sidebar', 'files:unfavourite', entry)
            : (place.startsWith('tag-') ? tagActions(place.slice(4)) : '') +
              menuItem('Hide', 'files:hide-row', place)) +
    line +
    change
  );
}

/* ---------- Dragging ---------- */

const ROWS = '.files .sidebar [data-favourite]';
const clearMarks = () =>
  $$(ROWS).forEach((node) => node.classList.remove('insert-before', 'insert-after'));

/** Where something would come into the list of favourites at this height, and the line there. */
function placeIn(sidebar, y, edge) {
  const nodes = $$('[data-favourite]', sidebar);
  clearMarks();
  for (const node of nodes) {
    if (node.matches('.held')) continue;
    const { top, bottom, height } = node.getBoundingClientRect();
    if (y < top || y > bottom) continue;
    const isUpper = y < top + height / 2;
    // In the middle of a row, files go into the folder itself.
    if (edge < 0.5 && Math.min(y - top, bottom - y) > height * edge) return null;
    node.classList.add(isUpper ? 'insert-before' : 'insert-after');
    return favourites().indexOf(node.dataset.favourite) + (isUpper ? 0 : 1);
  }
  return null;
}

/** For folders that are dragged over the sidebar: { at } between two rows, or null. */
export function favouriteAt({ clientX: x, clientY: y }, areFolders) {
  const inside = areFolders && document.elementFromPoint(x, y)?.closest('.files .sidebar');
  if (!inside) return (clearMarks(), null);
  const at = placeIn(inside, y, 0.24);
  return at === null ? null : { at };
}
export const dropFavourites = (paths, at) => (clearMarks(), addFavourites(paths, at));

/** A row follows the pointer up and down. Outside of the sidebar it is let go. */
function dragRow(event) {
  const node = event.target.closest('.files .sidebar [data-favourite]');
  if (!node || event.button || event.pointerType === 'touch') return;
  const { favourite } = node.dataset;
  const sidebar = node.closest('.sidebar');
  let at = null;
  let isAway = false;
  let moved = false;
  const move = (e) => {
    const dy = e.clientY - event.clientY;
    if (!moved && Math.hypot(e.clientX - event.clientX, dy) < 6) return;
    moved = true;
    const box = sidebar.getBoundingClientRect();
    isAway = e.clientX > box.right + 40 || e.clientX < box.left - 40;
    node.classList.add('held');
    node.classList.toggle('away', isAway);
    node.style.translate = isAway ? `${e.clientX - event.clientX}px ${dy}px` : `0 ${dy}px`;
    at = isAway ? (clearMarks(), null) : placeIn(sidebar, e.clientY, 0.5);
  };
  const end = (e) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    if (!moved) return;
    node.classList.remove('held', 'away');
    node.style.translate = '';
    clearMarks();
    const swallow = (click) => click.stopPropagation();
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, { capture: true }));
    if (e.type !== 'pointerup') return;
    if (isAway) keep(favourites().filter((one) => one !== favourite));
    else if (at !== null) keep(putEntries(favourites(), [favourite], at));
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
}

/** `redraw()` draws the window again. */
export function initSidebar({ redraw }) {
  draw = redraw;
  registerActions({
    'files:favourite': (place) => {
      const entry = entryOf(place);
      if (!entry) return;
      const list = favourites();
      keep(list.includes(entry) ? list.filter((one) => one !== entry) : [...list, entry]);
    },
    'files:unfavourite': (entry) => keep(favourites().filter((one) => one !== entry)),
    'files:hide-row': toggleHidden,
    'files:fold': (id) => {
      const { sidebarFolded: list } = prefs;
      setPref(
        'sidebarFolded',
        list.includes(id) ? list.filter((one) => one !== id) : [...list, id],
      );
      draw();
    },
    'files:first-favourites': () => {
      setPref('sidebarHides', []);
      keep(null);
    },
  });
  onFileMove((from, to) => {
    const list = prefs.sidebarFavourites;
    const next = list && carryEntries(list, from, to);
    if (next && next.join('\n') !== list.join('\n')) keep(next);
  });
  document.addEventListener('pointerdown', dragRow);
  addContextMenu('[data-of="files"] .sidebar [data-action="files:go"]', ({ dataset }) =>
    rowMenu(dataset.value, dataset.favourite),
  );
  addContextMenu('.start-folders [data-action="files:go"]', ({ dataset }) =>
    rowMenu(dataset.value),
  );
  addContextMenu('[data-of="files"] .sidebar nav', () => change);
}
