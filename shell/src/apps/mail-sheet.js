/**
 * The sheet that a letter is written on, with bold words, colors, lists, links and pictures. It is
 * one element that Mail keeps: drawing the window again never touches it, so the caret and Undo stay.
 */
import { $, esc, on } from '../core/dom.js';
import { system } from '../core/system.js';
import { formatsOf } from '../core/write-format.js';
import { cleanPage, isRich, pageOfText, textOfPage } from '../data/letter-text.js';
import { goodLink } from '../data/mail.js';
import { signed } from '../data/mail-rules.js';
import { fileOf, packed, readPicture } from '../data/picture-files.js';
import { symbol } from '../art/icons.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';

/** A picture is made as large as a letter shows it, and not larger. */
const WIDEST = 1200;
/** Drawings stay sharp as PNG, but a photo would be far too large. */
const LARGEST_PNG = 300_000;
/** All pictures of a letter together. Larger ones are attached as files. */
const MOST_LETTERS = 3_000_000;
/** What was copied out of a letter, for another place in it. */
const OWN = 'application/x-universal-letter';
/** They can be read on white paper and in a dark window. */
const COLORS = {
  ...{ '#e5352b': 'Red', '#d9730d': 'Orange', '#a9713a': 'Brown', '#2e9e4f': 'Green' },
  ...{ '#1792b8': 'Teal', '#3478f6': 'Blue', '#a259d9': 'Purple', '#8a8a8f': 'Gray' },
};
const NO_COLOR = 'rgb(1, 2, 3)';
const MARKERS = {
  ...{ '#fff3a3': 'Yellow', '#c9f2c7': 'Green', '#c7e6ff': 'Blue', '#ffd0dc': 'Pink' },
};
const SIZES = { small: 'Small', medium: 'Normal', large: 'Large', 'xx-large': 'Very Large' };
const SIDES = {
  ...{ start: 'At the Start', center: 'In the Middle', end: 'At the End' },
  justify: 'Even Edges',
};

const sheet = document.createElement('div');
sheet.className = 'letter-text';
sheet.dataset.extra = 'sheet';
for (const [name, value] of Object.entries({
  role: 'textbox',
  'aria-multiline': 'true',
  'aria-label': 'Text',
  dir: 'auto',
}))
  sheet.setAttribute(name, value);

const formats = formatsOf(sheet, { without: ['check'] });

/** The letter on the sheet, and its text as it was read or shown last. */
let shown = { id: null, html: '', text: '' };
let save = () => {};
/** Where the caret was, for a button or a menu that took the focus. */
let caret = null;
/** Whether something is pulled that already stands on the sheet. */
let isOwnDrag = false;

/** This document runs no scripts and loads nothing. It is only read. */
const bodyOf = (html) => new DOMParser().parseFromString(html, 'text/html').body;
const canonical = (text) => cleanPage(bodyOf(pageOfText(text)));

/** The page of a draft that another program may have written, or undefined when it is only text. */
export function pageOfDraft(html, pictures) {
  const page = cleanPage(bodyOf(html), { outside: true, pictures });
  return isRich(page) ? page : undefined;
}

/**
 * What another person wrote, below `opening`, with its bold words, lists, links and pictures, or
 * undefined when it is only text or too long. Its colors stay out: they were chosen for its own
 * paper, and here they could hide words.
 */
export function pageWithOriginal(opening, html, pictures, { isAnswer }) {
  const page = cleanPage(bodyOf(html), { outside: true, pictures, colors: false });
  if (!isRich(page) || page.length > MOST_LETTERS) return undefined;
  const original = isAnswer ? cleanPage(bodyOf(`<blockquote>${page}</blockquote>`)) : page;
  return pageOfText(opening.replace(/\n$/, '')) + original;
}

/** A draft with the signature `now` in the place of the one of `before`. */
export function withSignature(draft, now, before) {
  const text = signed(draft.text, now, before);
  if (!draft.html) return { ...draft, text };
  const part = (signature) => {
    const block = signed('', signature);
    return block && canonical(block.replace(/^\n/, ''));
  };
  const [old, next] = [part(before), part(now)];
  const has = old && draft.html.includes(old);
  // An answer begins with two empty lines, and what the other person wrote comes after them.
  const first = draft.html.startsWith(pageOfText('\n')) ? next + draft.html : draft.html + next;
  const html = has ? draft.html.replace(old, () => next) : first;
  return { ...draft, text, html };
}

