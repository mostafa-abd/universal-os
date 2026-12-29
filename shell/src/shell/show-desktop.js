import { registerActions, runAction } from '../core/actions.js';
import { isSmallScreen } from '../core/dom.js';
import { clearApps, frontApp, realWindows, returnApps } from './real-windows.js';
import { currentSpace, isDesktop, spaceIndex } from './spaces.js';
import {
  focusWindow,
  getActive,
  nearestDesktop,
  onWindowsChange,
  poses,
  repose,
  switchSpace,
  visibleWindows,
} from './windows.js';

/**
 * Show Desktop: every window of the shell sinks towards the dock until the desktop is shown no more.
 * Windows of real apps go behind the shell, see real-windows.js.
 */
const SMALL = 0.3;
let shown = false;
/** True while the windows change only because of this. */
let changing = false;
/** The window of the shell that had the keys, or null. */
let front = null;
/** The full screen space that was left for the desktop, or null. */
let origin = null;

export const desktopIsShown = () => shown;

poses.push((_id, win, box) => {
  if (!shown || win.full) return null;
  const x = innerWidth / 2 - (box.x + box.width / 2);
  const y = innerHeight - (box.y + box.height / 2);
  return `translate(${x}px, ${y}px) scale(${SMALL})`;
});

function clear() {
  front = frontApp() ? null : getActive();
  shown = changing = true;
  document.body.classList.add('desktop-shown');
  // A window in full screen has a space of its own, so the way to the desktop leads out of it.
  origin = isDesktop(currentSpace()) ? null : currentSpace();
  if (origin) switchSpace(nearestDesktop(), null);
  // The keys belong to what can be seen: the desktop, and then the window that was in front.
  else if (getActive()) focusWindow(null);
  clearApps();
  changing = false;
  repose();
}

/**
 * Brings all windows back. Without `first` the one in front is the same as before. An app's id
 * brings that app to the front, and null leaves the shell there, for what comes next.
 */
export function returnWindows(first) {
  if (!shown) return;
  shown = false;
  document.body.classList.remove('desktop-shown');
  const goal = first === undefined && spaceIndex(origin) >= 0 ? origin : null;
  const mine = front;
  const done = returnApps(goal ? null : first);
  repose();
  if (goal) return switchSpace(goal, mine ?? undefined);
  if (!mine || first) return;
  done.then(() => {
    const isFree = !shown && !getActive() && !frontApp();
    if (isFree && visibleWindows().some(([id]) => id === mine)) focusWindow(mine);
  });
}

export function toggleDesktop() {
  if (document.body.matches('.overview, .locked')) return;
  if (shown) return returnWindows();
  if (!isSmallScreen() && visibleWindows().length + realWindows().length) clear();
}

/** A click beside the windows: each goes to the dock, as with its own button. */
export function clickBeside() {
  if (document.body.matches('.overview, .locked') || isSmallScreen()) return;
  if (shown) return returnWindows();
  runAction('windows:minimize-all');
}

export function initShowDesktop() {
  registerActions({ 'desktop:show': toggleDesktop });
  let space = currentSpace();
  onWindowsChange((id) => {
    const moved = space !== currentSpace();
    space = currentSpace();
    if (!changing) returnWindows(id || moved ? null : undefined);
  });
}
