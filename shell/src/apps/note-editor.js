/**
 * The sheet of a note that is written on. It is one element that Notes keeps: drawing the window
 * again never touches it, so the caret and Undo stay.
 */
import { runAction } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { plainLines, readPage, textOf, toHtml } from '../core/note-text.js';
import { call, system } from '../core/system.js';
import { lookStyle, readLook } from '../data/font-look.js';
import { fileOf, packed, readPicture } from '../data/picture-files.js';
import { fileUrl } from '../data/home-files.js';
import { notify } from '../shell/notifications.js';

const FOLDER = '.local/share/universal-os/notes';
/** A picture in a note is made as large as a wide screen shows it, and not larger. */
const WIDEST = 1600;
/** How large the letters are when nobody has chosen a size. */
export const NOTE_SIZE = 15;
const SOON = 300;
/** What was copied out of a note, for another note. */
const OWN = 'application/x-universal-note';

const sheet = document.createElement('div');
sheet.id = 'note-text';
sheet.className = 'note-text';
sheet.dataset.extra = 'sheet';
for (const [name, value] of Object.entries({
  role: 'textbox',
  'aria-multiline': 'true',
  'aria-label': 'Note',
  dir: 'auto',
}))
  sheet.setAttribute(name, value);

/** The note on the sheet, and its text as it was read or written last. */
let shown = { id: null, text: '' };
let timer = null;
/** Counts the drawings, because saving draws the window again. */
let drawing = 0;
let save = () => {};
/** Puts a picture into a note that is not on the sheet any more. */
let addLate = () => {};
/** Where the caret was, for a button or a menu that took the focus. */
let caret = null;

/* ---------- Pictures ---------- */

export const pictureUrl = (name) => fileUrl(`${FOLDER}/${name}`);

