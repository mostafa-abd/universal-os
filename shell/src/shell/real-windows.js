/**
 * Windows of real apps. The compositor draws them above the page, so the page cannot put
 * anything over them. When a menu, a search or a window of the shell opens, the shell comes to
 * the front for that time. Behind a menu it shows a picture of the screen, so the apps seem to
 * stay where they are. Each window is on one desktop, or in full screen in a space of its own.
 */
import { runAction } from '../core/actions.js';
import { $, $$ } from '../core/dom.js';
import { call, onSystem, screenIsLocked, status, system } from '../core/system.js';
import { timings } from '../core/motion.js';
import { onPrefChange, prefs, reducedMotion, setPref } from '../core/prefs.js';
import { ownerOf as appOf } from '../data/office.js';
import { isReal, openApp } from '../data/real-apps.js';
import { isWindowsProgram } from '../data/store-ids.js';
import { idOfWindow } from '../data/window-owner.js';
import { isKeptFromDesktop } from './alone.js';
import { fitsBeside, zonesOf } from './beside.js';
import { behindCards } from './cards.js';
import {
  growFromDock,
  hideOpening,
  rememberFront,
  showEnd,
  showOpening,
  shrinkToDock,
} from './real-motion.js';
import { notify } from './notifications.js';
import { stepBrightness } from './picture.js';
import {
  drawStandIns,
  drawTitleBar,
  endPeek,
  initRealFull,
  keepPicture,
  watchEdges,
} from './real-full.js';
import { assignSpaces, isIn, ownerOf } from './real-spaces.js';
import { desktopIsShown, returnWindows } from './show-desktop.js';
import { currentSpace, isDesktop, spaces } from './spaces.js';
import {
  desktopArea,
  dropWindow,
  finishSpaceSlide,
  focusWindow,
  getActive,
  nearestDesktop,
  onWindowsChange,
  setRealApps,
  switchSpace,
  visibleWindows,
  windows,
} from './windows.js';

/**
 * From the back to the front: { id, app, title, active, minimized, full, elsewhere }, and `key`,
 * the app's id. `program` is the same, except that Office is four programs. real-spaces.js adds
 * `space`, `own` and `home`.
 */
let list = [];
/** True while the apps are in front of the shell. */
let above = false;
/** True while the shell is in front only for a menu or a search. */
let covered = false;
/** True as soon as the picture is there and the apps may no longer be seen themselves. */
let settled = false;
/** True while a picture of the apps lies behind the windows of the shell, or is on its way there. */
let under = false;
/** What that picture shows: the ids of the apps, and the places of the shell's own windows. */
let shot = { apps: [], own: new Map() };
/** Windows that were just asked to go. Until the compositor says so, they count as gone. */
const parting = new Map();
/** What a window of the shell and its zone are called while it has the keys beside the apps. */
let beside = null;
/** Until this time an app gets the keys only by what is done here. */
let settling = 0;
let question = 0;
/** The spaces that had a window of the shell in front when they were left. */
const shellFirst = new Set();
/** Apps that were asked to start and have no window yet. */
const starting = new Set();
/** The timer of apps that come to the front after the slide to their space, or null. */
let arriving = null;
/** The app that has to be in front of the others then. */
let wanted = null;
/** A window of the shell and one of an app that are used together: { own, id }. See pairWith. */
let pair = null;
/** True while those two are in front of everything else. */
let leads = false;
/** Ends when everything that Show Desktop put away is back. Nothing may be ordered before. */
let returned = Promise.resolve();
/** Ends when the compositor has done everything that was ordered. */
let ordered = Promise.resolve();
/** Ends when the screen shows what is meant to be there. A picture taken before shows the past. */
let steady = Promise.resolve();
/** When a window that had the keys was closed or put away. */
let leftAt = -Infinity;
/** Until this time a window that has the keys only got them on its way back. */
let quiet = 0;
/** True while the desktop takes the keys from a window of the shell. */
let desktopTakes = false;
const listeners = [];

/** A program that has nothing to ask is gone by then. */
const TO_CLOSE = 1500;

export const onRealWindows = (listener) => listeners.push(listener);
/** Hears about each window that is on the screen now and was not before. */
const arrivals = [];
export const onRealArrival = (listener) => arrivals.push(listener);
const announce = () => {
  document.body.classList.toggle('real-front', Boolean(frontApp()));
  drawEdges();
  rememberFront(above ? visible().at(-1) : null);
  listeners.forEach((listener) => listener());
};

