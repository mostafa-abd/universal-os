/**
 * How the files of a folder are arranged: the buttons and menus for the view, the order and the
 * groups, the heads of the list's columns, and the View Options of a folder.
 */
import { registerActions } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { isTurned } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { symbol } from '../art/icons.js';
import {
  columns,
  groupings,
  moveColumn,
  NARROW,
  sortings,
  startsDown,
  toggleColumn,
  WIDE,
  widthOf,
} from '../data/file-order.js';
import { folders } from '../data/folders.js';
import { addContextMenu, showContextMenu } from '../shell/context-menu.js';
import { item as menuItem, line, submenu } from '../shell/menu.js';
import { layerIsOpen, openLayer } from '../shell/overlays.js';
import { activeApp } from '../shell/windows.js';
import { lookFor, setLook, useForAll } from './file-looks.js';
import { row } from './settings-rows.js';
import { toolGroup } from './ui.js';

let current = () => 'home';
let draw = () => {};
let openChosen = () => {};
const look = () => lookFor(current());

function change(what) {
  setLook(current(), what);
  draw();
}

const views = [
  ['icons', 'Icons', 'grid'],
  ['list', 'List', 'list'],
  ['columns', 'Columns', 'columns'],
  ['gallery', 'Gallery', 'gallery'],
];

/* ---------- Buttons and menus ---------- */

export const viewButtons = ({ view }) =>
  toolGroup(
    views.map(([value, label, icon]) => ({
      action: 'files:view',
      value,
      label,
      icon,
      pressed: view === value,
    })),
  ) + toolGroup([{ action: 'files:arrange', label: 'Sort and group', icon: 'sort' }]);

const viewRows = () =>
  views
    .map(([id, name], i) =>
      menuItem(`as ${name}`, 'files:view', id, {
        checked: look().view === id,
        keys: `⌘${i + 1}`,
      }),
    )
    .join('');

function sortRows() {
  const { sort, down } = look();
  const isFound = folders[current()]?.virtual;
  return (
    (isFound ? menuItem('As Found', 'files:sort-by', 'none', { checked: sort === 'none' }) : '') +
    Object.entries(sortings)
      .map(([id, name]) => menuItem(name, 'files:sort-by', id, { checked: sort === id }))
      .join('') +
    line +
    menuItem('Ascending', 'files:sort-way', '', { checked: !down, disabled: sort === 'none' }) +
    menuItem('Descending', 'files:sort-way', 'down', { checked: down, disabled: sort === 'none' })
  );
}
const groupRows = () =>
  Object.entries(groupings)
    .map(([id, name]) => menuItem(name, 'files:group-by', id, { checked: look().group === id }))
    .join('');

/** The rows about order, for the menu bar, the button and a click on an empty place. */
export const arrangeItems = () => submenu('Sort By', sortRows()) + submenu('Group By', groupRows());

const pref = (label, key, more) =>
  menuItem(label, 'files:toggle', key, { ...more, checked: prefs[key] });

/** The menu View. */
export const viewItems = ({ isSplit }) =>
  viewRows() +
  line +
  arrangeItems() +
  (look().view === 'list' ? submenu('Columns', columnRows()) : '') +
  line +
  menuItem('Bigger', 'files:zoom', '1', { keys: '⌘+' }) +
  menuItem('Smaller', 'files:zoom', '-1', { keys: '⌘-' }) +
  menuItem('View Options…', 'files:options', '', { keys: '⌘J' }) +
  line +
  pref('Sidebar', 'filesSidebar', { keys: '⌃⌘S' }) +
  pref('Preview', 'filesPreview', { keys: '⇧⌘P' }) +
  menuItem('Two Panes', 'files:split', '', { keys: '⇧⌘E', checked: isSplit }) +
  pref('Path Bar', 'filesPath', { keys: '⌥⌘P' }) +
  pref('Status Bar', 'filesStatus', { keys: '⌘/' }) +
  line +
  pref('Hidden Files', 'filesHidden', { keys: '⇧⌘.' }) +
  pref('File Name Endings', 'filesEndings');

const columnRows = () =>
  Object.entries(columns)
    .map(([id, { name }]) =>
      menuItem(name, 'files:column', id, { checked: look().columns.includes(id) }),
    )
    .join('');

/* ---------- View Options ---------- */

const slide = (key, name, min, max, step, value) =>
  row(
    name,
    `<input type="range" min="${min}" max="${max}" step="${step}" value="${value}" data-look="${key}" aria-label="${name}" style="--value:${((value - min) / (max - min)) * 100}%">`,
  );
