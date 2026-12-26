/** Folders with a password: their menu, their questions, and what is shown while one is closed. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { patch } from '../core/patch.js';
import { numberText } from '../core/region.js';
import { call, onSystem, system } from '../core/system.js';
import { folderIcon } from '../art/icons.js';
import { findItem, folders, placeAt, refreshFolders } from '../data/folders.js';
import { formatBytes } from '../data/home-files.js';
import { makePassword, strengthOf } from '../data/passwords.js';
import { problemWithLastGroup } from '../data/recovery-key.js';
import {
  canLock,
  loadVaults,
  onVaultsChange,
  problemWithNew,
  setWork,
  stayFor,
  stays,
  vaultAround,
  vaultAt,
  vaults,
} from '../data/vaults.js';
import { onScreenLock } from '../shell/lock-screen.js';
import { item as row, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';
import { earlierButton, hasEarlier, initEarlier, stillReadable } from './earlier.js';
import { afterForm, openForm, refuse, secret, send } from './password-dialog.js';
import { withLock } from './previews.js';
import { keyView, lastGroup } from './recovery-key.js';

const APP = 'files';
const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
let leave = () => {};

const PREVIEW = 'This is a preview. On Universal OS, this encrypts your files.';
const isPreview = (name) => !system && (notify(APP, name, PREVIEW), true);

/* ---------- Menus ---------- */

const stayMenu = (path, now) =>
  submenu(
    'Stay Open',
    stays
      .map(([id, name]) => row(name, 'vault:stay', `${id}=${esc(path)}`, { checked: id === now }))
      .join(''),
  );

/** The rows for one folder. A folder without a password only has the first one. */
export function vaultRows({ path, lock }) {
  if (!lock)
    return canLock(path) && !vaultAround(path)
      ? row('Lock with Password…', 'vault:lock', path, { icon: 'lock' })
      : '';
  const known = vaultAt(path);
  return (
    (lock === 'open'
      ? row('Lock Now', 'vault:close', path, { icon: 'lock' })
      : row('Unlock…', 'vault:open', path, { icon: 'unlock' })) +
    submenu(
      'Password',
      row('Change Password…', 'vault:change', path) +
        row('New Recovery Key…', 'vault:new-key', path) +
        row('Forgot Password…', 'vault:recover', path) +
        stayMenu(path, String(known?.stay ?? 'lock')) +
        line +
        row('Remove Password…', 'vault:remove', path),
    )
  );
}

/** For the chosen items of Files. Only one folder at a time gets a password. */
export function vaultItems(refs) {
  const item = refs.length === 1 && findItem(refs[0]);
  if (!item || item.kind !== 'folder' || item.alias) return '';
  // The samples of the preview have no paths.
  if (!system) return item.target?.startsWith('folder') ? vaultRows({ path: item.name }) : '';
  return item.path ? vaultRows(item) : '';
}

/** For the free space of a window that shows an open folder, and what is in it. */
export function placeRow(place) {
  const around = vaultAround(folders[place]?.path);
  return around?.state === 'open'
    ? row(`Lock “${esc(around.name)}” Now`, 'vault:close', around.path, { icon: 'lock' })
    : '';
}
/** The same as a button in the bar of the window. */
export const openAround = (place) => {
  const around = vaultAround(folders[place]?.path);
  return around?.state === 'open' ? around : null;
};

/** What a window shows in the place of the files while the folder is closed. */
export const closedView = (path) =>
  `<span class="vault-closed">${withLock(folderIcon(), 'locked')}<b dir="auto">${esc(nameOf(path))}</b><span>This folder is locked. Its files are encrypted.</span><button class="text-button" ${on('vault:open', path)}>Unlock…</button></span>`;

/* ---------- Parts of the dialogs ---------- */

/** The name comes from the user, so it is text and never markup. */
const quoted = (path) => `“${esc(nameOf(path))}”`;
const stayField = (now) =>
  `<label class="vault-stay"><span>Stay open</span><select name="stay">${stays.map(([id, name]) => `<option value="${id}" ${id === now ? 'selected' : ''}>${name}</option>`).join('')}</select></label>`;
const showField = '<label><input type="checkbox" data-vault-show> Show password</label>';
const newFields = (label = 'Password') =>
  `${secret('vault-new', label)}${secret('vault-again', `${label} again`)}<div class="strength" data-level="0"><i></i><small></small><button type="button" ${on('vault:suggest')}>Suggest</button></div>${showField}`;
