import { onBeforeAction, registerActions, runAction } from '../core/actions.js';
import { $, $$, esc, isSmallScreen, on } from '../core/dom.js';
import { turnNow } from '../core/language.js';
import { SpringValue, timings } from '../core/motion.js';
import { patch } from '../core/patch.js';
import { prefs, reducedMotion, setPref } from '../core/prefs.js';
import { symbol, trashIcon } from '../art/icons.js';
import { addLens } from '../art/refraction.js';
import { automationMenu } from '../apps/automations.js';
import { pathRows } from '../apps/file-rows.js';
import { smallPicture } from '../apps/previews.js';
import { appName, iconFor } from '../data/apps.js';
import { automationOf } from '../data/automation-apps.js';
import { findApp } from '../data/catalog.js';
import { entryOf, FIRST_FILES, FIXED, putAt, samePath } from '../data/dock-items.js';
import {
  findByPath,
  findItem,
  folders,
  pathOf,
  placeAt,
  refOf,
  refreshFolders,
  titleOf,
} from '../data/folders.js';
import { LEAST_ICON, leftOut, withHidden } from '../data/overflow.js';
import { startsAlone } from '../data/startup.js';
import { appOf, dockApps, systemApps } from '../data/system-apps.js';
import { openPanel, panelIsOpen, redrawPanel } from './bar-panel.js';
import { dockIsHeld, initDockDrag, shiftIcons } from './dock-drag.js';
import { chooseWindow } from './dock-peek.js';
import { fillMenu, forgetMenu, ownActionRows } from './dock-more.js';
import { hideAppItem } from '../apps/hiding.js';
import { lockItem } from './app-lock.js';
import { item, line } from './menu.js';
import { closePopovers, togglePopover } from './overlays.js';
import { notify } from './notifications.js';
import { officeDockRows } from './office-window.js';
import { pressAt, restsOnPress } from './pressed.js';
import {
  frontApp,
  isMinimized,
  isOpen,
  minimizeRealApp,
  appsByAge,
  whenOver,
} from './real-windows.js';
import { isResting } from './rest.js';
import { drawRoom } from './room.js';
import { hasTabs } from './tabs.js';
import {
  activeApp,
  getActive,
  isOut,
  isSeen,
  openWindow,
  windowName,
  windows,
  windowsOf,
} from './windows.js';

/** Icon spacing as measured against the icon size. */
const CELL = 1.15;
const EDGE = 0.16;
const DIVIDER = 0.26;
const REACH = 3.1;
const GROWTH = 0.75;
/** Icons are drawn at their largest size, so growing never has to draw them again. */
const LARGEST = 1 + GROWTH;

let known = new Set();
let iconSize = 52;

/* ---------- Drawing ---------- */

/** Numbers on the icons, such as that of the unread messages. */
const badges = new Map();
export function setBadge(id, count) {
  if ((badges.get(id) ?? 0) === count) return;
  badges.set(id, count);
  renderDock();
}
const badge = (id) =>
  badges.get(id) ? `<em class="badge">${badges.get(id) > 999 ? '999+' : badges.get(id)}</em>` : '';

const isRunning = (id) => windowsOf(id).length > 0 || isOpen(id);

/** A moon on the icon of an app that sleeps. One of the shell itself is never asleep. */
const moon = (id) =>
  isOpen(id) && !windowsOf(id).length && isResting(id)
    ? `<em class="asleep">${symbol('moon', 2.6)}</em>`
    : '';

const appButton = (id) => {
  const night = moon(id);
  return `<button ${on('dock:open', id)} data-key="${id}" class="${isRunning(id) ? 'running' : ''}" aria-label="${appName(id)}${badges.get(id) ? `, ${badges.get(id)} new` : ''}${night ? ', asleep' : ''}"><span class="art">${iconFor(id)}${badge(id)}${night}</span></button>`;
};

/** A minimized window waits on the right side as a small picture of itself. */
const windowButton = ([id, win]) =>
  `<button ${on('window:show', id)} data-key="window-${id}" data-minimized="${id}" class="shelf ${win.leaving ? 'coming' : ''}" aria-label="${windowName(id)}"><span class="art"><span class="paper"></span>${iconFor(id)}</span></button>`;

