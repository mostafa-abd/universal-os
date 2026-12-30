/** One Store with a place for each system. The pages are in the files store-….js next to this one. */
import { symbol } from '../art/icons.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc } from '../core/dom.js';
import { onPrefChange } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { appName } from '../data/apps.js';
import { forgetArrivals, listenForArrivals } from '../data/arrivals.js';
import { canStart, catalog, findApp, storeOf } from '../data/catalog.js';
import { computerKnown } from '../data/computer.js';
import { toggleFavourite } from '../data/favourites.js';
import { canSearch, realStores, searchStore } from '../data/live-apps.js';
import { windowsId } from '../data/store-ids.js';
import { appOf, systemApps } from '../data/system-apps.js';
import { refreshUos, searchUosFrom } from '../data/uos-store.js';
import { onWindowsChange, openWindow, renderWindow } from '../shell/windows.js';
import { readAndroid } from './android-apps.js';
import { initGooglePlay } from './google-play.js';
import { fail, installReally } from './installer.js';
import { devicesPage } from './store-devices.js';
import {
  findWebApps,
  listName,
  renderDiscover,
  renderFront,
  renderList,
  storeAbout,
} from './store-fronts.js';
import { initStoreRoom } from './store-room.js';
import {
  countNews,
  forgetInstalled,
  missingFavourites,
  renderFavourites,
  renderInstalled,
  renderUpdates,
  updateAll,
  updateOne,
} from './store-lists.js';
import { renderPage, showAll, showLess } from './store-page.js';
import { HEART_ICON, problem, row, rows, section, storeIcon, waiting } from './store-parts.js';
import { navGroup, sidebarNav, toolGroup } from './ui.js';
import { initWindowsStore } from './windows-store.js';
import { readSupport } from './windows-programs.js';

/** Where the window is: a place in the sidebar, and in it a list or the page of an app. */
const START = { section: 'discover', list: '', app: '', query: '', parts: 1 };
let state = { ...START };
let history = [];
let order = 'name';
/** Whoever goes to and fro between windows does not ask for the newest apps each time. */
const LOOK_AGAIN = 10 * 60_000;
/** Results from the real catalogs, by section: `null` while it searches, an error or a list. */
const live = { query: '', lists: {} };
let timer;

const isStore = (section) => Object.hasOwn(storeOf, section);
const draw = () => renderWindow('store');

function go(next) {
  history = [...history.slice(-30), state];
  state = { ...state, app: '', list: '', parts: 1, ...next };
  showLess();
  draw();
}

function back() {
  state = history.pop() ?? { ...START };
  showLess();
  if (state.query !== live.query) searchLive();
  draw();
}

/* ---------- Search ---------- */

/** Asks the real stores a moment after the last key. Each answer shows as soon as it is there. */
function searchLive() {
  clearTimeout(timer);
  const query = state.query.trim();
  const sections = Object.keys(storeOf).filter(
    (id) => storeOf[id].search && (!isStore(state.section) || id === state.section),
  );
  Object.assign(live, { query, lists: {} });
  if (!canSearch() || query.length < 2) return;
  sections.forEach((id) => (live.lists[id] = null));
  timer = setTimeout(() => {
    for (const id of sections) {
      searchStore(storeOf[id].search, query)
        .catch(({ message }) => new Error(message))
        .then((list) => {
          if (live.query !== query || !(id in live.lists)) return;
          live.lists[id] = list;
          draw();
        });
    }
  }, 450);
}

