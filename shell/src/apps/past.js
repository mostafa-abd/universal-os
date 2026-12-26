/**
 * Earlier Versions: goes back in time with a file or a folder, and brings back what was changed or
 * deleted. The computer keeps a version of everything once an hour, see docs/data.md.
 */
import { fileIcon, folderIcon } from '../art/icons.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { along } from '../core/language.js';
import { call, installed } from '../core/system.js';
import { refreshFolders } from '../data/folders.js';
import { endOf, fileUrl, findHome, formatBytes } from '../data/home-files.js';
import { byDay, folderOf, hasPast, momentOf, nameOf, noteOf, stateNames } from '../data/past.js';
import { item as menuItem } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { layerIsOpen } from '../shell/overlays.js';
import { getActive, onWindowsChange, openWindow, renderWindow, windows } from '../shell/windows.js';
import { openCopy } from './open-with.js';
import { smallPicture } from './previews.js';
import { heading } from './settings-rows.js';
import { toolGroup } from './ui.js';

const APP = 'past';

const start = () => ({
  /** The folder, and the file in it when only its versions are shown. */
  folder: '',
  file: null,
  /** Seconds, the newest first. For a file only those where it is different. */
  times: null,
  time: null,
  items: null,
  versions: [],
  chosen: null,
  look: null,
  busy: false,
  /** While the backup is being opened, whose versions come in between. */
  waits: false,
  opened: false,
  problem: '',
  /** Where the last step in time went: "back" or "forward". */
  way: '',
});
let state = start();

const draw = () => renderWindow(APP);
const pathOf = (name) => (state.folder ? `${state.folder}/${name}` : name);

/* ---------- Looking ---------- */

async function load(work) {
  const mine = state;
  mine.problem = '';
  try {
    await work(mine);
  } catch ({ message }) {
    mine.problem = message;
  }
  if (mine === state) draw();
}

async function showTime(time, way = '') {
  state.time = time;
  state.way = way;
  if (state.file) return showVersion();
  await load(async (mine) => {
    const items = await call('past.list', time, mine.folder).catch((error) => {
      // The folder itself was not there yet.
      if (/not there/.test(error.message)) return [];
      throw error;
    });
    if (mine.time !== time) return;
    mine.items = items;
    if (!items.some(({ name }) => name === mine.chosen)) mine.chosen = null;
  });
}

/** Pictures and text are shown as they were. */
async function showVersion() {
  await load(async (mine) => {
    const { time, file } = mine;
    const item = mine.versions.find((one) => one.time === time);
    mine.look = null;
    if (!item || !['picture', 'text'].includes(item.kind) || item.bytes > 30e6) return;
    const path = await call('past.look', time, file);
    const look = item.kind === 'text' ? { text: await call('files.text', path) } : { path };
    await findHome();
    if (mine.time === time) mine.look = look;
  });
}

/** Opens the window for a path in the home folder: a folder, or a file with its versions. */
async function open(path = '', isFolder = true) {
  state = { ...start(), opened: true, folder: isFolder ? path : folderOf(path) };
  if (!isFolder) state.file = path;
  openWindow(APP);
  await load(async (mine) => {
    if (mine.file) {
      mine.versions = await call('past.of', path);
      mine.times = mine.versions.map(({ time }) => time);
    } else mine.times = (await call('past.state')).times;
  });
  // The first one of a file is often the one of now.
  const first = state.versions.find((one) => !one.now)?.time ?? state.times?.[0];
  if (first) showTime(first);
  addBackup();
}

/** The backup opens in the background, because a disk needs a moment. */
async function addBackup() {
  const mine = state;
  mine.waits = true;
  draw();
  const isThere = await call('backup.look').catch(() => false);
  if (mine !== state) return;
  if (isThere) {
    if (mine.file) {
      mine.versions = await call('past.of', mine.file).catch(() => mine.versions);
      mine.times = mine.versions.map(({ time }) => time);
    } else mine.times = (await call('past.state').catch(() => mine)).times;
  }
  if (mine !== state) return;
  mine.waits = false;
  if (!mine.time && mine.times?.length) return showTime(mine.times[0]);
  draw();
}

function go(folder) {
  state.folder = folder;
  state.chosen = null;
  showTime(state.time);
}

