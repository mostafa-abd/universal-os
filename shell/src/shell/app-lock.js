/**
 * Apps with a password. Apps of the shell show a question in their window. Windows of real apps
 * are drawn by themselves, so a locked one is put away as soon as it appears, whoever opened it.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { isFresh } from '../core/fresh.js';
import { call, onSystem, system } from '../core/system.js';
import { earlierButton, hasEarlier, stillReadable } from '../apps/earlier.js';
import { afterForm, formIsOpen, openForm, refuse, secret, send } from '../apps/password-dialog.js';
import { keyView, lastGroup } from '../apps/recovery-key.js';
import {
  agains,
  APP_CLOSED,
  appLocks,
  awayMinutes,
  canEncryptApp,
  canLockApp,
  hasAppLock,
  isAppLocked,
  loadAppLocks,
  onAppLocksChange,
  unlockedApps,
} from '../data/app-locks.js';
import { appName, iconFor } from '../data/apps.js';
import { isReal, openApp } from '../data/real-apps.js';
import { problemWithLastGroup } from '../data/recovery-key.js';
import { shellId, storeId } from '../data/store-ids.js';
import { problemWithNew, stayFor } from '../data/vaults.js';
import { onScreenLock } from './lock-screen.js';
import { item } from './menu.js';
import { notify } from './notifications.js';
import { closeDialog, layerIsOpen } from './overlays.js';
import { frontApp, onRealWindows, openApps, realWindows, setGate } from './real-windows.js';
import {
  activeApp,
  getActive,
  onWindowsChange,
  ownApps,
  renderWindow,
  windowsOf,
} from './windows.js';

const PREVIEW = 'This is a preview. On Universal OS, the app asks for the password.';
const isPreview = (id) => !system && (notify(id, appName(id), PREVIEW), true);
const valueOf = (form, id) => $(`#${id}`, form)?.value ?? '';
const showField = '<label><input type="checkbox" data-vault-show> Show password</label>';

/* ---------- The question ---------- */

/** What a window of the shell shows while its app is locked. */
export const lockedView = (id) => ({
  className: 'app-locked',
  title: appName(id),
  body: `<form class="app-door" data-form="app-door" data-app="${esc(id)}">${iconFor(id)}<h2>${esc(appName(id))} is locked</h2><p role="status">Enter the password for locked apps.</p><input id="app-door-password" type="password" placeholder="Password" aria-label="Password" autocomplete="off" spellcheck="false" required maxlength="128"><button class="text-button">Unlock</button><button type="button" class="link-button" ${on('app-lock:recover')}>Forgot the password?</button></form>`,
});

/** A question in the front window takes the keyboard, so nobody has to click into it first. */
function focusDoor() {
  const front = $(`[data-window="${getActive()}"]`);
  const isBehind = layerIsOpen() || document.body.classList.contains('locked');
  if (!front || isBehind || front.contains(document.activeElement)) return;
  $('.app-door input', front)?.focus();
}

async function submitDoor(form) {
  const field = $('input', form);
  const password = field.value;
  field.value = '';
  form.classList.add('busy');
  const problem = await call('applock.open', storeId(form.dataset.app), { password }).then(
    () => '',
    ({ message }) => message,
  );
  if (!problem) return loadAppLocks();
  form.classList.remove('busy');
  $('p', form).textContent = problem;
  field.focus();
}

/** Apps that are being asked for, and what each one does when it is open. */
let asked = null;

/** Asks for the password of a real app, and then does what waits for it. */
export function askApp(id, then = () => {}) {
  if (!isAppLocked(id)) return then();
  if (asked?.id === id && formIsOpen('app-open')) return;
  asked = { id, then };
  const name = esc(appName(id));
  openForm('app-open', {
    title: `${name} is locked`,
    text: 'Enter the password for locked apps.',
    fields: `${secret('vault-now', 'Password')}${showField}<button type="button" class="link-button" ${on('app-lock:recover')}>Forgot the password?</button>`,
    go: 'Unlock',
    data: `data-app="${esc(id)}"`,
  });
}