/** Apps of the uos Store and web apps are here at once. The other stores answer one by one. */
function results() {
  const query = state.query.trim();
  const { section: place } = state;
  const wants = (id) => !isStore(place) || place === id;
  const shown = new Set();
  const once = (ids) => ids.filter((id) => !shown.has(id) && shown.add(id));
  const own = searchUosFrom(isStore(place) ? place : '', query).slice(0, 8);
  once(own.map(({ id }) => id));
  // Samples have real names on Universal OS, so there only the ones that cannot run are left.
  const samples = catalog
    .filter(
      ({ name, source, unsupported }) =>
        wants(source) &&
        name.toLowerCase().includes(query.toLowerCase()) &&
        (!system || unsupported),
    )
    .map(({ id }) => id);
  const parts = [
    section(
      storeOf.uos.name,
      own.length
        ? `<div class="app-list">${own.map(({ id, why }) => row(id, { note: why })).join('')}</div>`
        : '',
    ),
    ...Object.entries(live.lists).map(([id, list]) =>
      section(
        storeOf[id].name,
        list === null
          ? waiting(2)
          : list instanceof Error
            ? problem(list, 'search')
            : list.length
              ? rows(once(list.map((app) => app.id)))
              : '<p class="soft">No app with this name was found</p>',
      ),
    ),
    section(storeOf.web.name, wants('web') ? someRows(once(findWebApps(query)).slice(0, 12)) : ''),
    section(system ? 'Cannot run here' : 'Samples', someRows(once(samples))),
  ];
  return parts.join('') || '<p class="empty">No app with this name was found</p>';
}
const someRows = (ids) => (ids.length ? rows(ids) : '');

/* ---------- The window ---------- */

/** The top of a store: its icon, what it is, and a search of its own. */
function storeHead() {
  const { section: id, query } = state;
  const { name } = storeOf[id];
  const field = `<label class="search-field">${symbol('search', 2)}<input spellcheck="false" data-store-search="${id}" placeholder="Search ${name}" aria-label="Search ${name}" value="${esc(query)}"></label>`;
  return `<header class="store-head">${storeIcon(id)}<div><h2>${name}</h2><p>${storeAbout(id)}</p>${field}</div></header>`;
}

function body() {
  const { app, list, query, section: place, parts } = state;
  if (app) return renderPage(app);
  if (list) return renderList(list, parts);
  const head = isStore(place) ? storeHead() : '';
  if (query.trim().length > 1) return head + results();
  if (isStore(place)) return head + renderFront(place);
  return {
    discover: renderDiscover,
    installed: () => renderInstalled(order),
    updates: renderUpdates,
    favourites: renderFavourites,
    devices: devicesPage,
  }[place]();
}

const titles = {
  discover: 'Discover',
  installed: 'Installed',
  updates: 'Updates',
  favourites: 'Favorites',
  devices: 'Your Devices',
};

function render() {
  const { section: place, app, list, query } = state;
  const item = (id, icon, count) => ({
    action: 'store:section',
    value: id,
    name: titles[id] ?? storeOf[id].name,
    icon,
    count,
    selected: id === place && (!query || isStore(id)),
  });
  const title = app
    ? appName(app)
    : list
      ? listName(list)
      : query && !isStore(place)
        ? 'Results'
        : (titles[place] ?? storeOf[place].name);
  return {
    title: esc(title),
    page: `${place} ${app} ${list}`,
    className: 'store',
    leading: history.length
      ? toolGroup([{ action: 'store:back', label: 'Back', icon: 'back', way: 'back' }])
      : '',
    sidebar: `<label class="search-field">${symbol('search', 2)}<input id="store-search" spellcheck="false" placeholder="Search all stores" aria-label="Search all stores" value="${isStore(place) ? '' : esc(query)}"></label>${sidebarNav(
      navGroup('', [
        item('discover', symbol('star')),
        item('installed', symbol('archive')),
        item('updates', symbol('reload'), countNews()),
        item('favourites', HEART_ICON),
        ...(system ? [] : [item('devices', symbol('laptop'))]),
      ]) +
        navGroup(
          'Stores',
          Object.keys(storeOf).map((id) => item(id, storeIcon(id))),
        ),
    )}`,
    body: body(),
  };
}

/** What a store needs to know about this computer when it is opened. */
function look(id) {
  if (id === 'windows') readSupport();
  if (id === 'android') readAndroid();
}

