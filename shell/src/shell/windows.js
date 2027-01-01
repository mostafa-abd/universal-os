import { registerActions } from '../core/actions.js';
import { $, $$, isSmallScreen, on } from '../core/dom.js';
import { SpringValue, springs, timings } from '../core/motion.js';
import { patch } from '../core/patch.js';
import { prefs, reducedMotion } from '../core/prefs.js';
import { snapshot } from '../core/snapshot.js';
import { appName } from '../data/apps.js';
import { appOf, systemApps } from '../data/system-apps.js';
import { isAlone } from './alone.js';
import { playGenie } from './genie.js';
import { drawScene, stride } from './scene.js';
import { barIsAway, dockIsAway } from './room.js';
import {
  addSpace,
  currentSpace,
  enterSpace,
  isDesktop,
  removeSpace,
  spaceIndex,
  spaces,
} from './spaces.js';
import { layouts, zoneAt, zoneRect } from './tiling.js';
import { holdGlass, keepOldPage, morph, placeThumbs, turnPage } from './transitions.js';

const MENU_BAR = 28;
/** The room that it keeps for itself. */
const barRoom = () => (barIsAway() ? 0 : MENU_BAR);
const EDGES = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw'];

/**
 * Open windows by app id: { element, x, y, width, height, order, space, minimized, away, tile,
 * full }. An `away` window was hidden with its app, and stays out of the dock's right side.
 * A `pinned` window stays in place while the spaces slide behind it. An app with several windows
 * has ids such as `files`, `files:2` and `files:3`, see `appOf`.
 */
export const windows = new Map();
let activeId = null;
let topOrder = 10;
let renderApp = () => ({ body: '' });
const focusListeners = [];

export const setAppRenderer = (renderer) => (renderApp = renderer);
export const onWindowsChange = (listener) => focusListeners.push(listener);
export const getActive = () => activeId;
/** The app of the window in front. */
export const activeApp = () => appOf(activeId);
/** Runs when a window of this app comes to the front after one of another app. */
export function onComingBack(app, listener) {
  let last = null;
  onWindowsChange((id) => {
    const now = appOf(id);
    if (now === app && last !== app) listener();
    last = now;
  });
}

const byUse = (a, b) => b[1].order - a[1].order;
/** The windows of an app, the one used last first. */
export const windowsOf = (app) =>
  [...windows]
    .filter(([id]) => appOf(id) === app)
    .sort(byUse)
    .map(([id]) => id);
/** The apps with windows, the one used last first. */
export const ownApps = () => [...new Set([...windows].sort(byUse).map(([id]) => appOf(id)))];
/** What tells the windows of an app apart, for lists of them. It is safe for markup. */
export const windowName = (id) =>
  windowsOf(appOf(id)).length > 1 ? windows.get(id).title : appName(id);

/** Apps with windows that the compositor draws. See real-windows.js. */
let real = { isReal: () => false };
export const setRealApps = (apps) => (real = apps);
/** Not on any desktop: in the dock, or hidden. */
export const isOut = (win) => Boolean(win.minimized || win.away);

/** Whether someone can look at a window now. Apps that watch the computer rest otherwise. */
export function isSeen(id) {
  const win = windows.get(id);
  return (
    win &&
    !isOut(win) &&
    !win.element.hidden &&
    !document.hidden &&
    !document.body.classList.contains('locked') &&
    $('#power').hidden
  );
}
const announce = () => focusListeners.forEach((listener) => listener(activeId));

/**
 * Mission Control, Stage Manager and Show Desktop move windows without changing where they
 * belong. Each adds a function here that returns a transform, or null to leave a window alone.
 */
export const poses = [];

export function desktopArea() {
  const dock = dockIsAway() ? 0 : parseFloat(getComputedStyle($('#dock')).height) + 6;
  const bar = barRoom();
  return { x: 0, y: bar, width: innerWidth, height: innerHeight - bar - dock };
}

/* ---------- Drawing ---------- */

/** `whose` names the actions: "window" for windows of the shell, "real" for those of real apps. */
export const trafficLights = (id, whose = 'window') => `<div class="lights">
  <button class="close" ${on(`${whose}:close`, id)} aria-label="Close"><svg viewBox="0 0 12 12"><path d="m3.300 3.300 5.400 5.400m0-5.400-5.400 5.400"/></svg></button>
  <button class="minimize" ${on(`${whose}:minimize`, id)} aria-label="Minimize"><svg viewBox="0 0 12 12"><path d="M2.600 6h6.800"/></svg></button>
  <button class="zoom" ${on(whose === 'real' ? 'real:zoom' : 'window:fill', id)} aria-label="${whose === 'real' ? 'Exit Full Screen' : 'Fill'}"><svg viewBox="0 0 12 12"><path class="solid" d="M3.200 7.200V3.200h4zM8.800 4.800v4h-4z"/></svg></button>
</div>`;

