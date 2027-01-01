/** What is here already: installed apps of all systems, their new versions, and favourites. */
import { esc, on } from '../core/dom.js';
import { prefs } from '../core/prefs.js';
import { system } from '../core/system.js';
import { appName } from '../data/apps.js';
import { findNews } from '../data/app-news.js';
import { arrived, arriving, forgetArrivals } from '../data/arrivals.js';
import { findApp, sources, wayOf } from '../data/catalog.js';
import { favourites } from '../data/favourites.js';
import { formatBytes } from '../data/home-files.js';
import { sizesOfApps, updateApp, updateApps } from '../data/real-apps.js';
import { entryId, flathubId, isWebApp, isWindowsProgram, storeId } from '../data/store-ids.js';
import { notify } from '../shell/notifications.js';
import { renderWindow } from '../shell/windows.js';
import { endProgress, fail, progress, showProgress } from './installer.js';
import { packageRows } from './packages.js';
import { getButton, installedAs, problem, row, waiting } from './store-parts.js';
import { segmented, toolGroup } from './ui.js';

const news = () => (system ? arriving('news', findNews) : {});
/** How many apps have a new version, or null while nobody knows. */
export const countNews = () => news().value?.apps.length || null;

/* ---------- Installed ---------- */

/** What the computer knows about an installed app: { version, size }. */
function factsOf(id, sizes) {
  if (isWindowsProgram(id)) return sizes?.windows[id];
  if (isWebApp(id)) return sizes?.web[storeId(id)];
  if (entryId(id)) return sizes?.packages?.apps[id];
  return sizes?.linux[flathubId(id)];
}

const nameOf = (id) =>
  `${sources[findApp(id).source]} ${wayOf(findApp(id)) === 'wine' ? 'program' : 'app'}`;

/** "Update", the ring while it is loaded, or nothing. */
const updateButton = (id) =>
  progress.has(id)
    ? getButton(id)
    : `<button class="get" ${on('store:update-one', id)} aria-label="Update ${esc(appName(id))}">Update</button>`;

export function renderInstalled(order) {
  const sizes = system ? arriving('sizes', sizesOfApps) : {};
  const fresh = new Set((arrived('news')?.apps ?? []).map(({ id }) => id));
  const ids = prefs.installed.filter(findApp);
  const others = packageRows(sizes.value?.packages?.others);
  if (!ids.length && !others.length)
    return '<p class="empty">Nothing is installed yet. Apps that you install from any store are listed here.</p>';
  const sizeOf = (id) => factsOf(id, sizes.value)?.size ?? 0;
  ids.sort((a, b) =>
    order === 'size' ? sizeOf(b) - sizeOf(a) : appName(a).localeCompare(appName(b)),
  );
  const total = ids.reduce((sum, id) => sum + sizeOf(id), 0);
  const words = `${ids.length} app${ids.length === 1 ? '' : 's'}${total ? ` · ${formatBytes(total)}, without the parts they share` : ''}`;
  const list = ids.map((id) => {
    const { version, size } = factsOf(id, sizes.value) ?? {};
    const note = [nameOf(id), version, size ? formatBytes(size) : sizes.loading ? '…' : '']
      .filter(Boolean)
      .join(' · ');
    const remove = toolGroup([
      { action: 'uninstall:ask', value: id, label: `Remove ${appName(id)}`, icon: 'trash' },
    ]);
    const end = `<span class="row-buttons">${fresh.has(id) ? updateButton(id) : ''}${getButton(id)}${remove}</span>`;
    return row(id, { note, end, hearted: false });
  });
  const orders = [
    ['name', 'Name'],
    ['size', 'Size'],
  ];
  return `<div class="store-line"><span>${words}</span>${segmented('store:order', orders, order)}</div><div class="app-list one">${list.join('')}</div>${others.join('')}`;
}

/* ---------- Updates ---------- */

