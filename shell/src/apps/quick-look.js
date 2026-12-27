import { registerActions, runAction } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { signOf } from '../core/keys.js';
import { along } from '../core/language.js';
import { timings } from '../core/motion.js';
import { reducedMotion } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { namesOf } from '../data/default-apps.js';
import { asWritten, isGivenItem } from '../data/given-names.js';
import {
  findItem,
  folders,
  isLoaded,
  onFoldersChange,
  placeOf,
  refOf,
  refreshFolders,
  titleOf,
} from '../data/folders.js';
import { onFolderSize } from '../data/folder-sizes.js';
import { askPage, endGlances } from '../data/glances.js';
import { showContextMenu } from '../shell/context-menu.js';
import { bodyOf, forgetBodies, noteFailure, sheetOf } from './look-bodies.js';
import { shareRows } from './share.js';

/** Quick Look: a preview that grows out of the file and returns into it. */
let current = null;
let onMove = () => {};
/** Of several chosen files only those are shown, and otherwise all around the first one. */
let chosen = [];
let isSheet = false;
let zoom = 1;
/** Shows one after the other. */
let show = null;
const PAUSE = 4000;
/** The name of the app that opens a real file, by path. Null means that there is none. */
const openers = new Map();

export const quickLookIsOpen = () => current !== null;
export const onQuickLookMove = (listener) => (onMove = listener);

const samples = { picture: 'Photos', audio: 'Music', text: 'Text Editor', folder: 'Files' };

/** The words on the button that opens the file, or nothing when nothing can open it. */
function openText(item) {
  const { kind, path } = item;
  if (placeOf(current) === 'trash') return '';
  if (kind === 'folder' || !path) {
    const app = kind === 'installer' ? 'Installer' : samples[kind];
    return kind === 'folder' ? 'Open' : app ? `Open with ${app}` : '';
  }
  if (kind === 'installer' || !system) return 'Open';
  if (!openers.has(path)) {
    openers.set(path, undefined);
    call('defaults.apps', path)
      .then(({ app }) => openers.set(path, app ? namesOf([app])[0] : (samples[kind] ?? null)))
      .catch(() => openers.set(path, samples[kind] ?? null))
      .then(() => current && findItem(current)?.path === path && drawHead());
  }
  const app = openers.get(path);
  return app === undefined ? 'Open' : app ? `Open with ${app}` : '';
}

/** The files that the arrows go through, in the order in which they are seen. */
function around() {
  const node = document.querySelector(`[data-ref="${current}"]`);
  const area = node?.closest('.file-pane, #desktop, .body');
  const seen = area ? $$('[data-ref]', area).map(({ dataset }) => dataset.ref) : [];
  const place = placeOf(current);
  // In columns, the folders before this one are seen too.
  const isColumn = Boolean(node?.closest('.column'));
  const inOrder = seen.filter((ref) => findItem(ref) && (!isColumn || placeOf(ref) === place));
  const all = inOrder.length
    ? [...new Set(inOrder)]
    : (folders[place]?.items ?? []).map((item) => refOf(place, item));
  const wanted = all.filter((ref) => chosen.includes(ref));
  return chosen.length > 1 && wanted.length > 1 ? wanted : all;
}

const round = (action, name, sign, weight = 2.2, more = '') =>
  `<button class="round" ${on(action)} aria-label="${name}" title="${name}" ${more}>${symbol(sign, weight)}</button>`;

function headOf(item) {
  const refs = around();
  const at = refs.indexOf(current);
  const isWide = $('#quick-look').classList.contains('wide');
  const isSet = chosen.length > 1;
  const text = isSheet ? '' : openText(item);
  const title = isSheet ? `${refs.length} items` : titleOf(item);
  const steps =
    refs.length > 1 && !isSheet
      ? `<span class="look-steps">${round('look:back', 'Previous', 'back', 2.4, at < 1 ? 'disabled' : '')}${isSet || isWide ? `<small>${at + 1} of ${refs.length}</small>` : ''}${round('look:next', 'Next', 'forward', 2.4, at >= refs.length - 1 ? 'disabled' : '')}</span>`
      : '';
  const tools = [
    isWide && refs.length > 1 && !isSheet
      ? round('look:play', show ? 'Pause' : 'Show one after the other', show ? 'pause' : 'play')
      : '',
    isSet || isWide || isSheet
      ? refs.length > 1
        ? round(
            'look:sheet',
            isSheet ? 'Show one' : 'Show all',
            'grid',
            2,
            `aria-pressed="${isSheet}"`,
          )
        : ''
      : '',
    shareRows(filesToShare())
      ? round('look:share', 'Share', 'share', 2, 'aria-haspopup="menu"')
      : '',
  ].join('');
  return `${round('look:close', 'Close', 'close', 2.4)}${round('look:wide', isWide ? 'Leave full screen' : 'Full screen', isWide ? 'min' : 'max')}<b${asWritten(!isSheet && isGivenItem(item))}>${esc(title)}</b>${steps}${tools}${text ? `<button class="text-button" ${on('look:open')}>${esc(text)}</button>` : ''}`;
}