/** The empty frame of a window. The parts are filled in by `renderWindow`. */
const frame = (id, view) => `
  ${view.sidebar ? `<aside class="sidebar"><header class="bar">${trafficLights(id)}<span class="grow"></span><div class="part" data-part="sidebarTools"></div></header><div class="part" data-part="sidebar"></div></aside>` : ''}
  ${view.middle ? '<section class="middle" data-part="middle"></section>' : ''}
  <div class="pane">
    <header class="bar">${view.sidebar ? '' : trafficLights(id)}<div class="part" data-part="bar"></div></header>
    <div class="part" data-part="strip"></div>
    <div class="body" data-scroll="body" data-part="body"></div>
    <div class="part" data-part="footer"></div>
  </div>
  ${EDGES.map((edge) => `<span class="edge ${edge}" data-edge="${edge}"></span>`).join('')}`;

/**
 * Draws a window from its app's view. Only what changed is touched. When the view shows
 * another page, the old one leaves and the new one arrives. See `transitions.js`. Another
 * tab is there at once, at the place where it was left. See `tabs.js`.
 */
export function renderWindow(id) {
  const win = windows.get(id);
  if (!win) return;
  const { element } = win;
  const view = renderApp(id);
  const title = view.title ?? appName(id);
  const heading =
    view.heading ??
    `<div class="title"><b${view.isGiven ? ' dir="auto" translate="no"' : ''}>${title}</b>${view.subtitle ? `<small>${view.subtitle}</small>` : ''}</div>`;
  const parts = {
    sidebarTools: view.sidebarTools ?? '',
    sidebar: view.sidebar ?? '',
    middle: view.middle ?? '',
    bar: `${view.leading ?? ''}${heading}<span class="grow"></span>${view.tools ?? ''}`,
    strip: view.strip ?? '',
    body: view.body,
    footer: view.footer ?? '',
  };
  const shape = [view.className, Boolean(view.sidebar), Boolean(view.middle)].join();
  const page = view.page ?? title;
  const isNew = win.shape !== shape;
  const swaps = !isNew && win.tab !== view.tab && ![win.tab, view.tab].includes('overview');
  const turns = !isNew && !swaps && win.page !== page;
  const inRow = turns && view.row && view.row === win.row;
  const direction = inRow ? Math.sign(view.place - win.place) : 0;

  if (isNew) {
    element.className = `window ${view.className ?? ''}`;
    element.innerHTML = frame(id, view);
  }
  for (const node of $$('[data-part]', element)) {
    const html = parts[node.dataset.part];
    if (node.dataset.part === 'body' && swaps) {
      node.innerHTML = html;
      node.scrollTop = view.scroll ?? 0;
    } else if (node.dataset.part === 'body' && turns) {
      const old = keepOldPage(node);
      node.innerHTML = html;
      // The next week opens at the same hour. Any other page opens at its top.
      if (!direction) node.scrollTop = 0;
      if (old) turnPage(node, old, direction);
    } else patch(node, html);
  }
  Object.assign(win, { shape, page, title, tab: view.tab, row: view.row, place: view.place });
  updateClasses(id);
  placeThumbs(element);
  // For what markup cannot say, such as the text in a field.
  view.ready?.(element);
  if (!swaps) return;
  // The page can have got its text only now.
  $('[data-part="body"]', element).scrollTop = view.scroll ?? 0;
  const list = $('.middle [data-scroll]', element);
  if (list) list.scrollTop = view.listScroll ?? 0;
}

export const renderAllWindows = () => windows.forEach((_, id) => renderWindow(id));

function updateClasses(id) {
  const { element, full } = windows.get(id);
  element.classList.toggle('inactive', id !== activeId);
  element.classList.toggle('full', full || isSmallScreen());
}

function place(win, id) {
  const { element } = win;
  const area = desktopArea();
  const poseFor = (box) => {
    for (const pose of poses) {
      const transform = pose(id, win, box);
      if (transform) return transform;
    }
    return '';
  };
  if (win.full || isSmallScreen()) {
    const small = isSmallScreen();
    Object.assign(element.style, {
      left: 0,
      top: small ? `${area.y}px` : 0,
      width: '100%',
      height: `${small ? area.height : innerHeight}px`,
      zIndex: win.order,
      // Mission Control makes a window in full screen small too.
      transform: poseFor(win),
    });
    frost(element, 0, small ? area.y : 0);
    return;
  }
  const box = win.tile ? zoneRect(win.tile, area) : win;
  if (!win.tile) {
    win.width = Math.min(win.width, area.width - 12);
    win.height = Math.min(win.height, area.height - 8);
    win.x = Math.max(110 - win.width, Math.min(win.x, area.width - 110));
    win.y = Math.max(area.y, Math.min(win.y, area.height));
  }
  Object.assign(element.style, {
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    zIndex: win.order,
    transform: poseFor(box),
  });
  if (!win.held) frost(element, box.x, box.y);
}

