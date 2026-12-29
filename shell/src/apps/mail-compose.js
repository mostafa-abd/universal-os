/** Writing a letter. It takes the place of the open letter in the window of Mail. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { beforeEnd, prefs, setPref } from '../core/prefs.js';
import { system } from '../core/system.js';
import { formatBytes } from '../data/home-files.js';
import { isPlain, lookStyle } from '../data/font-look.js';
import {
  filesAfterSave,
  isChanged,
  lettersAgain,
  markFor,
  openedDraft,
  picturesIn,
} from '../data/mail.js';
import { ask } from '../data/mail-ask.js';
import { signed } from '../data/mail-rules.js';
import { PICTURES } from '../data/picture-files.js';
import { symbol } from '../art/icons.js';
import { useFontPanel } from '../shell/font-panel.js';
import { notify } from '../shell/notifications.js';
import { item, line } from '../shell/menu.js';
import { showContextMenu } from '../shell/context-menu.js';
import { closeTab, newTab, tabStates, thisTab } from '../shell/tabs.js';
import { closeWindow, openWindow, renderWindow } from '../shell/windows.js';
import { chooseFile, chooseFiles } from './file-dialog.js';
import { askWhen, hasRoom, schedule } from './mail-later.js';
import { askTemplate } from './mail-settings.js';
import {
  addPicture,
  askLink,
  colorMenu,
  focusSheet,
  format,
  formatBar,
  insertText,
  removeLink,
  showSheet,
  startSheet,
  styleMenu,
  withSignature,
} from './mail-sheet.js';
import { toolGroup } from './ui.js';

/** What a server usually takes. The bridge checks it again. */
export const MOST_BYTES = 25 * 1024 * 1024;

const APP = 'mail';

let accounts = () => [];
let onChange = () => {};
/** What Mail offers to take something back, see mail.js. */
let undo = { offer() {}, end() {} };
/**
 * What the tab in front shows. In `writing` it has the letter that is being written:
 * { id, account, draft, saved, busy, problem, answered, work }. `saved` is what the server has,
 * and `work` ends with the last thing sent to it.
 */
let state = { writing: null };
let last = 0;

const redraw = () => renderWindow(APP);
const allTabs = () => tabStates(APP).map((tab) => tab.state);
/** The tab with this letter. */
const holderOf = (letter) => allTabs().find(({ writing }) => writing === letter);

/**
 * `answered` is the letter of this account that gets the mark of an answered one: { box, uid }. `mine`
 * says which tab the letter is written in.
 */
export async function compose(account, draft, answered = null, mine = thisTab(APP)) {
  await leaveCompose(mine);
  const tab = mine();
  // The one that is there could not be saved, so it stays.
  if (!account || !tab || tab.writing) return;
  // A letter that was begun before has its signature already.
  if (!draft.draft && !draft.isBegun)
    draft = { ...withSignature(draft, prefs.mailSignatures[account], ''), isBegun: true };
  tab.settings = false;
  tab.writing = begun({
    ...{ account, draft, saved: structuredClone(draft) },
    answered: answered && { ...answered, account },
  });
  openWindow(APP);
  redraw();
  if (tab !== state) return;
  if (draft.to) return focusSheet(true);
  const field = $('.compose [name="to"]');
  field?.focus();
  field?.setSelectionRange?.(0, 0);
}

/* ---------- What is in no Drafts yet ---------- */

/** All letters that were begun here, also those that no tab shows any more while they are saved. */
const underway = new Set();

function begun(about) {
  const letter = { id: ++last, busy: false, ...about, work: Promise.resolve() };
  underway.add(letter);
  return letter;
}

/** Letters of the last time that have not come back yet. */
let older = [];

/**
 * Without the internet a letter cannot go to Drafts, and a page that ends has no time for it. So
 * what is only here is kept on this computer until the server has it.
 */
function keepLetters() {
  const kept = [...older];
  for (const letter of underway) {
    const { account, draft, saved, answered, busy } = letter;
    if (busy || letter.isLeaving || isChanged(draft, saved))
      kept.push({ account, draft, answered, wasSent: busy });
    else if (!holderOf(letter)) underway.delete(letter);
  }
  const next = structuredClone(kept);
  if (JSON.stringify(next) !== JSON.stringify(prefs.mailLetters)) setPref('mailLetters', next);
}

/** Whoever wrote has to know that another address is the sender now, and what is not there any more. */
const movedText = (lost) =>
  lost
    ? 'The account of this message was removed. It now has another sender, and files that only the removed account had are no longer attached.'
    : 'The account of this message was removed. It now has another sender.';

