/** Questions of the Text Editor, Drawing and others. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { iconFor } from '../data/apps.js';
import { closeDialog, openLayer } from '../shell/overlays.js';

/** What to do with the answer of each dialog. Another one can lie above it, or wait below. */
const answers = new WeakMap();
const answer = (value, dialog = $('#layer > .dialog')) => answers.get(dialog)?.(value);
/** Gives the focus back to the text after every dialog. */
let goBack = () => {};

/** Shows a dialog and waits for the answer. It is null when the dialog closes in another way. */
function show(html) {
  const dialog = openLayer(html, { dim: true });
  return new Promise((resolve) => {
    const watcher = new MutationObserver(() => dialog.isConnected || done(null));
    const done = (value) => {
      watcher.disconnect();
      resolve(value);
      setTimeout(goBack);
    };
    watcher.observe($('#layer'), { childList: true });
    answers.set(dialog, (value) => {
      done(value);
      closeDialog(dialog);
    });
  });
}

/** `buttons` holds [answer, label] pairs. The last one is the suggested one. */
export function askUser(title, text, buttons, app = 'editor') {
  const last = buttons.length - 1;
  const row = buttons.map(
    ([value, label], i) =>
      `<button ${i === last ? 'class="primary"' : ''} ${on('editor:answer', value)}>${label}</button>`,
  );
  const answered = show(
    `<div class="dialog editor-dialog glass thick" role="alertdialog" aria-label="${esc(title)}">${iconFor(app)}<h2 dir="auto" data-ours>${esc(title)}</h2><p>${esc(text)}</p><div>${row.join('')}</div></div>`,
  );
  $('#layer .primary').focus();
  return answered;
}

export function initEditorDialogs(focusText) {
  goBack = focusText;
  registerActions({ 'editor:answer': (value) => answer(value) });
}
