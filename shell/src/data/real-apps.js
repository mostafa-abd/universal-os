/** Apps that are really installed on this computer. Only used on Universal OS itself. */
import { prefs, setPref } from '../core/prefs.js';
import { call, onSystem, system } from '../core/system.js';
import { hasAppLock, loadAppLocks } from './app-locks.js';
import { findApp } from './catalog.js';
import {
  ANDROID_WINDOW,
  fromAndroid,
  fromComputer,
  fromWindows,
  realStores,
  WINDOWS_WINDOW,
} from './live-apps.js';
import { sampleWeight } from './cleaner.js';
import { beforeOpening, isOfficeApp, officeApps } from './office.js';
import {
  androidId,
  entryId,
  flathubId,
  isWebApp,
  isWindowsProgram,
  storeId,
  windowsId,
} from './store-ids.js';
import { uosBundle } from './uos-store.js';
import { keepWebIcons } from './web-app-icons.js';

/** Built-in apps that are programs of their own and not a part of the page. */
const programs = ['browser', 'terminal', 'player', ...Object.keys(officeApps)];

/** Wine at Flathub. It is only there after the first Windows program was opened. */
const WINE = 'org.winehq.Wine';

/** Real apps have windows of their own, outside the page. */
export const isReal = (id) =>
  Boolean(system) &&
  ([...programs, WINDOWS_WINDOW, ANDROID_WINDOW].includes(id) || prefs.installed.includes(id));

/** Apps that open next with what they had before the restart. The page brings back its own tabs. */
const again = new Set();
export const withLastTabs = (id) => id === 'terminal' && again.add(id);

/**
 * Starts an app. Fails with a reason that can be shown. A web app can begin with another `address`
 * of its service, such as the one that shares something.
 */
export async function openApp(id, address = '') {
  if (!system) throw new Error('Apps can only start on Universal OS');
  await beforeOpening(id);
  if (again.delete(id)) return call('terminal.again');
  if (programs.includes(id)) return call('apps.launch', id);
  if (isWebApp(id)) {
    const page = (await realStores).webPage(id);
    if (!page) throw new Error('The address of this app is not known');
    return call('web.launch', address || page, storeId(id), findApp(id)?.name ?? '');
  }
  if (isWindowsProgram(id)) {
    const answer = await call('wine.launch', id);
    if (!answer?.running) return answer;
    // It has no window, but two copies in one space would damage its settings.
    throw Object.assign(new Error('It is still running without a window'), { running: true });
  }
  if (androidId(id)) return call('android.launch', androidId(id));
  const name = entryId(id) ?? flathubId(id);
  if (!name) throw new Error('Apps from this system cannot start in this version yet');
  return call('apps.launch', name);
}

/** Shows exactly the apps that are there: new ones appear, and removed ones disappear. */
export async function syncApps() {
  const [list, windows, android, { webPage }] = await Promise.all([
    call('apps.list'),
    call('wine.list'),
    call('android.list'),
    realStores,
  ]);
  const all = [
    ...list.map(fromComputer),
    ...(windows ?? []).map(fromWindows),
    ...(android ?? []).map(fromAndroid),
  ];
  const real = new Map(all.map((app) => [app.id, app]));
  const isKept = (id) => real.has(id) || (isWebApp(id) && webPage(id));
  const installed = [...new Set([...prefs.installed.filter(isKept), ...real.keys()])];
  const liveApps = {};
  for (const id of installed) {
    const app = real.get(id) ?? prefs.liveApps[id];
    if (app) liveApps[id] = app;
  }
  const now = JSON.stringify([installed, liveApps]);
  if (now !== JSON.stringify([prefs.installed, prefs.liveApps])) {
    // Both change at once, because the shell draws again after each change.
    prefs.liveApps = liveApps;
    setPref('installed', installed);
  }
  keepWebIcons();
}

/** Web apps are windows of the browser, and Android apps live in one Android. */
export const endsMore = (id) =>
  id === 'browser' || isWebApp(id)
    ? 'Brave and all web apps will quit together.'
    : id === ANDROID_WINDOW || androidId(id)
      ? 'All Android apps will quit together.'
      : id === 'player'
        ? 'The songs in Music will also stop.'
        : '';

