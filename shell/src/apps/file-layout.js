/**
 * What is around the files in the window: a second pane, the preview at the side, the path bar and
 * the status bar.
 */
import { esc, on } from '../core/dom.js';
import { prefs } from '../core/prefs.js';
import { symbol } from '../art/icons.js';
import { sayDate } from '../data/file-order.js';
import { folders, parentOf, titleOf } from '../data/folders.js';
import { freeOn } from '../data/free-space.js';
import { asWritten, isGivenPlace, nameTag } from '../data/given-names.js';
import { drawView } from './file-views.js';
import { about } from './file-looks.js';
import { kindOf, largePreview, markOf, smallPicture, tagWords } from './previews.js';

/* ---------- Panes ---------- */

const pane = (one, side, isFront) =>
  `<section class="file-pane ${isFront ? 'front' : ''}" data-key="pane-${side}-${one.place}" data-side="${side}" data-place="${one.place}" data-scroll="pane-${side}">${one.top ?? ''}${drawView(one)}</section>`;

/**
 * `panes` are one or two of them, and `front` says which one the keys work in. `chosen` are the
 * files that the preview is about. One pane alone is the body of the window itself.
 */
export function drawBody(panes, front, chosen) {
  if (panes.length === 1 && !prefs.filesPreview)
    return `${panes[0].top ?? ''}${drawView(panes[0])}`;
  const twoHeads = panes.length > 1;
  const parts = panes.map((one, side) => pane(one, side, side === front));
  return `<div class="file-panes ${twoHeads ? 'two' : ''}">${parts.join('')}${prefs.filesPreview ? preview(chosen) : ''}</div>`;
}

const fact = (name, value) =>
  value && value !== '--' ? `<div><dt>${name}</dt><dd>${value}</dd></div>` : '';

/** The preview at the side: a large picture, and below it what is known of the file. */
function preview(items) {
  const [item] = items;
  const now = new Date();
  const inside = !item
    ? '<p class="empty">Choose a file to see it here</p>'
    : items.length > 1
      ? `<b>${items.length} items</b>`
      : `<div class="preview-stage">${largePreview(item)}</div>${nameTag('h3', item, titleOf(item))}<small>${[kindOf(item), item.size].filter((one) => one && one !== '--').join(' · ')}</small><dl>${fact('Created', sayDate(item.created, now))}${fact('Modified', sayDate(item.modified, now))}${fact('Opened', sayDate(about.openedOf(item), now))}${fact('Tags', tagWords(item))}</dl>`;
  return `<aside class="file-preview" data-key="preview" aria-label="Preview">${inside}</aside>`;
}

/* ---------- Path bar and status bar ---------- */

const crumbIcon = (place) => symbol(markOf(place) ?? 'folder', 1.8);

/** The folders on the way to a place, and the file that is chosen there. */
export function drawPath(place, item) {
  const way = [place];
  while (parentOf(way[0])) way.unshift(parentOf(way[0]));
  const crumbs = way
    .filter((id) => folders[id])
    .map(
      (id) =>
        `<button ${on('files:go', id)} ${id === place && !item ? 'aria-current="page"' : ''}>${crumbIcon(id)}<span${asWritten(isGivenPlace(id))}>${esc(folders[id].name)}</span></button>`,
    );
  if (item && item.kind !== 'app')
    crumbs.push(
      `<span class="crumb">${smallPicture(item)}${nameTag('span', item, titleOf(item))}</span>`,
    );
  return `${crumbs.join(symbol('chevron', 2.4))}<button class="path-rest" ${on('files:go-to')} title="Type a path" aria-label="Type a path"></button>`;
}

const sizeSlider = (size) =>
  `<input type="range" class="icon-size" min="32" max="192" step="4" value="${size}" data-files-size aria-label="Size of the icons" title="Size of the icons" style="--value:${((size - 32) / 160) * 100}%">`;

/**
 * `text` is what the status bar says, `look` the look of the folder in front, and `end` the chosen
 * file with its folder: in a list it can be one inside the open folder.
 */
export function drawFooter({ place, end, text, look }) {
  const free = freeOn(place);
  const status = prefs.filesStatus
    ? `<div class="status-row"><small>${free}</small><span class="status">${text}</span><span class="status-end">${look.view === 'icons' && !folders[place].draw ? sizeSlider(look.size) : ''}</span></div>`
    : '';
  const path = prefs.filesPath
    ? `<nav class="path-bar" aria-label="Path">${drawPath(...end)}</nav>`
    : '';
  return path || status ? `<footer class="files-foot">${path}${status}</footer>` : '';
}