const pinnedApps = () => {
  const pinned = (prefs.dock ?? dockApps).filter(
    (id) => systemApps[id] || prefs.installed.includes(id) || automationOf(id),
  );
  if (prefs.mode === 'developer' && prefs.dockTerminal && !pinned.includes('terminal'))
    pinned.push('terminal');
  return pinned;
};

/** Files and folders that are kept beside the Trash: { path, name, kind }. */
/** An entry without a name gets the one of its file. */
const dockFiles = () =>
  (prefs.dockFiles ?? FIRST_FILES).map((entry) =>
    entry.name ? entry : { ...entry, name: entry.path.split('/').at(-1) },
  );

/** What is known of a file now, or what was kept of it while its folder was never read. */
function lookOf(entry) {
  const at = entry.path.lastIndexOf('/');
  const place = placeAt(entry.path.slice(0, Math.max(at, 0)));
  const known = folders[place]?.items.find(({ name }) => name === entry.path.slice(at + 1));
  if (known) return { ...known, alias: false };
  return entry.kind === 'folder' ? { ...entry, target: placeAt(entry.path) } : entry;
}

const fileButton = (entry) =>
  `<button ${on('dock:file', entry.path)} data-key="file-${esc(entry.path)}" aria-label="${esc(titleOf(entry))}"><span class="art">${smallPicture(lookOf(entry))}</span></button>`;

/** What the dock has no room for: { apps, windows, files } as they would stand there. */
let rest = { apps: [], windows: [], files: [] };
const count = (list) => list.reduce((sum, id) => sum + (badges.get(id) ?? 0), 0);

/** The arrow in front of the line. What is behind it opens in a small panel. */
function restButton() {
  const many = rest.apps.length + rest.windows.length + rest.files.length;
  if (!many) return '';
  const news = count(rest.apps);
  return `<button ${on('dock:rest')} data-key="rest" aria-haspopup="true" aria-label="${many} more${news ? `, ${news} new` : ''}"><span class="art"><span class="rest-icon">${symbol('chevron', 2.4)}${news ? `<em class="badge">${news > 999 ? '999+' : news}</em>` : ''}</span></span></button>`;
}

const restTile = (action, value, picture, name, more = '') =>
  `<button ${on(action, value)} data-key="${esc(`${action} ${value}`)}" ${more}><span class="picture">${picture}</span><span class="name" dir="auto">${esc(name)}</span></button>`;

const restPanel = () =>
  `<div class="rest" data-closes>${[
    ...rest.apps.map((id) =>
      restTile(
        'dock:open',
        id,
        iconFor(id) + badge(id),
        appName(id),
        windows.has(id) || isOpen(id) ? 'class="running"' : '',
      ),
    ),
    ...rest.windows.map(([id]) => restTile('window:open', id, iconFor(id), appName(id))),
    ...rest.files.map((entry) =>
      restTile('dock:file', entry.path, smallPicture(lookOf(entry)), titleOf(entry)),
    ),
  ].join('')}</div>`;

const openRest = (_, element) => openPanel('rest', element, restPanel, { label: 'More' });

/** How many icons fit beside each other at this size. */
const fitting = (size) => Math.floor(((innerWidth - 70) / size - 0.7) / CELL);

/** Leaves out what does not fit. The Trash always stays, and the arrow needs a place too. */
function makeRoom(pinned, others, shelf, files) {
  const app = (id) => ({
    key: id,
    kind: 'app',
    isOpen: windows.has(id) || isOpen(id),
    isFixed: FIXED.includes(id),
  });
  const items = [
    ...[...pinned, ...others].map(app),
    ...shelf.map(([id]) => ({ key: `window ${id}`, kind: 'window' })),
    ...files.map(({ path }) => ({ key: `file ${path}`, kind: 'file' })),
  ];
  const places = fitting(Math.min(prefs.dockSize, LEAST_ICON)) - 1;
  const out =
    isSmallScreen() || items.length <= places ? new Set() : leftOut(items, Math.max(2, places - 1));
  const isOut = {
    app: (id) => out.has(id),
    window: ([id]) => out.has(`window ${id}`),
    file: ({ path }) => out.has(`file ${path}`),
  };
  rest = {
    apps: [...pinned, ...others].filter(isOut.app),
    windows: shelf.filter(isOut.window),
    files: files.filter(isOut.file),
  };
  const stays = (test) => (one) => !test(one);
  return [
    pinned.filter(stays(isOut.app)),
    others.filter(stays(isOut.app)),
    shelf.filter(stays(isOut.window)),
    files.filter(stays(isOut.file)),
  ];
}

