/** Control Center: its tiles, the page behind the one for sound, and changing which there are. */
import { registerActions, runAction } from '../core/actions.js';
import { $, $$, on } from '../core/dom.js';
import { along } from '../core/language.js';
import { patch } from '../core/patch.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { onStatus, refreshStatus, system } from '../core/system.js';
import { onNetworks } from '../apps/device-panes.js';
import { symbol } from '../art/icons.js';
import { addLens } from '../art/refraction.js';
import { chosenTiles, otherTiles, saveTiles, tileActions, tileOf } from './control-tiles.js';
import { onFocus } from './focus.js';
import { loadMixer, mixerPage, onMixer } from './mixer.js';
import { closePopovers, togglePopover } from './overlays.js';
import { listenForNetworks, networksPage } from './quick-lists.js';

/** Apps start and stop playing while the page for sound is open. */
const LOOK_AGAIN = 2500;
/** "", "sound", "networks" or "edit". */
let page = '';
let looking;
let dragged = null;

const isOpen = () => !$('#control-center').hidden;

/* ---------- Drawing ---------- */

const inside = (name, content) =>
  `<div class="glass thick page"><header><button ${on('controls:page', '')} aria-label="Back to Control Center">${symbol('back', 2.4)}</button><b>${name}</b></header>${content}</div>`;
const soundPage = () => inside('Sound', mixerPage());
const wifiPage = () => inside('Wi-Fi', `<div class="networks">${networksPage()}</div>`);

/** The list stays where it was scrolled to when news come. */
function redrawNetworks() {
  const part = page === 'networks' && isOpen() && $('#control-center .networks');
  if (part) patch(part, networksPage());
}

const place = (id) =>
  `<div class="place" data-tile="${id}" data-size="${tileOf(id).size ?? 1}" tabindex="0" role="group" aria-label="${tileOf(id).name}. The arrow keys move it"><div inert>${tileOf(id).draw()}</div><button class="badge" ${on('controls:remove', id)} aria-label="Remove ${tileOf(id).name}">${symbol('minus', 3)}</button></div>`;

function editPage() {
  const others = otherTiles().filter((id) => tileOf(id).isUseful?.() !== false);
  const add = others.map(
    (id) =>
      `<button ${on('controls:add', id)}>${symbol('plus', 2.4)}<span>${tileOf(id).name}</span></button>`,
  );
  return (
    `<div class="glass thick page"><header><b>Edit Controls</b><button class="text-button" ${on('controls:first')}>Reset</button><button class="text-button" ${on('controls:page', '')}>Done</button></header></div>` +
    chosenTiles().map(place).join('') +
    (add.length
      ? `<div class="glass thick page others"><h3>Drag a control to move it, or add one</h3>${add.join('')}</div>`
      : '')
  );
}

const mainPage = () =>
  chosenTiles()
    .map((id) => tileOf(id).draw())
    .join('') +
  `<button class="edit-controls glass" ${on('controls:page', 'edit')}>Edit Controls</button>`;

const pages = { '': mainPage, sound: soundPage, networks: wifiPage, edit: editPage };

export function renderControlCenter() {
  const panel = $('#control-center');
  // Only the first drawing after opening may animate.
  panel.classList.toggle('settled', panel.childElementCount > 0);
  if (panel.hidden || dragged) return;
  panel.innerHTML = pages[page]();
  $$('.tile, .page', panel).forEach((tile) => addLens(tile, 9));
}

function show(next) {
  page = next;
  renderControlCenter();
  clearInterval(looking);
  if (page === 'networks' && system) listenForNetworks(() => isOpen() && page === 'networks');
  if (page !== 'sound') return;
  const look = () => {
    if (isOpen() && page === 'sound') loadMixer();
    else clearInterval(looking);
  };
  looking = setInterval(look, LOOK_AGAIN);
  look();
}

/** These pages draw themselves when they have something new. */
const hasNews = () => ['sound', 'networks'].includes(page);

/* ---------- The order ---------- */

const places = () => $$('#control-center .place');

function move(id, step) {
  const list = chosenTiles();
  const at = list.indexOf(id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= list.length) return;
  list.splice(to, 0, ...list.splice(at, 1));
  saveTiles(list);
  places()
    .find((element) => element.dataset.tile === id)
    ?.focus();
}

function startDrag(event) {
  const element = event.target.closest('.place');
  if (!element || event.target.closest('.badge') || event.button) return;
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  dragged = element;
  element.classList.add('lifted');
}

/** The others make room as soon as the pointer is over them. */
function drag({ clientX, clientY }) {
  if (!dragged) return;
  const under = document
    .elementsFromPoint(clientX, clientY)
    .map((element) => element.closest('.place'))
    .find((element) => element && element !== dragged);
  if (!under) return;
  const all = places();
  under[all.indexOf(under) > all.indexOf(dragged) ? 'after' : 'before'](dragged);
}

function drop() {
  if (!dragged) return;
  dragged.classList.remove('lifted');
  dragged = null;
  saveTiles(places().map((element) => element.dataset.tile));
}

function onKey(event) {
  const { tile } = event.target.dataset;
  if (!tile) return;
  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key] ?? along(event.key);
  if (step) move(tile, step);
  else if (event.key === 'Delete') runAction('controls:remove', tile);
  else return;
  event.preventDefault();
  event.stopPropagation();
}

export function initControlCenter() {
  registerActions({
    'control-center': (_, element) => {
      if (!isOpen()) $('#control-center').innerHTML = '';
      if (!togglePopover('#control-center', element)) return;
      show('');
      if (system) refreshStatus();
    },
    'pref:toggle': (key) => setPref(key, !prefs[key]),
    ...tileActions,
    'controls:page': show,
    // Such as a picture of the screen, which must not have Control Center on it.
    'controls:leave': (value) => {
      const [action, ...rest] = value.split(' ');
      closePopovers();
      setTimeout(() => runAction(action, rest.join(' ')), 260);
    },
    'controls:add': (id) => tileOf(id) && saveTiles([...chosenTiles(), id]),
    'controls:remove': (id) => saveTiles(chosenTiles().filter((other) => other !== id)),
    'controls:first': () => setPref('controls', null),
  });
  const panel = $('#control-center');
  panel.addEventListener('pointerdown', startDrag);
  panel.addEventListener('pointermove', drag);
  panel.addEventListener('pointerup', drop);
  panel.addEventListener('pointercancel', drop);
  panel.addEventListener('keydown', onKey);
  onMixer(() => page === 'sound' && renderControlCenter());
  onNetworks(redrawNetworks);
  onStatus(() => queueMicrotask(redrawNetworks));
  onFocus(() => !hasNews() && renderControlCenter());
  onPrefChange((key) => {
    redrawNetworks();
    if (!['brightness', 'keyLight', 'volume'].includes(key) && !hasNews()) renderControlCenter();
  });
}
