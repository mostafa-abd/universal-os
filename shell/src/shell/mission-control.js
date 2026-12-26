import { registerActions } from '../core/actions.js';
import { $, $$, esc, isSmallScreen, on } from '../core/dom.js';
import { timings } from '../core/motion.js';
import { copyOf } from '../core/snapshot.js';
import { symbol } from '../art/icons.js';
import { isAppLocked } from '../data/app-locks.js';
import { appName, iconFor } from '../data/apps.js';
import { appOf } from '../data/system-apps.js';
import { wallpaperThumb } from './appearance.js';
import { closePopovers, putAside } from './overlays.js';
import { pictureOf } from './real-full.js';
import {
  frontApp,
  fullWindowOf,
  onRealWindows,
  realWindows,
  showRealWindow,
} from './real-windows.js';
import { holdGlass } from './transitions.js';
import { returnWindows } from './show-desktop.js';
import { initSpaceNames } from './space-names.js';
import {
  addSpace,
  currentSpace,
  hasOwnName,
  isDesktop,
  MAX_SPACES,
  spaceName,
  spaces,
} from './spaces.js';
import {
  activeApp,
  deleteSpace,
  finishSpaceSlide,
  focusWindow,
  isOut,
  onWindowsChange,
  poses,
  repose,
  switchSpace,
  visibleWindows,
  windowName,
  windows,
  windowsOf,
} from './windows.js';

const THUMB = 148;
let open = false;
/** The app whose windows are shown on their own, or null for all of them. */
let only = null;
let shownSpace = 1;
/** Transform of every window on screen, by app id. */
let layout = new Map();
/** The windows that were there when they got their places. */
let placed = [];

/** Picks the grid that keeps windows as large as possible. */
export function overviewLayout(boxes, width, height, gap = 36) {
  let best = { scale: 0 };
  for (let columns = 1; columns <= boxes.length; columns++) {
    const rows = Math.ceil(boxes.length / columns);
    const cellWidth = (width - gap * (columns + 1)) / columns;
    const cellHeight = (height - gap * (rows + 1)) / rows;
    const scale = Math.min(
      0.9,
      ...boxes.map((box) => Math.min(cellWidth / box.width, cellHeight / box.height)),
    );
    if (scale > best.scale) best = { scale, columns, rows, cellWidth, cellHeight };
  }
  return boxes.map((box, i) => {
    const row = Math.floor(i / best.columns);
    const inRow = row === best.rows - 1 ? boxes.length - row * best.columns : best.columns;
    const offset = (width - inRow * best.cellWidth - (inRow + 1) * gap) / 2;
    return {
      scale: best.scale,
      x: offset + gap + (i % best.columns) * (best.cellWidth + gap) + best.cellWidth / 2,
      y: gap + row * (best.cellHeight + gap) + best.cellHeight / 2,
    };
  });
}

/* ---------- Spaces bar ---------- */

function renderBar(added) {
  const bar = $('#spaces-bar');
  const only = spaces.filter((space) => !space.app).length === 1;
  bar.innerHTML = `<div>${spaces
    .map((space) => {
      const name = esc(spaceName(space, appName));
      const isOwn = hasOwnName(space);
      const label = space.app
        ? `<small>${name}</small>`
        : `<button class="name" ${on('space:name', space.id)} data-name="${space.id}" title="Rename" dir="auto" ${isOwn ? '' : 'data-ours'}>${name}</button>`;
      const remove =
        only || space.app
          ? ''
          : `<button class="remove" ${on('space:remove', space.id)} aria-label="Remove ${name}">${symbol('close', 2.6)}</button>`;
      return `<div class="space ${space.id === added ? 'added' : ''}"><button ${on('space:go', space.id)} data-space="${space.id}" ${space.id === currentSpace() ? 'aria-current="true"' : ''} ${isOwn ? 'translate="no"' : ''} aria-label="${name}"><span class="thumb"></span></button>${remove}${label}</div>`;
    })
    .join(
      '',
    )}</div><button class="add" ${on('space:add')} aria-label="Add a desktop" ${spaces.length >= MAX_SPACES ? 'disabled' : ''}>${symbol('plus', 1.7)}</button>`;

  const height = Math.round((THUMB * innerHeight) / innerWidth);
  for (const button of $$('[data-space]', bar)) {
    Object.assign($('.thumb', button).style, {
      height: `${height}px`,
      backgroundImage: wallpaperThumb(),
    });
  }
}

