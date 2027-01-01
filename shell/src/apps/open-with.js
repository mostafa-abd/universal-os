/** Which app opens a file: the menu "Open With", the list of all apps and the default. */
import { registerActions, runAction } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { imageIcon, symbol } from '../art/icons.js';
import { iconFor } from '../data/apps.js';
import { namesOf } from '../data/default-apps.js';
import { noteOpened } from '../data/file-history.js';
import { findItem, pathOf } from '../data/folders.js';
import { fileUrl } from '../data/home-files.js';
import { beforeOpening } from '../data/office.js';
import { shellId } from '../data/store-ids.js';
import { systemApps } from '../data/system-apps.js';
import { findApp } from '../data/catalog.js';
import { throughDoor } from '../shell/app-lock.js';
import { item as menuItem, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { foldout } from './foldout.js';
import { openInShell } from './openers.js';
import { openQuickLook } from './quick-look.js';

/** Apps of the shell for a file, when no other program says that it opens it. */
const own = { picture: 'photos', audio: 'music', text: 'editor' };
const canOpen = ({ kind, link }) =>
  !link && !['folder', 'app', 'launcher', 'installer'].includes(kind);

/** The picture of an app as the bridge describes it: { id, name, icon, app }. */
export function pictureOf({ id: file, app, icon }) {
  // Brave brings its picture along in its own folder, where only the shell looks for it.
  const id = file === 'brave-browser.desktop' ? 'browser' : shellId(app ?? '');
  if (systemApps[id] || findApp(id)) return iconFor(id);
  return icon ? imageIcon(esc(fileUrl(icon)), true) : iconFor('');
}

async function start(path, id) {
  await beforeOpening(path);
  const answer = await throughDoor(() => call('files.open', path, id));
  if (answer?.own) openInShell(answer.own, path);
}

/** Opens a file with the app that is set for its kind, or with the one that was chosen. */
export async function openPath(path, id = '') {
  await start(path, id);
  noteOpened(path);
}

/** Opens a copy that the computer made, so it does not belong into Recents. */
export const openCopy = (path) => start(path, '');

/** What opens an installer. */
const installerOf = (path) =>
  ({ apk: 'android:open', deb: 'packages:open' })[/[^.]*$/.exec(path)[0].toLowerCase()] ??
  'windows:open';

/** A double click. Installers have a way of their own, and no app is needed to see a film. */
export async function openFile(ref) {
  const { kind, path, name } = findItem(ref);
  if (kind === 'installer') return runAction(installerOf(path), path);
  try {
    await openPath(path);
  } catch (error) {
    if (own[kind]) openInShell(own[kind], path);
    else if (kind === 'video' && findItem(ref)) openQuickLook(ref);
    else notify('files', name, error.message);
  }
}

/* ---------- The menu ---------- */

const appRow = (ref, app, label) =>
  `<button role="menuitem" ${on('files:open-with', `${ref} ${app.id}`)}><i class="app">${pictureOf(app)}</i><span>${esc(label)}</span></button>`;

function rows(ref, { app, apps }) {
  const all = app ? [app, ...apps.filter(({ id }) => id !== app.id)] : apps;
  const names = namesOf(all);
  const list = all.map((one, i) =>
    appRow(ref, one, i === 0 && app ? `${names[0]} (default)` : names[i]),
  );
  if (app && list.length > 1) list.splice(1, 0, line);
  return (
    (list.join('') || menuItem('No app here can open it', '', '', { disabled: true })) +
    line +
    menuItem('Other…', 'files:choose-app', ref)
  );
}

/** The menu is there at once. The apps come into it as soon as they are known. */
export function openWithMenu(ref) {
  const item = findItem(ref);
  if (!system || !item.path || !canOpen(item) || item.gone) return '';
  call('defaults.apps', item.path)
    .then((answer) => rows(ref, answer))
    .catch(({ message }) => menuItem(esc(message), '', '', { disabled: true }))
    .then(fill);
  return submenu('Open With', '<button role="menuitem" data-loading disabled>Searching…</button>');
}

function fill(html) {
  const holder = $$('#context-menu template').find(({ content }) => $('[data-loading]', content));
  if (holder) holder.innerHTML = html;
  const open = $('#submenu [data-loading]')?.parentElement;
  if (open) open.innerHTML = html;
}

/* ---------- Every app ---------- */

/** What the open dialog is about: { ref, path, name, apps, chosen }. */
let choice = null;

const choiceRow = (app, label) =>
  `<label><input type="radio" name="app" value="${esc(app.id)}" ${app.id === choice.chosen ? 'checked' : ''}>${pictureOf(app)}<span>${esc(label)}</span></label>`;

async function chooseApp(ref) {
  const { path, name } = findItem(ref) ?? {};
  if (!path) return;
  try {
    const [known, every] = await Promise.all([call('defaults.apps', path), call('defaults.every')]);
    const fitting = new Set(known.apps.map(({ id }) => id));
    const others = every.filter(({ id }) => !fitting.has(id));
    choice = { path, name, type: known.type, chosen: known.app?.id ?? known.apps[0]?.id };
    const list = (apps) => {
      const names = namesOf(apps);
      return apps.map((app, i) => choiceRow(app, names[i])).join('');
    };
    openLayer(
      `<form class="dialog app-choice glass thick" data-form="open-with" role="dialog" aria-label="Choose an app"><h2>Open “${esc(name)}” with</h2><div class="app-list">${known.apps.length ? `<h3>Made for this file type</h3>${list(known.apps)}` : ''}${others.length ? `<h3>Other apps</h3>${list(others)}` : ''}</div><label class="always"><input type="checkbox" name="always"> Always open files of this type with this app<small>${esc(known.about)}</small></label><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Open</button></div></form>`,
      { dim: true },
    );
  } catch ({ message }) {
    notify('files', name, message);
  }
}

async function onSubmit(form) {
  const { app, always } = form.elements;
  const { path, name, type } = choice;
  if (!app?.value) return;
  closeLayer();
  try {
    if (always.checked) await call('defaults.set', type, app.value);
    await openPath(path, app.value);
  } catch ({ message }) {
    notify('files', name, message);
  }
}

/* ---------- The window with the information ---------- */

/** What is known of the file in that window: { path, answer }. */
let shown = { path: null, answer: null };
/** The next look asks again, because another app may have been chosen meanwhile. */
export const forgetApps = () => (shown = { path: null, answer: null });

/** The part "Open with" of Get Info. `draw()` shows it again when the apps are known. */
export function infoPart(ref, draw) {
  const item = findItem(ref);
  if (!system || !item?.path || !canOpen(item) || item.gone) return '';
  const path = pathOf(ref);
  if (shown.path !== path) {
    shown = { path, answer: null };
    call('defaults.apps', path)
      .catch(() => null)
      .then((answer) => {
        if (shown.path !== path) return;
        shown.answer = answer;
        draw();
      });
  }
  const { answer } = shown;
  if (!answer) return '';
  const { app, apps, about } = answer;
  const names = namesOf(apps);
  const options = apps.map(
    (one, i) =>
      `<option value="${esc(one.id)}" ${one.id === (shown.chosen ?? app?.id) ? 'selected' : ''}>${esc(names[i])}</option>`,
  );
  const chosen = apps.find(({ id }) => id === (shown.chosen ?? app?.id));
  const isNew = shown.chosen && shown.chosen !== app?.id;
  return foldout(
    'Open with',
    `<div class="info-apps">${
      options.length
        ? `<span class="default-app">${chosen ? pictureOf(chosen) : ''}<label class="select"><select data-info-app aria-label="App">${options.join('')}</select>${symbol('select', 2.2)}</label></span><p>Use this app for every file of this type (${esc(about)}).</p><button class="text-button" ${isNew ? on('info:change-all') : 'disabled'}>Change All…</button>`
        : '<p>No app here can open it.</p>'
    }</div>`,
  );
}

function askChangeAll() {
  const { answer, chosen } = shown;
  const app = answer.apps.find(({ id }) => id === chosen);
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Change all"><h2>Open all files of this type with “${esc(app.name)}”?</h2><p>It will open every file of the type “${esc(answer.about)}”.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('info:change-all-now')}>Change All</button></div></div>`,
    { dim: true },
  );
}

/** `redraw()` draws the Info window again. */
export function initOpenWith(redraw) {
  registerActions({
    'files:open-with': (pair) => {
      const at = pair.indexOf(' ');
      const { path, name } = findItem(pair.slice(0, at)) ?? {};
      if (path)
        openPath(path, pair.slice(at + 1)).catch(({ message }) => notify('files', name, message));
    },
    'files:choose-app': chooseApp,
    'info:change-all': askChangeAll,
    'info:change-all-now': async () => {
      closeLayer();
      const { answer, chosen, path } = shown;
      try {
        await call('defaults.set', answer.type, chosen);
        shown = { path, answer: await call('defaults.apps', path) };
      } catch ({ message }) {
        notify('files', 'The app was not changed', message);
      }
      redraw();
    },
  });
  document.addEventListener('submit', (event) => {
    if (event.target.dataset.form === 'open-with') onSubmit(event.target);
  });
  document.addEventListener('change', ({ target }) => {
    if (target.dataset.infoApp === undefined) return;
    shown.chosen = target.value;
    redraw();
  });
}