/** What is seen: one file, or all of them on the sheet. */
const filesToShare = () => (isSheet ? around() : [current]).map(findItem).filter(Boolean);

const drawHead = () => ($('#quick-look > header').innerHTML = headOf(findItem(current)));

let watcher = null;
/** Pages of a PDF file are only drawn when they are nearly in sight. */
function watchPages(item) {
  watcher?.disconnect();
  watcher = null;
  const waiting = $$('#quick-look figure:empty');
  if (!waiting.length) return;
  watcher = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        watcher.unobserve(target);
        const number = Number(target.dataset.page);
        askPage(item, number).then((address) => {
          if (!target.isConnected) return;
          target.innerHTML = address
            ? `<img src="${esc(address)}" alt="Page ${number}">`
            : `<p>Page ${number} cannot be shown</p>`;
        });
      }
    },
    { root: $('#quick-look > div'), rootMargin: '600px 0px' },
  );
  waiting.forEach((page) => watcher.observe(page));
}

function render({ keepPlace = false } = {}) {
  const item = findItem(current);
  const panel = $('#quick-look');
  const isWide = panel.classList.contains('wide');
  const old = $('#quick-look > div');
  const top = keepPlace ? (old?.scrollTop ?? 0) : 0;
  const refNow = current;
  const { shape, html } = isSheet
    ? { shape: 'names', html: sheetOf(around(), current) }
    : bodyOf(item, () => current === refNow && render({ keepPlace: true }));
  panel.className = `glass thick look-${shape}${isWide ? ' wide' : ''}${zoom === 1 ? '' : ' zoomed'}`;
  panel.style.setProperty('--zoom', zoom);
  panel.innerHTML = `<header>${headOf(item)}</header><div>${html}</div>`;
  $('#quick-look > div').scrollTop = top;
  if (!isSheet) watchPages(item);
  const { kind, target } = item;
  if (kind === 'folder' && target && !isLoaded(target)) refreshFolders(target);
}

/** Only what arrives later is drawn again. A film goes on playing. */
function update() {
  if (!current) return;
  const item = findItem(current);
  if (!item) return closeQuickLook();
  if (['text', 'folder'].includes(item.kind)) render({ keepPlace: true });
}

function flight() {
  const source = document.querySelector(`[data-ref="${current}"] :is(.icon, img)`);
  const panel = $('#quick-look').getBoundingClientRect();
  const from = source?.getBoundingClientRect();
  if (!from?.width) return { transform: 'scale(.6)', opacity: 0 };
  const x = from.left + from.width / 2 - panel.left - panel.width / 2;
  const y = from.top + from.height / 2 - panel.top - panel.height / 2;
  return { transform: `translate(${x}px,${y}px) scale(${from.width / panel.width})`, opacity: 0 };
}

/** `refs` are all chosen files, when there are several. */
export function openQuickLook(ref, refs = []) {
  if (!findItem(ref)) return;
  const panel = $('#quick-look');
  panel.getAnimations().forEach((animation) => animation.cancel());
  current = ref;
  chosen = refs.length > 1 && refs.includes(ref) ? refs : [];
  isSheet = false;
  zoom = 1;
  panel.classList.remove('wide');
  render();
  panel.hidden = false;
  if (reducedMotion()) return;
  panel.animate([flight(), { opacity: 1, offset: 0.16 }, { transform: 'none' }], timings.glide);
}

/** What the panel held needs no memory while it is closed. */
function empty() {
  if (current) return;
  $('#quick-look').hidden = true;
  $('#quick-look').innerHTML = '';
  forgetBodies();
  endGlances();
  openers.clear();
}

export function closeQuickLook() {
  if (!current) return;
  const panel = $('#quick-look');
  const to = flight();
  current = null;
  play(false);
  watcher?.disconnect();
  panel.querySelectorAll('audio, video').forEach((player) => player.pause());
  if (reducedMotion()) return empty();
  panel
    .animate([{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.6 }, to], {
      duration: 240,
      easing: 'cubic-bezier(.4,0,.2,1)',
    })
    .finished.then(empty, () => {});
}

function goTo(ref) {
  if (!ref) return;
  current = ref;
  zoom = 1;
  render();
  onMove(current);
}

/** Shows the file before or after this one, of those that are chosen or of the whole folder. */
function step(by) {
  const refs = around();
  goTo(refs[refs.indexOf(current) + by]);
}