/** The account of a letter that is open can be removed while somebody writes. */
function moveLetters() {
  const ids = accounts().map(({ id }) => id);
  for (const letter of underway) {
    if (letter.busy || !ids.length || ids.includes(letter.account)) continue;
    const [{ account, answered, draft, lost }] = lettersAgain([letter], ids);
    Object.assign(letter, { account, answered, draft, saved: {}, problem: movedText(lost) });
  }
}

/** Shows them again when the accounts are known. */
export function restoreLetters() {
  moveLetters();
  const back = lettersAgain(
    older,
    accounts().map(({ id }) => id),
  );
  if (!back.length) return;
  older = [];
  for (const { wasSent, isMoved, lost, ...about } of back) {
    // Nobody heard the answer of the server.
    const problem = wasSent
      ? 'This message may already have been sent. Look in Sent before you send it again.'
      : isMoved
        ? movedText(lost)
        : '';
    newTab(APP, { writing: begun({ ...about, saved: {}, problem }) });
  }
  notify(
    APP,
    'Your unsaved message has been restored',
    'Send it, or close it to keep it in Drafts.',
  );
}

/** Before the computer turns off. The server is tried once more, and may not answer in time. */
async function keepAll() {
  keepLetters();
  await Promise.allSettled([...underway].filter(waits).map(save));
  keepLetters();
}

/* ---------- Drafts ---------- */

/** Puts the letter into Drafts, in the place of the older one. */
function save(letter) {
  const store = async () => {
    const { draft, account } = letter;
    if (!isChanged(draft, letter.saved)) return;
    const sent = structuredClone(draft);
    const files = [...draft.files];
    const place = await ask('draft', { account, ...sent });
    letter.saved = sent;
    const old = draft.draft;
    draft.draft = place.uid ? place : null;
    // Another sender was chosen meanwhile. Its drafts have other numbers, so this one is not theirs.
    if (letter.account !== account && draft.draft) {
      draft.draft = null;
      letter.saved = {};
      await ask('move', { account, ...place, to: 'trash' }).catch(() => {});
      return onChange(account, 'drafts');
    }
    // Files that were in the older draft went away together with it.
    if (
      old &&
      draft.draft &&
      sent.files.some(({ box, uid }) => box === old.box && uid === old.uid)
    ) {
      const read = await ask('read', { account, ...place });
      const inside = sent.html ? picturesIn(read) : [];
      const now = openedDraft(read, place, { inside }).files;
      draft.files = filesAfterSave(draft.files, files, now);
      letter.saved.files = structuredClone(now);
    }
    onChange(account, 'drafts');
  };
  letter.work = letter.work
    .catch(() => {})
    .then(store)
    .finally(keepLetters);
  return letter.work;
}

/** Shows a letter again that could not leave. A tab that writes another one is not touched. */
function bringBack(letter, tab) {
  if (tab && !tab.writing) tab.writing = letter;
  else newTab(APP, { writing: letter });
  redraw();
}

const notSaved = ({ message }) => notify(APP, 'The draft was not saved', message);

/** Called before a tab shows something else. A letter that was begun stays in Drafts. */
export async function leaveCompose(mine = thisTab(APP)) {
  const tab = mine();
  const letter = tab?.writing;
  if (!letter || letter.busy) return;
  tab.writing = null;
  try {
    await save(letter);
  } catch (error) {
    notSaved(error);
    bringBack(letter, mine());
  }
}

const waits = (letter) =>
  letter && !letter.busy && !letter.isLeaving && isChanged(letter.draft, letter.saved);

/** A tab with a letter only closes when the letter is in Drafts. */
export function holdLetter({ writing }, id) {
  if (!waits(writing)) return false;
  save(writing).then(() => closeTab(APP, id), notSaved);
  return true;
}

/** The same for a window. The letter in front stays with it until it opens again. */
export function holdLetters() {
  const letters = allTabs()
    .filter((tab) => tab !== state)
    .map(({ writing }) => writing)
    .filter(waits);
  if (!letters.length) return false;
  Promise.all(letters.map(save)).then(() => closeWindow(APP), notSaved);
  return true;
}

async function send() {
  const letter = state.writing;
  if (!letter || letter.busy) return;
  const { draft } = letter;
  if (![draft.to, draft.cc, draft.bcc].some((field) => field.trim())) {
    letter.problem = 'Enter an address first.';
    return redraw();
  }
  letter.problem = '';
  if (!prefs.mailUndo) return sendNow(letter);
  // It waits a moment, so that somebody can still take it back.
  letter.isLeaving = true;
  state.writing = null;
  keepLetters();
  const wait = prefs.mailUndo * 1000;
  const timer = setTimeout(() => {
    undo.end();
    sendNow(letter);
  }, wait);
  undo.offer(
    'The message is being sent',
    () => {
      clearTimeout(timer);
      letter.isLeaving = false;
      bringBack(letter, state);
    },
    { time: wait + 1000, last: () => clearTimeout(timer) || sendNow(letter) },
  );
}