/** Shows the piece of the frosted wallpaper that lies behind this window. */
function frost(element, x, y) {
  const glass = $('.sidebar, .calculator .pane', element);
  if (glass) glass.style.backgroundPosition = `0 0, ${-x}px ${-y}px`;
}

export const placeAllWindows = () => windows.forEach(place);

const LIGHT = 40;
let poseTimer;

/** Moves every window to its new pose with a spring. A new call takes over smoothly. */
export function repose() {
  const layer = $('#windows');
  layer.classList.add('posing');
  placeAllWindows();
  clearTimeout(poseTimer);
  // Without their wide shadow the windows move with less work. Painting them without it takes
  // a moment, so they set off first and lose it on the way.
  poseTimer = setTimeout(() => {
    layer.classList.add('light');
    poseTimer = setTimeout(
      () => layer.classList.remove('posing', 'light'),
      timings.overview.duration - LIGHT,
    );
  }, LIGHT);
}

/* ---------- Spaces ---------- */

const leavingSpaces = [];
const position = new SpringValue(0, springs.space, drawSpaces, settleSpaces);

const offsetOf = (win) => (win.pinned ? 0 : spaceIndex(win.space) - position.value);
const isShown = (win) => !isOut(win) && Math.abs(offsetOf(win)) < 0.999;

/** Whatever else moves with the row of spaces: gets the place in the row, and the width of a space. */
const spaceDrawers = [];
export const onDrawSpaces = (draw) => spaceDrawers.push(draw);

/** Draws the row of spaces at any point, also halfway between two of them. */
function drawSpaces(value) {
  drawScene(value);
  spaceDrawers.forEach((draw) => draw(value, stride()));
  for (const win of windows.values()) {
    const offset = offsetOf(win);
    win.element.hidden = !isShown(win);
    win.element.style.translate = offset ? `${offset * stride()}px` : '';
  }
}

function settleSpaces() {
  for (const id of leavingSpaces.splice(0)) if (id !== currentSpace()) removeSpace(id);
  position.jump(spaceIndex(currentSpace()));
  windows.forEach((win) => (win.pinned = false));
  drawSpaces(position.value);
}

/** Ends a slide at once, for example before Mission Control measures the windows. */
export const finishSpaceSlide = () => position.stop(spaceIndex(currentSpace()));

function slideToCurrent() {
  if (reducedMotion()) finishSpaceSlide();
  else position.to(spaceIndex(currentSpace()));
}

const topWindowOf = (space) =>
  [...windows].filter(([, win]) => !isOut(win) && win.space === space).sort(byUse)[0]?.[0];

export function switchSpace(space, focus = topWindowOf(space)) {
  if (spaceIndex(space) < 0) return;
  enterSpace(space);
  focusWindow(focus);
  slideToCurrent();
}

export function stepSpace(step) {
  const next = spaces[spaceIndex(currentSpace()) + step];
  if (next) switchSpace(next.id);
}

/** Lets the row of spaces follow a finger. `amount` is part of one space. */
export function dragSpaces(amount) {
  const at = position.value + amount;
  position.pause(Math.max(0, Math.min(spaces.length - 1, at)));
}

/** The finger left: the row goes on to the next space, or back to where it was. */
export function dropSpaces(step) {
  const next = spaces[spaceIndex(currentSpace()) + step];
  if (next) switchSpace(next.id);
  else slideToCurrent();
}

/** New windows open on a desktop, never on top of a full screen app. */
export function nearestDesktop() {
  for (let i = spaceIndex(currentSpace()); i >= 0; i--) if (!spaces[i].app) return spaces[i].id;
  return spaces.find((space) => !space.app).id;
}

export function deleteSpace(id) {
  const wasCurrent = id === currentSpace();
  const heir = removeSpace(id);
  if (!heir) return;
  windows.forEach((win) => win.space === id && (win.space = heir));
  real.move?.(id, heir);
  position.stop(spaceIndex(currentSpace()));
  if (wasCurrent) focusWindow(topWindowOf(heir));
}

/* ---------- Focus and life cycle ---------- */

export function focusWindow(id) {
  const win = windows.get(id);
  if (win && !isOut(win) && win.space !== currentSpace()) {
    real.prefer?.(win.space);
    return switchSpace(win.space, id);
  }
  activeId = win && !isOut(win) ? id : null;
  if (activeId) win.order = ++topOrder;
  windows.forEach((other, key) => {
    const appears = other.element.hidden && isShown(other);
    other.element.hidden = !isShown(other);
    updateClasses(key);
    if (appears) placeThumbs(other.element);
  });
  document.body.classList.toggle('has-full-window', !isDesktop(currentSpace()));
  announce();
  placeAllWindows();
}

