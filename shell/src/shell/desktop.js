import { registerActions } from '../core/actions.js';
import { $, on } from '../core/dom.js';
import { patch } from '../core/patch.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { installed, system } from '../core/system.js';
import { iconFor } from '../data/apps.js';
import {
  carryOver,
  cellFor,
  cleanUp,
  dropAround,
  layOut,
  shift,
  sorts,
} from '../data/desktop-places.js';
import { listDisks } from '../data/disks.js';
import { findItem, folders, isLoaded, refOf } from '../data/folders.js';
import { dragBox } from '../apps/file-box.js';
import { diskButton, systemDiskButton } from '../apps/file-disks.js';
import { setDesktop } from '../apps/file-drag.js';
import { terminalRow } from '../apps/file-more.js';
import { newFileMenu } from '../apps/file-new.js';
import { canPasteOnDesktop, fileButton, select, setPlacing } from '../apps/files.js';
import { kindOf } from '../apps/previews.js';
import { addContextMenu } from './context-menu.js';
import { item, line, submenu } from './menu.js';
import { somethingIsOnTop } from './overlays.js';
import { giveKeysToDesktop, isOnApp, returnToApps } from './real-windows.js';
import { clickBeside } from './show-desktop.js';
import { renderDesktopWidgets } from './widgets.js';
import { desktopArea, getActive } from './windows.js';

const SIZES = [
  [48, 'Small'],
  [62, 'Medium'],
  [80, 'Large'],
  [104, 'Extra Large'],
];
const SORTS = [
  ['none', 'None'],
  ['name', 'Name'],
  ['kind', 'Kind'],
  ['date', 'Date Modified'],
  ['size', 'Size'],
];
/** Places are kept for so many sizes of the screen. */
const MOST_SCREENS = 6;

/* ---------- What is on the desktop ---------- */

/** Only while the system runs from its medium. */
const installerIcon =
  system && !installed
    ? `<button ${on('window:open', 'setup')}>${iconFor('setup')}<span>Install Universal OS</span></button>`
    : '';

const fileKey = (entry) => `file:${entry.name}`;

/** Everything on the desktop: { key, html, entry }. Disks come first, and only files are sorted. */
function icons() {
  const disks = prefs.desktopDisks
    ? [
        {
          key: 'disk:',
          html: systemDiskButton(),
        },
        // The number of a disk is another one every time, and its name stays.
        ...listDisks().map((disk) => ({ key: `disk:${disk.name}`, html: diskButton(disk) })),
      ]
    : [];
  const files = [...folders.desktop.items];
  if (prefs.desktopSort !== 'none') files.sort(sorts[prefs.desktopSort](kindOf));
  return [
    ...disks,
    ...(installerIcon ? [{ key: 'setup', html: installerIcon }] : []),
    ...files.map((entry) => ({ key: fileKey(entry), html: fileButton('desktop', entry), entry })),
  ];
}

/* ---------- Places ---------- */

const cell = () => cellFor(prefs.desktopIconSize);
function area() {
  const { y, width, height } = desktopArea();
  return { left: 8, top: y + 10, right: width - 8, bottom: y + height - 4 };
}
const screenKey = () => `${innerWidth}x${innerHeight}`;

/** The places on this screen, or the ones from the last screen carried over to it. */
function known() {
  const { screens = {}, last } = prefs.desktopPlaces;
  const now = screenKey();
  if (screens[now]) return screens[now];
  if (!screens[last]) return {};
  return carryOver(screens[last], last.split('x').map(Number), [innerWidth, innerHeight]);
}

function keep(places) {
  const { screens = {}, last } = prefs.desktopPlaces;
  const now = screenKey();
  if (last === now && JSON.stringify(screens[now]) === JSON.stringify(places)) return;
  const others = Object.entries(screens).filter(([screen]) => screen !== now);
  const kept = [...others.slice(1 - MOST_SCREENS), [now, places]];
  setPref('desktopPlaces', { screens: Object.fromEntries(kept), last: now });
}

/** What is shown now, by key. */
let places = {};
/** The keys of files by their references, so that a file keeps its place under a new name. */
let keysByRef = new Map();

function followNames(list, old) {
  const next = new Map();
  for (const { key, entry } of list) {
    if (!entry) continue;
    const ref = refOf('desktop', entry);
    const before = keysByRef.get(ref);
    if (before && before !== key && old[before] && !old[key]) old[key] = old[before];
    next.set(ref, key);
  }
  keysByRef = next;
}

export function renderDesktopIcons() {
  const list = icons();
  const keys = list.map(({ key }) => key);
  const old = { ...known() };
  followNames(list, old);
  const isSorted = prefs.desktopSort !== 'none';
  const back = keys.filter((key) => key.startsWith('disk:') && !places[key]);
  places = layOut(keys, isSorted ? {} : old, area(), cell(), back);
  // Before the folder was read, or when that failed, its files would seem to be gone.
  if (isLoaded('desktop') && !folders.desktop.error && !isSorted)
    keep({ ...disksAway(old, keys), ...places });
  const size = prefs.desktopIconSize;
  const box = $('#desktop-icons');
  box.style.setProperty('--icon', `${size}px`);
  box.style.setProperty('--cell', `${cell().width}px`);
  patch(
    box,
    list
      .map(({ key, html }) => {
        const [x, y] = places[key];
        const isRenaming = html.startsWith('<div');
        return html.replace(
          /^<\w+/,
          `$& data-key="${isRenaming ? 'renaming ' : ''}${encodeURIComponent(key)}" style="translate:${x}px ${y}px"`,
        );
      })
      .join(''),
  );
}

