/**
 * Pictures and recordings of the screen. The tools lie above the windows of apps, see cards.js.
 * What the user chooses with the mouse comes from the program that shows them, and the bridge
 * takes the picture (system/src/capture.rs).
 */
import { registerActions, runAction } from '../core/actions.js';
import { $ } from '../core/dom.js';
import { isDark, onPrefChange, prefs, reducedMotion, setPref } from '../core/prefs.js';
import { call, onSystem, system } from '../core/system.js';
import { throughDoor } from './app-lock.js';
import { choosePlace, placeName } from '../data/places.js';
import { expectCard, hideCard, newCard, onCardNews, showCard } from './cards.js';
import { drawOptions, drawTools, modes } from './capture-paper.js';
import { chime, click, tick } from './chimes.js';
import { frontApp, realWindows } from './real-windows.js';
import { getActive, windows } from './windows.js';
import { drawCount } from './notice-paper.js';
import { notify } from './notifications.js';

/** The room for the tools in the middle of the bottom, with the dock below them. */
const ROOM = [760, 560];
const ABOVE_DOCK = 96;
const SMALL_SECONDS = 6;

/** The tools while they are open: their cards, and where the menu belongs. */
let tools = null;
/** The seconds that are left before a picture: { card, timer }. */
let waiting = null;
/** Since when the screen is being recorded. */
let since = null;
let timer;

const tell = (title, text) => notify('screenshot', title, text);
const fail = ({ message }) => tell('The action failed', message);
const mode = () => (modes[prefs.captureMode] ? prefs.captureMode : 'screen');
const place = (drawing, x, y) => ({ at: [Math.round(x), Math.round(y)], room: ROOM, ...drawing });

/* ---------- The tools ---------- */

async function drawBar() {
  const drawing = await drawTools(mode(), Boolean(tools?.menuIsOpen));
  if (!tools) return;
  const [x, y] = [(ROOM[0] - drawing.width) / 2, ROOM[1] - drawing.height - ABOVE_DOCK];
  const options = drawing.hot.find(([, , , , , name]) => name === 'options');
  Object.assign(tools, { x: x + options[0], y });
  await showCard(tools.bar, 'bottom', drawing, { ...place({}, x, y), hear: onTool });
}

async function drawMenu() {
  if (!tools?.menuIsOpen) return;
  const drawing = await drawOptions(modes[mode()].film);
  if (!tools?.menuIsOpen) return;
  const x = Math.min(tools.x, ROOM[0] - drawing.width - 8);
  const { menu, y } = tools;
  await showCard(menu, 'bottom', drawing, {
    ...place({}, x, y - drawing.height - 10),
    hear: onOption,
  });
}

/** What the mouse chooses now. The films of a whole screen are chosen like pictures of it. */
const choose = () =>
  call('capture.choose', mode().replace('record-', ''), prefs.captureArea).catch(() => {});

async function open() {
  if (waiting) return giveUp();
  if (since) return stop();
  if (tools && !tools.areGone) return close();
  tools = { bar: newCard(), menu: newCard(), menuIsOpen: false };
  // The tools have to come after what they lie on.
  if (system) await choose();
  await drawBar();
}

function hideTools() {
  if (!tools) return;
  const { bar, menu } = tools;
  tools = null;
  hideCard(menu);
  hideCard(bar);
}

/** The tools go away, and the mouse chooses nothing any more. */
async function close() {
  hideTools();
  if (system) await call('capture.end').catch(() => {});
}

function toggleMenu(isOpen = !tools.menuIsOpen) {
  tools.menuIsOpen = isOpen;
  if (!isOpen) hideCard(tools.menu);
  drawBar();
  drawMenu();
}

function onTool({ event, name }) {
  if (!tools) return;
  if (event === 'gone') {
    // Something was chosen, which is told in a moment, or the screen was locked.
    const mine = tools;
    mine.areGone = true;
    return void setTimeout(() => tools === mine && hideTools(), 1500);
  }
  if (name === 'close') return close();
  if (name === 'options') return toggleMenu();
  if (name === 'go') return start({});
  if (!name.startsWith('mode:')) return;
  setPref('captureMode', name.slice(5));
  if (tools.menuIsOpen) toggleMenu(false);
  else drawBar();
  if (system) choose();
}

function onOption({ event, name }) {
  if (event !== 'click' || !tools || name === 'default') return;
  const [key, value] = name.split(':');
  if (key === 'saveTo') return saveTo(value);
  if (value == null) setPref(key, !prefs[key]);
  else setPref(key, key === 'captureTimer' ? Number(value) : value);
}