/** Windows of this space, front window first. */
export const visibleWindows = () =>
  [...windows].filter(([, win]) => !isOut(win) && win.space === currentSpace()).sort(byUse);

/**
 * One that is on its way to the dock is no longer meant, and neither is one that lies under an app:
 * the app is what was in front of it.
 */
const focusNext = () =>
  focusWindow(visibleWindows().find(([id, win]) => !win.leaving && !real.isUnder?.(id))?.[0]);

function restoreWindow(id) {
  const win = windows.get(id);
  const from = win.leaving ? null : dockTarget(id);
  win.minimized = win.leaving = win.full = false;
  win.space = nearestDesktop();
  win.element.getAnimations().forEach((animation) => animation.cancel());
  // It comes back the way it left.
  if (win.wasFull) {
    enterSpace(win.space);
    finishSpaceSlide();
    takeSpace(win, id);
    win.wasFull = false;
  }
  focusWindow(id);
  if (!from) {
    // Called back on its way to the dock: its picture was going there, and it was hidden meanwhile.
    win.element.style.visibility = '';
    $('#genie').hidden = true;
    return;
  }
  const release = holdGlass();
  playMinimize(win, from, true).finally(() => {
    win.element.style.visibility = '';
    release();
  });
}

/** Where a window was the last time, and what to do when one closes. See snap.js. */
export const memory = { recall: () => null, keep: () => {} };

/** Opens an app: its window that was used last, or a first one. Minimized ones stay if they can. */
export function openWindow(id) {
  if (real.isReal(id)) return real.open(id);
  const own = windowsOf(id);
  openOwnWindow(own.find((one) => !windows.get(one).minimized) ?? own[0] ?? id);
}

/** One certain window of an app that has several. */
export const showWindow = (id) => windows.has(id) && openOwnWindow(id);

/** Opens one more window of an app that can have several. `prepare(id)` runs before it is drawn. */
export function newWindow(app, prepare) {
  let id = app;
  for (let i = 2; windows.has(id); i++) id = `${app}:${i}`;
  prepare(id);
  openOwnWindow(id);
}

/** Where the window of an app opens when `others` are open already. */
export function firstBox(id, others = 0) {
  const area = desktopArea();
  const [idealWidth, idealHeight] = systemApps[appOf(id)]?.size ?? [560, 420];
  const width = Math.min(idealWidth, area.width - 24);
  const height = Math.min(idealHeight, area.height - 16);
  const beside = innerWidth > 1180 && width < 860 ? Math.min(400, area.width - width - 120) : 0;
  const x = Math.max((area.width - width) / 2, beside);
  const y = area.y + Math.max(8, (area.height - height) * 0.32);
  return stepped({ x, y, width, height }, others);
}

/** The place of the next window, so that the ones behind it can still be seen. */
export function stepped({ x, y, width, height }, steps) {
  const area = desktopArea();
  return {
    x: Math.min(x + steps * 24, Math.max(x, area.width - width)),
    y: Math.min(y + steps * 24, Math.max(y, area.y + area.height - height)),
    width,
    height,
  };
}

/** A window that was hidden grows out of the icon of its app. */
function growOut(id) {
  const win = windows.get(id);
  if (win.full || win.element.hidden) return;
  win.picture = null;
  playMinimize(win, dockTarget(id), true);
}

function openOwnWindow(id) {
  const existing = windows.get(id);
  // An app that was hidden comes back with all of its windows.
  const others = windowsOf(appOf(id));
  const back = others.filter((one) => windows.get(one).away);
  for (const one of others) windows.get(one).away = false;
  if (existing) {
    if (existing.minimized || existing.leaving) return restoreWindow(id);
    focusWindow(id);
    return back.forEach(growOut);
  }

  const element = document.createElement('section');
  element.dataset.window = id;
  element.dataset.of = appOf(id);
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-label', appName(id));
  windows.set(id, {
    element,
    order: 0,
    space: nearestDesktop(),
    ...firstBox(id, windows.size),
  });
  // Another window of the same app opens as large as the last one, and a little beside it.
  const last = others.length && boxOf(windows.get(others[0]));
  Object.assign(windows.get(id), last ? stepped(last, 1) : memory.recall(id));
  $('#windows').append(element);
  renderWindow(id);
  // Hears of it right now: a window that opens under real apps begins when it can be seen.
  const win = windows.get(id);
  win.isNew = true;
  focusWindow(id);
  win.isNew = false;
  if (element.getAnimations().length) return;
  // The installation after the start from a medium is all there is, so it does not come from anywhere.
  if (!reducedMotion() && !isAlone()) {
    // Two animations: while opacity runs, the browser cannot blur behind the sidebar.
    element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 110 });
    element.animate([{ scale: 0.86 }, { scale: 1 }], timings.window);
  }
}

