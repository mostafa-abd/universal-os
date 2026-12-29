/**
 * The search of stores/ inside the page, for Universal OS itself. The page has no network, so
 * the program next to the browser asks the stores. Only loaded there, see live-apps.js.
 */
import { call } from '../core/system.js';
import {
  findSeen,
  otherVersions,
  search,
  setFetch,
  shortName,
  webVersion,
} from '../../../stores/index.js';
import { details, shelf, shelves } from '../../../stores/shelves.js';
import { webApps, webId } from '../../../stores/web-apps.js';
import { storeId } from './store-ids.js';
import { uosPage } from './uos-store.js';

const OFFLINE = 'There is no internet connection';
let offline = false;

/** Answers like `fetch`, as far as stores/ uses it. */
export async function fetchThroughSystem(url, { redirect = 'follow', body } = {}) {
  try {
    const { status, text } = await call('web.fetch', String(url), { redirect, body });
    offline = false;
    if (!(status >= 200 && status <= 599)) throw new Error('The store did not respond');
    const empty = [204, 205, 304].includes(status);
    return new Response(empty ? null : text, { status });
  } catch (error) {
    if (error.message === OFFLINE) offline = true;
    throw error;
  }
}
setFetch(fetchThroughSystem);

const country = () => {
  try {
    return new Intl.Locale(navigator.language).region ?? 'us';
  } catch {
    return 'us';
  }
};

const wingetApp = ({ id, name }) => {
  const [maker] = id.split('.');
  const about = `By ${maker}`;
  return { id: `winget-${id}`, store: 'winget', way: 'wine', name, maker, about };
};

/** The Microsoft Store has only a part of all programs, so the list of winget is asked too. */
async function searchWindows(words) {
  const [store, winget] = await Promise.allSettled([
    search('microsoft', words, { country: country() }),
    call('wine.search', words),
  ]);
  if (store.status === 'rejected' && winget.status === 'rejected') throw store.reason;
  const known = store.value ?? [];
  const names = new Set(known.filter(({ way }) => way === 'wine').map(({ name }) => name));
  const more = (winget.value ?? []).filter(({ name }) => !names.has(name)).map(wingetApp);
  // What can run here comes before the packages that need Windows itself.
  return [
    ...known.filter(({ way }) => way === 'wine'),
    ...more,
    ...known.filter(({ way }) => way !== 'wine'),
  ];
}

export const searchStore = (store, words) =>
  store === 'microsoft' ? searchWindows(words) : search(store, words, { country: country() });

export { shelves };
export const storeShelf = (store, name, part) => shelf(store, name, { part, country: country() });
export const storeDetails = (id) => details(storeId(id), { country: country() });

/** Samples of the catalog that Flathub has under the same name, but for another system here. */
const linuxVersions = { tg: ['Telegram', 'linux-org.telegram.desktop'] };

/** The ordinary installer of a program, whose page in a store has only a package for Windows. */
async function wingetVersion({ name, maker }) {
  const found = await call('wine.search', shortName(name)).catch(() => null);
  const word = String(maker)
    .toLowerCase()
    .split(/[^a-z0-9]+/)[0];
  const same = (found ?? []).filter(
    (other) =>
      shortName(other.name) === shortName(name) &&
      word.length > 2 &&
      other.id.toLowerCase().startsWith(word),
  );
  return same.slice(0, 1).map(wingetApp);
}

/** `known` is what the shell has kept of an app that no list has shown since the start. */
export async function versionsOf(id, known) {
  offline = false;
  const seen = findSeen(storeId(id)) ?? (known?.store ? { ...known, id: storeId(id) } : null);
  const [name, linux] = linuxVersions[id] ?? [];
  const found = seen
    ? await otherVersions(seen)
    : name
      ? (await search('linux', name)).filter((app) => app.id === linux)
      : [];
  if (['windowsSpace', 'mac'].includes(seen?.way) && !found.some(({ way }) => way === 'wine'))
    found.push(...(await wingetVersion(seen)));
  // Stores that do not answer are left out, but without a network "none" would be wrong.
  if (!found.length && offline) throw new Error(OFFLINE);
  return found;
}

/** A version that needs hardly any room on the disk: the official website. */
export const smallVersionOf = (app) => webVersion(app)[0] ?? null;

/** Every official web app. When two names lead to the same site, the first one is enough. */
export const webCatalog = webApps
  .filter(([, , page], i) => webApps.findIndex((other) => other[2] === page) === i)
  .map(([name, , page]) => ({
    id: webId(name),
    store: 'web',
    way: 'web',
    name,
    page,
    about: `Official website · ${new URL(page).hostname.replace('www.', '')}`,
  }));

const pages = new Map(webApps.map(([name, , page]) => [webId(name), page]));

/** The web app that opens an address, or undefined. */
export const webAppAt = (page) => webCatalog.find((app) => app.page === page);

/** The address of a web app. Only addresses from our own list are ever opened. */
export const webPage = (id) => pages.get(storeId(id)) ?? uosPage(id);
