/**
 * Archives: shows what is in an archive like a folder. Items come out with a button or by dragging
 * them to a folder. Nothing is taken out before that, and nothing in an archive is started.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { signOf } from '../core/keys.js';
import { dateText, numberText } from '../core/region.js';
import { call, system } from '../core/system.js';
import { isArchive, sample, sampleFind, sampleList, wayInside } from '../data/archives.js';
import { diskOf, findItem, folders, placeOf } from '../data/folders.js';
import { endOf, formatBytes } from '../data/home-files.js';
import { click, nothing, only } from '../data/selection.js';
import { fileIcon, folderIcon, symbol } from '../art/icons.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item as row, line } from '../shell/menu.js';
import { layerIsOpen } from '../shell/overlays.js';
import { closeTab, newTab, pickTab, tabStates, useTabs } from '../shell/tabs.js';
import {
  getActive,
  guardClose,
  onWindowsChange,
  openWindow,
  renderWindow,
  windows,
} from '../shell/windows.js';
import { initArchiveDialogs } from './archive-dialogs.js';
import { chooseFile, chooseFolder } from './file-dialog.js';
import { initArchiveJobs, runJob, STOPPED } from './archive-jobs.js';
import {
  closeArchive,
  folderOf,
  initArchiveWork,
  nameIn,
  onlyOnSystem,
  openArchive,
  showNew,
  takeOut,
  tell,
} from './archive-work.js';
import { openCopy } from './open-with.js';
import { kindOf, smallPicture } from './previews.js';
import { toolGroup } from './ui.js';

const APP = 'archives';

const blank = (path = '') => ({
  path,
  name: path ? nameIn(path) : 'Archives',
  about: null,
  folder: '',
  /** What the window lists: a folder, or what a search has found. */
  items: null,
  chosen: nothing,
  search: '',
  problem: '',
  /** What was taken out last. */
  done: '',
});
/** Every tab has one archive. */
const state = { doc: blank() };
let held = {};
let lastPick = { ref: null, time: 0 };

const draw = (doc) => doc === state.doc && renderWindow(APP);

/* ---------- Opening ---------- */

async function open(path) {
  if (!path) return openWindow(APP);
  const there = tabStates(APP).find((one) => one.state.doc.path === path);
  if (windows.has(APP) && there) {
    openWindow(APP);
    return pickTab(APP, there.id);
  }
  const doc = blank(path);
  if (windows.has(APP) && !state.doc.path) {
    state.doc = doc;
    openWindow(APP);
    renderWindow(APP);
  } else newTab(APP, { doc });
  try {
    doc.about = system ? await openArchive(path) : sample.about;
    await enter(doc, '');
  } catch ({ message }) {
    if (message === STOPPED) return leave(doc);
    doc.problem = message;
    draw(doc);
  }
}

const leave = (doc) => {
  const tab = tabStates(APP).find((one) => one.state.doc === doc);
  if (tab) closeTab(APP, tab.id);
};

/** Shows a folder, or the hits of a search. */
async function enter(doc, folder = doc.folder) {
  const { id } = doc.about;
  const { search } = doc;
  const answer = system
    ? search
      ? call('archives.find', id, search)
      : call('archives.list', id, folder)
    : search
      ? sampleFind(search)
      : sampleList(folder);
  const items = await answer;
  if (doc.about.id !== id || doc.search !== search) return;
  Object.assign(doc, { folder, items, chosen: nothing, done: '' });
  draw(doc);
}

/** What has a password can be seen without it, but not taken out. */
async function unlock(doc) {
  if (!doc.about.needsPassword) return;
  const about = await openArchive(doc.path, { forAll: true, isLocked: true });
  closeArchive(doc.about.id);
  doc.about = about;
  draw(doc);
}

/* ---------- What is chosen ---------- */

