/**
 * The views of Files: icons, a list with columns, columns side by side, and a gallery. A view is
 * made for a pane, { place, look, open, chosen }. `open` has the folders whose content the list
 * shows below them.
 */
import { esc, on } from '../core/dom.js';
import { along } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { symbol } from '../art/icons.js';
import { columns, columnTracks, groupFiles, sayDate } from '../data/file-order.js';
import { folders, isLoaded, parentOf, placeOf, refOf, titleOf, wayOf } from '../data/folders.js';
import { formatBytes } from '../data/home-files.js';
import { nameTag } from '../data/given-names.js';
import { drawsThumbsAt } from '../data/thumbs.js';
import { CLOSED } from '../data/vaults.js';
import { about, shownItems } from './file-looks.js';
import { kindOf, largePreview, tagDots, tagWords } from './previews.js';
import { closedView } from './vault.js';

let fileButton = () => '';
let findItem = () => null;
/** `button(place, item, extra)` draws one file, which the desktop does too. */
export const initViews = (hooks) => ({ button: fileButton, find: findItem } = hooks);

/* ---------- What is shown ---------- */

/** Every row of a view in its order: [{ title, rows: [{ place, item, depth }] }]. */
function groupsOf({ place, look, open }) {
  const isList = look.view === 'list';
  const rowsIn = (id, items, depth) =>
    items.flatMap((item) => {
      const row = { place: id, item, depth };
      const inside = isList && canUnfold(item) && open?.has(item.target) ? item.target : null;
      // A folder that leads into itself through an alias would never end.
      return inside && folders[inside] && depth < 24
        ? [row, ...rowsIn(inside, shownItems(inside, look), depth + 1)]
        : [row];
    });
  const items = shownItems(place, look);
  const isGrouped = ['icons', 'list', 'gallery'].includes(look.view);
  return groupFiles(items, isGrouped ? look.group : 'none', about).map(
    ({ title, items: some }) => ({
      title,
      rows: rowsIn(place, some, 0),
    }),
  );
}
export const canUnfold = ({ kind, alias, target, lock }) =>
  kind === 'folder' && !alias && Boolean(target) && lock !== 'locked';

/** The references of everything that a pane shows, in its order. */
export const orderOf = (pane) =>
  groupsOf(pane).flatMap(({ rows }) => rows.map(({ place, item }) => refOf(place, item)));

/** The folders that a pane shows, which have to be read again when it comes to the front. */
export const placesOf = ({ place, look, open }) =>
  look.view === 'list' ? [place, ...[...(open ?? [])].filter((id) => folders[id])] : [place];

/* ---------- Icons ---------- */

const gridStyle = ({ size, text, gap }) =>
  `style="--icon:${size}px;--text-size:${text}px;--gap:${Math.round((gap / 100) * 28)}px"`;

const heading = (title) => (title ? `<h4 class="file-group">${esc(title)}</h4>` : '');

function icons(pane) {
  const { look } = pane;
  return groupsOf(pane)
    .map(
      ({ title, rows }) =>
        `${heading(title)}<div class="file-grid ${look.beside ? 'beside' : ''}" ${gridStyle(look)}>${rows
          .map(({ place, item }) => fileButton(place, item, look.beside ? detail(item) : ''))
          .join('')}</div>`,
    )
    .join('');
}

const detail = (item) =>
  `<small>${item.kind === 'folder' ? kindOf(item) : esc(item.size ?? kindOf(item))}</small>`;

/* ---------- The list ---------- */

const sizeText = (item) => {
  const bytes = about.sizeOf(item);
  return bytes == null ? '--' : formatBytes(bytes);
};
/** What a column says about a file. */
const cells = {
  modified: ({ modified, created }) =>
    sayDate(modified ?? created, new Date(), prefs.filesRelativeDates),
  created: ({ created }) => sayDate(created, new Date(), prefs.filesRelativeDates),
  opened: (item) => sayDate(about.openedOf(item), new Date(), prefs.filesRelativeDates),
  size: sizeText,
  kind: kindOf,
  tag: (item) => tagDots(item) + tagWords(item),
  where: (item, place) => esc(wayOf(place, item)),
};

const arrowOf = ({ sort, down }, id) => (sort === id ? symbol(down ? 'down' : 'up', 2.4) : '');

function head({ look }) {
  const cell = (id, name, still) =>
    `<span class="head-cell ${columns[id]?.end ? 'end' : ''}" data-column="${id}">${
      still
        ? `<b>${name}</b>`
        : `<button ${on('files:sort', id)} aria-label="Sort by ${name}" ${look.sort === id ? `aria-pressed="true"` : ''}><b>${name}</b>${arrowOf(look, id)}</button>`
    }<i class="grip" data-grip="${id}"></i></span>`;
  return `<div class="list-head">${cell('name', 'Name')}${look.columns
    .filter((id) => columns[id])
    .map((id) => cell(id, columns[id].name, columns[id].still))
    .join('')}</div>`;
}

