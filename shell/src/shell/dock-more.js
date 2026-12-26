/**
 * The top of the menu of an icon: the files that the app opened last, and what the app itself
 * offers. The menu is there at once, and the files come into it when they are known.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc } from '../core/dom.js';
import { turnNow } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { openPath } from '../apps/open-with.js';
import { isAppLocked } from '../data/app-locks.js';
import { appName } from '../data/apps.js';
import { namedFiles, ownActions, realActions } from '../data/dock-actions.js';
import { documentsOf } from '../data/office.js';
import { shellId, storeId } from '../data/store-ids.js';
import { throughDoor } from './app-lock.js';
import { item, line } from './menu.js';
import { notify } from './notifications.js';

/** What the preview shows, as it knows no files. */
const samples = {
  photos: ['Pictures/Beach.jpg', 'Pictures/Family/Lina.jpg'],
  editor: ['Documents/Ideas.txt', 'Documents/Shopping.md'],
};

const sample = (id) =>
  (id === 'office' ? documentsOf('home') : (samples[id] ?? []).map((path) => ({ path }))).map(
    ({ path, app = '' }) => ({ path, name: path.split('/').at(-1), with: app }),
  );

const row = ({ name, action, value }) => item(esc(name), action, value);

function rows(id, { files, actions }) {
  const recent = namedFiles(files).map((file) =>
    item(esc(file.label), 'dock:recent', `${id}\n${file.with}\n${file.path}`, {
      icon: 'documents',
      isOwn: true,
    }),
  );
  return [recent, realActions(id, actions).map(row)]
    .filter((part) => part.length)
    .map((part) => part.join('') + line)
    .join('');
}

/** What is known at once. */
export const ownActionRows = (id) => {
  const list = isAppLocked(id) ? [] : ownActions(id);
  return list.length ? list.map(row).join('') + line : '';
};

let asked = 0;

/** Asks for the rest, and puts it at the top, so that no row moves away from the pointer. */
export async function fillMenu(id, menu) {
  const mine = ++asked;
  if (isAppLocked(id)) return;
  const answer = system
    ? await call('apps.menu', storeId(id), prefs.language).catch(() => null)
    : { files: sample(id), actions: [] };
  const html = answer && rows(id, answer);
  if (!html || mine !== asked || menu.hidden || menu.dataset.leaving) return;
  menu.insertAdjacentHTML('afterbegin', html);
  turnNow();
}

/** The menu closed, or shows something else. */
export const forgetMenu = () => asked++;

async function openRecent(value) {
  const [id, entry, path] = value.split('\n');
  try {
    if (id === 'office') runAction('office:open', `${entry}:${path}`);
    else if (system) await openPath(path, entry);
    else runAction('dock:open', id);
  } catch ({ message }) {
    notify(id, path.split('/').at(-1), message);
  }
}

async function act(value) {
  const at = value.lastIndexOf(' ');
  const id = value.slice(0, at);
  try {
    await throughDoor(() => call('apps.act', storeId(id), value.slice(at + 1)));
  } catch ({ message }) {
    notify(shellId(id), appName(id), message);
  }
}

export function initDockMore() {
  registerActions({
    'dock:recent': openRecent,
    'dock:act': act,
    'dock:do'(what) {
      const [action, app, ...value] = what.split(' ');
      if (app) runAction('dock:open', app);
      // The window has to be on the page before something in it is used.
      setTimeout(() => runAction(action, value.join(' ')), app ? 60 : 0);
    },
  });
  new MutationObserver(() => $('#dock-menu').hidden && forgetMenu()).observe($('#dock-menu'), {
    attributes: true,
    attributeFilter: ['hidden'],
  });
}
