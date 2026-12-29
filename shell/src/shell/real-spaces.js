/**
 * The space of every window of a real app. It is a desktop, and in full screen a space of its own,
 * like for the windows of the shell. This is plain data. See real-windows.js for what follows.
 */
import {
  addSpace,
  currentSpace,
  enterSpace,
  isDesktop,
  removeSpace,
  spaceIndex,
} from './spaces.js';

const isThere = (space) => space != null && spaceIndex(space) >= 0;

/** Whether a window is seen while this space is on the screen. On other displays it always is. */
export const isIn = (win, space = currentSpace()) =>
  !win.minimized && (win.space == null || win.space === space);

/** The window that has the current space for itself. */
export const ownerOf = (list, space = currentSpace()) =>
  list.find((win) => win.own && win.space === space);

/** Takes the own space of a window away. Its desktop is there at once. */
function leave(win, desktop) {
  const { space, home } = win;
  Object.assign(win, { own: false, space: isDesktop(home) ? home : null });
  if (currentSpace() === space) enterSpace(win.space ?? desktop());
  removeSpace(space);
}

/**
 * Gives the windows of a new list their `space`. Those with `own` have it for themselves, and
 * `home` is the desktop they came from. `desktop()` names the desktop for new windows, and
 * `stays(win)` tells whether one belongs to the full screen app it opened over. `front` is the id
 * of the window that the user looks at while the shell has the keys, for example over the dock.
 * `isLeft` is true right after the window with the keys was closed or put away.
 * Returns the space to show now.
 */
export function assignSpaces(list, before, { desktop, stays, front, isLeft = false }) {
  const last = new Map(before.map((win) => [win.id, win]));
  const now = new Set(list.map((win) => win.id));
  const wantsOwn = (win) => win.full && !win.minimized && !win.elsewhere;

  for (const old of before) if (old.own && !now.has(old.id)) leave(old, desktop);
  for (const win of list) {
    const { space = null, home = null, own = false } = last.get(win.id) ?? {};
    Object.assign(win, { space, home, own });
    if (own && !wantsOwn(win)) leave(win, desktop);
  }
  for (const win of list) {
    const returns = last.get(win.id)?.minimized && !win.minimized;
    // Those that stay on top are seen on every desktop.
    if (win.elsewhere || win.top) win.space = null;
    else if (!isThere(win.space) || (returns && !win.own))
      win.space = !isDesktop(currentSpace()) && stays(win) ? currentSpace() : desktop();
    if (win.own || !wantsOwn(win)) continue;
    const space = addSpace(win.key);
    // With too many spaces it stays where it is, over its desktop.
    if (space) Object.assign(win, { home: win.space, space, own: true });
  }

  // A window that comes to the front by itself takes the user along. An old piece of news, from
  // before the user went to another space, does not.
  const isNew = (win) => win.own && last.has(win.id) && !last.get(win.id).own;
  const active =
    list.find((win) => win.active && !win.minimized) ??
    list.find((win) => win.id === front && isNew(win));
  const old = last.get(active?.id);
  // The compositor gives the keys to any other window when one goes. Nobody asked for that one, so
  // nobody is taken to where it is.
  const isStray = isLeft && old && !isNew(active);
  const isNews = active && !isStray && (!old?.active || isNew(active));
  return isNews && isThere(active.space) ? active.space : currentSpace();
}
