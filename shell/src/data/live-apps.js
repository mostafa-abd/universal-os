import { prefs, setPref } from '../core/prefs.js';
import { system } from '../core/system.js';
import { shellId } from './store-ids.js';

/**
 * Apps found in the real catalogs of other stores. The desktop app searches them through the
 * window around the page (`host`), and Universal OS inside the page. In a browser the Store shows
 * its samples.
 */
const found = new Map();

/** Stand-ins that have no entry in any store: Wine and Android, and windows of unknown programs. */
export const WINE = 'wine';
export const WINDOWS_WINDOW = 'wine-window';
export const ANDROID = 'waydroid';
export const ANDROID_WINDOW = 'waydroid-window';

/** The search and the list of web apps, on Universal OS only. */
export const realStores = system && import('./real-stores.js');

export const canSearch = () => Boolean(system ?? globalThis.host?.searchStore);

const looks = {
  linux: { source: 'linux', glyph: 'apps', color: '#5b6472' },
  microsoft: { source: 'windows', glyph: 'apps', color: '#1b7bd0' },
  apple: { source: 'apple', glyph: 'apps', color: '#7a8290' },
  android: { source: 'android', glyph: 'apps', color: '#2f9e62' },
  web: { source: 'web', glyph: 'browser', color: '#3a7bd5' },
  winget: { source: 'windows', glyph: 'apps', color: '#1b7bd0' },
};

/** Text from outside is never trusted as markup, even though the search cleans it already. */
const text = (value) => String(value ?? '').replace(/[<>"`]/g, '');

/** Takes an app from a store. A sample and the real app have the same name in the shell. */
export function accept(item) {
  const look = looks[item.store];
  if (!look || !/^[a-z]+-[A-Za-z0-9._+-]+$/.test(item.id)) return [];
  const app = {
    ...look,
    id: shellId(item.id),
    store: item.store,
    way: item.way,
    name: text(item.name),
    maker: text(item.maker),
    about: [text(item.about) || text(item.maker), text(item.price)].filter(Boolean).join(' · '),
    image: /^https:\/\/[^\s"'<>]+$/.test(item.image) ? item.image : null,
    // Only for the web apps of our own list. The windows of an app are known by it.
    ...(item.store === 'web' && { page: item.page }),
    memory: { windowsSpace: 8, container: 4 }[item.way] ?? 2,
    limits: item.warning ? text(item.warning) : undefined,
    best: item.best ?? null,
    similar: Boolean(item.similar),
    // What Flathub knows: whether the maker stands behind it, and how many get it in a month.
    ...(item.store === 'linux' && {
      verified: item.verified === undefined ? undefined : Boolean(item.verified),
      installs: Number(item.installs) || 0,
    }),
    live: true,
  };
  found.set(app.id, app);
  return [app];
}

export const searchStore = async (store, words) =>
  (system
    ? await (await realStores).searchStore(store, words)
    : await globalThis.host.searchStore(store, words)
  ).flatMap(accept);

export const otherVersions = async (id) =>
  (system
    ? await (await realStores).versionsOf(id, findLiveApp(id))
    : await globalThis.host.otherVersions(id)
  ).flatMap(accept);

/** A version of an app that needs hardly any room, or null. */
export async function smallVersion(id) {
  const app = findLiveApp(id);
  const small = app?.maker ? (await realStores).smallVersionOf(app) : null;
  return small ? accept(small)[0] : null;
}

/** Programs of the Microsoft Store and of winget share the way they are installed. */
export const windowsItem = (id) => `${/^XP[A-Z0-9]+$/.test(id) ? 'microsoft' : 'winget'}-${id}`;

/** One part of a list in a store: { apps, more }. Only on Universal OS. */
export async function storeShelf(store, name, part) {
  const { apps, more } = await (await realStores).storeShelf(store, name, part);
  return { apps: apps.flatMap(accept), more };
}

/** What the store tells about one app, or null. Its `app` is the app with fresh words. */
export async function storeDetails(id) {
  const page = await (await realStores).storeDetails(id);
  if (page?.app) accept(page.app);
  return page;
}

export const fileUrl = (path) => `file://${path.split('/').map(encodeURIComponent).join('/')}`;

/** An app that is installed on this computer, with the name and icon it brought along. */
export const fromComputer = ({ id, entry, name, about, icon, window, windows }) => ({
  ...looks.linux,
  id: entry ?? shellId(`linux-${id}`),
  store: 'linux',
  name: text(name),
  about: text(about),
  image: icon ? fileUrl(icon) : null,
  window: window ?? null,
  // The names of its windows, when it has more than one.
  ...(windows && { windows }),
  memory: 2,
  live: true,
});

/** A Windows program that has a space on this computer. `from` is its place in a list, if any. */
export const fromWindows = ({ id, name, icon, window, with: others, from }) => ({
  ...looks.microsoft,
  id,
  store: 'microsoft',
  way: 'wine',
  name: text(name),
  about: 'Windows program in a space of its own',
  image: icon ? fileUrl(icon) : null,
  window: window ?? null,
  // Other programs of the same installer. They share the space, so they also leave together.
  with: (others ?? []).map(text),
  from: from ? windowsItem(from) : null,
  limits: 'Wine does not run every program',
  memory: 2,
  live: true,
});

/** An app inside the Android of this computer. Its name and icon come from the app itself. */
export const fromAndroid = ({ package: name, name: label, icon }) => ({
  ...looks.android,
  id: shellId(`android-${name}`),
  store: 'android',
  way: 'container',
  name: text(label),
  about: 'Android app',
  image: icon ? fileUrl(icon) : null,
  window: `waydroid.${name}`,
  memory: 4,
  live: true,
});

if (system) {
  const standIn = { ...looks.microsoft, about: '', memory: 2, live: true };
  found.set(WINE, { ...standIn, id: WINE, name: 'Windows support' });
  found.set(WINDOWS_WINDOW, { ...standIn, id: WINDOWS_WINDOW, name: 'Windows program' });
  const android = { ...standIn, ...looks.android };
  found.set(ANDROID, { ...android, id: ANDROID, name: 'Android apps' });
  found.set(ANDROID_WINDOW, { ...android, id: ANDROID_WINDOW, name: 'Android' });
}

export const findLiveApp = (id) => prefs.liveApps[id] ?? found.get(id) ?? prefs.favourites?.[id];

/** Keeps what an installed app needs, so it is still there after a restart. */
export function keepLiveApp(id) {
  const app = found.get(id);
  if (app) setPref('liveApps', { ...prefs.liveApps, [id]: app });
}
