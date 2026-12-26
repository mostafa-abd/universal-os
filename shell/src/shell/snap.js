/**
 * Windows side by side: with the arrow keys, from the menu of a window, and several at once. The
 * same words work for windows of the shell, which the page places, and for those of real apps,
 * which the compositor places. Its zones are in system/src/placing.rs.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, isSmallScreen, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, onSystem, system } from '../core/system.js';
import { appName } from '../data/apps.js';
import { showContextMenu } from './context-menu.js';
import { item, line, submenu } from './menu.js';
import { notify } from './notifications.js';
import {
  allRealWindows,
  frontApp,
  keepApp,
  onRealWindows,
  realWindows,
  sendRealWindow,
} from './real-windows.js';
import {
  addSpace,
  currentSpace,
  hasOwnName,
  isDesktop,
  MAX_SPACES,
  spaceName,
  spaces,
} from './spaces.js';
import { layouts, nextZone, restBeside, zones } from './tiling.js';
import {
  deleteSpace,
  desktopArea,
  focusWindow,
  getActive,
  memory,
  switchSpace,
  tilePicture,
  tileWindow,
  visibleWindows,
  windows,
} from './windows.js';

/** The window of a real app in front of everything, or null. */
const realFront = () => {
  const win = frontApp() && realWindows().at(-1);
  return (win && allRealWindows().find(({ id }) => id === win.id)) || null;
};
const realById = (id) => allRealWindows().find((win) => win.id === Number(id));
const isRealId = (id) => /^\d+$/.test(id);
const desktops = () => spaces.filter((space) => !space.app);

/* ---------- One window ---------- */

const placeReal = (id, zone) =>
  call('windows.place', Number(id), zone).catch(({ message }) =>
    notify('settings', 'The window was not moved', message),
  );

/** `where` is a zone of tiling.js, "restore" or "minimize". */
function put(id, where) {
  if (!where) return;
  if (isRealId(id))
    return where === 'minimize'
      ? call('windows.act', Number(id), 'minimize').catch(() => {})
      : placeReal(id, where);
  if (where === 'minimize') runAction('window:minimize', id);
  else tileWindow(id, where === 'restore' ? null : where);
}

const frontId = () => String(realFront()?.id ?? getActive() ?? '');

const toFront = (id) => (isRealId(id) ? keepApp(Number(id)) : focusWindow(id));
const zoneOf = async (id) =>
  isRealId(id)
    ? call('windows.zone', Number(id)).catch(() => 'none')
    : (windows.get(id)?.tile ?? null);

/** Puts a window somewhere. One that fills the screen with it takes the rest. */
async function putBeside(id, zone) {
  await put(id, zone);
  const other = everyone().find((one) => one !== id);
  const rest = other && restBeside(zone, await zoneOf(other));
  if (!rest) return;
  await put(other, rest);
  toFront(id);
}

let stepping = Promise.resolve();
/** The Windows key and an arrow. Quick presses wait for each other. */
function step(way) {
  if (isSmallScreen()) return;
  stepping = stepping.then(async () => {
    const id = frontId();
    if (!id) return;
    if (isRealId(id)) {
      if (realById(id)?.full)
        return way === 'down' && call('windows.act', Number(id), 'window').catch(() => {});
      return putBeside(id, nextZone(await zoneOf(id), way));
    }
    const { full, tile } = windows.get(id);
    if (!full) return putBeside(id, nextZone(tile, way));
    if (way === 'down') runAction('window:zoom', id);
  });
  return stepping;
}

const words = {
  center: 'In the middle',
  'on-top': 'Always on top',
  'display-left': 'To another display',
  'display-right': 'To another display',
};

function act(what, id = frontId()) {
  if (!id) return;
  if (Object.hasOwn(zones, what)) return putBeside(id, what);
  if (isRealId(id)) return placeReal(id, what);
  if (what === 'center') return runAction('window:center', id);
  notify('settings', words[what], `${appName(id)} is a part of the desktop and stays on it.`);
}

/* ---------- Several windows ---------- */

/** All windows of this desktop that can be seen, the front one first. */
function everyone() {
  const own = visibleWindows()
    .filter(([, win]) => !win.full)
    .map(([id]) => id);
  const real = realWindows()
    .toReversed()
    .map(({ id }) => String(id));
  return frontApp() ? [...real, ...own] : [...own, ...real];
}

/** Puts the windows of these apps first, and then others. Returns whether there was a window. */
export async function arrangeApps(layout, apps) {
  const all = everyone();
  const windowOf = (app) =>
    [String(realWindows().findLast(({ key }) => key === app)?.id ?? ''), app].find((id) =>
      all.includes(id),
    );
  const wanted = apps.map(windowOf).filter(Boolean);
  const first = wanted[0] ?? all[0];
  if (first) await arrange(layout, first, wanted.slice(1));
  return Boolean(first);
}

