/** Notes with a password: the question in their place, the dialogs, and what is open now. */
import { registerActions } from '../core/actions.js';
import { $, on } from '../core/dom.js';
import { picturesIn } from '../core/note-text.js';
import { prefs, saveNow as saveFile, setPref } from '../core/prefs.js';
import { call, installed } from '../core/system.js';
import { symbol } from '../art/icons.js';
import {
  changePassword,
  makeKey,
  makeRing,
  openRing,
  seal,
  unseal,
  withLater,
} from '../data/note-lock.js';
import { problemWithLastGroup } from '../data/recovery-key.js';
import { problemWithNew } from '../data/vaults.js';
import { onScreenLock } from '../shell/lock-screen.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { withEye } from '../shell/secret-fields.js';
import { onWindowsChange, renderWindow, windows } from '../shell/windows.js';
import { earlierButton, hasEarlier, stillReadable } from './earlier.js';
import { afterForm, openForm, refuse, secret, send } from './password-dialog.js';
import { clearSheet, saveNow } from './note-editor.js';
import { keyView, lastGroup } from './recovery-key.js';

/** Open notes close again after so many minutes in which nobody wrote. */
const MINUTES = 10;

/** id → { text, format, saved, cipher } of each locked note that is open. It is only in the memory. */
const opened = new Map();

export const isClosed = (note) => Boolean(note?.locked) && !opened.has(note.id);
/** The note with its whole text. One that is closed only has its first line. */
export function readable(note) {
  const open = note.locked && opened.get(note.id);
  return open ? { ...note, text: open.text, format: open.format } : note;
}
const find = (id) => prefs.notes.find((note) => note.id === id);
const lockedNotes = () => prefs.notes.filter((note) => note.locked);
/** Another text for a note. Its folder, its dates and whether it is pinned stay. */
const put = (id, { text, format, locked }) =>
  setPref(
    'notes',
    prefs.notes.map((note) => {
      if (note.id !== id) return note;
      const next = { ...note, text };
      delete next.format;
      delete next.locked;
      return Object.assign(next, format && { format }, locked && { locked, changed: Date.now() });
    }),
  );
const draw = () => renderWindow('notes');
/** The keyboard goes to the text, or to the question in its place. */
const focusNote = () => $('#note-text, .app-door input', $('[data-window="notes"]'))?.focus();
const valueOf = (form, id) => $(`#${id}`, form)?.value ?? '';

/* ---------- Writing ---------- */

/** One after the other, so an older text never comes after a newer one. */
let saving = Promise.resolve();

/** Encrypts what was written and saves it. Nothing readable is saved on the way. */
export function write(id, text) {
  if (!opened.has(id)) return;
  Object.assign(opened.get(id), { text, format: 1 });
  wait();
  saving = saving
    .then(async () => {
      const open = opened.get(id);
      const note = find(id);
      if (!open || !note?.locked || open.saved === open.text) return;
      const { text: words, format } = open;
      const sealed = await seal(open.cipher, note.locked.ring, id, words, format);
      // The lock can be gone meanwhile, and then the text is saved already.
      if (!find(id)?.locked) return;
      put(id, sealed);
      open.saved = words;
      if (windows.has('notes')) draw();
    })
    .catch(() => notify('notes', 'This note was not saved', 'Copy its text to another place.'));
}

export const forget = (id) => opened.delete(id);

/** Forgets what is open. A text that could not be saved stays, and is tried again. */
function forgetSaved() {
  for (const [id, { text, saved }] of [...opened])
    if (text === saved) opened.delete(id);
    else write(id, text);
}

/** Closes every locked note, as soon as the last words are saved. */
async function closeAll() {
  clearTimeout(timer);
  if (!opened.size) return;
  saveNow();
  await saving;
  // What was written while the last words were on their way.
  saveNow();
  forgetSaved();
  clearSheet();
  if (windows.has('notes')) draw();
}

let timer = null;
function wait() {
  clearTimeout(timer);
  timer = setTimeout(closeAll, MINUTES * 60_000);
}

/* ---------- The question ---------- */

/** In the place of the text while a note is closed. */
export const closedView = (note) =>
  `<form class="app-door" data-form="note-door" data-note="${note.id}"><span class="note-lock-sign">${symbol('lock', 1.6)}</span><h2>This note is locked</h2><p role="status">Enter the password for locked notes.</p>${withEye(`<input id="note-door-password" type="password" placeholder="Password" aria-label="Password" autocomplete="off" spellcheck="false" required maxlength="128">`)}<button class="text-button">Unlock</button><button type="button" class="link-button" ${on('notes:forgot')}>Forgot the password?</button></form>`;