async function sendNow(letter) {
  const { draft, account, answered } = letter;
  Object.assign(letter, { busy: true, isLeaving: false });
  redraw();
  try {
    await letter.work.catch(() => {});
    const { saved } = await ask('send', {
      ...{ account, answered: markFor(answered, account) },
      ...draft,
    });
    if (!saved)
      notify('mail', 'Sent', 'The message was sent, but the server did not keep a copy in Sent.');
    const tab = holderOf(letter);
    if (tab) tab.writing = null;
    underway.delete(letter);
    onChange(account, 'sent');
  } catch ({ message }) {
    Object.assign(letter, { busy: false, problem: message });
    moveLetters();
    // Its tab was closed meanwhile.
    if (!holderOf(letter)) bringBack(letter);
  }
  keepLetters();
  redraw();
}

/** Asks when, and leaves the letter to mail-later.js. */
function sendLater() {
  const letter = state.writing;
  if (!letter || letter.busy) return;
  if (![letter.draft.to, letter.draft.cc, letter.draft.bcc].some((field) => field.trim())) {
    letter.problem = 'Enter an address first.';
    return redraw();
  }
  if (!hasRoom(letter.draft)) {
    letter.problem =
      'The messages that wait to be sent have too many pictures. Attach these pictures as files, or send this message now.';
    return redraw();
  }
  askWhen(
    'Send Later',
    'The message is sent at this time, or as soon as this computer is on after it.',
    async (time) => {
      const tab = holderOf(letter);
      if (!tab) return;
      await letter.work.catch(() => {});
      tab.writing = null;
      underway.delete(letter);
      keepLetters();
      schedule(letter, time);
    },
  );
}

/* ---------- Templates ---------- */

function templates(_value, element) {
  const { left, bottom } = element.getBoundingClientRect();
  const rows = prefs.mailTemplates.map(({ id, name }) =>
    item(esc(name), 'mail:template-use', id, { isOwn: true }),
  );
  const save = item('Save This Message as a Template…', 'mail:template-save', '');
  showContextMenu(left, bottom + 6, `${rows.join('')}${rows.length ? line : ''}${save}`);
}

/** Puts the text where the person writes. The subject only goes into an empty field. */
function useTemplate(id) {
  const letter = state.writing;
  const found = prefs.mailTemplates.find((one) => one.id === id);
  if (!letter || !found) return;
  const { draft } = letter;
  draft.subject ||= found.subject;
  redraw();
  insertText(found.text);
}

/* ---------- Files ---------- */

async function attach() {
  const letter = state.writing;
  const files = await chooseFiles('', 'Attach files', { go: 'Attach' });
  if (files) addFiles(letter, files);
}

function addFiles(letter, files) {
  if (!letter || !holderOf(letter) || letter.busy) return;
  let total = letter.draft.files.reduce((sum, file) => sum + (file.size ?? 0), 0);
  letter.problem = '';
  for (const { path, name, bytes = 0, size = bytes } of files) {
    total += size;
    if (total > MOST_BYTES) {
      letter.problem = `“${name}” is too large. All files together can be up to 25 MB.`;
      break;
    }
    letter.draft.files.push({ path, name, size });
  }
  redraw();
}

/* ---------- The window ---------- */

export const composeTools = ({ busy }) =>
  toolGroup([
    { action: 'mail:discard', label: 'Delete draft', icon: 'trash', disabled: busy },
    {
      action: 'mail:attach',
      label: 'Attach a file',
      icon: 'attach',
      disabled: busy || !system,
    },
    { action: 'font:open', value: APP, label: 'Fonts…', icon: 'letters', disabled: busy },
    { action: 'mail:templates', label: 'Templates', icon: 'copy', disabled: busy },
  ]) +
  toolGroup([
    { action: 'mail:send-later', label: 'Send Later…', icon: 'clock', disabled: busy },
    { action: 'mail:send', label: 'Send', icon: 'send', disabled: busy },
  ]);

export function renderCompose({ id, account, draft, problem, busy }) {
  const line = (label, name) =>
    `<label><span>${label}</span><input name="${name}" value="${esc(draft[name])}" autocomplete="off" spellcheck="false" maxlength="20000"></label>`;
  const list = accounts();
  const sender =
    list.length > 1
      ? `<label><span>From:</span><select name="account" ${draft.draft || draft.files.some(({ uid }) => uid) ? 'disabled' : ''}>${list.map((one) => `<option value="${esc(one.id)}" ${one.id === account ? 'selected' : ''}>${esc(one.address)}</option>`).join('')}</select></label>`
      : '';
  const files = draft.files.map(
    ({ name, size }, i) =>
      `<span class="mail-file">${symbol('attach')}<span>${esc(name)}</span><small>${formatBytes(size ?? 0)}</small><button type="button" ${on('mail:detach', i)} aria-label="Remove ${esc(name)}">${symbol('close', 2.4)}</button></span>`,
  );
  return `<form class="compose" data-key="${id}" data-form="mail-compose" ${busy ? 'inert' : ''}>${problem ? `<p class="mail-note problem" role="alert">${esc(problem)}</p>` : ''}${line('To:', 'to')}${line('Cc:', 'cc')}${line('Bcc:', 'bcc')}${sender}${line('Subject:', 'subject')}${files.length ? `<div class="mail-files">${files.join('')}</div>` : ''}${formatBar(busy)}<div class="letter-page"></div></form>`;
}