const keyField =
  '<input id="vault-key" type="text" placeholder="Recovery key" aria-label="Recovery key" autocomplete="off" autocapitalize="characters" spellcheck="false" required maxlength="64">';

const valueOf = (form, id) => $(`#${id}`, form)?.value ?? '';

function showStrength(form) {
  const meter = $('.strength', form);
  if (!meter) return;
  const { level, label } = strengthOf(valueOf(form, 'vault-new'));
  meter.dataset.level = level;
  $('small', meter).textContent = label;
}

function showPasswords(form, shown) {
  for (const id of ['vault-now', 'vault-new', 'vault-again']) {
    const field = $(`#${id}`, form);
    if (field) field.type = shown ? 'text' : 'password';
  }
  form.classList.toggle('shows-passwords', shown);
  const box = $('[data-vault-show]', form);
  if (box) box.checked = shown;
}

/** Fills in a strong password and shows it, because nobody has seen it before. */
function suggest() {
  const form = $('.password-dialog');
  if (!form) return;
  const password = makePassword();
  for (const id of ['vault-new', 'vault-again']) $(`#${id}`, form).value = password;
  showPasswords(form, true);
  showStrength(form);
  $('#vault-new', form).select();
}

/* ---------- Locking ---------- */

/** What was typed, until the recovery key is written down. It is gone when the dialog closes. */
let plan = null;

async function askLock(path) {
  if (isPreview(nameOf(path))) return;
  let about;
  try {
    about = await call('vault.look', path);
  } catch ({ message }) {
    return notify(APP, nameOf(path), message);
  }
  const earlier = about.files > 0 && (await hasEarlier());
  const size = about.files
    ? `${about.files === 1 ? 'Its file is' : `Its ${numberText(about.files)} files (${formatBytes(about.bytes)}) are`} encrypted.`
    : 'Everything that you put into it is encrypted.';
  openForm('vault-lock', {
    title: `Lock ${quoted(path)}`,
    text: `${size} Without the password, no one can read ${about.files > 1 ? 'them' : 'it'}, on this computer or on another one.${earlier ? stillReadable('the folder') : ''}`,
    fields: newFields() + stayField('lock'),
    go: 'Continue',
    data: `data-path="${esc(path)}"`,
  });
}

async function submitLock(form) {
  const password = valueOf(form, 'vault-new');
  const problem = problemWithNew(password, valueOf(form, 'vault-again'));
  if (problem) return refuse(form, problem);
  const stay = stayFor(form.elements.stay.value);
  const { path } = form.dataset;
  let key;
  try {
    key = await call('vault.key');
  } catch ({ message }) {
    return refuse(form, message);
  }
  if (!form.isConnected) return;
  plan = { path, password, stay, key };
  openForm('vault-key', {
    title: 'Write down this key',
    text: `It opens ${quoted(path)} if you forget the password. Without both, the files will be lost, and no one can restore them. Keep it on paper, away from this computer.`,
    fields: `${keyView(key)}<button type="button" class="link-button" ${on('vault:print')}>Print…</button>${lastGroup('id="last-group" required')}`,
    go: 'Lock Folder',
    instead: form,
  });
  // The password never outlives its dialog.
  afterForm('vault-key', () => (plan = null));
}

async function submitKey(form) {
  if (!plan) return closeDialog(form);
  const problem = problemWithLastGroup(plan.key, valueOf(form, 'last-group'));
  if (problem) return refuse(form, problem);
  const { path, password, stay, key } = plan;
  plan = null;
  closeLayer();
  leave(path);
  showWork({ path, kind: 'lock', part: 0 });
  try {
    await call('vault.lock', path, { password, stay, key });
    const trash = 'Files that you deleted from it before can still be in the Trash';
    const earlier = await hasEarlier();
    notify(
      APP,
      `“${nameOf(path)}” is locked`,
      earlier ? `${trash}, and earlier versions of it can still be read.` : `${trash}.`,
      earlier ? earlierButton : {},
    );
  } catch ({ message }) {
    notify(APP, `“${nameOf(path)}” was not locked`, message);
  }
  await update();
}

/** Prints only the key, with the name of the folder. */
function print() {
  if (!plan) return;
  const sheet = document.createElement('div');
  sheet.id = 'key-sheet';
  sheet.innerHTML = `<h1>Recovery key</h1><p>For the locked folder <b>${quoted(plan.path)}</b> on Universal OS</p>${keyView(plan.key)}<p>Keep this sheet away from the computer. Anyone who has it can open the folder.</p>`;
  document.body.append(sheet);
  document.body.classList.add('prints-key');
  globalThis.print();
  document.body.classList.remove('prints-key');
  sheet.remove();
}

