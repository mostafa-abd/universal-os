/** Storage: what takes the room, the big files, and files that are there twice. */
import { registerActions } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { t } from '../core/language.js';
import { dateText } from '../core/region.js';
import { call, installed, onSystem, system } from '../core/system.js';
import { formatBytes } from '../data/home-files.js';
import { bigFiles, shares, wasted } from '../data/storage.js';
import { notify } from '../shell/notifications.js';
import { renderWindow, windows } from '../shell/windows.js';
import {
  button,
  group,
  heading,
  intro,
  LOOKING,
  menuRow,
  problem,
  row,
  select,
  value,
} from './settings-rows.js';

const FEW = 8;
const start = () => ({
  look: null,
  way: 'size',
  all: false,
  twins: null,
  percent: null,
  error: '',
});
let state = start();

const draw = () => windows.has('settings') && renderWindow('settings');

/** What a browser shows. */
const sample = {
  disk: 64e9,
  room: 21.3e9,
  parts: { apps: 9.8e9, pictures: 6.2e9, videos: 4.4e9, documents: 2.1e9, system: 15e9 },
  big: [],
};

async function look() {
  if (!system) return Object.assign(state, { look: sample });
  try {
    state.look = await call('storage.look');
  } catch ({ message }) {
    state.error = message;
  }
  draw();
}

const folderOf = (path) => path.split('/').slice(0, -1).join(' › ') || 'Home';
const dateOf = (time) => dateText(new Date(time * 1000), { month: 'short', year: 'numeric' });

function bar({ disk, room }, parts) {
  const pieces = parts.map(
    ({ name, color, part, size }) =>
      `<i style="width:${part.toFixed(2)}%;background:${color}" title="${t(name)}: ${t(formatBytes(size))}"></i>`,
  );
  return `<div class="group storage"><p><b>${formatBytes(disk - room)} of ${formatBytes(disk)} in use</b><span>${formatBytes(room)} free</span></p><div class="storage-bar" role="img" aria-label="${formatBytes(room)} are free">${pieces.join('')}</div></div>`;
}

const kindRow = ({ name, color, about, size, action, value: to, label }) =>
  row(
    `<b class="storage-dot" style="background:${color}"></b>${name}`,
    `<span class="setting-buttons"><span class="value">${formatBytes(size)}</span>${action ? button(action, to, label) : ''}</span>`,
    about,
  );

const fileRow = ({ path, name, size, time }, about = `${folderOf(path)} · ${dateOf(time)}`) =>
  row(
    `<span dir="auto">${esc(name)}</span>`,
    `<span class="setting-buttons"><span class="value">${formatBytes(size)}</span>${button('files:show-path', path, 'Show')}${button('storage:trash', path, 'Move to Trash')}</span>`,
    esc(about),
  );

function big() {
  const files = bigFiles(state.look.big, state.way);
  const shown = state.all ? files : files.slice(0, FEW);
  const choice = menuRow(
    'data-storage-way',
    'Show',
    [
      ['size', 'The largest'],
      ['old', 'Not opened for a year'],
    ],
    state.way,
  );
  const more =
    files.length > shown.length
      ? `<div class="setting-end">${button('storage:all', '', `Show All ${files.length}`)}</div>`
      : '';
  const none = value(
    state.way === 'old' ? 'No large file is this old' : 'No file is larger than 50 MB',
    '',
  );
  return `${heading('Large files')}${group(choice, ...(shown.length ? shown.map((file) => fileRow(file)) : [none]))}${more}`;
}

function twins() {
  const head = heading('Duplicate files');
  if (state.percent != null)
    return (
      head +
      group(
        row(
          'Comparing your files…',
          `<span class="setting-buttons"><span class="value">${state.percent}%</span>${button('storage:stop', '', 'Stop')}</span>`,
          'Only files that are identical from the first to the last byte are listed',
        ),
      )
    );
  if (!state.twins)
    return (
      head +
      group(
        row(
          'Search for duplicate files',
          button('storage:twins', '', 'Look'),
          'Reads your larger files. Nothing is deleted automatically',
        ),
      )
    );
  if (!state.twins.length)
    return head + group(value('There are no duplicates among the larger files', ''));
  const groups = state.twins
    .slice(0, state.all ? 200 : FEW)
    .map(({ size, files }, i) =>
      group(
        row(
          `<b dir="auto">${esc(files[0].name)}</b>`,
          button('storage:keep-one', String(i), 'Keep Only the First'),
          `${files.length} times ${formatBytes(size)}`,
        ),
        ...files.map((file) => fileRow(file)),
      ),
    );
  const more =
    !state.all && state.twins.length > FEW
      ? `<div class="setting-end">${button('storage:all', '', `Show All ${state.twins.length}`)}</div>`
      : '';
  return `${head}<p class="setting-note">${formatBytes(wasted(state.twins))} would be free if each file was stored only once.</p>${groups.join('')}${more}`;
}

