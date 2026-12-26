/**
 * Emoji, faces, symbols and what was copied, in one panel: Windows key and "." or V, or the emoji
 * key of a Mac. A click puts it into the app in front.
 */
import { registerActions } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { along } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import {
  clearCopies,
  copies,
  initClipboard,
  onClipboard,
  pinCopy,
  removeCopy,
} from '../data/clipboard.js';
import { groups } from '../data/emoji.js';
import { faceGroups, symbolGroups } from '../data/symbols.js';
import { symbol } from '../art/icons.js';
import { follow } from './follow.js';
import { item } from './menu.js';
import { notify } from './notifications.js';
import { closeLayer, closePopovers, layerIsOpen, openLayer } from './overlays.js';
import { hasPlace, notePlace, pasteCopy, pastePlain, writeText } from './writer.js';

const TONES = ['', '\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
const RECENT = 27;
const tabs = { emoji: 'Emoji', faces: 'Faces', symbols: 'Symbols', copies: 'Clipboard' };

let tab = 'emoji';
let list = [];
let problem = '';
let chosen = 0;

/* ---------- Finding ---------- */

const read = {
  emoji: (row) => {
    const [sign, ...words] = row.split('|');
    const hasTones = sign.endsWith('*');
    return { sign: hasTones ? sign.slice(0, -1) : sign, hasTones, words: words.join(' ') };
  },
  symbols: (row) => {
    const at = row.indexOf(' ', 1);
    return { sign: row.slice(0, at), words: row.slice(at + 1) };
  },
  faces: (row) => {
    const [sign, words] = row.split('|');
    return { sign, words };
  },
};
const sources = { emoji: groups, faces: faceGroups, symbols: symbolGroups };
const known = {};

/** The groups of a tab, read when it is shown for the first time. */
export const groupsOf = (kind) =>
  (known[kind] ??= sources[kind].map(([name, rows]) => ({
    name,
    signs: rows.split('\n').map(read[kind]),
  })));

/** What fits all the words. A name that begins with them comes first. */
export function findSigns(kind, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = groupsOf(kind).flatMap(({ signs }) => signs);
  const fits = ({ sign, words: known }) => {
    const text = ` ${known.toLowerCase()}`;
    return sign === query.trim() || words.every((word) => text.includes(` ${word}`));
  };
  const rank = ({ words: known }) => Number(!known.toLowerCase().startsWith(words[0]));
  return all.filter(fits).sort((a, b) => rank(a) - rank(b));
}

/** The colour of the skin comes after the first sign of an emoji. */
export function withTone({ sign, hasTones }, tone) {
  if (!hasTones || !TONES[tone]) return sign;
  const [first, ...rest] = sign;
  return first + TONES[tone] + rest.join('').replace(/^\uFE0F/, '');
}

const recentOf = (kind) => prefs.recentSigns[kind] ?? [];
function remember(sign) {
  if (tab === 'copies') return;
  const next = [sign, ...recentOf(tab).filter((one) => one !== sign)].slice(0, RECENT);
  setPref('recentSigns', { ...prefs.recentSigns, [tab]: next });
}

/* ---------- Drawing ---------- */

const button = (one) => {
  const sign = withTone(one, prefs.skinTone);
  const name = one.words.split(' ').slice(0, 5).join(' ');
  return `<button ${on('insert:sign', esc(sign))} title="${esc(name)}">${esc(sign)}</button>`;
};
const block = (name, signs) =>
  signs.length
    ? `<h3>${name}</h3><div class="signs ${tab}">${signs.map(button).join('')}</div>`
    : '';

const drawSigns = (query) => {
  if (query) {
    const found = findSigns(tab, query);
    return found.length
      ? block(`${found.length} found`, found.slice(0, 200))
      : '<p class="empty">Nothing matches your search</p>';
  }
  const recent = recentOf(tab).map((sign) => ({ sign, words: '' }));
  return (
    block('Used Lately', recent) +
    groupsOf(tab)
      .map(({ name, signs }) => block(esc(name), signs))
      .join('')
  );
};

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function copyRow(one, index) {
  const isColour = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(one.text.trim());
  const body =
    one.kind === 'picture'
      ? `<img src="file://${esc(one.path)}" alt="Picture" draggable="false">`
      : one.kind === 'files'
        ? `<p>${symbol('documents', 1.8)}${esc(one.names.slice(0, 3).join(', '))}</p><small>${plural(one.names.length, 'file')}</small>`
        : `<p dir="auto">${isColour ? `<i style="background:${one.text.trim()}"></i>` : ''}${esc(one.text)}</p>${one.length > 200 ? `<small>${plural(one.length, 'letter')}</small>` : ''}`;
  const more = one.styled
    ? `<button ${on('insert:plain', one.id)} title="Paste as plain text" aria-label="Paste as plain text">T</button>`
    : '';
  return `<div class="copy ${index === chosen ? 'selected' : ''}" data-copy="${one.id}"><button class="use" ${on('insert:copy', one.id)}>${body}</button><span>${more}<button ${on('insert:pin', one.id)} aria-pressed="${Boolean(one.pinned)}" title="${one.pinned ? 'Unpin' : 'Pin'}" aria-label="${one.pinned ? 'Unpin' : 'Pin'}">${symbol('pin', 1.8)}</button><button ${on('insert:remove', one.id)} title="Remove" aria-label="Remove">${symbol('close', 2)}</button></span></div>`;
}

const shownCopies = (query) =>
  list
    .filter((one) => `${one.text} ${one.names.join(' ')}`.toLowerCase().includes(query))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));

