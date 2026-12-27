/**
 * The Text Editor: plain text in tabs. A document lives here until it is saved, and the file is
 * only written when the user asks. Text that is not saved yet is also kept by the computer, so it
 * is there again after a crash.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { beforeEnd, beforeLoss, prefs, setPref } from '../core/prefs.js';
import { inRow, t } from '../core/language.js';
import { numberText } from '../core/region.js';
import { onSystem, system } from '../core/system.js';
import { count, difference, History, readText, withEnd, writeText } from '../core/text.js';
import { symbol } from '../art/icons.js';
import {
  comingBack,
  createFile,
  folderName,
  folderOf,
  forgetText,
  keepText,
  keptTexts,
  nameOf,
  openFile,
  renameFile,
  saveFile,
  startFolders,
  replacing,
} from '../data/text-files.js';
import { lookStyle } from '../data/font-look.js';
import { placeOfKind } from '../data/places.js';
import { isLockedAt } from '../data/vaults.js';
import { useFontPanel } from '../shell/font-panel.js';
import { item, line } from '../shell/menu.js';
import { shareMenu } from './share.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, layerIsOpen, openLayer } from '../shell/overlays.js';
import { isReplacing } from '../shell/replace.js';
import { closeTab, newTab, pickTab, tabStates, useTabs } from '../shell/tabs.js';
import {
  closeWindow,
  getActive,
  guardClose,
  onWindowsChange,
  openWindow,
  renderWindow,
  windows,
} from '../shell/windows.js';
import { askUser, initEditorDialogs } from './editor-dialogs.js';
import { chooseFile, chooseTarget } from './file-dialog.js';
import {
  findBar,
  findIsOpen,
  initEditorFind,
  refreshFind,
  refreshFindSoon,
  scrollMarks,
} from './editor-find.js';
import { printText } from './print-dialog.js';
import { toolGroup } from './ui.js';

const APP = 'editor';
const SIZES = { least: 10, normal: 14, most: 32 };
/** What the markup holds of a text. The field gets all of it afterwards, see `ready`. */
const PREVIEW = 4000;
/** The computer does not open more than this, see system/src/text.rs. */
const LARGEST = 2_000_000;

let lastId = Date.now();

/**
 * A document. `saved` is the text of its file, or null when that is not known, and `mark` stands
 * for that version of the file. `work` ends with the last thing that was done with the file.
 */
const blank = (values) => ({
  id: ++lastId,
  path: null,
  name: 'Untitled',
  text: '',
  saved: '',
  mark: '',
  end: 'LF',
  hasMark: false,
  readOnly: false,
  note: '',
  counts: { lines: 1, words: 0 },
  history: new History(),
  selection: [0, 0],
  scroll: 0,
  work: Promise.resolve(),
  ...values,
});

const state = { doc: blank() };
/** Words of a language, and no code: these get the lines of the spelling and the replacements. */
const isProse = (name) => !/\.\w+$/.test(name) || /\.(txt|text|md)$/i.test(name);
const isEdited = (doc) => doc.saved !== doc.text;
const aboutFile = ({ path, name, saved }) => ({
  ...{ path, name, kind: 'text' },
  bytes: new Blob([saved]).size,
});
const isBlank = (doc) => !doc.path && !doc.text && !isEdited(doc);
const redraw = () => renderWindow(APP);
const field = () => $('#editor-text');
/** Which document a field shows. */
const shown = new WeakMap();

/* ---------- The text in the window ---------- */

function ready(element) {
  const { doc } = state;
  element.toggleAttribute('data-edited', isEdited(doc));
  const text = $('#editor-text', element);
  if (!text) return;
  if (shown.get(text) !== doc || text.value !== doc.text) {
    shown.set(text, doc);
    const { selection, scroll } = doc;
    text.value = doc.text;
    text.setSelectionRange(...selection);
    text.scrollTop = scroll;
    refreshFind();
  }
}

function focusText() {
  if (getActive() === APP && !layerIsOpen()) field()?.focus({ preventScroll: true });
}

