/** Dialogs that ask for a password and stay open until the system has accepted it. */
import { $, esc, on } from '../core/dom.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, openLayer } from '../shell/overlays.js';
import { withEye } from '../shell/secret-fields.js';

export const secret = (id, label) =>
  withEye(
    `<input id="${id}" type="password" placeholder="${label}" aria-label="${label}" autocomplete="off" spellcheck="false" required maxlength="128">`,
  );

/** A menu among the fields. */
export const choice = (id, label, options, now = '') =>
  `<label class="select"><select id="${id}" aria-label="${label}">${options.map(([value, name]) => `<option value="${esc(value)}" ${value === now ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>${symbol('select', 2.2)}</label>`;

/** The first field gets the keyboard. `instead` is the dialog of which this is the next step. */
export function openForm(name, { title, text, fields, go, data = '', instead }) {
  openLayer(
    `<form class="dialog password-dialog glass thick" data-form="${name}" ${data} role="dialog" aria-label="${title}"><h2>${title}</h2><p role="status">${text}</p>${fields}<div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">${go}</button></div></form>`,
    { dim: true, instead },
  );
  $('.password-dialog :is(input, select, .primary)').focus();
}

/** A dialog that only says something. */
export function say(title, text) {
  openLayer(
    `<div class="dialog password-dialog glass thick" role="alertdialog" aria-label="${title}"><h2>${title}</h2><p>${text}</p><div><button class="primary" ${on('layer:close')}>OK</button></div></div>`,
    { dim: true },
  );
  $('.password-dialog .primary').focus();
}

/** Whether this dialog is open. One that fades out is not in the layer any more. */
export const formIsOpen = (name) => $(`#layer [data-form="${name}"]`) !== null;

/** Does something as soon as this dialog is not open any more, such as forgetting a password. */
export function afterForm(name, done) {
  const watcher = new MutationObserver(() => {
    if (formIsOpen(name)) return;
    watcher.disconnect();
    done();
  });
  watcher.observe($('#layer'), { childList: true });
}

/** Says in the dialog what is wrong. */
export const refuse = (form, problem) => ($('p', form).textContent = problem);

/** Sends a dialog and closes it, or shows in it why that did not work. */
export async function send(form, busy, work) {
  const go = $('.primary', form);
  const label = go.textContent;
  go.disabled = true;
  go.textContent = busy;
  const problem = await work().then(
    () => '',
    ({ message }) => message,
  );
  if (!form.isConnected) {
    if (problem) notify('settings', 'The action failed', problem);
    return !problem;
  }
  if (!problem) {
    closeDialog(form);
    return true;
  }
  go.disabled = false;
  go.textContent = label;
  refuse(form, problem);
  $('input', form)?.select();
  return false;
}