let drawnHtml = '';
let drawnKeys = '';

export function renderDock() {
  if (dockIsHeld()) return;
  const allPinned = pinnedApps();
  // In the order in which they were opened, so that no icon moves when another app is used.
  const own = [...windows.keys()].map(appOf);
  const allOthers = [...new Set([...own, ...appsByAge()])].filter(
    (id) => !allPinned.includes(id) && !systemApps[id]?.hidden && (systemApps[id] || findApp(id)),
  );
  const allShelf = prefs.minimizeToIcon
    ? []
    : [...windows].filter(([, win]) => win.minimized || win.leaving);
  const [pinned, others, shelf, files] = makeRoom(allPinned, allOthers, allShelf, dockFiles());
  const arrow = restButton();
  const html = `${pinned.map(appButton).join('')}${others.length ? `<i data-key="line-apps"></i>${others.map(appButton).join('')}` : ''}${arrow}<i data-key="line"></i>${shelf.map(windowButton).join('')}${files.map(fileButton).join('')}
    <button ${on('files:go', 'trash')} data-key="trash" aria-label="Trash"><span class="art">${trashIcon(folders.trash.items.length > 0)}</span></button>`;

  const many = pinned.length + others.length + shelf.length + files.length + (arrow ? 2 : 1);
  const room = (innerWidth - 70) / (many * CELL + 0.7);
  const size = isSmallScreen() ? 50 : Math.min(prefs.dockSize, room);
  const keys = [...html.matchAll(/data-key="([^"]+)"/g)].map(([, key]) => key).join();
  const moves = drawnKeys && keys !== drawnKeys && size === iconSize;
  const same = html === drawnHtml && size === iconSize;
  drawnHtml = html;
  drawnKeys = keys;
  iconSize = size;
  document.documentElement.style.setProperty('--dock-icon', `${iconSize}px`);
  drawRoom();

  const dock = $('#dock');
  const draw = () => patch(dock, html);
  if (moves) shiftIcons(draw);
  else if (!same || $('.taken', dock)) draw();
  for (const [id, { picture }] of shelf) if (picture) drawPicture(id, picture);
  const buttons = $$('button', dock);
  for (const button of buttons) {
    // The place of a minimizing window must have its full width when the genie aims at it.
    const isNew = known.size && !known.has(button.dataset.key) && !button.dataset.minimized;
    if (isNew) $('.art', button).animate([{ scale: 0.2, opacity: 0 }, {}], timings.panel);
  }
  known = new Set(buttons.map((button) => button.dataset.key));
  drawDock();
  redrawPanel('rest');
}

function drawPicture(id, picture) {
  const paper = $(`#dock [data-minimized="${id}"] .paper`);
  if (paper.picture === picture) return;
  paper.picture = picture;
  const canvas = document.createElement('canvas');
  canvas.dataset.extra = 'picture';
  const scale = 160 / Math.max(picture.width, picture.height);
  canvas.width = picture.width * scale;
  canvas.height = picture.height * scale;
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  paper.replaceChildren(canvas);
}

/* ---------- Magnification ---------- */

let pointerX = null;
let hovering = false;
let frame = 0;
const strength = new SpringValue(0, { duration: 0.24, bounce: 0 }, drawDock);

const zoomAt = (distance) =>
  1 + GROWTH * strength.value * Math.cos((Math.min(1, distance) * Math.PI) / 2) ** 2;

/** Left edges and widths of all dock items when the pointer is over point `focus` at rest. */
function dockLayout(items, focus) {
  let rest = EDGE;
  const cells = items.map((item) => {
    const width = item.tagName === 'I' ? DIVIDER : CELL;
    const start = rest;
    rest += width;
    const zoom = item.tagName === 'I' ? 1 : zoomAt(Math.abs(focus - start - width / 2) / REACH);
    return { start, width, zoom };
  });
  const total = rest + EDGE;
  const grown = 2 * EDGE + cells.reduce((sum, cell) => sum + cell.width * cell.zoom, 0);
  let left = EDGE - grown / 2;
  for (const cell of cells) {
    cell.left = left;
    left += cell.width * cell.zoom;
  }
  return { cells, total, grown };
}