/** A folder from the menu, for pictures or for films. */
async function saveTo(path) {
  if (path === 'other') {
    await close();
    return runAction('settings:open', 'places');
  }
  const { film: isFilm } = modes[mode()];
  if (!isFilm) setPref('captureTo', 'folder');
  await choosePlace(isFilm ? 'recordings' : 'screenshots', path).catch(fail);
  drawMenu();
}

/* ---------- Taking a picture ---------- */

/** Goes on with what was chosen: { display, area }, or a window { id, at, shell, origin }. */
async function start(chosen) {
  const isFilm = modes[mode()].film;
  const what = mode().replace('record-', '');
  const seconds = Number(prefs.captureTimer);
  const wish = { what, area: prefs.captureArea, ...chosen };
  if (system && what === 'area' && !wish.area) {
    // The tools let the user draw one, and stay until there is one.
    if (!tools) return open();
    return tell('No area is selected', 'Drag around the part of the screen that you want.');
  }
  hideTools();
  if (!system)
    return tell('Only available on Universal OS', 'A browser cannot take pictures of the screen.');
  if (seconds && !(await count(seconds))) return;
  return isFilm ? record(wish) : take(wish);
}

/** Counts down above everything. False when the user gives up. */
async function count(seconds) {
  await close();
  const card = newCard();
  waiting = { card };
  const mine = waiting;
  for (let left = seconds; left > 0 && waiting === mine; left--) {
    const drawing = await drawCount(left);
    if (waiting !== mine) break;
    const at = [(ROOM[0] - drawing.width) / 2, ROOM[1] - drawing.height - ABOVE_DOCK];
    showCard(card, 'bottom', drawing, {
      ...place({}, ...at),
      hear: ({ name }) => name && giveUp(),
    });
    tick();
    await new Promise((done) => setTimeout(done, 1000));
  }
  hideCard(card);
  if (waiting !== mine) return false;
  waiting = null;
  return true;
}

function giveUp() {
  if (waiting) hideCard(waiting.card);
  waiting = null;
}

/**
 * The small picture afterwards. The system draws it, because it has the picture already. A click
 * opens it, and the button with a folder shows where it is.
 */
function smallCard(open, pathNow) {
  if (!prefs.captureSmall) return null;
  const id = newCard();
  expectCard(id, 'corner', ({ event, name }) => {
    if (event !== 'click') return;
    hideCard(id);
    if (name === 'folder') showInFiles(pathNow());
    else open();
  });
  const looks = { dark: isDark(), calm: reducedMotion() };
  return {
    id,
    seconds: SMALL_SECONDS,
    close: true,
    folder: prefs.captureTo !== 'clipboard',
    ...looks,
  };
}

const showInFiles = (path) => path && runAction('files:show-path', path);

/** Without the small picture a message says where it went. */
function tellPlace(title, path) {
  notify('screenshot', title, placeName(path.slice(0, path.lastIndexOf('/'))), {
    actions: [['show', 'Show in Files']],
    act: (name) =>
      name === 'show' ? showInFiles(path) : throughDoor(() => call('files.open', path)).catch(fail),
  });
}

async function take(wish) {
  let taken = null;
  const wanted = wish.shell ? await windowHere(wish) : { ...wish, window: wish.id };
  const open = () => taken && runAction('screenshot:open', taken);
  const card = smallCard(open, () => taken);
  if (prefs.captureClick) click();
  try {
    const answer = await call('capture.take', {
      ...wanted,
      to: prefs.captureTo,
      copy: prefs.captureCopy,
      pointer: prefs.capturePointer && wanted.what !== 'window',
      card,
    });
    taken = answer.path;
    const isSaved = prefs.captureTo !== 'clipboard';
    if (isSaved && prefs.captureCopy && answer.copied === false)
      tell('The picture could not be copied', 'It was saved.');
    else if (!card && isSaved) tellPlace('Screenshot saved', taken);
  } catch (error) {
    if (card) hideCard(card.id);
    fail(error);
  }
}

