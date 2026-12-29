import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { lostAtEnd, reducedMotion, saveAll } from '../core/prefs.js';
import { call, installed, onSystem, system } from '../core/system.js';
import { knownFacts } from './device.js';
import { closeOverview } from './mission-control.js';
import { notify } from './notifications.js';
import { closeForLock, closePopovers, openLayer } from './overlays.js';

/** The app around the shell, when there is one. See desktop/preload.cjs. */
const { host } = globalThis;
const START = 'starting';
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

let runLock = () => {};

/** A window in the background plays no animations, so the wait has a limit of its own. */
const fade = (screen, from, to, time) =>
  Promise.race([
    screen.animate([{ opacity: from }, { opacity: to }], time).finished.catch(() => {}),
    wait(time + 200),
  ]);

const FONT = '600 60px Inter';
/** A single U that has the height and weight of the letters after it. */
const LETTER_U =
  '<svg viewBox="0 0 34 41" aria-hidden="true"><path d="M4.1 0v23.900a12.900 12.900 0 0 0 25.800 0V0" pathLength="1" /></svg>';
const REST = [...'niversal\u00a0OS']
  .map((letter, i) => `<span style="--i:${i}">${letter}</span>`)
  .join('');

/**
 * A U draws itself in the middle, then moves aside and becomes "Universal OS", with a thin bar
 * below. In the real system the bar follows the start, and the words never hold it up.
 */
async function startUp() {
  const screen = $('#power');
  sessionStorage.removeItem(START);
  screen.innerHTML = '';
  screen.hidden = false;
  await Promise.race([document.fonts.load(FONT), wait(400)]);
  screen.innerHTML = `<div class="wordmark" role="img" aria-label="Universal OS">${LETTER_U}<b aria-hidden="true">${REST}</b></div><i></i>`;
  const word = $('.wordmark', screen);
  const letter = $('svg', word);
  word.style.setProperty(
    '--middle',
    `${(word.offsetWidth - letter.getBoundingClientRect().width) / 2}px`,
  );
  word.classList.add('play');
  await wait(reducedMotion() ? 600 : 2500);
  runLock();
  await fade(screen, 1, 0, 450);
  screen.hidden = true;
}

async function goDark() {
  closePopovers();
  closeForLock();
  closeOverview();
  const screen = $('#power');
  screen.innerHTML = '';
  screen.hidden = false;
  await fade(screen, 0, 1, 500);
}

async function comeBack() {
  const screen = $('#power');
  await fade(screen, 1, 0, 300);
  screen.hidden = true;
}

/** Before the displays turn off, so they do not show the desktop for a moment when they wake. */
async function paintBlack(black) {
  const screen = $('#power');
  if (screen.hidden !== black) return;
  if (!black) return comeBack();
  screen.innerHTML = '';
  screen.hidden = false;
  await fade(screen, 0, 1, 600);
}

/**
 * People take the medium of the live system away as soon as the screen is black. Until then the
 * system has everything in memory that it needs to finish without it.
 */
const prepareEnd = (what) =>
  knownFacts()?.live && what !== 'sleep'
    ? Promise.race([call('power.prepare', what).catch(() => {}), wait(15_000)])
    : null;

/** Asks the computer itself. When it refuses, the desktop comes back and says why. */
async function ask(what, title) {
  await prepareEnd(what);
  await goDark();
  try {
    await saveAll();
    await call(`power.${what}`);
    return true;
  } catch (error) {
    await comeBack();
    notify('settings', title, error.message);
    return false;
  }
}

function restart() {
  sessionStorage.setItem(START, 'yes');
  location.reload();
}

async function shutDown() {
  if (system) return ask('off', 'The computer was not shut down');
  await goDark();
  if (host) return host.powerOff();
  // A web page cannot close itself, so it waits for a press like a computer that is off.
  await wait(400);
  $('#power').innerHTML = `<button ${on('power:start')}>Press to start</button>`;
  $('#power button').focus();
}

/** The screen stays black until the computer is awake again, then shows the lock screen. */
async function realSleep() {
  if (!(await ask('sleep', 'This computer cannot sleep'))) return;
  // With a password the system has locked the screen before the computer slept.
  if (!installed) runLock();
  comeBack();
}

/** The screen goes black until a key or the pointer wakes it at the lock screen. */
async function sleep() {
  if (system) return realSleep();
  await goDark();
  runLock();
  const wake = async () => {
    for (const type of ['keydown', 'pointerdown', 'pointermove'])
      removeEventListener(type, wake, true);
    const screen = $('#power');
    await fade(screen, 1, 0, 300);
    screen.hidden = true;
  };
  // The hand is still on the mouse for a moment.
  await wait(600);
  for (const type of ['keydown', 'pointerdown', 'pointermove']) addEventListener(type, wake, true);
}

/** What a question about the end says of things that are not saved. Cancel goes back to them. */
export const lossPart = () =>
  lostAtEnd()
    .map((text) => `<p dir="auto" data-ours>${esc(text)}</p>`)
    .join('');

const question = (title, text, label, action) =>
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="${title}"><h2>${title}</h2><p>${text}</p>${lossPart()}<div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on(action)}>${label}</button></div></div>`,
    { dim: true, above: true },
  );

function closing() {
  if (!system) return 'All windows will close.';
  const text = 'All apps will close. Save your work first.';
  return knownFacts()?.live
    ? `${text} This live system also deletes all files, apps and settings.`
    : text;
}

export function initPower(lock) {
  runLock = lock;
  registerActions({
    'power:ask-restart': () =>
      question('Restart Universal OS?', closing(), 'Restart', 'power:restart'),
    'power:ask-off': () =>
      question(
        'Shut down Universal OS?',
        system ? closing() : 'Only this prototype closes. Your computer stays on.',
        'Shut Down',
        'power:off',
      ),
    'power:sleep': sleep,
    'power:restart': async () => {
      if (system) return ask('restart', 'The computer was not restarted');
      await goDark();
      restart();
    },
    'power:off': shutDown,
    'power:start': restart,
  });
  onSystem('black', paintBlack);
  // The system has shown its start before this page, and locked the screen if it has to.
  if (!system && (host || sessionStorage.getItem(START))) startUp();
}