/** The windows that can be seen in the space on the screen. */
const visible = () => list.filter((win) => isIn(win));
/** Those that come to the front now: only the one of the pair, while it leads. */
const inFront = () => {
  const partner = leads ? visible().filter((win) => win.id === pair?.id) : [];
  return partner.length ? partner : visible();
};
const windowsOf = (id) => list.filter((win) => win.key === id || win.program === id);
const lastOf = (id) => windowsOf(id).findLast((win) => isIn(win)) ?? windowsOf(id).at(-1);
/** The app in full screen that has the space on the screen for itself. */
const owner = () => ownerOf(list);

function drawEdges() {
  const front = visible().at(-1);
  drawTitleBar(owner());
  const isOver = above && !needsShell() && Boolean(front) && !front.elsewhere;
  watchEdges({
    top: isOver && Boolean(owner() || prefs.barHide),
    bottom: isOver && Boolean(owner() || prefs.dockHide),
    isPatient: Boolean(front) && isWindowsProgram(front.key),
    isFull: Boolean(owner()),
  });
}

/** Ids of apps with a window, the last used first. */
export const openApps = () => [...new Set(list.toReversed().map((win) => win.key))];
/** The real app in front of everything, or null while a window of the shell is in front. */
export const frontApp = () =>
  (!beside &&
    !desktopIsShown() &&
    (above || covered || arriving !== null) &&
    visible().at(-1)?.key) ||
  null;
/** Whether apps are seen on the screen, also while only a picture of them is there. */
export const appsAreSeen = () => (above || covered) && !desktopIsShown() && visible().length > 0;
/** Whether a press reaches the shell everywhere, because no app is in front of it. */
export const shellIsInFront = () => !above && (!covered || settled);

/** The windows that can be seen, from the back to the front. */
export const realWindows = () => visible().map(about);
export const allWindows = () => list.map(about);
const about = ({ id, key, program, title, own, minimized }) => ({
  id,
  key,
  program,
  title,
  own,
  minimized,
});
/**
 * Whether anything of a window can be seen now. A window of the shell in front hides all of this
 * display, unless it shares the place with them.
 */
export const canBeSeen = (win) =>
  isIn(win) &&
  !desktopIsShown() &&
  (Boolean(win.elsewhere) || above || covered || arriving !== null);
/** Whether an app has a window, or one of the programs of Office. */
export const isOpen = (id) => windowsOf(id).length > 0;
/** Also those of other desktops, and those that are put away, with all that is known. */
export const allRealWindows = () => list;
export const isFull = (key) => Boolean(lastOf(key)?.full);
/** The window with this space for itself: { id, key, program, title }, or nothing. */
export const fullWindowOf = (space) => ownerOf(list, space);
export const isMinimized = (key) => isOpen(key) && windowsOf(key).every((win) => win.minimized);

const fail = (key) => (error) =>
  error.running ? runAction('app:running', key) : notify(key, 'The action failed', error.message);
const inOrder = (name, ...args) =>
  (ordered = returned.then(() => call(name, ...args)).catch(() => {}));
const act = (win, what) => inOrder('windows.act', win.id, what);

/** An app with a password asks first, and then does what it was asked for. See app-lock.js. */
let mayOpen = () => true;
export const setGate = (gate) => (mayOpen = gate);

function show(key) {
  if (!mayOpen(key, () => show(key))) return;
  const own = windowsOf(key);
  returnWindows(own.length ? key : null);
  if (!own.length) {
    if (starting.has(key)) return;
    starting.add(key);
    // Under another app nobody would see it.
    if (!above) showOpening(key);
    openApp(key)
      .catch((error) => {
        hideOpening();
        fail(key)(error);
      })
      .finally(() => starting.delete(key));
    return;
  }
  // All its windows on this desktop come forward together, its last used one in front. If it has
  // none here, the way leads to the space where it was used last.
  const open = own.filter((win) => !win.minimized);
  const here = open.filter((win) => isIn(win));
  if (open.length && !here.length) {
    wanted = key;
    return switchSpace(open.at(-1).space, null);
  }
  if (!here.length) return restore(own.at(-1));
  bringUp(here);
}

/**
 * These come to the front. While the page is in front of all apps, the others come out from behind
 * it too, below these, or they would be gone from the screen.
 */
function bringUp(own) {
  const ids = own.map((win) => win.id);
  if (!above) {
    leads &&= ids.includes(pair?.id);
    const others = inFront().filter((win) => !ids.includes(win.id));
    if (others.length) inOrder('windows.back', [...others.map((win) => win.id), ...ids], leads);
  }
  own.forEach((win) => act(win, 'show'));
  beside = null;
  leaveShell();
}