/** In a selection, an item is "in/3": its place in the list. */
const refAt = (i) => `in/${i}`;
const itemAt = (doc, ref) => doc.items?.[Number(ref?.slice(3))];
const pathOf = (doc, item) => item.path ?? (doc.folder ? `${doc.folder}/${item.name}` : item.name);
const chosenPaths = (doc) => doc.chosen.refs.map((ref) => pathOf(doc, itemAt(doc, ref)));

function choose(chosen) {
  Object.assign(state.doc, { chosen, done: '' });
  renderWindow(APP);
}

function pick(ref) {
  const { doc } = state;
  if (held.add || held.range) {
    lastPick = { ref: null, time: 0 };
    return choose(
      click(
        doc.chosen,
        ref,
        held,
        doc.items.map((_, i) => refAt(i)),
      ),
    );
  }
  const now = performance.now();
  const again = lastPick.ref === ref && now - lastPick.time < 450;
  lastPick = { ref: again ? null : ref, time: now };
  if (again || matchMedia('(pointer: coarse)').matches) return look(ref);
  choose(only(ref));
}

/* ---------- Taking out, and looking ---------- */

/** Next to the archive, or in Downloads where nothing can be written. */
function placeBeside({ path }) {
  const place = Object.keys(folders).find((id) => folders[id].path === folderOf(path));
  const isCopy = path.startsWith('.cache/');
  return isCopy || (place && diskOf(place)?.readOnly) ? 'Downloads' : folderOf(path);
}

/** Takes out what is chosen, or everything. */
async function extract(to, paths = chosenPaths(state.doc)) {
  const { doc } = state;
  if (!doc.about) return;
  try {
    if (!system) onlyOnSystem();
    await unlock(doc);
    const names = await takeOut(doc.about, to, { items: paths });
    await showNew(to, names);
    doc.done =
      names.length === 1
        ? `“${names[0]}” is now in ${nameIn(to) || 'Home'}`
        : `${names.length} items are now in ${nameIn(to) || 'Home'}`;
    draw(doc);
  } catch (error) {
    tell(doc.name, error);
  }
}

async function extractTo() {
  const { doc } = state;
  const to = await chooseFolder(system ? placeBeside(doc) : 'home', 'Extract Here');
  if (to !== null && doc === state.doc) extract(to);
}

/** Opens a folder, or a copy of a file. The archive itself does not change. */
async function look(ref = state.doc.chosen.lead) {
  const { doc } = state;
  const item = itemAt(doc, ref);
  if (!item) return;
  const path = pathOf(doc, item);
  if (item.kind === 'folder') {
    doc.search = '';
    return enter(doc, path).catch((error) => tell(doc.name, error));
  }
  try {
    if (!system) onlyOnSystem();
    if (item.kind === 'installer')
      throw new Error('Programs cannot be started from an archive. Extract the program first.');
    await unlock(doc);
    const title = `Opening “${item.name}”`;
    const copy = await runJob('archives.look', { id: doc.about.id, item: path }, title);
    const app = { picture: 'photos', audio: 'music', text: 'editor' }[item.kind];
    if (isArchive(item.name)) open(copy);
    else if (app) runAction(`${app}:open`, copy);
    else await openCopy(copy);
  } catch (error) {
    tell(item.name, error);
  }
}

/** The folder of Files or the desktop that is under the pointer: { path, node }. */
function targetAt(x, y) {
  const under = document.elementFromPoint(x, y);
  const file = under?.closest('[data-ref]');
  const item = file && findItem(file.dataset.ref);
  const link = under?.closest('[data-action="files:go"], [data-disk][data-value]');
  const inFiles = under?.closest('[data-of="files"] .body');
  let place = null;
  if (item?.kind === 'folder') place = item.target;
  else if (link) place = link.dataset.value;
  else if (file && inFiles) place = placeOf(file.dataset.ref);
  // The window knows its page: the open folder and how it is shown. With two panes, each says it.
  else if (inFiles)
    place =
      under.closest('.file-pane')?.dataset.place ??
      windows.get(under.closest('.window').dataset.window)?.page?.split(' ')[0];
  else if (under?.closest('#scene') && !under.closest('.window')) place = 'desktop';
  const isGood =
    folders[place]?.path !== undefined && place !== 'trash' && !diskOf(place)?.readOnly;
  return isGood ? { path: folders[place].path, node: item?.kind === 'folder' ? file : link } : null;
}