function play(isOn) {
  clearInterval(show);
  show = isOn
    ? setInterval(() => {
        const refs = around();
        // A film is seen to its end.
        const film = $('#quick-look video');
        if (film && !film.paused && !film.ended) return;
        goTo(refs[(refs.indexOf(current) + 1) % refs.length]);
      }, PAUSE)
    : null;
}

function widen() {
  const panel = $('#quick-look');
  const isWide = panel.classList.toggle('wide');
  if (!isWide) play(false);
  drawHead();
}

function toggleSheet() {
  if (around().length < 2) return;
  isSheet = !isSheet;
  play(false);
  render();
  $('#quick-look [aria-current]')?.scrollIntoView({ block: 'nearest' });
}

/** Larger or smaller, around the middle of what is seen. */
function zoomBy(factor) {
  const area = $('#quick-look > div');
  if (!$('.photo:is(img), .look-pages', area)) return;
  const old = zoom;
  zoom = factor ? Math.min(8, Math.max(1, zoom * factor)) : 1;
  if (zoom < 1.05) zoom = 1;
  const [x, y] = [
    (area.scrollLeft + area.clientWidth / 2) / old,
    (area.scrollTop + area.clientHeight / 2) / old,
  ];
  const panel = $('#quick-look');
  panel.style.setProperty('--zoom', zoom);
  panel.classList.toggle('zoomed', zoom !== 1);
  area.scrollTo(x * zoom - area.clientWidth / 2, y * zoom - area.clientHeight / 2);
}

/** The keys while it is open. Answers whether it was one of them. */
export function quickLookKey(event) {
  const { key } = event;
  // Letters count by their place, so an Arabic keyboard does the same.
  const letter = signOf(event);
  const isHeld = event.ctrlKey || event.metaKey;
  // The keys of a film belong to the film.
  if (event.target.closest?.('#quick-look video, #quick-look audio') && key !== 'Escape')
    return false;
  const way = { ArrowUp: -1, ArrowDown: 1 }[key] ?? along(key);
  if (key === 'F11' || letter === 'F') widen();
  else if (key === 'Enter' && isHeld) toggleSheet();
  else if (key === '+' || key === '=') zoomBy(1.25);
  else if (key === '-') zoomBy(0.8);
  else if (key === '0') zoomBy(0);
  else if (isHeld && letter !== 'Y') return false;
  else if (key === 'PageDown' || key === 'PageUp') {
    const area = $('#quick-look > div');
    area.scrollBy({ top: (key === 'PageDown' ? 0.9 : -0.9) * area.clientHeight });
  } else if (way) step(way);
  else if (key === 'Enter' && isSheet) toggleSheet();
  else if (key === 'Escape' && $('#quick-look').classList.contains('wide')) widen();
  else if ([' ', 'Escape'].includes(key) || letter === 'Y') closeQuickLook();
  else return false;
  return true;
}

export function initQuickLook() {
  onFoldersChange(update);
  onFolderSize(update);
  const actions = {
    'look:close': closeQuickLook,
    'look:wide': widen,
    'look:back': () => step(-1),
    'look:next': () => step(1),
    'look:sheet': toggleSheet,
    'look:share': (_value, button) => {
      const { left, bottom } = button.getBoundingClientRect();
      showContextMenu(left, bottom + 6, shareRows(filesToShare()));
    },
    'look:pick': (ref) => {
      isSheet = false;
      goTo(ref);
    },
    'look:play': () => {
      play(!show);
      drawHead();
    },
    'look:open': () => {
      const ref = current;
      closeQuickLook();
      runAction('files:open', ref);
    },
  };
  // While the panel goes away, its buttons can still be pressed.
  registerActions(
    Object.fromEntries(
      Object.entries(actions).map(([name, act]) => [name, (...given) => current && act(...given)]),
    ),
  );
  const panel = $('#quick-look');
  // These events do not rise, so they are caught on their way down.
  panel.addEventListener(
    'error',
    ({ target }) => {
      if (current && target.matches('.photo') && noteFailure(current)) render();
    },
    true,
  );
  panel.addEventListener('dblclick', ({ target }) => {
    if (target.closest('img.photo')) zoomBy(zoom === 1 ? 2.5 : 0);
  });
  // A picture that is larger than the window is moved with the mouse.
  panel.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button) return;
    const photo = event.target.closest('.zoomed img.photo');
    if (!photo) return;
    const area = $('#quick-look > div');
    const move = ({ movementX, movementY }) => area.scrollBy(-movementX, -movementY);
    photo.setPointerCapture(event.pointerId);
    photo.addEventListener('pointermove', move);
    photo.addEventListener(
      'lostpointercapture',
      () => photo.removeEventListener('pointermove', move),
      { once: true },
    );
  });
  panel.addEventListener('dragstart', (event) => event.preventDefault());
  panel.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? 1.12 : 0.89);
    },
    { passive: false },
  );
}
