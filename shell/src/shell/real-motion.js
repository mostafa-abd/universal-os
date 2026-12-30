/**
 * How a window of a real app comes out of the dock and goes back into it. The compositor only shows
 * it or not, so the page moves its last small picture, and the window takes its place at the end.
 */
import { $ } from '../core/dom.js';
import { reducedMotion } from '../core/prefs.js';
import { call } from '../core/system.js';
import { iconFor } from '../data/apps.js';
import { desktopArea } from './windows.js';

const DURATION = 260;
/** So long somebody who pressed an icon waits for a picture at most. */
const PATIENCE = 120;
/** The window needs a moment to be drawn above the page. */
const HANDOVER = 160;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Where the picture ends. Nobody tells where a window is, unless it fills the room, so the picture
 * of any other one only comes near the middle and fades there.
 */
export function goalOf({ maximized, full }, picture, area, screen) {
  if (full) return { x: 0, y: 0, ...screen };
  if (maximized) return area;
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

const iconOf = (key) => $(`#dock [data-action="dock:open"][data-value="${key}"]`);

async function pictureOf({ id }) {
  const ask = call('windows.pictures', [id]).then(async (found) => {
    if (!found?.[id]) return null;
    const image = new Image();
    image.alt = '';
    image.src = found[id];
    await image.decode();
    return image;
  });
  return Promise.race([ask, pause(PATIENCE)]).catch(() => null);
}

/** Puts the picture at its large place. `play(isBack)` moves it, and `remove()` takes it away. */
async function prepare(win) {
  const icon = iconOf(win.key);
  if (reducedMotion() || !icon) return null;
  const image = await pictureOf(win);
  if (!image) return null;
  const screen = { width: innerWidth, height: innerHeight };
  const natural = { width: image.naturalWidth, height: image.naturalHeight };
  const goal = goalOf(win, natural, { x: 0, ...desktopArea() }, screen);
  const from = icon.getBoundingClientRect();
  image.className = 'moving-app';
  image.style.cssText = `left:${goal.x}px;top:${goal.y}px;width:${goal.width}px;height:${goal.height}px`;
  document.body.append(image);
  const x = from.x + from.width / 2 - goal.x - goal.width / 2;
  const y = from.y + from.height / 2 - goal.y - goal.height / 2;
  const small = {
    transform: `translate(${x}px,${y}px) scale(${from.width / goal.width})`,
    opacity: 0,
  };
  const large = { transform: 'none', opacity: win.maximized || win.full ? 1 : 0 };
  return {
    play: (isBack) =>
      image
        .animate(
          [
            isBack ? large : small,
            { opacity: 1, offset: isBack ? 0.7 : 0.3 },
            isBack ? small : large,
          ],
          {
            duration: DURATION,
            easing: 'cubic-bezier(.3,0,.15,1)',
            fill: 'forwards',
          },
        )
        .finished.catch(() => {}),
    remove: () => image.remove(),
  };
}

/** Ends when the window may appear. */
export async function growFromDock(win) {
  const motion = await prepare(win);
  if (!motion) return;
  await motion.play(false);
  setTimeout(motion.remove, HANDOVER);
}

/** `leave()` takes the window from the screen. Only one that fills the room has a known place. */
export async function shrinkToDock(win, leave) {
  const motion = win.maximized || win.full ? await prepare(win) : null;
  leave();
  if (!motion) return;
  await pause(60);
  await motion.play(true);
  motion.remove();
}

/* ---------- An app that starts, and one that ends ---------- */

/** An app that has no window by then shows one later, or never. */
const LONGEST = 8000;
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
  const x = from.x + from.width / 2 - innerWidth / 2;
  const down = from.y + from.height / 2 - y - height / 2;
  card.animate(
    [{ transform: `translate(${x}px,${down}px) scale(0.2)`, opacity: 0 }, { transform: 'none' }],
    { duration: DURATION, easing: 'cubic-bezier(.3,0,.15,1)' },
  );
  const end = () => {
    clearTimeout(timer);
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

/** The app in front and its last picture, because the picture goes together with the window. */
let last = { id: null, image: null };
let timer = 0;
/** The bridge makes one when the window had the time to draw itself. */
const SETTLED = 1800;

export function rememberFront(win) {
  const id = win && (win.maximized || win.full) ? win.id : null;
  if (id === last.id) return;
  last = { id, image: null };
  clearTimeout(timer);
  if (id === null || reducedMotion()) return;
  const mine = last;
  timer = setTimeout(async () => (mine.image = await pictureOf({ id })), SETTLED);
}

/** The window is gone already, so its last picture shrinks and fades in its place. */
export function showEnd({ id }) {
  if (id !== last.id || !last.image) return;
  const { image } = last;
  const { x = 0, y, width, height } = desktopArea();
  image.className = 'moving-app';
  image.style.cssText = `left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
  document.body.append(image);
  image
    .animate([{}, { scale: 0.9, opacity: 0 }], {
      duration: 170,
      easing: 'cubic-bezier(.4,0,1,1)',
      fill: 'forwards',
    })
    .finished.catch(() => {})
    .then(() => image.remove());
}
