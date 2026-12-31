/**
 * Rest the pointer on the icon of an open app, and its windows appear above the dock as small
 * pictures. A click brings one to the front, and each can be closed there. Nothing is drawn or
 * watched while no preview is open.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, $$, esc, isSmallScreen, on } from '../core/dom.js';
import { along, turnNow } from '../core/language.js';
import { patch } from '../core/patch.js';
import { prefs, reducedMotion } from '../core/prefs.js';
import { symbol } from '../art/icons.js';
import { isAppLocked } from '../data/app-locks.js';
import { appName } from '../data/apps.js';
import { appOf } from '../data/system-apps.js';
import { dockIsHeld } from './dock-drag.js';
import { closePopovers, somethingIsOnTop, togglePopover } from './overlays.js';
import {
  closeRealWindow,
  onRealWindows,
  pictureBehind,
  renewPicture,
  showRealWindow,
} from './real-windows.js';
import { restsOnPress } from './pressed.js';
import { currentSpace } from './spaces.js';
import { fillPictures, pictureFrame, picturesOf } from './window-pictures.js';
import { onWindowsChange } from './windows.js';

/** So long the pointer rests on an icon, and so long it may be on its way to the pictures. */
const REST = 450;
const LEAVE = 260;

/** The app whose windows are shown, and the icon that the pointer is on. */
let shown = null;
let button = null;
let timer;
/** The keyboard opened it, so the pointer does not close it. */
let byKeys = false;

const panel = () => $('#dock-windows');
export const peekIsOpen = () => !panel().hidden && !panel().dataset.leaving;

const tile = (one) => {
  const name = esc(one.title || appName(one.key));
  return `<div data-key="window-${esc(one.id)}"><button ${on('peek:show', one.id)} aria-label="${name}">${pictureFrame(one)}<b dir="auto" data-ours>${name}</b></button><button class="peek-close" ${on('peek:close', one.id)} aria-label="Close ${name}">${symbol('close', 2.8)}</button></div>`;
};

function draw() {
  const list = picturesOf(shown);
  if (!list.length) return hide();
  patch(panel(), list.map(tile).join(''));
  fillPictures(panel());
  turnNow();
  place();
}

function place() {
  const box = button.getBoundingClientRect();
  const { style, offsetWidth: width } = panel();
  const dock = $('#dock');
  // Above an icon that has grown as much as it can.
  const size = parseFloat(getComputedStyle(dock).getPropertyValue('--dock-icon'));
  const grown = size * (prefs.dockMagnify && !reducedMotion() ? 1.75 : 1);
  const left = box.left + box.width / 2 - width / 2;
  style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
  style.bottom = `${innerHeight - dock.getBoundingClientRect().bottom + grown + 14}px`;
}

function hide() {
  clearTimeout(timer);
  if (peekIsOpen()) closePopovers();
}

async function show(icon, keys = false) {
  const app = appOf(icon.dataset.value ?? icon.dataset.minimized);
  if (!picturesOf(app).length) return hide();
  // Pictures of the screen and of the app in front are taken before the panel is a part of them.
  if (!peekIsOpen()) await Promise.all([pictureBehind(), renewPicture()]);
  if ((!keys && icon !== button) || !icon.isConnected) return;
  shown = app;
  button = icon;
  byKeys = keys;
  if (!peekIsOpen()) togglePopover('#dock-windows');
  $('#tooltip').hidden = true;
  draw();
  if (keys) $('button', panel())?.focus();
}

/** The icon under the pointer, if its app has windows. */
const iconAt = (target) => target.closest?.('#dock button:is(.running, .shelf)') ?? null;

function onOver(event) {
  const { target, pointerType } = event;
  if (pointerType === 'touch' || isSmallScreen() || dockIsHeld() || restsOnPress(event)) return;
  if (panel().contains(target)) return clearTimeout(timer);
  const icon = iconAt(target);
  if (icon && icon === button) return peekIsOpen() && clearTimeout(timer);
  button = icon;
  clearTimeout(timer);
  if (peekIsOpen()) {
    if (icon) timer = setTimeout(show, 90, icon);
    else if (!byKeys) timer = setTimeout(hide, LEAVE);
  } else if (icon && !somethingIsOnTop()) timer = setTimeout(show, REST, icon);
}

function onLeave({ relatedTarget }) {
  if (relatedTarget?.closest?.('#dock, #dock-windows')) return;
  button = peekIsOpen() ? button : null;
  clearTimeout(timer);
  if (peekIsOpen() && !byKeys) timer = setTimeout(hide, LEAVE);
}

/** Who presses an icon wants the app. The preview waits until the pointer comes back. */
function onPress({ target }) {
  if (panel().contains(target)) return;
  clearTimeout(timer);
  hide();
}

function onKey(event) {
  const { target, key } = event;
  if (panel().contains(target)) {
    const all = $$('button', panel());
    const step = along(key);
    if (step) all[(all.indexOf(target) + step + all.length) % all.length].focus();
    else if (key === 'ArrowDown' || key === 'Escape') {
      hide();
      button?.focus();
    } else return;
  } else if (key === 'ArrowUp' && iconAt(target)) show(iconAt(target), true);
  else return;
  event.preventDefault();
  event.stopPropagation();
}

/**
 * An app with several windows shows them when its icon is pressed, and one of them is chosen there.
 * Says whether it did.
 */
export function chooseWindow(app, icon) {
  if (isSmallScreen() || picturesOf(app).length < 2) return false;
  button = icon;
  show(icon);
  return true;
}

const isReal = (id) => !Number.isNaN(Number(id));

export function initDockPeek() {
  const dock = $('#dock-float');
  dock.addEventListener('pointerover', onOver);
  dock.addEventListener('pointerleave', onLeave);
  dock.addEventListener('pointerdown', onPress, true);
  dock.addEventListener('contextmenu', () => clearTimeout(timer), true);
  dock.addEventListener('keydown', onKey);
  panel().addEventListener('pointerover', onOver);
  panel().addEventListener('pointerleave', onLeave);
  panel().addEventListener('keydown', onKey);
  const drawAgain = () => peekIsOpen() && draw();
  let space = currentSpace();
  onWindowsChange(() => {
    // In another space the pointer may not even be on the dock any more.
    const moved = space !== currentSpace();
    space = currentSpace();
    if (moved) hide();
    else drawAgain();
  });
  onRealWindows(drawAgain);
  registerActions({
    'peek:show'(id) {
      const app = shown;
      hide();
      // A locked app asks for its password first.
      if (isAppLocked(app)) runAction('window:open', app);
      else if (isReal(id)) showRealWindow(Number(id));
      else runAction('window:show', id);
    },
    'peek:close'(id) {
      if (isReal(id)) return closeRealWindow(Number(id));
      runAction('window:close', id);
      // One that asks something first is seen best without the preview.
      if ($(`#windows > [data-window="${id}"]`) && $('#layer:not([hidden])')) hide();
    },
  });
}