/** Where a resting point ends up once the dock has grown around it. */
function grownPosition(items, focus) {
  const { cells } = dockLayout(items, focus);
  const cell = cells.findLast((other) => other.start <= focus) ?? cells[0];
  return cell.left + (focus - cell.start) * cell.zoom;
}

/**
 * Draws one frame of the dock. The icon under the pointer must stay under it while the dock
 * grows, so we search for the resting point that lands exactly on the pointer. Icons only get
 * a transform: nothing is measured or painted again, which keeps old computers smooth.
 */
function drawDock() {
  const dock = $('#dock');
  const glass = $('#dock-glass');
  const items = $$('#dock > :is(button, i)');
  const grows = pointerX !== null && strength.value > 0.002;
  dock.classList.toggle('zooming', grows);
  if (!grows) {
    for (const item of items) {
      item.style.transform = '';
      if (item.firstElementChild) item.firstElementChild.style.transform = '';
    }
    glass.style.inset = '';
    if (!hovering) pointerX = null;
  }
  if (pointerX === null) return showLabel(null);

  const goal = (pointerX - innerWidth / 2) / iconSize;
  let low = 0;
  let high = dockLayout(items, 0).total;
  for (let i = 0; i < 12; i++) {
    const middle = (low + high) / 2;
    if (grownPosition(items, middle) < goal) low = middle;
    else high = middle;
  }
  const { cells, total, grown } = dockLayout(items, low);
  const centers = cells.map((cell) => cell.left + (cell.width * cell.zoom) / 2);
  if (grows) {
    items.forEach((item, i) => {
      const { start, width, zoom } = cells[i];
      const shift = (centers[i] - (start + width / 2 - total / 2)) * iconSize;
      item.style.transform = `translateX(${shift.toFixed(2)}px)`;
      if (item.firstElementChild)
        item.firstElementChild.style.transform = `scale(${(zoom / LARGEST).toFixed(4)})`;
    });
    glass.style.inset = `0 ${(((total - grown) / 2) * iconSize).toFixed(1)}px`;
  }
  const at = cells.findIndex((c) => goal >= c.left && goal < c.left + c.width * c.zoom);
  const button = items[at];
  const free =
    $('#dock-menu').hidden &&
    $('#stack').hidden &&
    !panelIsOpen('rest') &&
    $('#dock-windows').hidden &&
    !dockIsHeld();
  // While a picture of the apps is taken, or the name would stay on it.
  if (!hovering || growing || !free || !button?.matches('button')) return showLabel(null);
  showLabel(button.getAttribute('aria-label'), centers[at] * iconSize, cells[at].zoom * iconSize);
}

const drawSoon = () => {
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    drawDock();
  });
};

/** The name above an icon. It rides along with the icon while the dock grows. */
function showLabel(text, x, height) {
  const label = $('#tooltip');
  label.hidden = !text;
  if (!text) return;
  if (label.textContent !== text) label.textContent = text;
  const bottom = innerHeight - labelBase + height + 11;
  label.style.transform = `translate(calc(${(innerWidth / 2 + x).toFixed(1)}px - 50%), ${-bottom.toFixed(1)}px)`;
}

let labelBase = 0;

function onMove(event) {
  if (event.pointerType === 'touch' || isSmallScreen() || dockIsHeld()) return;
  if (restsOnPress(event)) return;
  if (!hovering) {
    hovering = true;
    labelBase = $('#dock').getBoundingClientRect().bottom - iconSize * 0.22;
  }
  pointerX = event.clientX;
  if (prefs.dockMagnify && !reducedMotion() && strength.target !== 1) grow();
  drawSoon();
}

/** A pointer that only crosses the dock is gone by then. */
const REST = 70;
/** The page never waits longer than this to come over the apps. */
const PATIENCE = 260;
let growing = 0;
/** After a press the app that it was for is in front again, until the pointer comes anew. */
let wasPressed = false;

/**
 * Grown icons are higher than the room that windows leave for the dock. So the page comes over an
 * app first, with its picture in its place, or the app would lie over the upper part of them.
 */
