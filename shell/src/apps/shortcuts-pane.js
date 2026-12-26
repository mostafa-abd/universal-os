/** Keyboard › Shortcuts: every shortcut with its keys, and the ones that the user made. */
import { joined, t } from '../core/language.js';
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import {
  insideKeys,
  isChanged,
  mainKeys,
  ownersOf,
  standardKeys,
  whyNot,
  withKeys,
} from '../core/shortcuts.js';
import { system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { appName, iconFor } from '../data/apps.js';
import { automationOf } from '../data/automation-apps.js';
import { findShortcut, shortcutGroups, shortcuts } from '../data/shortcuts.js';
import { systemApps } from '../data/system-apps.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { renderWindow } from '../shell/windows.js';
import { chooseAnything } from './file-dialog.js';
import { keycaps, keysButton, record, recorderNote, recordingOf } from './keys-recorder.js';
import { button, group, heading, intro, row } from './settings-rows.js';

const draw = () => renderWindow('settings');
let query = '';

/** Every app of this computer, by name, for menus: [[id, name]]. */
export const appChoices = () =>
  [
    ...Object.keys(systemApps).filter((id) => id !== 'apps' && !systemApps[id].hidden),
    ...prefs.installed,
  ]
    .map((id) => [id, appName(id)])
    .sort(([, a], [, b]) => a.localeCompare(b));

/* ---------- Changing one ---------- */

function save(id, keys) {
  const next = withKeys(id, keys);
  prefs.shortcuts = next.shortcuts;
  setPref('ownShortcuts', next.ownShortcuts);
}

/** The keys of a shortcut after the ones at `place` changed. */
function withPlace(id, place, keys) {
  if (!findShortcut(id)) return keys ? [keys] : [];
  const list = [...mainKeys(id)];
  if (keys) list[place] = keys;
  else list.splice(place, 1);
  return [...new Set(list)];
}

let question = null;

function askToTake(id, keys, list, owners) {
  question = { id, list };
  const names = (list) => joined(list.map(({ name }) => `“${esc(t(name))}”`));
  const ours = owners.filter((owner) => owner.id);
  const text = [
    ours.length ? `They belong to ${names(ours)}, which will lose them if you use them here.` : '',
    ours.length < owners.length
      ? `Apps use them for ${names(owners.filter((owner) => !owner.id))} and would no longer receive them.`
      : '',
  ];
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="These keys are in use">${keycaps(keys)}<h2>These keys are in use</h2><p>${text.join(' ')}</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('shortcut:take')}>Use Here</button></div></div>`,
    { dim: true },
  );
}

/** Returns a reason when the keys cannot be used. */
function choose(id, place, keys) {
  const one = findShortcut(id) ?? { above: true };
  const reason = keys && whyNot(keys, one);
  if (reason) return reason;
  const list = withPlace(id, place, keys);
  const owners = keys ? ownersOf(keys, id) : [];
  if (owners.length) askToTake(id, keys, list, owners);
  else save(id, list);
}

const recorderId = (id, place) => `${id} ${place}`;

/** The row of one shortcut. Other panes show some of them too. */
export function shortcutRow({ id, name, above, app }, detail = '') {
  const keys = mainKeys(id);
  const places = Math.max(1, keys.length);
  const canAdd = keys.length === 1 && above;
  const recorded = [0, 1, 2].find((place) => recordingOf(recorderId(id, place)));
  const inside = insideKeys(id).filter((one) => !keys.includes(one));
  const about = [
    detail,
    above || app ? '' : 'In the apps of Universal OS',
    inside.length ? `Also ${joined(inside)} while the desktop is in front` : '',
  ];
  const note =
    recorded != null
      ? recorderNote(recorderId(id, recorded))
      : esc(about.filter(Boolean).map(t).join('. '));
  const buttons = Array.from({ length: places }, (_, place) =>
    keysButton(recorderId(id, place), 'shortcut:record', recorderId(id, place), keys[place]),
  );
  const more =
    canAdd && (recorded === 1 || recorded == null)
      ? keysButton(recorderId(id, 1), 'shortcut:record', recorderId(id, 1), '', symbol('plus', 2))
      : '';
  const restore = isChanged(id)
    ? `<button class="round-button" ${on('shortcut:restore', id)} title="Restore the standard keys" aria-label="Restore the standard keys of ${esc(name)}">${symbol('undo', 2)}</button>`
    : '';
  return row(
    esc(name),
    `<span class="shortcut-keys">${restore}${more}${buttons.join('')}</span>`,
    note,
  );
}

/* ---------- Own shortcuts ---------- */

const kinds = { app: 'App', file: 'File or folder', web: 'Website' };
const symbols = { file: 'documents', web: 'web' };
/** What stands before the name. Automations have an icon like an app. */
const signOf = (kind, target) =>
  kind === 'app'
    ? iconFor(target)
    : kind === 'automation'
      ? iconFor(`automation-${target}`)
      : symbol(symbols[kind]);
const detailOf = { app: () => '', automation: () => 'Automation' };

const ownRow = ({ id, name, kind, target, keys }) =>
  row(
    `<span class="own-shortcut">${signOf(kind, target)}<span dir="auto" data-ours>${esc((kind === 'automation' && automationOf(`automation-${target}`)?.name) || name)}</span></span>`,
    `<span class="shortcut-keys">${keysButton(recorderId(id, 0), 'shortcut:record', recorderId(id, 0), keys, 'Add Keys')}<button class="round-button" ${on('own-shortcut:remove', id)} title="Remove" aria-label="Remove ${esc(name)}">${symbol('close', 2)}</button></span>`,
    recorderNote(recorderId(id, 0), false) ||
      (detailOf[kind]?.() ?? `<span dir="auto">${esc(target)}</span>`),
  );

const ownPart = () =>
  heading('My Shortcuts') +
  group(
    ...prefs.ownShortcuts.map(ownRow),
    row(
      'Open with keys',
      `<span class="setting-buttons">${Object.entries(kinds)
        .filter(([kind]) => system || kind !== 'file')
        .map(([kind, name]) => button('own-shortcut:new', kind, `${name}…`))
        .join('')}</span>`,
      prefs.ownShortcuts.length ? '' : 'Your own keys for an app, a file, a folder or a website',
    ),
  );

function addOwn(kind, target, name) {
  const used = prefs.ownShortcuts.map(({ id }) => Number(id.slice(4)));
  const id = `own-${Math.max(0, ...used) + 1}`;
  setPref('ownShortcuts', [...prefs.ownShortcuts, { id, name, keys: '', kind, target }]);
  record(recorderId(id, 0), (keys) => choose(id, 0, keys));
}

/** The own shortcut for something that another app shows: { id, keys, recorder }. */
export function keysOfOwn(kind, target) {
  const own = prefs.ownShortcuts.find((one) => one.kind === kind && one.target === target);
  return own ? { ...own, recorder: recorderId(own.id, 0) } : { keys: '', recorder: '' };
}
/** Listens for its keys, and makes the shortcut when there is none yet. */
export function recordOwn(kind, target, name) {
  const { id } = keysOfOwn(kind, target);
  if (!id) return addOwn(kind, target, name);
  record(recorderId(id, 0), (keys) => choose(id, 0, keys));
}

/** Only pages of the web. A name without https:// gets it. */
export function pageFrom(text) {
  const typed = text.trim();
  if (!typed) return null;
  try {
    const page = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
    const isPage = /^https?:$/.test(page.protocol) && /\.|^localhost$/.test(page.hostname);
    return isPage ? page.href : null;
  } catch {
    return null;
  }
}

async function newOwn(kind) {
  if (kind === 'file') {
    const path = await chooseAnything('');
    if (path != null) addOwn(kind, path, path.split('/').pop() || 'Home');
    return;
  }
  const field =
    kind === 'app'
      ? `<label class="select"><select name="target" aria-label="App">${appChoices()
          .map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`)
          .join('')}</select>${symbol('select', 2.2)}</label>`
      : '<input name="target" aria-label="Address" placeholder="example.com" autocomplete="off" spellcheck="false" maxlength="1000">';
  openLayer(
    `<form class="dialog own-dialog glass thick" data-form="own-shortcut" data-kind="${kind}" role="dialog" aria-label="New shortcut"><span class="way-icon">${symbol(kind === 'app' ? 'applications' : 'web')}</span><h2>${kind === 'app' ? 'Which app?' : 'Which website?'}</h2><p role="alert">Next, you choose the keys.</p>${field}<div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Continue</button></div></form>`,
    { dim: true },
  );
  $('.own-dialog [name="target"]').focus();
}

function submitOwn(form) {
  const { kind } = form.dataset;
  const typed = form.elements.target.value;
  const target = kind === 'web' ? pageFrom(typed) : typed;
  if (!target) {
    $('p', form).textContent = 'Enter the address of a website, such as example.com.';
    return;
  }
  closeLayer();
  addOwn(
    kind,
    target,
    kind === 'web' ? new URL(target).hostname.replace(/^www\./, '') : appName(target),
  );
}

/* ---------- The pane ---------- */

const changed = () => Object.keys(prefs.shortcuts).length;

function list() {
  const words = query.toLowerCase();
  const fits = (one, name) =>
    `${one.name} ${name} ${mainKeys(one.id).join(' ')}`.toLowerCase().includes(words);
  const parts = shortcutGroups.map(({ name, list: all }) => {
    const found = all.map(({ id }) => findShortcut(id)).filter((one) => fits(one, name));
    return found.length ? heading(name) + group(...found.map((one) => shortcutRow(one))) : '';
  });
  return parts.join('') || '<p class="empty">No shortcut with this name or key</p>';
}

export const shortcutsPane = () =>
  intro('shortcuts', 'Click the keys of a shortcut, then press the new ones.') +
  `<label class="search-field pane-search">${symbol('search', 2)}<input id="shortcut-search" placeholder="Search by name or key" aria-label="Search shortcuts" autocomplete="off" spellcheck="false" value="${esc(query)}"></label>` +
  (query ? '' : ownPart()) +
  `<div data-list="shortcuts">${list()}</div>` +
  group(
    row(
      'Restore Defaults',
      button('shortcut:ask-restore', '', 'Restore…', !changed()),
      changed()
        ? `${changed()} of ${shortcuts.length} shortcuts are changed. Your own ones stay.`
        : 'All shortcuts have their standard keys.',
    ),
  );

export function initShortcutsPane() {
  registerActions({
    'shortcut:record': (value) => {
      const [id, place] = value.split(' ');
      record(value, (keys) => choose(id, Number(place), keys));
    },
    'shortcut:take': () => {
      const { id, list: keys } = question;
      closeLayer();
      save(id, keys);
    },
    'shortcut:restore': (id) => {
      const keys = standardKeys(id);
      const taken = keys.filter((one) => ownersOf(one, id).some((owner) => owner.id));
      if (taken.length) return askToTake(id, taken[0], keys, ownersOf(taken[0], id));
      save(id, keys);
    },
    'shortcut:ask-restore': () =>
      openLayer(
        `<div class="dialog glass thick" role="alertdialog" aria-label="Restore all shortcuts?"><h2>Restore all shortcuts?</h2><p>Every shortcut returns to its standard keys. Your own shortcuts stay, unless they use the same keys.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('shortcut:restore-all')}>Restore</button></div></div>`,
        { dim: true },
      ),
    'shortcut:restore-all': () => {
      closeLayer();
      prefs.shortcuts = {};
      const standard = new Set(shortcuts.flatMap(({ id }) => standardKeys(id)));
      setPref(
        'ownShortcuts',
        prefs.ownShortcuts.map((own) => (standard.has(own.keys) ? { ...own, keys: '' } : own)),
      );
    },
    'own-shortcut:new': newOwn,
    'own-shortcut:remove': (id) =>
      setPref(
        'ownShortcuts',
        prefs.ownShortcuts.filter((own) => own.id !== id),
      ),
  });
  document.addEventListener('input', ({ target }) => {
    if (target.id !== 'shortcut-search') return;
    query = target.value.trim();
    draw();
  });
  document.addEventListener('submit', (event) => {
    if (event.target.dataset.form !== 'own-shortcut') return;
    event.preventDefault();
    submitOwn(event.target);
  });
}