function startDrag(event) {
  const button = event.target.closest('.archive-list [data-item]');
  if (!button || event.button !== 0 || event.pointerType === 'touch') return;
  const { doc } = state;
  const ref = button.dataset.item;
  const refs = doc.chosen.refs.includes(ref) ? doc.chosen.refs : [ref];
  const paths = refs.map((one) => pathOf(doc, itemAt(doc, one)));
  const ghost = $('#file-ghost');
  let target = null;
  let dragging = false;
  const aim = (next) => {
    target?.node?.classList.remove('drop-target');
    target = next;
    target?.node?.classList.add('drop-target');
  };
  const move = (e) => {
    if (!dragging) {
      if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 6) return;
      dragging = true;
      const shown = refs.slice(0, 3).map((one) => pictureOf(itemAt(doc, one)));
      ghost.innerHTML = shown.join('') + (refs.length > 1 ? `<b>${refs.length}</b>` : '');
      ghost.hidden = false;
      ghost.classList.add('copying');
    }
    ghost.style.translate = `${e.clientX - 32}px ${e.clientY - 32}px`;
    aim(targetAt(e.clientX, e.clientY));
  };
  const end = (e) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    removeEventListener('keydown', cancel, true);
    if (!dragging) return;
    ghost.hidden = true;
    ghost.classList.remove('copying');
    const path = e.type === 'pointerup' ? target?.path : undefined;
    aim(null);
    // The end of a drag is not a click on what lies under it.
    const swallow = (click) => click.stopPropagation();
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, { capture: true }));
    if (path !== undefined) extract(path, paths);
  };
  const cancel = (e) => {
    if (e.key !== 'Escape' || !dragging) return;
    e.preventDefault();
    e.stopPropagation();
    end(e);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
  addEventListener('keydown', cancel, true);
}

/* ---------- The window ---------- */

/** Pictures in an archive have no address, so every file shows what it is. */
const pictureOf = (item) => {
  if (item.kind === 'folder') return folderIcon();
  if (item.kind === 'picture') return fileIcon(endOf(item.name).slice(0, 4) || 'PIC', '#1c8fd6');
  return smallPicture({ ...item, label: endOf(item.name) });
};

const date = (time) =>
  time == null
    ? '--'
    : dateText(new Date(time), { day: 'numeric', month: 'short', year: 'numeric' });

function list(doc) {
  const { items, chosen, search } = doc;
  if (!items) return '<p class="empty">Opening…</p>';
  if (!items.length)
    return `<p class="empty">${search ? 'Nothing found' : 'This folder is empty'}</p>`;
  const rows = items.map((item, i) => {
    const where = search ? `<em dir="auto">${esc(folderOf(item.path) || doc.name)}</em>` : '';
    const kind = item.link ? 'Link' : kindOf(item);
    return `<button class="file ${chosen.refs.includes(refAt(i)) ? 'selected' : ''}" data-key="${esc(pathOf(doc, item))}" data-item="${refAt(i)}" ${on('archives:pick', refAt(i))}>${pictureOf(item)}<span dir="auto">${esc(item.name)}${where}</span><small>${item.kind === 'folder' ? '--' : formatBytes(item.bytes)}</small><small>${date(item.modified)}</small><small>${kind}</small></button>`;
  });
  return `<div class="list-head"><span>Name</span><small>Size</small><small>Date</small><small>Kind</small></div><div class="file-list archive-list">${rows.join('')}</div>`;
}

