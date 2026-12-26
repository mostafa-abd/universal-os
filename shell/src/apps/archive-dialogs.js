/** Questions about archives: a password, how to compress, and the program for RAR. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { formatOf, formats, levels, nameFor, partSizes, problemOf } from '../data/archives.js';
import { iconFor } from '../data/apps.js';
import { folderName } from '../data/text-files.js';
import { symbol } from '../art/icons.js';
import { closeDialog, openLayer } from '../shell/overlays.js';
import { chooseFolder } from './file-dialog.js';

/** What to do with the answer of each dialog. Another one can lie above it, or wait below. */
const answers = new WeakMap();
const answer = (value, dialog = $('#layer > .dialog')) => answers.get(dialog)?.(value);
const cancel = `<button type="button" ${on('layer:close')}>Cancel</button>`;

/** Shows a dialog and waits for the answer. It is null when the dialog closes in another way. */
function show(html, more) {
  const dialog = openLayer(html, { dim: true, ...more });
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

/**
 * `buttons` holds [answer, label] pairs. The last one is the suggested one. With `above` the dialog
 * that is open comes back after it.
 */
export function ask(title, text, buttons, more = '', icon = 'archives', { above = false } = {}) {
  const row = buttons.map(
    ([value, label], i) =>
      `<button type="button" ${i === buttons.length - 1 ? 'class="primary" autofocus' : ''} ${on('archives:answer', value)}>${label}</button>`,
  );
  return show(
    `<div class="dialog archive-dialog glass thick" role="alertdialog" aria-label="${esc(title)}">${iconFor(icon)}<h2 dir="auto" data-ours>${esc(title)}</h2><p>${esc(text)}</p>${more}<div ${buttons.length > 2 ? 'class="many"' : ''}>${row.join('')}</div></div>`,
    { above },
  );
}

/** `wrong` says that the last one was not right. */
export const askPassword = (name, wrong) =>
  show(
    `<form class="dialog password-dialog glass thick" data-form="archive-password" role="dialog" aria-label="Password for the archive"><span class="way-icon">${symbol('lock')}</span><h2 dir="auto" data-ours>Password for “${esc(name)}”</h2><p role="status">${wrong ? 'This password is not correct. Try again.' : 'This archive can only be opened with its password.'}</p><input name="password" type="password" aria-label="Password" autocomplete="off" spellcheck="false" required maxlength="120" autofocus><label><input type="checkbox" data-shows="password"> Show password</label><div>${cancel}<button class="primary">Open</button></div></form>`,
  );

/** The options that wait while a place is chosen. */
let waiting = null;

/* ---------- Options ---------- */

const select = (name, options, chosen) =>
  `<select name="${name}">${options.map(([value, label]) => `<option value="${value}" ${String(value) === String(chosen) ? 'selected' : ''}>${label}</option>`).join('')}</select>`;

/** What the chosen format cannot do is not shown. */
function fitForm(form) {
  const format = formatOf(form.elements.format.value);
  for (const [name, can] of [
    ['part', format.parts],
    ['password', format.password],
    ['again', format.password && form.elements.password.value],
    ['hideNames', format.hides && form.elements.password.value],
  ])
    form.elements[name].closest('label').hidden = !can;
}

function showOptions({ items, to, values }) {
  const field = (label, input) => `<label><span>${label}</span>${input}</label>`;
  const secret = (name) =>
    `<input name="${name}" type="password" autocomplete="new-password" spellcheck="false" maxlength="120" value="${esc(values[name] ?? '')}">`;
  waiting = { items, to, values };
  const answered = show(
    `<form class="dialog archive-options glass thick" data-form="archive-options" role="dialog" aria-label="Compress" novalidate><h2>Compress ${items.length === 1 ? `“${esc(items[0].name)}”` : `${items.length} items`}</h2>${field('Name', `<input name="name" dir="auto" autocomplete="off" spellcheck="false" maxlength="200" value="${esc(values.name)}" autofocus>`)}${field(
      'Format',
      select(
        'format',
        formats.map(({ id, name }) => [id, name]),
        values.format,
      ),
    )}${field('Where', `<button type="button" ${on('archives:where')}>${symbol('documents')}<span dir="auto" data-ours>${esc(folderName(to) || 'Home')}</span></button>`)}${field('Size', select('level', levels, values.level))}${field('Split', select('part', partSizes, values.part))}${field('Password', secret('password'))}${field('Again', secret('again'))}<label class="box"><input type="checkbox" name="hideNames" ${values.hideNames ? 'checked' : ''}> Also hide the names of the files</label><p class="problem" role="alert"></p><div>${cancel}<button class="primary">Compress</button></div></form>`,
  );
  const form = $('.archive-options');
  fitForm(form);
  form.elements.name.select();
  return answered;
}

const valuesOf = ({ elements: at }) => ({
  name: at.name.value.trim(),
  format: at.format.value,
  level: Number(at.level.value),
  part: Number(at.part.value),
  password: at.password.value,
  again: at.again.value,
  hideNames: at.hideNames.checked,
});

/** Answers with { name, format, level, part, password, hideNames, to }, or null. */
export async function askOptions(items, to) {
  let values = { name: nameFor(items), format: 'zip', level: 1, part: 0 };
  for (;;) {
    const answered = await showOptions({ items, to, values });
    if (!answered?.where) return answered;
    values = answered.values;
    to = (await chooseFolder(to)) ?? to;
  }
}

function submitOptions(form) {
  const values = valuesOf(form);
  const problem = problemOf(values);
  if (problem) return void ($('.problem', form).textContent = problem);
  const { name, format, level } = values;
  const { password, part, hideNames } = formatOf(format).password ? values : {};
  answer({
    name,
    format,
    level,
    password: password || null,
    part: part ?? 0,
    hideNames: Boolean(password && hideNames),
    to: waiting.to,
  });
}

/* ---------- The program for RAR ---------- */

/** Answers true when the user wants it. */
export const askForRar = () =>
  ask(
    'Download the program that makes RAR files?',
    'Only the developers of RAR have a program for this, and Debian offers it as a download of 0.7\u00a0MB. You can try it for 40 days. After that, it requires a license that you buy from them.',
    [
      ['', 'Cancel'],
      ['yes', 'Get It'],
    ],
    `<p><button type="button" class="link-button" ${on('archives:rar-page')}>License and prices at rarlab.com</button></p>`,
  ).then(Boolean);

/** Answers with 'key', '7z', or nothing. */
export const askForKey = () =>
  ask(
    'The 40-day trial of RAR has ended',
    'To make more RAR files, buy a license from the developers and choose the file rarreg.key that they send you. RAR files can still be opened, and 7z requires no license.',
    [
      ['', 'Cancel'],
      ['key', 'Choose Key…'],
      ['7z', 'Make a 7z Instead'],
    ],
    `<p><button type="button" class="link-button" ${on('archives:rar-page')}>Buy at rarlab.com</button></p>`,
  );

/** The forms of these dialogs. */
export const archiveForms = {
  'archive-password': { submit: (form) => answer(form.elements.password.value) },
  'archive-options': { submit: submitOptions },
};

export function initArchiveDialogs() {
  registerActions({
    'archives:answer': (value) => answer(value),
    'archives:where': () => answer({ where: true, values: valuesOf($('.archive-options')) }),
  });
  document.addEventListener('input', ({ target }) => {
    const form = target.closest('.archive-options');
    if (form) {
      $('.problem', form).textContent = '';
      fitForm(form);
    }
    if (target.dataset.shows)
      target.form.elements[target.dataset.shows].type = target.checked ? 'text' : 'password';
  });
}