/** One that was put away grows out of its icon, unless another app hides the page. */
async function restore(win) {
  parting.delete(win.id);
  if (!above && !needsShell()) await growFromDock(win);
  bringUp([win]);
}

/** Closes all windows of an app. One that is still there asks something, and has to be seen. */
export function closeAll(key) {
  const closing = windowsOf(key).map((win) => win.id);
  windowsOf(key).forEach((win) => act(win, 'close'));
  const asks = (win) => win.minimized && closing.includes(win.id);
  setTimeout(() => list.filter(asks).forEach(({ id }) => showRealWindow(id)), TO_CLOSE);
}

/** Closes one window. When it asks something first, it comes to the front for that. */
export function closeRealWindow(id) {
  const win = list.find((win) => win.id === id);
  if (!win) return;
  act(win, 'close');
  setTimeout(() => list.some((win) => win.id === id) && showRealWindow(id), TO_CLOSE);
}

/** Brings one window forward, with the others behind it as they were. */
export function showRealWindow(id) {
  const win = list.find((win) => win.id === id);
  if (!win) return;
  returnWindows(win.key);
  if (!win.minimized && !isIn(win)) {
    wanted = win.key;
    return switchSpace(win.space, null);
  }
  beside = null;
  if (win.minimized) return restore(win);
  const others = visible().filter((win) => win.id !== id);
  inOrder('windows.back', [...others.map((win) => win.id), id]);
  leaveShell();
}

/* ---------- In front or behind ---------- */

const picture = () => $('#apps-picture');
let prepared = null;

/** Taken when a press begins, before the menu it opens is on the screen itself. */
function prepare() {
  // On a locked screen there is only the lock to take a picture of.
  if (!above || !visible().length || screenIsLocked()) return;
  prepared = { time: performance.now(), own: placesOfOwn(), ...takePicture() };
}

/** The same for a panel that opens without a press. It may open when this is done. */
export async function pictureBehind() {
  prepare();
  await prepared?.path;
}

/** Ends when the bridge has a new small picture of the window in front, see window-pictures.js. */
let renewed = Promise.resolve();
export function renewPicture() {
  if (above && visible().length && !screenIsLocked())
    renewed = call('windows.renew').catch(() => {});
  return renewed;
}
/** Whoever makes a picture needs the window to stay in front, but nobody waits long for that. */
const soonRenewed = () => Promise.race([renewed, pause(200)]);

/** With what is behind the cards that are above everything, or they would stay on the picture. */
function takePicture() {
  const path = steady.then(() => call('screen.picture')).catch(() => null);
  const app = owner();
  if (app) path.then((path) => path && keepPicture(app.id, path)).catch(() => {});
  return { path, behind: behindCards() };
}

/** Puts those parts over the picture, as long as it is shown. */
function patchPicture(list = []) {
  const holder = $('#apps-behind');
  holder.replaceChildren(
    ...list.map(({ path, area: [x, y, width, full], height }) => {
      const image = new Image(width, full);
      image.style.clipPath = `inset(0 0 ${full - height}px)`;
      image.src = `file://${path}?${performance.now()}`;
      image.style.translate = `${x}px ${y}px`;
      return image;
    }),
  );
}

function hidePicture() {
  under = false;
  layUnder(false);
  picture().hidden = true;
  picture().removeAttribute('src');
  patchPicture();
}

const hideSoon = () => setTimeout(() => covered || under || hidePicture(), 120);

function stopArriving() {
  clearTimeout(arriving);
  arriving = null;
}

function leaveShell() {
  stopArriving();
  above = true;
  covered = under = false;
  // The apps need a moment to be drawn above the page.
  hideSoon();
  steady = Promise.all([steady, ordered.then(() => pause(TO_SCREEN))]);
  announce();
}

/** True while the shell may come to the front only when its page is drawn. */
let waits = false;

/** Lets a window of the shell take the place of an app without a moment of the bare desktop. */
export async function frontWhenDrawn(change) {
  waits = above;
  change();
  if (!waits) return;
  waits = false;
  await pageDrawn();
  if (!above && !covered) await raiseShell();
}

function toFront() {
  stopArriving();
  above = covered = false;
  beside = null;
  $('#layer').removeAttribute('data-behind');
  hidePicture();
  if (!waits) raiseShell();
  announce();
}

/* ---------- Apps behind a window of the shell ---------- */