/** Shows small copies of the windows on the thumbnails. They take a while to make. */
function fillThumbs() {
  for (const button of $$('#spaces-bar [data-space]')) {
    const stage = document.createElement('div');
    stage.style.cssText = `width:${innerWidth}px;height:${innerHeight}px;scale:${THUMB / innerWidth}`;
    for (const win of windows.values()) {
      if (isOut(win) || win.space !== Number(button.dataset.space)) continue;
      const { left, top, width, height: tall, zIndex } = win.element.style;
      const copy = copyOf(win.element);
      copy.hidden = false;
      Object.assign(copy.style, { left, top, width, height: tall, zIndex });
      stage.append(copy);
    }
    // An app in full screen: its last picture, or else its icon.
    const real = fullWindowOf(Number(button.dataset.space));
    const thumb = $('.thumb', button);
    if (real) {
      thumb.innerHTML = `<span class="real">${iconFor(real.program)}</span>`;
      $('.real', thumb).append((!isAppLocked(real.key) && pictureOf(real.id)) || '');
    } else thumb.replaceChildren(stage);
  }
}

/* ---------- Windows of real apps ---------- */

/** Nobody but the compositor knows their size, and it does not give their picture. */
const REAL = { width: 860, height: 560 };

const realCard = ({ id, key, program, title }, { x, y, scale }, top) => {
  const [width, height] = [REAL.width * scale, REAL.height * scale];
  const name = esc(appName(program));
  return `<button data-real="${id}" ${isAppLocked(key) ? 'data-locked' : ''} aria-label="${name}: ${esc(title)}" style="left:${x - width / 2}px;top:${y + top - height / 2}px;width:${width}px;height:${height}px"><span class="real-bar"><i></i><i></i><i></i><b dir="auto">${esc(title)}</b></span>${iconFor(program)}<small>${name}</small></button>`;
};

let shownCards = '';
function drawCards(html) {
  // The same cards stay as they are, so they do not appear a second time.
  if (html === shownCards) return;
  $('#overview-apps').innerHTML = shownCards = html;
  for (const card of $$('#overview-apps [data-real]:not([data-locked])')) {
    const picture = pictureOf(Number(card.dataset.real));
    if (picture) card.append(picture);
  }
}

function openReal(card) {
  closeOverview();
  showRealWindow(Number(card.dataset.real));
}

/* ---------- Open and close ---------- */

function arrange() {
  shownSpace = currentSpace();
  placed = visibleWindows().map(([id]) => id);
  const shown = visibleWindows()
    .filter(([id]) => !only || appOf(id) === only)
    .sort((a, b) => a[1].element.offsetLeft - b[1].element.offsetLeft);
  const boxes = shown.map(([, { element }]) => ({
    x: element.offsetLeft,
    y: element.offsetTop,
    width: element.offsetWidth,
    height: element.offsetHeight,
  }));
  const others = realWindows().filter(({ key }) => !only || key === only);
  const top = $('#spaces-bar').offsetHeight - 8;
  const all = [...boxes, ...others.map(() => REAL)];
  const spots = all.length ? overviewLayout(all, innerWidth, innerHeight - top - 88) : [];
  drawCards(others.map((win, i) => realCard(win, spots[shown.length + i], top)).join(''));
  layout = new Map(
    shown.map(([id], i) => {
      const { x, y, scale } = spots[i];
      const box = boxes[i];
      const dx = x - box.x - box.width / 2;
      const dy = y + top - box.y - box.height / 2;
      return [id, `translate(${dx}px, ${dy}px) scale(${scale})`];
    }),
  );
  $('#overview-labels').innerHTML = all.length ? '' : '<p>No open windows</p>';
  windows.forEach((win, id) =>
    win.element.classList.toggle('aside', Boolean(only) && appOf(id) !== only),
  );
}

let arrival;

/**
 * Every window moves at once here, which is a lot to draw without a graphics card. The glass
 * of the dock rests until they arrive, and slow work waits for `then`.
 */
function whenArrived(then) {
  setTimeout(holdGlass(), timings.overview.duration);
  clearTimeout(arrival);
  arrival = setTimeout(then, timings.overview.duration);
}

poses.push((id) => (open && layout.get(id)) || null);

/** Shows the dialog again that was open before. */
let comeBack = () => {};

export function closeOverview(pick) {
  if (!open) return;
  open = false;
  only = null;
  windows.forEach((win) => win.element.classList.remove('aside'));
  layout.clear();
  document.body.classList.add('leaving-overview');
  whenArrived(() => {
    document.body.classList.remove('leaving-overview');
    $('#spaces-bar').replaceChildren();
  });
  document.body.classList.remove('overview');
  $('#overview-labels').innerHTML = '';
  drawCards('');
  comeBack();
  if (pick) focusWindow(pick);
  repose();
}

function openOverview(app) {
  if (open) return closeOverview();
  if (isSmallScreen()) return;
  only = windowsOf(app).length || realWindows().some(({ key }) => key === app) ? app : null;
  closePopovers();
  comeBack = putAside();
  finishSpaceSlide();
  returnWindows(null);
  open = true;
  document.body.classList.remove('leaving-overview');
  document.body.classList.add('overview');
  whenArrived(fillThumbs);
  renderBar();
  arrange();
  repose();
}

function refresh(added) {
  renderBar(added);
  fillThumbs();
  arrange();
  repose();
}