/** Puts the sheet into its place in the window, with this letter on it. */
export function showSheet(holder, { id, draft, busy }, style) {
  if (!holder) return;
  if (sheet.parentNode !== holder) holder.append(sheet);
  const mode = busy ? 'false' : 'true';
  if (sheet.contentEditable !== mode) sheet.contentEditable = mode;
  sheet.style.cssText = style;
  const { html = '', text } = draft;
  if (shown.id === id && shown.html === html && shown.text === text) return;
  shown = { id, html, text };
  sheet.innerHTML = html ? cleanPage(bodyOf(html)) : pageOfText(text);
  caret = null;
}

/**
 * The browser can give letters a color and a size, but cannot take them away again. So they get ones
 * that nobody can choose, and those are taken out here.
 */
function settle() {
  for (const { style } of sheet.querySelectorAll('[style]')) {
    if (style.color === NO_COLOR) style.color = '';
    if (style.backgroundColor === 'transparent') style.backgroundColor = '';
    if (style.fontSize === 'medium') style.fontSize = '';
  }
}

function changed() {
  settle();
  const html = cleanPage(sheet);
  shown = { ...shown, html: isRich(html) ? html : '', text: textOfPage(sheet) };
  save(shown.id, shown.html || undefined, shown.text);
}

/* ---------- The caret ---------- */

export function focusSheet(atStart = false) {
  const last = caret;
  const isThere = document.activeElement === sheet;
  sheet.focus({ preventScroll: true });
  const range = getSelection();
  if (atStart || (!last && !isThere)) range.collapse(sheet.firstChild ?? sheet, 0);
  else if (last && !isThere) {
    range.removeAllRanges();
    range.addRange(last);
  }
}

export function insertText(text) {
  if (sheet.contentEditable !== 'true') return;
  focusSheet();
  document.execCommand('insertText', false, text);
}

/* ---------- Formats ---------- */

const styled = (command, value) => {
  document.execCommand('styleWithCSS', false, true);
  document.execCommand(command, false, value);
};
const quoteAt = () => formats.elementAt()?.closest('blockquote');

const more = {
  quote() {
    if (quoteAt()) return document.execCommand('outdent');
    document.execCommand('formatBlock', false, 'blockquote');
  },
  color: (color) => styled('foreColor', color || NO_COLOR),
  marker: (color) => styled('hiliteColor', color || 'transparent'),
  size: (size) => styled('fontSize', { small: 2, medium: 3, large: 5, 'xx-large': 6 }[size]),
  side: (side) => {
    const { selected } = linesNow();
    for (const one of selected) one.style.textAlign = side === 'start' ? '' : side;
  },
  clear() {
    document.execCommand('removeFormat');
    document.execCommand('unlink');
    if (quoteAt()) document.execCommand('outdent');
    formats.set('body');
    for (const one of linesNow().selected) one.removeAttribute('style');
  },
};

/** The lines that are chosen, or the one with the caret. */
function linesNow() {
  const range = getSelection();
  if (!range.rangeCount || !sheet.contains(range.anchorNode)) return { selected: [] };
  const all = [...sheet.querySelectorAll('div, li, h2, h3')];
  const selected = all.filter(
    (one) => range.containsNode(one, true) && !one.querySelector('div, li, h2, h3'),
  );
  return { selected };
}

/** `style` is the name of a format, with its value after a colon where it has one. */
export function format(choice) {
  if (sheet.contentEditable !== 'true') return;
  const [style, value = ''] = choice.split(':');
  focusSheet();
  if (more[style]) more[style](value);
  else formats.set(style);
  changed();
  showNow();
}

const nowOf = () => ({ ...formats.now(), quote: Boolean(quoteAt()) });

const BAR = [
  ['bold', 'Bold', symbol('boldText', 2)],
  ['italic', 'Italic', symbol('italicText', 2)],
  ['underline', 'Underline', '<u translate="no">U</u>'],
  ['strike', 'Strikethrough', '<s translate="no">S</s>'],
  null,
  ['bullet', 'Bulleted List', symbol('list', 2)],
  ['number', 'Numbered List', '<b translate="no">1.</b>'],
  ['quote', 'Quote', '<b translate="no">”</b>'],
];