const placeOf = ({ offsetLeft, offsetTop, offsetWidth, offsetHeight, hidden }) =>
  [offsetLeft, offsetTop, offsetWidth, offsetHeight, hidden].join();

/** The windows of the shell that a picture of the screen shows too, beside those of the apps. */
function placesOfOwn() {
  const front = visible().at(-1);
  if (front?.maximized || front?.full) return new Map();
  return new Map(visibleWindows().map(([id, { element }]) => [id, placeOf(element)]));
}

function layUnder(isUnder) {
  picture().classList.toggle('under', isUnder);
  $('#apps-behind').classList.toggle('under', isUnder);
}

/** Loads a picture of the screen, without the menu bar and the dock, which stay alive. */
async function loadPicture(path, behind) {
  const image = picture();
  image.src = `file://${path}`;
  await image.decode().catch(() => {});
  const { y, height } = desktopArea();
  const clipPath = isDesktop(currentSpace()) ? `inset(${y}px 0 ${innerHeight - y - height}px)` : '';
  image.style.clipPath = $('#apps-behind').style.clipPath = clipPath;
  return () => patchPicture(behind);
}

/**
 * A window of the shell comes to the front, and with it the whole page. So a picture of the apps
 * takes their place behind it, and they do not seem to be gone. A press on it brings them back.
 */
async function goUnder(id) {
  const isThere = covered && settled && !picture().hidden;
  if (waits || owner() || prefs.stageManager || !(above || isThere)) return toFront();
  const apps = visible().map(({ id }) => id);
  // A window that was not seen before arrives when the page is in front, and not under the apps.
  const entrance = holdArrival(id);
  beside = null;
  $('#layer').removeAttribute('data-behind');
  stopArriving();
  if (isThere) {
    entrance?.play();
    above = covered = false;
    under = true;
    // The picture is older than the window that opens now, which still finds its place.
    shot = { apps, own: shot.own };
    layUnder(true);
    return announce();
  }
  const isFresh = prepared && performance.now() - prepared.time < 1200;
  const taken = isFresh ? prepared : { own: placesOfOwn(), ...takePicture() };
  prepared = null;
  // The one that opens is not in the picture yet, and still finds its place.
  if (windows.get(id)?.isNew) taken.own.delete(id);
  above = covered = false;
  under = true;
  const mine = (shot = { apps, own: taken.own });
  const isMeant = () => under && shot === mine;
  // Until the page is in front, the app still has the keys.
  quiet = Infinity;
  announce();
  const path = await taken.path;
  if (isMeant() && path) {
    const putBehind = await loadPicture(path, taken.behind);
    if (isMeant()) {
      putBehind();
      layUnder(true);
      picture().hidden = false;
      await pageDrawn();
    }
  }
  quiet = performance.now() + 400;
  // Without its picture the shell still comes to the front, if nobody else took over.
  if (shot !== mine || above || covered) return entrance?.finish();
  if (!path) hidePicture();
  await raiseShell();
  entrance?.play();
}

/** The opening of a window waits at its first moment. */
function holdArrival(id) {
  const { element, isNew } = windows.get(id) ?? {};
  if (!isNew || reducedMotion()) return null;
  element.getAnimations().forEach((animation) => animation.cancel());
  const arrival = element.animate(
    [{ opacity: 0, scale: 0.86 }, { opacity: 1, offset: 0.4 }, { scale: 1 }],
    timings.window,
  );
  arrival.pause();
  return arrival;
}

/** The picture must not show what is not so any more: an app that is gone, a window that moved. */
function checkPicture() {
  if (!under) return;
  const now = visible().map(({ id }) => id);
  const isOld =
    shot.apps.some((id) => !now.includes(id)) ||
    [...shot.own].some(([id, place]) => {
      const element = windows.get(id)?.element;
      return !element || placeOf(element) !== place;
    });
  if (isOld) hidePicture();
}

function toBack() {
  const shown = inFront();
  if (!shown.length) {
    if (above || covered || arriving !== null) toFront();
    return;
  }
  const order = [
    ...shown.filter((win) => win.key !== wanted),
    ...shown.filter((win) => win.key === wanted),
  ];
  wanted = null;
  const ids = order.map((win) => win.id);
  if (beside) putBeside(ids);
  else inOrder('windows.back', ids, isApart());
  leaveShell();
}

/** Whether every open window can be seen in this space. */
const isAll = () => !list.some((win) => !win.minimized && !isIn(win));

/** Whether windows stay behind the shell when the others come to the front. */
const isApart = () => leads || (above && !isAll());