function grow() {
  if (!frontApp() || wasPressed) return strength.to(1);
  growing ||= setTimeout(async () => {
    document.body.classList.add('dock-grows');
    await Promise.race([whenOver(), new Promise((done) => setTimeout(done, PATIENCE))]);
    growing = 0;
    if (!hovering) return;
    strength.to(1);
    drawSoon();
  }, REST);
}

let shrinking = 0;
const endGrowing = () => {
  clearTimeout(shrinking);
  document.body.classList.remove('dock-grows');
};

function settle() {
  hovering = wasPressed = false;
  clearTimeout(growing);
  growing = 0;
  showLabel(null);
  strength.to(0);
  // The icons are small again before the app is over them.
  clearTimeout(shrinking);
  shrinking = setTimeout(() => hovering || endGrowing(), 240);
}

/* ---------- Launching ---------- */

/** A launching app jumps like a ball. */
function bounce(id) {
  if (reducedMotion()) return;
  const up = 'cubic-bezier(.2,.6,.4,1)';
  const down = 'cubic-bezier(.6,0,.8,.4)';
  $(`#dock [data-action="dock:open"][data-value="${id}"] .icon`)?.animate(
    [
      { translate: '0 0', easing: up },
      { translate: '0 -52%', offset: 0.27, easing: down },
      { translate: '0 0', offset: 0.54, easing: up },
      { translate: '0 -30%', offset: 0.75, easing: down },
      { translate: '0 0' },
    ],
    { duration: 1080 },
  );
}

/** Two quick presses on an icon open the app, and the second one does not put it away again. */
const TWICE = 500;
let pressed = { id: '', time: -TWICE };

/** Puts all windows of an app away, if it is the one in front. Says whether something was done. */
function putAwayFront(id) {
  const { id: last, time } = pressed;
  pressed = { id, time: performance.now() };
  if (last === id && pressed.time - time < TWICE) return true;
  if (frontApp()) return frontApp() === id && minimizeRealApp(id);
  if (activeApp() !== id) return false;
  const own = windowsOf(id).filter((one) => isSeen(one));
  own.forEach((one) => runAction('window:minimize', one));
  return own.length > 0;
}

/** Opens an app. Its icon in the Dock also puts it away, when it is the one in front already. */
function openFromDock(id, element) {
  wasPressed = hovering;
  endGrowing();
  if (element?.closest('#dock') && (chooseWindow(id, element) || putAwayFront(id))) return;
  if (id === 'apps') return openLauncher();
  const automation = automationOf(id);
  if (automation) {
    bounce(id);
    return runAction('automations:run', automation.id);
  }
  const isNew = !isRunning(id);
  openWindow(id);
  if (isNew) bounce(id);
}

let openLauncher = () => {};
export const setLauncher = (launcher) => (openLauncher = launcher);

/** What an app can be dragged to outside of the dock. Files knows about folders. */
let outside = {};
export const setOutside = (hooks) => (outside = hooks);

/* ---------- Files and folders ---------- */

const isGone = (name) =>
  notify('files', name, 'It no longer exists. A right-click removes it from the Dock.');

async function openFile(path, button) {
  const entry = dockFiles().find((other) => other.path === path);
  if (entry?.kind === 'folder') return openStack(entry, button);
  const ref = await findByPath(path);
  if (!ref) return isGone(titleOf(entry));
  runAction('files:open-one', ref);
}

/** Opens a folder of the dock as a fan. */
async function openStack({ path, name }, button) {
  if (!togglePopover('#stack')) return;
  const stack = $('#stack');
  stack.innerHTML = '';
  $('#tooltip').hidden = true;
  const place = placeAt(path);
  if (place) await refreshFolders(place);
  if (stack.hidden) return;
  if (!folders[place] || folders[place].error) {
    closePopovers();
    return isGone(name);
  }
  const items = [...folders[place].items].sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
  const shown = items.slice(0, 7);
  const box = button.getBoundingClientRect();
  stack.innerHTML =
    `<button ${on('files:go', place)} style="--i:${shown.length}"><span>Open in Files</span><b>${symbol('forward', 2.2)}</b></button>` +
    shown
      .map(
        (item, i) =>
          `<button ${on('files:open-one', refOf(place, item))} style="--i:${shown.length - 1 - i}"><span>${esc(titleOf(item))}</span>${smallPicture(item)}</button>`,
      )
      .join('');
  stack.style.right = `${innerWidth - box.right + (box.width - 52) / 2}px`;
  stack.style.bottom = `${innerHeight - box.top + 6}px`;
}