let countTimer;
function countSoon() {
  clearTimeout(countTimer);
  countTimer = setTimeout(
    () => {
      const { doc } = state;
      doc.counts = count(doc.text);
      const node = $('.editor-status [data-counts]');
      if (node) node.textContent = countText(doc);
    },
    state.doc.text.length > 100_000 ? 400 : 60,
  );
}

function changed(doc, text) {
  const before = isEdited(doc);
  doc.text = text;
  keepSoon(doc);
  countSoon();
  if (isEdited(doc) !== before) redraw();
}

/** A change that the program makes, as one step that can be undone. */
function put(doc, text, from, to) {
  doc.history.add(difference(doc.text, text), { alone: true });
  doc.selection = [from, to];
  changed(doc, text);
  redraw();
}

function travel(way) {
  const { doc } = state;
  const step = doc.history[way](doc.text);
  if (!step) return;
  doc.selection = [step.from, step.to];
  changed(doc, step.text);
  redraw();
  refreshFindSoon();
  // A field only scrolls to its selection when it gets the focus.
  field().blur();
  field().focus();
}

/* ---------- Text that is not saved yet ---------- */

const PAUSE = 2000;
const LONGEST = 15_000;
let keepFails = false;
/** Texts that were saved or closed. One in a locked folder can only be forgotten when that opens. */
const letGo = new Set();

function keepSoon(doc) {
  if (!system) return;
  doc.waits ??= Date.now();
  clearTimeout(doc.timer);
  doc.timer = setTimeout(() => keep(doc), Math.min(PAUSE, doc.waits + LONGEST - Date.now()));
}

function keep(doc) {
  doc.waits = undefined;
  if (!isEdited(doc)) return forget(doc);
  doc.isKept = true;
  letGo.delete(doc.id);
  const { id, path, name, text, mark, end, hasMark, readOnly } = doc;
  doc.keeping = Promise.resolve(doc.keeping)
    .then(() => keepText(id, { id, path, name, text, mark, end, hasMark, readOnly }))
    .then(
      () => {
        keepFails = false;
        Object.assign(doc, { fails: false, keptText: text });
      },
      ({ message }) => {
        doc.fails = true;
        if (!keepFails)
          notify(APP, 'Save your text soon', `It is not saved in case of a crash. ${message}`);
        keepFails = true;
      },
    );
}

/** The computer turns off, and what was typed in the last seconds waits for its turn. */
function keepAll() {
  const docs = windows.has(APP) ? tabStates(APP).map((tab) => tab.state.doc) : [];
  for (const doc of docs.filter(({ waits }) => waits)) {
    clearTimeout(doc.timer);
    keep(doc);
  }
  return Promise.all(docs.map((doc) => doc.keeping));
}

/** Text of a file whose folder was locked meanwhile is not kept anywhere, nor on a full disk. */
function lostTexts() {
  const docs = windows.has(APP) ? tabStates(APP).map((tab) => tab.state.doc) : [];
  return docs
    .filter((doc) => isEdited(doc) && doc.keptText !== doc.text)
    .filter((doc) => doc.fails || isLockedAt(doc.path))
    .map((doc) => {
      const name = doc.path ? doc.name : t(doc.name);
      return `The changes to “${name}” are not saved, and will be lost.`;
    });
}

function forget(doc) {
  clearTimeout(doc.timer);
  doc.waits = undefined;
  if (!doc.isKept) return;
  doc.isKept = false;
  letGo.add(doc.id);
  doc.keeping = Promise.resolve(doc.keeping)
    .then(() => forgetText(doc.id))
    .catch(() => {});
}

const NOT_RESTORED = 'Unsaved text could not be restored';
/** Their places: one that cannot be moved to the side is still found the next time. */
const told = new Set();
function tellDamaged(place, why) {
  if (told.has(place)) return;
  told.add(place);
  notify(APP, NOT_RESTORED, `${why}. What is left of it is in ${place}`);
}