async function submitOpen(form) {
  const mine = asked;
  const { app } = form.dataset;
  const password = valueOf(form, 'vault-now');
  if (!(await send(form, 'Unlocking…', () => call('applock.open', storeId(app), { password }))))
    return;
  await loadAppLocks();
  if (mine?.id === app) mine.then();
}

/**
 * Does something that starts an app the page does not know before, such as the app for a file.
 * When that one is locked, it asks and tries again.
 */
export async function throughDoor(work) {
  try {
    return await work();
  } catch (error) {
    if (error.message !== APP_CLOSED || !error.details) throw error;
    const id = shellId(error.details);
    await loadAppLocks();
    return new Promise((done, fail) => askApp(id, () => work().then(done, fail)));
  }
}

/* ---------- Windows of real apps ---------- */

/** Windows that were told to go, until they are gone. */
const leaving = new Set();
/** Unlocked apps that had a window, so its end means that the app was closed. */
const seen = new Set();
/** When each unlocked app was last in front. */
const lastFront = new Map();

function putAway(win) {
  leaving.add(win.id);
  call('windows.act', win.id, 'minimize').catch(() => {});
}

function watchWindows() {
  const shown = realWindows();
  for (const id of leaving) if (!shown.some((win) => win.id === id)) leaving.delete(id);
  for (const win of shown) {
    if (!isAppLocked(win.key) || leaving.has(win.id)) continue;
    putAway(win);
    askApp(win.key, () => openApp(win.key).catch(() => {}));
  }
  watchEnds();
}

/** An app that was closed asks again the next time. */
function watchEnds() {
  const open = [...openApps(), ...ownApps()];
  for (const id of unlockedApps()) {
    if (open.includes(id)) seen.add(id);
    else if (seen.delete(id) && appLocks().again === 'close') lockNow(id);
  }
}

async function lockNow(id) {
  seen.delete(id);
  lastFront.delete(id);
  await call('applock.close', storeId(id)).catch(() => {});
  return loadAppLocks();
}

let timer = null;

/** Counts the minutes that unlocked apps are in the background. It rests when there are none. */
function watchTime() {
  const minutes = awayMinutes();
  const list = minutes ? unlockedApps() : [];
  if (!list.length) {
    clearInterval(timer);
    timer = null;
    lastFront.clear();
    return;
  }
  timer ??= setInterval(watchTime, 15_000);
  const front = frontApp() ?? activeApp();
  for (const id of list) {
    if (id === front || !lastFront.has(id)) lastFront.set(id, Date.now());
    else if (!isFresh(lastFront.get(id), minutes * 60_000)) lockNow(id);
  }
}

/** Which apps were locked the last time, to see what changed. */
let before = new Set();

function onChange() {
  const now = new Set(
    appLocks()
      .apps.map(({ id }) => shellId(id))
      .filter(isAppLocked),
  );
  for (const win of realWindows()) if (now.has(win.key) && !before.has(win.key)) putAway(win);
  for (const id of ownApps())
    if (now.has(id) !== before.has(id)) windowsOf(id).forEach(renderWindow);
  focusDoor();
  before = now;
  watchEnds();
  watchTime();
}

/* ---------- Giving a password ---------- */

let plan = null;

const encryptField = (id) =>
  canEncryptApp(id)
    ? '<label class="app-encrypt"><input type="checkbox" name="encrypt" checked><span>Also encrypt its data<small>First quit the app</small></span></label>'
    : '';
const whatItDoes = (id) =>
  canEncryptApp(id)
    ? 'The app asks for the password before it opens. With encrypted data, no one can read its contents while it is closed.'
    : 'The app asks for the password before it opens. This keeps others at this computer out of the app. Its files are not encrypted.';