function drawCopies(query) {
  const shown = shownCopies(query);
  chosen = Math.max(0, Math.min(chosen, shown.length - 1));
  if (shown.length) return shown.map(copyRow).join('');
  if (problem) return `<p class="empty">${esc(problem)}</p>`;
  if (query) return '<p class="empty">No copied item matches your search</p>';
  return prefs.clipboardHistory
    ? '<p class="empty">Copied items appear here.<br>Passwords from password managers are left out.</p>'
    : `<p class="empty">The clipboard history is off.</p><p class="empty"><button class="text-button" ${on('insert:on')}>Turn On</button></p>`;
}

const queryNow = () => $('#insert-words')?.value.trim().toLowerCase() ?? '';

function draw() {
  const panel = $('.insert-panel');
  if (!panel) return;
  const content = $('.insert-list', panel);
  content.innerHTML = tab === 'copies' ? drawCopies(queryNow()) : drawSigns(queryNow());
  $$('.insert-tabs button', panel).forEach((one) =>
    one.setAttribute('aria-pressed', one.dataset.value === tab),
  );
  $('.insert-foot', panel).innerHTML = foot();
}

function foot() {
  if (tab === 'copies')
    return `<small>${hasPlace() ? 'A click pastes it' : 'A click copies it again'}</small><button class="text-button" ${on('insert:clear')} ${list.some((one) => !one.pinned) ? '' : 'disabled'}>Clear All</button>`;
  if (tab === 'emoji')
    return `<small>${hasPlace() ? 'Shift and a click insert several' : 'A click copies it'}</small><span class="tones" role="group" aria-label="Skin">${TONES.map(
      (tone, at) =>
        `<button ${on('insert:tone', at)} aria-pressed="${prefs.skinTone === at}" aria-label="Skin ${at + 1}">✋${tone}</button>`,
    ).join('')}</span>`;
  return `<small>${hasPlace() ? 'Shift and a click insert several' : 'A click copies it'}</small>`;
}

/* ---------- Doing ---------- */

/** What was taken with Shift. It goes in with the last one, or when somebody closes the panel. */
let several = '';
let isShift = false;

async function show(next) {
  if (layerIsOpen() && $('.insert-panel')) {
    if (tab === next) return several ? write(several) : closeLayer();
    return change(next);
  }
  closePopovers();
  notePlace();
  tab = next;
  chosen = 0;
  several = '';
  openLayer(
    `<div class="insert-panel glass thick" role="dialog" aria-label="Emoji and clipboard"><label class="finder-field">${symbol('search', 2)}<input id="insert-words" placeholder="Search" aria-label="Search" autocomplete="off" spellcheck="false"></label><div class="insert-tabs segmented" role="group">${Object.entries(
      tabs,
    )
      .map(([id, name]) => `<button ${on('insert:tab', id)}>${name}</button>`)
      .join('')}</div><div class="insert-list"></div><div class="insert-foot"></div></div>`,
    { above: true },
  );
  $('#insert-words').focus();
  await change(next);
}

/** The mark stays on its item when others come or go around it. */
function takeOver(next) {
  const marked = shownCopies(queryNow())[chosen]?.id;
  [list, problem] = [next, ''];
  const at = shownCopies(queryNow()).findIndex(({ id }) => id === marked);
  if (at >= 0) chosen = at;
}