/** Where a window is, or null when it fills the screen. */
export function boxOf({ full, tile, x, y, width, height }) {
  if (full || isSmallScreen()) return null;
  return tile ? zoneRect(tile, desktopArea()) : { x, y, width, height };
}

/** Opens a window at once where another one was: `at` is a box, or "full", or nothing. */
export function openInPlace(id, at) {
  if (windows.has(id))
    Object.assign(windows.get(id), { minimized: false, away: false, leaving: false });
  else openOwnWindow(id);
  const win = windows.get(id);
  win.element.getAnimations().forEach((animation) => animation.cancel());
  win.element.style.visibility = '';
  if (at === 'full' && !win.full) takeSpace(win, id);
  else if (at && at !== 'full' && !win.full) Object.assign(win, at, { tile: null });
  focusWindow(id);
  finishSpaceSlide();
}

export function moveWindow(id, x, y) {
  const win = windows.get(id);
  Object.assign(win, { x, y, tile: null });
  place(win, id);
}

/** Takes a window away at once, as another one is already in its place. */
export function dropWindow(id) {
  const win = windows.get(id);
  if (!win) return;
  windows.delete(id);
  clearTimeout(win.spaceTimer);
  win.element.remove();
  if (win.full) {
    if (currentSpace() === win.space) enterSpace(isDesktop(win.home) ? win.home : nearestDesktop());
    removeSpace(win.space);
    finishSpaceSlide();
  }
  focusWindow(null);
}

/** By app: returns true to keep the window open, for example to ask about unsaved text first. */
const guards = new Map();
export const guardClose = (id, holds) => guards.set(id, holds);

export function closeWindow(id) {
  if (real.isReal(id)) return real.close(id);
  const win = windows.get(id);
  if (!win || guards.get(id)?.()) return;
  memory.keep(appOf(id), win);
  windows.delete(id);
  if (win.full) {
    leavingSpaces.push(win.space);
    // The window fades where it is, and its desktop is already behind it.
    if (currentSpace() === win.space) enterSpace(isDesktop(win.home) ? win.home : nearestDesktop());
    finishSpaceSlide();
  }
  focusNext();
  if (reducedMotion()) return win.element.remove();
  win.element.style.pointerEvents = 'none';
  win.element
    .animate([{}, { scale: 0.9, opacity: 0 }], {
      duration: 170,
      easing: 'cubic-bezier(.4,0,1,1)',
      fill: 'forwards',
    })
    .finished.catch(() => {})
    .then(() => win.element.remove());
}

/** Closes all windows of an app. */
export function closeApp(id) {
  if (real.isReal(id)) return real.close(id);
  windowsOf(id).forEach(closeWindow);
}

/* ---------- Hide ---------- */

/** Hidden windows keep their place and come back from the dock, all at once. */
function hideApp(id) {
  if (real.isReal(id)) return real.minimize(id);
  windowsOf(appOf(id)).forEach(hideWindow);
}

function hideWindow(id) {
  const win = windows.get(id);
  if (!win || isOut(win) || win.leaving) return;
  // A full screen app keeps its space, so only the view goes back to the desktop.
  if (win.full) return switchSpace(isDesktop(win.home) ? win.home : nearestDesktop());
  const hide = () => {
    win.away = true;
    focusNext();
  };
  if (reducedMotion() || win.element.hidden) return hide();
  win.element
    .animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: 'ease-in' })
    .finished.then(hide, hide);
}

function hideOthers(id) {
  for (const key of ownApps()) if (key !== appOf(id)) hideApp(key);
}

function showAll() {
  const front = activeId;
  windows.forEach((win) => (win.away = false));
  focusWindow(front ?? visibleWindows()[0]?.[0]);
}

/* ---------- Minimize ---------- */

/** A picture of the window, taken early when the pointer reaches the window buttons. */
function preparePicture(id) {
  const win = windows.get(id);
  if (!win || win.minimized || prefs.reduceGlass || isSmallScreen()) return null;
  if (performance.now() - (win.pictureTime ?? -9999) > 1500) {
    const time = (win.pictureTime = performance.now());
    win.nextPicture = snapshot(win.element).catch(() => null);
    win.nextPicture.then((picture) => win.pictureTime === time && (win.readyPicture = picture));
  }
  return win.nextPicture;
}

/** Where a window goes in the dock: its own place, or the icon of its app. */
function dockTarget(id) {
  const button =
    $(`#dock [data-minimized="${id}"]`) ??
    $(`#dock [data-action="dock:open"][data-value="${appOf(id)}"]`);
  if (!button) return null;
  const box = button.getBoundingClientRect();
  if (document.body.matches('.dock-hides, .has-full-window')) return box;
  // The dock may still be on its way in. Aim at the place where it will stop.
  const { m42 } = new DOMMatrix(getComputedStyle($('#dock-float')).transform);
  return new DOMRect(box.x, box.y - m42, box.width, box.height);
}

