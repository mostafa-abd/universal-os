/**
 * Windows of real apps. The compositor draws them above the page, so the page cannot put
 * anything over them. When a menu, a search or a window of the shell opens, the shell comes to
 * the front for that time. Behind a menu it shows a picture of the screen, so the apps seem to
 * stay where they are. Each window is on one desktop, or in full screen in a space of its own.
 */
import { runAction } from '../core/actions.js';
import { $, $$ } from '../core/dom.js';
import { call, compositorMoves, onSystem, screenIsLocked, status, system } from '../core/system.js';
import { timings } from '../core/motion.js';
import { onPrefChange, prefs, reducedMotion, setPref } from '../core/prefs.js';
import { volumeAfter } from '../data/levels.js';
import { ownerOf as appOf } from '../data/office.js';
import { isReal, openApp } from '../data/real-apps.js';
import { isWindowsProgram } from '../data/store-ids.js';
import { idOfWindow } from '../data/window-owner.js';
import { isKeptFromDesktop } from './alone.js';
import { fitsBeside, zonesOf } from './beside.js';
import { behindCards, cardsAreSeen, setAppsInFront } from './cards.js';
import {
  coverPicture,
  followToDock,
  growFromDock,
  hideOpening,
  iconOf,
  rememberFront,
  roomOf,
  showEnd,
  showOpening,
  shrinkToDock,
} from './real-motion.js';
import { showLevel } from './level-card.js';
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
import {
  barIsAway,
  dockIsAway,
  fillsAll,
  followFilling,
  rememberFilling,
  screenIsFilled,
  willFill,
} from './room.js';
import { desktopIsShown, returnWindows } from './show-desktop.js';
import { currentSpace, isDesktop, spaces } from './spaces.js';
import { keepLook, tidyLooks } from './window-looks.js';
import {
  desktopArea,
  dropWindow,
  finishSpaceSlide,
  focusWindow,
  getActive,
  nearestDesktop,
  onWindowsChange,
  placeAllWindows,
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
/**
 * The apps that lie behind the windows of the shell, by their ids. The page is one surface, so they
 * are behind all of it, and their picture stands in for them. Others can be in front of the page at
 * the same time: a window that is opened comes alone, and what lies between them stays in sight.
 */
let low = new Set();
/** Counts the pictures of them, so that one that comes too late is not used. */
let lowTurn = 0;
/**
 * Windows of the shell that lie under the apps: an app came in front of them, and they were not used
 * since. The page is one surface, so it comes to the front with all of its windows. These stay where
 * they were all the same: the picture of the apps shows them, and the page does not draw them.
 */
const under = new Set();
/** Those of them that are a part of the picture behind the windows of the shell. */
let sunk = new Set();
/** Whether the picture that covers the screen for a menu also shows windows of the shell. */
let coverHasOwn = false;
let coverPatches = [];
/** True while the picture of those behind shows one that is gone. */
let isStale = false;
/** How many pictures of them are being made. */
let laying = 0;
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
/** Hears about each app that was started because it had no window. */
const openings = [];
export const onRealOpening = (listener) => openings.push(listener);
/** Hears about each app of which windows were told to close, and can ask for one that is left. */
const closings = [];
export const onRealClosing = (listener) => closings.push(listener);
const announce = () => {
  if (above) bury();
  else if (!covered && !low.size && arriving === null) under.clear();
  drawSunk();
  document.body.classList.toggle('real-front', Boolean(frontApp()));
  if (followFilling(visible(), desktopIsShown())) {
    placeAllWindows();
    sendMargins();
    // They could be as high as the whole screen until now.
    if (!barIsAway() || !dockIsAway())
      for (const { id } of list.filter(isFloating)) toFit.set(id, toFit.get(id) ?? false);
  }
  if (screenIsFilled()) forget();
  if (toFit.size) fitSoon();
  // Kept below an app that filled the screen, see hideSoon.
  if (isKept && !covered && !hidesPage()) hidePicture();
  drawEdges();
  guardDesktop();
  rememberFront(above ? visible().at(-1) : null, seeFront);
  listeners.forEach((listener) => listener());
};

/**
 * Windows that may lie over the menu bar or the dock, until they were in front once. True for one
 * that filled the screen itself. Any other one has the place that somebody gave it, and keeps it.
 */
const toFit = new Map();
const isFloating = (win) => !win.maximized && !win.full;
/** The compositor needs so long until it knows the free area. */
const TO_FIT = 300;
let fitting = 0;

/** Only the window in front can be made to fit. One that fits already does not change. */
function fitSoon() {
  clearTimeout(fitting);
  fitting = setTimeout(() => {
    const front = visible().at(-1);
    if (!front?.active || !above || beside || needsShell() || !isFloating(front)) return;
    if (!toFit.has(front.id)) return;
    const didFill = toFit.get(front.id);
    toFit.delete(front.id);
    const fitted = call('windows.place', front.id, 'fit').catch(() => {});
    if (!didFill) return;
    // The compositor put it in the middle of the whole screen, so it can also sit too low.
    fitted
      .then(() => call('windows.place', front.id, 'center'))
      // A busy computer can mix up the order while a window is moved.
      .then(() => above && !needsShell() && visible().at(-1)?.id === front.id && act(front, 'show'))
      .catch(() => {});
  }, TO_FIT);
}

/* ---------- Room for an app that is about to fill the screen ---------- */

/** Its id, or null. The compositor gives it the whole screen before its window is there. */
let expected = null;
let expiring = 0;
/** An app that has no window by then needs no room. */
const LATEST = 15_000;
/** One that comes back has it at once, and one that opened small may still grow. */
const SOON = 600;
/** The compositor needs so long until the windows have their new room. */
const TO_ARRANGE = 170;

function forget() {
  clearTimeout(expiring);
  expected = null;
}

function giveUpIn(ms) {
  clearTimeout(expiring);
  expiring = setTimeout(() => {
    forget();
    sendMargins();
    for (const { id } of list.filter(isFloating)) toFit.set(id, toFit.get(id) ?? false);
    fitSoon();
  }, ms);
}

/**
 * Without this, the window would first fill the room above the dock and then grow over the dock. Not
 * while another app fills that room and can be seen: it would grow in place of this one. Says whether
 * the room changes.
 */
function expect(key, latest) {
  if (barIsAway() && dockIsAway()) return false;
  if (above && visible().some((win) => win.maximized && win.key !== key && !win.elsewhere))
    return false;
  expected = key;
  sendMargins();
  giveUpIn(latest);
  return true;
}

/** Something else came first, or the app opened in another size than the last time. */
const seeArrival = (win) => expected && giveUpIn(win.key === expected ? SOON : 0);

let remembering = 0;
/** Windows pass through several states when they open. */
function rememberSoon() {
  clearTimeout(remembering);
  remembering = setTimeout(() => rememberFilling(list), 2000);
}

/**
 * Whether the app in front leaves nothing of the page to see. The compositor asks for no new pictures
 * of the page then, so what it drew last is what is seen first when it comes to the front. An app
 * that only fills the room leaves a line, see `sendMargins`.
 */
const hidesPage = () => above && !desktopIsShown() && Boolean(owner());

/**
 * Whether the desktop lies under the apps: one of them hides all of it, or the page is only in front
 * for a moment, with their picture. Then a press is meant for them.
 */
const isUnderApps = () =>
  (above || covered) &&
  !desktopIsShown() &&
  (visible().some((win) => (win.maximized || win.full) && !win.elsewhere) ||
    (covered && !isPanelOpen()));

/** What is on the desktop hears of no press then, such as a widget that would open its app. */
const guardDesktop = () => {
  document.body.classList.toggle('under-apps', isUnderApps());
  coverPicture(above && !beside && !desktopIsShown());
};

/** Whether this place on the screen belongs to an app, so a press there is not for the desktop. */
export function isOnApp({ clientY }) {
  const { y, height } = desktopArea();
  return clientY >= y && clientY < y + height && isUnderApps();
}

/** The press came while the page was in front for a moment. The app comes back at once. */
export function returnToApps() {
  endPeek();
  if (!needsShell()) toBack();
}

/** The windows that can be seen in the space on the screen. */
const visible = () => list.filter((win) => isIn(win));

/** The apps are in front of all that the page shows, but not of the window that shares the place. */
function bury() {
  const kept = [beside?.split(' ')[0], leads ? pair?.own : null];
  for (const [id] of visibleWindows()) if (!kept.includes(id)) under.add(id);
}

/** A window in the picture of the apps is not drawn a second time over it. */
function drawSunk() {
  for (const id of under) if (!windows.has(id)) under.delete(id);
  const isShown = !lowPicture().hidden;
  for (const [id, { element }] of windows)
    element.toggleAttribute('data-sunk', isShown && sunk.has(id));
}

/** The windows of the shell that no app lies over, the one used last first. */
const liveWindows = () => visibleWindows().filter(([id]) => !under.has(id));
/** Those that come to the front now: only the one of the pair, while it leads. */
const inFront = () => {
  const partner = leads ? visible().filter((win) => win.id === pair?.id) : [];
  return partner.length ? partner : visible().filter((win) => !low.has(win.id));
};
/** Those behind the windows of the shell that are still there. */
const behind = () => visible().filter((win) => low.has(win.id));
const windowsOf = (id) => list.filter((win) => win.key === id || win.program === id);
const lastOf = (id) => windowsOf(id).findLast((win) => isIn(win)) ?? windowsOf(id).at(-1);
/** The app in full screen that has the space on the screen for itself. */
const owner = () => ownerOf(list);

function drawEdges() {
  const front = visible().at(-1);
  drawTitleBar(owner());
  const isOver = above && !needsShell() && Boolean(front) && !front.elsewhere;
  watchEdges({
    top: isOver && Boolean(owner() || barIsAway()),
    bottom: isOver && Boolean(owner() || dockIsAway()),
    isPatient: Boolean(front) && isWindowsProgram(front.key),
    isFull: Boolean(owner()),
  });
}

/** Ids of apps with a window, the last used first. */
export const openApps = () => [...new Set(list.toReversed().map((win) => win.key))];
/** The same in the order in which they were opened. The compositor counts its windows upwards. */
export const appsByAge = () => {
  const ages = new Map();
  for (const { key, id } of list) ages.set(key, Math.min(id, ages.get(key) ?? id));
  return [...ages.keys()].sort((a, b) => ages.get(a) - ages.get(b));
};
/** The real app in front of everything, or null while a window of the shell is in front. */
export const frontApp = () =>
  (!beside &&
    !desktopIsShown() &&
    (above || covered || arriving !== null) &&
    visible().at(-1)?.key) ||
  null;
/** Whether apps are seen on the screen, also while only a picture of them is there. */
export const appsAreSeen = () =>
  (above || covered || low.size > 0) && !desktopIsShown() && visible().length > 0;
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
  (Boolean(win.elsewhere) || above || covered || arriving !== null || low.has(win.id));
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
function inOrder(name, ...args) {
  const done = returned.then(() => call(name, ...args)).catch(() => {});
  // Not only the last one: a window can be shown sooner than those before it.
  ordered = Promise.all([ordered, done]).then(() => {});
  return done;
}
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
    if (willFill(key)) expect(key, LATEST);
    openApp(key)
      .then(() => openings.forEach((listener) => listener(key)))
      .catch((error) => {
        hideOpening();
        if (expected === key) giveUpIn(0);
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
  // It lay behind an app that left room for the menu bar and the dock.
  if (fillsAll(here.at(-1)) && expect(key, SOON))
    return pause(TO_ARRANGE).then(() => {
      const still = windowsOf(key).filter((win) => !win.minimized && isIn(win));
      if (still.length) bringUp(still);
    });
  bringUp(here);
}

/**
 * These come to the front, and nothing else changes its place. Apps that were in front of the page
 * stay there, below these. Apps that lie behind a window of the shell stay behind it.
 */
async function bringUp(own) {
  const ids = own.map((win) => win.id);
  const isMine = (win) => ids.includes(win.id);
  beside = null;
  if (!visibleWindows().length) dropLow();
  const rest = behind().filter((win) => !isMine(win));
  if (!rest.length) dropLow();
  else if (isStale || behind().some(isMine)) {
    // They are a part of the picture. It must not show them any more once they can be moved.
    const mine = lowTurn + 1;
    await layLow(rest);
    if (lowTurn !== mine) return;
  }
  ids.forEach((id) => low.delete(id));
  const show = () => Promise.all(own.map((win) => act(win, 'show')));
  let laid = null;
  if (!above || low.size) {
    leads &&= ids.includes(pair?.id);
    const others = inFront().filter((win) => !isMine(win));
    if (others.length || low.size)
      laid = inOrder('windows.back', [...others.map((win) => win.id), ...ids], isApart());
  }
  // The computer does several things at once, and one of the others could come to the front last.
  if (laid) ordered = Promise.all([ordered, laid.then(show)]).then(() => {});
  else show();
  leaveShell();
}

/** One that was put away grows out of its icon, also over other apps. */
async function restore(win) {
  parting.delete(win.id);
  // The way out of the dock takes longer than the new room.
  if (fillsAll(win)) expect(win.key, 2 * SOON);
  tellSpots();
  // The window comes above the page and grows there by itself.
  if (mayMove() && !compositorMoves)
    return moveOverApps(
      () => growFromDock(win),
      () => bringUp([win]),
    );
  const remove = compositorMoves || above || isBusy() ? null : await growFromDock(win);
  bringUp([win]);
  settleApp();
  clearLater(remove);
}

/** Tells these windows to close. A new window of the app after that is a question about it. */
function close(key, ids) {
  const before = windowsOf(key).map((win) => win.id);
  list.filter((win) => ids.includes(win.id)).forEach((win) => act(win, 'close'));
  const asks = () => windowsOf(key).some((win) => !before.includes(win.id));
  const isThere = () => !asks() && windowsOf(key).find((win) => ids.includes(win.id))?.id;
  closings.forEach((tell) => tell(key, isThere));
}

/** Closes all windows of an app. One that is still there asks something, and has to be seen. */
export function closeAll(key) {
  const closing = windowsOf(key).map((win) => win.id);
  close(key, closing);
  const asks = (win) => win.minimized && closing.includes(win.id);
  setTimeout(() => list.filter(asks).forEach(({ id }) => showRealWindow(id)), TO_CLOSE);
}

/** Closes one window. When it asks something first, it comes to the front for that. */
export function closeRealWindow(id) {
  const win = list.find((win) => win.id === id);
  if (!win) return;
  close(win.key, [id]);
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
  return win.minimized ? restore(win) : bringUp([win]);
}

/* ---------- In front or behind ---------- */

const picture = () => $('#apps-picture');
let prepared = null;

/** Taken when a press begins, before the menu it opens is on the screen itself. */
function prepare() {
  // On a locked screen there is only the lock to take a picture of.
  if (!above || !visible().length || screenIsLocked()) return;
  prepared = { time: performance.now(), ...takePicture() };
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

const isMoving = () => Boolean($('.moving-app:not(.below), .opening-app'));

/** A clear picture of the app in front, while nothing else can be seen in the room that it fills. */
async function seeFront(win) {
  const isAlone = () =>
    above && visible().at(-1)?.id === win.id && !visible().some((other) => other.top);
  if (!isAlone() || isMoving() || cardsAreSeen() || screenIsLocked()) return;
  const path = await call('screen.picture').catch(() => null);
  if (!path) return;
  const image = new Image();
  image.src = `file://${path}`;
  await image.decode().catch(() => {});
  if (image.naturalWidth && isAlone()) keepLook(win.id, image, roomOf(win), innerWidth);
}

/** These windows as they look now, to compare them later. Browsers count news in the title: "(2) ". */
const lookOf = (apps) =>
  JSON.stringify([
    apps.map(({ id, maximized, full }) => [id, Boolean(maximized), Boolean(full)]),
    (apps.at(-1)?.title ?? '').replace(/^\(\d+\+?\) /, ''),
  ]);
/** Null while the page can be seen in front of them, or between them. */
const appsInFront = () =>
  (above || covered) && !low.size && !isBusy() && visible().length ? lookOf(visible()) : null;

/**
 * With what is behind the cards that are above everything, or they would stay on the picture. That
 * was copied before, so it is only used while the same apps are there. `isTrue` says whether the
 * picture shows the windows alone: not a card, and not a window that the page moves just now.
 */
function takePicture() {
  const isTrue = !isMoving() && !cardsAreSeen();
  const path = steady.then(() => call('screen.picture')).catch(() => null);
  const app = owner();
  if (app) path.then((path) => path && keepPicture(app.id, path)).catch(() => {});
  return { path, behind: behindCards(lookOf(low.size ? behind() : visible())), isTrue };
}

/** Puts those parts over a picture, as long as it is shown. */
function patchPicture(list = [], holder = $('#apps-behind')) {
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
  isKept = false;
  picture().hidden = true;
  picture().removeAttribute('src');
  patchPicture();
}

/** Counts the times that the picture is waited for or taken away, so only the last one counts. */
let hiding = 0;
/** True while the picture stays below an app that hides all of the page. */
let isKept = false;
/**
 * The apps were only asked to come back, so the time begins when that is done. Below an app that
 * hides the page the picture stays. Without it the bare desktop would be what the page drew last,
 * and flash with the next menu bar or dock.
 */
async function hideSoon() {
  const mine = ++hiding;
  // An answer that never comes must not leave an old picture on the screen.
  await Promise.race([ordered, pause(1500)]);
  await pause(120);
  if (mine !== hiding || covered) return;
  isKept = hidesPage() && !picture().hidden;
  if (!isKept) hidePicture();
}

function stopArriving() {
  clearTimeout(arriving);
  arriving = null;
}

function leaveShell() {
  stopArriving();
  above = true;
  covered = false;
  // The apps need a moment to be drawn above the page.
  hideSoon();
  steady = Promise.all([steady, ordered.then(() => pause(TO_SCREEN))]);
  announce();
}

/** A window that just came needs a moment until it has its size. A picture before shows the old one. */
const TO_GROW = 260;
const settleApp = () => {
  prepared = null;
  steady = Promise.all([steady, ordered.then(() => pause(TO_GROW))]);
};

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
  dropLow();
  if (!waits) raiseShell();
  announce();
}

/* ---------- Apps behind a window of the shell ---------- */

const lowPicture = () => $('#apps-low');

/** No app is behind the windows of the shell any more. */
function dropLow() {
  lowTurn++;
  low.clear();
  lowPicture().hidden = true;
  lowPicture().removeAttribute('src');
  patchPicture([], $('#apps-low-behind'));
  sunk = new Set();
  drawSunk();
}

/**
 * The same for apps that come in front of the page now. Their picture stays until they are there, or
 * the desktop would be seen bare for a moment, with the windows that lay under them. Answers with what
 * to call when they were asked to come.
 */
function dropLowLater() {
  const mine = ++lowTurn;
  low.clear();
  return () =>
    Promise.race([ordered, pause(1500)])
      .then(() => pause(HANDOVER))
      .then(() => mine === lowTurn && dropLow());
}

/**
 * Apps that lie behind the page come back when none of its windows is in front of them any more.
 * Without this only their picture would be left, which does nothing. Says whether they come.
 */
function returnLow() {
  if (above || covered || !low.size || arriving !== null || laying) return false;
  if (needsShell() || desktopIsShown() || liveWindows().length) return false;
  const drop = dropLowLater();
  toBack();
  drop();
  return true;
}

/** Loads a picture of the screen, without the menu bar and the dock, which stay alive. */
async function loadPicture(path, patches, image = picture(), holder = $('#apps-behind')) {
  const next = new Image();
  next.src = `file://${path}`;
  await next.decode().catch(() => {});
  const { y, height } = desktopArea();
  const clipPath = isDesktop(currentSpace()) ? `inset(${y}px 0 ${innerHeight - y - height}px)` : '';
  return async () => {
    image.style.clipPath = holder.style.clipPath = clipPath;
    image.src = next.src;
    patchPicture(patches, holder);
    await image.decode().catch(() => {});
  };
}

/** Shows this picture behind the windows of the shell. Says whether it is still the one wanted. */
async function putLow(path, patches, mine, holds) {
  const put = await loadPicture(path, patches, lowPicture(), $('#apps-low-behind'));
  if (mine !== lowTurn) return false;
  await put();
  if (mine !== lowTurn) return false;
  isStale = false;
  lowPicture().hidden = false;
  // The picture shows these windows of the shell, as they lay under the apps when it was made.
  sunk = new Set(holds);
  drawSunk();
  return true;
}

/** Longer than the compositor needs for the news of what was ordered here. */
const NEWS = 400;

/**
 * The windows of the shell would leave a second one of themselves in the picture. Only those in
 * `shown` belong into it: they lie under the apps, and are seen where no app hides them.
 */
async function withoutOwn(shown, ...others) {
  const hidden = ['taking', ...others];
  const { classList } = document.body;
  const parts = shown.map((id) => windows.get(id)?.element).filter(Boolean);
  parts.forEach((element) => element.setAttribute('data-pictured', ''));
  classList.add(...hidden);
  await drawn();
  await pause(FRAME);
  const taken = takePicture();
  await taken.path;
  classList.remove(...hidden);
  parts.forEach((element) => element.removeAttribute('data-pictured'));
  return taken;
}

/**
 * Makes a new picture of these apps and puts it behind the windows of the shell. For that they come
 * in front of the page for a moment. The shell is in front afterwards.
 */
async function layLow(apps, below = [...sunk]) {
  const mine = ++lowTurn;
  low = new Set(apps.map(({ id }) => id));
  laying++;
  settling = quiet = Infinity;
  inOrder('windows.back', [...low], true);
  steady = Promise.all([steady, ordered]);
  const { path, behind: patches } = await withoutOwn(below, 'taking-low');
  const file = await path;
  const isPut = Boolean(file) && (await putLow(file, patches, mine, below));
  // The page comes to the front when it has drawn the apps again. A moment earlier it still shows
  // what it drew for the picture, and that is the bare desktop.
  if (mine === lowTurn) await pageDrawn();
  if (mine === lowTurn) await raiseShell();
  // Also when something else took over, or no app would ever be heard again.
  if (!--laying) settling = quiet = performance.now() + NEWS;
  return isPut;
}

/**
 * A window of the shell comes to the front, and with it the whole page. So a picture of the apps
 * takes their place behind it, and they do not seem to be gone. A press on it brings them back.
 */
async function goUnder(id) {
  const isThere = covered && settled && !picture().hidden;
  if (waits || owner() || prefs.stageManager || !(above || isThere)) return toFront();
  const apps = visible();
  // A window that was not seen before arrives when the page is in front, and not under the apps.
  const entrance = holdArrival(id);
  const isNew = Boolean(windows.get(id)?.isNew);
  beside = null;
  $('#layer').removeAttribute('data-behind');
  stopArriving();
  // A picture of the screen shows this window if it was there before: beside the apps, or under
  // them where none of them hides it.
  const isHidden = under.has(id) && apps.some((win) => win.maximized || win.full);
  const wasSeen = !isNew && !isHidden;
  under.delete(id);
  sunk.delete(id);
  // The other windows under the apps stay there: they are a part of the picture from now on.
  const below = [...under];
  const hasOwn = wasSeen || visibleWindows().some(([other]) => other !== id && !under.has(other));
  // The picture that covers the screen shows a window that the page draws as well from now on.
  if (isThere && hasOwn && coverHasOwn) {
    above = covered = false;
    announce();
    const taken = layLow(apps, below);
    const mine = lowTurn;
    await taken;
    if (mine === lowTurn) hidePicture();
    return entrance?.play();
  }
  const mine = ++lowTurn;
  low = new Set(apps.map((win) => win.id));
  above = covered = false;
  // Until the page is in front, the app still has the keys.
  if (!isThere) quiet = Infinity;
  announce();
  if (isThere) {
    const path = picture().src.replace(/^file:\/\//, '');
    const patches = coverPatches;
    if (await putLow(path, patches, mine, below)) hidePicture();
    return entrance?.play();
  }
  const isFresh = !hasOwn && prepared && performance.now() - prepared.time < 1200;
  // What the picture from before shows is hidden, and does not come into the new one twice.
  const inOld = lowPicture().hidden ? new Set() : sunk;
  const shown = below.filter((other) => !inOld.has(other));
  const taken = isFresh ? prepared : hasOwn ? await withoutOwn(shown) : takePicture();
  prepared = null;
  const path = await taken.path;
  if (path && (await putLow(path, taken.behind, mine, below))) await pageDrawn();
  quiet = performance.now() + NEWS;
  // Without its picture the shell still comes to the front, if nobody else took over.
  if (mine !== lowTurn || above || covered) return entrance?.finish();
  if (!path) dropLow();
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

/** The picture must not show an app that is gone, or on another desktop. */
function checkLow() {
  if (!low.size) return;
  const left = behind();
  if (left.length === low.size) return;
  if (!left.length) return dropLow();
  low = new Set(left.map(({ id }) => id));
  isStale = true;
  if (above) layLow(left).then(() => above && toBack());
  else if (!covered) layLow(left);
}

/** The last app in front of the page is gone. Those behind the shell's windows stay where they are. */
function sinkBack() {
  if (!(above || covered) || !low.size || inFront().length) return;
  above = covered = false;
  beside = null;
  hideSoon();
  // No app lies over the windows of the shell that were between them.
  for (const id of under) if (!sunk.has(id)) under.delete(id);
  const next = liveWindows().find(([, win]) => !win.leaving)?.[0];
  // Nothing of the page is in front of those that are left, so they come back themselves.
  if (returnLow()) return;
  if (isStale) layLow(behind());
  else raiseShell();
  if (next && !getActive()) focusWindow(next);
}

/** The picture of the apps was pressed. The one that was used last among them comes to the front. */
function reachLow() {
  wanted = behind().at(-1)?.key ?? null;
  const drop = dropLowLater();
  toBack();
  drop();
  focusWindow(null);
}

/** So long the compositor needs to tell that something else is under the pointer. */
const TOLD = 80;

/**
 * Nobody knows what the picture shows where it was pressed. With the apps in front, the pointer is
 * on one of them, or still on the page. Then it was the desktop, and everything goes.
 */
function seeWhere({ clientX, clientY }) {
  let isOutside = false;
  const root = document.documentElement;
  const leave = () => (isOutside = true);
  root.addEventListener('pointerleave', leave, { once: true });
  const look = async () => {
    await ordered;
    const isMoved = await call('windows.nudge').then(
      () => true,
      () => false,
    );
    await pause(TOLD);
    root.removeEventListener('pointerleave', leave);
    const isFilled = visible().some((win) => win.maximized || win.full);
    if (!isMoved || isOutside || !above || isFilled) return;
    // A window of the shell lay under the apps, and the picture showed it where it was pressed.
    // It is hidden as long as the picture is there, so its place tells.
    const isThere = ([, { element }]) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return clientX >= left && clientX < right && clientY >= top && clientY < bottom;
    };
    const own = visibleWindows().find(isThere)?.[0];
    if (own) focusWindow(own);
    else runAction('windows:clear');
  };
  addEventListener('pointerup', look, { once: true, capture: true });
}

/**
 * Files are carried to the apps behind the windows of the shell, and only an app that is in front of
 * the page can take them. Answers with what puts everything back, or null if nothing changed.
 */
export function reachApps() {
  if (above || covered || !behind().length) return null;
  const front = getActive();
  reachLow();
  return () => front && above && !getActive() && windows.has(front) && focusWindow(front);
}

function toBack() {
  const shown = inFront();
  if (!shown.length) {
    if (low.size) sinkBack();
    else if (above || covered || arriving !== null) toFront();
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
const isApart = () => leads || low.size > 0 || (above && !isAll());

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
      dropLow();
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
  else rise(id);
}

/** A window that lay under the apps is used again, while the page is in front of them already. */
function rise(id) {
  under.delete(id);
  if (!sunk.delete(id)) return;
  drawSunk();
  // Their picture shows it where no app hides it, and it would stay there when it moves.
  if (behind().length && !behind().some((win) => win.maximized || win.full)) layLow(behind());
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
  dropLow();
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
  dropLow();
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
/** The same with one, where a moment more would be seen. */
const FRAME = 24;
const isFast = new URLSearchParams(globalThis.location?.search).get('graphics') === 'hardware';
/**
 * Ends when the picture itself is on the screen. A large one takes longer than the frames of the
 * script tell. Below an app in full screen that never happens.
 */
function pictureShown(longest) {
  return new Promise((done) => {
    const timer = setTimeout(done, longest);
    if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('element')) return;
    const observer = new PerformanceObserver((entries) => {
      if (!entries.getEntries().some((entry) => entry.identifier === 'apps-picture')) return;
      observer.disconnect();
      clearTimeout(timer);
      done();
    });
    observer.observe({ type: 'element' });
    setTimeout(() => observer.disconnect(), longest);
  });
}
const pageDrawn = (longest) => drawn(longest).then(() => pause(isFast ? FRAME : TO_SCREEN));

/** Ends when the page is in front of the apps, with their picture behind it. */
let covering = Promise.resolve();

/** Ends when the page is over the apps, after something asked for that. */
export const whenOver = () => pause(0).then(() => covering);

const raiseShell = () => inOrder('windows.front');

/** Counts them. A pointer that comes back quickly begins a new one while the last still waits. */
let coverTurn = 0;

async function cover() {
  const mine = ++coverTurn;
  const isOver = () => !covered || mine !== coverTurn;
  hiding++;
  const wasHidden = hidesPage();
  covered = true;
  above = settled = false;
  drawEdges();
  guardDesktop();
  const isFresh = prepared && performance.now() - prepared.time < 1200;
  if (!isFresh) prepared = takePicture();
  const { behind: patches, isTrue } = prepared;
  const path = await prepared.path;
  await soonRenewed();
  if (isOver()) return;
  prepared = null;
  if (path) {
    const put = await loadPicture(path, patches);
    if (isOver()) return;
    const isShown = pictureShown(wasHidden ? 60 : 250);
    await put();
    if (isOver()) return;
    coverHasOwn = visibleWindows().length > 0;
    coverPatches = patches;
    if (isTrue) keepFilling();
    picture().hidden = document.body.classList.contains('overview');
    // One moment too early, and the bare desktop is seen in place of the apps. Nothing is drawn below
    // an app that hides the page, so nobody waits long for it.
    await (picture().hidden ? pageDrawn(wasHidden ? 50 : undefined) : isShown);
    if (isOver()) return;
  }
  await raiseShell();
  if (!isOver()) settled = true;
}

/** The picture of the screen is one of the app in front, while that fills the room. */
function keepFilling() {
  const front = visible().at(-1);
  const isAlone = !coverHasOwn && !visible().some((win) => win.top);
  if (front?.maximized && isAlone) keepLook(front.id, picture(), desktopArea(), innerWidth);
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
  'app-moves',
  'app-opens',
];
/**
 * These are only there because the pointer is at the dock, and end with a press on it. The card of an
 * app that starts is like them: it waits for a window, and is in nobody's way.
 */
const OF_DOCK = ['dock-peek', 'dock-grows', 'app-opens'];
const isPanelOpen = () =>
  $$(PANELS).some((panel) => !panel.matches('[hidden], [data-leaving], [data-behind]'));
const needsShell = () =>
  isPanelOpen() || MODES.some((mode) => document.body.classList.contains(mode));

/* ---------- Into the dock and out of it, over other apps ---------- */

let spotsTold = '';
/**
 * Tells the compositor where the icon of each app is in the dock, as parts of the page, and whether
 * anything may move: that is where it moves a window that is put away, and where one comes from.
 */
function tellSpots() {
  if (!compositorMoves) return;
  const part = (length, all) => Math.round((length / all) * 1e4) / 1e4;
  const spots = {};
  for (const win of list) {
    const box = iconOf(win.key)?.getBoundingClientRect();
    if (!box?.width || !win.app) continue;
    const { left, top, width, height } = box;
    spots[win.app] = [
      part(left, innerWidth),
      part(top, innerHeight),
      part(width, innerWidth),
      part(height, innerHeight),
    ];
  }
  const isMoving = !reducedMotion();
  const news = JSON.stringify([isMoving, spots]);
  if (news === spotsTold) return;
  spotsTold = news;
  call('windows.spots', isMoving, spots).catch(() => (spotsTold = ''));
}

/** Whether the page is needed for more than a pointer that rests on the dock. */
const isBusy = () =>
  isPanelOpen() ||
  MODES.some((mode) => !OF_DOCK.includes(mode) && document.body.classList.contains(mode));
/**
 * Whether the page is the one that shows how an app goes into the dock. While the apps are in front
 * the compositor does that itself, if it can: the window moves, and no picture of it.
 */
const pageMoves = () => (compositorMoves ? covered : above || covered);
/** Whether the page can come over the apps now, only to show how one of them moves. */
const mayMove = () =>
  !reducedMotion() &&
  pageMoves() &&
  !(low.size || leads || beside || owner() || desktopIsShown()) &&
  arriving === null &&
  !isBusy();

/** The page never keeps somebody waiting longer than this for a movement. */
const TO_COVER = 700;

/**
 * The page is over the apps, with their picture in their place, while `move` runs. `end` brings the
 * apps back. What `move` answers with takes its pictures away, once the apps are there again.
 */
async function moveOverApps(move, end) {
  const { classList } = document.body;
  // In the same step as the press, or the apps would come back in between.
  classList.add('app-moves');
  follow();
  await Promise.race([covering, pause(TO_COVER)]);
  const remove = covered && settled ? await move() : null;
  endPeek();
  classList.remove('app-moves');
  end();
  clearLater(remove);
}

/** Longer than the picture of the screen stays, so nothing old is seen in between. */
const HANDOVER = 160;
const clearLater = (remove) => remove && ordered.then(() => pause(HANDOVER)).then(remove);

function follow() {
  const needed = needsShell();
  if (needed && above && visible().length) covering = cover();
  else if (!needed && covered) toBack();
  else if (!needed) returnLow();
  guardDesktop();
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

/** From now on it counts as gone. */
function partFrom(win) {
  parting.set(win.id, performance.now() + 400);
  act(win, 'minimize');
  list = list.map(asParting);
}

/** These count as gone at once, so everything on the page changes in one step. */
function part(leaving) {
  leaving.forEach(partFrom);
  checkLow();
  if (!visible().length) {
    above = covered = false;
    beside = null;
    hidePicture();
    dropLow();
  } else sinkBack();
  announce();
}

function onList(next) {
  const before = list;
  const front = (above || covered) && !desktopIsShown() ? visible().at(-1)?.id : undefined;
  const had = list.length;
  const known = new Set(list.map((win) => win.id));
  const seen = new Set(list.filter((win) => !win.minimized).map((win) => win.id));
  const isLeaving = (win) => !win.minimized && next.find(({ id }) => id === win.id)?.minimized;
  const leaving = before.filter(isLeaving);
  list = next.map(withApp).map(asParting);
  for (const old of before) {
    const now = list.find((win) => win.id === old.id);
    // An app chooses its own size when it stops filling the screen, and that may be too large.
    if (!now) toFit.delete(old.id);
    else if (!isFloating(old) && isFloating(now)) toFit.set(old.id, true);
  }
  const ended = before.find((win) => win.id === front && !next.some(({ id }) => id === win.id));
  if (ended && above && !compositorMoves) showEnd(ended);
  // The window is small already, and what it filled until now goes back to it.
  const isSmall = (win) => win.id === front && win.maximized && !win.full;
  const small = before.find(isSmall) && list.find((win) => win.id === front);
  if (small && isFloating(small) && !small.minimized && above) showEnd(small);
  // Its own button put this app away. The picture moves below any other app that is there. Several
  // at once make room for the desktop, and that has a movement of its own.
  if (leaving.length === 1 && leaving[0].id === front && above && !compositorMoves)
    followToDock(leaving[0]);
  followSpace(before, front);
  if (list.some((win) => !known.has(win.id))) hideOpening();
  for (const win of list)
    if (!win.minimized && !seen.has(win.id)) {
      seeArrival(win);
      arrivals.forEach((listener) => listener(win));
    }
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
    if (isNew && !isLocked && needsShell() && !isBusy()) {
      // The pointer still rests on the dock, but the new app has to be seen behind it.
      above = true;
      covered = false;
      settleApp();
      follow();
    } else if (isLocked || (needsShell() && (covered || isNew))) {
      if (!covered || settled || isNew) raiseShell();
      above = false;
      covered = true;
    } else if (needsShell()) {
      above = true;
    } else if (
      arriving === null &&
      !beside &&
      (low.has(active.id) || (!above && inFront().length > 1))
    ) {
      bringUp([active]);
    } else {
      // A window that opens or is chosen comes to the front by itself.
      above = true;
      covered = false;
      hideSoon();
    }
  }
  if (had !== list.length) starting.clear();
  tidyLooks(list);
  rememberSoon();
  tellSpots();
  // The icons of the dock make room for a new one.
  setTimeout(tellSpots, 500);
  checkLow();
  if (!visible().length && arriving === null) {
    above = covered = false;
    beside = null;
    hidePicture();
    dropLow();
  } else sinkBack();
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
  louder: () => changeVolume('louder'),
  quieter: () => changeVolume('quieter'),
  mute: () => changeVolume('mute'),
  brighter: () => changeBrightness(10),
  darker: () => changeBrightness(-10),
};

/** How loud it was before the sound was turned off. */
let keptVolume = 0;

function changeVolume(key) {
  const { sound } = status() ?? {};
  // Several presses in a row are faster than the news of the computer, but the page follows those.
  const now = prefs.volume;
  keptVolume = now || keptVolume || (sound?.muted ? Math.min(100, sound.volume) : 0);
  const value = volumeAfter(key, now, keptVolume);
  setPref('volume', value);
  showLevel({ symbol: 'volume', value, label: value ? `Volume ${value}%` : 'Sound is off' });
}

function changeBrightness(step) {
  stepBrightness(step);
  const value = Math.round(prefs.brightness);
  showLevel({ symbol: 'sun', value, label: `Brightness ${value}%` });
}

/**
 * One line of the page is always seen below an app that fills the room. Without it the compositor
 * would not ask the page for new pictures, and the bare desktop would flash before the menu bar or
 * the dock. The line is black, see styles/desktop.css.
 */
const sendMargins = () => {
  const { y, height } = expected ? { y: 0, height: innerHeight } : desktopArea();
  const least = expected || (barIsAway() && dockIsAway()) ? 1 : 0;
  call('session.margins', y, Math.max(least, Math.round(innerHeight - y - height))).catch(() => {});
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
  if (!isIn(win)) return act(win, 'minimize');
  tellSpots();
  const next = visible().findLast((other) => other !== win);
  const isLast = win === visible().at(-1);
  if (isLast) renewPicture();
  // Only an app that fills the room has a known place, so its picture can stand in for it.
  if (isLast && next?.maximized && mayMove())
    return moveOverApps(
      () => shrinkToDock(win, () => partFrom(win), next),
      () => {
        if (!parting.has(win.id)) partFrom(win);
        if (!needsShell()) toBack();
      },
    );
  await soonRenewed();
  if (!next && pageMoves()) return clearLater(await shrinkToDock(win, () => part([win])));
  part([win]);
  // The dock may still be there, and the picture behind it shows the app that is gone.
  if (!covered) return;
  endPeek();
  if (!needsShell()) toBack();
}

export function initRealWindows() {
  if (!system) return;
  setAppsInFront(appsInFront);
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
    isUnder: (id) => under.has(id),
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
    if (moved) dropLow();
    if (!id || moved) beside = null;
    if (id && moved && !following && visible().length) arrive(id);
    else if (id) share(id);
    else if (moved && !following && list.length) slide();
    else if (needsShell()) return;
    else if (following && owner()) leaveShell();
    // Apps behind the page stay there when the desktop is pressed.
    else if (arriving === null && (above || !desktopTakes)) {
      // Behind the page their picture stays until they are in front of it themselves.
      const isBehind = !above && !covered;
      // A window that closes there is seen until it is gone.
      const closes = $$('#windows > .window').some((one) => !windows.has(one.dataset.window));
      if (isBehind && low.size && closes && !reducedMotion())
        return void setTimeout(returnLow, 170);
      const drop = isBehind && low.size ? dropLowLater() : null;
      if (!drop && (!visibleWindows().length || isBehind)) dropLow();
      toBack();
      drop?.();
    }
  });
  document.addEventListener(
    'pointerdown',
    (event) => {
      const { target } = event;
      if (target.closest('#apps-low, #apps-low-behind')) {
        reachLow();
        return seeWhere(event);
      }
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

  onPrefChange((key) => {
    if (['dockHide', 'barHide', 'dockSize'].includes(key)) setTimeout(sendMargins, 400);
    if (key === 'dockHide' || key === 'barHide') drawEdges();
    if (key === 'fillApps' || key === 'fillNever') announce();
    if (key === 'reduceMotion') tellSpots();
    if (key === 'dockSize') setTimeout(tellSpots, 500);
    // A window can be there before the list of apps that says whose it is.
    if (key === 'installed') list = list.map(withApp);
  });
  sendMargins();
  tellSpots();
  addEventListener('resize', () => setTimeout(tellSpots, 500));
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
