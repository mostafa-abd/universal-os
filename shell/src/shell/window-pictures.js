/**
 * Small pictures of open windows, for the preview over the dock and for the app switcher. A window
 * of the shell is copied and drawn small. Those of real apps are made by the bridge while they are
 * in front, see system/src/window_pictures.rs. Without one there is a card with the icon.
 */
import { $, $$, esc } from '../core/dom.js';
import { copyOf } from '../core/snapshot.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { appName, iconFor } from '../data/apps.js';
import { hasAppLock, isAppLocked, locksAreKnown, onAppLocksChange } from '../data/app-locks.js';
import { pictureOf } from './real-full.js';
import { allRealWindows, onRealWindows } from './real-windows.js';
import { lookOf, mended } from './window-looks.js';
import { windows, windowsOf } from './windows.js';

/** The windows of an app: { id, key, title, real }. `id` is a number for those of real apps. */
export function picturesOf(app) {
  // In a fixed order, so that none moves when another one is used.
  const own = windowsOf(app)
    .toSorted()
    .map((id) => ({ id, key: app, title: titleOf(id) }));
  const real = allRealWindows()
    .filter(({ key }) => key === app)
    .map(({ id, program, title }) => ({ id, key: program, title, real: true }));
  return [...own, ...real].map((one) =>
    isAppLocked(app) ? { ...one, title: appName(app), locked: true } : one,
  );
}

/** What the window itself shows as its title, such as the folder in Files. */
const titleOf = (id) => $('.title b', windows.get(id).element)?.textContent.trim() || appName(id);

/** The place of a picture. `fillPictures` puts it there, only when it can be seen. */
export const pictureFrame = ({ id, key, locked, real }) =>
  `<span class="window-picture" data-picture="${esc(id)}" ${real ? 'data-real' : ''} ${locked ? 'data-locked' : ''}>${iconFor(key)}${locked ? `<em>${symbol('lock', 2.2)}</em>` : ''}</span>`;

function copyOfWindow(id, frame) {
  const win = windows.get(id);
  if (!win) return null;
  const { width, height } = win.element.style;
  const wide = width.endsWith('px') ? parseFloat(width) : innerWidth;
  const tall = parseFloat(height) || innerHeight;
  const scale = Math.min(frame.clientWidth / wide, frame.clientHeight / tall);
  const copy = copyOf(win.element);
  // Whoever looks for the window must not find its picture.
  delete copy.dataset.window;
  copy.hidden = false;
  copy.style.cssText = `left:0;top:0;width:${wide}px;height:${tall}px`;
  const stage = document.createElement('span');
  stage.className = 'window-copy';
  stage.style.cssText = `width:${wide}px;height:${tall}px;scale:${scale};left:${(frame.clientWidth - wide * scale) / 2}px;top:${(frame.clientHeight - tall * scale) / 2}px`;
  stage.append(copy);
  return stage;
}

function put(picture, frame) {
  $('[data-extra="picture"]', frame)?.remove();
  frame.classList.toggle('drawn', Boolean(picture));
  if (!picture) return;
  picture.dataset.extra = 'picture';
  frame.prepend(picture);
}

/** Makes the pictures in this part of the page. They are gone with it. */
export function fillPictures(root) {
  for (const frame of $$('.window-picture:not([data-locked], [data-real])', root))
    put(copyOfWindow(frame.dataset.picture, frame), frame);
  return fillReal(root);
}

/** Only those of real apps, which can be asked for again as soon as there is a newer one. */
export async function fillReal(root) {
  const frames = $$('.window-picture[data-real]:not([data-locked])', root);
  if (!frames.length || !system) return;
  const idOf = (frame) => Number(frame.dataset.picture);
  const found = await call('windows.pictures', frames.map(idOf)).catch(() => ({}));
  const drawn = frames.map(async (frame) => {
    const address = found[idOf(frame)];
    if (!address) return put(pictureOf(idOf(frame)), frame);
    const image = new Image();
    image.alt = '';
    image.src = address;
    // The one before stays until this one can be drawn.
    await image.decode().then(
      () => mayShow(idOf(frame)) && put(lookOf(idOf(frame)) ?? mended(image), frame),
      () => {},
    );
  });
  await Promise.all(drawn);
}

/* ---------- Which windows may have one ---------- */

const hasLock = ({ key, program }) => hasAppLock(key) || hasAppLock(program);
const allowed = () => (locksAreKnown() ? allRealWindows().filter((win) => !hasLock(win)) : []);
const mayShow = (id) => allowed().some((win) => win.id === id);
let told = null;
/** One after the other, or an older list could be the last to arrive. */
let telling = Promise.resolve();

function tell() {
  // In a fixed order, so that nothing is sent when only another window comes to the front.
  const ids = allowed()
    .map(({ id }) => id)
    .sort((a, b) => a - b);
  if (ids.join() === told) return;
  told = ids.join();
  telling = telling.then(() => call('windows.pictured', ids)).catch(() => (told = null));
  for (const frame of $$('.window-picture[data-real]'))
    if (!ids.includes(Number(frame.dataset.picture))) put(null, frame);
}

/** An app with a password never has a picture, also while it is open. */
export function initWindowPictures() {
  if (!system) return;
  onRealWindows(tell);
  onAppLocksChange(tell);
}