/* ---------- Opening and closing ---------- */

/** What happens after a folder was opened: usually it is shown. */
let next = null;

function askOpen(path, then = null) {
  next = then;
  if (vaultAt(path)?.state === 'open') return showFolder(path);
  openForm('vault-open', {
    title: `Unlock ${quoted(path)}`,
    text: 'Enter the password of this folder.',
    fields: `${secret('vault-now', 'Password')}${showField}${stayField(String(vaultAt(path)?.stay ?? 'lock'))}<button type="button" class="link-button" ${on('vault:recover', path)}>Forgot the password?</button>`,
    go: 'Unlock',
    data: `data-path="${esc(path)}"`,
  });
}

async function submitOpen(form) {
  const { path } = form.dataset;
  const about = {
    password: valueOf(form, 'vault-now'),
    stay: stayFor(form.elements.stay.value),
  };
  const then = next;
  if (!(await send(form, 'Unlocking…', () => call('vault.open', path, about)))) return;
  await update();
  if (then) then();
  else showFolder(path);
}

const showFolder = (path) => {
  const place = placeAt(path);
  if (place) runAction('files:go', place);
  else runAction('files:open-path', path);
};

async function close(path, anyway = false) {
  closeLayer();
  // Pictures and films of this folder that are open would keep it busy.
  leave(path);
  try {
    const answer = await call('vault.close', path, anyway);
    if (answer?.busy) askAnyway(path, answer.busy);
  } catch ({ message }) {
    notify(APP, nameOf(path), message);
  }
  await update();
}

const askAnyway = (path, reason) =>
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Folder in use"><h2>${esc(reason)}</h2><p>Save your work there and close it. If you lock the folder anyway, unsaved work can be lost.</p><div><button ${on('vault:close-anyway', path)}>Lock Anyway</button><button class="primary" ${on('layer:close')}>Keep Open</button></div></div>`,
    { dim: true },
  );

async function setStay(value) {
  const at = value.indexOf('=');
  const path = value.slice(at + 1);
  try {
    await call('vault.stay', path, stayFor(value.slice(0, at)));
    if (vaultAt(path)?.state === 'open' && /^\d/.test(value))
      notify(APP, nameOf(path), 'The new time applies from the next time you unlock it.');
  } catch ({ message }) {
    notify(APP, nameOf(path), message);
  }
  await update();
}

/* ---------- Password and key ---------- */

const askChange = (path) =>
  openForm('vault-change', {
    title: `New password for ${quoted(path)}`,
    text: 'The recovery key stays the same.',
    fields: secret('vault-now', 'Current password') + newFields('New password'),
    go: 'Change Password',
    data: `data-path="${esc(path)}"`,
  });

const askRecover = (path) =>
  openForm('vault-change', {
    title: `Open ${quoted(path)} again`,
    text: 'Type the recovery key that you wrote down, and a new password. The dashes can be left out.',
    fields: keyField + newFields('New password'),
    go: 'Set Password',
    data: `data-path="${esc(path)}"`,
  });

async function submitChange(form) {
  const { path } = form.dataset;
  const next = valueOf(form, 'vault-new');
  const problem = problemWithNew(next, valueOf(form, 'vault-again'));
  if (problem) return refuse(form, problem);
  const key = valueOf(form, 'vault-key');
  const about = key ? { key, new: next } : { password: valueOf(form, 'vault-now'), new: next };
  leave(path);
  if (await send(form, 'Please wait…', () => call('vault.password', path, about)))
    notify(APP, nameOf(path), 'The new password is used from now on.');
  update();
}

let newKey = '';

async function askNewKey(path) {
  try {
    newKey = await call('vault.key');
  } catch ({ message }) {
    return notify(APP, nameOf(path), message);
  }
  openForm('vault-new-key', {
    title: 'Write down this key',
    text: `It opens ${quoted(path)} if you forget the password. The previous key works until you type the last group of this one and your password.`,
    fields: `${keyView(newKey)}${lastGroup('id="last-group" required')}${secret('vault-now', 'Password')}`,
    go: 'Use This Key',
    data: `data-path="${esc(path)}"`,
  });
}

async function submitNewKey(form) {
  const { path } = form.dataset;
  const problem = problemWithLastGroup(newKey, valueOf(form, 'last-group'));
  if (problem) return refuse(form, problem);
  const about = { password: valueOf(form, 'vault-now'), new: newKey };
  leave(path);
  if (!(await send(form, 'Please wait…', () => call('vault.newKey', path, about)))) return;
  newKey = '';
  notify(APP, nameOf(path), 'The new recovery key works, and the old one no longer works.');
  update();
}

