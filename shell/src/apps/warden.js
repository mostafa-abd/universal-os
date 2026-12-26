/**
 * What belongs to the whole computer: the firewall, private DNS, energy, shared folders, and parts
 * of the system that are only fetched when somebody wants them. The panes of System Settings ask
 * here, and this asks universal-os-warden. See system/src/bin/universal-os-warden.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, onSystem, system } from '../core/system.js';
import { notify } from '../shell/notifications.js';
import { closeDialog } from '../shell/overlays.js';
import { renderWindow, windows } from '../shell/windows.js';
import { button, row, switchRow } from './settings-rows.js';
import { afterForm, openForm, secret, send } from './password-dialog.js';

let state = null;
let timer = 0;
/** Null before the first answer, and in a browser. */
export const computer = () => state;
export const part = (id) => state?.extras.parts.find((one) => one.id === id) ?? {};

const draw = () => windows.has('settings') && renderWindow('settings');

export async function loadComputer() {
  if (!system) return null;
  state = await call('computer.state').catch(() => state);
  draw();
  // The work goes on by itself, and this only looks how far it is.
  clearTimeout(timer);
  if (state?.extras.work && windows.has('settings')) timer = setTimeout(loadComputer, 1000);
  return state;
}

/** Who waits for the password, while the dialog for it is open. */
let waiting = null;

/**
 * Asks for something and draws the panes again. Some things need the password, and then a dialog
 * asks for it. Resolves to true, or to false when it did not work or was not wanted.
 */
export async function askComputer(title, what, values = {}, why = '') {
  // The dialog that asks for this. The one for the password takes its place, if there is one.
  const form = $('form.password-dialog');
  try {
    await call('computer.ask', what, values);
  } catch ({ message }) {
    if (message !== 'password') {
      notify('settings', title, message);
      loadComputer();
      return false;
    }
    waiting?.resolve(false);
    return new Promise((resolve) => {
      const mine = { what, values, resolve };
      waiting = mine;
      openForm('warden-password', {
        title: 'Your password',
        text: why || 'This changes who can reach this computer.',
        fields: secret('warden-password', 'Password'),
        go: 'Continue',
        instead: form,
      });
      // Nobody typed it, so a menu shows again what is true.
      afterForm('warden-password', () => {
        if (waiting !== mine) return;
        waiting = null;
        resolve(false);
        draw();
      });
    });
  }
  closeDialog(form);
  await loadComputer();
  return true;
}

async function submitPassword(form) {
  const { what, values, resolve } = waiting;
  const password = $('#warden-password').value;
  const isDone = await send(form, 'Please wait…', async () => {
    await call('computer.ask', what, { ...values, password });
    // Before the dialog is gone, which means "no" otherwise.
    waiting = null;
  });
  if (!isDone) return;
  await loadComputer();
  resolve(true);
}

/* ---------- Parts that are fetched ---------- */

const steps = {
  look: 'Searching for it…',
  download: 'Downloading',
  install: 'Setting it up',
  lists: 'Downloading the lists…',
};

/** What a part is doing right now, as text, or an empty string. */
export function workOn(id) {
  const work = state?.extras.work;
  if (work?.what !== id) return '';
  if (work.do === 'remove') return 'Removing…';
  const step = steps[work.step] ?? 'Please wait…';
  return work.percent && !['look', 'lists'].includes(work.step)
    ? `${step}, ${work.percent}%`
    : step;
}

/**
 * A row for such a part: a button to get it, how far that is, and then a switch, or with
 * `removable` a button that takes it away again.
 */
export function partRow(id, name, detail, { onlyGet = false } = {}) {
  const { there, on: isOn, download } = part(id);
  const work = workOn(id);
  const busy = Boolean(state?.extras.work);
  if (work) return row(name, `<span class="value">${esc(work)}</span>`, detail);
  if (there === undefined) return row(name, '<span class="value">Not here</span>', detail);
  if (!there) return row(name, button('part:add', id, `Get (${download} MB)`, busy), detail);
  if (onlyGet) return row(name, button('part:remove', id, 'Remove', busy), detail);
  return switchRow(name, isOn, on('part:turn', id), detail, busy);
}

/** Why the last one was not added. */
export const partProblem = () =>
  state?.extras.error
    ? `<p class="setting-problem" role="alert">${esc(state.extras.error)}</p>`
    : '';

export const addPart = (id) => askComputer('Not added', 'add', { what: id });

/** Adds a part and waits until it is there. */
export async function getPart(id) {
  if (!(await addPart(id))) return false;
  do {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await loadComputer();
  } while (state?.extras.work);
  return Boolean(part(id).there) && !state.extras.error;
}

export function initWarden() {
  registerActions({
    'part:add': addPart,
    'part:remove': (id) => askComputer('Not removed', 'remove', { what: id }),
    'part:turn': (id) =>
      askComputer(
        'Not changed',
        'turn',
        { what: id, on: !part(id).on },
        'Others in your network will be able to reach this computer.',
      ),
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'warden-password') submitPassword(target);
  });
  onSystem('computer', () => {});
}