export async function arrange(layout, first, next = []) {
  const order = [...new Set([first, ...next, ...everyone()])];
  for (const [at, zone] of layouts[layout].entries())
    if (order[at]) await put(order[at], zone === 'fill' && isRealId(order[at]) ? 'fill' : zone);
  toFront(first);
}

/* ---------- The menu of a window ---------- */

const button = (id, zone, label, rect) =>
  `<button role="menuitem" ${on('snap:put', `${id}=${zone}`)} aria-label="${label}" title="${label}">${tilePicture([rect])}</button>`;
const group = (id, layout, label, rects) =>
  `<button role="menuitem" ${on('snap:arrange', `${id}=${layout}`)} aria-label="${label}" title="${label}">${tilePicture(rects)}</button>`;

const grid = (id) => `<div class="tiles">
  ${button(id, 'left', 'Left', [3, 3, 8, 12])}${button(id, 'right', 'Right', [13, 3, 8, 12])}
  ${button(id, 'top', 'Top', [3, 3, 18, 5])}${button(id, 'bottom', 'Bottom', [3, 10, 18, 5])}
  ${button(id, 'topLeft', 'Top left', [3, 3, 8, 5])}${button(id, 'topRight', 'Top right', [13, 3, 8, 5])}
  ${button(id, 'bottomLeft', 'Bottom left', [3, 10, 8, 5])}${button(id, 'bottomRight', 'Bottom right', [13, 10, 8, 5])}
  ${button(id, 'leftThird', 'Left third', [3, 3, 5, 12])}${button(id, 'middleThird', 'Middle third', [9.5, 3, 5, 12])}
  ${button(id, 'rightThird', 'Right third', [16, 3, 5, 12])}${button(id, 'leftTwoThirds', 'Two thirds', [3, 3, 11.5, 12])}
</div>${line}<div class="tiles">
  ${group(id, 'halves', 'This and the next window', [
    [3, 3, 8, 12],
    [13, 3, 8, 12, true],
  ])}${group(id, 'wideAndThird', 'Two thirds and one third', [
    [3, 3, 11.5, 12],
    [16, 3, 5, 12, true],
  ])}${group(id, 'thirds', 'Three windows', [
    [3, 3, 5, 12],
    [9.5, 3, 5, 12, true],
    [16, 3, 5, 12, true],
  ])}${group(id, 'quarters', 'Four windows', [
    [3, 3, 8, 5],
    [13, 3, 8, 5, true],
    [3, 10, 8, 5, true],
    [13, 10, 8, 5, true],
  ])}
</div>`;

export const deskItems = (id) => {
  const win = isRealId(id) ? realById(id) : windows.get(id);
  const isHere = ({ id: space }) => Boolean(win?.top) || space === win?.space;
  return (
    desktops()
      .map((space) =>
        item(esc(spaceName(space, appName)), 'snap:send', `${id}=${space.id}`, {
          checked: isHere(space),
          disabled: isHere(space),
          isOwn: hasOwnName(space),
        }),
      )
      .join('') +
    line +
    item('New Desktop', 'snap:send', `${id}=new`, {
      disabled: Boolean(win?.top) || spaces.length >= MAX_SPACES,
    })
  );
};

let displays = 1;

/** Rows for the menu of the window and for "Window" in the menu bar. */
export const placeRows = (id) =>
  item('Fill', 'snap:put', `${id}=fill`) +
  item('Center', 'snap:put', `${id}=center`) +
  item('Return to Previous Size', 'snap:put', `${id}=restore`) +
  line +
  submenu('Move to Desktop', deskItems(id)) +
  (isRealId(id) && displays > 1
    ? item('Move to the Other Display', 'snap:put', `${id}=display-right`)
    : '') +
  (isRealId(id)
    ? item('Always on Top', 'snap:put', `${id}=on-top`, { checked: Boolean(realById(id)?.top) })
    : '');

/** The same for the real app in front, in the menu bar. */
export const placeFrontRows = () => {
  const id = realFront()?.id;
  return id ? submenu('Move &amp; Resize', grid(String(id))) + placeRows(String(id)) : '';
};

const nameOf = (id) => (isRealId(id) ? realById(id)?.key : id);

const menuOf = (id) =>
  grid(id) +
  line +
  placeRows(id) +
  line +
  (isRealId(id)
    ? item('Minimize', 'snap:put', `${id}=minimize`)
    : item('Minimize', 'window:minimize', id) + item('Full Screen', 'window:zoom', id)) +
  item(
    `Close ${esc(appName(nameOf(id)))}`,
    isRealId(id) ? 'snap:close' : 'window:close',
    isRealId(id) ? id : nameOf(id),
  );

/**
 * Over a real app the page does not know where the pointer is. It hears that when the shell has
 * come to the front, so the menu waits for it.
 */