/** One password opens all of them, so the others do not ask again. */
async function openNotes(ring, way) {
  const cipher = await openRing(ring, way);
  const problems = [];
  for (const note of lockedNotes()) {
    if (opened.has(note.id)) continue;
    try {
      const saved = await unseal(cipher, note);
      const { format } = note.locked;
      const text = withLater(saved, note.text, format);
      opened.set(note.id, { text, format, saved, cipher });
      if (text !== saved) write(note.id, text);
    } catch ({ message }) {
      problems.push([note.id, message]);
    }
  }
  wait();
  return new Map(problems);
}

async function submitDoor(form) {
  const id = Number(form.dataset.note);
  const field = $('input', form);
  const password = field.value;
  field.value = '';
  form.classList.add('busy');
  const problem = await openNotes(find(id).locked.ring, { password }).then(
    (problems) => problems.get(id),
    ({ message }) => message,
  );
  form.classList.remove('busy');
  if (!problem) return draw();
  $('p', form).textContent = problem;
  field.focus();
}

/* ---------- Locking ---------- */

const WHAT =
  'Its text is encrypted. The first line stays visible in the list, so do not write confidential text there.';

/** What was typed, until the recovery key is written down. It is gone when the dialog closes. */
let plan = null;

/**
 * The system keeps the notes of the last days too. The first save after the lock can still put the
 * open text there, so it comes before.
 */
async function sealOlder(note) {
  if (!installed) return;
  await saveFile();
  await call('saved.sealNote', JSON.stringify(note)).catch(() =>
    notify(
      'notes',
      'Older copies of this note can still be read',
      'They will be deleted after some days.',
    ),
  );
}

async function lock(id, ring, cipher) {
  // A text that is still on its way to the disk comes first.
  await saving;
  let words;
  let format;
  let sealed;
  // Whatever is written in this moment counts too.
  do {
    saveNow();
    if (!find(id)) return;
    ({ text: words, format } = find(id));
    sealed = await seal(cipher, ring, id, words, format);
    saveNow();
  } while (find(id) && find(id).text !== words);
  if (!find(id)) return;
  put(id, sealed);
  sealOlder(find(id));
  forgetSaved();
  clearSheet();
  // Who locks an empty note wants to write in it now.
  const isEmpty = !words.trim();
  if (isEmpty) {
    opened.set(id, { text: words, format, saved: words, cipher });
    wait();
  }
  draw();
  sayLocked(isEmpty);
}

async function sayLocked(isEmpty) {
  const say = (text, buttons) => notify('notes', 'This note is locked', text, buttons);
  if (isEmpty) return say('New text is encrypted before it is saved.');
  const earlier = await hasEarlier();
  const places = earlier
    ? 'on the disk for some time, and in earlier versions'
    : 'on the disk for some time';
  say(
    `Its earlier text can stay ${places}. For confidential text, lock an empty note first.`,
    earlier ? earlierButton : {},
  );
}

export async function askLock(id) {
  const note = find(id);
  if (!note || note.locked || note.deleted) return;
  const what = picturesIn(note).length ? `${WHAT} Pictures in it are not encrypted.` : WHAT;
  const about = note.text.trim() && (await hasEarlier()) ? what + stillReadable('the note') : what;
  const other = lockedNotes()[0];
  if (!other)
    return openForm('note-first', {
      title: 'Lock this note',
      text: `${about} Choose the password. It is used for all locked notes.`,
      fields: `${secret('vault-new', 'Password')}${secret('vault-again', 'Repeat password')}`,
      go: 'Continue',
      data: `data-note="${id}"`,
    });
  const open = opened.get(other.id);
  if (open) return lock(id, other.locked.ring, open.cipher).then(focusNote);
  openForm('note-lock', {
    title: 'Lock this note',
    text: about,
    fields: secret('vault-now', 'Password for locked notes'),
    go: 'Lock Note',
    data: `data-note="${id}"`,
  });
}