function playMinimize(win, icon, reverse = false) {
  if (reducedMotion() || !icon) return Promise.resolve();
  const { element } = win;
  const box = {
    left: element.offsetLeft,
    top: element.offsetTop,
    width: element.offsetWidth,
    height: element.offsetHeight,
  };
  if (win.picture && prefs.minimizeEffect === 'genie' && !prefs.reduceGlass) {
    const target = {
      x: icon.left + icon.width / 2,
      width: icon.width * 0.8,
      bottom: icon.top + icon.height * 0.6,
    };
    element.style.visibility = 'hidden';
    const canvas = $('#genie');
    return playGenie(canvas, win.picture, box, target, { reverse }).then(() => {
      canvas.hidden = true;
    });
  }
  const x = icon.left + icon.width / 2 - box.left - box.width / 2;
  const y = icon.top + icon.height / 2 - box.top - box.height / 2;
  return element
    .animate(
      [
        { transform: 'none', opacity: 1 },
        { opacity: 1, offset: 0.7 },
        { transform: `translate(${x}px,${y}px) scale(${icon.width / box.width})`, opacity: 0 },
      ],
      {
        duration: 320,
        easing: 'cubic-bezier(.45,0,.15,1)',
        direction: reverse ? 'reverse' : 'normal',
        fill: reverse ? 'none' : 'forwards',
      },
    )
    .finished.catch(() => {});
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const minimizeWindow = (id) => (real.isReal(id) ? real.minimize(id) : minimizeOwn(id));

/** All windows of the shell in this space. Answers with their ids. */
export function minimizeOwnWindows() {
  const ids = visibleWindows().map(([id]) => id);
  ids.forEach(minimizeOwn);
  return ids;
}

/** Hides the same windows together, without a way to the dock for each. Answers with their ids. */
export function hideOwnWindows() {
  const shown = visibleWindows().filter(([, win]) => !win.full);
  if (!shown.length) return [];
  const hide = () => {
    for (const [, win] of shown) win.away = true;
    focusNext();
  };
  const fades = reducedMotion()
    ? []
    : shown.map(
        ([, { element }]) =>
          element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: 'ease-in' })
            .finished,
      );
  if (fades.length) Promise.allSettled(fades).then(hide);
  else hide();
  return shown.map(([id]) => id);
}

async function minimizeOwn(id) {
  const win = windows.get(id);
  if (!win || win.leaving || win.minimized) return;
  win.leaving = true;
  win.picture = reducedMotion() ? null : await Promise.race([preparePicture(id), wait(220)]);
  const isLeaving = () => windows.get(id) === win && win.leaving;
  if (!isLeaving()) return;
  // A full screen window goes straight to the dock, over the desktop it belongs to.
  win.wasFull = win.full;
  if (win.full) {
    leaveSpace(win);
    document.body.classList.remove('has-full-window', 'menu-peek');
  }
  const release = holdGlass();
  announce();
  await playMinimize(win, dockTarget(id)).catch(() => {});
  release();
  if (!isLeaving()) return;
  win.leaving = win.full = false;
  win.minimized = true;
  win.element.hidden = true;
  win.element.style.visibility = '';
  win.element.getAnimations().forEach((animation) => animation.cancel());
  focusNext();
}

/* ---------- Size and tiles ---------- */

/** Gives a window another size, with its last picture if that still shows how it looks. */
function resize(win, change) {
  const { element, readyPicture } = win;
  const fresh =
    readyPicture &&
    performance.now() - win.pictureTime < 8000 &&
    Math.abs(
      readyPicture.width / readyPicture.height - element.offsetWidth / element.offsetHeight,
    ) < 0.01;
  win.readyPicture = win.pictureTime = undefined;
  morph(element, fresh ? readyPicture : null, change);
}

/** Gives a window a space of its own, next to its desktop. The desktop stays behind it. */
function takeSpace(win, id) {
  if (position.moving) finishSpaceSlide();
  const space = addSpace(id);
  if (!space) return false;
  Object.assign(win, { home: win.space, space, full: true, pinned: true });
  enterSpace(space);
  // The window covers the desktop at the end. Only then the space really changes.
  clearTimeout(win.spaceTimer);
  win.spaceTimer = setTimeout(() => {
    if (win.pinned && !position.moving) finishSpaceSlide();
  }, timings.space.duration);
  return true;
}

/** Puts a full screen window back on its desktop, which is there at once. Nothing slides. */
function leaveSpace(win) {
  clearTimeout(win.spaceTimer);
  leavingSpaces.push(win.space);
  win.space = isDesktop(win.home) ? win.home : nearestDesktop();
  enterSpace(win.space);
  finishSpaceSlide();
}