const pick = (key, name, options, value) =>
  row(
    name,
    `<label class="select"><select data-look="${key}" aria-label="${name}">${options.map(([id, label]) => `<option value="${id}" ${id === value ? 'selected' : ''}>${label}</option>`).join('')}</select>${symbol('select', 2.2)}</label>`,
  );
const flip = (key, name, isOn, detail) =>
  row(
    name,
    `<button type="button" class="switch" role="switch" aria-checked="${isOn}" aria-label="${name}" ${on('files:look-flip', key)}><i></i></button>`,
    detail,
  );

function optionRows() {
  const now = look();
  const isFound = folders[current()].virtual;
  const order = Object.entries(sortings);
  const sort = pick(
    'sort',
    'Sort by',
    isFound ? [['none', 'As Found'], ...order] : order,
    now.sort,
  );
  const group = pick('group', 'Group by', Object.entries(groupings), now.group);
  const text = slide('text', 'Size of the text', 11, 18, 1, now.text);
  const byView = {
    icons:
      slide('size', 'Size of the icons', 32, 192, 4, now.size) +
      slide('gap', 'Space between them', 0, 100, 5, now.gap) +
      text +
      flip('beside', 'Names beside the icons', now.beside),
    list:
      slide('rows', 'Size of the icons', 16, 48, 4, now.rows ?? 20) +
      text +
      flip('sizes', 'Show the sizes of folders', now.sizes, 'Reads all of them, one by one'),
    columns: text,
    gallery: '',
  }[now.view];
  return `${`<div class="group">${sort}${group}</div>`}${byView ? `<div class="group">${byView}</div>` : ''}`;
}

/** The options of the folder that is open. What is changed shows at once behind the window. */
function showOptions() {
  if (!folders[current()]) return;
  openLayer(
    `<div class="dialog view-options glass thick" role="dialog" aria-label="View Options"><h2>View of “${esc(folders[current()].name)}”</h2><div class="view-rows">${optionRows()}</div><div><button ${on('files:for-all')}>Use for All Folders</button><button class="primary" ${on('layer:close')}>Done</button></div></div>`,
  );
}
function redrawOptions() {
  const rows = $('.view-options .view-rows');
  if (rows) rows.innerHTML = optionRows();
}

/* ---------- The heads of the columns ---------- */

const tableOf = (node) => node.closest('.file-table');

/** Follows the pointer and shows the new width at once. It is remembered at the end. */
function dragWidth(event, grip) {
  event.preventDefault();
  event.stopPropagation();
  const id = grip.dataset.grip;
  const table = tableOf(grip);
  const cells = $$('.list-head > *', table);
  const at = cells.indexOf(grip.closest('.head-cell'));
  const before = cells.map((cell) => cell.getBoundingClientRect().width);
  let width = before[at];
  const least = id === 'name' ? 150 : NARROW;
  const move = (e) => {
    const more = (e.clientX - event.clientX) * (isTurned() ? -1 : 1);
    width = Math.round(Math.max(least, Math.min(WIDE, before[at] + more)));
    const tracks = before.map((one, i) =>
      i === at ? `${width}px` : i || id === 'name' ? `${one}px` : 'minmax(150px, 1fr)',
    );
    table.style.setProperty('--tracks', tracks.join(' '));
  };
  const end = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    if (width !== before[at]) change({ widths: { ...look().widths, [id]: width } });
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
}

/** A double click between two columns makes the left one as wide as its longest text. */
function fitColumn(grip) {
  const id = grip.dataset.grip;
  const { [id]: old, ...others } = look().widths;
  if (id === 'name') return old && change({ widths: others });
  const table = tableOf(grip);
  const at = look()
    .columns.filter((one) => columns[one])
    .indexOf(id);
  const widest = Math.max(
    ...$$('.head-cell', table)
      .slice(at + 1, at + 2)
      .map((cell) => $('b', cell).scrollWidth + 30),
    ...$$('.file', table)
      .slice(0, 400)
      .map((file) => {
        const cell = $$(':scope > small', file)[at];
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getBoundingClientRect().width + 18;
      }),
  );
  change({ widths: { ...others, [id]: widthOf(id, { [id]: Math.ceil(widest) }) } });
}

/** A column is dragged to another place. The name stays the first one. */
function dragColumn(event, cell) {
  const { column } = cell.dataset;
  if (column === 'name') return;
  const others = $$('.head-cell', tableOf(cell));
  let before;
  let moved = false;
  const move = (e) => {
    if (!moved && Math.abs(e.clientX - event.clientX) < 6) return;
    moved = true;
    cell.classList.add('held');
    cell.style.translate = `${e.clientX - event.clientX}px`;
    const after = others.find((other) => {
      const { left, width } = other.getBoundingClientRect();
      const isBefore = e.clientX < left + width / 2 !== isTurned();
      return other !== cell && other.dataset.column !== 'name' && isBefore;
    });
    others.forEach((other) => other.classList.toggle('insert-left', other === after));
    before = after?.dataset.column ?? null;
  };
  const end = (e) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    if (!moved) return;
    cell.classList.remove('held');
    cell.style.translate = '';
    others.forEach((other) => other.classList.remove('insert-left'));
    const swallow = (click) => click.stopPropagation();
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, { capture: true }));
    if (e.type === 'pointerup') change({ columns: moveColumn(look().columns, column, before) });
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
}