function submitFirst(form) {
  const password = valueOf(form, 'vault-new');
  const problem = problemWithNew(password, valueOf(form, 'vault-again'));
  if (problem) return refuse(form, problem);
  plan = { id: Number(form.dataset.note), password, key: makeKey() };
  openForm('note-key', {
    title: 'Write down this key',
    text: 'It opens your locked notes if you forget the password. Without both, their text is lost, and no one can restore it. Keep it on paper, away from this computer.',
    fields: `${keyView(plan.key)}${lastGroup('id="last-group" required')}`,
    go: 'Lock Note',
  });
  afterForm('note-key', () => (plan = null));
}

async function submitKey(form) {
  if (!plan) return;
  const problem = problemWithLastGroup(plan.key, valueOf(form, 'last-group'));
  if (problem) return refuse(form, problem);
  const { id, password, key } = plan;
  const done = await send(form, 'Please wait…', async () => {
    const { ring, cipher } = await makeRing(password, key);
    await lock(id, ring, cipher);
  });
  if (done) focusNote();
}

async function submitLock(form) {
  const done = await send(form, 'Please wait…', async () => {
    const { ring } = lockedNotes()[0].locked;
    const cipher = await openRing(ring, { password: valueOf(form, 'vault-now') });
    await lock(Number(form.dataset.note), ring, cipher);
  });
  if (done) focusNote();
}

/** Only for a note that is open, so its text is known. */
async function unlock(id) {
  if (!opened.has(id)) return;
  saveNow();
  await saving;
  if (!opened.has(id)) return;
  put(id, { text: opened.get(id).text, format: opened.get(id).format });
  opened.delete(id);
  draw();
}

/* ---------- Another password ---------- */

const newFields = `${secret('vault-new', 'New password')}${secret('vault-again', 'Repeat the new password')}`;
const askChange = () =>
  openForm('note-change', {
    title: 'New password for locked notes',
    text: 'It is used for all locked notes. The recovery key stays the same.',
    fields: secret('vault-now', 'Current password') + newFields,
    go: 'Change Password',
  });
const askRecover = () =>
  openForm('note-change', {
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
  const way = key ? { key } : { password: valueOf(form, 'vault-now') };
  const done = await send(form, 'Please wait…', async () => {
    await saving;
    // Every note has its own copy of the ring. All of them change in one step, or none does.
    const rings = new Map();
    for (const { locked } of lockedNotes()) {
      const name = locked.ring.password.box;
      if (!rings.has(name)) rings.set(name, await changePassword(locked.ring, way, next));
    }
    const change = (note) =>
      note.locked
        ? { ...note, locked: { ...note.locked, ring: rings.get(note.locked.ring.password.box) } }
        : note;
    setPref('notes', prefs.notes.map(change));
  });
  if (done) notify('notes', 'Locked notes', 'The new password is used from now on.');
  draw();
}

/* ---------- For the app ---------- */

/** The rows of the menus about one note. */
export function lockItems(note) {
  const own = !note
    ? ''
    : !note.locked
      ? item('Lock Note…', 'notes:lock', note.id, { icon: 'lock' })
      : item('Remove Lock', 'notes:unlock', note.id, { icon: 'unlock', disabled: isClosed(note) });
  if (!lockedNotes().length) return own;
  return (
    own +
    item('Close All Locked Notes', 'notes:close', '', { disabled: !opened.size }) +
    line +
    item('Change Password for Locked Notes…', 'notes:password')
  );
}

/** The button in the bar: it locks a note, or closes all that are open. */
export function lockTool(note) {
  if (note?.locked)
    return {
      action: 'notes:close',
      label: 'Close all locked notes',
      icon: isClosed(note) ? 'lock' : 'unlock',
      disabled: isClosed(note),
    };
  return {
    action: 'notes:lock',
    value: note?.id,
    label: 'Lock note',
    icon: 'lock',
    disabled: !note || Boolean(note.deleted),
  };
}

const forms = {
  'note-door': submitDoor,
  'note-first': submitFirst,
  'note-key': submitKey,
  'note-lock': submitLock,
  'note-change': submitChange,
};

export function initNoteLocks() {
  registerActions({
    'notes:lock': (id) => askLock(Number(id)),
    'notes:unlock': (id) => unlock(Number(id)),
    'notes:close': () => closeAll().then(focusNote),
    'notes:password': askChange,
    'notes:forgot': askRecover,
  });
  document.addEventListener('submit', ({ target }) => forms[target.dataset.form]?.(target));
  onScreenLock((locked) => locked && closeAll());
  onWindowsChange(() => windows.has('notes') || closeAll());
}