/** Keeps a picture for notes and answers with its name. `picture` is a file, or the path of one. */
export async function keepPicture(picture) {
  const image =
    typeof picture === 'string' ? await readPicture(picture) : await createImageBitmap(picture);
  const scale = Math.min(1, WIDEST / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return call('notes.keep', await packed(await fileOf(canvas, 'webp', 0.88)));
}

/** Puts a picture where the caret is. `picture` is a file, or the path of one. */
export async function addPicture(picture) {
  const { id } = shown;
  if (!system) return notify('notes', 'Not in this demo', 'Pictures are kept on the computer.');
  try {
    const name = await keepPicture(picture);
    // A large picture takes a moment, and another note can be open by then.
    if (shown.id !== id) return addLate(id, name);
    focusSheet();
    const html = toHtml({ text: `![](${name})`, format: 1 }, pictureUrl);
    // The next words go below it. In a list, that would be one more thing to tick off.
    document.execCommand(
      'insertHTML',
      false,
      listAt() ? html.slice(5, -6) : `${html}<div><br></div>`,
    );
    changed();
  } catch ({ message }) {
    notify('notes', 'The picture was not added', message);
  }
}

/* ---------- Showing and saving ---------- */

/** Everything on the sheet grows with the size of its text. */
const styleOf = ({ look }) =>
  `${lookStyle(look)};--note-scale:${(readLook(look).size ?? NOTE_SIZE) / NOTE_SIZE}`;

/** How a note looks without the sheet, for the picture of a tab. */
export const stillNote = (note) =>
  `<div class="note-text" dir="auto" style="${esc(styleOf(note))}">${toHtml(note, pictureUrl)}</div>`;

/** Puts the sheet into its place in the window, with this note on it. */
export function showNote(holder, note, locked) {
  const mine = ++drawing;
  if (sheet.parentNode !== holder) {
    // A sheet that moves loses the focus, and that would save in the middle of the move. What was saved
    // is drawn by then, and `note` is older than it.
    saveNow();
    if (mine !== drawing) return;
    holder.append(sheet);
  }
  const mode = locked ? 'false' : 'true';
  if (sheet.contentEditable !== mode) sheet.contentEditable = mode;
  sheet.style.cssText = styleOf(note);
  if (shown.id === note.id && shown.text === note.text) return;
  const isOther = shown.id !== note.id;
  shown = { id: note.id, text: note.text };
  sheet.innerHTML = toHtml(note, pictureUrl);
  caret = null;
  if (isOther) sheet.closest('.body')?.scrollTo(0, 0);
}

/** Nothing of a locked note stays on the sheet when it closes. */
export function clearSheet() {
  clearTimeout(timer);
  timer = caret = null;
  shown = { id: null, text: '' };
  sheet.replaceChildren();
}

/** The old note must not be written into another one, so this comes before every change. */
export function saveNow() {
  clearTimeout(timer);
  if (timer === null) return;
  timer = null;
  const text = textOf(readPage(sheet));
  if (text === shown.text) return;
  shown.text = text;
  save(shown.id, text);
}

function changed() {
  clearTimeout(timer);
  timer = setTimeout(saveNow, SOON);
}

/* ---------- Writing ---------- */

export function focusSheet(atEnd = false) {
  // The browser puts the caret at the start when the focus comes back.
  const last = document.activeElement === sheet && !atEnd ? null : caret;
  const isFirst = atEnd || !caret;
  sheet.focus({ preventScroll: !atEnd });
  const range = getSelection();
  if (isFirst) {
    let end = sheet;
    while (end.lastChild && !/^(BR|IMG)$/.test(end.lastChild.nodeName)) end = end.lastChild;
    range.collapse(end, end.data?.length ?? end.childNodes.length);
  } else if (last) {
    range.removeAllRanges();
    range.addRange(last);
  }
}

const elementAt = () => {
  const node = getSelection().anchorNode;
  return node && sheet.contains(node) ? (node.nodeType === 1 ? node : node.parentElement) : null;
};
const lineAt = () => elementAt()?.closest('li, h2, h3, div');
const listAt = () => elementAt()?.closest('ul, ol');

const listKind = (list) =>
  !list ? null : list.nodeName === 'OL' ? 'number' : list.matches('.checks') ? 'check' : 'bullet';

function setList(kind) {
  const now = listKind(listAt());
  const run = (command) => document.execCommand(command);
  if (now === kind) return run(now === 'number' ? 'insertOrderedList' : 'insertUnorderedList');
  if (/^H/.test(lineAt()?.nodeName)) document.execCommand('formatBlock', false, 'div');
  if (kind === 'number') return run('insertOrderedList');
  if (!now || now === 'number') run('insertUnorderedList');
  listAt()?.classList.toggle('checks', kind === 'check');
}

function setBlock(tag) {
  const kind = listKind(listAt());
  if (kind) setList(kind);
  document.execCommand('formatBlock', false, tag);
}

const styles = {
  bold: () => document.execCommand('bold'),
  italic: () => document.execCommand('italic'),
  underline: () => document.execCommand('underline'),
  strike: () => document.execCommand('strikeThrough'),
  head: () => setBlock('h2'),
  subhead: () => setBlock('h3'),
  body: () => setBlock('div'),
  bullet: () => setList('bullet'),
  number: () => setList('number'),
  check: () => setList('check'),
  indent: () => listAt() && document.execCommand('indent'),
  outdent: () => listAt()?.parentElement.closest('ul, ol') && document.execCommand('outdent'),
};

export function format(style) {
  if (sheet.contentEditable !== 'true') return;
  focusSheet();
  document.execCommand('styleWithCSS', false, false);
  styles[style]?.();
  changed();
}

/** What is chosen where the caret is, for the menu. */
export function formatNow() {
  const line = lineAt();
  if (!line) return {};
  const on = (command) => document.queryCommandState(command);
  return {
    ...{ bold: on('bold'), italic: on('italic') },
    ...{ underline: on('underline'), strike: on('strikeThrough') },
    [listKind(listAt()) ?? { H2: 'head', H3: 'subhead' }[line.nodeName] ?? 'body']: true,
  };
}

/** "- " and "1. " at the start of a line begin a list, as in other programs. */
const STARTS = [
  [/^[-*•]$/, 'bullet'],
  [/^1[.)]$/, 'number'],
  [/^(- ?)?\[ ?\]$/, 'check'],
  [/^##$/, 'head'],
  [/^###$/, 'subhead'],
];

function startsList(event) {
  const line = lineAt();
  const range = getSelection();
  if (!line || line.nodeName === 'LI' || !range.isCollapsed) return;
  const before = document.createRange();
  before.setStart(line === sheet ? range.anchorNode : line, 0);
  before.setEnd(range.anchorNode, range.anchorOffset);
  const style = STARTS.find(([start]) => start.test(before.toString()))?.[1];
  if (!style) return;
  event.preventDefault();
  range.removeAllRanges();
  range.addRange(before);
  document.execCommand('delete');
  format(style);
}

/** The box of a line is left of its words, or right of them where people write that way. */
function boxAt({ target, clientX }) {
  const item = target.closest('.checks > li');
  if (!item) return null;
  const { left, right } = item.getBoundingClientRect();
  const isRight = getComputedStyle(item).direction === 'rtl';
  return (isRight ? clientX > right : clientX < left) ? item : null;
}

export function startSheet(onSave, onLate) {
  save = onSave;
  addLate = onLate;
  document.execCommand('defaultParagraphSeparator', false, 'div');
  sheet.addEventListener('beforeinput', (event) => {
    if (event.inputType === 'insertText' && event.data === ' ') startsList(event);
  });
  sheet.addEventListener('input', (event) => {
    const item = elementAt()?.closest('li.done');
    // A new line after a finished one is not finished.
    if (event.inputType === 'insertParagraph' && item && !item.textContent)
      item.removeAttribute('class');
    changed();
  });
  sheet.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return;
    // Outside a list, Shift and Tab still lead out of the text.
    if (!listAt() && event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (!listAt()) return document.execCommand('insertText', false, '\t');
    format(event.shiftKey ? 'outdent' : 'indent');
  });
  sheet.addEventListener('mousedown', (event) => {
    if (event.button === 0 && boxAt(event)) event.preventDefault();
  });
  sheet.addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (link) {
      event.preventDefault();
      if (getSelection().isCollapsed) runAction('mail:go', link.getAttribute('href'));
      return;
    }
    const item = sheet.contentEditable === 'true' && boxAt(event);
    if (!item) return;
    item.classList.toggle('done');
    if (!item.classList.length) item.removeAttribute('class');
    changed();
  });
  for (const name of ['copy', 'cut'])
    sheet.addEventListener(name, (event) => {
      const range = getSelection();
      if (range.isCollapsed) return;
      event.preventDefault();
      const part = document.createElement('div');
      part.append(range.getRangeAt(0).cloneContents());
      const note = { text: textOf(readPage(part)), format: 1 };
      event.clipboardData.setData('text/plain', plainLines(note).join('\n'));
      event.clipboardData.setData('text/html', part.innerHTML);
      event.clipboardData.setData(OWN, note.text);
      if (name === 'cut') document.execCommand('delete');
    });
  sheet.addEventListener('paste', (event) => {
    event.preventDefault();
    // From another note lists and pictures come along. Everything else comes as plain text.
    const own = event.clipboardData.getData(OWN);
    if (own) {
      const html = toHtml({ text: own, format: 1 }, pictureUrl);
      const isPart = !own.includes('\n') && html.startsWith('<div>');
      return document.execCommand('insertHTML', false, isPart ? html.slice(5, -6) : html);
    }
    const picture = [...event.clipboardData.files].find(({ type }) => type.startsWith('image/'));
    const text = event.clipboardData.getData('text/plain');
    if (text) document.execCommand('insertText', false, text);
    else if (picture) addPicture(picture);
  });
  document.addEventListener('selectionchange', () => {
    const range = getSelection();
    if (range.rangeCount && sheet.contains(range.anchorNode)) caret = range.getRangeAt(0);
  });
  sheet.addEventListener('blur', saveNow);
  addEventListener('pagehide', saveNow);
}