export const isFileInDock = (path) => dockFiles().some((entry) => entry.path === path);

/** Puts a file or folder beside the Trash, or takes it away from there. */
function toggleFile(ref) {
  const path = pathOf(ref);
  const kept = dockFiles();
  const entry = entryOf(findItem(ref), path);
  setPref(
    'dockFiles',
    isFileInDock(path)
      ? kept.filter((other) => other.path !== path)
      : putAt(kept, entry, undefined, samePath),
  );
}

/** A file in the dock stays there when it gets another name. */
export function followFile(from, ref) {
  if (!isFileInDock(from)) return;
  const entry = entryOf(findItem(ref), pathOf(ref));
  setPref(
    'dockFiles',
    dockFiles().map((other) => (other.path === from ? entry : other)),
  );
}

/** What was dropped beside the Trash waits here until the order is known. */
let dropped = [];
export const announceFiles = (refs) =>
  (dropped = refs.map((ref) => entryOf(findItem(ref), pathOf(ref))));

/* ---------- Menu ---------- */

const folderInDock = (path) => dockFiles().find((one) => one.path === path)?.kind === 'folder';
const windowRow = (id) => item(windowName(id), 'window:show', id, { checked: id === getActive() });

function showMenu(event) {
  const button = event.target.closest('#dock button, .rest button');
  // Between the icons there is what belongs to the whole dock.
  if (!button && !event.target.closest('#dock-float')) return;
  event.preventDefault();
  const id = button?.dataset.value;
  const { top } = $('#dock').getBoundingClientRect();
  const box = button?.getBoundingClientRect() ?? { left: event.clientX, width: 0, top };
  let items = '';
  if (!button) items = '';
  else if (automationOf(id)) items = automationMenu(automationOf(id).id) + line;
  else if (button.dataset.action === 'dock:open') {
    const own = windowsOf(id);
    const win = windows.get(own[0]) ?? (isOpen(id) ? { real: true } : undefined);
    if (own.length > 1) items = own.toSorted().map(windowRow).join('') + line;
    else if (win)
      items = item(appName(id), 'window:open', id, { checked: id === activeApp() }) + line;
    if (id === 'office') items = officeDockRows();
    items += ownActionRows(id);
    if (id === 'files') items += item('New Window', 'files:window');
    if (hasTabs(own[0] ?? id)) items += item('New Tab', 'tabs:new', id) + line;
    if (!FIXED.includes(id))
      items +=
        pinItem(id) +
        startItem(id) +
        desktopItem(id) +
        lockItem(id) +
        hideAppItem(id) +
        removeItem(id) +
        line;
    items += lookItems(id) + line;
    if (win)
      items +=
        (win.real ? '' : item('Show All Windows', 'mission-control:app', id)) +
        (win.away || (win.real && isMinimized(id))
          ? item('Show', 'window:open', id)
          : item('Hide', 'window:hide', id, {
              disabled: win.real ? false : own.every((one) => isOut(windows.get(one))),
            })) +
        (id === 'files' ? '' : item('Quit', id === 'office' ? 'office:quit' : 'window:close', id));
    else items += item('Open', 'dock:open', id);
    items += line;
  } else if (button.dataset.action === 'dock:file') {
    items =
      pathRows(id, folderInDock(id)) +
      line +
      item('Remove from Dock', 'dock:remove-file', id) +
      line;
  } else if (button.dataset.key === 'trash') {
    items = item('Open', 'files:go', 'trash');
    if (folders.trash.items.length) items += item('Empty Trash…', 'files:empty-ask');
    items += line;
  }
  closePopovers();
  togglePopover('#dock-menu');
  const menu = $('#dock-menu');
  menu.innerHTML =
    items +
    item('Hide Dock Automatically', 'dock:toggle-hide', '', { checked: prefs.dockHide }) +
    item('Magnify Icons', 'dock:toggle-magnify', '', { checked: prefs.dockMagnify }) +
    line +
    item('Dock Settings…', 'settings:open', 'dock');
  turnNow();
  menu.style.left = `${Math.max(8, Math.min(box.left + box.width / 2 - menu.offsetWidth / 2, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.bottom = `${innerHeight - box.top + 14}px`;
  $('#tooltip').hidden = true;
  if (button?.dataset.action === 'dock:open') fillMenu(id, menu);
  else forgetMenu();
}

/** Another name and icon for an app. The first ones can always come back. */
const lookItems = (id) =>
  item('Rename…', 'app:rename', id, { icon: 'pen' }) +
  item('Change Icon…', 'app:icon', id, { icon: 'album' });

/** What can be done with an app where it is not open, such as in the list of all apps. */
export const appMenu = (id) =>
  item('Open', 'launch', id) +
  line +
  lookItems(id) +
  line +
  pinItem(id) +
  startItem(id) +
  desktopItem(id) +
  lockItem(id) +
  hideAppItem(id) +
  removeItem(id, line);

/** Files and the list of all apps stay in the dock, as the way back to everything else. */
export function pinItem(id) {
  if (FIXED.includes(id)) return '';
  return item(pinnedApps().includes(id) ? 'Remove from Dock' : 'Keep in Dock', 'dock:pin', id);
}
const startItem = (id) =>
  FIXED.includes(id)
    ? ''
    : item('Open at Start', 'startup:toggle', id, { checked: startsAlone(prefs.startApps, id) });
const desktopItem = (id) => item('Add to Desktop', 'files:add-app', id);
const removeItem = (id, before = '') =>
  prefs.installed.includes(id) ? before + item('Remove App…', 'uninstall:ask', id) : '';

function togglePin(id) {
  const pinned = pinnedApps();
  const isIn = pinned.includes(id);
  // The terminal is there by itself for developers, so its way out is kept on its own.
  if (id === 'terminal') setPref('dockTerminal', !isIn);
  setPref('dock', isIn ? pinned.filter((other) => other !== id) : putAt(pinned, id));
}

/** The order of one side after something was dragged. */
function keepOrder(side, values) {
  if (side === 'files') {
    const known = [...dropped.splice(0), ...dockFiles()];
    const entry = (path) => known.find((other) => other.path === path);
    const before = dockFiles().map(({ path }) => path);
    const all = withHidden(before, [...new Set(values)], new Set(rest.files.map((e) => e.path)));
    return setPref('dockFiles', all.map(entry).filter(Boolean));
  }
  values = withHidden(pinnedApps(), values, new Set(rest.apps));
  if (pinnedApps().includes('terminal') !== values.includes('terminal'))
    setPref('dockTerminal', values.includes('terminal'));
  setPref('dock', values);
}

export function initDock() {
  const whole = $('#dock-float');
  addLens($('#dock-glass'));
  whole.addEventListener('pointerdown', pressAt, true);
  whole.addEventListener('pointermove', onMove);
  whole.addEventListener('pointerleave', settle);
  whole.addEventListener('contextmenu', showMenu);
  $('#bar-panel').addEventListener('contextmenu', showMenu);
  initDockDrag({
    size: () => iconSize,
    calm: () => (settle(), strength.stop(0)),
    draw: renderDock,
    picture: (side, id) =>
      side === 'apps'
        ? iconFor(id)
        : smallPicture(lookOf(dockFiles().find(({ path }) => path === id))),
    put: keepOrder,
    folderAt: (event) => outside.folderAt(event),
    addApp: (...args) => outside.addApp(...args),
  });
  addEventListener('resize', renderDock);
  onBeforeAction((event) => {
    if (event.target.closest('#dock')) $('#tooltip').hidden = true;
  });
  registerActions({
    'dock:open': openFromDock,
    'dock:rest': openRest,
    'dock:file': openFile,
    'dock:keep-file': toggleFile,
    'dock:remove-file': (path) =>
      setPref(
        'dockFiles',
        dockFiles().filter((other) => other.path !== path),
      ),
    'dock:pin': togglePin,
    'dock:toggle-hide': () => setPref('dockHide', !prefs.dockHide),
    'dock:toggle-magnify': () => setPref('dockMagnify', !prefs.dockMagnify),
  });
}
