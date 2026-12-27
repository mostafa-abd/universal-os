/** The first page of the Store, the front of each store, and lists of one kind of apps. */
import { esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { system } from '../core/system.js';
import { appName, iconFor } from '../data/apps.js';
import { arriving } from '../data/arrivals.js';
import { catalog, storeOf } from '../data/catalog.js';
import { accept, realStores, storeShelf } from '../data/live-apps.js';
import { testOf } from '../data/tested.js';
import { uosApps, uosEntry, uosFeatured, uosKinds, uosOfKind } from '../data/uos-store.js';
import { appleServices, webApps, webId } from '../../../stores/web-apps.js';
import { windowsApps } from '../../../stores/windows-apps.js';
import { androidRows } from './android-apps.js';
import {
  chips,
  getButton,
  problem,
  readable,
  rows,
  section,
  storeIcon,
  waiting,
} from './store-parts.js';
import { supportRow } from './windows-programs.js';

/** How many apps a section shows before "See All". */
const FEW = 6;
export const PUBLISH = 'https://github.com/mostafa-abd/universal-os/blob/main/docs/uos-store.md';

/** What each store is, in one or two sentences that hide nothing. */
const about = {
  uos: 'Recommended apps, and our own. They come from Flathub, from the web or as a file whose checksum is known.',
  linux: 'All of Flathub, the store for Linux. These apps run directly on this system.',
  android:
    'Google’s own store, in an Android inside Universal OS. You sign in with your Google account.',
  windows:
    'Programs with an ordinary installer run through Wine, and come directly from their developers. Signing in with a Microsoft account works only in Windows itself, so apps you bought there cannot be loaded here.',
  apple:
    'Apps for iPhone and Mac run only on Apple devices. “Get” searches for the same app for Linux, Windows, Android or the web.',
  web: 'Websites in a window of their own, with their own icon. They need very little space.',
};
export const storeAbout = (id) => about[id];

/** The lists of the stores: { linux: { front, kinds } }. They come with the search. */
let shelves = {};
realStores?.then((stores) => (shelves = stores.shelves));

/** Web apps from the uos Store and from our own list of official websites, by name. */
let webShelf = null;
function allWebApps() {
  webShelf ??= webApps
    .filter(([, , page], i) => webApps.findIndex((other) => other[2] === page) === i)
    .map(([name, , page]) => ({
      id: webId(name),
      store: 'web',
      way: 'web',
      name,
      page,
      about: `Official website · ${new URL(page).hostname.replace('www.', '')}`,
    }))
    .flatMap(accept)
    .map(({ id }) => id);
  const chosen = uosApps().filter((id) => uosEntry(id).from.type === 'web');
  return [...new Set([...chosen, ...webShelf])].sort((a, b) =>
    appName(a).localeCompare(appName(b)),
  );
}

/** Known Windows programs. Those that worked in the tests come first, and bad ones are left out. */
let windowsShelf = null;
function goodWindowsApps() {
  windowsShelf ??= windowsApps
    .map(([id, name, maker, words]) => ({
      id: `winget-${id}`,
      store: 'winget',
      way: 'wine',
      name,
      maker,
      about: words,
    }))
    .flatMap(accept)
    .map(({ id }) => id);
  return windowsShelf
    .filter((id) => testOf(id)?.works !== false)
    .sort((a, b) => Number(Boolean(testOf(b))) - Number(Boolean(testOf(a))));
}

/** Lists that need no network, by "store name". */
const own = {
  'windows tested': ['Known programs', goodWindowsApps],
  // The list of web apps knows them, and is read when it is needed first.
  'apple services': ['Services of Apple', () => (allWebApps(), appleServices)],
  'uos all': ['All apps', uosApps],
  ...Object.fromEntries(
    Object.entries(uosKinds).map(([kind, name]) => [`uos ${kind}`, [name, () => uosOfKind(kind)]]),
  ),
};

const catalogOf = (store) => shelves[storeOf[store].search] ?? { front: {}, kinds: {} };
export const listName = (list) => {
  const [store, name] = list.split(' ');
  const { front, kinds } = own[list] ? {} : catalogOf(store);
  return own[list]?.[0] ?? front[name]?.[0] ?? kinds[name]?.[0] ?? storeOf[store].name;
};

const keyOf = (store, name, part) => `shelf ${store} ${name} ${part}`;
const load = (store, name, part = 1) =>
  arriving(keyOf(store, name, part), () => storeShelf(storeOf[store].search, name, part));

/** A few apps of a list that comes from the network. */
function liveSection(store, name, title) {
  const { value, error, loading } = load(store, name);
  const content = loading
    ? waiting(4)
    : error
      ? problem(error, `shelf ${store}`)
      : rows(value.apps.slice(0, FEW).map(({ id }) => id));
  return section(title, content, value?.apps.length > FEW || value?.more ? `${store} ${name}` : '');
}

const ownSection = (list, title = own[list][0]) => {
  const ids = own[list][1]();
  return section(title, ids.length ? rows(ids.slice(0, FEW)) : '', ids.length > FEW ? list : '');
};

/** All apps of a list, one part after the other. */
export function renderList(list, parts) {
  if (own[list]) return rows(own[list][1]());
  const [store, name] = list.split(' ');
  const { kinds } = catalogOf(store);
  const all = [];
  let end = '';
  for (let part = 1; part <= parts; part++) {
    const { value, error, loading } = load(store, name, part);
    if (value) all.push(...value.apps.map(({ id }) => id));
    if (loading) end = waiting(6);
    if (error) end = problem(error, keyOf(store, name, part));
    if (value?.more && part === parts)
      end = `<button class="get show-more" ${on('store:show-more')}>Show More</button>`;
  }
  const buttons = kinds[name] ? chips(store, namesOf(kinds), name) : '';
  return `${buttons}${rows([...new Set(all)])}${end}`;
}
const namesOf = (kinds) => Object.entries(kinds).map(([id, [name]]) => [id, name]);

/* ---------- The front of each store ---------- */

function uosFront() {
  const kinds = Object.entries(uosKinds).filter(([kind]) => uosOfKind(kind).length);
  const publish = `<div class="publish"><div><b>Publish your app here</b><span>Send one small file on GitHub. No account with us and no fee are required.</span></div><button class="get" ${on('store:site', PUBLISH)}>How It Works</button></div>`;
  return `${chips('uos', kinds)}${kinds.map(([kind]) => ownSection(`uos ${kind}`)).join('')}${publish}`;
}

/** In the preview, the stores show samples. */
const samples = (store) =>
  section(
    'Samples',
    rows(
      catalog
        .filter(({ id, source }) => source === store && storeOf[store].real !== id)
        .map(({ id }) => id),
    ),
  );

export function renderFront(store) {
  if (store === 'uos') return uosFront();
  if (store === 'web') return rows(allWebApps());
  const first = {
    windows: `${system ? `<div class="app-list one">${supportRow()}</div>` : ''}${ownSection('windows tested')}`,
    android: system ? `<div class="app-list one">${androidRows()}</div>` : '',
    apple: ownSection('apple services'),
  }[store];
  if (!system) return `${first ?? ''}${samples(store)}`;
  const { front, kinds } = catalogOf(store);
  const lists = Object.entries(front).map(([name, [title]]) => liveSection(store, name, title));
  return `${first ?? ''}${chips(store, namesOf(kinds))}${lists.join('')}`;
}

/** The web apps whose name has these words. */
export const findWebApps = (words) =>
  allWebApps().filter((id) => appName(id).toLowerCase().includes(words.toLowerCase()));

/* ---------- Discover ---------- */

/** Another app of the uos Store each day. */
function ofTheDay() {
  const list = uosFeatured();
  return list[Math.floor(Date.now() / 864e5) % list.length];
}

export function renderDiscover() {
  const today = ofTheDay();
  const { summary, description } = uosEntry(today) ?? {};
  const hero = today
    ? `<article class="hero"><button class="hero-link" ${on('store:app', today)}><small>App of the day</small><h2>${esc(appName(today))}</h2><p ${readable([`${summary}.`, ...(description ?? []).slice(0, 1)].map(t).join(' '))}</p></button>${iconFor(today)}${getButton(today)}</article>`
    : '';
  const stores = `<div class="store-tiles">${Object.entries(storeOf)
    .map(
      ([id, { name }]) =>
        `<button ${on('store:section', id)}>${storeIcon(id)}<b>${name}</b></button>`,
    )
    .join('')}</div>`;
  const first = uosFeatured().filter((id) => id !== today);
  const popular = system ? liveSection('linux', 'popular', 'Popular for Linux') : '';
  const kinds = ['office', 'social', 'media', 'games'].map((kind) => ownSection(`uos ${kind}`));
  return `${hero}${stores}${section('Recommended to begin with', rows(first), 'uos all')}${popular}${kinds.join('')}`;
}