/** Brings back what was not saved when the desktop stopped, or when its folder was locked. */
async function restore() {
  const kept = await keptTexts().catch(({ message }) => {
    notify(APP, NOT_RESTORED, message);
    return [];
  });
  for (const { damaged, why } of kept.filter((one) => one?.damaged)) tellDamaged(damaged, why);
  kept.filter(({ id }) => letGo.has(id)).forEach(({ id }) => forgetText(id).catch(() => {}));
  const shownNow = windows.has(APP) ? tabStates(APP).map((tab) => tab.state.doc.id) : [];
  const texts = comingBack(kept, shownNow, letGo);
  for (const { id, path, name, text, mark, end, hasMark, readOnly } of texts) {
    const about = { id, path, name: String(name), text, mark, end, hasMark, readOnly };
    showDocument(
      blank({ ...about, saved: null, isKept: true, keptText: text, counts: count(text) }),
    );
  }
  if (texts.length)
    notify(
      APP,
      'Your unsaved text has been restored',
      'Save it, or close it if you do not need it.',
    );
}

/* ---------- Opening ---------- */

function showDocument(doc) {
  if (windows.has(APP) && isBlank(state.doc)) {
    state.doc = doc;
    openWindow(APP);
    redraw();
    focusText();
  } else newTab(APP, { doc });
}

const tabOf = (path) =>
  windows.has(APP) && tabStates(APP).find((tab) => tab.state.doc.path === path);
const opening = new Set();

async function open(path) {
  const there = tabOf(path);
  if (there) {
    openWindow(APP);
    pickTab(APP, there.id);
    return renew(there.state.doc);
  }
  if (opening.has(path)) return;
  opening.add(path);
  try {
    const { text: raw, mark, readOnly } = await openFile(path);
    const file = readText(raw);
    const { text, end, hasMark } = file;
    const about = { path, name: nameOf(path), text, saved: text, mark, end, hasMark, readOnly };
    showDocument(blank({ ...about, note: noteOf(file), counts: count(text) }));
  } catch ({ message }) {
    notify(APP, `“${nameOf(path)}” was not opened`, message);
  } finally {
    opening.delete(path);
  }
}

/** A text that is open already is read again, because another program may have changed its file. */
const renew = (doc) =>
  inTurn(doc, async () => {
    if (isEdited(doc)) return;
    const { text: raw, mark, readOnly } = await openFile(doc.path);
    if (isEdited(doc)) return;
    if (mark !== doc.mark) return take(doc, readText(raw), { mark, readOnly });
    doc.readOnly = readOnly;
    redraw();
  }).catch(({ message }) => notify(APP, `“${doc.name}” was not opened`, message));

const noteOf = ({ mixed }) =>
  mixed
    ? 'The lines of this file end in different ways. When you save it, they will all end the same way.'
    : '';

/** A new document goes where Settings says, see Saved Files. */
const folderFor = ({ path }) => {
  if (path) return folderOf(path);
  return system ? placeOfKind('documents') : startFolders()[0].path;
};

/** What a new text can be. Any other end can be typed. */
const KINDS = [
  ['.txt', null, 'Text'],
  ['.md', null, 'Markdown'],
  ['.csv', null, 'Table (CSV)'],
  ['.html', null, 'Web page'],
];

async function openAsk() {
  const path = await chooseFile(folderFor(state.doc), 'Open', [
    ['', ({ kind }) => kind === 'text', 'Text'],
    ['', null, 'All files'],
  ]);
  if (path) open(path);
  else setTimeout(focusText);
}

/* ---------- Saving ---------- */

/** Everything that is done with the file of a document waits for what was asked before. */
function inTurn(doc, work) {
  const turn = doc.work.catch(() => {}).then(work);
  doc.work = turn;
  return turn;
}