/* ---------- Pointer ---------- */

/** How far a window goes in the overview, and how small it gets. */
const poseOf = (id) =>
  layout
    .get(id)
    .match(/translate\((.+)px, (.+)px\) scale\((.+)\)/)
    .slice(1)
    .map(Number);

function showLabel(event) {
  if (!open) return;
  const element = event.target.closest('#windows > .window');
  const labels = $('#overview-labels');
  if (!layout.has(element?.dataset.window)) {
    if (labels.firstElementChild?.matches('span')) labels.innerHTML = '';
    return;
  }
  // The window may still be on its way, so this is where it arrives.
  const [x, y, scale] = poseOf(element.dataset.window);
  const left = element.offsetLeft + element.offsetWidth / 2 + x;
  const bottom =
    element.offsetTop + element.offsetHeight / 2 + y + (element.offsetHeight * scale) / 2;
  const name = windowName(element.dataset.window);
  labels.innerHTML = `<span style="left:${left}px;top:${bottom + 10}px">${name}</span>`;
}

/** A window can be dragged up to another desktop. A plain click opens it. */
function startDrag(event) {
  if (!open || event.target.closest('#dock, #menu-bar, .popover, #spaces-bar')) return;
  event.stopPropagation();
  event.preventDefault();
  const card = event.target.closest('[data-real]');
  if (card) return openReal(card);
  const element = event.target.closest('#windows > .window');
  if (!element) return closeOverview();
  const id = element.dataset.window;
  const [x, y, scale] = poseOf(id);
  const barHeight = $('#spaces-bar').offsetHeight;
  let moved = false;
  let target = null;

  const move = (e) => {
    const dx = e.clientX - event.clientX;
    const dy = e.clientY - event.clientY;
    if (!moved && Math.hypot(dx, dy) < 5) return;
    moved = true;
    $('#overview-labels').innerHTML = '';
    element.classList.add('carried');
    // Near the bar the window shrinks around the pointer to the size of a thumbnail.
    const near = Math.min(1, Math.max(0, (barHeight + 160 - e.clientY) / 160));
    const small = scale + ((THUMB * 0.6) / element.offsetWidth - scale) * near;
    const grabX = event.clientX - (element.offsetLeft + element.offsetWidth / 2 + x);
    const grabY = event.clientY - (element.offsetTop + element.offsetHeight / 2 + y);
    const keep = 1 - small / scale;
    element.style.transform = `translate(${x + dx + grabX * keep}px, ${y + dy + grabY * keep}px) scale(${small})`;
    target?.classList.remove('target');
    element.style.pointerEvents = 'none';
    const under = document.elementFromPoint(e.clientX, e.clientY);
    element.style.pointerEvents = '';
    target = under?.closest('[data-space], #spaces-bar .add') ?? null;
    target?.classList.add('target');
  };
  const end = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    element.classList.remove('carried');
    if (!moved) return closeOverview(id);
    const win = windows.get(id);
    const isNew = target?.matches('.add');
    const space = isNew ? addSpace() : Number(target?.dataset.space);
    if (win && space && isDesktop(space) && !win.full) win.space = space;
    focusWindow(visibleWindows()[0]?.[0]);
    finishSpaceSlide();
    refresh(isNew ? space : null);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
}

export function initMissionControl() {
  initSpaceNames(() => open && refresh());
  registerActions({
    'mission-control': () => openOverview(),
    'mission-control:app': () => openOverview(frontApp() ?? activeApp()),
    'space:go': (id) => {
      closeOverview();
      switchSpace(Number(id));
    },
    'space:add': () => refresh(addSpace()),
    'space:remove': (id) => {
      deleteSpace(Number(id));
      refresh();
    },
  });
  // Moving to another desktop keeps the view open and shows the windows of that one.
  onWindowsChange((id) => {
    if (!open) return;
    if (shownSpace === currentSpace()) {
      // One that was opened from the dock or with a key would cover the others in its full size.
      if (id && !placed.includes(id)) closeOverview();
      return;
    }
    finishSpaceSlide();
    refresh();
  });
  // An app can close or open a window meanwhile.
  onRealWindows(() => {
    if (!open) return;
    arrange();
    repose();
  });
  document.addEventListener('pointerdown', startDrag, true);
  document.addEventListener('pointerover', showLabel);
  // The press already did the work, so the click must not reach the window.
  document.addEventListener(
    'click',
    (event) => {
      if (!open || event.target.closest('#dock, #menu-bar, .popover, #spaces-bar')) return;
      event.stopPropagation();
      event.preventDefault();
      // Enter on a card, which no press came before.
      const card = !event.detail && event.target.closest('[data-real]');
      if (card) openReal(card);
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !open) return;
    // The next Escape is for the dialog that comes back.
    event.preventDefault();
    closeOverview();
  });
  addEventListener('resize', () => closeOverview());
}