async function askLock(id) {
  if (isPreview(id)) return;
  const name = esc(appName(id));
  const earlier = canEncryptApp(id) && (await hasEarlier());
  const text = whatItDoes(id) + (earlier ? stillReadable('its data') : '');
  if (!appLocks().set)
    return openForm('app-lock-first', {
      title: `Lock ${name}`,
      text: `${text} Choose the password. It is used for all locked apps.`,
      fields: `${secret('vault-new', 'Password')}${secret('vault-again', 'Repeat password')}${showField}${encryptField(id)}`,
      go: 'Continue',
      data: `data-app="${esc(id)}"`,
    });
  openForm('app-lock', {
    title: `Lock ${name}`,
    text,
    fields: `${secret('vault-now', 'Password for locked apps')}${encryptField(id)}`,
    go: 'Lock App',
    data: `data-app="${esc(id)}"`,
  });
}

const wantsData = (form) => Boolean(form.elements.encrypt?.checked);

async function submitFirst(form) {
  const password = valueOf(form, 'vault-new');
  const problem = problemWithNew(password, valueOf(form, 'vault-again'));
  if (problem) return refuse(form, problem);
  const { app } = form.dataset;
  const encrypt = wantsData(form);
  let key;
  try {
    key = await call('vault.key');
  } catch ({ message }) {
    return refuse(form, message);
  }
  if (!form.isConnected) return;
  plan = { app, password, encrypt, key };
  openForm('app-lock-key', {
    title: 'Write down this key',
    text: 'It opens your locked apps if you forget the password. Without both, encrypted data will be lost, and no one can restore it. Keep it on paper, away from this computer.',
    fields: `${keyView(key)}${lastGroup('id="last-group" required')}`,
    go: 'Lock App',
    instead: form,
  });
  // The password never outlives its dialog.
  afterForm('app-lock-key', () => (plan = null));
}

async function submitKey(form) {
  if (!plan) return closeDialog(form);
  const problem = problemWithLastGroup(plan.key, valueOf(form, 'last-group'));
  if (problem) return refuse(form, problem);
  const mine = plan;
  const { app, password, encrypt, key } = mine;
  const start = async () => {
    // The app can still be running, and the second try only has to lock it.
    if (!mine.isSet) await call('applock.start', { password, key, again: appLocks().again });
    mine.isSet = true;
    await call('applock.add', storeId(app), { password, encrypt });
  };
  if (await send(form, encrypt ? 'Encrypting…' : 'Please wait…', start)) sayLocked(app, encrypt);
  loadAppLocks();
}

async function submitLock(form) {
  const { app } = form.dataset;
  const about = { password: valueOf(form, 'vault-now'), encrypt: wantsData(form) };
  const busy = about.encrypt ? 'Encrypting…' : 'Please wait…';
  if (await send(form, busy, () => call('applock.add', storeId(app), about)))
    sayLocked(app, about.encrypt);
  loadAppLocks();
}

async function sayLocked(id, encrypted) {
  const [title, text] = [`${appName(id)} is locked`, 'It will ask for the password from now on.'];
  if (!encrypted || !(await hasEarlier())) return notify('settings', title, text);
  notify(
    'settings',
    title,
    `${text} Earlier versions of its data can still be read.`,
    earlierButton,
  );
}

/* ---------- Taking it away, and another password ---------- */

const askRemove = (id) =>
  isPreview(id) ||
  openForm('app-lock-remove', {
    title: `Remove the password of ${esc(appName(id))}`,
    text: 'The app opens without a password again, and its data is no longer encrypted.',
    fields: secret('vault-now', 'Password for locked apps') + showField,
    go: 'Remove Password',
    data: `data-app="${esc(id)}"`,
  });

async function submitRemove(form) {
  const { app } = form.dataset;
  const password = valueOf(form, 'vault-now');
  if (await send(form, 'Please wait…', () => call('applock.remove', storeId(app), { password })))
    notify('settings', appName(app), 'It now opens without a password.');
  loadAppLocks();
}

const newFields = `${secret('vault-new', 'New password')}${secret('vault-again', 'Repeat the new password')}${showField}`;
const askChange = () =>
  openForm('app-lock-change', {
    title: 'New password for locked apps',
    text: 'It is used for all locked apps. The recovery key stays the same.',
    fields: secret('vault-now', 'Current password') + newFields,
    go: 'Change Password',
  });