function notes({ about }) {
  if (!about) return '';
  return [
    about.damaged &&
      'This archive is damaged, or part of it is missing. The parts that can still be read are shown.',
    about.needsPassword &&
      `Its password is required to extract items. <button class="text-button" ${on('archives:unlock')}>Enter Password…</button>`,
  ]
    .filter(Boolean)
    .map((text) => `<p class="archive-note">${text}</p>`)
    .join('');
}

function footer(doc) {
  const { about, items, chosen, done } = doc;
  const count = (number) => `${numberText(number)} item${number === 1 ? '' : 's'}`;
  const all = `${count(about.files + about.folders)}, ${formatBytes(about.size)} (${formatBytes(about.packed)} packed)`;
  const text =
    done || (chosen.refs.length ? `${chosen.refs.length} of ${items.length} selected` : all);
  const names = about.names
    ? `<label title="This archive does not specify how its names are written">Names in <select data-archive-names>${about.names.choices.map(({ id, name }) => `<option value="${id}" ${id === about.names.now ? 'selected' : ''}>${name}</option>`).join('')}</select></label>`
    : '';
  return `<footer class="status archive-status"><span role="status">${esc(text)}</span>${names}</footer>`;
}

function render() {
  const { doc } = state;
  const { about, folder, search, chosen, problem, name } = doc;
  if (!about)
    return {
      className: 'files archives',
      title: esc(name),
      page: `${doc.path} empty`,
      body: doc.path
        ? `<p class="empty">${problem ? esc(problem) : 'Opening…'}</p>`
        : `<div class="archive-start">${symbol('archive', 1.2)}<h2>No archive is open</h2><p>Open a ZIP, RAR, 7z or tar file to see what is in it.</p><button class="primary" ${on('archives:choose')}>Open…</button></div>`,
    };
  const steps = wayInside(name, folder);
  const [here] = steps.at(-1).slice(1);
  const many = chosen.refs.length;
  return {
    className: 'files archives',
    title: esc(here),
    isGiven: true,
    subtitle: folder
      ? esc(
          steps
            .slice(0, -1)
            .map(([, step]) => step)
            .join(' › '),
        )
      : '',
    page: `${doc.path} ${search ? 'search' : folder}`,
    leading: toolGroup([
      {
        action: 'archives:up',
        label: 'Back',
        icon: 'back',
        way: 'back',
        disabled: !folder && !search,
      },
    ]),
    tools: `<label class="search-field">${symbol('search', 2)}<input type="search" id="archive-search" value="${esc(search)}" placeholder="Search" aria-label="Search in this archive" autocomplete="off" spellcheck="false" maxlength="100"></label>${toolGroup([{ action: 'archives:look', label: 'Open a copy', icon: 'eye', disabled: many !== 1 }])}<button class="text-button" ${on('archives:to')}>${many ? 'Extract to…' : 'Extract All to…'}</button><button class="text-button primary" ${on('archives:out')}>${many ? 'Extract' : 'Extract All'}</button>`,
    body: notes(doc) + list(doc),
    footer: footer(doc),
  };
}

function menus() {
  const { doc } = state;
  const none = !doc.about;
  const few = !doc.chosen.refs.length;
  return {
    File:
      row('Open…', 'archives:choose', '', { keys: '⌘O' }) +
      row('New Tab', 'tabs:new', APP, { keys: '⌘T' }) +
      line +
      row(few ? 'Extract All' : 'Extract', 'archives:out', '', { disabled: none }) +
      row(few ? 'Extract All to…' : 'Extract to…', 'archives:to', '', { disabled: none }) +
      row('Open a Copy', 'archives:look', '', {
        icon: 'eye',
        disabled: doc.chosen.refs.length !== 1,
      }),
  };
}

function itemMenu(element) {
  const ref = element.dataset.item;
  if (!state.doc.chosen.refs.includes(ref)) choose(only(ref));
  const one = state.doc.chosen.refs.length === 1;
  return (
    row(one ? 'Open' : 'Open a Copy', 'archives:look', '', { icon: 'eye', disabled: !one }) +
    line +
    row('Extract', 'archives:out') +
    row('Extract to…', 'archives:to')
  );
}

