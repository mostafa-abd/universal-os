/**
 * The way to Google Play in three steps. Google's own parts come from the servers of the Waydroid
 * project and only when the user asks for them. Google knows no computer with Universal OS, so
 * people register theirs once with their own account, as Google offers it for such devices.
 */
import { symbol } from '../art/icons.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { call } from '../core/system.js';
import { iconFor } from '../data/apps.js';
import { findApp } from '../data/catalog.js';
import { formatBytes } from '../data/home-files.js';
import { ANDROID } from '../data/live-apps.js';
import { androidSupport, googleNumber, showInPlay, stopAndroid } from '../data/real-apps.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, letWindowInFront, openLayer } from '../shell/overlays.js';
import { onRealWindows, openApps } from '../shell/real-windows.js';
import { getAndroidWith, lookAtAndroid } from './android-apps.js';
import { fail, progress, startApp } from './installer.js';
import { hasRoom } from './store-room.js';

export const PLAY = 'play';
/** The page of Google where people register an Android that Google does not know. */
const REGISTER = 'https://www.google.com/android/uncertified';

/** What the guide knows: { support, number, problem, busy, copied, wanted }. */
let guide = null;
/**
 * Google Play and the services of Google get a new version as soon as they run for the first time.
 * Android ends them for that, so the window goes away after a minute or two. `until` is the time
 * after which that is no reason any more.
 */
const firstStart = { until: 0, isOpen: false };
/** Milliseconds between two looks at an Android that is being set up. */
const LOOK_AGAIN = 1500;
const isShown = () => Boolean($('#layer .play-guide'));

/** "about 12 minutes", at the speed of a usual connection at home. */
export function timeFor(bytes, megabits = 50) {
  const minutes = Math.ceil((bytes * 8) / (megabits * 1e6) / 60);
  return `about ${minutes} minute${minutes === 1 ? '' : 's'} with ${megabits} Mbit/s`;
}

function step(number, now, title, text, buttons = '') {
  const state = number < now ? 'step-done' : number === now ? 'step-now' : 'step-later';
  return `<li class="${state}"><i>${number < now ? symbol('check', 2.6) : number}</i><div><b>${title}</b>${number === now ? `<p>${text}</p>${buttons}` : ''}</div></li>`;
}

function draw() {
  const { support, number, problem, busy, copied } = guide;
  const { download, disk } = support.play;
  const now = busy || !support.google ? 1 : prefs.playRegistered ? 3 : 2;
  const bar = `<div class="play-bar" role="progressbar" aria-label="Setting up"><i style="--done:${progress.get(ANDROID) ?? 0}%" data-progress="${ANDROID}"></i></div>`;
  const first = busy
    ? `${bar}<p>You can hide this window and continue working.</p>`
    : `<button class="primary" ${on('play:download')}>Download</button>`;
  const kept = support.installed
    ? ' It replaces the Android without Google, and your apps stay.'
    : '';
  const size = `Downloads ${formatBytes(download)}, ${timeFor(download)}, and takes ${formatBytes(disk)} on the disk. After that it is unpacked, which can take some minutes.${kept}`;
  const second = number
    ? `<code>${esc(number)}</code><span class="play-buttons"><button ${on('play:copy')}>${copied ? 'Copied' : 'Copy'}</button><button class="primary" ${on('play:page')}>Open Page</button></span><p>Paste the number there, sign in and choose Register. It can take some minutes until Google recognizes it.</p><button ${on('play:registered')}>I Have Registered</button>`
    : problem
      ? `<p class="bad">${esc(problem)}</p><button class="primary" ${on('play:number')}>Try Again</button>`
      : '<p>Android starts and asks Google for its number…</p>';
  const steps = [
    step(
      1,
      now,
      'Get Android with Google Play',
      support.warning ? `${size} ${esc(support.warning)}` : size,
      first,
    ),
    step(
      2,
      now,
      'Register this computer with Google',
      'Google requires this once, because it does not recognize this Android yet.',
      second,
    ),
    step(
      3,
      now,
      'Sign in',
      'Google Play opens and asks for your Google account. The first time, it updates itself and closes after one or two minutes. Then open it again.',
      `<span class="play-buttons"><button ${on('play:again')}>Register Again</button><button class="primary" ${on('play:open')}>Open Google Play</button></span>`,
    ),
  ];
  const html = `${iconFor(PLAY)}<h2>Google Play</h2><ol>${steps.join('')}</ol><p>Banks and some games do not accept an Android that is not a certified phone.${support.installed || busy ? '' : ` <button class="link" ${on('play:free')}>Use Android without Google</button>`}</p><div><button ${on('layer:close')}>${busy ? 'Hide' : 'Close'}</button></div>`;
  const dialog = $('#layer .play-guide');
  if (dialog) dialog.innerHTML = html;
  else
    openLayer(
      `<div class="dialog play-guide glass thick" role="dialog" aria-label="Google Play">${html}</div>`,
      { dim: true },
    );
}

