/** The recovery key in System Settings: whether there is one, a new one, and a new password with it. */
import { registerActions, runAction } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { call } from '../core/system.js';
import { dayOf, problemWithLastGroup } from '../data/recovery-key.js';
import { problemWithPassword } from '../data/setup.js';
import { knownAccount, loadAccount } from '../shell/account.js';
import { notify } from '../shell/notifications.js';
import { renderWindow } from '../shell/windows.js';
import { openForm, refuse, secret, send } from './password-dialog.js';
import { button, row } from './settings-rows.js';

/** In groups that wrap as a whole. */
export const keyView = (key) =>
  `<div class="recovery-key" role="group" aria-label="Recovery key">${key
    .split('-')
    .map((group) => `<span>${esc(group)}</span>`)
    .join('')}</div>`;

export const lastGroup = (attributes) =>
  `<input ${attributes} type="text" data-english placeholder="Last group" aria-label="Last group of the key" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="8">`;

/** The rows of the pane "Users & Password". */
export function keyRows({ encrypted, key }) {
  if (!encrypted)
    return [
      row(
        'Recovery key',
        '<span class="value">None</span>',
        'The disk is not encrypted, so a recovery key is not needed',
      ),
    ];
  const made = key?.made;
  const make = row(
    'Recovery key',
    button('recovery:new', '', made ? 'Create a New Key…' : 'Create a Key…'),
    made
      ? `Made on ${esc(dayOf(made))}. Opens the disk if you forget the password`
      : 'There is none. If you forget the password, your files will be lost',
  );
  const use = row(
    'Forgot the password?',
    button('recovery:use', '', 'Use Recovery Key…'),
    'Sets a new password without the old one',
  );
  return made ? [make, use] : [make];
}

let shown = '';

async function askNewKey() {
  try {
    shown = await call('account.newKey');
  } catch ({ message }) {
    return notify('settings', 'No new key was created', message);
  }
  const old = knownAccount()?.key?.made ? ' The old key works until then.' : '';
  openForm('new-key', {
    title: 'Write down this key',
    text: `It opens the disk if you forget the password. Keep it on paper, away from this computer. It will not be shown again. To start using it, type its last group and your password.${old}`,
    fields: `${keyView(shown)}${lastGroup('id="last-group" required')}${secret('key-password', 'Password')}`,
    go: 'Use This Key',
  });
}

async function submitNewKey(form) {
  const [typed, password] = [...form.querySelectorAll('input')].map((field) => field.value);
  const problem = problemWithLastGroup(shown, typed);
  if (problem) return refuse(form, problem);
  const had = knownAccount()?.key?.made;
  const done = await send(form, 'Please wait…', () => call('account.useKey', shown, password));
  if (done) {
    shown = '';
    const text = had
      ? 'The new key works from now on, and the old one no longer works.'
      : 'It is now active.';
    notify('settings', 'Recovery key', text);
  }
  loadAccount().then(() => renderWindow('settings'));
}

function askRecovery() {
  openForm('recover', {
    title: 'Set a new password',
    text: 'Type the recovery key that you wrote down, and a new password. The dashes can be left out.',
    fields:
      '<input id="typed-key" type="text" placeholder="Recovery key" aria-label="Recovery key" autocomplete="off" autocapitalize="characters" spellcheck="false" required maxlength="64">' +
      secret('new-password', 'New password') +
      secret('new-password-again', 'Repeat the new password'),
    go: 'Set Password',
  });
}

async function submitRecovery(form) {
  const [key, next, again] = [...form.querySelectorAll('input')].map((field) => field.value);
  const problem = problemWithPassword(next, again);
  if (problem) return refuse(form, problem);
  const done = await send(form, 'Please wait…', () => call('account.recover', key, next));
  if (done)
    notify('settings', 'Password', 'The new password is used from now on. The key still works.');
}

export function initRecoveryKey() {
  registerActions({ 'recovery:new': askNewKey, 'recovery:use': askRecovery });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'new-key') submitNewKey(target);
    if (target.dataset.form === 'recover') submitRecovery(target);
  });
  loadAccount().then((account) => {
    if (account?.key?.used)
      notify(
        'settings',
        'You started with the recovery key',
        'Set a new password, so that you do not need the key again.',
        {
          actions: [['password', 'Set a New Password…']],
          act: () => {
            runAction('settings:open', 'users');
            askRecovery();
          },
        },
      );
  });
}
