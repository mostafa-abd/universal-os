/**
 * What the page adds to a real app in full screen. The app covers the whole display, so a thin line
 * of the overlay waits at its edges and tells when the pointer asks for the menu bar or the dock.
 * With the menu bar comes a title bar, as the app has none in full screen. During a slide between
 * spaces, and in Mission Control, the last picture of the app stands in for it.
 */
import { registerActions } from '../core/actions.js';
import { $, $$, esc } from '../core/dom.js';
import { timings } from '../core/motion.js';
import { reducedMotion } from '../core/prefs.js';
import { call, onSystem } from '../core/system.js';
import { appName, iconFor } from '../data/apps.js';
import { dropDock, leaveDock, showDock } from './hidden-dock.js';
import { spaceIndex } from './spaces.js';
import { onDrawSpaces, trafficLights } from './windows.js';

/* ---------- Pictures of the apps ---------- */

/** By the window's id. Half the size is enough while it moves, and takes a quarter of the memory. */
const pictures = new Map();
const SMALLER = 0.5;

export function copyOf(source, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d', { alpha: false }).drawImage(source, 0, 0, width, height);
  return canvas;
}

const standIn = (id) => $(`.stand-in[data-id="${id}"]`);

/** Keeps how a window looks in full screen, from a picture of the whole display. */
export async function keepPicture(id, path) {
  const image = new Image();
  image.src = `file://${path}`;
  await image.decode();
  const picture = copyOf(image, image.naturalWidth * SMALLER, image.naturalHeight * SMALLER);
  pictures.set(id, picture);
  standIn(id)?.replaceChildren(picture);
}

/** A copy to put somewhere, or null while there is none. */
export function pictureOf(id) {
  const picture = pictures.get(id);
  return picture ? copyOf(picture, picture.width, picture.height) : null;
}

/* ---------- Standing in ---------- */

/** One for each window with a space of its own, in the row of spaces. */
export function drawStandIns(list) {
  const own = list.filter((win) => win.own);
  const isOwn = (id) => own.some((win) => win.id === id);
  for (const element of $$('.stand-in')) if (!isOwn(Number(element.dataset.id))) element.remove();
  for (const id of [...pictures.keys()]) if (!isOwn(id)) pictures.delete(id);
  for (const { id, program, space } of own) {
    let element = standIn(id);
    if (!element) {
      element = document.createElement('div');
      element.className = 'stand-in';
      element.dataset.id = id;
      element.innerHTML = iconFor(program);
      $('#windows').prepend(element);
    }
    element.dataset.space = space;
  }
}

function moveStandIns(position, stride) {
  for (const element of $$('.stand-in')) {
    const offset = spaceIndex(Number(element.dataset.space)) - position;
    element.hidden = Math.abs(offset) >= 0.999;
    element.style.translate = offset ? `${offset * stride}px` : '';
  }
}

/* ---------- The title bar ---------- */

let shownTitle = '';

/** It belongs to the window in front, and is only seen together with the menu bar. */
export function drawTitleBar(win) {
  const title = win && esc(win.title || appName(win.program));
  const html = win ? `${trafficLights(win.id, 'real')}<b dir="auto">${title}</b>` : '';
  if (html !== shownTitle) $('#real-title').innerHTML = shownTitle = html;
}

/* ---------- The edges ---------- */

/** Long enough that a pointer on its way to a button of the app does not count. */
const WAIT = 160;
/** Where the bar or the dock was only hidden, the edge has no other use. */
const SHORT_WAIT = 25;
/** Games and other Windows programs may use the edges themselves. */
const LONG_WAIT = 900;
let watched = '';

export function watchEdges({ top = false, bottom = false, isPatient = false, isFull = true } = {}) {
  const wanted = top || bottom ? [top, bottom, isPatient, isFull].join() : '';
  if (wanted === watched) return;
  watched = wanted;
  const wait = isPatient ? LONG_WAIT : isFull ? WAIT : SHORT_WAIT;
  // An app in full screen may have something on its last line.
  const deep = isPatient || isFull ? 1 : 4;
  call('windows.edges', top, bottom, wait, deep).catch(() => (watched = ''));
}

const isOpen = (selector) => $$(selector).some((panel) => !panel.hidden);
export function endPeek() {
  document.body.classList.remove('menu-peek', 'peeking');
  dropDock();
}

/** The menu bar slides away before an app that it lay over is in front again. */
export function leaveBar() {
  const { classList } = document.body;
  if (!classList.contains('menu-peek')) return;
  if (classList.contains('real-front') && !reducedMotion()) {
    classList.add('peeking');
    setTimeout(() => classList.remove('peeking'), timings.panel.duration);
  }
  classList.remove('menu-peek');
}

/** The menu bar or the dock is there until the pointer leaves it. */
async function peek(side, inFront) {
  // The line is gone after it was touched.
  watched = '';
  // The page comes to the front first. Else the bar would arrive unseen under the app, and jump in.
  const { classList } = document.body;
  classList.add('peeking');
  await new Promise((done) => setTimeout(done));
  await inFront();
  if (!classList.contains('peeking')) return;
  if (side === 'top') document.body.classList.add('menu-peek');
  else showDock();
  classList.remove('peeking');
  // The pointer can be somewhere else before the page is in front. Then no move comes at all.
  let moved = false;
  addEventListener('pointermove', () => (moved = true), { once: true, capture: true });
  setTimeout(() => {
    if (moved || isOpen('#menu, #dock-menu, #dock-windows')) return;
    if (side === 'top') leaveBar();
    else leaveDock();
  }, 2500);
}

/** `act(id, what)` does something with one window. `inFront` ends when the page is over the apps. */
export function initRealFull(act, inFront) {
  onDrawSpaces(moveStandIns);
  onSystem('card', ({ event, side }) => event === 'edge' && peek(side, inFront));
  registerActions({
    'real:close': (id) => act(Number(id), 'close'),
    'real:minimize': (id) => act(Number(id), 'minimize'),
    'real:zoom': (id) => act(Number(id), 'window'),
  });
}