function toggleFull(id) {
  if (real.isReal(id)) return real.toggleFull(id);
  const win = windows.get(id);
  if (!win || win.leaving || isSmallScreen()) return;
  resize(win, () => {
    if (win.full) {
      win.full = false;
      leaveSpace(win);
    } else if (!takeSpace(win, id)) return;
    focusWindow(id);
  });
}

/**
 * The green button, and two clicks on the title bar: the window fills the space between the menu bar
 * and the dock, and comes back to where it was. Out of the full screen it leads to the desktop.
 */
function toggleFill(id) {
  const win = windows.get(id);
  if (!win || win.leaving || isSmallScreen()) return;
  if (win.full) return toggleFull(id);
  resize(win, () => {
    win.tile = win.tile === 'fill' ? null : 'fill';
    focusWindow(id);
  });
}

export function tileWindow(id, zone) {
  const win = windows.get(id);
  // A menu can still be open after its window was closed.
  if (!win) return;
  resize(win, () => {
    if (win.full) {
      win.full = false;
      leaveSpace(win);
    }
    win.tile = zone;
    focusWindow(id);
  });
}

/** For a window whose content takes another shape. `least` is the smallest size that works. */
export function sizeWindow(id, [width, height], least) {
  const win = windows.get(id);
  if (!win) return;
  const change = () => {
    const area = desktopArea();
    const x = win.x + (win.width - width) / 2;
    Object.assign(win, {
      width,
      height,
      least,
      x: Math.max(12, Math.min(x, area.width - width - 12)),
    });
    place(win, id);
  };
  if (!win.order || win.full || win.tile) change();
  else resize(win, change);
}

function centerWindow(id) {
  const win = windows.get(id);
  if (!win || win.full) return;
  resize(win, () => {
    const area = desktopArea();
    win.tile = null;
    win.x = (area.width - win.width) / 2;
    win.y = area.y + (area.height - win.height) / 2;
    focusWindow(id);
  });
}

function arrange(layout, id) {
  if (!windows.has(id)) return;
  const order = [
    id,
    ...visibleWindows()
      .map(([key]) => key)
      .filter((key) => key !== id),
  ];
  layouts[layout].forEach((zone, i) => order[i] && tileWindow(order[i], zone));
  focusWindow(id);
}

/* ---------- Green button menu ---------- */

const picture = (rects) =>
  `<svg viewBox="0 0 24 18" aria-hidden="true"><rect x="1" y="1" width="22" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="1.500"/>${rects
    .map(
      ([x, y, w, h, faint]) =>
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.200" fill="currentColor" opacity="${faint ? 0.35 : 1}"/>`,
    )
    .join('')}</svg>`;

export { picture as tilePicture };

const tileButton = (zone, label, rects) =>
  `<button ${on('tile', zone)} aria-label="${label}" title="${label}">${picture(rects)}</button>`;
const layoutButton = (layout, label, rects) =>
  `<button ${on('arrange', layout)} aria-label="${label}" title="${label}">${picture(rects)}</button>`;

let tileTimer;
let tileTarget;

function showTileMenu(button) {
  tileTarget = button.dataset.value;
  const menu = $('#tile-menu');
  menu.innerHTML = `<h4>Move &amp; Resize</h4><div>
    ${tileButton('left', 'Left', [[3, 3, 8, 12]])}${tileButton('right', 'Right', [[13, 3, 8, 12]])}
    ${tileButton('top', 'Top', [[3, 3, 18, 5]])}${tileButton('bottom', 'Bottom', [[3, 10, 18, 5]])}</div>
    <hr><h4>Fill &amp; Arrange</h4><div>
    ${layoutButton('fill', 'Fill', [[3, 3, 18, 12]])}
    ${layoutButton('halves', 'Left and right', [
      [3, 3, 8, 12],
      [13, 3, 8, 12, true],
    ])}
    ${layoutButton('leftAndQuarters', 'Left and quarters', [
      [3, 3, 8, 12],
      [13, 3, 8, 5, true],
      [13, 10, 8, 5, true],
    ])}
    ${layoutButton('quarters', 'Quarters', [
      [3, 3, 8, 5],
      [13, 3, 8, 5, true],
      [3, 10, 8, 5, true],
      [13, 10, 8, 5, true],
    ])}</div>
    <div>${tileButton('leftThird', 'Left third', [[3, 3, 5, 12]])}
    ${tileButton('middleThird', 'Middle third', [[9.5, 3, 5, 12]])}
    ${tileButton('rightThird', 'Right third', [[16, 3, 5, 12]])}
    ${layoutButton('wideAndThird', 'Two thirds and one third', [
      [3, 3, 11.5, 12],
      [16, 3, 5, 12, true],
    ])}</div>
    <hr><button class="row" ${on('window:zoom', tileTarget)}>Full Screen</button>`;
  menu.hidden = false;
  const box = button.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(box.left - 26, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${box.bottom + 9}px`;
}