function saved(doc, text, news) {
  Object.assign(doc, { saved: text, note: '', readOnly: false, ...news });
  doc.name = nameOf(doc.path);
  // What was typed while the file was written is not saved yet.
  if (isEdited(doc)) keepSoon(doc);
  else forget(doc);
  redraw();
  if (new Blob([text]).size > LARGEST)
    notify(
      APP,
      `“${doc.name}” has been saved`,
      'It is now larger than 2 MB, so this app cannot open it again.',
    );
  return true;
}

const failed = (doc, { message }) => {
  notify(APP, `“${doc.name}” was not saved`, message);
  return false;
};

/** Writes the file. Returns true when it is there. */
async function store(doc) {
  if (!doc.path || doc.readOnly) return storeAs(doc);
  const { text } = doc;
  let { mark } = doc;
  try {
    for (;;) {
      const answer = await saveFile(doc.path, writeText(text, doc), mark);
      if (!answer.changed && !answer.gone) return saved(doc, text, { mark: answer.mark });
      if (answer.gone) {
        const choice = await askUser(
          `“${doc.name}” no longer exists`,
          'It was moved, renamed or deleted since you opened it. You can save your text as a new file.',
          [
            ['', 'Cancel'],
            ['save', 'Save As…'],
          ],
        );
        return choice ? storeAs(doc, { isGone: true }) : false;
      }
      const choice = await askUser(
        `“${doc.name}” was changed by another program`,
        'If you replace it, the changes of the other program are lost. If you load it, you can restore your text with Undo.',
        [
          ['', 'Cancel'],
          ['load', 'Load'],
          ['replace', 'Replace'],
        ],
      );
      if (choice === 'load') await load(doc);
      if (choice !== 'replace') return false;
      // Only the version that the user knows about is replaced.
      ({ mark } = answer);
    }
  } catch (error) {
    return failed(doc, error);
  }
}

/** `isGone` says that there is no file any more, so its own name is as good as a new one. */
async function storeAs(doc, { isGone = false } = {}) {
  const target = await chooseTarget(
    folderFor(doc),
    withEnd(doc.path ? doc.name : t(doc.name)),
    KINDS,
  );
  setTimeout(focusText);
  if (!target) return false;
  const { folder, name, path } = target;
  if (path === doc.path && !doc.readOnly && !isGone) return store(doc);
  const other = tabOf(path);
  if (other && other.state.doc !== doc)
    return failed(doc, { message: `“${name}” is open in another tab.` });
  const { text } = doc;
  try {
    const make = () => createFile(folder, name, writeText(text, doc));
    return saved(doc, text, await replacing(target, make));
  } catch (error) {
    return failed(doc, error);
  }
}

const save = (doc) => inTurn(doc, () => store(doc));

/** Takes the text of the file again. The text from before is one step of Undo away. */
async function load(doc) {
  const { text: raw, mark, readOnly } = await openFile(doc.path);
  take(doc, readText(raw), { mark, readOnly });
}

function take(doc, { text, end, hasMark }, news) {
  Object.assign(doc, { saved: text, end, hasMark, note: '', ...news });
  put(doc, text, 0, 0);
}

async function revert(doc) {
  const choice = await askUser(
    `Go back to the saved version of “${doc.name}”?`,
    'Your changes since then will be removed. Undo restores them.',
    [
      ['', 'Cancel'],
      ['load', 'Revert'],
    ],
  );
  if (choice)
    await inTurn(doc, () => load(doc)).catch(({ message }) =>
      notify(APP, `“${doc.name}” was not opened`, message),
    );
}

function rename(doc) {
  openLayer(
    `<form class="dialog editor-rename glass thick" data-form="editor-panel" role="dialog" aria-label="Rename"><h2>Rename “${esc(doc.name)}”</h2><input name="name" value="${esc(doc.name)}" aria-label="Name" dir="auto" autocomplete="off" spellcheck="false" maxlength="200"><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Rename</button></div></form>`,
    { dim: true },
  );
  const input = $('.editor-rename input');
  input.focus();
  input.setSelectionRange(0, doc.name.replace(/(.)\.[^.]+$/, '$1').length);
}