export function formatBar(busy) {
  const now = nowOf();
  const button = ([style, name, face]) =>
    `<button type="button" ${on('mail:write', style)} data-format="${style}" aria-pressed="${Boolean(now[style])}" aria-label="${name}" title="${name}" ${busy ? 'disabled' : ''}>${face}</button>`;
  const menu = (action, name, icon) =>
    `<button type="button" ${on(action)} aria-haspopup="menu" aria-label="${name}" title="${name}" ${busy ? 'disabled' : ''}>${symbol(icon, 2)}</button>`;
  return `<div class="compose-bar" role="toolbar" aria-label="Format">${BAR.map((one) => (one ? button(one) : '<hr>')).join('')}<hr>${menu('mail:colors', 'Text Color', 'dropper')}${menu('mail:styles', 'Text Style', 'letters')}<hr>${menu('mail:link-ask', 'Add a Link', 'link')}${menu('mail:picture', 'Add a Picture', 'pictures')}</div>`;
}

/** The buttons follow the caret without a drawing of the whole window. */
function showNow() {
  const now = nowOf();
  for (const button of document.querySelectorAll('.compose-bar [data-format]')) {
    const pressed = String(Boolean(now[button.dataset.format]));
    if (button.getAttribute('aria-pressed') !== pressed)
      button.setAttribute('aria-pressed', pressed);
  }
}

const choices = (style, list) =>
  Object.entries(list)
    .map(([value, name]) => item(name, 'mail:write', `${style}:${value}`))
    .join('');
const swatches = (style, list, none) =>
  `<div class="menu-colors" role="group">${[['', none], ...Object.entries(list)]
    .map(
      ([color, name]) =>
        `<button role="menuitem" ${on('mail:write', `${style}:${color}`)} aria-label="${name}" title="${name}" ${color ? `style="--color:${color}"` : 'class="none"'}></button>`,
    )
    .join('')}</div>`;

export const colorMenu = () =>
  `<h4>Text Color</h4>${swatches('color', COLORS, 'Usual')}<h4>Highlight</h4>${swatches('marker', MARKERS, 'No Highlight')}`;

export function styleMenu() {
  const now = nowOf();
  const one = (style, name, keys) =>
    item(name, 'mail:write', style, { keys, checked: Boolean(now[style]) });
  return (
    one('head', 'Heading') +
    one('subhead', 'Subheading') +
    one('body', 'Body') +
    line +
    choices('size', SIZES) +
    line +
    choices('side', SIDES) +
    line +
    item('Move Right', 'mail:write', 'indent') +
    item('Move Left', 'mail:write', 'outdent') +
    line +
    item('Remove Format', 'mail:write', 'clear', { icon: 'erase' })
  );
}

/* ---------- Links ---------- */

export function askLink() {
  const link = formats.elementAt()?.closest('a');
  if (link) caret = getSelection().getRangeAt(0);
  const words = link ? link.textContent : (caret?.toString() ?? '');
  const address = link?.getAttribute('href') ?? (goodLink(words.trim()) ? words.trim() : '');
  openLayer(
    `<form class="dialog mail-dialog glass thick" data-form="mail-link" role="dialog" aria-label="Link"><h2>Link</h2><label>Text<input name="words" dir="auto" value="${esc(words)}" maxlength="500" autocomplete="off"></label><label>Address<input name="address" dir="ltr" value="${esc(address)}" placeholder="https://" maxlength="2000" autocomplete="off" spellcheck="false" required></label><p class="problem" role="alert"></p><div>${link ? `<button type="button" ${on('mail:unlink')}>Remove Link</button>` : ''}<button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Save</button></div></form>`,
    { dim: true },
  );
  $('[data-form="mail-link"] [name="address"]').focus();
}

/** What somebody types as an address: a page also without "https://", or an address for mail. */
export function linkFrom(typed) {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  if (/^[^@/]+@[^@/]+\.[^@/]+$/.test(text)) return goodLink(`mailto:${text}`);
  if (/^[a-z][a-z0-9+.-]*:(?!\d+(\/|$))/i.test(text)) return goodLink(text);
  return text.includes('.') ? goodLink(`https://${text}`) : null;
}

/** Chooses the whole link with the caret, so that it is changed as one. */
function chooseLink() {
  const link = formats.elementAt()?.closest('a');
  if (link) getSelection().selectAllChildren(link);
  return link;
}

function saveLink(form) {
  const { words, address } = form.elements;
  const link = linkFrom(address.value);
  if (!link) {
    $('.problem', form).textContent = 'This is no address of a page or for mail.';
    return;
  }
  closeLayer();
  focusSheet();
  if (chooseLink()) document.execCommand('unlink');
  const text = words.value.trim() || address.value.trim();
  document.execCommand('insertHTML', false, `<a href="${esc(link)}">${esc(text)}</a>`);
  changed();
}