const askRecover = () =>
  openForm('app-lock-change', {
    title: 'Forgot the password?',
    text: 'Type the recovery key that you wrote down, and a new password. The dashes can be left out.',
    fields: `<input id="vault-key" type="text" placeholder="Recovery key" aria-label="Recovery key" autocomplete="off" autocapitalize="characters" spellcheck="false" required maxlength="64">${newFields}`,
    go: 'Set Password',
  });

async function submitChange(form) {
  const next = valueOf(form, 'vault-new');
  const problem = problemWithNew(next, valueOf(form, 'vault-again'));
  if (problem) return refuse(form, problem);
  const key = valueOf(form, 'vault-key');
  const about = key ? { key, new: next } : { password: valueOf(form, 'vault-now'), new: next };
  if (await send(form, 'Please wait…', () => call('applock.password', about)))
    notify('settings', 'Locked apps', 'The new password is used from now on.');
}

let newKey = '';
async function askNewKey() {
  try {
    newKey = await call('vault.key');
  } catch ({ message }) {
    return notify('settings', 'No new key was created', message);
  }
  openForm('app-lock-new-key', {
    title: 'Write down this key',
    text: 'It opens your locked apps if you forget the password. To start using it, type its last group and your password. The old key works until then.',
    fields: `${keyView(newKey)}${lastGroup('id="last-group" required')}${secret('vault-now', 'Password for locked apps')}`,
    go: 'Use This Key',
  });
}

async function submitNewKey(form) {
  const problem = problemWithLastGroup(newKey, valueOf(form, 'last-group'));
  if (problem) return refuse(form, problem);
  const about = { password: valueOf(form, 'vault-now'), new: newKey };
  if (!(await send(form, 'Please wait…', () => call('applock.newKey', about)))) return;
  newKey = '';
  notify('settings', 'Locked apps', 'The new recovery key works, and the old one no longer works.');
}

/* ---------- Everything together ---------- */

/** For the menu of an app in the Dock and in the list of all apps. */
export function lockItem(id) {
  if (!canLockApp(id)) return '';
  if (!hasAppLock(id)) return item('Lock with Password…', 'app-lock:add', id, { icon: 'lock' });
  return isAppLocked(id)
    ? item('Remove Password…', 'app-lock:remove', id, { icon: 'unlock' })
    : item('Lock Now', 'app-lock:now', id, { icon: 'lock' });
}

const forms = {
  'app-door': submitDoor,
  'app-open': submitOpen,
  'app-lock-first': submitFirst,
  'app-lock-key': submitKey,
  'app-lock': submitLock,
  'app-lock-remove': submitRemove,
  'app-lock-change': submitChange,
  'app-lock-new-key': submitNewKey,
};

export function initAppLock() {
  registerActions({
    'app-lock:add': askLock,
    'app-lock:remove': askRemove,
    'app-lock:now': lockNow,
    'app-lock:open': (id) => askApp(id),
    'app-lock:change': askChange,
    'app-lock:recover': askRecover,
    'app-lock:new-key': askNewKey,
  });
  document.addEventListener('submit', ({ target }) => forms[target.dataset.form]?.(target));
  onWindowsChange(focusDoor);
  onScreenLock((locked) => locked || focusDoor());
  if (!system) return;
  document.addEventListener('change', ({ target }) => {
    if (target.matches('[data-app-again]')) runAgain(target.value);
  });
  setGate((id, then) => !isReal(id) || !isAppLocked(id) || void askApp(id, then));
  onAppLocksChange(onChange);
  onRealWindows(watchWindows);
  onWindowsChange(watchEnds);
  onSystem('vault', (news) => news.apps && loadAppLocks());
  loadAppLocks();
}

async function runAgain(choice) {
  if (!agains.some(([id]) => id === choice)) return;
  await call('applock.again', stayFor(choice)).catch(() => {});
  loadAppLocks();
}