/* ---------- Closing ---------- */

/** Asks about text that was not saved. Returns true when the document can go. */
async function mayClose(doc) {
  const [title, text] = doc.path
    ? [`Save the changes to “${doc.name}”?`, 'Your changes will be lost if you do not save them.']
    : ['Save this new document?', 'You can save it as a file, or delete it.'];
  const choice = await askUser(title, text, [
    ['drop', doc.path ? 'Do Not Save' : 'Delete'],
    ['', 'Cancel'],
    ['save', 'Save'],
  ]);
  if (choice === 'save') return (await save(doc)) && !isEdited(doc);
  if (choice !== 'drop') return false;
  doc.saved = doc.text;
  forget(doc);
  return true;
}

function holdTab({ doc }, id) {
  if (!isEdited(doc)) return false;
  pickTab(APP, id);
  mayClose(doc).then((may) => may && closeTab(APP, id));
  return true;
}

/** One question after the other, for every document that is not saved. */
function holdWindow() {
  const tab = tabStates(APP).find((one) => isEdited(one.state.doc));
  if (!tab) return false;
  openWindow(APP);
  pickTab(APP, tab.id);
  mayClose(tab.state.doc).then((may) => may && closeWindow(APP));
  return true;
}

/* ---------- Drawing ---------- */

const number = (value, name) => t(`${numberText(value)} ${name}${value === 1 ? '' : 's'}`);
const countText = ({ counts: { lines, words } }) =>
  inRow([number(lines, 'line'), number(words, 'word')]);
const endNames = { LF: '', CRLF: 'Windows line ends', CR: 'Old Mac line ends' };

function render() {
  const { doc } = state;
  const { editorWrap: wraps, editorSize: size } = prefs;
  const about = [doc.path && folderName(folderOf(doc.path)), isEdited(doc) && 'Edited'];
  const kind = [
    !system && 'Sample files, kept until the page closes',
    doc.readOnly && 'Read only',
    endNames[doc.end],
    'UTF-8',
  ];
  const text = esc(doc.text.slice(0, PREVIEW));
  return {
    className: 'editor',
    heading: `<div class="title"><b dir="auto" ${doc.path ? '' : 'data-ours'}>${esc(doc.name)}</b><small>${esc(about.filter(Boolean).join(' · '))}</small></div>`,
    page: 'text',
    tools:
      toolGroup([
        { action: 'editor:new', label: 'New', icon: 'compose' },
        { action: 'editor:open-ask', label: 'Open', icon: 'documents' },
        { action: 'editor:save', label: 'Save', icon: 'downloads' },
      ]) +
      toolGroup([{ action: 'editor:find', label: 'Find', icon: 'search', pressed: findIsOpen() }]),
    body: `${findBar()}${doc.note ? `<p class="editor-note" data-key="note">${symbol('info')}${esc(doc.note)}</p>` : ''}<div class="editor-paper ${wraps ? '' : 'unwrapped'}" data-key="paper" style="--text-size:${size}px"><textarea id="editor-text" class="editor-text" style="${esc(lookStyle(prefs.editorLook))}" aria-label="Text" wrap="${wraps ? 'soft' : 'off'}" ${isProse(doc.name) ? '' : 'spellcheck="false" '}autocomplete="off" autocapitalize="off">\n${text}</textarea></div>`,
    footer: `<div class="status editor-status"><span data-counts>${countText(doc)}</span><span>${kind.filter(Boolean).join(' · ')}</span></div>`,
    ready,
  };
}