function step(by) {
  const { times, time } = state;
  const next = times?.[times.indexOf(time) + by];
  if (next) showTime(next, by > 0 ? 'back' : 'forward');
  $('.past [aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
}

/* ---------- Bringing back ---------- */

async function restore(way) {
  const mine = state;
  const path = mine.file ?? (mine.chosen && pathOf(mine.chosen));
  if (!path || mine.busy) return;
  mine.busy = true;
  draw();
  try {
    const name = await call(
      'past.restore',
      mine.time,
      path,
      way === 'copy' ? noteOf(mine.time) : '',
    );
    const folder = folderOf(path);
    notify(
      APP,
      'The item was restored',
      `“${name}” has been restored to ${nameOf(folder) || 'Home'}.`,
      {
        actions: [['show', 'Show in Files']],
        act: () => runAction('files:show-path', folder ? `${folder}/${name}` : name),
      },
    );
    await refreshFolders();
  } catch ({ message }) {
    notify(APP, 'The item was not restored', message);
  }
  mine.busy = false;
  if (mine !== state) return;
  if (mine.file) {
    mine.versions = await call('past.of', mine.file).catch(() => mine.versions);
    draw();
  } else showTime(mine.time);
}

async function look() {
  const path = state.file ?? (state.chosen && pathOf(state.chosen));
  if (!path) return;
  try {
    await openCopy(await call('past.look', state.time, path));
  } catch ({ message }) {
    notify(APP, nameOf(path), message);
  }
}

function pick(name) {
  const item = state.items.find((one) => one.name === name);
  if (state.chosen === name && item?.kind === 'folder') return go(pathOf(name));
  state.chosen = name;
  draw();
}

/* ---------- The window ---------- */

const pictureOf = (item) => {
  if (item.kind === 'folder') return folderIcon();
  if (item.kind === 'picture') return fileIcon(endOf(item.name).slice(0, 4) || 'PIC', '#1c8fd6');
  return smallPicture({ ...item, label: endOf(item.name) });
};

const badge = (item) =>
  stateNames[item.state]
    ? `<small class="past-${item.state}">${stateNames[item.state]}</small>`
    : '';

function sheet() {
  const { items, chosen, file, versions, time, look: seen } = state;
  if (file) {
    const item = versions.find((one) => one.time === time);
    if (!item) return '';
    const picture = seen?.path
      ? `<img class="past-picture" src="${esc(fileUrl(seen.path))}" alt="">`
      : seen?.text !== undefined
        ? `<pre class="past-text" dir="auto">${esc(seen.text.slice(0, 20000)) || 'This file was empty.'}</pre>`
        : `<div class="past-icon">${pictureOf(item)}</div>`;
    return `${picture}<p class="past-facts"><b dir="auto">${esc(item.name)}</b> ${formatBytes(item.bytes)}${item.now ? ' · the same as now' : ''}</p>`;
  }
  if (!items) return '<p class="empty">Searching…</p>';
  if (!items.length) return '<p class="empty">This place was empty at that time</p>';
  return `<div class="past-items">${items
    .map(
      (item) =>
        `<button class="${item.name === chosen ? 'selected' : ''}" data-item="${esc(item.name)}" data-key="${esc(item.name)}" ${on('past:pick', item.name)}>${pictureOf(item)}<span dir="auto">${esc(item.name)}</span>${badge(item) || `<small>${item.kind === 'folder' ? '' : formatBytes(item.bytes)}</small>`}</button>`,
    )
    .join('')}</div>`;
}

function timeline() {
  const { times, time } = state;
  if (!times) return '';
  return byDay(times)
    .map(
      ({ day, times }) =>
        heading(day) +
        times
          .map(
            (one) =>
              `<button ${on('past:time', String(one.time))} ${one.time === time ? 'aria-current="true"' : ''}><span>${one.text}</span></button>`,
          )
          .join(''),
    )
    .join('');
}

function render() {
  const { folder, file, time, times, chosen, items, versions, busy, problem, way, waits } = state;
  const item = file
    ? versions.find((one) => one.time === time)
    : items?.find(({ name }) => name === chosen);
  const useless = !item || busy || item.now || item.state === 'same';
  const none =
    problem ||
    (times && !times.length
      ? file
        ? 'There is no earlier version of this file yet. One is kept each hour.'
        : 'There are no earlier versions yet. One is kept each hour while the computer is on.'
      : '');
  return {
    className: 'past',
    title: esc(nameOf(file ?? folder) || 'Home'),
    subtitle: time ? momentOf(time) : 'Earlier versions',
    page: file ?? `folder ${folder}`,
    leading: toolGroup([
      {
        action: 'past:up',
        label: file ? 'Show the whole folder' : 'Enclosing folder',
        icon: 'up',
        disabled: !file && !folder,
      },
    ]),
    tools: toolGroup([
      {
        action: 'past:earlier',
        label: 'Earlier',
        icon: 'back',
        disabled: !times || time === times.at(-1),
      },
      {
        action: 'past:later',
        label: 'Later',
        icon: 'forward',
        disabled: !times || time === times[0],
      },
    ]),
    sidebar: `<nav data-scroll="sidebar" aria-label="Times"><div class="past-times">${timeline()}${waits ? '<p role="status">Searching the backup disk…</p>' : ''}</div></nav>`,
    body: none
      ? `<p class="empty">${esc(none)}</p>`
      : `<div class="past-stack"><i></i><i></i><section class="past-sheet ${way}" data-key="${time} ${esc(file ?? folder)}">${sheet()}</section></div>`,
    footer: none
      ? ''
      : `<footer class="past-actions"><span role="status">${busy ? 'Restoring…' : item || file ? '' : 'Choose what to restore'}</span><button class="text-button" ${on('past:look')} ${!item || item.kind === 'folder' || busy ? 'disabled' : ''}>Open a Copy</button><button class="text-button" ${on('past:restore', 'copy')} ${useless ? 'disabled' : ''}>Keep Both</button><button class="text-button primary" ${on('past:restore', 'replace')} ${useless ? 'disabled' : ''}>Restore</button></footer>`,
  };
}

/* ---------- Menus and keys ---------- */

/** The row in the menu of a file or folder. */
export const pastItem = (item, isOne) =>
  installed && isOne && item && item.kind !== 'app' && hasPast(item.path)
    ? menuItem(
        'Earlier Versions…',
        'past:show',
        `${item.kind === 'folder' ? 'folder' : 'file'}=${item.path}`,
        {
          icon: 'clock',
        },
      )
    : '';

function onKey(event) {
  if (getActive() !== APP || layerIsOpen() || event.altKey || event.ctrlKey || event.metaKey)
    return;
  if (event.target.closest?.('input, select, textarea') || !state.times?.length) return;
  // The later one comes after the earlier one, as in a text.
  const way = along(event.key);
  if (way) step(-way);
  else if (['ArrowDown', 'ArrowUp'].includes(event.key) && state.items?.length && !state.file) {
    const at = state.items.findIndex(({ name }) => name === state.chosen);
    const next = state.items[Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1))];
    if (next) state.chosen = next.name;
    draw();
    $('.past-items .selected')?.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Backspace' && (state.file || state.folder)) up();
  else return;
  event.preventDefault();
}