function onKey(event) {
  if (getActive() !== APP || layerIsOpen() || event.altKey) return;
  const { doc } = state;
  if (event.target.closest?.('input, select, textarea') || !doc.items) return;
  const command = event.ctrlKey || event.metaKey;
  const { chosen, items } = doc;
  const at = chosen.lead ? Number(chosen.lead.slice(3)) : -1;
  const order = items.map((_, i) => refAt(i));
  if (command && signOf(event) === 'A')
    choose(order.length ? { refs: order, lead: order.at(-1), anchor: order[0] } : nothing);
  else if (command && event.key === 'ArrowUp') up();
  else if (command) return;
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const next = order[Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1))];
    if (!next) return;
    choose(click(chosen, next, { range: event.shiftKey }, order));
    $(`[data-item="${next}"]`)?.scrollIntoView({ block: 'nearest' });
  } else if ((event.key === 'Enter' || event.key === ' ') && at >= 0) look();
  else if (event.key === 'Backspace') up();
  else return;
  event.preventDefault();
}

function up() {
  const { doc } = state;
  if (doc.search) {
    doc.search = '';
    return enter(doc, doc.folder);
  }
  if (doc.folder) return enter(doc, folderOf(doc.folder));
}

let typing = null;
function onInput({ target }) {
  if (target.id !== 'archive-search') return;
  const { doc } = state;
  doc.search = target.value.trim();
  clearTimeout(typing);
  typing = setTimeout(() => enter(doc).catch((error) => tell(doc.name, error)), 150);
}

async function useNames(page) {
  const { doc } = state;
  try {
    doc.about = await call('archives.names', doc.about.id, page);
    // The folder can have another name now.
    await enter(doc, '');
  } catch (error) {
    tell(doc.name, error);
  }
}

/** The bridge forgets an archive when nobody shows it any more. */
const forget = ({ about }) => system && about && closeArchive(about.id);

export const archives = {
  render,
  menus,
  init() {
    useTabs(APP, {
      state,
      fresh: () => ({ doc: blank() }),
      title: ({ doc }) => doc.name,
      isGiven: ({ doc }) => Boolean(doc.path),
      holds: ({ doc }) => (forget(doc), false),
    });
    guardClose(APP, () => {
      tabStates(APP).forEach((tab) => forget(tab.state.doc));
      return false;
    });
    onWindowsChange(() => {
      if (!windows.has(APP) && state.doc.path) state.doc = blank();
    });
    initArchiveJobs();
    initArchiveDialogs();
    initArchiveWork();
    registerActions({
      'archives:open': open,
      'archives:choose': async () => {
        const path = await chooseFile(
          system ? 'Downloads' : 'home',
          'Open an archive',
          ({ name }) => isArchive(name),
        );
        if (path) open(path);
      },
      'archives:pick': pick,
      'archives:up': up,
      'archives:look': () => look(),
      'archives:out': () => extract(system ? placeBeside(state.doc) : ''),
      'archives:to': extractTo,
      'archives:unlock': () => unlock(state.doc).catch((error) => tell(state.doc.name, error)),
    });
    addContextMenu('.archive-list [data-item]', itemMenu);
    document.addEventListener('pointerdown', startDrag);
    document.addEventListener('pointerdown', ({ target }) => {
      if (target.closest('.archives .body') && !target.closest('[data-item], button'))
        if (state.doc.chosen.refs.length) choose(nothing);
    });
    document.addEventListener(
      'click',
      ({ ctrlKey, metaKey, shiftKey }) => (held = { add: ctrlKey || metaKey, range: shiftKey }),
      true,
    );
    document.addEventListener('input', onInput);
    document.addEventListener('change', ({ target }) => {
      if (target.matches('[data-archive-names]')) useNames(target.value);
    });
    document.addEventListener('keydown', onKey);
  },
};
