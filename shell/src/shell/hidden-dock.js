/**
 * The dock while it hides: in full screen, or because somebody chose that. It comes when the pointer
 * touches the last lines of the screen, and stays until the pointer has clearly left it. Over a real
 * app the page hears nothing of the pointer, so there a line of the overlay calls `showDock`, see
 * real-full.js.
 */
import { $, $$ } from '../core/dom.js';
import { reducedMotion } from '../core/prefs.js';

/** So many lines at the lower edge call the dock. The same number is in styles/desktop.css. */
export const EDGE = 8;
/** So far around the dock the pointer is still near it. The icons under it grow out of the dock. */
const NEAR = 28;
/** A pointer that comes back within this time never left. */
const LEAVE = 260;
/** As long as the dock needs to slide away, see styles/desktop.css. */
const SLIDE = 280;
const PANELS = '#dock-menu, #dock-windows, #stack, #bar-panel, #context-menu';

let timer;
const body = () => document.body.classList;
const hides = () => document.body.matches('.dock-hides, .has-full-window');
const isNeeded = () => $$(PANELS).some((panel) => !panel.hidden);

export function showDock() {
  clearTimeout(timer);
  timer = null;
  body().remove('dock-leaves');
  body().add('dock-peek');
}

/** At once, because something else takes the screen. */
export function dropDock() {
  clearTimeout(timer);
  timer = null;
  body().remove('dock-peek', 'dock-leaves');
}

/** It slides away first. Until then an app that it lay over stays behind the page. */
function slideAway() {
  // A panel of the dock may close a moment later, and the pointer may rest then.
  if (isNeeded()) {
    timer = setTimeout(slideAway, LEAVE);
    return;
  }
  body().add('dock-leaves');
  timer = setTimeout(dropDock, reducedMotion() ? 0 : SLIDE);
}

export function leaveDock() {
  if (body().contains('dock-peek')) timer ??= setTimeout(slideAway, LEAVE);
}

function isNear({ clientX, clientY }) {
  if (clientY < innerHeight - $('#dock-zone').offsetHeight - NEAR) return false;
  const { left, right } = $('#dock-float').getBoundingClientRect();
  return clientX > left - NEAR && clientX < right + NEAR;
}

function follow(event) {
  const isShown = body().contains('dock-peek');
  if (!isShown && !hides()) return;
  if (event.clientY >= innerHeight - EDGE) {
    // A window that is moved or made larger may come down to the edge.
    if (isShown || !event.buttons || !event.target.closest?.('#windows')) showDock();
  } else if (isShown && isNear(event)) {
    if (timer) showDock();
  } else leaveDock();
}

export function initHiddenDock() {
  document.addEventListener('pointermove', follow);
  document.addEventListener('pointerdown', follow);
  document.documentElement.addEventListener('pointerleave', leaveDock);
}