function openPlace(id) {
  if (state.section !== id || state.app || state.list || state.query)
    go({ section: id, query: '' });
  searchLive();
  if (system) look(id);
}

function again(what) {
  if (what === 'search') searchLive();
  else forgetArrivals(what, { failed: what !== 'news' });
  draw();
}

/**
 * One after the other, because they share parts and the line of this computer. This takes a while,
 * so a dialog that is open when the next one begins stays. Windows programs can ask something
 * first, and are the last ones.
 */
async function getFavourites() {
  const ids = missingFavourites();
  if (!system) return ids.forEach((id) => runAction('install', id));
  const isProgram = (id) => windowsId(id) && canStart(findApp(id));
  for (const id of ids.filter((id) => !isProgram(id))) await installReally(id);
  // Somebody can have installed one of them while the others were downloaded.
  const programs = missingFavourites().filter((id) => ids.includes(id) && isProgram(id));
  if (programs.length) await runAction('windows:program', programs.join(' '));
}

function openSite(url) {
  if (!/^https:\/\//.test(url)) return;
  if (!system) return void globalThis.open(url, '_blank', 'noopener');
  call('web.open', url, false).catch((error) => fail('store', 'The page did not open', error));
}

export const store = {
  render,
  init() {
    initStoreRoom();
    initWindowsStore();
    initGooglePlay();
    // Many answers can come at once, and one drawing is enough for them.
    let waits = false;
    listenForArrivals(() => {
      if (waits) return;
      waits = true;
      setTimeout(() => ((waits = false), draw()), 60);
    });
    realStores?.then(draw);
    computerKnown.then(() => system && draw());
    onPrefChange((key) => {
      if (key === 'installed') forgetInstalled();
    });
    let looked = -Infinity;
    const lookForNew = async () => {
      if (performance.now() - looked < LOOK_AGAIN) return;
      looked = performance.now();
      if (await refreshUos(true).catch(() => false)) draw();
    };
    if (system) {
      // What an earlier start has loaded comes first, and then the newest.
      refreshUos(false)
        .then(draw)
        .then(lookForNew)
        .catch(() => {});
      // Without a network at the start, the newest apps come as soon as somebody looks for them.
      onWindowsChange((id) => id && appOf(id) === 'store' && lookForNew());
    }
    registerActions({
      'store:update': updateAll,
      'store:update-one': updateOne,
      'store:section': openPlace,
      'store:open': (id) => {
        runAction('layer:close', '');
        // The icon of Google Play is the way to it, and later it is Google Play itself.
        if (system && id === 'android') return runAction('play:start', '');
        openWindow('store');
        openPlace(id);
      },
      'store:find': (id) => {
        runAction('layer:close', '');
        openWindow('store');
        go({ section: 'discover', query: '', app: id });
      },
      'store:app': (id) => (findApp(id) || systemApps[id]) && go({ app: id }),
      'store:list': (list) => go({ list }),
      'store:show-more': () => {
        state = { ...state, parts: state.parts + 1 };
        draw();
      },
      'store:back': back,
      'store:heart': (id) => {
        toggleFavourite(id);
        draw();
      },
      'store:more': () => {
        showAll();
        draw();
      },
      'store:order': (id) => {
        order = id;
        draw();
      },
      'store:again': again,
      'store:get-all': getFavourites,
      'store:site': openSite,
    });
    document.addEventListener('input', ({ target }) => {
      const own = target.dataset.storeSearch;
      if (target.id !== 'store-search' && !own) return;
      const caret = target.selectionStart;
      // The field in the sidebar searches every store. The first letter opens a page of its own.
      const next = { section: own ?? 'discover', query: target.value, app: '', list: '', parts: 1 };
      if (!state.query && !own) history.push(state);
      state = { ...state, ...next };
      searchLive();
      draw();
      const input = $(own ? `[data-store-search="${own}"]` : '#store-search');
      input.focus();
      input.setSelectionRange(caret, caret);
    });
  },
};