function showMenu() {
  const id = frontId();
  if (!id || isSmallScreen()) return;
  if (!isRealId(id)) {
    const { element } = windows.get(id);
    return showContextMenu(element.offsetLeft + 14, element.offsetTop + 40, menuOf(id));
  }
  const { y, width } = desktopArea();
  showContextMenu(width / 2 - 110, y + 40, menuOf(id));
  const menu = $('#context-menu');
  menu.style.visibility = 'hidden';
  let timer;
  const show = (event) => {
    clearTimeout(timer);
    removeEventListener('pointermove', show, true);
    menu.style.visibility = '';
    if (!event || menu.hidden) return;
    const place = (at, size, room) => `${Math.max(6, Math.min(at, room - size - 6))}px`;
    menu.style.left = place(event.clientX, menu.offsetWidth, innerWidth);
    menu.style.top = place(event.clientY + 8, menu.offsetHeight, innerHeight);
  };
  addEventListener('pointermove', show, true);
  timer = setTimeout(show, 700);
}

const pair = (value) => {
  const at = value.lastIndexOf('=');
  return [value.slice(0, at), value.slice(at + 1)];
};

function send(id, to) {
  const space = to === 'new' ? addSpace() : Number(to);
  if (!space || !isDesktop(space)) return;
  if (isRealId(id)) return sendRealWindow(Number(id), space);
  const win = windows.get(id);
  if (!win || win.full) return;
  win.space = space;
  focusWindow(visibleWindows()[0]?.[0]);
}

/** To the desktop beside this one, and along with it, as nobody would find it otherwise. */
function sendAside(way) {
  const id = frontId();
  const win = isRealId(id) ? realById(id) : windows.get(id);
  if (!win || win.full || win.top) return;
  const row = desktops();
  const to = row[row.findIndex((space) => space.id === currentSpace()) + way];
  if (!to) return;
  win.space = to.id;
  if (isRealId(id)) switchSpace(to.id, null);
  else focusWindow(id);
}

/* ---------- Where windows were ---------- */

/** Size and place of the windows of the shell, by app, and which real apps filled the screen. */
const places = () => prefs.windowPlaces;
let known = new Map();

function followReal() {
  const now = new Map(allRealWindows().map((win) => [win.id, win]));
  const next = { ...places() };
  let isChanged = false;
  for (const [id, win] of known) {
    if (now.has(id) || !win.key || win.full) continue;
    const others = [...now.values()].some(({ key }) => key === win.key);
    if (others || Boolean(next[win.key]?.fill) === win.maximized) continue;
    if (win.maximized) next[win.key] = { fill: true };
    else delete next[win.key];
    isChanged = true;
  }
  for (const [id, win] of now) {
    if (known.has(id) || !win.key || !next[win.key]?.fill || win.maximized || win.full) continue;
    const isFirst = ![...now.values()].some((other) => other.id !== id && other.key === win.key);
    if (isFirst && win.active) placeReal(id, 'fill');
  }
  // An app gets its name a moment after its window.
  known = new Map([...now].filter(([, win]) => win.key));
  if (isChanged) setPref('windowPlaces', next);
}

/** Only numbers that make sense, whatever was kept. */
export function readPlace(place, area) {
  const { x, y, width, height, tile } = place ?? {};
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < 200 || height < 160 || x > area.width - 60 || y > area.y + area.height - 40)
    return null;
  return {
    width: Math.min(width, area.width - 12),
    height: Math.min(height, area.height - 8),
    x: Math.max(60 - width, x),
    y: Math.max(area.y, y),
    ...(typeof tile === 'string' ? { tile } : {}),
  };
}

export function initSnap() {
  registerActions({
    'desks:new': () => {
      const id = addSpace();
      if (id) switchSpace(id);
    },
    'desks:close': () => isDesktop(currentSpace()) && deleteSpace(currentSpace()),
    'snap:step': step,
    'snap:act': (what) => act(what),
    'snap:put': (value) => {
      const [id, where] = pair(value);
      if (where === 'center' || where === 'on-top' || where.startsWith('display-')) act(where, id);
      else putBeside(id, where);
    },
    'snap:arrange': (value) => {
      const [id, layout] = pair(value);
      arrange(layout, id);
    },
    'snap:menu': showMenu,
    'snap:send': (value) => send(...pair(value)),
    'snap:desk': (way) => sendAside(Number(way)),
    'snap:close': (id) => call('windows.act', Number(id), 'close').catch(() => {}),
  });
  memory.recall = (id) => readPlace(places()[id], desktopArea());
  memory.keep = (id, { x, y, width, height, tile, full }) => {
    if (full) return;
    const place = { x, y, width, height, ...(tile ? { tile } : {}) };
    setPref('windowPlaces', { ...places(), [id]: place });
  };
  if (!system) return;
  onRealWindows(followReal);
  const count = (view) =>
    (displays = view?.displays?.filter(({ on: lit }) => lit !== false).length ?? 1);
  onSystem('displays', count);
  call('displays.list').then(count, () => {});
}
