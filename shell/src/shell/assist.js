/**
 * Accessibility: what the user chose is put on the page here and told to the bridge, which does the
 * rest for apps and for the whole screen. Nothing here runs while everything is off.
 */
import { registerActions } from '../core/actions.js';
import { $, on } from '../core/dom.js';
import { limited } from '../core/limited.js';
import { isDark, onPrefChange, prefs, setPref } from '../core/prefs.js';
import { mainKeys } from '../core/shortcuts.js';
import { call, onSystem, system } from '../core/system.js';
import { setTextLook } from '../core/text-look.js';
import { filterMatrix, requestFor, shakeWatcher } from '../data/access.js';
import { showContextMenu } from './context-menu.js';
import { follow } from './follow.js';
import { item, line } from './menu.js';
import { notify } from './notifications.js';
import { closeLayer, openLayer } from './overlays.js';
import { canChangePicture, pictureFilter, whenPictureKnown } from './picture.js';
import { initReader } from './reader.js';
import { initSpeech } from './speech.js';

/* ---------- The look of the page ---------- */

/** Colors that some eyes cannot tell apart move to others, for everything the shell draws. */
function useFilter() {
  const root = document.documentElement;
  const matrix = filterMatrix(prefs.colorFilter);
  $('#color-filter')?.remove();
  // The graphics turn the colors of everything, also of other apps, when they can.
  const turned = [pictureFilter(), prefs.invertColors && !canChangePicture() && 'invert(1)']
    .filter(Boolean)
    .join(' ');
  root.style.filter = turned;
  if (!matrix) return;
  const values = matrix.map((row) => `${row.map((part) => part.toFixed(4)).join(' ')} 0 0`);
  document.body.insertAdjacentHTML(
    'beforeend',
    `<svg id="color-filter" width="0" height="0" aria-hidden="true"><filter id="color-filter-now" color-interpolation-filters="linearRGB"><feColorMatrix values="${values.join(' ')} 0 0 0 1 0"/></filter></svg>`,
  );
  root.style.filter = `${turned} url(#color-filter-now)`;
}

function useLook() {
  setTextLook({ size: prefs.textSize, bold: prefs.boldText });
  document.body.classList.toggle('more-contrast', prefs.moreContrast);
}

/* ---------- The pointer ---------- */

const isShaken = shakeWatcher();
let shown;

/** A large pointer for a moment, with the colors of the chosen one. */
function showPointer() {
  const body = prefs.pointerColor || '#000';
  const edge = prefs.pointerColor === '#ffffff' ? '#000' : '#fff';
  const picture = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24"><path d="M4 2v17l4.400-4.200 2.900 6.700 3.300-1.400-2.900-6.600H18z" fill="${body}" stroke="${edge}" stroke-width="1.400"/></svg>`;
  document.body.style.setProperty(
    '--large-pointer',
    `url("data:image/svg+xml,${encodeURIComponent(picture)}") 16 8, auto`,
  );
  document.body.classList.add('pointer-large');
  clearTimeout(shown);
  shown = setTimeout(() => document.body.classList.remove('pointer-large'), 1400);
}

const onMove = ({ clientX, timeStamp, buttons }) =>
  // Who drags something has the pointer in the hand already.
  !buttons && isShaken({ x: clientX, time: timeStamp }) && showPointer();
let watches = false;
function watchPointer() {
  if (watches === prefs.shakePointer) return;
  watches = prefs.shakePointer;
  if (watches) document.addEventListener('pointermove', onMove, { passive: true });
  else document.removeEventListener('pointermove', onMove);
}

/* ---------- The bridge ---------- */

const TOLD = new Set([
  'zoomLens',
  'zoomStart',
  'pointerSize',
  'pointerColor',
  'textSize',
  'boldText',
  'moreContrast',
  'reduceMotion',
  'stickyKeys',
  'numpadPointer',
  'monoSound',
  'screenKeyboard',
  'slowKeys',
  'slowTime',
  'bounceKeys',
  'bounceTime',
]);
const send = limited(
  follow([...TOLD], 'Accessibility was not changed', 'access.set', () => [requestFor(prefs)]),
  400,
);
const sendAll = () =>
  call('access.set', requestFor(prefs)).catch(({ message }) =>
    notify('settings', 'Accessibility was not changed', message),
  );

function showKeyboard() {
  if (!system) {
    if (prefs.screenKeyboard)
      notify('settings', 'Not in a browser', 'The keyboard is only available on Universal OS.');
    return;
  }
  call('access.keyboard', prefs.screenKeyboard, isDark()).catch(({ message }) => {
    setPref('screenKeyboard', false);
    notify('settings', 'The keyboard was not shown', message);
  });
}

/** What the next click by resting is. The bridge goes back to the usual one after it. */
let next = 'left';
function rest(kind = 'left') {
  next = kind;
  if (!system) return;
  call('access.dwell', prefs.dwellClick ? prefs.dwellTime : null, next).catch(({ message }) =>
    notify('settings', 'The pointer does not click automatically', message),
  );
}

const changeRest = follow(
  ['dwellClick', 'dwellTime'],
  'The pointer does not click automatically',
  'access.dwell',
  () => [prefs.dwellClick ? prefs.dwellTime : null, (next = 'left')],
);

