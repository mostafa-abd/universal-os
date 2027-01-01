/**
 * Removing an app with everything that belongs to it. Nothing of it goes to the Trash, so the
 * question shows first what will be deleted, and how much room each part takes.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { system } from '../core/system.js';
import { appName, iconFor } from '../data/apps.js';
import { findApp } from '../data/catalog.js';
import { bytesOf, whatWasFreed } from '../data/cleaner.js';
import { formatBytes } from '../data/home-files.js';
import { removeApp, weighApp } from '../data/real-apps.js';
import { androidId, isWebApp, isWindowsProgram } from '../data/store-ids.js';
import { askApp } from '../shell/app-lock.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { openApps } from '../shell/real-windows.js';
import { closeWindow, renderWindow } from '../shell/windows.js';
import { fail } from './installer.js';
import { row } from './settings-rows.js';

/** Apps that are being removed at the moment. */
export const leaving = new Set();
/** The question on the screen: { id, weight, data, support }. The last two are to be deleted. */
let asked = null;

const toggle = (key, name) =>
  `<button class="switch" role="switch" aria-checked="${asked[key]}" aria-label="${name}" ${on('uninstall:part', key)}><i></i></button>`;

function part(name, size, detail = '', key = '') {
  const amount = size == null ? '' : `<span class="value">${formatBytes(size)}</span>`;
  return row(
    name,
    `<span class="setting-buttons">${amount}${key ? toggle(key, name) : ''}</span>`,
    detail,
  );
}

function parts() {
  const { id, weight } = asked;
  const { app, data, parts, files, support, folders } = weight;
  const rows = [];
  if (isWindowsProgram(id)) {
    const { with: others = [] } = findApp(id) ?? {};
    const more = others.length ? `Also removes ${esc(others.join(', '))}, which came with it` : '';
    rows.push(part('The program and its space', app, more));
    if (files)
      rows.push(
        part(
          files === 1 ? 'Also delete one document in it' : `Also delete ${files} documents in it`,
          data,
          'If you keep them, they are moved to your Documents',
          'data',
        ),
      );
    if (support)
      rows.push(part('Also remove Wine', support, 'No other program needs it', 'support'));
  } else if (isWebApp(id)) {
    rows.push(part('Its sign-in and data', data, 'Data saved on its website is not deleted'));
  } else if (androidId(id)) {
    rows.push(
      part('The app and its data', null, 'Pictures and downloads in Android are not deleted'),
    );
    if (support)
      rows.push(
        part('Also remove Android itself', support, 'None of your other apps need it', 'support'),
      );
  } else {
    rows.push(part('The app', app));
    // For a program from a file they are found by their names, so the person can see which they are.
    const which = folders?.length
      ? `Its folders: ${esc(folders.join(', '))}`
      : 'Files in your own folders are not deleted';
    if (data) rows.push(part('Also delete its data', data, which, 'data'));
    if (parts) rows.push(part('Parts that only it needs', parts));
  }
  return rows.join('');
}

const total = () => {
  const bytes = bytesOf(asked);
  return bytes
    ? `This frees about ${formatBytes(bytes)} and cannot be undone.`
    : 'This cannot be undone.';
};

async function ask(id) {
  const isWindows = isWindowsProgram(id);
  // Documents are the work of the user and not a part of the program, so they stay at first.
  const mine = { id, weight: null, data: !isWindows, support: isWindows };
  asked = mine;
  const title = `Remove ${appName(id)}?`;
  const isOpen = openApps().includes(id) ? 'It is open and will be closed. ' : '';
  openLayer(
    `<div class="dialog removal glass thick" role="alertdialog" aria-label="${title}">${iconFor(id)}<h2>${title}</h2><section class="group"><p>Searching for everything that belongs to it…</p></section><p>${isOpen}<span id="removal-total"></span></p><div><button ${on('layer:close')}>Cancel</button><button class="primary" disabled ${on('uninstall', id)}>Remove</button></div></div>`,
    { dim: true },
  );
  const shown = $('.removal');
  // Without the sizes it can still be removed. What leaves is the same.
  mine.weight = await weighApp(id).catch(() => ({ app: null, data: null }));
  if (!shown.isConnected || asked !== mine) return;
  $('section', shown).innerHTML = parts();
  $('#removal-total').textContent = total();
  $('.primary', shown).disabled = false;
}

function choose(key, element) {
  if (!asked) return;
  asked[key] = !asked[key];
  element.setAttribute('aria-checked', asked[key]);
  $('#removal-total').textContent = total();
}

async function remove(id) {
  const { data = true, support = false } = asked?.id === id ? asked : {};
  closeLayer();
  if (!system) return removeSample(id);
  if (leaving.has(id)) return;
  const name = appName(id);
  leaving.add(id);
  renderWindow('store');
  try {
    // The system ends every other app itself. A web app is only one window of Brave, and
    // when it was the last one, Brave needs a moment to end.
    if (isWebApp(id) && openApps().includes(id)) {
      closeWindow(id);
      await new Promise((done) => setTimeout(done, 1500));
    }
    const answer = await removeApp(id, { keep: !data, support });
    notify('store', `${name} was removed`, whatWasFreed(answer, !data));
  } catch ({ message }) {
    fail(id, `${name} was not removed`, message);
  } finally {
    leaving.delete(id);
    renderWindow('store');
  }
}

/** Elsewhere nothing was installed, so there is only an entry to take away. */
function removeSample(id) {
  closeWindow(id);
  setPref(
    'installed',
    prefs.installed.filter((other) => other !== id),
  );
  const kept = Object.entries(prefs.liveApps).filter(([other]) => other !== id);
  setPref('liveApps', Object.fromEntries(kept));
}

export const initRemoval = () =>
  registerActions({
    uninstall: remove,
    // Nobody deletes what is in a locked app without its password.
    'uninstall:ask': (id) => askApp(id, () => ask(id)),
    'uninstall:part': choose,
  });