export function removeLink() {
  closeLayer();
  focusSheet();
  if (chooseLink()) document.execCommand('unlink');
  changed();
}

/* ---------- Pictures ---------- */

async function dataOf(picture) {
  const image =
    typeof picture === 'string' ? await readPicture(picture) : await createImageBitmap(picture);
  const scale = Math.min(1, WIDEST / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  let file = await fileOf(canvas, 'png');
  if (file.size > LARGEST_PNG) file = await fileOf(canvas, 'jpg', 0.85);
  return `data:${file.type};base64,${await packed(file)}`;
}

/** Puts a picture where the caret is. `picture` is a file, or the path of one. */
export async function addPicture(picture) {
  const { id } = shown;
  if (!system && typeof picture === 'string') return;
  try {
    const data = await dataOf(picture);
    // A large picture takes a moment, and another letter can be open by then.
    if (shown.id !== id || sheet.contentEditable !== 'true') return;
    if (shown.html.length + data.length > MOST_LETTERS)
      throw new Error('The pictures in this message are too large. Attach this one as a file.');
    const name = typeof picture === 'string' ? picture.split('/').at(-1) : (picture.name ?? '');
    focusSheet();
    document.execCommand('insertHTML', false, `<img src="${data}" alt="${esc(name)}">`);
    changed();
  } catch ({ message }) {
    notify('mail', 'The picture was not added', message);
  }
}

/* ---------- Copying and pasting ---------- */

function paste(data) {
  const own = data.getData(OWN);
  const html = own || data.getData('text/html');
  const text = data.getData('text/plain');
  const picture = [...data.files].find(({ type }) => type.startsWith('image/'));
  if (html && (own || text.trim())) {
    const page = own
      ? cleanPage(bodyOf(own))
      : cleanPage(bodyOf(html), { outside: true, colors: false });
    // One line goes into the line with the caret.
    const [, words] = /^<div dir="auto">((?:(?!<\/?div).)*)<\/div>$/s.exec(page) ?? [];
    if (shown.html.length + page.length <= MOST_LETTERS)
      return document.execCommand('insertHTML', false, words ?? page);
  }
  if (text) document.execCommand('insertText', false, text);
  else if (picture) addPicture(picture);
}

export function startSheet(onSave) {
  save = onSave;
  document.execCommand('defaultParagraphSeparator', false, 'div');
  sheet.addEventListener('beforeinput', (event) => {
    if (event.inputType === 'insertText' && event.data === ' ' && formats.startsList(event))
      changed();
  });
  sheet.addEventListener('input', changed);
  sheet.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return;
    // Outside a list, Tab leads out of the text as in every form.
    if (!formats.listAt()) return;
    event.preventDefault();
    event.stopPropagation();
    format(event.shiftKey ? 'outdent' : 'indent');
  });
  for (const name of ['copy', 'cut'])
    sheet.addEventListener(name, (event) => {
      const range = getSelection();
      if (range.isCollapsed) return;
      event.preventDefault();
      const part = document.createElement('div');
      part.append(range.getRangeAt(0).cloneContents());
      const html = cleanPage(part);
      event.clipboardData.setData('text/plain', textOfPage(part));
      event.clipboardData.setData('text/html', html);
      event.clipboardData.setData(OWN, html);
      if (name === 'cut') document.execCommand('delete');
    });
  sheet.addEventListener('paste', (event) => {
    event.preventDefault();
    paste(event.clipboardData);
  });
  sheet.addEventListener('dragstart', () => (isOwnDrag = true));
  sheet.addEventListener('dragend', () => (isOwnDrag = false));
  sheet.addEventListener('drop', (event) => {
    // Files are attached by drop-apps.js, and words that only change their place move by themselves.
    if (isOwnDrag || event.dataTransfer.files.length) return;
    event.preventDefault();
    const at = document.caretRangeFromPoint(event.clientX, event.clientY);
    if (at) caret = at;
    sheet.blur();
    focusSheet();
    paste(event.dataTransfer);
  });
  // The words stay chosen while a button above them is pressed.
  document.addEventListener('mousedown', (event) => {
    if (event.target.closest('.compose-bar')) event.preventDefault();
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'mail-link') saveLink(target);
  });
  document.addEventListener('selectionchange', () => {
    const range = getSelection();
    if (!range.rangeCount || !sheet.contains(range.anchorNode)) return;
    caret = range.getRangeAt(0);
    showNow();
  });
}
