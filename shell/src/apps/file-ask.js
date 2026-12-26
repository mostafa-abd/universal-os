/** Questions of the Files app that wait for an answer. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { closeDialog, openLayer } from '../shell/overlays.js';

/** What to do with the answer of each dialog. Another one can lie above it, or wait below. */
const answers = new WeakMap();
const answer = (value, dialog = $('#layer > .dialog')) => answers.get(dialog)?.(value);
export const give = answer;

export const cancel = `<button type="button" ${on('layer:close')}>Cancel</button>`;

/** Shows a dialog and waits for the answer. It is null when the dialog closes in another way. */
export function show(html) {
  const dialog = openLayer(html, { dim: true });
  $('[autofocus]', dialog)?.focus();
  return new Promise((resolve) => {
    const watcher = new MutationObserver(() => dialog.isConnected || done(null));
    const done = (value) => (watcher.disconnect(), resolve(value));
    watcher.observe($('#layer'), { childList: true });
    answers.set(dialog, (value) => {
      done(value);
      closeDialog(dialog);
    });
  });
}

/** `buttons` holds [answer, label] pairs. The last one is the suggested one. `art` is markup. */
export function ask(title, text, buttons, { art = '', more = '' } = {}) {
  const row = buttons.map(
    ([value, label], i) =>
      `<button type="button" ${i === buttons.length - 1 ? 'class="primary" autofocus' : ''} ${on('files:answer', value)}>${label}</button>`,
  );
  return show(
    `<div class="dialog file-ask glass thick" role="alertdialog" aria-label="${esc(title)}">${art}<h2 dir="auto" data-ours>${esc(title)}</h2><p dir="auto" data-ours>${esc(text)}</p>${more}<div ${buttons.length > 2 ? 'class="many"' : ''}>${row.join('')}</div></div>`,
  );
}

/** Asks for a name. `reset` is the text of a button that brings the first name back. */
export async function askName({ title, text, value, reset = '', longest = 60, art = '' }) {
  const answered = show(
    `<form class="dialog file-ask glass thick" data-form="file-name" role="dialog" aria-label="${esc(title)}" novalidate>${art}<h2 dir="auto" data-ours>${esc(title)}</h2><p>${esc(text)}</p><input name="name" dir="auto" autocomplete="off" spellcheck="false" maxlength="${longest}" value="${esc(value)}" aria-label="Name" autofocus>${reset ? `<button type="button" class="link-button" ${on('files:answer', '')}>${esc(reset)}</button>` : ''}<div>${cancel}<button class="primary">Rename</button></div></form>`,
  );
  $('.file-ask [name="name"]').select();
  return answered;
}

export function initAsk() {
  registerActions({ 'files:answer': (value) => answer(value) });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form !== 'file-name') return;
    const name = target.elements.name.value.trim();
    if (name) answer(name);
  });
}