/** Disks that are not plugged in keep their places for the next time. */
const disksAway = (old, keys) =>
  Object.fromEntries(
    Object.entries(old).filter(([key]) => key.startsWith('disk:') && !keys.includes(key)),
  );

/** Shows new places. The icons glide to them when somebody asked for order. */
function change(next, glides = false) {
  const box = $('#desktop-icons');
  box.classList.toggle('gliding', glides);
  if (glides) setTimeout(() => box.classList.remove('gliding'), 400);
  // Who moves an icon by hand wants no other order any more. The others stay where they are.
  if (prefs.desktopSort !== 'none') setPref('desktopSort', 'none');
  keep(next);
  renderDesktopIcons();
}

const keyOf = (node) => decodeURIComponent(node.dataset.key ?? '');

/** Icons that were dragged over the desktop. */
function move(nodes, dx, dy) {
  const keys = nodes.map(keyOf).filter((key) => places[key]);
  change({ ...known(), ...shift(keys, places, [dx, dy], area(), cell(), prefs.desktopSnap) });
}

/** Files that came from elsewhere lie where they were dropped. */
function placeFiles(refs, { clientX, clientY }) {
  const { width } = cell();
  const keys = refs.map(findItem).filter(Boolean).map(fileKey);
  const others = Object.fromEntries(Object.entries(places).filter(([key]) => !keys.includes(key)));
  const at = [clientX - width / 2, clientY - prefs.desktopIconSize / 2];
  change({
    ...known(),
    ...dropAround(keys, others, at, area(), cell(), prefs.desktopSnap),
  });
}

/** Sorting by something once more, or for the first time, puts all icons in order. */
function sortBy(order) {
  const box = $('#desktop-icons');
  box.classList.add('gliding');
  setTimeout(() => box.classList.remove('gliding'), 400);
  // Without an order the icons stay where they are, and can be moved from there.
  if (order === 'none') keep({ ...known(), ...places });
  setPref('desktopSort', order);
}

/** Bigger icons need more room, so they go to the nearest places of the new grid. */
function resize(size) {
  setPref('desktopIconSize', Number(size));
  if (prefs.desktopSnap && prefs.desktopSort === 'none')
    change({ ...known(), ...cleanUp(places, area(), cell()) }, true);
}

/* ---------- Drawing and the menu ---------- */

export function renderDesktop() {
  renderDesktopIcons();
  renderDesktopWidgets();
}

/** Drags a selection box over the desktop. A plain click puts the open windows into the dock. */
function startBox(event) {
  const scene = event.target.closest('#scene');
  if (event.button !== 0 || !scene || event.target.closest('button, input, .sticky')) return;
  select([]);
  // A click that closes a menu does nothing else.
  const press = isOnApp(event) ? returnToApps : clickBeside;
  const click = somethingIsOnTop() ? undefined : press;
  dragBox(event, scene, { choose: select, click });
}

const chosen = (pref, value) => ({ checked: prefs[pref] === value });

const orderItems = () =>
  submenu(
    'Sort By',
    SORTS.map(([id, name]) => item(name, 'desktop:sort', id, chosen('desktopSort', id))).join(''),
  ) +
  item('Clean Up', 'desktop:clean', '', { disabled: prefs.desktopSort !== 'none' }) +
  item('Snap to Grid', 'desktop:toggle', 'desktopSnap', { checked: prefs.desktopSnap }) +
  submenu(
    'Icon Size',
    SIZES.map(([size, name]) =>
      item(name, 'desktop:size', size, chosen('desktopIconSize', size)),
    ).join(''),
  ) +
  item('Show Disks', 'desktop:toggle', 'desktopDisks', { checked: prefs.desktopDisks });

/** A click on the desktop puts it in front, so keys such as F2 and Delete act on its files. */
function takeFocus({ target }) {
  if (document.body.matches('.overview, .under-apps')) return;
  if (target.closest('#scene') && getActive()) giveKeysToDesktop();
}

/** The menu of the desktop does not open for a press that was meant for an app. */
function keepMenuAway(event) {
  if (!event.target.closest?.('#scene') || !isOnApp(event)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!somethingIsOnTop()) returnToApps();
}

export function initDesktop() {
  document.addEventListener('pointerdown', takeFocus);
  document.addEventListener('pointerdown', startBox);
  document.addEventListener('contextmenu', keepMenuAway, true);
  setDesktop({ move });
  setPlacing(placeFiles);
  registerActions({
    'desktop:sort': sortBy,
    'desktop:clean': () => change({ ...known(), ...cleanUp(places, area(), cell()) }, true),
    'desktop:size': resize,
    'desktop:toggle': (key) => setPref(key, !prefs[key]),
  });
  onPrefChange((key) => {
    if (/^desktop(Sort|Snap|IconSize|Disks)$/.test(key)) renderDesktopIcons();
  });
  addEventListener('resize', renderDesktopIcons);
  addContextMenu(
    '#scene',
    () =>
      item('New Folder', 'files:new', 'desktop') +
      newFileMenu('desktop') +
      item('New Sticky Note', 'stickies:new', 'here') +
      item('Paste', 'files:paste', 'desktop', { keys: '⌘V', disabled: !canPasteOnDesktop() }) +
      terminalRow('desktop') +
      line +
      orderItems() +
      line +
      item('Change Wallpaper…', 'settings:open', 'wallpaper', { icon: 'pictures' }) +
      item('Edit Widgets…', 'widgets:edit', '', { icon: 'widgets' }) +
      line +
      item('Show Desktop', 'desktop:show', '', { keys: 'F11' }) +
      item('Mission Control', 'mission-control', '', { keys: 'F3' }) +
      item('Desktop &amp; Dock Settings…', 'settings:open', 'dock'),
  );
}
