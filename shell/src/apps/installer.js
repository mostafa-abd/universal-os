import { symbol } from '../art/icons.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { system } from '../core/system.js';
import { iconFor } from '../data/apps.js';
import { canStart, findApp, rate, sources, versionName, wayOf, ways } from '../data/catalog.js';
import { canSearch, keepLiveApp, otherVersions } from '../data/live-apps.js';
import { androidId, flathubId, windowsId } from '../data/store-ids.js';
import { installApp, openApp } from '../data/real-apps.js';
import { showActivity } from '../shell/menu-bar.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, isFillingIn, openLayer } from '../shell/overlays.js';
import { renderWindow } from '../shell/windows.js';
import { linuxAppFits } from './store-room.js';

/** How far each installation is, in percent. */
export const progress = new Map();

export const needsSetup = (app) => ways[wayOf(app)].setup && !prefs.connected.includes(wayOf(app));

export function showProgress(id, value) {
  progress.set(id, value);
  showActivity(id, value);
  for (const ring of document.querySelectorAll(`[data-progress="${CSS.escape(id)}"]`))
    ring.style.setProperty('--done', `${value}%`);
}

/** Takes an app out of the list, and the menu bar goes on with another one, if there is one. */
export function endProgress(id) {
  progress.delete(id);
  const [next] = progress;
  if (next) showActivity(...next);
  else showActivity(null);
}

/**
 * Says why something did not work: `reason` is text or an error. It can come from outside, so it is
 * only text. What the program itself said is there for people who can use it.
 */
export function fail(id, title, reason) {
  const { message, details } = typeof reason === 'string' ? { message: reason } : reason;
  dialog(
    id,
    title,
    `${esc(message)}.`.replace(/([.!?])\.$/, '$1'),
    `<button class="primary" ${on('layer:close')}>OK</button>`,
    details ? `<details><summary>Details</summary><pre>${esc(details)}</pre></details>` : '',
  );
}

/** On Universal OS the app is really downloaded and installed. */
export async function installReally(id) {
  const app = findApp(id);
  if (progress.has(id) || prefs.installed.includes(id)) return;
  if (!canStart(app)) return chooseVersion(id);
  if (windowsId(id)) return runAction('windows:program', id);
  if (androidId(id)) return runAction('android:get', id);
  showProgress(id, 0);
  renderWindow('store');
  try {
    if (flathubId(id) && !(await linuxAppFits(id))) return;
    await installApp(id, (value) => showProgress(id, value));
    notify(id, findApp(id).name, 'Installed. You can find it in the dock and in Apps.');
  } catch (error) {
    fail(id, `${app.name} was not installed`, error);
  } finally {
    endProgress(id);
    renderWindow('store');
  }
}

/** Opens an installed app in its own window, and says so when that does not work. */
export async function startApp(id) {
  try {
    await openApp(id);
  } catch (error) {
    if (error.running) return runAction('app:running', id);
    fail(id, `${findApp(id)?.name ?? 'This app'} did not open`, error);
  }
}

/** Elsewhere installs are simulated: nothing is downloaded and nothing is run. */
function install(id) {
  closeLayer();
  if (system) return installReally(id);
  const app = findApp(id);
  if (needsSetup(app)) return askSetup(wayOf(app), id);
  keepLiveApp(id);
  if (progress.has(id) || prefs.installed.includes(id) || rate(app).level === 'no') return;
  progress.set(id, 0);
  renderWindow('store');
  const timer = setInterval(() => {
    const value = progress.get(id) + 4;
    showProgress(id, value);
    if (value < 100) return;
    clearInterval(timer);
    endProgress(id);
    setPref('installed', [...prefs.installed, id]);
    notify(id, app.name, 'Installed. You can find it in the dock and in Apps.');
  }, 70);
}

/**
 * `more` stands between the text and the buttons, such as another version to choose. An app can be
 * ready, or fail, minutes later, when somebody writes in another dialog. That one comes back.
 */
export function dialog(id, title, text, buttons, more = '') {
  openLayer(
    `<div class="dialog ${more ? 'versions' : ''} glass thick" role="alertdialog" aria-label="${title}">${iconFor(id)}<h2>${title}</h2><p>${text}</p>${more}<div>${buttons}</div></div>`,
    { dim: true, above: isFillingIn() },
  );
  return $('#layer > .dialog');
}