const hideTileMenu = () => ($('#tile-menu').hidden = true);

/* ---------- Pointer ---------- */

/** The lights lag behind a dragged window, then spring back. */
function swingLights(element, dx) {
  const lights = $('.lights', element);
  lights.style.setProperty('--pull', `${Math.max(-7, Math.min(7, -dx * 0.5))}px`);
}

function startPointer(event) {
  const element = event.target.closest('.window');
  if (!element) return;
  const id = element.dataset.window;
  const win = windows.get(id);
  if (!win) return;
  if (activeId !== id) focusWindow(id);
  const edge = event.target.closest('.edge')?.dataset.edge;
  const blocked = event.target.closest('button, input, select, textarea, [contenteditable]');
  if (blocked || win.full || isSmallScreen() || !(edge || event.target.closest('.bar'))) return;

  const start = {
    px: event.clientX,
    py: event.clientY,
    x: win.x,
    y: win.y,
    w: win.width,
    h: win.height,
  };
  const preview = $('#tile-preview');
  let zone = null;
  let lastX = event.clientX;
  let restored = !win.tile;
  element.setPointerCapture(event.pointerId);

  win.held = true;
  const move = (e) => {
    const dx = e.clientX - start.px;
    const dy = e.clientY - start.py;
    if (edge) {
      if (win.tile) return;
      const [minWidth, minHeight] = win.least ?? [440, 280];
      if (edge.includes('e')) win.width = Math.max(minWidth, start.w + dx);
      if (edge.includes('s')) win.height = Math.max(minHeight, start.h + dy);
      if (edge.includes('w')) {
        win.width = Math.max(minWidth, start.w - dx);
        win.x = start.x + start.w - win.width;
      }
      if (edge.includes('n')) {
        win.height = Math.max(minHeight, Math.min(start.h - dy, start.y + start.h - barRoom()));
        win.y = start.y + start.h - win.height;
      }
      return place(win, id);
    }
    if (!restored) {
      if (Math.hypot(dx, dy) < 6) return;
      // A tiled window returns to its own size, centred under the pointer.
      win.tile = null;
      real.loosen?.(id);
      start.x = win.x = e.clientX - win.width / 2 - dx;
      start.y = win.y = e.clientY - 20 - dy;
      restored = true;
    }
    win.x = start.x + dx;
    win.y = start.y + dy;
    place(win, id);
    swingLights(element, e.clientX - lastX);
    lastX = e.clientX;
    zone = zoneAt(e.clientX, e.clientY, desktopArea());
    preview.hidden = !zone;
    if (zone) {
      const box = zoneRect(zone, desktopArea());
      preview.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px`;
    }
  };
  const end = () => {
    win.held = false;
    place(win, id);
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', end);
    element.removeEventListener('pointercancel', end);
    swingLights(element, 0);
    preview.hidden = true;
    if (zone) tileWindow(id, zone);
  };
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', end);
  element.addEventListener('pointercancel', end);
}

export function initWindows() {
  document.addEventListener('pointerdown', startPointer);
  document.addEventListener('dblclick', (event) => {
    const bar = event.target.closest('.window .bar');
    if (!bar || event.target.closest('button, input')) return;
    toggleFill(bar.closest('.window').dataset.window);
  });
  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch' || isSmallScreen()) return;
    clearTimeout(tileTimer);
    const lights = event.target.closest('.lights');
    if (lights) preparePicture(lights.closest('.window').dataset.window);
    const zoom = event.target.closest('.lights .zoom');
    const menu = $('#tile-menu');
    if (zoom && menu.hidden)
      tileTimer = setTimeout(() => zoom.isConnected && showTileMenu(zoom), 450);
    else if (!menu.hidden && !zoom && !event.target.closest('#tile-menu')) {
      tileTimer = setTimeout(hideTileMenu, 260);
    }
  });
  addEventListener('resize', () => {
    placeAllWindows();
    finishSpaceSlide();
  });

  registerActions({
    'window:open': openWindow,
    'window:show': showWindow,
    'window:close': closeWindow,
    'window:minimize': minimizeWindow,
    'window:hide': hideApp,
    'window:hide-others': hideOthers,
    'window:show-all': showAll,
    'window:center': centerWindow,
    'window:tile': (pair) => {
      const [id, zone] = pair.split('=');
      tileWindow(id, zone || null);
    },
    'window:fill': (id) => (hideTileMenu(), clearTimeout(tileTimer), toggleFill(id)),
    'window:zoom': (id) => (hideTileMenu(), clearTimeout(tileTimer), toggleFull(id)),
    'space:step': (step) => stepSpace(Number(step)),
    tile: (zone) => (hideTileMenu(), tileWindow(tileTarget, zone)),
    arrange: (layout) => (hideTileMenu(), arrange(layout, tileTarget)),
  });
}
