/** The sticky notes that lie on the desktop. The window with all of them is apps/stickies.js. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { patch } from '../core/patch.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { isPlain, lookStyle, readLook } from '../data/font-look.js';
import { newId } from '../data/notes.js';
import { onTop, papers, placeOf, SMALLEST, withBack, withNew } from '../data/stickies.js';
import { symbol } from '../art/icons.js';
import { addContextMenu, showContextMenu } from './context-menu.js';
import { useFontPanel } from './font-panel.js';
import { item, line, submenu } from './menu.js';
import { notify } from './notifications.js';
import { toggleDesktop } from './show-desktop.js';
import { desktopArea, openWindow } from './windows.js';

const APP = 'stickies';
const SOON = 400;
let timer = null;
/** Where the last menu was opened, for a new note from the menu of the desktop. */
let menuAt = null;

const box = () => $('#stickies');
const area = () => ({ width: innerWidth, height: innerHeight, top: desktopArea().y + 2 });
const find = (id) => prefs.stickies.find((note) => note.id === Number(id));
const sheetOf = (id) => $(`[data-id="${id}"]`, box());
const save = (notes) => setPref('stickies', notes);
const change = (id, how) =>
  save(prefs.stickies.map((note) => (note.id === Number(id) ? { ...note, ...how } : note)));

export function paperStyle({ color }) {
  const [, paper, edge] = papers[color] ?? papers.yellow;
  return `--paper:${paper};--edge:${edge}`;
}