const menus = () => {
  const { doc } = state;
  const isOpen = windows.has(APP);
  const row = (label, action, keys, { value = '', ...more } = {}) =>
    item(label, action, value, { keys, disabled: !isOpen, ...more });
  const size = prefs.editorSize;
  return {
    File:
      item('New', 'editor:new', '', { keys: '⌘N', icon: 'compose' }) +
      item('New Tab', 'tabs:new', APP, { keys: '⌘T' }) +
      item('Open…', 'editor:open-ask', '', { keys: '⌘O' }) +
      line +
      row('Save', 'editor:save', '⌘S') +
      row('Save As…', 'editor:save-as', '⇧⌘S') +
      row('Rename…', 'editor:rename', '', { disabled: !doc.path }) +
      row('Revert to Saved…', 'editor:revert', '', { disabled: !doc.path || !isEdited(doc) }) +
      // What others get is the file as it was saved.
      (isOpen && doc.path && !isEdited(doc) ? shareMenu([aboutFile(doc)]) : '') +
      line +
      row('Print…', 'editor:print', '⌘P', { icon: 'printer' }),
    Edit:
      row('Find…', 'editor:find', '⌘F') +
      row('Find and Replace…', 'editor:find-replace', '⌥⌘F') +
      item('Find Next', 'editor:next', '1', { keys: '⌘G' }) +
      item('Find Previous', 'editor:next', '-1', { keys: '⇧⌘G' }),
    beforeView: { Format: row('Fonts…', 'font:open', '', { value: APP, icon: 'letters' }) },
    View:
      item('Wrap Lines', 'editor:wrap', '', { checked: prefs.editorWrap }) +
      line +
      item('Bigger Text', 'editor:size', '1', { keys: '⌘+', disabled: size >= SIZES.most }) +
      item('Smaller Text', 'editor:size', '-1', { keys: '⌘-', disabled: size <= SIZES.least }) +
      item('Actual Size', 'editor:size', '', { keys: '⌘0', disabled: size === SIZES.normal }),
  };
};

/* ---------- Keys ---------- */

/** Habits from Windows and Linux. The menus show the keys with ⌘. */
const controlKeys = {
  KeyN: ['editor:new'],
  KeyO: ['editor:open-ask'],
  KeyS: ['editor:save', 'editor:save-as'],
  KeyF: ['editor:find'],
  KeyH: ['editor:find-replace'],
  KeyG: ['editor:next', 'editor:next'],
  KeyP: ['editor:print'],
};

function onKey(event) {
  const { target, code, ctrlKey, altKey, metaKey, shiftKey } = event;
  if (getActive() !== APP || layerIsOpen() || document.body.matches('.locked, .overview')) return;
  const inText = target.id === 'editor-text';
  if (inText && event.key === 'Tab' && !ctrlKey && !altKey && !metaKey && !shiftKey) {
    event.preventDefault();
    return document.execCommand('insertText', false, '\t');
  }
  if (!ctrlKey || altKey || metaKey) return;
  const run = (work) => (event.preventDefault(), work());
  if (inText && code === 'KeyZ') return run(() => travel(shiftKey ? 'redo' : 'undo'));
  if (inText && code === 'KeyY') return run(() => travel('redo'));
  const action = controlKeys[code]?.[shiftKey ? 1 : 0];
  if (action) run(() => event.repeat || runAction(action, shiftKey ? '-1' : '1'));
}

/** What the user types, selects and scrolls goes into the document in front. */
function listen() {
  document.addEventListener('input', ({ target }) => {
    if (target.id !== 'editor-text') return;
    const { doc } = state;
    const text = target.value;
    doc.history.add(difference(doc.text, text), { alone: isReplacing() });
    changed(doc, text);
    refreshFindSoon();
  });
  document.addEventListener('selectionchange', () => {
    const text = field();
    if (text && shown.get(text) === state.doc)
      state.doc.selection = [text.selectionStart, text.selectionEnd];
  });
  document.addEventListener(
    'scroll',
    ({ target }) => {
      if (target.id !== 'editor-text' || shown.get(target) !== state.doc) return;
      state.doc.scroll = target.scrollTop;
      scrollMarks(target);
    },
    true,
  );
  const travels = { undo: 'undo', redo: 'redo', historyUndo: 'undo', historyRedo: 'redo' };
  const instead = (event, name) => {
    if (event.target.id !== 'editor-text' || !travels[name]) return;
    event.preventDefault();
    travel(travels[name]);
  };
  // The Edit menu, and the menu of the field itself.
  document.addEventListener('edit', (event) => instead(event, event.detail));
  document.addEventListener('beforeinput', (event) => instead(event, event.inputType));
  document.addEventListener('keydown', onKey);
}

