/**
 * The window that opens and saves files in all apps of the shell. The functions below answer with
 * what was chosen, or with null when the window was closed. A path is that of the computer; in a
 * browser it is the name of a sample folder, see data/text-files.js.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { signOf } from '../core/keys.js';
import { patch } from '../core/patch.js';
import { prefs } from '../core/prefs.js';
import { system } from '../core/system.js';
import { folderIcon, symbol } from '../art/icons.js';
import { changeKind, endIn, fitsEnds, problemOfName, withKind } from '../data/dialog-names.js';
import { diskPath, listDisks } from '../data/disks.js';
import { findFiles } from '../data/find-files.js';
import { folders, placeAt } from '../data/folders.js';
import { endOf, formatBytes } from '../data/home-files.js';
import { emptyQuery, isBlank, specOf } from '../data/searches.js';
import { click, nothing, only } from '../data/selection.js';
import {
  firstFavourites,
  nameOfEntry,
  placeOfEntry,
  rememberFolder,
} from '../data/sidebar-places.js';
import {
  folderAbove,
  folderName,
  folderOf,
  listFolder,
  listFound,
  makeFolder,
  pathIn,
} from '../data/text-files.js';
import { cancel, give, show } from './file-ask.js';
import { firstPicture, markOf } from './previews.js';

/** So many rows are drawn. Whoever has more in a folder searches in it. */
const MOST = 500;
const RECENT = 5;
/** Kinds whose own picture needs more than the name. */
const PLAIN = ['picture', 'launcher', 'app'];

let box = null;
let timer;

const frame = () => $('.file-dialog');
const pathOf = (place) => (system ? folders[place]?.path : place);
const placeOf = (path) => (system ? placeAt(path) : path);
const isFolder = ({ kind }) => kind === 'folder';

/* ---------- Drawing ---------- */

function sidebar() {
  const row = (path, name, icon) =>
    `<button type="button" ${on('dialog:go', path)} data-key="${esc(path)}" aria-pressed="${path === box.folder}">${symbol(icon)}<span dir="auto">${esc(name)}</span></button>`;
  const known = (entries) =>
    entries
      .map((entry) => [placeOfEntry(entry), nameOfEntry(entry)])
      .filter(([place]) => place && place !== 'applications' && pathOf(place) !== undefined)
      .map(([place, name]) => row(pathOf(place), name, markOf(place) ?? 'folder'));
  const mine = prefs.sidebarFavourites ?? firstFavourites;
  const recent = prefs.recentFolders.filter((entry) => !mine.includes(entry)).slice(0, RECENT);
  const disks = listDisks()
    .filter(({ state, readOnly }) => state === 'ready' && !(box.saves && readOnly))
    .map(({ id, name, server }) => row(diskPath(id), name, server ? 'server' : 'disk'));
  const group = (title, rows) =>
    rows.length ? `<section data-key="${title}"><h3>${title}</h3>${rows.join('')}</section>` : '';
  return (
    group('Favorites', known(['home', ...mine.filter((entry) => entry !== 'home')])) +
    group('Recent Folders', known(recent)) +
    group('Disks', disks)
  );
}

/** Folders are always there, to look into them. Files only when they can be the answer. */
const listed = () =>
  (box.found ?? box.items ?? []).filter(
    (item) => isFolder(item) || box.saves || (box.files && fitsEnds(item, ends())),
  );
const ends = () => (box.saves ? null : (box.kinds[box.kind]?.[1] ?? null));

function row(item) {
  const { name, path, bytes, is } = item;
  const picture = isFolder(item)
    ? folderIcon()
    : firstPicture({ kind: PLAIN.includes(is) ? 'file' : is, name, label: endOf(name) });
  const more = box.found
    ? folderName(folderOf(path)) || 'Home'
    : isFolder(item) || bytes == null
      ? ''
      : formatBytes(bytes);
  return `<button type="button" role="option" tabindex="-1" data-path="${esc(path)}" data-key="${esc(path)}" aria-selected="${box.chosen.refs.includes(path)}">${picture}<span dir="auto">${esc(name)}</span><small dir="auto" data-ours>${esc(more)}</small></button>`;
}

