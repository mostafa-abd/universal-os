/**
 * Whether the menu bar and the dock keep their place on the screen. They give it up when that was
 * chosen for good, and while an app fills the screen that may have all of it.
 */
import { prefs, setPref } from '../core/prefs.js';
import { takesAll } from '../data/browsers.js';

let isFilled = false;
let isDesktopShown = false;

export const barIsAway = () => prefs.barHide || isFilled;
export const dockIsAway = () => prefs.dockHide || isFilled;
export const screenIsFilled = () => isFilled;
export const mayFill = (id) => takesAll(id, prefs.fillApps, prefs.fillNever);
const mayFillWith = (win) => mayFill(win.program) || mayFill(win.key);
/** Whether this window has all of the screen, or gets it as soon as it can be seen. */
export const fillsAll = (win) => Boolean(win.maximized) && mayFillWith(win);

export function drawRoom() {
  const { classList } = document.body;
  // On the bare desktop they are there, although the app comes back to all of the screen.
  const isAway = isFilled && !isDesktopShown;
  classList.toggle('bar-hides', prefs.barHide || isAway);
  classList.toggle('dock-hides', prefs.dockHide || isAway);
}

/** `list` is from the back to the front. Says whether the free area is another one now. */
export function followFilling(list, desktopShown) {
  const was = isFilled;
  const top = list.findLast((win) => win.maximized && !win.elsewhere);
  isFilled = Boolean(top) && mayFillWith(top);
  isDesktopShown = desktopShown;
  drawRoom();
  return was !== isFilled;
}

/** An app that is closed keeps what it did last. Full screen says nothing about how it opens. */
export function rememberFilling(list) {
  const isKept = (key) => !list.some((win) => win.key === key && !win.full);
  const now = list.filter(fillsAll).map((win) => win.key);
  const filled = [...new Set([...prefs.filled.filter(isKept), ...now])].slice(-30);
  if (filled.join() !== prefs.filled.join()) setPref('filled', filled);
}

/** Whether an app without a window will fill the screen when it opens. */
export const willFill = (key) => prefs.filled.includes(key) && mayFill(key);