export function renderUpdates() {
  if (!system)
    return '<p class="empty">On Universal OS, new versions of your apps are shown here.</p>';
  const { value, error, loading } = news();
  if (loading) return `<p class="soft">Checking the stores for new versions…</p>${waiting(3)}`;
  if (error) return problem(error, 'news');
  const { apps, parts, problem: missing } = value;
  const busy = progress.has('update');
  const more = parts.count
    ? `${parts.count} shared part${parts.count === 1 ? '' : 's'}, up to ${formatBytes(parts.download)}`
    : '';
  const again = `<button class="get" ${busy ? 'disabled' : on('store:again', 'news')}>Search Again</button>`;
  const all =
    apps.length || parts.count
      ? `<button class="get primary" ${busy ? 'disabled' : on('store:update')}>${busy ? `Updating… ${progress.get('update')}%` : 'Update All'}</button>`
      : '';
  const words = apps.length
    ? [`${apps.length} app${apps.length === 1 ? '' : 's'}`, more].filter(Boolean).join(' and ')
    : more || 'Everything is up to date';
  const list = apps.map(({ id, version, old, download }) => {
    const change = old && version && old !== version ? `${old} → ${version}` : version;
    const note = [change, download ? `up to ${formatBytes(download)}` : '']
      .filter(Boolean)
      .join(' · ');
    return row(id, { note: note || 'A new version', end: updateButton(id), hearted: false });
  });
  const unknown = missing ? `<p class="soft">Not all stores answered: ${esc(missing)}.</p>` : '';
  const others =
    '<p class="soft">Web apps are always up to date. Android apps receive their new versions from Google Play or F-Droid.</p>';
  return `<div class="store-line"><span>${words}</span><span class="row-buttons">${again}${all}</span></div>${unknown}<div class="app-list one">${list.join('')}</div>${others}`;
}

/** What was asked about installed apps is old after a change. */
export function forgetInstalled() {
  forgetArrivals('sizes');
  forgetArrivals('news');
  forgetArrivals('plan ');
}

export async function updateOne(id) {
  if (progress.has(id)) return;
  showProgress(id, 0);
  renderWindow('store');
  try {
    await updateApp(id, (value) => showProgress(id, value));
    notify(id, appName(id), 'The new version is installed.');
  } catch (error) {
    fail(id, `${esc(appName(id))} was not updated`, error);
  } finally {
    endProgress(id);
    forgetInstalled();
    renderWindow('store');
  }
}

/** Linux apps come together, because they share parts. The others follow one by one. */
export async function updateAll() {
  if (progress.has('update')) return;
  const { apps } = news().value ?? { apps: [] };
  let shown = -1;
  const show = (value) => {
    progress.set('update', value);
    if (value !== shown) renderWindow('store');
    shown = value;
  };
  show(0);
  try {
    await updateApps(show);
  } catch (error) {
    fail('store', 'Your apps were not updated', error);
  } finally {
    progress.delete('update');
  }
  for (const { id } of apps.filter(({ id }) => isWindowsProgram(id))) await updateOne(id);
  forgetInstalled();
  renderWindow('store');
}

/* ---------- Favourites ---------- */

export function renderFavourites() {
  const ids = favourites();
  if (!ids.length)
    return '<p class="empty">Choose the heart of an app, in any store, to keep it here. On a new computer, you can install all of them with one click.</p>';
  const missing = missingFavourites();
  const button = missing.length
    ? `<button class="get primary" ${on('store:get-all')}>${missing.length === 1 ? 'Get One App' : `Get ${missing.length} Apps`}</button>`
    : '';
  return `<div class="store-line"><span>${ids.length} app${ids.length === 1 ? '' : 's'}</span>${button}</div><div class="app-list">${ids.map((id) => row(id)).join('')}</div>`;
}

/** Favourites that "Get All" can install by itself. Android apps are installed in Google Play. */
export const missingFavourites = () =>
  favourites().filter((id) => {
    const app = findApp(id);
    return (
      app &&
      !installedAs(id) &&
      !progress.has(id) &&
      ['direct', 'web', 'wine'].includes(wayOf(app)) &&
      app.source !== 'apple'
    );
  });
