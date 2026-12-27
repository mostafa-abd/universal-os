/** The pieces that every page of the Store is made of. */
import { symbol } from '../art/icons.js';
import { esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { system } from '../core/system.js';
import { appName, iconFor } from '../data/apps.js';
import { canStart, findApp, rate, storeOf, versionName, wayOf, ways } from '../data/catalog.js';
import { isFavourite } from '../data/favourites.js';
import { systemApps } from '../data/system-apps.js';
import { uosEntry } from '../data/uos-store.js';
import { needsSetup, progress } from './installer.js';
import { leaving } from './removal.js';

const HEART =
  'M12 20.300s-7.600-4.500-9-9.300C2 7.300 4.300 4.600 7.200 4.600c2 0 3.700 1.100 4.800 3 1.100-1.900 2.800-3 4.800-3 2.900 0 5.200 2.700 4.200 6.400-1.400 4.800-9 9.300-9 9.300z';

export const storeIcon = (id) => iconFor(storeOf[id].real);

/** The heart of an app. It is full when the app is in the favourites. */
export function heart(id) {
  const has = isFavourite(id);
  const label = has ? 'Remove from Favorites' : 'Add to Favorites';
  return `<button class="heart" ${on('store:heart', id)} aria-pressed="${has}" aria-label="${label}" title="${label}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART}"/></svg></button>`;
}

export const HEART_ICON = `<svg class="symbol" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linejoin="round"><path d="${HEART}"/></svg>`;

/** The app on this computer that came from this place in a store, or null. */
export const installedAs = (id) =>
  prefs.installed.includes(id)
    ? id
    : (prefs.installed.find((other) => prefs.liveApps[other]?.from === findApp(id)?.id) ?? null);

const ring = (id) =>
  `<span class="progress-ring" data-progress="${esc(id)}" style="--done:${progress.get(id)}%" role="progressbar" aria-label="Installing"></span>`;

/** The one button of an app: Get, Open, a ring while it is loaded, or why there is none. */
export function getButton(id) {
  if (systemApps[id]) return `<button class="get" ${on('launch', id)}>Open</button>`;
  const app = findApp(id);
  if (progress.has(id)) return ring(id);
  if (leaving.has(id)) return '<button class="get" disabled>Removing…</button>';
  const here = installedAs(id);
  const name = esc(app.name);
  if (here)
    return `<button class="get" ${on(system ? 'app:open' : 'launch', here)} aria-label="Open ${name}">Open</button>`;
  if (rate(app).level !== 'no' || (system && !app.unsupported)) {
    const label = !system && needsSetup(app) ? ways[wayOf(app)].setup.button : 'Get';
    const isPlain = system ? canStart(app) : !app.live || wayOf(app) === 'direct';
    return `<button class="get" ${on(isPlain ? 'install' : 'install:choose', id)} aria-label="${label} ${name}">${label}</button>`;
  }
  if (!app.alternative) return '<button class="get" disabled>Unavailable</button>';
  return `<button class="get" ${on('store:app', app.alternative)}>See ${esc(findApp(app.alternative).name)}</button>`;
}

/** Apps of Apple and modern packages for Windows say first which version runs here. */
export function status(app) {
  if (app.source === 'apple' || (system && !canStart(app))) {
    if (app.best && canStart({ id: '', way: app.best }))
      return { level: 'ok', label: `Has a ${versionName(app.best)}`, reason: '' };
    if (app.unsupported) return rate(app);
    if (app.live)
      return {
        level: '',
        label: app.source === 'windows' ? 'Only for Windows itself' : '',
        reason: '',
      };
  }
  return rate(app);
}

export const rating = ({ level, label, reason }) =>
  label || reason
    ? `<small class="rating ${level}">${[label, reason].filter(Boolean).map(esc).join(' · ')}</small>`
    : '';

/** One line of a list. The picture and the words lead to the page of the app. */
export function row(id, { note = '', end = '', hearted = true } = {}) {
  const app = findApp(id);
  const own = systemApps[id];
  if (!app && !own) return '';
  const entry = uosEntry(id);
  const about = entry?.summary ?? app?.about ?? '';
  const words = note
    ? `<small class="rating">${esc(note)}</small>`
    : own
      ? '<small class="rating">A part of Universal OS</small>'
      : rating(status(app));
  return `<article class="app-row"><button class="app-link" ${on('store:app', id)}>${iconFor(id)}<span><b>${esc(appName(id))}</b><i ${readable(about)}</i>${words}</span></button>${own || !hearted ? '' : heart(id)}${end || getButton(id)}</article>`;
}

/** What a store says about an app stays readable when nobody has translated it: English from left to right. */
export function readable(text) {
  const said = t(text);
  return `dir="${/[\u0600-\u06ff]/.test(said) ? 'rtl' : 'auto'}">${esc(said)}`;
}

export const rows = (ids, options) =>
  `<div class="app-list">${ids.map((id) => row(id, options)).join('')}</div>`;

/** Grey places for a list that is on its way. */
export const waiting = (count = 6) =>
  `<div class="app-list" aria-busy="true" aria-label="Loading">${'<div class="app-row empty-row"><i></i><span></span></div>'.repeat(count)}</div>`;

export const problem = (error, again) =>
  `<div class="store-problem">${symbol('web', 1.5)}<p><b>${esc(error.message)}</b><br>Installed apps work without it.</p><button class="get" ${on('store:again', again)}>Try Again</button></div>`;

/** A title over a list, with a way to all of it. */
export const section = (title, content, all = '') =>
  content
    ? `<section class="shelf"><header><h3>${esc(title)}</h3>${all ? `<button class="see-all" ${on('store:list', all)}>See All</button>` : ''}</header>${content}</section>`
    : '';

/** The categories of a store, as a row of small buttons. */
export const chips = (store, kinds, chosen) =>
  `<div class="chips" role="group" aria-label="Categories">${kinds
    .map(
      ([id, name]) =>
        `<button ${on('store:list', `${store} ${id}`)} aria-pressed="${id === chosen}">${esc(name)}</button>`,
    )
    .join('')}</div>`;