function emptyText() {
  if (box.query) return box.isBusy ? 'Searching…' : 'Nothing found';
  if (!box.items) return 'Opening…';
  return box.files ? 'Nothing here can be opened' : 'No folders in here';
}

const chosenItems = () => {
  const all = new Map(listed().map((item) => [item.path, item]));
  return box.chosen.refs.map((path) => all.get(path)).filter(Boolean);
};

/** What the button does now: open a folder, choose, save or replace. */
function buttonNow() {
  const items = chosenItems();
  if (box.saves) return box.replaces ? 'Replace' : box.go;
  const looksInto = box.files && !box.folders && items.length === 1 && isFolder(items[0]);
  return looksInto ? 'Open' : box.go;
}
const canGo = () =>
  box.saves ? Boolean(box.items) : (box.folders && !box.many) || chosenItems().length > 0;

function draw() {
  const dialog = frame();
  if (!dialog || !box) return;
  const above = folderAbove(box.folder);
  patch($('nav', dialog), sidebar());
  const title = box.query ? 'Search' : (folderName(box.folder) ?? 'Home');
  $('h2', dialog).textContent = title || 'Home';
  $('[data-action="dialog:above"]', dialog).disabled = above == null;
  const rows = listed();
  const list = $('.file-dialog-list', dialog);
  patch(
    list,
    (box.making
      ? `<label class="new-folder" data-key="new">${folderIcon()}<input name="folder" value="New Folder" aria-label="Name of the folder" dir="auto" autocomplete="off" spellcheck="false" maxlength="200"></label>`
      : '') +
      (rows.slice(0, MOST).map(row).join('') ||
        `<p class="empty" data-key="none">${esc(box.problem || emptyText())}</p>`) +
      (rows.length > MOST
        ? `<p class="empty" data-key="more">There are more items. Search to narrow the list.</p>`
        : ''),
  );
  $('[role="alert"]', dialog).textContent = box.note || (rows.length ? box.problem : '');
  Object.assign($('.primary', dialog), { textContent: buttonNow(), disabled: !canGo() });
}

/* ---------- Looking around ---------- */

async function go(folder) {
  const mine = box;
  if (!mine) return;
  mine.stop?.();
  clearTimeout(timer);
  Object.assign(mine, {
    ...{ folder, items: null, found: null, query: '', chosen: nothing, making: false },
    ...{ problem: '', note: '', replaces: '', stop: null },
  });
  $('[type="search"]', frame()).value = '';
  draw();
  const news = await listFolder(folder, mine.dots).then(
    (items) => ({ items }),
    ({ message }) => ({ items: [], problem: message }),
  );
  if (box !== mine || mine.folder !== folder) return;
  Object.assign(mine, news);
  draw();
  $('.file-dialog-list', frame())?.scrollTo(0, 0);
}

/** Looks in the folder that is open and in all folders inside it. */
function search(text) {
  const mine = box;
  mine.stop?.();
  clearTimeout(timer);
  const query = { ...emptyQuery, text, by: 'name', in: mine.folder };
  if (!system) query.where = 'home';
  mine.query = isBlank(query) ? '' : text;
  Object.assign(mine, { found: mine.query ? [] : null, isBusy: Boolean(mine.query), stop: null });
  Object.assign(mine, { chosen: nothing, making: false });
  draw();
  if (!mine.query) return;
  timer = setTimeout(() => {
    mine.stop = findFiles(
      specOf(query, { hidden: mine.dots }),
      ({ items, isDone, problem }) => {
        if (box !== mine || mine.query !== text) return;
        mine.found = listFound(items);
        Object.assign(mine, { isBusy: !isDone, problem: problem ?? '' });
        draw();
      },
      MOST,
    );
  }, 200);
}

/* ---------- Choosing ---------- */