/** A window of the shell is a part of this page, so it is taken as an area. */
async function windowHere({ at, origin, display }) {
  const point = [at[0] - origin[0], at[1] - origin[1]];
  const found = document.elementFromPoint(...point)?.closest('#windows > .window');
  if (!found) return { what: 'screen', display };
  runAction('window:show', found.dataset.window);
  // Until it is in front and nothing moves.
  await new Promise((done) => setTimeout(done, 380));
  const { x, y, width, height } = found.getBoundingClientRect();
  const isFull = found.classList.contains('full');
  const radius = isFull ? 0 : Number.parseFloat(getComputedStyle(found).borderTopLeftRadius);
  return {
    what: 'area',
    area: [x + origin[0], y + origin[1], width, height].map(Math.round),
    round: radius || 0,
  };
}

/* ---------- Recordings ---------- */

/** Where the last recording is. */
let film = null;

async function record(wish) {
  film = null;
  const card = smallCard(
    () => film && throughDoor(() => call('files.open', film)).catch(fail),
    () => film,
  );
  if (card) card.folder = true;
  try {
    await call('capture.record', {
      ...wish,
      microphone: prefs.captureMicrophone,
      computer: prefs.captureSound,
      card,
    });
    if (prefs.captureClick) chime();
    showTime(Date.now());
  } catch (error) {
    if (card) hideCard(card.id);
    fail(error);
  }
}

const stop = () => call('capture.stop').catch(fail);

/** The button in the menu bar says that and how long the screen is being recorded. */
function showTime(start) {
  since = start;
  clearInterval(timer);
  const button = $('#menu-recording');
  button.hidden = !since;
  if (!since) return;
  const draw = () => {
    const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
    const two = String(seconds % 60).padStart(2, '0');
    $('span', button).textContent = `${Math.floor(seconds / 60)}:${two}`;
  };
  draw();
  timer = setInterval(draw, 1000);
}

function onRecorded({ path, error }) {
  showTime(null);
  film = path;
  if (error) tell('Screen recording', error);
  else if (!prefs.captureSmall) tellPlace('Recording saved', path);
}

/* ---------- A part of the screen for other tools ---------- */

/** Who waits for a part of the screen, see screen-tools.js. */
let asked = null;
const answer = (chosen) => {
  const tell = asked;
  asked = null;
  tell(chosen);
};

/** Lets the user choose a part of the screen: { area } or null. */
export async function chooseArea() {
  if (asked) answer(null);
  await close();
  await call('capture.choose', 'quick', null);
  return new Promise((done) => (asked = done));
}

/* ---------- Keys ---------- */

const picture = () => (system ? take({ what: 'screen' }) : start({}));
const area = async () => {
  if (asked) answer(null);
  await close();
  if (!system) return start({});
  call('capture.choose', 'quick', null).catch(fail);
};
/** The window in front, of a real app or of the shell. Without one it is the whole screen. */
async function windowInFront() {
  if (!system) return start({});
  const real = frontApp() && realWindows().at(-1);
  if (real) return take({ what: 'window', id: real.id });
  const own = windows.get(getActive());
  if (!own || own.minimized) return picture();
  const { x, y, width, height } = own.element.getBoundingClientRect();
  const round = Number.parseFloat(getComputedStyle(own.element).borderTopLeftRadius) || 0;
  take({ what: 'area', area: [x, y, width, height].map(Math.round), round, own: true });
}
/** Starts with what was recorded last, and ends a recording that runs. */
function toggleRecording() {
  if (since) return stop();
  if (!modes[mode()].film) setPref('captureMode', 'record-screen');
  start({});
}

export function initCapture() {
  registerActions({
    'capture:picture': picture,
    'capture:area': area,
    'capture:window': windowInFront,
    'capture:tools': open,
    'capture:record': toggleRecording,
    'capture:stop': stop,
  });
  onPrefChange((key) => {
    if (!tools || !key.startsWith('capture') || key === 'captureMode') return;
    drawMenu();
  });
  onSystem('recorded', onRecorded);
  onSystem('locked', (locked) => locked && giveUp());
  // A click beside the area takes it away.
  onCardNews('area', ({ area: next }) => setPref('captureArea', next ?? null));
  onCardNews('key', ({ name }) => name === 'enter' && tools && mode() !== 'window' && start({}));
  onCardNews('given-up', () => (asked ? answer(null) : hideTools()));
  onCardNews('chosen', (chosen) => {
    if (asked) return answer(chosen);
    // Without the tools it was the quick way: a picture of an area or a window.
    if (tools) start({ ...chosen, what: chosen.mode });
    else take({ ...chosen, what: chosen.mode });
  });
  // The page can start again while a recording goes on.
  if (system)
    call('capture.state').then(
      (seconds) => seconds != null && showTime(Date.now() - seconds * 1000),
      () => {},
    );
}