/** The sheet is no part of the markup, so it is put into its place after every drawing. */
export const placeSheet = (element, letter) =>
  showSheet($('.letter-page', element), letter, letterStyle(letter.draft.look));

function openMenu(button, html) {
  const { left, bottom } = button.getBoundingClientRect();
  showContextMenu(left, bottom + 6, html);
}

/** What gets lost on the way in most programs for mail is not offered. */
const letters = {
  title: 'For this whole message. Recipients who do not have the font see a similar one.',
  ...{ least: 10, most: 36, size: 14, takes: ['size', 'spacing', 'color', 'lines'] },
  read: () => (state.writing && !state.writing.busy ? (state.writing.draft.look ?? {}) : null),
  write(look) {
    const { writing } = state;
    if (!writing || writing.busy) return;
    writing.draft.look = isPlain(look) ? undefined : look;
    redraw();
  },
};

const letterStyle = (look) =>
  [lookStyle(look), look?.size && `font-size:${look.size}px`].filter(Boolean).join(';');

export const composeTitle = ({ busy }) => (busy ? 'Sending…' : 'New Message');

/** `tab` is what the tab in front shows. */
export function initMailCompose(tab, allAccounts, changed, undoing) {
  undo = undoing;
  startSheet((id, html, text) => {
    const letter = [...underway].find((one) => one.id === id);
    if (letter && !letter.busy) Object.assign(letter.draft, { html, text });
  });
  state = tab;
  accounts = allAccounts;
  onChange = changed;
  useFontPanel(APP, letters);
  registerActions({
    'mail:send': send,
    'mail:send-later': sendLater,
    'mail:templates': templates,
    'mail:write': format,
    'mail:colors': (_value, button) => openMenu(button, colorMenu()),
    'mail:styles': (_value, button) => openMenu(button, styleMenu()),
    'mail:link-ask': askLink,
    'mail:unlink': removeLink,
    async 'mail:picture'() {
      const path = system && (await chooseFile('Pictures', 'Choose a Picture', PICTURES, 'Add'));
      if (path) addPicture(path);
    },
    'mail:template-use': useTemplate,
    'mail:template-save': () => {
      const { subject = '', text = '' } = state.writing?.draft ?? {};
      askTemplate({
        subject,
        text: signed(text, '', prefs.mailSignatures[state.writing?.account]),
      });
    },
    'mail:attach': attach,
    'mail:add-files': (list) => addFiles(state.writing, JSON.parse(list)),
    'mail:detach': (i) => {
      state.writing.draft.files.splice(Number(i), 1);
      redraw();
    },
    'mail:save-draft': async () => {
      const letter = state.writing;
      if (!letter || letter.busy) return;
      letter.problem = await save(letter).then(
        () => '',
        ({ message }) => message,
      );
      redraw();
    },
    'mail:discard': async () => {
      const letter = state.writing;
      if (!letter) return;
      state.writing = null;
      underway.delete(letter);
      keepLetters();
      redraw();
      await letter.work.catch(() => {});
      const { draft, account } = letter;
      if (!draft.draft) return;
      await ask('move', { account, ...draft.draft, to: 'trash' }).catch(({ message }) =>
        notify('mail', 'The draft was not deleted', message),
      );
      onChange(account, 'drafts');
    },
  });
  document.addEventListener('input', ({ target }) => {
    const { writing } = state;
    if (!writing || !target.closest('.compose')) return;
    if (target.name === 'account') {
      const [before, now] = [writing.account, target.value].map((id) => prefs.mailSignatures[id]);
      writing.account = target.value;
      writing.draft = withSignature(writing.draft, now, before);
      return redraw();
    }
    if (target.name) writing.draft[target.name] = target.value;
  });
  older = prefs.mailLetters;
  beforeEnd(keepAll);
  addEventListener('pagehide', keepLetters);
  // A computer that loses its power loses at most a minute of writing.
  setInterval(() => {
    for (const { writing } of allTabs())
      if (writing && !writing.busy) save(writing).catch(() => {});
  }, 60_000);
}