const askRemove = (path) =>
  openForm('vault-remove', {
    title: `Remove the password of ${quoted(path)}`,
    text: 'Its files will no longer be encrypted, and everyone who uses this computer can open them.',
    fields: secret('vault-now', 'Password') + showField,
    go: 'Remove Password',
    data: `data-path="${esc(path)}"`,
  });

async function submitRemove(form) {
  const { path } = form.dataset;
  const password = valueOf(form, 'vault-now');
  leave(path);
  if (await send(form, 'Decrypting…', () => call('vault.free', path, { password })))
    notify(APP, `“${nameOf(path)}” is a plain folder again`, 'It no longer has a password.');
  update();
}

/* ---------- Work that takes a while ---------- */

function showWork(work) {
  setWork(work);
  let panel = $('#vault-work');
  if (!work) return void panel?.remove();
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'vault-work';
    panel.setAttribute('role', 'status');
    document.body.append(panel);
  }
  const { path, kind, part } = work;
  const percent = Math.round(part * 100);
  // First everything is copied, and then every file is read again and compared.
  const step = part < 0.5 ? (kind === 'lock' ? 'Encrypting' : 'Decrypting') : 'Checking every file';
  patch(
    panel,
    `<div class="archive-job glass thick"><b dir="auto" data-ours>${kind === 'lock' ? 'Locking' : 'Unlocking'} ${quoted(path)}</b><div class="job-bar" role="progressbar" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><i style="width:${percent}%"></i></div><div><small>${step}…</small><button ${on('vault:stop')}>Cancel</button></div></div>`,
  );
}

/** Reads the list again, and the folders whose files came or went. */
async function update() {
  const { closed, news } = await loadVaults();
  closed.forEach((path) => leave(path));
  news.forEach(({ title, text }) => notify(APP, title, text));
  const paths = vaults().folders.map(({ path }) => path);
  const places = Object.keys(folders).filter((place) => {
    const { path, loaded, virtual } = folders[place];
    // Recents and what a search has found can have files of it too.
    if (virtual) return closed.length > 0;
    const holds = (one) => one.slice(0, Math.max(one.lastIndexOf('/'), 0)) === path;
    return loaded && [...paths, ...closed].some((one) => holds(one) || one === path);
  });
  await refreshFolders(...places);
}

const forms = {
  'vault-lock': submitLock,
  'vault-key': submitKey,
  'vault-open': submitOpen,
  'vault-change': submitChange,
  'vault-new-key': submitNewKey,
  'vault-remove': submitRemove,
};

/** `leave(path)` lets go of everything that the page shows from a folder. */
export function initVaults({ leave: letGo, changed }) {
  leave = letGo;
  initEarlier();
  const real = (work) => (path) => isPreview(nameOf(path)) || work(path);
  registerActions({
    'vault:lock': askLock,
    'vault:open': real((path) => askOpen(path)),
    'vault:close': real((path) => close(path)),
    'vault:close-anyway': (path) => close(path, true),
    'vault:stay': setStay,
    'vault:change': real(askChange),
    'vault:recover': real(askRecover),
    'vault:new-key': real(askNewKey),
    'vault:remove': real(askRemove),
    'vault:suggest': suggest,
    'vault:print': print,
    'vault:stop': () => call('vault.stop').catch(() => {}),
  });
  document.addEventListener('submit', ({ target }) => forms[target.dataset.form]?.(target));
  document.addEventListener('input', ({ target }) => {
    if (target.id === 'vault-new') showStrength(target.form);
  });
  document.addEventListener('change', ({ target }) => {
    if (target.matches('[data-vault-show]')) showPasswords(target.form, target.checked);
  });
  onVaultsChange(changed);
  if (!system) return;
  onSystem('vault', (news) => {
    // Without a path it is the data of an app, and the dialog of that app says what happens.
    if (news.work !== undefined) showWork(news.work?.path ? news.work : null);
    if (news.changed) update();
  });
  // A film that plays would keep its folder open behind the locked screen.
  onScreenLock((locked) => {
    if (!locked) return;
    for (const { path, state, stay } of vaults().folders)
      if (state === 'open' && stay !== 'close') leave(path);
    closeDialog($('#layer [data-form^="vault-"]')?.closest('.dialog'));
  });
  update();
}

/** Shows a folder in Files, wherever it is. */
export const openFolder = showFolder;
/** Opens a closed folder, and then does something else than showing it. */
export const openVault = askOpen;