function pick(path, held) {
  const order = listed().map((item) => item.path);
  box.chosen = box.many ? click(box.chosen, path, held, order) : only(path);
  const item = listed().find((one) => one.path === path);
  if (box.saves && item && !isFolder(item)) {
    $('[name="name"]', frame()).value = item.name;
    Object.assign(box, { note: '', replaces: '' });
  }
  draw();
  const node = [...frame().querySelectorAll('[data-path]')].find(
    (one) => one.dataset.path === path,
  );
  node?.focus({ preventScroll: true });
  node?.scrollIntoView({ block: 'nearest' });
}

/** The folder counts for the next time, too. */
function finish(value, folder) {
  box.stop?.();
  clearTimeout(timer);
  rememberFolder(placeOf(folder));
  give(value, frame());
}

function save() {
  const field = $('[name="name"]', frame());
  const typed = field.value.trim();
  const name = typed && withKind(typed, box.kinds[box.kind]?.[0], box.isExact);
  const { folder, items } = box;
  const problem = problemOfName(name, items, box.isForApp);
  if (problem) return (Object.assign(box, { note: problem, replaces: '' }), draw());
  const isThere = items.some((item) => item.name === name);
  if (isThere && box.replaces !== name) {
    const note = box.isForApp
      ? `“${name}” already exists here. If you replace it, its current contents will be deleted.`
      : `“${name}” already exists here. If you replace it, it will be moved to the Trash.`;
    return (Object.assign(box, { note, replaces: name }), draw());
  }
  finish({ folder, name, path: pathIn(folder, name), replaces: isThere }, folder);
}

/** The button, Return, or a double click. */
async function submit() {
  if (box.making) return makeNow();
  if (!canGo()) return;
  const items = chosenItems();
  const [one] = items;
  // What was found is saved into its own folder, and a chosen folder is opened first.
  if (box.saves) return items.length === 1 && isFolder(one) ? go(one.path) : save();
  if (box.many) {
    if (!box.folders && items.length === 1 && isFolder(one)) return go(one.path);
    const good = box.folders ? items : items.filter((item) => !isFolder(item));
    return good.length ? finish(good, box.folder) : undefined;
  }
  if (one && isFolder(one) && !box.folders) return go(one.path);
  const folder = one ? isFolder(one) && one.path : box.folder;
  const path = one?.path ?? box.folder;
  const answer = box.tells ? (folder === false ? { path } : { folder }) : path;
  finish(answer, folder === false ? folderOf(path) : folder);
}

function askFolder() {
  if (!box?.items || box.query) return;
  Object.assign(box, { making: true, chosen: nothing, note: '', replaces: '' });
  draw();
  $('.file-dialog-list', frame()).scrollTo(0, 0);
  $('[name="folder"]', frame()).select();
}

async function makeNow() {
  const mine = box;
  const name = $('[name="folder"]', frame()).value.trim();
  mine.making = false;
  if (!name) return draw();
  try {
    const path = await makeFolder(mine.folder, name);
    if (box === mine) await go(path);
  } catch ({ message }) {
    if (box !== mine) return;
    mine.note = message;
    draw();
  }
}

/* ---------- Opening the window ---------- */

