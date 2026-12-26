/** Going to a folder by typing its path: ⇧⌘G as on a Mac, Ctrl L as in Windows. */
import { registerActions, runAction } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { findByPath, folderPath, folders, placeAt, refreshFolders } from '../data/folders.js';
import { pageAddress, typedPath, writtenPath } from '../data/typed-path.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';

const MOST = 8;
let current = () => 'home';
let reveal = () => {};
/** The folders that fit what was typed: { name, path }, and which one is marked. */
let found = [];
let marked = -1;
let turn = 0;

const base = () => folderPath(current()) ?? '';

function ask() {
  const start = folders[current()]?.virtual ? '~/' : writtenPath(base());
  openLayer(
    `<form class="dialog go-to glass thick" data-form="go-to" role="dialog" aria-label="Go to folder"><label class="search-field">${symbol('forward', 2)}<input id="go-to" value="${esc(start)}" aria-label="Path" autocomplete="off" spellcheck="false" autocapitalize="off"></label><div class="go-to-list" role="listbox"></div><p>Type a path such as ~/Documents. The Tab key completes it.</p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Go</button></div></form>`,
    { dim: true },
  );
  const field = $('#go-to');
  field.focus();
  field.select();
  found = [];
  look();
}

function draw() {
  const list = $('.go-to-list');
  if (!list) return;
  list.innerHTML = found
    .map(
      ({ name, path }, i) =>
        `<button type="button" role="option" aria-selected="${i === marked}" ${on('files:go-path', path)}>${symbol('folder', 1.8)}<span>${esc(name)}</span><small>${esc(writtenPath(path))}</small></button>`,
    )
    .join('');
}

/** Looks for folders that begin like the last word of the path. */
async function look() {
  const mine = ++turn;
  const path = typedPath($('#go-to')?.value ?? '', base());
  found = [];
  marked = -1;
  if (path !== null) {
    const at = path.lastIndexOf('/');
    const place = placeAt(path.slice(0, Math.max(at, 0)));
    if (place) await refreshFolders(place);
    if (mine !== turn) return;
    const word = path.slice(at + 1).toLowerCase();
    const fits = ({ kind, target, name }) =>
      kind === 'folder' && target && name.toLowerCase().startsWith(word);
    found = (folders[place]?.items ?? [])
      .filter(fits)
      .slice(0, MOST)
      .map(({ name, target }) => ({ name, path: folderPath(target) }));
  }
  draw();
}

function say(text) {
  const note = $('[data-form="go-to"] p');
  if (note) note.textContent = text;
}

async function go(text) {
  if (pageAddress(text)) return (closeLayer(), runAction('servers:connect', text.trim()));
  const path = typedPath(text, base());
  if (path === null) return say('Files shows your home folder and the connected disks.');
  await openAt(path);
}

/** Opens a folder at a path, or shows a file in its folder. */
async function openAt(typed) {
  const dialog = $('[data-form="go-to"]');
  const path = typed.replace(/\/$/, '');
  const ref = path ? await findByPath(path) : null;
  if (path && !ref && (system || !placeAt(path))) {
    const isTop = placeAt(path) && !path.replace(/^\/disk:\d+/, '');
    if (!isTop) return say('There is no folder with this name.');
  }
  // It was cancelled while this looked.
  if (!dialog?.isConnected) return;
  closeDialog(dialog);
  const place = placeAt(path);
  if (ref && !isFolder(ref)) return reveal(ref);
  if (place) runAction('files:go', place);
}
const isFolder = (ref) => {
  const [place, id] = ref.split('/');
  return folders[place].items.some((item) => String(item.id) === id && item.kind === 'folder');
};

function onKey(event) {
  if (event.target.id !== 'go-to') return;
  const { key } = event;
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    marked = Math.max(-1, Math.min(found.length - 1, marked + (key === 'ArrowDown' ? 1 : -1)));
    draw();
    $$('.go-to-list button')[marked]?.scrollIntoView({ block: 'nearest' });
  } else if (key === 'Tab' && !event.shiftKey && found.length) {
    event.target.value = `${writtenPath(found[Math.max(0, marked)].path)}/`;
    look();
  } else if (key === 'Enter' && marked >= 0) openAt(found[marked].path);
  else return;
  event.preventDefault();
}

/** `current()` is the open folder and `reveal(ref)` shows a file in its folder. */
export function initGoTo(hooks) {
  ({ current, reveal } = hooks);
  registerActions({
    'files:go-to': ask,
    'files:go-path': (path) => openAt(path),
  });
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('input', ({ target }) => target.id === 'go-to' && look());
  document.addEventListener('submit', (event) => {
    if (event.target.dataset.form !== 'go-to') return;
    event.preventDefault();
    go($('#go-to').value);
  });
}