const zoom = () =>
  system
    ? call('access.zoom').catch(({ message }) =>
        notify('settings', 'The screen was not enlarged', message),
      )
    : notify(
        'settings',
        'Not in a browser',
        'The whole screen can only be enlarged on Universal OS.',
      );

/* ---------- The short list ---------- */

/** What can be turned on quickly: the preference, its name, and its keys. */
const QUICK = [
  ['reader', 'Read what has the focus', 'reader'],
  ['moreContrast', 'Increase contrast'],
  ['invertColors', 'Invert colors'],
  ['reduceMotion', 'Reduce motion'],
  ['stickyKeys', 'Sticky keys'],
  ['slowKeys', 'Slow keys'],
  ['bounceKeys', 'Bounce keys'],
  ['numpadPointer', 'Move the pointer with the number keys'],
  ['dwellClick', 'Click by resting the pointer'],
  ['screenKeyboard', 'Keyboard on the screen', 'screen-keyboard'],
];
const TEXT = [100, 115, 130, 150];

const rowOf = ([pref, name, keys]) =>
  `<div><span>${name}${keys ? `<kbd>${mainKeys(keys)[0] ?? ''}</kbd>` : ''}</span><button class="switch" role="switch" aria-checked="${prefs[pref]}" aria-label="${name}" ${on('access:toggle', pref)}><i></i></button></div>`;

const list = () =>
  `<div><span>Zoom the whole screen<kbd>${mainKeys('zoom')[0] ?? ''}</kbd></span><button class="text-button" ${on('access:zoom')}>On or Off</button></div>` +
  `<div><span>Size of text</span><span class="sizes">${TEXT.map((size) => `<button ${on('access:text', size)} aria-pressed="${prefs.textSize === size}" aria-label="Text at ${size}%" style="font-size:${(size / 100) * 11}px">A</button>`).join('')}</span></div>` +
  QUICK.map(rowOf).join('');

const isOpen = () => Boolean($('#layer .access-list'));

function show() {
  if (isOpen()) return closeLayer();
  openLayer(
    `<div class="dialog access-list glass thick" role="dialog" aria-label="Accessibility"><h2>Accessibility</h2><section>${list()}</section><div><button ${on('settings:open', 'accessibility')}>Settings…</button><button class="primary" ${on('layer:close')}>Done</button></div></div>`,
    { above: true },
  );
}

function redraw() {
  const place = $('#layer .access-list section');
  if (!place) return;
  const { action, value } = document.activeElement?.dataset ?? {};
  place.innerHTML = list();
  if (action)
    place
      .querySelector(
        `[data-action="${CSS.escape(action)}"][data-value="${CSS.escape(value ?? '')}"]`,
      )
      ?.focus({ preventScroll: true });
}

/* ---------- The menu bar ---------- */

function drawButton() {
  $('#menu-access').hidden = !(prefs.menuAccess || prefs.dwellClick || prefs.screenKeyboard);
}

const RESTS = [
  ['left', 'Click'],
  ['double', 'Click twice'],
  ['right', 'Right click'],
  ['drag', 'Hold, then release'],
];

function menu(_, button) {
  const { left, bottom } = button.getBoundingClientRect();
  const clicks = prefs.dwellClick
    ? RESTS.map(([kind, name]) =>
        item(`Next: ${name}`, 'access:rest', kind, { checked: kind === next }),
      ).join('') + line
    : '';
  const rows = QUICK.map(([pref, name]) =>
    item(name, 'access:toggle', pref, { checked: prefs[pref] }),
  );
  showContextMenu(
    left,
    bottom + 2,
    `${clicks}${item('Zoom', 'access:zoom', '', { keys: '⌥⌘8' })}${rows.join('')}${line}${item('Accessibility Settings…', 'settings:open', 'accessibility')}`,
  );
}

/* ---------- ---------- */

/** What the filter of the page is made of. */
const SEEN = new Set([
  'colorFilter',
  'invertColors',
  'brightness',
  'extraBrightness',
  'pictureTheme',
  'pictureWhere',
]);

function onChange(key) {
  if (key === 'textSize' || key === 'boldText' || key === 'moreContrast') useLook();
  if (SEEN.has(key)) useFilter();
  if (key === 'shakePointer') watchPointer();
  if (key === 'screenKeyboard') showKeyboard();
  if (system) changeRest(key);
  if (['menuAccess', 'dwellClick', 'screenKeyboard'].includes(key)) drawButton();
  if (system && TOLD.has(key)) send(key);
  if (isOpen()) redraw();
}

export function initAssist() {
  registerActions({
    'access:show': show,
    'access:menu': menu,
    'access:zoom': zoom,
    'access:find': showPointer,
    'access:rest': rest,
    'access:toggle': (pref) => setPref(pref, !prefs[pref]),
    'access:text': (size) => setPref('textSize', Number(size)),
  });
  initSpeech();
  initReader();
  onPrefChange(onChange);
  useLook();
  useFilter();
  whenPictureKnown(useFilter);
  watchPointer();
  drawButton();
  if (!system) return;
  // It has a button of its own to close it.
  onSystem('screen-keyboard', () => setPref('screenKeyboard', false));
  sendAll();
  if (prefs.dwellClick) rest();
  if (prefs.screenKeyboard) showKeyboard();
}