function open(wish, folder) {
  box = {
    ...{ files: false, folders: false, many: false, saves: false, kinds: [], kind: 0, go: 'Open' },
    ...{ folder: '', items: null, found: null, query: '', chosen: nothing, problem: '', note: '' },
    ...{ dots: false, isForApp: false, about: '', choices: [], ...wish },
  };
  const { title, saves, name = '', kinds, about, choices } = box;
  const kind =
    kinds.length > 1
      ? `<label class="kind">Kind<select name="kind">${kinds.map(([, , label], i) => `<option value="${i}" ${i === box.kind ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`
      : '';
  const more = choices.length
    ? `<div class="app-choices">${choices
        .map(({ label, options, value }, i) =>
          options.length
            ? `<label><span dir="auto" data-ours>${esc(label)}</span><select data-choice="${i}">${options.map(([id, text]) => `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`
            : `<label><input type="checkbox" data-choice="${i}" ${value === 'true' ? 'checked' : ''}><span dir="auto" data-ours>${esc(label)}</span></label>`,
        )
        .join('')}</div>`
    : '';
  const top =
    (about && `<p dir="auto" data-ours>${esc(about)}</p>`) +
    (saves
      ? `<label class="save-as">Save As:<input name="name" value="${esc(name)}" dir="auto" autocomplete="off" spellcheck="false" maxlength="200"></label>`
      : '');
  const answered = show(
    `<form class="dialog file-dialog glass thick" data-form="file-dialog" role="dialog" aria-label="${esc(title)}" novalidate>${top && `<div class="top">${top}</div>`}<header><button type="button" ${on('dialog:above')} aria-label="Folder above" title="Folder above">${symbol('back', 2)}</button><h2 dir="auto" data-ours></h2><label class="search-field">${symbol('search', 2)}<input type="search" placeholder="Search" aria-label="Search in this folder" autocomplete="off" spellcheck="false" maxlength="300"></label></header><nav aria-label="Places"></nav><div class="file-dialog-list" role="listbox" aria-label="${esc(title)}" ${box.many ? 'aria-multiselectable="true"' : ''}></div>${more}<p class="problem" role="alert"></p><footer><button type="button" ${on('dialog:new-folder')}>New Folder</button>${kind}<span class="grow"></span>${cancel}<button class="primary"></button></footer></form>`,
  );
  // The samples of a browser have names of their own: "documents" and not "Documents".
  const sample = folder.toLowerCase();
  go(system ? folder : folders[sample] ? sample : 'home');
  if (wish.note) $('[role="alert"]', frame()).textContent = box.note = wish.note;
  if (saves) {
    const field = $('[name="name"]', frame());
    field.focus();
    // The end of the name stays when the user types another one.
    field.setSelectionRange(0, name.length - endIn(name).length);
  } else $('.file-dialog-list', frame()).focus();
  const mine = box;
  return answered.then((value) => {
    mine.stop?.();
    if (box === mine) box = null;
    return value;
  });
}

const asKinds = (fits) => (Array.isArray(fits) ? fits : fits ? [['', fits, '']] : []);

/**
 * One file. `fits` is a pattern for its name, a function that gets the entry, or a list of
 * ['', fits, label] to choose from.
 */
export const chooseFile = (folder, title = 'Open', fits = null, go = 'Open') =>
  open({ title, files: true, kinds: asKinds(fits), go }, folder);

/** Several files at once: [{ path, name, bytes, kind }]. With `folders`, folders count too. */
export const chooseFiles = (folder, title, { folders: takes = false, go = 'Open' } = {}) =>
  open({ title, files: true, folders: takes, many: true, go }, folder);

/** One folder. The one that is open counts when none is chosen in it. */
export const chooseFolder = (folder, go = 'Choose', title = 'Choose a folder') =>
  open({ title, folders: true, go }, folder);

/** A file or a folder. */
export const chooseAnything = (folder, go = 'Choose', title = 'Choose a file or folder') =>
  open({ title, files: true, folders: true, go }, folder);

/** The same, but the answer says which one it is: { path } or { folder }. */
export const chooseFileOrFolder = (folder, title, fits = null, go = 'Choose') =>
  open({ title, files: true, folders: true, tells: true, kinds: asKinds(fits), go }, folder);

/**
 * A place and a name for a new file: { folder, name, path, replaces }. `replaces` says that a file
 * is there, and the user has agreed. `kinds` are [end, fits, label], with the end of each kind.
 * `isExact` lets no other end through than the one of the chosen kind.
 */
export function chooseTarget(folder, name, kinds = [], { isExact = false } = {}) {
  const kind = Math.max(
    0,
    kinds.findIndex(([end]) => end === endIn(name)),
  );
  return open({ title: 'Save', saves: true, go: 'Save', name, kinds, kind, isExact }, folder);
}

/**
 * The same window for an installed app, see files-for-apps.js. `about` says who asks. `choices` are
 * the questions of the app itself: { id, label, options, value }. Answers with { value, kind,
 * choices }, where the value is that of the functions above.
 */
export async function chooseForApp(wish, folder) {
  const choices = wish.choices.map((choice) => ({ ...choice }));
  const answered = open({ ...wish, choices, isForApp: true }, folder);
  const mine = box;
  const value = await answered;
  const chosen = Object.fromEntries(choices.map(({ id, value: now }) => [id, now]));
  return value === null ? null : { value, kind: mine.kind, choices: chosen };
}

/* ---------- Mouse and keys ---------- */

const pathAt = (target) => target.closest?.('.file-dialog [data-path]')?.dataset.path;

function press(event) {
  if (!box || !event.target.closest?.('.file-dialog')) return;
  const { key, target } = event;
  if (signOf(event) === 'H' && event.ctrlKey && box.isForApp) {
    box.dots = !box.dots;
    event.preventDefault();
    event.stopPropagation();
    return go(box.folder);
  }
  const isField = target.matches('input, select');
  if (key === 'Escape' && box.making) {
    box.making = false;
    draw();
  } else if (key === 'Escape' && target.matches('[type="search"]') && target.value) {
    target.value = '';
    search('');
  } else if (signOf(event) === 'F' && (event.metaKey || event.ctrlKey)) {
    $('[type="search"]', frame()).focus();
  } else if (key === 'ArrowUp' || key === 'ArrowDown') {
    if (target.matches('select') || target.name === 'folder') return;
    const order = listed()
      .slice(0, MOST)
      .map((item) => item.path);
    if (event.altKey || event.metaKey) {
      const above = folderAbove(box.folder);
      const one = chosenItems()[0];
      if (key === 'ArrowUp' && above != null) go(above);
      else if (key === 'ArrowDown' && one && isFolder(one)) go(one.path);
    } else if (order.length) {
      const at = order.indexOf(box.chosen.lead);
      const next = at < 0 ? 0 : at + (key === 'ArrowDown' ? 1 : -1);
      if (order[next]) pick(order[next], { range: event.shiftKey });
    }
  } else if (key === 'Enter' && target.dataset.path) submit();
  else if (key === 'Backspace' && !isField) {
    const above = folderAbove(box.folder);
    if (above != null) go(above);
  } else return;
  event.preventDefault();
  event.stopPropagation();
}

export function initFileDialog() {
  registerActions({
    // While the window goes away it can still be pressed.
    'dialog:go': (path) => box && go(path),
    'dialog:above': () => box && go(folderAbove(box.folder) ?? ''),
    'dialog:new-folder': () => box && askFolder(),
  });
  document.addEventListener('click', (event) => {
    const path = pathAt(event.target);
    if (path === undefined || !box) return;
    // The second click of a double click must not take away what the first one chose.
    if (event.detail < 2)
      pick(path, {
        // A finger has no key to hold.
        add: event.ctrlKey || event.metaKey || event.pointerType === 'touch',
        range: event.shiftKey,
      });
  });
  document.addEventListener('dblclick', (event) => {
    const path = pathAt(event.target);
    if (path === undefined || !box) return;
    const item = listed().find((one) => one.path === path);
    if (item && isFolder(item)) return go(path);
    box.chosen = only(path);
    submit();
  });
  // Before the keys of the apps, which are behind the window.
  addEventListener('keydown', press, true);
  document.addEventListener('submit', (event) => {
    if (event.target.dataset.form !== 'file-dialog') return;
    event.preventDefault();
    if (box) submit();
  });
  document.addEventListener('input', ({ target }) => {
    if (!box || !target.closest('.file-dialog')) return;
    if (target.type === 'search') return search(target.value);
    if (target.name === 'folder') return;
    if (target.dataset.choice) {
      const isBox = target.type === 'checkbox';
      box.choices[target.dataset.choice].value = isBox ? String(target.checked) : target.value;
      return;
    }
    if (target.name === 'kind') {
      box.kind = Number(target.value);
      const field = $('[name="name"]', frame());
      if (field) field.value = changeKind(field.value.trim(), box.kinds[box.kind][0], box.kinds);
    }
    // Another name is another question.
    Object.assign(box, { note: '', replaces: '' });
    draw();
  });
  document.addEventListener('focusout', ({ target, relatedTarget }) => {
    if (target.name !== 'folder' || !box?.making || !frame()?.contains(target)) return;
    if (relatedTarget?.dataset.action !== 'layer:close') makeNow();
  });
}