/** Puts these apps in front, and the keys stay with the window of the shell. */
function putBeside(ids) {
  settling = Infinity;
  inOrder('windows.beside', ids, isApart()).then(() => (settling = performance.now() + 250));
}

/* ---------- Show Desktop ---------- */

/** Hides every app. The shell covers its own display, and the bridge clears the others. */
export function clearApps() {
  covered = above || covered || arriving !== null;
  stopArriving();
  above = settled = false;
  beside = prepared = null;
  question++;
  returned = inOrder('windows.desktop', true).then(() => {
    settled = true;
  });
  announce();
}

/** The window with the keys can also be on another display, or above everything. */
const giveKeys = (was) => was?.front && above && act({ id: was.front }, 'show');

/**
 * Everything comes back as it was. With the id of an app that one comes in front, and with null
 * the shell stays there. Ends when the window with the keys has them again.
 */
export function returnApps(first) {
  hidePicture();
  const cleared = inOrder('windows.desktop', false);
  returned = cleared;
  if (covered && first !== null) {
    wanted = first ?? null;
    toBack();
  } else if (!first) {
    quiet = performance.now() + 400;
    raiseShell();
  }
  if (first === undefined) cleared.then(giveKeys);
  announce();
  return cleared;
}

/** A window of the shell wants the keys. The apps make room for it, if they are in its way. */
async function share(id) {
  const { tile } = windows.get(id) ?? {};
  const isPair = pair?.own === id && visible().some((win) => win.id === pair.id);
  const here = isPair ? visible().filter((win) => win.id === pair.id) : visible();
  const mine = ++question;
  const name = `${id} ${tile}`;
  if (tile && tile !== 'fill' && here.length && !owner()) {
    if (beside === name && above && document.hasFocus()) return;
    const isAlone = !isPair && isAll();
    if (!isAlone) settling = Infinity;
    const found = await zonesOf(here, isAlone).catch(() => []);
    if (!isAlone) settling = performance.now() + 250;
    // Something else happened in the meantime.
    if (mine !== question || getActive() !== id || windows.get(id)?.tile !== tile) return;
    if (fitsBeside(tile, found)) {
      const isLed = isPair && !leads;
      leads = isPair;
      beside = name;
      if (needsShell()) {
        covered = above || covered;
        above = false;
      } else if (!above || covered || isLed) toBack();
      else if (!isAlone || !document.hasFocus()) putBeside([]);
      return announce();
    }
  }
  if (above || covered) goUnder(id);
  else if (arriving !== null) toFront();
}

/**
 * From now on this window of the shell and this one of an app come to the front together, and other
 * apps stay behind both until one of them is used. Without an `id` that is over.
 */
export function pairWith(own, id) {
  const was = leads;
  pair = id == null ? null : { own, id };
  leads = Boolean(pair) && visible().some((win) => win.id === id);
  if (!leads) return was && above && toBack();
  beside = null;
  question++;
  if (!needsShell()) return toBack();
  covered = above || covered;
  above = false;
}

/** The desktop was pressed beside a window of the shell. No app that it hides comes forward. */
export function giveKeysToDesktop() {
  desktopTakes = true;
  focusWindow(null);
  desktopTakes = false;
}

/** An app keeps the keys, although a window of the shell beside it has just changed. */
export function keepApp(id) {
  question++;
  beside = null;
  call('windows.act', id, 'show').catch(() => {});
}