/** The programs of Office that run. Only when none could be ended, that is worth a word. */
async function endOffice() {
  const ends = Object.keys(officeApps).map((id) => call('apps.end', id));
  const answers = await Promise.allSettled(ends);
  if (answers.every(({ status }) => status === 'rejected')) throw answers[0].reason;
}

/** Ends an app that hangs, without asking it. */
export async function endApp(id) {
  if (id === 'browser' || isWebApp(id)) return call('apps.end', 'browser');
  if (id === 'terminal' || id === 'player' || isOfficeApp(id)) return call('apps.end', id);
  if (id === 'office') return endOffice();
  if (id === ANDROID_WINDOW || androidId(id)) return stopAndroid();
  if (isWindowsProgram(id)) return stopProgram(id);
  // An installer of a Windows program has no name of its own here. Its card has a button.
  if (id === WINDOWS_WINDOW) throw new Error('Stop it where it was opened');
  return call('apps.end', flathubId(id) ?? id);
}

/** Listeners by the name of the app at Flathub, or "update". */
const working = new Map();
onSystem('progress', ({ id, percent }) => working.get(id)?.(percent));

async function follow(id, onProgress, work) {
  let last = 0;
  // Every part of an app can start from zero again. A bar that runs back only confuses.
  working.set(id, (percent) => {
    last = Math.max(last, percent);
    onProgress(last);
  });
  try {
    await work();
  } finally {
    working.delete(id);
  }
}

export async function installApp(id, onProgress) {
  if (isWebApp(id)) {
    if (!(await realStores).webPage(id)) throw new Error('The address of this app is not known');
    prefs.liveApps = { ...prefs.liveApps, [id]: findApp(id) };
    setPref('installed', [...new Set([...prefs.installed, id])]);
    // The app is there already. Its icon follows.
    return void keepWebIcons();
  }
  if (windowsId(id)) return getWindowsProgram(windowsId(id), '', onProgress);
  const name = flathubId(id);
  if (!name) throw new Error('Apps from this system cannot be installed in this version yet');
  await follow(name, onProgress, () => getLinuxApp(id, name));
  await syncApps();
}

/** Most apps come from Flathub, and some of the uos Store are a file of a release. */
const getLinuxApp = (id, name) =>
  uosBundle(id) ? call('store.bundle', uosBundle(id)) : call('apps.install', name);

/* ---------- Removing ---------- */

/**
 * What an app takes, in bytes: { app, data, parts }. `parts` are pieces that only this app needs.
 * A Windows program also has `files`, the number of documents in its space, and `support`: Wine,
 * when nothing else needs it. For the last Android app, `support` is Android itself.
 */
export async function weighApp(id) {
  if (!system) return sampleWeight;
  if (isWindowsProgram(id)) return call('wine.weigh', id);
  if (isWebApp(id)) return call('web.weigh', storeId(id));
  if (!androidId(id)) return call('apps.weigh', entryId(id) ?? flathubId(id));
  // Android does not tell what one app takes.
  if (prefs.installed.some((other) => androidId(other) && ![id, 'play'].includes(other)))
    return { app: null, data: null, parts: 0 };
  const status = await androidSupport();
  const { disk } = status.google ? status.play : status.free;
  return { app: null, data: null, parts: 0, support: disk };
}

/**
 * Removes an app with everything that belongs to it. `keep` saves what the user made with it, and
 * `support` also removes what only served this app. Answers with { freed, kept, later, problem }.
 */
export async function removeApp(id, { keep = false, support = false } = {}) {
  const answer = await removeReally(id, keep, support);
  if (hasAppLock(id)) await call('applock.gone', storeId(id)).then(loadAppLocks, () => {});
  if (prefs.dock?.includes(id))
    setPref(
      'dock',
      prefs.dock.filter((other) => other !== id),
    );
  return answer ?? {};
}

async function removeReally(id, keep, support) {
  if (androidId(id)) {
    if (support) return void (await deleteAndroid());
    await call('android.remove', androidId(id));
    return void (await syncApps());
  }
  if (!isWebApp(id)) {
    const answer = isWindowsProgram(id)
      ? await call('wine.remove', id, keep, support)
      : await call('apps.remove', entryId(id) ?? flathubId(id), keep);
    await syncApps();
    return answer;
  }
  const answer = await call('web.remove', storeId(id));
  const rest = Object.entries(prefs.liveApps).filter(([other]) => other !== id);
  prefs.liveApps = Object.fromEntries(rest);
  setPref(
    'installed',
    prefs.installed.filter((other) => other !== id),
  );
  return answer;
}