/** Finds the versions of an app and offers first what runs on this computer alone. */
async function chooseVersion(id) {
  const app = findApp(id);
  const fromApple = app.source === 'apple';
  if (!canSearch() || wayOf(app) === 'direct' || (system && canStart(app))) return install(id);
  dialog(
    id,
    app.name,
    'Searching for a version that runs on this computer…',
    `<button ${on('layer:close')}>Cancel</button>`,
  );
  const looking = document.querySelector('.dialog');
  let problem = '';
  const others = await otherVersions(id).catch(({ message }) => ((problem = message), []));
  // The dialog was closed, or another one took its place.
  if (!looking?.isConnected) return;
  if (!others.length && !fromApple && !system) return install(id);
  const similar = system && app.alternative ? findApp(app.alternative) : null;
  if (similar && !others.some(canStart)) others.push({ ...similar, similar: true });

  const best = others.find((version) => rate(version).level !== 'no');
  const choice = (version) => {
    const { level, reason } = rate(version);
    const way = wayOf(version);
    // An app on another device needs a full sentence, or people expect it to be installed here.
    const note = !system && ['iphone', 'mac'].includes(way) ? ways[way].about : reason;
    const notes = [note, version === best && !version.similar ? 'best for this computer' : ''];
    const name = version.similar ? `${version.name}, a similar app` : versionName(way);
    return `<button class="version" ${level === 'no' ? 'disabled' : on('install', version.id)}><b>${name}</b><small>${notes.filter(Boolean).join(' · ')}</small></button>`;
  };
  const play = rate(findApp('play'));
  const inPlay =
    wayOf(app) === 'iphone' && !others.some((version) => version.source === 'android')
      ? `<button class="version" ${play.level === 'no' ? 'disabled' : on('store:open', 'android')}><b>Look in Google Play</b><small>${play.level === 'no' ? play.reason : 'most iPhone apps are there too'}</small></button>`
      : '';
  const found = best
    ? 'Versions of this app:'
    : problem
      ? `${esc(problem)}, so other versions could not be looked up.`
      : 'No version was found that runs on this computer by itself.';
  const today = best && canStart(best) ? 'This version runs here:' : null;
  const reason =
    wayOf(app) === 'windowsSpace'
      ? 'This is a package that only Windows itself can open.'
      : `${sources[app.source]} apps cannot start on this computer.`;
  const text = system ? `${reason} ${today ?? found}` : found;
  closeLayer();
  openLayer(
    `<div class="dialog versions glass thick" role="dialog" aria-label="${app.name}">${iconFor(id)}<h2>${app.name}</h2><p>${text}</p>${others.map(choice).join('')}${inPlay}${choice(app)}<div><button ${on('layer:close')}>Cancel</button></div></div>`,
    { dim: true },
  );
}

/** Connecting is simulated too: the prototype talks to no other device. */
function askSetup(way, app = '') {
  const { icon, name, title, text, button } = ways[way].setup;
  if (system) {
    return openLayer(
      `<div class="dialog glass thick" role="alertdialog" aria-label="${name}"><span class="way-icon">${symbol(icon)}</span><h2>${name}</h2><p>This is not supported in this version of Universal OS yet. ${way === 'windowsSpace' ? 'Many Windows programs run without it. Open their installer in Files.' : 'No other device can be connected today.'}</p><div><button class="primary" ${on('layer:close')}>OK</button></div></div>`,
      { dim: true },
    );
  }
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="${title}"><span class="way-icon">${symbol(icon)}</span><h2>${title}</h2><p>${text}</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('setup', `${way} ${app}`)}>${button}</button></div></div>`,
    { dim: true },
  );
}

/** Connects a way, and then installs the app that asked for it, if there was one. */
function setUp(value) {
  const [way, app] = value.split(' ');
  if (system) return askSetup(way);
  closeLayer();
  setPref('connected', [...new Set([...prefs.connected, way])]);
  notify('store', ways[way].setup.name, 'Ready to use.');
  refresh();
  if (app) install(app);
}

function disconnect(way) {
  setPref(
    'connected',
    prefs.connected.filter((other) => other !== way),
  );
  refresh();
}

/** Windows of installed apps say whether their device is there. */
const refresh = () => ['store', ...prefs.installed].forEach((id) => renderWindow(id));

function openInstaller(id) {
  const app = findApp(id);
  const { level, reason } = rate(app);
  if (prefs.installed.includes(id)) {
    return dialog(
      id,
      `${app.name} is already installed`,
      'You can open it from the dock.',
      `<button class="primary" ${on('layer:close')}>OK</button>`,
    );
  }
  if (level === 'no') {
    return dialog(
      id,
      `${app.name} cannot run here`,
      `This app ${reason}.`,
      `<button class="primary" ${on('layer:close')}>OK</button>`,
    );
  }
  const place = system
    ? 'It runs in its own sandbox and has only the rights that its developers requested.'
    : 'It will run in its own private space and cannot read your files until you allow it.';
  dialog(
    id,
    `Install ${app.name}?`,
    `This is ${article(app)} ${sources[app.source]} app. ${ways[wayOf(app)].about} ${runsElsewhere(app) ? '' : place}`,
    `<button ${on('layer:close')}>Cancel</button><button class="primary" ${on('install', id)}>Install</button>`,
  );
}

const article = (app) => (app.source === 'apple' || app.source === 'android' ? 'an' : 'a');

/** Apps of a connected device never touch the files of this computer. */
const runsElsewhere = (app) => ['phone', 'iphone', 'mac'].includes(wayOf(app));

export const initInstaller = () =>
  registerActions({
    install,
    'app:open': startApp,
    'install:choose': chooseVersion,
    setup: setUp,
    'setup:ask': (way) => askSetup(way),
    'setup:remove': disconnect,
    'installer:open': openInstaller,
  });