export function storagePane() {
  const head = intro(
    'storage',
    'What uses the space on this computer, and how to free some of it.',
  );
  const { look: seen, error } = state;
  if (!seen) return head + (error ? problem(error) : group(LOOKING));
  const parts = shares(seen);
  // The live system keeps everything in memory, and is never updated.
  const low = (installed || !system) && (seen.room < 5e9 || seen.room < seen.disk * 0.08);
  return `${head}${bar(seen, parts)}${low ? problem('There is little free space left. Updates need about 5 GB, and apps become slow on a full disk.') : ''}${group(
    ...parts.map(kindRow),
  )}${group(
    row(
      'Disks and USB sticks',
      button('settings:open', 'disks', 'Open…'),
      'Erase, name, check, or write a disk image',
    ),
    select(
      'trashAfter',
      'Empty the Trash automatically',
      [
        ['0', 'Never'],
        ['7', 'After a week'],
        ['30', 'After 30 days'],
        ['90', 'After 90 days'],
      ],
      'Items that were moved to the Trash earlier are deleted permanently',
    ),
  )}${system ? big() + twins() : ''}`;
}

const CHANGED = 'It was changed after the files were compared.';

/** Whether a file has the size and the time that it had when all of them were compared. */
async function isAsBefore({ path, size, time }) {
  const at = path.lastIndexOf('/');
  const list = await call('files.list', path.slice(0, Math.max(at, 0)), true);
  const now = list.find(({ name }) => name === path.slice(at + 1));
  return now?.bytes === size && Math.floor(now.modified / 1000) === time;
}

/** The list can be hours old. Only what is the same as the first one still may go. */
async function keepFirst({ files: [first, ...others] }) {
  const [equal, other] = [[], []];
  let reason = CHANGED;
  for (const file of others) {
    const isSame = await call('files.same', first.path, file.path)
      // Very large files are not read again.
      .then(async (same) => same ?? ((await isAsBefore(first)) && (await isAsBefore(file))))
      .catch(({ message }) => ((reason = message), false));
    (isSame ? equal : other).push(file.path);
  }
  await throwAway(equal);
  if (!other.length) return;
  notify('settings', 'Not everything was moved to the Trash', reason);
  const isOther = new Set(other);
  state.twins =
    state.twins
      ?.map((one) => ({ ...one, files: one.files.filter(({ path }) => !isOther.has(path)) }))
      .filter(({ files }) => files.length > 1) ?? null;
  draw();
}

/** Moves files to the Trash. What did not work is said once. */
async function throwAway(paths) {
  const gone = new Set();
  let reason = '';
  for (const path of paths) {
    await call('files.trash', path).then(
      () => gone.add(path),
      ({ message }) => (reason = message),
    );
  }
  if (reason) notify('settings', 'Not everything was moved to the Trash', reason);
  const left = (files) => files.filter(({ path }) => !gone.has(path));
  if (state.look) state.look.big = left(state.look.big);
  state.twins =
    state.twins
      ?.map((one) => ({ ...one, files: left(one.files) }))
      .filter(({ files }) => files.length > 1) ?? null;
  draw();
  look();
}

async function findTwins() {
  Object.assign(state, { percent: 0, error: '' });
  draw();
  try {
    state.twins = await call('storage.twins');
  } catch ({ message }) {
    if (message !== 'Stopped') notify('settings', 'The files were not compared', message);
  }
  state.percent = null;
  draw();
}

export function openStoragePane() {
  if (state.percent == null) state = { ...start(), look: state.look };
  look();
}

export function initStoragePane() {
  onSystem('storage', ({ percent }) => {
    if (state.percent == null) return;
    state.percent = percent;
    draw();
  });
  registerActions({
    'storage:all': () => {
      state.all = true;
      draw();
    },
    'storage:trash': (path) => throwAway([path]),
    'storage:twins': findTwins,
    'storage:stop': () => call('storage.stop').catch(() => {}),
    'storage:keep-one': (at) => keepFirst(state.twins[Number(at)]),
  });
  document.addEventListener('change', ({ target }) => {
    if (!('storageWay' in target.dataset)) return;
    Object.assign(state, { way: target.value, all: false });
    draw();
  });
}