export async function updateApps(onProgress) {
  await follow('update', onProgress, () => call('apps.update'));
  await syncApps();
}

/** Brings the newest version of one app. */
export async function updateApp(id, onProgress) {
  if (isWindowsProgram(id))
    return getWindowsProgram(windowsId(prefs.liveApps[id]?.from ?? ''), id, onProgress);
  const name = flathubId(id);
  if (uosBundle(id)) await follow(name, onProgress, () => call('store.bundle', uosBundle(id)));
  else await follow('update', onProgress, () => call('apps.update', name));
  await syncApps();
}

/* ---------- What the Store asks ---------- */

/** What an app of Flathub needs, with the parts that are not here yet: { download, disk, room, … }. */
export const planApp = (name) => call('store.plan', name);
/** The room for apps, in bytes, and whether the system runs from memory: { room, live }. */
export const freeRoom = () => call('store.free');
/** Version and size of each app on this computer, by the kind of app. */
export const sizesOfApps = () =>
  call('store.details', prefs.installed.filter(isWebApp).map(storeId));

/* ---------- Windows programs ---------- */

/** Whether Wine is there, its version, and in bytes what it downloads and takes. */
export const windowsSupport = () => call('wine.status');
export const getWindowsSupport = (onProgress) => follow(WINE, onProgress, () => call('wine.setup'));
export const removeWindowsSupport = () => call('apps.remove', WINE);

/** The files in the folder around a program: { folder, files, size }, or null. */
export const lookAround = (path) => call('wine.look', path);
/**
 * Opens an .exe or .msi, and with `whole` also brings its folder. Answers with the programs that
 * came of it, when it is done.
 */
export async function runInstaller(path, whole = false) {
  try {
    return await call('wine.run', path, whole);
  } finally {
    await syncApps();
  }
}
/** Everything about a program in the list of winget or of the Microsoft Store. */
export const showWindowsProgram = (name) => call('wine.show', name);
/** Installs a program from these lists without questions, or a new version over the old one. */
async function getWindowsProgram(name, into, onProgress) {
  let answer;
  await follow(name, onProgress, async () => (answer = await call('wine.get', name, into)));
  await syncApps();
  return answer;
}
/** Ends all that runs in the space of a program, or of an installer. */
export const stopProgram = (id) => call('wine.stop', id);
/** Hears about each step of an installer: { step, id }. */
export const onInstallerStep = (listener) =>
  onSystem('wine', (news) => news.step && listener(news));

/* ---------- Android ---------- */

/**
 * Whether Android is there and with Google Play, why it cannot be, what slows it down, and for
 * both kinds (`free` and `play`) what they download and take, in bytes.
 */
export const androidSupport = () => call('android.status');
export const getAndroid = (google, onProgress) =>
  follow('android', onProgress, () => call('android.setup', google));
/** Deletes Android with every app in it. */
export async function deleteAndroid() {
  await call('android.delete');
  // Another Android is another computer for Google.
  setPref('playRegistered', false);
  await syncApps();
}
export const stopAndroid = () => call('android.stop');

/** Fails with a reason when an .apk cannot run here. Otherwise answers with its size. */
export const lookIntoApk = (path) => call('android.look', path);
/** Installs an .apk, or F-Droid without a path. Answers with the new app, if it has a window. */
export async function installApk(path) {
  const app = await (path ? call('android.install', path) : call('android.fdroid'));
  await syncApps();
  return app ? fromAndroid(app) : null;
}
/** Opens the page of an app in Google Play. */
export const showInPlay = (id) => call('android.play', androidId(id));
/** The number under which Google knows the Android of this computer. */
export const googleNumber = () => call('android.number');
/** Hears when Android starts, runs and stops: { starting }, { runs }. */
export const onAndroid = (listener) => onSystem('android', listener);

/* ---------- News ---------- */

for (const source of ['apps', 'wine', 'android'])
  onSystem(source, ({ changed }) => changed && syncApps().catch(() => {}));

if (system) syncApps().catch((error) => console.error('The apps are not known:', error));