/** From one file to its folder, and from there to the folder around it. */
async function up() {
  if (!state.file) return go(folderOf(state.folder));
  const { file, time } = state;
  await open(state.folder);
  state.chosen = nameOf(file);
  if (state.times?.includes(time)) showTime(time);
}

export const past = {
  render,
  menus: () => ({
    File:
      menuItem('Restore', 'past:restore', 'replace', { disabled: !state.chosen && !state.file }) +
      menuItem('Keep Both', 'past:restore', 'copy', { disabled: !state.chosen && !state.file }) +
      menuItem('Open a Copy', 'past:look', '', { disabled: !state.chosen && !state.file }),
  }),
  init() {
    if (!installed) return;
    registerActions({
      'past:show': (value) => {
        const [kind, ...path] = value.split('=');
        open(path.join('='), kind === 'folder');
      },
      'past:time': (time) => showTime(Number(time), Number(time) < state.time ? 'back' : 'forward'),
      'past:pick': pick,
      'past:up': up,
      'past:earlier': () => step(1),
      'past:later': () => step(-1),
      'past:restore': restore,
      'past:look': look,
    });
    // Opened from the list of apps, it begins with the home folder.
    onWindowsChange(() => {
      if (!windows.has(APP)) state = start();
      else if (!state.opened) open();
    });
    document.addEventListener('keydown', onKey);
  },
};