let wasOpen = false;
let wasActive = false;

function onWindows(active) {
  const isOpen = windows.has(APP);
  // A closed window has no unsaved text, and it comes back empty.
  if (wasOpen && !isOpen) state.doc = blank();
  wasOpen = isOpen;
  if (active === APP && !wasActive && !$('[data-window="editor"]').contains(document.activeElement))
    focusText();
  wasActive = active === APP;
}

export const editor = {
  render,
  menus,
  async submit(form) {
    if (!form.matches('.editor-rename')) return;
    const { doc } = state;
    const name = form.elements.name.value.trim();
    closeLayer();
    focusText();
    if (!name || name === doc.name) return;
    await inTurn(doc, async () => {
      doc.path = await renameFile(doc.path, name);
      doc.name = nameOf(doc.path);
      if (isEdited(doc)) keepSoon(doc);
    }).catch(({ message }) => notify(APP, `“${doc.name}” was not renamed`, message));
    redraw();
  },
  init() {
    useTabs(APP, {
      state,
      fresh: () => ({ doc: blank() }),
      title: ({ doc }) =>
        (doc.path ? doc.name : t(doc.name)) + (isEdited(doc) ? ` — ${t('Edited')}` : ''),
      ready: focusText,
      holds: holdTab,
    });
    guardClose(APP, holdWindow);
    // A text file has no room for fonts, so this is how the app shows all of them.
    useFontPanel(APP, {
      title: 'Applies to everything in the Text Editor. The files stay plain text.',
      ...{ least: SIZES.least, most: SIZES.most, size: SIZES.normal },
      read: () => ({ ...prefs.editorLook, size: prefs.editorSize }),
      write({ size, ...look }) {
        setPref('editorSize', size ?? SIZES.normal);
        setPref('editorLook', look);
        redraw();
        refreshFind();
      },
    });
    initEditorDialogs(focusText);
    initEditorFind({
      get field() {
        return field();
      },
      get text() {
        return state.doc.text;
      },
      get selection() {
        return state.doc.selection;
      },
      select(from, to) {
        state.doc.selection = [from, to];
        field().setSelectionRange(from, to);
      },
      put: (text, from, to) => put(state.doc, text, from, to),
      focus: () => field()?.focus(),
      redraw,
    });
    registerActions({
      'editor:new': () => {
        if (windows.has(APP)) newTab(APP);
        else openWindow(APP);
      },
      'editor:open': open,
      'editor:open-ask': openAsk,
      'editor:save': () => save(state.doc),
      'editor:save-as': () => {
        const { doc } = state;
        inTurn(doc, () => storeAs(doc));
      },
      'editor:print': () => printText(APP, state.doc.name, state.doc.text, true),
      'editor:rename': () => rename(state.doc),
      'editor:revert': () => revert(state.doc),
      'editor:wrap': () => {
        setPref('editorWrap', !prefs.editorWrap);
        redraw();
        refreshFind();
      },
      'editor:size': (step) => {
        const size = step ? prefs.editorSize + Number(step) : SIZES.normal;
        setPref('editorSize', Math.max(SIZES.least, Math.min(SIZES.most, size)));
        redraw();
      },
    });
    listen();
    beforeEnd(keepAll);
    beforeLoss(lostTexts);
    onWindowsChange(onWindows);
    restore();
    onSystem('vault', ({ opened }) => {
      if (!opened) return;
      restore();
      // What was typed while the folder was locked is kept there again.
      const docs = windows.has(APP) ? tabStates(APP).map((tab) => tab.state.doc) : [];
      for (const doc of docs)
        if (doc.path?.startsWith(`${opened}/`) && isEdited(doc)) keepSoon(doc);
    });
  },
};