/* ---------- Sizes ---------- */

const SIZES = [32, 48, 64, 72, 88, 104, 128, 160, 192];
const ROWS = [16, 20, 24, 32, 40, 48];

/** One step larger or smaller, with the keys or with the wheel. */
function zoom(step) {
  const now = look();
  const isList = now.view === 'list';
  if (!isList && now.view !== 'icons') {
    const text = Math.max(11, Math.min(18, now.text + step));
    return text !== now.text && change({ text });
  }
  const steps = isList ? ROWS : SIZES;
  const size = isList ? (now.rows ?? 20) : now.size;
  const next = step > 0 ? steps.find((one) => one > size) : steps.findLast((one) => one < size);
  if (next) change(isList ? { rows: next } : { size: next });
}

/** `current()` is the open folder and `redraw()` shows the window again. */
export function initArrange(hooks) {
  current = hooks.current;
  draw = hooks.redraw;
  openChosen = hooks.openChosen;
  registerActions({
    'files:view': (view) => {
      change({ view });
      if (view === 'columns') openChosen();
    },
    'files:arrange': (_, button) => {
      const { left, bottom } = button.getBoundingClientRect();
      showContextMenu(
        left,
        bottom + 6,
        (button.parentElement.previousElementSibling?.offsetWidth ? '' : viewRows() + line) +
          arrangeItems() +
          line +
          menuItem('View Options…', 'files:options', '', { keys: '⌘J' }),
      );
    },
    'files:sort-by': (sort) => change({ sort, down: startsDown(sort) }),
    'files:sort-way': (way) => change({ down: way === 'down' }),
    'files:group-by': (group) => change({ group }),
    /** A click on the head of a column. The second one turns the order round. */
    'files:sort': (sort) => {
      const now = look();
      change({ sort, down: now.sort === sort ? !now.down : startsDown(sort) });
    },
    'files:column': (id) => change({ columns: toggleColumn(look().columns, id) }),
    'files:zoom': (step) => zoom(Number(step)),
    'files:options': showOptions,
    'files:look-flip': (key) => {
      change({ [key]: !look()[key] });
      redrawOptions();
    },
    'files:for-all': () => {
      useForAll(current());
      draw();
      const button = $('.view-options [data-action="files:for-all"]');
      if (button)
        Object.assign(button, { disabled: true, textContent: 'All folders now look like this' });
    },
    'files:toggle': (key) => {
      setPref(key, !prefs[key]);
      hooks.toggled(key);
    },
  });
  addContextMenu('.files .list-head', () => columnRows());
  document.addEventListener('pointerdown', (event) => {
    const { target, button } = event;
    if (button || !target.closest?.('.files .list-head')) return;
    const grip = target.closest('[data-grip]');
    if (grip) dragWidth(event, grip);
    else if (event.pointerType !== 'touch') dragColumn(event, target.closest('.head-cell'));
  });
  document.addEventListener('dblclick', ({ target }) => {
    const grip = target.closest?.('.files [data-grip]');
    if (grip) fitColumn(grip);
  });
  document.addEventListener('input', ({ target }) => {
    const { look: key, filesSize } = target.dataset ?? {};
    if (target.type !== 'range' || (!key && filesSize === undefined)) return;
    const [min, max] = [Number(target.min), Number(target.max)];
    target.style.setProperty('--value', `${((target.value - min) / (max - min)) * 100}%`);
    change({ [key ?? 'size']: Number(target.value) });
  });
  document.addEventListener('change', ({ target }) => {
    if (target.tagName !== 'SELECT' || !target.dataset.look) return;
    const { look: key } = target.dataset;
    change({ [key]: target.value, ...(key === 'sort' && { down: startsDown(target.value) }) });
  });
  // As in Windows: Ctrl and the wheel make the icons larger.
  document.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey || layerIsOpen() || activeApp() !== 'files') return;
      if (!event.target.closest('[data-of="files"] .body')) return;
      event.preventDefault();
      if (Math.abs(event.deltaY) > 3) zoom(event.deltaY < 0 ? 1 : -1);
    },
    { passive: false },
  );
}