/** A list that did not come is not an empty one. */
const look = () => copies().then(takeOver, ({ message }) => (problem = message));

async function change(next) {
  tab = next;
  chosen = 0;
  if (tab === 'copies') {
    list = [];
    await look();
  }
  draw();
  $('.insert-list')?.scrollTo(0, 0);
  $('#insert-words')?.focus();
}

const failed = ({ message }) => notify('settings', 'Nothing was entered', message);

async function write(text) {
  several = '';
  closeLayer();
  if (await writeText(text).catch((error) => (failed(error), true))) return;
  await navigator.clipboard?.writeText(text).catch(() => {});
  notify('settings', 'Copied', 'You can paste it where you want it.');
}

function take(sign) {
  remember(sign);
  if (!isShift) return write(several + sign);
  several += sign;
  $('#insert-words').placeholder = several;
}

async function useCopy(id, plain) {
  closeLayer();
  const isPasted = await pasteCopy(Number(id), plain).catch((error) => (failed(error), true));
  if (!isPasted) notify('settings', 'Copied', 'You can paste it where you want it.');
}

async function edit(work) {
  await work.catch(({ message }) => notify('settings', 'The clipboard was not changed', message));
  await look();
  draw();
}

function onKey(event) {
  if (!event.target.closest?.('.insert-panel')) return;
  if (event.key === 'Escape' && several) {
    event.preventDefault();
    return write(several);
  }
  if (tab === 'copies' && event.target.id === 'insert-words') {
    const way = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const now = shownCopies(queryNow())[chosen];
    if (way) {
      chosen += way;
      draw();
      $('.insert-list .selected')?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && now) useCopy(now.id, event.shiftKey);
    else if (event.key === 'Delete' && now && !event.target.value) edit(removeCopy(now.id));
    else return;
    return event.preventDefault();
  }
  const signs = $$('.insert-list .signs button');
  const at = signs.indexOf(event.target.closest('button'));
  if (event.key === 'Enter' && at < 0) {
    event.preventDefault();
    isShift = event.shiftKey;
    if (several && !queryNow()) return write(several);
    return signs[0] && queryNow() ? take(signs[0].dataset.value) : undefined;
  }
  const columns = signs.filter((one) => one.offsetTop === (signs[Math.max(at, 0)]?.offsetTop ?? 0));
  const step =
    { ArrowDown: columns.length, ArrowUp: -columns.length }[event.key] ?? along(event.key);
  if (!step || (at < 0 && event.key !== 'ArrowDown')) return;
  event.preventDefault();
  const next = at < 0 ? 0 : at + step;
  (signs[next] ?? $('#insert-words')).focus();
}

/** For the Edit menu of every app. */
export const writingRows = () =>
  item('Copied Items', 'insert:copies', '', { keys: '⌃⌘V' }) +
  item('Emoji &amp; Symbols', 'insert:emoji', '', { keys: '⌃⌘Space' });

export function initInsertPanel() {
  initClipboard(follow(['clipboardHistory'], 'The setting was not changed', 'clipboard.keep'));
  registerActions({
    'insert:emoji': () => show('emoji'),
    'insert:copies': () => show('copies'),
    'insert:tab': (id) => change(id),
    'insert:sign': take,
    'insert:tone': (tone) => (setPref('skinTone', Number(tone)), draw()),
    'insert:copy': (id) => useCopy(id, false),
    'insert:plain': (id) => useCopy(id, true),
    'insert:pin': (id) => {
      const one = list.find((other) => String(other.id) === id);
      edit(pinCopy(Number(id), !one?.pinned));
    },
    'insert:remove': (id) => edit(removeCopy(Number(id))),
    'insert:clear': () => edit(clearCopies()),
    'insert:on': () => (setPref('clipboardHistory', true), draw()),
    'paste:plain': () => pastePlain().catch(failed),
  });
  onClipboard(async () => {
    if (tab !== 'copies' || !$('.insert-panel')) return;
    await look();
    draw();
  });
  document.addEventListener('input', ({ target }) => target.id === 'insert-words' && draw());
  document.addEventListener('keydown', onKey);
  document.addEventListener(
    'click',
    (event) => {
      isShift = event.shiftKey;
      if (event.target.id !== 'layer' || !several || !$('.insert-panel')) return;
      // The click beside the panel is used up, or it would also close a dialog that waited below.
      event.stopPropagation();
      write(several);
    },
    true,
  );
}
