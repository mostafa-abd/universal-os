/**
 * How a window of a real app comes out of the dock and goes back into it. The compositor only shows
 * it or not, so the page moves its last small picture, and the window takes its place at the end.
 */
import { $ } from '../core/dom.js';
import { reducedMotion } from '../core/prefs.js';
import { call } from '../core/system.js';
import { iconFor } from '../data/apps.js';
import { lookOf, mended } from './window-looks.js';
import { fillsAll } from './room.js';
import { desktopArea } from './windows.js';

const DURATION = 260;
/** So long the news of a window takes until they are here. */
const LATE = 40;
/** So long somebody who pressed an icon waits for a picture at most. */
const PATIENCE = 120;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Where the picture ends. `place` is where the window was when the bridge made the picture: left,
 * top, width and height as parts of the screen. When nobody knows that, the picture of a window that
 * does not fill the room only comes near the middle and fades there.
 */
export function goalOf({ maximized, full }, picture, area, screen, place) {
  if (full) return { x: 0, y: 0, ...screen };
  if (maximized) return area;
  if (place) {
    const [x, y, width, height] = place;
    return {
      x: x * screen.width,
      y: y * screen.height,
      width: width * screen.width,
      height: height * screen.height,
    };
  }
  const scale = Math.min((area.width * 0.6) / picture.width, (area.height * 0.7) / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  return {
    x: area.x + (area.width - width) / 2,
    y: area.y + (area.height - height) / 2,
    width,
    height,
  };
}

export const iconOf = (key) => $(`#dock [data-action="dock:open"][data-value="${key}"]`);

async function pictureOf({ id }) {
  const look = lookOf(id);
  if (look) return look;
  const ask = call('windows.pictures', [id]).then(async (found) => {
    if (!found?.[id]) return null;
    const image = new Image();
    image.alt = '';
    image.src = found[id];
    await image.decode();
    return mended(image);
  });
  return Promise.race([ask, pause(PATIENCE)]).catch(() => null);
}

const placeOf = (win) =>
  win.maximized || win.full || win.elsewhere
    ? null
    : Promise.race([call('windows.places', [win.id]), pause(PATIENCE)]).then(
        (found) => found?.[win.id] ?? null,
        () => null,
      );

/**
 * Puts the picture at its large place. `play(isBack, gone)` moves it, as if the movement had begun
 * `gone` ms ago, and `remove()` takes it away. `isExact` says whether the window is at that place.
 */
async function prepare(win) {
  if (reducedMotion() || !iconOf(win.key)) return null;
  const [image, place] = await Promise.all([pictureOf(win), placeOf(win)]);
  if (!image) return null;
  const screen = { width: innerWidth, height: innerHeight };
  const natural = {
    width: image.naturalWidth ?? image.width,
    height: image.naturalHeight ?? image.height,
  };
  const goal = goalOf(win, natural, roomOf(win), screen, place);
  image.className = 'moving-app';
  image.style.cssText = `left:${goal.x}px;top:${goal.y}px;width:${goal.width}px;height:${goal.height}px`;
  document.body.append(image);
  return wayOf(win, image, goal, Boolean(win.maximized || win.full || place));
}

/** The room that an app fills. */
export const roomOf = (win) =>
  win.full || fillsAll(win)
    ? { x: 0, y: 0, width: innerWidth, height: innerHeight }
    : { x: 0, ...desktopArea() };

/** `image` is on the page already, at its large place `goal`. */
function wayOf(win, image, goal, isExact) {
  const from = iconOf(win.key).getBoundingClientRect();
  const x = from.x + from.width / 2 - goal.x - goal.width / 2;
  // A dock that hides, or that comes back just now, lies below the screen.
  const bottom = Math.min(from.y + from.height / 2, innerHeight - from.height / 2);
  const y = bottom - goal.y - goal.height / 2;
  const small = {
    transform: `translate(${x}px,${y}px) scale(${from.width / goal.width})`,
    opacity: 0,
  };
  const large = { transform: 'none', opacity: isExact ? 1 : 0 };
  return {
    element: image,
    isExact,
    play: (isBack, gone = 0) => {
      const way = image.animate(
        [
          isBack ? large : small,
          { opacity: 1, offset: isBack ? 0.7 : 0.3 },
          isBack ? small : large,
        ],
        { duration: DURATION, easing: 'cubic-bezier(.3,0,.15,1)', fill: 'forwards' },
      );
      way.currentTime = Math.min(gone, DURATION / 2);
      return way.finished.catch(() => {});
    },
    remove: () => image.remove(),
  };
}

/** Ends when the window may appear. Answers with what takes the picture away, or null. */
export async function growFromDock(win) {
  const motion = await prepare(win);
  if (!motion) return null;
  await motion.play(false);
  return motion.remove;
}

/**
 * `leave()` takes the window from the screen. `next` is the app behind it, which fills the room, and
 * its picture is seen until it is there itself. Without one only a window with a known place moves.
 * Answers with what takes the pictures away, or null.
 */
export async function shrinkToDock(win, leave, next) {
  const behind = next ? await pictureOf(next) : null;
  let motion = next && !behind ? null : await prepare(win);
  if (motion && !motion.isExact) {
    motion.remove();
    motion = null;
  }
  if (motion && behind) {
    const { x = 0, y, width, height } = desktopArea();
    behind.className = 'moving-app';
    behind.style.cssText = `left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
    motion.element.before(behind);
  }
  leave();
  if (!motion) return null;
  await pause(60);
  await motion.play(true);
  motion.remove();
  return behind && (() => behind.remove());
}

/**
 * For an app that was put away by a button of its own title bar. It was gone before the page heard of
 * it, at `since`. Its picture lay below it, and starts from there. When it did not fill the room, or
 * other apps lay in between, the picture is on its way already when it is seen first.
 */
export async function followToDock(win, since = performance.now()) {
  const image = iconOf(win.key) && takeLast(win);
  const motion = image ? wayOf(win, image, roomOf(win), true) : await prepare(win);
  if (motion?.isExact) await motion.play(true, image ? 0 : performance.now() - since + LATE);
  motion?.remove();
}

/* ---------- An app that starts, and one that ends ---------- */

/** An app that has no window by then shows one later, or never. */
const LONGEST = 8000;
/**
 * So long the page stays over another app for the card. That app is only a picture meanwhile, so
 * it comes back after this, also when the new one is not there yet.
 */
const OVER_APPS = 1500;
let endOpening = () => {};

/** A card with the icon grows out of the dock and waits in the middle for the first window. */
export function showOpening(key) {
  endOpening();
  const icon = iconOf(key);
  if (reducedMotion() || !icon) return;
  const from = icon.getBoundingClientRect();
  const { y, height } = desktopArea();
  const card = document.createElement('div');
  card.className = 'opening-app';
  card.innerHTML = iconFor(key);
  card.style.top = `${y + height / 2}px`;
  document.body.append(card);
  // While this is set the page stays in front, see MODES in real-windows.js.
  const { classList } = document.body;
  classList.add('app-opens');
  const leave = setTimeout(() => classList.remove('app-opens'), OVER_APPS);
  const x = from.x + from.width / 2 - innerWidth / 2;
  const down = from.y + from.height / 2 - y - height / 2;
  card.animate(
    [{ transform: `translate(${x}px,${down}px) scale(0.2)`, opacity: 0 }, { transform: 'none' }],
    { duration: DURATION, easing: 'cubic-bezier(.3,0,.15,1)' },
  );
  const end = () => {
    clearTimeout(timer);
    clearTimeout(leave);
    classList.remove('app-opens');
    removeEventListener('pointerdown', end, true);
    card
      .animate([{}, { opacity: 0, scale: 1.15 }], { duration: 140, fill: 'forwards' })
      .finished.catch(() => {})
      .then(() => card.remove());
    endOpening = () => {};
  };
  const timer = setTimeout(end, LONGEST);
  // Somebody does something else meanwhile.
  setTimeout(() => endOpening === end && addEventListener('pointerdown', end, true));
  endOpening = end;
}

/** The window is there, or the app did not start. */
export const hideOpening = () => endOpening();

/**
 * The app in front and its last picture. That lies on the page right under the app, so when the app
 * is gone, the picture is seen in its place at once and not the bare desktop.
 */
let last = { win: null, image: null, time: -Infinity };
let timer = 0;
/** The bridge makes one when the window had the time to draw itself. */
const SETTLED = 1800;

function layBelow() {
  const { x, y, width, height } = roomOf(last.win);
  last.image.style.cssText = `left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
}

/** Another page in the same window looks different, but nobody needs a picture of each. */
const OFTEN = 10_000;

/**
 * Only of an app that fills the room. The place of any other one can change without any news.
 * `look(win)` makes a clear picture of it, where the bridge has only a small one.
 */
export function rememberFront(win, look) {
  const mine = win && (win.maximized || win.full) ? win : null;
  const isSame = mine?.id === last.win?.id;
  const isNews = !isSame || mine?.title !== last.win?.title;
  if (!isSame) {
    last.image?.remove();
    last = { win: mine, image: null, time: -Infinity };
  } else if (mine) last.win = mine;
  if (!isNews) return;
  clearTimeout(timer);
  if (!mine || reducedMotion()) return;
  const now = last;
  const renew = async () => {
    // An app that may have no picture has no small one either.
    const small = await pictureOf(now.win);
    if (small) await look(now.win);
    const image = small && (lookOf(now.win.id) ?? small);
    if (now !== last || !image) return;
    image.className = 'moving-app below';
    image.hidden = !isCovered;
    last.image?.remove();
    Object.assign(last, { image, time: performance.now() });
    layBelow();
    document.body.append(image);
  };
  timer = setTimeout(renew, Math.max(SETTLED, last.time + OFTEN - performance.now()));
}

/** Whether the app itself is above its picture now. */
let isCovered = false;
export function coverPicture(isAbove) {
  if (isAbove === isCovered) return;
  isCovered = isAbove;
  if (!last.image) return;
  layBelow();
  last.image.hidden = !isAbove;
}

/** The picture of this window, if it is still seen in its place. From now on it belongs to the caller. */
function takeLast({ id }) {
  const { win, image } = last;
  if (!image || image.hidden || id !== win.id) return null;
  last = { win: null, image: null, time: -Infinity };
  image.classList.remove('below');
  return image;
}

/**
 * The window is gone already, or has its small size again. So its last picture shrinks and fades in
 * the place that it had, below any other app that is there.
 */
export function showEnd(win) {
  const image = takeLast(win);
  image
    ?.animate([{}, { scale: 0.9, opacity: 0 }], {
      duration: 170,
      easing: 'cubic-bezier(.4,0,1,1)',
      fill: 'forwards',
    })
    .finished.catch(() => {})
    .then(() => image.remove());
}
