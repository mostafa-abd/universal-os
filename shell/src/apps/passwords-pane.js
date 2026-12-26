/**
 * Passwords in System Settings: everything that was saved, of web pages, networks and apps. The
 * page only knows names. A password comes after the person has shown who they are, see
 * system/src/passwords.rs.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { partsOf, samples } from '../data/saved-passwords.js';
import { attempt } from '../shell/device.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';
import { renderWindow, windows } from '../shell/windows.js';
import { openForm, secret, send } from './password-dialog.js';
import { initProof, withProof } from './proof.js';
import { button, group, heading, intro, LOOKING, row, switchRow } from './settings-rows.js';

/** From here on a field to search in is worth its room. */
const MANY = 8;
/** Nobody leaves a password on the screen for longer. */
const SHOWN_FOR = 60_000;

let saved = system ? null : samples;
let problem = '';
let search = '';
let hiding = 0;

const draw = () => windows.has('settings') && renderWindow('settings');

async function load() {
  if (!system) return;
  try {
    saved = await call('passwords.list');
    problem = '';
  } catch ({ message }) {
    problem = message;
  }
  draw();
}

const entry = ({ kind, id, name, detail }) =>
  row(
    `<span dir="auto">${esc(name)}</span>`,
    `<span class="setting-buttons">${kind === 'app' ? button('passwords:forget', id, 'Delete…') : ''}${button('passwords:show', `${kind} ${id}`, 'Show…')}</span>`,
    esc(detail),
  );

function closedPart({ closed }) {
  if (!closed) return '';
  if (!closed.old) return `<p class="setting-problem" role="alert">${esc(closed.why)}</p>`;
  return group(
    row(
      'The passwords of apps and of Brave are closed',
      `<span class="setting-buttons">${button('passwords:anew', '', 'Start Again…')}${button('passwords:old', '', 'Open…')}</span>`,
      'They come from another computer, or another person set a new password for you. The previous password opens them',
    ),
  );
}

export function passwordsPane() {
  const head = intro('passwords', 'What you have saved, for web pages, networks and apps.');
  const trouble = problem && `<p class="setting-problem" role="alert">${esc(problem)}</p>`;
  if (!saved) return head + (trouble || group(LOOKING));
  const all = partsOf(saved).reduce((sum, { list }) => sum + list.length, 0);
  const parts = partsOf(saved, all > MANY ? search : '');
  const field =
    all > MANY
      ? `<label class="password-search"><input id="password-search" type="text" placeholder="Search" aria-label="Search" autocomplete="off" spellcheck="false" value="${esc(search)}"></label>`
      : '';
  const lists = parts.map(({ title, list }) => heading(title) + group(...list.map(entry))).join('');
  const nothing = all ? 'No password contains these letters' : 'No password is saved yet';
  return `${head}${trouble}${closedPart(saved)}${field}${lists || group(row(nothing, ''))}${heading('Brave')}${group(
    switchRow(
      'Offer to save passwords',
      saved.offers !== false,
      on('passwords:offer'),
      'Brave offers this after you sign in on a web page. To change or delete one, open the menu of Brave and choose Passwords and autofill',
    ),
  )}<p class="setting-note">All of them are only on this computer and in your backups. Passwords of locked folders and notes are not stored.</p>`;
}

/* ---------- One password ---------- */

const find = (wanted) => {
  const [kind, id] = [wanted.slice(0, wanted.indexOf(' ')), wanted.slice(wanted.indexOf(' ') + 1)];
  const all = partsOf(saved ?? {}).flatMap(({ list }) => list);
  return all.find((one) => one.kind === kind && one.id === id);
};

async function show(wanted) {
  const one = find(wanted);
  if (!one) return;
  let text;
  try {
    text = system
      ? await withProof(() => call('passwords.show', one.kind, one.id))
      : 'only-a-sample';
  } catch ({ message }) {
    return notify('settings', 'The password cannot be shown', message);
  }
  if (text == null) return;
  openLayer(
    `<div class="dialog wifi-share glass thick" role="dialog" aria-label="Password"><h2 dir="auto">${esc(one.name)}</h2>${one.detail ? `<p dir="auto">${esc(one.detail)}</p>` : ''}${text ? `<code dir="ltr">${esc(text)}</code>` : '<p>This password is empty.</p>'}<div>${text ? `<button ${on('passwords:copy', wanted)}>Copy Password</button>` : ''}<button class="primary" ${on('layer:close')}>Done</button></div></div>`,
    { dim: true },
  );
  const dialog = $('#layer .wifi-share');
  clearTimeout(hiding);
  hiding = setTimeout(() => closeDialog(dialog), SHOWN_FOR);
}

async function copy(wanted) {
  const one = find(wanted);
  closeLayer();
  if (!one || !system) return;
  try {
    // The system copies it itself, so that it stays out of the history of the clipboard.
    const done = await withProof(() => call('passwords.copy', one.kind, one.id).then(() => true));
    if (done) notify('settings', 'Copied', 'The password was copied to the clipboard.');
  } catch ({ message }) {
    notify('settings', 'The password was not copied', message);
  }
}

function askForget(id) {
  const one = find(`app ${id}`);
  if (!one) return;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Delete this password?"><h2>Delete the password of “<span dir="auto">${esc(one.name)}</span>”?</h2><p>The app that saved it will ask you for it again.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('passwords:delete', id)}>Delete</button></div></div>`,
    { dim: true },
  );
}

async function forget(id) {
  closeLayer();
  try {
    await withProof(() => call('passwords.forget', id));
  } catch ({ message }) {
    notify('settings', 'The password was not deleted', message);
  }
  load();
}

/* ---------- Passwords from before ---------- */

const askOld = () =>
  openForm('passwords-old', {
    title: 'Open saved passwords',
    text: 'Type the password that your account had when they were saved. Your current password is not changed.',
    fields: secret('passwords-old', 'Previous password'),
    go: 'Open',
  });

const askAnew = () =>
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Start again?"><h2>Start again?</h2><p>Without the previous password, no one can read them. Apps and web pages will ask you to sign in again. The closed files stay on the disk.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('passwords:begin')}>Start Again</button></div></div>`,
    { dim: true },
  );

export async function openPasswordsPane() {
  search = '';
  await load();
}

export function initPasswordsPane() {
  initProof();
  registerActions({
    'passwords:show': show,
    'passwords:copy': copy,
    'passwords:forget': askForget,
    'passwords:delete': forget,
    'passwords:old': askOld,
    'passwords:anew': askAnew,
    'passwords:begin': async () => {
      closeLayer();
      await attempt('The action failed', 'passwords.anew');
      load();
    },
    'passwords:offer': async () => {
      if (!system) return;
      await attempt('The setting was not changed', 'passwords.offer', saved.offers === false);
      load();
    },
  });
  document.addEventListener('submit', async ({ target }) => {
    if (target.dataset.form !== 'passwords-old') return;
    const password = $('input', target).value;
    if (await send(target, 'Opening…', () => call('passwords.old', password))) load();
  });
  document.addEventListener('input', ({ target }) => {
    if (target.id !== 'password-search') return;
    search = target.value;
    draw();
  });
}
