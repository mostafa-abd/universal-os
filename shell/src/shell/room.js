/**
 * Whether the menu bar and the dock keep their place on the screen. They give it up when that was
 * chosen for good, and while an app fills the screen that may have all of it.
 */
import { prefs } from '../core/prefs.js';
import { takesAll } from '../data/browsers.js';

let isFilled = false;
let isDesktopShown = false;

export const barIsAway = () => prefs.barHide || isFilled;
export const dockIsAway = () => prefs.dockHide || isFilled;
export const mayFill = (id) => takesAll(id, prefs.fillApps, prefs.fillNever);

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
  isFilled = Boolean(top) && (mayFill(top.program) || mayFill(top.key));
  isDesktopShown = desktopShown;
  drawRoom();
  return was !== isFilled;
}
