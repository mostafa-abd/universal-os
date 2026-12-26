/** What the list of apps shows. Nothing here touches the page. */
import { along, t } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { appArt } from '../art/app-art.js';
import { appName, firstName } from './apps.js';
import { findApp, sources, storeOf } from './catalog.js';
import { isAppHidden } from './hidden.js';
import { systemApps } from './system-apps.js';

export const builtIn = () =>
  Object.keys(systemApps).filter((id) => id !== 'apps' && !systemApps[id].hidden);

/** Every app that can be opened now, each one once, by name. */
export const allApps = () =>
  [...new Set([...builtIn(), ...prefs.installed])]
    .filter((id) => (systemApps[id] || findApp(id)) && !isAppHidden(id))
    .sort((a, b) => appName(a).localeCompare(appName(b)));

/** The names of an app, with the words that people from other systems know it by. */
export const wordsOf = (id) =>
  [...new Set([appName(id), t(appName(id)), firstName(id)]), systemApps[id]?.words ?? '']
    .join(' ')
    .toLowerCase();

export const kindOf = (id) => (systemApps[id] ? 'system' : findApp(id).source);

/** The kinds that have apps, so no part of the list is ever empty. */
export function kindsOf(ids) {
  const used = new Set(ids.map(kindOf));
  const kinds = Object.entries({ system: 'Built-in', ...sources }).filter(([id]) => used.has(id));
  return kinds.length > 1 ? [['all', 'All'], ...kinds] : [];
}

/** Apps with the word in their name come before those that only know it. */
export function search(ids, kind, query) {
  const found = ids.filter(
    (id) => (kind === 'all' || kindOf(id) === kind) && wordsOf(id).includes(query),
  );
  const isNamed = (id) => appName(id).toLowerCase().includes(query);
  return [...found.filter(isNamed), ...found.filter((id) => !isNamed(id))];
}

/** Where more apps come from. The store of another system is an app like any other once it is here. */
export const storesFor = (kind, query) =>
  Object.entries(storeOf)
    .filter(
      ([id, { name, real }]) =>
        !(real && prefs.installed.includes(real)) &&
        (kind === 'all' || kind === id) &&
        name.toLowerCase().includes(query),
    )
    .map(([id, { name }]) => ({
      id,
      name,
      glyph: appArt[`store-${id}`] ? `store-${id}` : 'store',
    }));

/**
 * The tile that an arrow key leads to, from the middle of each tile on the screen. -1 is the search
 * field above them.
 */
export function step(places, from, key) {
  if (!places.length) return -1;
  if (from < 0) return key === 'ArrowDown' ? 0 : -1;
  const next = along(key);
  if (next) return Math.max(0, Math.min(from + next, places.length - 1));
  if (key === 'Home') return 0;
  if (key === 'End') return places.length - 1;
  const way = key === 'ArrowDown' ? 1 : -1;
  const { x, y } = places[from];
  const ahead = places
    .map((place, i) => ({ i, far: (place.y - y) * way, side: Math.abs(place.x - x) }))
    // Tiles of one row can differ by a point or two.
    .filter(({ far }) => far > 8)
    .sort((a, b) => (Math.abs(a.far - b.far) > 8 ? a.far - b.far : a.side - b.side));
  return ahead[0]?.i ?? (way < 0 ? -1 : from);
}
