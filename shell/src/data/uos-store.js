/**
 * The catalogue of the uos Store. It is a part of this page, so it is there at once and without a
 * network. On Universal OS the newest one comes from the main branch of the repository, see
 * system/src/store.rs and docs/uos-store.md.
 */
import first from '../../../stores/uos/index.json' with { type: 'json' };
import schema from '../../../stores/uos/schema.json' with { type: 'json' };
import { problemsIn } from '../../../stores/uos/check.js';
import { call } from '../core/system.js';
import { accept } from './live-apps.js';
import { shellId } from './store-ids.js';
import { systemApps } from './system-apps.js';
import { setTests } from './tested.js';

export const uosKinds = {
  office: 'Office',
  graphics: 'Graphics',
  media: 'Music & Video',
  internet: 'Internet',
  social: 'Social',
  games: 'Games',
  education: 'Education',
  development: 'Development',
  utilities: 'Utilities',
};

const FLATHUB_ICONS = 'https://dl.flathub.org/repo/appstream/x86_64/icons/128x128';

/** What each entry is called in the shell, and what the Store shows of it. */
function read(entry) {
  const { id, name, summary, developer: maker, from, icon, memory, limits } = entry;
  if (from.type === 'builtin') {
    // Another version of the system may not have this part.
    return systemApps[from.app] && !systemApps[from.app].hidden ? [from.app] : [];
  }
  const item = {
    web: () => ({ id: `web-${id}`, store: 'web', way: 'web', image: icon, page: from.url }),
    flathub: () => ({ id: `linux-${from.app}`, image: `${FLATHUB_ICONS}/${from.app}.png` }),
    bundle: () => ({ id: `linux-${from.app}`, image: icon }),
  }[from.type]();
  const [app] = accept({ store: 'linux', way: 'direct', ...item, name, maker, about: summary });
  if (!app) return [];
  // A line in a list has room for one of them. The page of the app shows all, see store-page.js.
  Object.assign(app, { memory: memory ?? 2, limits: limits?.[0] ?? app.limits });
  return [app.id];
}

/** Entries by the id of the app in the shell. */
let entries = new Map();

function fill({ apps }) {
  entries = new Map(apps.flatMap((entry) => read(entry).map((id) => [id, entry])));
}
fill(first);

export const uosEntry = (id) => entries.get(shellId(id)) ?? null;
export const uosApps = () => [...entries.keys()];
export const uosFeatured = () => uosApps().filter((id) => entries.get(id).featured);

/** Apps of one kind. Featured ones come first, because the front shows only a few of each kind. */
export const uosOfKind = (kind) =>
  uosApps()
    .filter((id) => entries.get(id).category === kind)
    .sort((a, b) => Boolean(entries.get(b).featured) - Boolean(entries.get(a).featured));

/** The address of a web app of the catalogue, or null. */
export const uosPage = (id) => {
  const { from } = uosEntry(id) ?? {};
  return from?.type === 'web' ? from.url : null;
};

/** The id of an entry that is a file of a release and not at Flathub, or null. */
export const uosBundle = (id) => {
  const { id: name, from } = uosEntry(id) ?? {};
  return from?.type === 'bundle' ? name : null;
};

const plain = (text) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .trim();

/**
 * Apps that fit the words: [{ id, why }], the best first. `why` is for an app that can take the
 * place of the one that was asked for, such as a light one instead of VS Code.
 */
export function searchUos(words) {
  const query = plain(words);
  if (query.length < 2) return [];
  const found = [];
  for (const [id, entry] of entries) {
    const { name, summary, developer, words: others = [], insteadOf, memory = 2 } = entry;
    const title = plain(name);
    const instead = insteadOf?.apps.some((app) => plain(app).startsWith(query));
    const rank =
      title.startsWith(query) || others.some((other) => plain(other) === query)
        ? 0
        : ` ${title}`.includes(` ${query}`)
          ? 1
          : instead
            ? 2
            : others.some((other) => plain(other).startsWith(query))
              ? 3
              : query.length > 2 && plain(`${summary} ${developer}`).includes(query)
                ? 4
                : -1;
    if (rank >= 0) found.push({ id, rank, memory, why: rank >= 2 && instead ? insteadOf.why : '' });
  }
  // Among equals the light ones come first.
  return found.sort((a, b) => a.rank - b.rank || a.memory - b.memory);
}

/** What the search in one store, or in all of them, finds in the uos Store. */
export function searchUosFrom(place, words) {
  if (place === 'linux') {
    // Flathub does not have these Linux apps, so its own search cannot find them.
    return searchUos(words).filter(({ id }) => uosBundle(id));
  }
  return !place || place === 'uos' ? searchUos(words) : [];
}

/** Asks the system for the newest catalogue and tests. True when something is new. */
export async function refreshUos(fresh) {
  const { index, tested } = (await call('store.catalogue', fresh)) ?? {};
  setTests(tested);
  if (!Array.isArray(index?.apps)) return false;
  // An entry that this version does not understand yet must not keep all the others away.
  const apps = index.apps.filter((app) => !problemsIn({ ...index, apps: [app] }, schema).length);
  if (!apps.length) return false;
  const old = [...entries.values()];
  if (JSON.stringify(old) === JSON.stringify(apps)) return false;
  fill({ apps });
  return true;
}