/** Moves a window to another desktop. The user stays on this one. */
export function sendRealWindow(id, space) {
  const win = list.find((win) => win.id === id);
  if (!win || win.own || win.top) return;
  win.space = space;
  if (above) toBack();
  else announce();
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** The shell slides to another space, and the apps of that one appear when it has arrived. */
async function slide() {
  stopArriving();
  const goal = currentSpace();
  const timer = (arriving = setTimeout(
    async () => {
      // What an app covers is not drawn any more, and would be seen halfway when the app is gone.
      finishSpaceSlide();
      await pageDrawn();
      if (arriving !== timer) return;
      arriving = null;
      if (needsShell()) covered = true;
      else toBack();
    },
    reducedMotion() ? 0 : timings.space.duration,
  ));
  // First the picture of the app that is left, as it is gone from the screen after that.
  if (above && prepared) await Promise.race([prepared.path, pause(200)]);
  if (currentSpace() !== goal || arriving !== timer) return;
  above = covered = false;
  hidePicture();
  raiseShell();
  announce();
}

/** On a desktop with windows of both kinds, those are in front that were it the last time. */
function arrive(id) {
  if (!shellFirst.has(currentSpace())) return slide();
  if (above || covered || arriving !== null) toFront();
  setTimeout(() => getActive() === id && share(id), reducedMotion() ? 0 : timings.space.duration);
}

/** Until the page is drawn with what changed, or a moment if an app hides all of it. */
const drawn = (longest = 150) =>
  Promise.race([
    new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    new Promise((done) => setTimeout(done, longest)),
  ]);

/** From the last script of a picture until it is shown, on a computer without a graphics card. */
const TO_SCREEN = 80;
const pageDrawn = (longest) => drawn(longest).then(() => pause(TO_SCREEN));

/** Ends when the page is in front of the apps, with their picture behind it. */
let covering = Promise.resolve();

/** Ends when the page is over the apps, after something asked for that. */
export const whenOver = () => pause(0).then(() => covering);

const raiseShell = () => inOrder('windows.front');

async function cover() {
  covered = true;
  above = settled = under = false;
  drawEdges();
  const isFresh = prepared && performance.now() - prepared.time < 1200;
  if (!isFresh) prepared = { own: placesOfOwn(), ...takePicture() };
  const { behind, own } = prepared;
  const path = await prepared.path;
  await soonRenewed();
  prepared = null;
  if (!covered) return;
  if (path) {
    const putBehind = await loadPicture(path, behind);
    if (!covered) return;
    putBehind();
    shot = { apps: [], own };
    layUnder(false);
    picture().hidden = document.body.classList.contains('overview');
    // One moment too early, and the bare desktop is seen in place of the apps.
    await pageDrawn();
    if (!covered) return;
  }
  await raiseShell();
  settled = true;
}

const PANELS =
  '#menu, #tile-menu, #dock-menu, #context-menu, #submenu, #stack, #control-center, #notification-center, #bar-panel, #dock-windows, #layer, #switcher, #power, #widget-gallery, #dock-ghost, #file-ghost';
const MODES = [
  'overview',
  'locked',
  'desktop-shown',
  'menu-peek',
  'dock-peek',
  'dock-grows',
  'peeking',
  'saving',
  'picking',
];
const needsShell = () =>
  $$(PANELS).some((panel) => !panel.matches('[hidden], [data-leaving], [data-behind]')) ||
  MODES.some((mode) => document.body.classList.contains(mode));

function follow() {
  const needed = needsShell();
  if (needed && above && visible().length) covering = cover();
  else if (!needed && covered) toBack();
}

/* ---------- News from the compositor ---------- */

/** The space that is drawn. Windows of apps can change the current one. */
let shownSpace = currentSpace();
/** The spaces as they were when they were drawn. */
let shownRow = '1';
/** True while the shell goes along with a window that is in front already. */
let following = false;

/** A window over an app in full screen belongs there if the app opened it, such as a dialog. */
const stays = (win) => win.program === owner()?.program || !isReal(win.program);

function followSpace(before, front) {
  const isThere = (old) => list.some((win) => win.id === old.id && !win.minimized);
  if (before.some((win) => win.active && !win.minimized && !isThere(win)))
    leftAt = performance.now();
  const isLeft = performance.now() - leftAt < 400 && wanted === null;
  const goal = assignSpaces(list, before, { desktop: nearestDesktop, stays, front, isLeft });
  const last = shownSpace;
  drawStandIns(list);
  const row = spaces.map(({ id }) => id).join();
  const isOther = row !== shownRow;
  shownRow = row;
  if (goal === shownSpace) {
    // An app behind another one can also come into full screen, or leave it.
    if (isOther && arriving === null) finishSpaceSlide();
    if (isLeft) keepHere();
    return;
  }
  following = true;
  switchSpace(goal, list.some((win) => isIn(win, goal)) ? null : undefined);
  // Nothing slides when an app fills the screen, or gives it back.
  if (owner() || before.some((win) => win.own && win.space === last)) finishSpaceSlide();
  following = false;
  // The page was covered, so it still looks as it did before.
  steady = pageDrawn(600);
}

/** The keys went to a window of another space. They belong to what can be seen here. */
function keepHere() {
  const stray = list.find((win) => win.active && !win.minimized && !isIn(win));
  if (!stray) return;
  const next = visible().at(-1);
  if (next && above) act(next, 'show');
  else raiseShell();
}

function withApp(win) {
  const program = idOfWindow(win);
  return { ...win, program, key: appOf(program) };
}

/** News that was on its way when a window was asked to go must not bring it back. */
function asParting(win) {
  if (!parting.has(win.id)) return win;
  if (!win.minimized && performance.now() < parting.get(win.id))
    return { ...win, minimized: true, active: false };
  parting.delete(win.id);
  return win;
}

/** These count as gone at once, so everything on the page changes in one step. */
function part(leaving) {
  for (const win of leaving) {
    parting.set(win.id, performance.now() + 400);
    act(win, 'minimize');
  }
  list = list.map(asParting);
  checkPicture();
  if (!visible().length) {
    above = covered = false;
    beside = null;
    hidePicture();
  }
  announce();
}

function onList(next) {
  const before = list;
  const front = (above || covered) && !desktopIsShown() ? visible().at(-1)?.id : undefined;
  const had = list.length;
  const known = new Set(list.map((win) => win.id));
  const seen = new Set(list.filter((win) => !win.minimized).map((win) => win.id));
  list = next.map(withApp).map(asParting);
  const ended = before.find((win) => win.id === front && !next.some(({ id }) => id === win.id));
  if (ended && above && !visible().length) showEnd(ended);
  followSpace(before, front);
  if (list.some((win) => !known.has(win.id))) hideOpening();
  for (const win of list)
    if (!win.minimized && !seen.has(win.id)) arrivals.forEach((listener) => listener(win));
  const active = visible().find((win) => win.active);
  if (active && performance.now() > settling) {
    if (active.id !== pair?.id) leads = false;
    beside = null;
    question++;
  }
  if (active && (performance.now() > quiet || !known.has(active.id))) {
    const isNew = !known.has(active.id);
    const isLocked = document.body.classList.contains('locked');
    const isChosen = settled && !before.find((win) => win.id === active.id)?.active;
    // Someone who looks at the desktop and opens or chooses an app wants to see it.
    if (desktopIsShown() && !isLocked && (isNew || isChosen)) {
      returnWindows(active.key);
      act(active, 'show');
    }
    // An app that is ready while the screen is locked, or while a question or a menu is open,
    // waits behind it.
    if (isLocked || (needsShell() && (covered || isNew))) {
      if (!covered || settled || isNew) raiseShell();
      above = false;
      covered = true;
    } else if (needsShell()) {
      above = true;
    } else if (!above && arriving === null && !beside && inFront().length > 1) {
      bringUp([active]);
    } else {
      // A window that opens or is chosen comes to the front by itself.
      above = true;
      covered = under = false;
      hideSoon();
    }
  }
  if (!visible().length && arriving === null) {
    above = covered = false;
    beside = null;
    hidePicture();
  }
  if (had !== list.length) starting.clear();
  checkPicture();
  announce();
}

/** Keys that the compositor passes on, whatever app has the focus. */
const keys = {
  search: () => runAction('search'),
  close: () =>
    runAction(
      'window:close',
      frontApp() ?? $('#windows > .window:not(.inactive, [hidden])')?.dataset.window ?? '',
    ),
  minimize: () =>
    runAction(
      'window:minimize',
      frontApp() ?? $('#windows > .window:not(.inactive, [hidden])')?.dataset.window ?? '',
    ),
  'full-screen': () =>
    runAction(
      'window:zoom',
      frontApp() ?? $('#windows > .window:not(.inactive, [hidden])')?.dataset.window ?? '',
    ),
  lock: () => runAction('lock'),
  louder: () => changeVolume(6),
  quieter: () => changeVolume(-6),
  mute: () => changeVolume(-100),
  brighter: () => stepBrightness(10),
  darker: () => stepBrightness(-10),
};

const change = (key, now, step) => setPref(key, Math.max(0, Math.min(100, now + step)));
const changeVolume = (step) => change('volume', status()?.sound?.volume ?? prefs.volume, step);

const sendMargins = () => {
  const { y, height } = desktopArea();
  call('session.margins', y, Math.max(0, Math.round(innerHeight - y - height))).catch(() => {});
};

/** The app switcher adds its own keys, because it also needs to know when they are let go. */
export const onKeyFromSystem = (name, handler) => (keys[name] = handler);

/**
 * The apps on this display go to the dock. What is above everything stays, such as a small video.
 * Answers with the ids of their windows. `atOnce` does not wait for a new small picture.
 */
export function minimizeRealWindows({ atOnce = false } = {}) {
  const leaving = visible().filter((win) => !win.elsewhere && !win.top);
  if (atOnce) {
    part(leaving);
    return leaving.map(({ id }) => id);
  }
  if (leaving.length) renewPicture();
  soonRenewed().then(() => leaving.forEach((win) => act(win, 'minimize')));
  return leaving.map(({ id }) => id);
}

/** Puts the windows of the app in front away that are on the screen. Says whether there are any. */
export function minimizeRealApp(key) {
  const leaving = visible().filter((win) => win.key === key);
  if (leaving.length < 2) leaving.forEach(putAway);
  else part(leaving);
  return leaving.length > 0;
}

/** Once it is away, no picture of it can be made. */
async function putAway(win) {
  if (!win) return;
  const isAlone = visible().every((other) => other === win);
  if (win === visible().at(-1)) renewPicture();
  await soonRenewed();
  const leave = () => act(win, 'minimize');
  if (isAlone && above) shrinkToDock(win, leave);
  else leave();
}

export function initRealWindows() {
  if (!system) return;
  const change = (win, what) => {
    endPeek();
    if (win) act(win, what);
  };
  setRealApps({
    // The page of Office is a window of the shell, and its documents are not.
    isReal: (id) => isReal(id) || (isOpen(id) && (!windows.has(id) || frontApp() === id)),
    open: show,
    close: (key) => {
      endPeek();
      closeAll(key);
      dropWindow(key);
    },
    minimize: (key) => {
      endPeek();
      putAway(lastOf(key));
    },
    toggleFull: (key) => change(lastOf(key), isFull(key) ? 'window' : 'full'),
    prefer: (space) => shellFirst.add(space),
    loosen: (id) => beside && share(id),
    move: (from, to) => list.forEach((win) => win.space === from && (win.space = to)),
  });
  initRealFull(
    (id, what) => change({ id }, what),
    () => covering,
  );
  onSystem('windows', onList);
  // Behind a locked screen no app comes to the front, so what was asked for there is asked again. The
  // displays turn black before they go off, and when somebody wakes them the lock is still there.
  onSystem('locked', (locked) => !locked && above && toBack());
  onSystem('key', (name) => {
    if (document.body.classList.contains('locked') || !Object.hasOwn(keys, name)) return;
    if (isKeptFromDesktop(name)) return;
    prepare();
    keys[name]();
  });

  onWindowsChange((id) => {
    const moved = shownSpace !== currentSpace();
    if (moved) {
      endPeek();
      if (!beside && (above || covered || arriving !== null)) shellFirst.delete(shownSpace);
      else shellFirst.add(shownSpace);
    }
    shownSpace = currentSpace();
    if (moved && under) hidePicture();
    checkPicture();
    if (!id || moved) beside = null;
    if (id && moved && !following && visible().length) arrive(id);
    else if (id) share(id);
    else if (moved && !following && list.length) slide();
    else if (needsShell()) return;
    else if (following && owner()) leaveShell();
    // Apps behind the page stay there when the desktop is pressed.
    else if (arriving === null && (above || !desktopTakes)) toBack();
  });
  document.addEventListener(
    'pointerdown',
    ({ target }) => {
      if (target.closest('#apps-picture, #apps-behind')) return focusWindow(null);
      if (!above) return;
      // The visible part of a window or a dialog that lies under the apps.
      const id = target.closest('#windows > .window')?.dataset.window;
      // One that is not in use yet hears of it from windows.js.
      if (id) id === getActive() && share(id);
      else if (target.closest('#layer')) toFront();
      else prepare();
    },
    true,
  );
  const watcher = new MutationObserver(follow);
  for (const panel of $$(PANELS))
    watcher.observe(panel, {
      attributes: true,
      attributeFilter: ['hidden', 'data-leaving', 'data-behind'],
    });
  watcher.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  // A window that is dragged away would leave its picture behind.
  new MutationObserver(checkPicture).observe($('#windows'), {
    attributes: true,
    subtree: true,
    attributeFilter: ['style', 'hidden'],
  });

  onPrefChange((key) => {
    if (['dockHide', 'barHide', 'dockSize'].includes(key)) setTimeout(sendMargins, 400);
    if (key === 'dockHide' || key === 'barHide') drawEdges();
    // A window can be there before the list of apps that says whose it is.
    if (key === 'installed') list = list.map(withApp);
  });
  sendMargins();
  const known = call('windows.list').then(onList, () => {});
  // The desktop was shown when the page ended. Then its windows are still away.
  call('windows.desktop', false).then(
    async (was) => {
      await known;
      if (!was || desktopIsShown() || needsShell()) return;
      toBack();
      giveKeys(was);
    },
    () => {},
  );
  // Only one of them is on top, so the shell starts in front.
  if (windows.size) call('windows.front').catch(() => {});
}