function styleOf(note) {
  const { x, y, w, h } = placeOf(note, area());
  return `${paperStyle(note)};left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
}

function lettersOf({ look }) {
  const { size } = readLook(look);
  return esc(`${lookStyle(look)}${size ? `;font-size:${size}px` : ''}`);
}

const button = (action, id, label, icon) =>
  `<button ${on(action, id)} aria-label="${label}" title="${label}">${symbol(icon, 2)}</button>`;

/**
 * In the page the notes keep the order in which they were made. Moving an element would take the
 * caret out of it, so the one on top is only drawn above the others.
 */
function draw() {
  const { stickies } = prefs;
  patch(
    box(),
    [...stickies]
      .sort((a, b) => a.id - b.id)
      .map(
        (note) =>
          `<section class="sticky" data-key="${note.id}" data-id="${note.id}" aria-label="Sticky note" style="${styleOf(note)};z-index:${stickies.indexOf(note) + 1}"><header>${button('stickies:new', '', 'New sticky note', 'plus')}<span></span>${button('stickies:menu', note.id, 'More', 'more')}${button('stickies:delete', note.id, 'Delete', 'close')}</header><textarea style="${lettersOf(note)}" aria-label="Text" placeholder="Write something" dir="auto" maxlength="20000"></textarea><i></i></section>`,
      )
      .join(''),
  );
  for (const { id, text } of stickies) {
    const field = $('textarea', sheetOf(id));
    if (field.value !== text && document.activeElement !== field) field.value = text;
  }
}

function saveText(field) {
  clearTimeout(timer);
  timer = null;
  const { id } = field.closest('.sticky').dataset;
  if (find(id) && find(id).text !== field.value) change(id, { text: field.value });
}

/* ---------- Moving and sizes ---------- */

function press(event) {
  const sheet = event.target.closest('.sticky');
  if (!sheet || event.button !== 0 || event.target.closest('button')) return;
  const id = Number(sheet.dataset.id);
  const top = onTop(prefs.stickies, id);
  if (top !== prefs.stickies) save(top);
  const sizes = event.target.matches('.sticky > i');
  if (!sizes && !event.target.closest('header')) return;
  event.preventDefault();
  document.activeElement?.blur();
  const start = placeOf(find(id), area());
  let now = start;
  const move = ({ clientX, clientY }) => {
    const [dx, dy] = [clientX - event.clientX, clientY - event.clientY];
    const next = sizes
      ? {
          ...start,
          w: Math.max(SMALLEST[0], start.w + dx),
          h: Math.max(SMALLEST[1], start.h + dy),
        }
      : { ...start, x: start.x + dx, y: start.y + dy };
    now = placeOf(next, area());
    Object.assign(sheet.style, {
      ...{ left: `${now.x}px`, top: `${now.y}px` },
      ...{ width: `${now.w}px`, height: `${now.h}px` },
    });
  };
  const end = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    if (now !== start) change(id, now);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
}

/* ---------- What the user does ---------- */

/** Brings one to the front, out from behind the windows, and puts the caret into it. */
function show(id) {
  if (!find(id)) return;
  if (!document.body.classList.contains('desktop-shown')) toggleDesktop();
  save(onTop(prefs.stickies, Number(id)));
  const sheet = sheetOf(id);
  $('textarea', sheet).focus({ preventScroll: true });
  if (!prefs.reduceMotion) sheet.animate({ scale: [1, 1.04, 1] }, 260);
}

function add(where, text = '') {
  const { notes, note } = withNew(prefs.stickies, area(), where === 'here' ? menuAt : null);
  note.text = text;
  save(notes);
  show(note.id);
}

function remove(id) {
  const note = find(id);
  if (!note) return;
  const text = $('textarea', sheetOf(id)).value;
  save(prefs.stickies.filter((one) => one !== note));
  if (!text.trim()) return;
  let isBack = false;
  notify(APP, 'The sticky note was deleted', text.trim().split('\n')[0], {
    theirs: ['text'],
    actions: [['undo', 'Undo']],
    act(how) {
      if (how !== 'undo' || isBack) return;
      isBack = true;
      save(withBack(prefs.stickies, { ...note, text }));
    },
  });
}

/** It goes there as it is typed, so no sign in it becomes a list or a heading. */
function toNotes(id) {
  const note = find(id);
  const now = Date.now();
  setPref('notes', [
    { id: newId(prefs.notes), text: note.text, made: now, changed: now },
    ...prefs.notes,
  ]);
  save(prefs.stickies.filter((one) => one !== note));
  notify(APP, 'The sticky note is in Notes now', note.text.trim().split('\n')[0], {
    theirs: ['text'],
    act: () => openWindow('notes'),
  });
}

export function stickyMenu(id) {
  const note = find(id);
  if (!note) return null;
  const color = ([name, [label]]) =>
    item(label, 'stickies:color', JSON.stringify([note.id, name]), {
      checked: note.color === name,
    });
  return (
    submenu('Color', Object.entries(papers).map(color).join('')) +
    item('Fonts…', 'font:open', `${APP} ${note.id}`, { icon: 'letters' }) +
    item('Move to Notes', 'stickies:to-notes', note.id, { disabled: !note.text.trim() }) +
    item('All Sticky Notes', 'window:open', APP) +
    line +
    item('Delete', 'stickies:delete', note.id, { icon: 'trash' })
  );
}

export function initStickies() {
  useFontPanel(APP, {
    title: 'For this whole sticky note',
    ...{ least: 10, most: 48, size: 14 },
    read: (id) => find(id) && (find(id).look ?? {}),
    write: (look, id) => change(id, { look: isPlain(look) ? undefined : look }),
  });
  registerActions({
    'stickies:new': (where) => add(where),
    'stickies:new-with': (text) => add('', text),
    'stickies:show': show,
    'stickies:delete': remove,
    'stickies:to-notes': toNotes,
    'stickies:color'(value) {
      const [id, color] = JSON.parse(value);
      change(id, { color });
    },
    'stickies:menu'(id, element) {
      const { left, bottom } = element.getBoundingClientRect();
      showContextMenu(left, bottom + 4, stickyMenu(id));
    },
  });
  addContextMenu('.sticky', ({ dataset }) => stickyMenu(dataset.id));
  document.addEventListener(
    'contextmenu',
    ({ clientX, clientY }) => (menuAt = [clientX, clientY]),
    true,
  );
  box().addEventListener('pointerdown', press);
  box().addEventListener('input', ({ target }) => {
    clearTimeout(timer);
    timer = setTimeout(saveText, SOON, target);
  });
  box().addEventListener('focusout', ({ target }) => {
    if (target.matches('textarea')) saveText(target);
  });
  addEventListener('pagehide', () => {
    const field = document.activeElement;
    if (timer && field?.matches('.sticky textarea')) saveText(field);
  });
  addEventListener('resize', draw);
  onPrefChange((key) => key === 'stickies' && draw());
  draw();
}