function list(pane) {
  const { look, open } = pane;
  const shown = look.columns.filter((id) => columns[id]);
  const row = ({ place, item, depth }) => {
    const twisty = canUnfold(item)
      ? `<i class="twisty ${open?.has(item.target) ? 'open' : ''}" ${on('files:unfold', item.target)}>${symbol('chevron', 2.6)}</i>`
      : '<i class="twisty"></i>';
    const more = shown
      .map(
        (id) => `<small class="${columns[id].end ? 'end' : ''}">${cells[id](item, place)}</small>`,
      )
      .join('');
    const start = `<i class="row-start" style="--depth:${depth}">${twisty}</i>`;
    return fileButton(place, item, more, start);
  };
  const style = `style="--tracks:${columnTracks(shown, look.widths)};--icon:${look.rows ?? 20}px;--text-size:${look.text}px"`;
  return `<div class="file-table" ${style}>${head(pane)}${groupsOf(pane)
    .map(
      ({ title, rows }) =>
        `${heading(title)}<div class="file-list">${rows.map(row).join('')}</div>`,
    )
    .join('')}</div>`;
}

/* ---------- Columns and gallery ---------- */

const picked = ({ place, chosen }) => {
  const { lead } = chosen;
  return lead && placeOf(lead) === place ? findItem(lead) : null;
};

const facts = (item) =>
  `${nameTag('b', item, titleOf(item))}<small>${[kindOf(item), item.size].filter((one) => one && one !== '--').join(' · ')}</small>`;

function columnView(pane) {
  const { place, look, chosen } = pane;
  const path = [place];
  while (parentOf(path[0])) path.unshift(parentOf(path[0]));
  const lead = picked(pane);
  const column = (id, i) =>
    `<div class="column" data-scroll="column-${i}" data-place="${id}">${shownItems(id, look)
      .map((item) => {
        const inPath = item.kind === 'folder' && item.target === path[i + 1];
        const html = fileButton(id, item, item.kind === 'folder' ? symbol('chevron', 2) : '');
        return inPath ? html.replace('class="file', 'class="file in-path') : html;
      })
      .join('')}</div>`;
  const preview =
    chosen.refs.length > 1
      ? `<div class="column preview"><b>${chosen.refs.length} items</b></div>`
      : lead && lead.kind !== 'folder'
        ? `<div class="column preview">${largePreview(lead)}${facts(lead)}</div>`
        : '';
  return `<div class="file-columns" style="--text-size:${look.text}px">${path.map(column).join('')}${preview}</div>`;
}

function gallery(pane) {
  const rows = groupsOf(pane).flatMap(({ rows: some }) => some);
  const shown = picked(pane) ?? rows[0].item;
  return `<div class="file-gallery"><div class="stage-view">${largePreview(shown)}</div><div class="stage-name">${facts(shown)}</div><div class="film">${rows.map(({ place, item }) => fileButton(place, item)).join('')}</div></div>`;
}

const views = { icons, list, columns: columnView, gallery };

/** What stands there when a folder has nothing to list. */
function emptyText(place) {
  const { error, virtual, empty, path } = folders[place];
  if (error === CLOSED) return closedView(path);
  if (error) return esc(error);
  if (virtual) return esc(empty ?? 'Nothing here');
  return isLoaded(place) ? 'No items' : 'Opening…';
}

let drawn = null;
/** The pane whose files are drawn at this moment, or null when it is not the window of Files. */
export const drawnPane = () => drawn;

export function drawView(pane) {
  drawn = pane;
  try {
    return drawFiles(pane);
  } finally {
    drawn = null;
  }
}

function drawFiles(pane) {
  const { place, look } = pane;
  // Some places draw themselves, such as Network.
  if (folders[place].draw) return folders[place].draw();
  const isEmpty = !shownItems(place, look).length;
  if (isEmpty && (look.view !== 'columns' || folders[place].error || folders[place].virtual))
    return `<p class="empty">${emptyText(place)}</p>`;
  drawsThumbsAt(look.view === 'icons' ? look.size : 0);
  return (views[look.view] ?? icons)(pane);
}

/* ---------- Moving with the keys ---------- */

/** The nearest icon in the direction of an arrow key. On the desktop they can lie anywhere. */
export function nearest(nodes, from, key) {
  const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
    key
  ];
  const middle = (node) => {
    const { left, top, width, height } = node.getBoundingClientRect();
    return [left + width / 2, top + height / 2];
  };
  const here = middle(from);
  let best = null;
  for (const node of nodes) {
    const there = middle(node);
    const [dx, dy] = [there[0] - here[0], there[1] - here[1]];
    const ahead = dx * x + dy * y;
    const far = ahead + 2 * Math.abs(dx * y + dy * x);
    if (ahead > 2 && (!best || far < best.far)) best = { node, far };
  }
  return best?.node ?? null;
}

/** The file beside another one on the page, for an arrow key. Rows can be of any length. */
export function neighbour(nodes, from, key) {
  const boxes = nodes.map((node) => node.getBoundingClientRect());
  const index = nodes.indexOf(from);
  if (index < 0) return null;
  const side = along(key);
  if (side) return nodes[index + side] ?? null;
  const here = boxes[index];
  const way = key === 'ArrowUp' ? -1 : 1;
  const middle = here.left + here.width / 2;
  let best = null;
  boxes.forEach((box, i) => {
    const down = way * (box.top - here.top);
    if (down <= 1) return;
    const aside = Math.abs(box.left + box.width / 2 - middle);
    if (!best || down < best.down - 1 || (down < best.down + 1 && aside < best.aside))
      best = { node: nodes[i], down, aside };
  });
  return best?.node ?? null;
}