/** Opens the guide where the user left it. `wanted` is an app to show in Google Play at the end. */
export async function openGuide(wanted = '') {
  const support = await lookAtAndroid('Google Play cannot be set up', { also: 'busy' });
  if (!support) return;
  const { problem } = support.play;
  if (!support.google && problem) {
    if (!(await hasRoom(PLAY, support.play.disk))) return;
    return fail(PLAY, 'Google Play cannot be set up', problem);
  }
  guide = { support, wanted, busy: support.busy || progress.has(ANDROID) };
  draw();
  if (guide.busy) return waitForAndroid(guide);
  if (support.google && !prefs.playRegistered) askNumber();
}

/**
 * The guide was opened while Android is being set up already, by an earlier guide or without
 * Google. It goes on when that is over, whoever began it.
 */
async function waitForAndroid(mine) {
  const isSeen = () => guide === mine && isShown();
  while (mine.busy) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN));
    if (!isSeen()) return;
    const support = await androidSupport().catch(() => null);
    if (support && !support.busy && !progress.has(ANDROID))
      Object.assign(mine, { support, busy: false });
  }
  if (!isSeen()) return;
  draw();
  if (mine.support.google && !prefs.playRegistered) askNumber();
}

async function download() {
  Object.assign(guide, { busy: true });
  draw();
  const mine = guide;
  const done = await getAndroidWith(true, 'Google Play was not set up');
  mine.busy = false;
  if (!done) return;
  mine.support = { ...mine.support, google: true, installed: true };
  if (!isShown())
    notify(PLAY, 'Android is ready', 'Open Google Play to register this computer with Google.');
  // One that was closed and opened again looks itself.
  else if (guide === mine) {
    draw();
    askNumber();
  }
}

async function askNumber() {
  const mine = guide;
  Object.assign(mine, { number: null, problem: '' });
  if (isShown()) draw();
  try {
    mine.number = await googleNumber();
  } catch ({ message }) {
    mine.problem = message;
  }
  if (guide === mine && isShown()) draw();
}

/** Only after a click: without one the browser asks whether this page may use the clipboard. */
async function copy() {
  guide.copied = await navigator.clipboard.writeText(guide.number).then(
    () => true,
    () => false,
  );
  if (isShown()) draw();
}

/**
 * The number is on the clipboard before the page asks for it. The guide stays open behind the
 * Browser, because its last step comes after the page.
 */
async function openPage() {
  await copy();
  letWindowInFront();
  await call('web.open', REGISTER, false).catch((error) =>
    fail(ANDROID, 'The page did not open', error),
  );
}

/** Android has to start again before it believes that Google knows it. */
async function registered() {
  setPref('playRegistered', true);
  firstStart.until = Date.now() + 15 * 60_000;
  draw();
  await stopAndroid().catch(() => {});
}

function again() {
  setPref('playRegistered', false);
  draw();
  askNumber();
}

async function open() {
  closeLayer();
  const { wanted } = guide ?? {};
  if (!wanted || wanted === PLAY) return startApp(PLAY);
  const name = findApp(wanted)?.name ?? 'This app';
  try {
    await showInPlay(wanted);
    notify(
      PLAY,
      name,
      'Install it in Google Play, and keep that window open until the installation is finished.',
    );
  } catch (error) {
    fail(ANDROID, `${esc(name)} was not found`, error);
  }
}

/** The icon of Google Play: the store itself when it is ready, and the way to it before. */
export async function openPlay(wanted = '') {
  const support = await lookAtAndroid('Google Play did not open', { also: 'busy' });
  if (!support) return;
  if (!support.google || !prefs.playRegistered) return openGuide(wanted);
  guide = { support, wanted };
  open();
}

function followFirstStart() {
  const wasOpen = firstStart.isOpen;
  firstStart.isOpen = openApps().includes(PLAY);
  if (!wasOpen || firstStart.isOpen || Date.now() > firstStart.until) return;
  notify(
    PLAY,
    'Google Play updates itself',
    'It closes the first time to do this. Open it again.',
    {
      actions: [['open', 'Open']],
      act: () => startApp(PLAY),
    },
  );
}

export function initGooglePlay() {
  onRealWindows(followFirstStart);
  registerActions({
    'play:guide': () => openGuide(),
    'play:download': download,
    'play:number': askNumber,
    'play:copy': copy,
    'play:page': openPage,
    'play:registered': registered,
    'play:again': again,
    'play:open': open,
    'play:start': (wanted) => openPlay(wanted),
    'play:free': () => {
      closeLayer();
      runAction('android:set-up', 'free');
    },
  });
}
