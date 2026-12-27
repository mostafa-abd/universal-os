/**
 * The real files of the user, as the shell shows them. The computer keeps the files. This is
 * only a copy of the lists, read again when a folder opens and after every change.
 */
import { t } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { decimal } from '../core/region.js';
import { call } from '../core/system.js';
import { diskAt, diskPath } from './disks.js';
import { shellId, storeId } from './store-ids.js';

const TRASH = '.local/share/Trash/files';

/** The folders that every user has: name and path inside the home folder. */
const places = {
  home: ['Home', ''],
  desktop: ['Desktop', 'Desktop'],
  documents: ['Documents', 'Documents'],
  downloads: ['Downloads', 'Downloads'],
  pictures: ['Pictures', 'Pictures'],
  music: ['Music', 'Music'],
  videos: ['Videos', 'Videos'],
  trash: ['Trash', TRASH],
};

export const formatBytes = (bytes) => {
  if (bytes < 1000) return `${bytes} byte${bytes === 1 ? '' : 's'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  while (value >= 999.5 && units.length > 1) {
    value /= 1000;
    units.shift();
  }
  return `${value < 10 && units[0] !== 'KB' ? decimal(value, 1) : Math.round(value)} ${units[0]}`;
};

const join = (folder, name) => (folder ? `${folder}/${name}` : name);
/** The path of the folder around an item, which is "" for the home folder. */
const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The end of a name, such as "PDF", with nothing in it that markup could notice. */
export const endOf = (name) => name.match(/.\.([A-Za-z0-9]{1,5})$/)?.[1].toUpperCase() ?? '';

let home = null;
let homeKnown = null;

/** Finds out once where the home folder is, so that pictures and music have an address. */
export const findHome = () =>
  (homeKnown ??= call('files.path', '').then(
    (path) => (home = path),
    () => (homeKnown = null),
  ));

/** Where the home folder is, or null in a browser. */
export const homePath = () => home;

const addressOf = (top, path) =>
  `file://${join(top.replace(/\/$/, ''), path).split('/').map(encodeURIComponent).join('/')}`;

/** Pictures that were changed since the start. The browser would show the old ones it still has. */
const changes = new Map();
export const fileChanged = (path) => changes.set(path, Date.now());
export const changedAt = (path) => changes.get(path);

/** The address of a file for the page. Every special character in a name is encoded. */
export function fileUrl(path) {
  const disk = diskAt(path);
  const end = changes.has(path) ? `?${changes.get(path)}` : '';
  if (disk && !disk.root) return '';
  if (disk) return addressOf(disk.root, path.slice(diskPath(disk.id).length + 1)) + end;
  return home === null ? '' : addressOf(home, path) + end;
}

/** Names in the Trash can be there twice, from the home folder and from a disk. */
const keyOf = ({ disk, name }) => (disk ? `${diskPath(disk)}/${name}` : name);
/** A place that lists files of many folders tells them apart by their paths. */
const keyIn = (folder, entry) => (folder.virtual ? entry.path : keyOf(entry));

export function homeFiles() {
  const folders = {};
  const byPath = new Map();
  const listeners = [];
  let nextId = 1;

  const addFolder = (id, name, path, parent) => {
    folders[id] = { name, path, parent, items: [], loaded: false, error: null, ids: new Map() };
    folders[id].hidden = [];
    if (id !== 'trash') byPath.set(path, id);
    return id;
  };
  for (const [id, [name, path]] of Object.entries(places))
    addFolder(id, name, path, ['home', 'trash'].includes(id) ? null : 'home');

  const changed = () => listeners.forEach((listener) => listener());

  const placeAt = (path, name, parent) =>
    byPath.get(path) ?? addFolder(`folder-${nextId++}`, name, path, parent);

  /** The place of a folder that may not have been opened yet, or null on a disk that is gone. */
  function reach(path) {
    if (byPath.has(path)) return byPath.get(path);
    const at = path.lastIndexOf('/');
    if (at === 0) return null;
    const parent = reach(path.slice(0, Math.max(at, 0)));
    return parent && placeAt(path, path.slice(at + 1), parent);
  }

  /** What the item is besides a file: an alias of another one, or a launcher of an app. */
  function standsFor({ alias, link, original, gone, app }) {
    if (app) return { app };
    return alias ? { alias, link, original, gone } : {};
  }

  /** An item keeps its number as long as it keeps its name, so the selection survives. */
  function accept(place, found) {
    const folder = folders[place];
    const known = [...folder.items, ...folder.hidden];
    const before = new Map(known.map((item) => [keyIn(folder, item), item]));
    const all = found.map((entry) => {
      const { name, kind, bytes, modified, created, tags = [], look, disk, lock } = entry;
      const key = keyIn(folder, entry);
      const path = entry.path ?? join(folder.path, name);
      const { original, gone, app } = entry;
      const mark = [
        kind,
        bytes,
        modified,
        tags,
        look,
        original,
        gone,
        app,
        lock,
        entry.hidden,
      ].join();
      const old = before.get(key);
      if (old?.mark === mark) return old;
      if (!folder.ids.has(key)) folder.ids.set(key, nextId++);
      const item = {
        id: folder.ids.get(key),
        name,
        kind,
        path,
        mark,
        tags,
        look,
        disk,
      };
      Object.assign(item, { created: new Date(created), modified: new Date(modified) });
      Object.assign(item, standsFor(entry));
      if (entry.hidden) item.hidden = true;
      // A folder with a password is "locked" or "open".
      if (lock) item.lock = lock;
      if (kind === 'launcher')
        return Object.assign(item, { target: shellId(entry.app), size: '--' });
      if (kind === 'folder') {
        // A folder in the Trash is not opened, so it needs no place of its own. An alias leads to
        // the place of the original.
        const isOpen = place !== 'trash' && (!entry.alias || entry.original != null);
        if (!isOpen) item.target = null;
        else if (entry.alias || folder.virtual) item.target = reach(entry.original ?? path);
        else item.target = placeAt(path, name, place);
        return item;
      }
      // An alias that is a file ends in ".desktop". What it stands for is of more use.
      const label = endOf(entry.link ? name.replace(/\.desktop$/, '') : name);
      return Object.assign(item, { bytes, size: formatBytes(bytes), label });
    });
    // Hidden files are kept apart, so that nothing shows them that does not ask for them.
    const items = all.filter((item) => !item.hidden || folder.virtual);
    const hidden = all.filter((item) => item.hidden && !folder.virtual);
    const isSame = (list, old) => list.length === old.length && list.every((x, i) => x === old[i]);
    const same = isSame(items, folder.items) && isSame(hidden, folder.hidden);
    const news = !same || !folder.loaded || folder.error;
    Object.assign(folder, { items, hidden, loaded: true, error: null });
    return Boolean(news);
  }

  /** The number of the last question about a place, and of the one whose answer is shown. */
  const latest = new Map();
  const shown = new Map();
  /** An answer counts when none to a later question was there before it. */
  function isNews(id, turn) {
    if (!folders[id] || turn < (shown.get(id) ?? 0)) return false;
    shown.set(id, turn);
    return true;
  }
  /** Asks the computer what is in a place now. */
  function ask(id) {
    const { read, path } = folders[id];
    if (read) return read();
    return id === 'trash' ? call('files.trashed') : call('files.list', path, prefs.filesHidden);
  }

  /** Reads folders again. The listeners hear about it once, and only when something changed. */
  async function refresh(...ids) {
    const wanted = [...new Set(ids)].filter(
      (id) => folders[id]?.path !== undefined || folders[id]?.read,
    );
    const results = await Promise.all([
      ...wanted.map(async (id) => {
        const turn = (latest.get(id) ?? 0) + 1;
        latest.set(id, turn);
        try {
          const list = await ask(id);
          return isNews(id, turn) && accept(id, list);
        } catch (error) {
          if (!isNews(id, turn)) return false;
          if (folders[id].error === error.message) return false;
          Object.assign(folders[id], { error: error.message, items: [], hidden: [] });
          return true;
        }
      }),
      findHome(),
    ]);
    if (results.slice(0, -1).some(Boolean)) changed();
  }

  /** After a folder moved, everything inside it is found at its new path. */
  function moveFolder(from, to, parent) {
    for (const [id, folder] of Object.entries(folders)) {
      if (id === 'trash' || !(folder.path === from || folder.path?.startsWith(`${from}/`)))
        continue;
      byPath.delete(folder.path);
      if (folder.path === from) {
        folder.name = to.slice(to.lastIndexOf('/') + 1);
        folder.parent = parent;
      }
      folder.path = to + folder.path.slice(from.length);
      byPath.set(folder.path, id);
      for (const item of [...folder.items, ...folder.hidden])
        item.path = join(folder.path, item.name);
    }
  }

  const movers = [];
  /** Whoever remembers paths hears that a file or a folder has another one now. */
  function tellMoved(from, to) {
    const carry = (path) =>
      path === from || path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
    for (const folder of Object.values(folders)) {
      if (!folder.virtual) continue;
      folder.ids = new Map([...folder.ids].map(([path, id]) => [carry(path), id]));
      folder.paths = folder.paths.map(carry);
      folder.items = folder.items.map((item) => ({ ...item, path: carry(item.path), mark: '' }));
    }
    movers.forEach((listener) => listener(from, to));
  }

  const virtual = () => Object.keys(folders).filter((id) => folders[id].virtual);

  /** Forgets every folder that lies in another one. */
  function dropBelow(top) {
    for (const [place, { path }] of Object.entries(folders)) {
      if (!path?.startsWith(`${top}/`)) continue;
      byPath.delete(path);
      delete folders[place];
    }
  }

  /** Forgets every folder on a disk that is gone. */
  function dropDisk(id) {
    const top = diskPath(id);
    dropBelow(top);
    byPath.delete(top);
    delete folders[`disk-${id}`];
  }

  const refByName = (place, name) => {
    const item = folders[place].items.find((other) => other.name === name);
    return item ? `${place}/${item.id}` : null;
  };

  /** Reads the folders that changed, or leaves that to the end of a batch, see folders.js. */
  const after = (batch, ...ids) =>
    batch ? void ids.forEach((id) => batch.places.add(id)) : refresh(...ids, ...virtual());
  /** The reference of a new item. In a batch, `finish` finds it. */
  const madeIn = (batch, place, name) => {
    if (!batch) return folders[place] ? refByName(place, name) : null;
    batch.names.push([place, name]);
    return null;
  };
  /** What file-undo.js needs to take a change back. */
  const note = (batch, step) => void batch?.steps.push(step);

  const texts = new WeakMap();

  return {
    folders,
    refresh,
    reach,
    dropBelow,
    onChange: (listener) => listeners.push(listener),
    onMove: (listener) => movers.push(listener),

    /**
     * A place that lists files of other folders: Recents, a tag or what a search has found. Its
     * files are the real ones. `paths` says which, and they are looked up again after changes.
     */
    addPlace(id, about) {
      addFolder(id, about.name, undefined, null);
      byPath.delete(undefined);
      const read = () =>
        folders[id].paths.length ? call('files.about', folders[id].paths) : Promise.resolve([]);
      Object.assign(folders[id], { paths: [], read, virtual: true }, about);
    },
    /** Shows these files there: { name, path, kind, … } as the computer describes them. */
    fillPlace(id, entries) {
      if (!folders[id]) return;
      folders[id].paths = entries.map(({ path }) => path);
      if (accept(id, entries)) changed();
    },
    dropPlace: (id) => delete folders[id],

    /** Takes over which disks are open. Each one is a folder without a parent. */
    setDisks(open) {
      const shown = Object.keys(folders).filter((id) => /^disk-/.test(id));
      for (const place of shown)
        if (!open.some(({ id }) => place === `disk-${id}`)) dropDisk(place.slice(5));
      for (const { id, name } of open)
        if (folders[`disk-${id}`]) folders[`disk-${id}`].name = name;
        else addFolder(`disk-${id}`, name, diskPath(id), null);
      changed();
      // Every disk brings a Trash along.
      return refresh('trash');
    },

    async createFolder(place, name, batch) {
      const made = await call('files.folder', folders[place].path, name);
      note(batch, { kind: 'made', path: join(folders[place].path, made) });
      await after(batch, place);
      return madeIn(batch, place, made);
    },

    /** `kind` can also be work that makes the file in a folder and answers with its name. */
    async createFile(place, kind, template, batch) {
      const { path } = folders[place];
      const made = await (kind === 'template'
        ? call('files.fromTemplate', path, template)
        : typeof kind === 'function'
          ? kind(path)
          : call('files.new', path, kind, t('untitled')));
      note(batch, { kind: 'made', path: join(path, made) });
      await after(batch, place);
      return madeIn(batch, place, made);
    },

    async rename(place, item, name, batch) {
      const made = await call('files.rename', item.path, name);
      const folder = folders[place];
      const [from, to] = [item.path, join(folder.path, made)];
      note(batch, { kind: 'moved', from, to });
      // What was chosen in a search or in Recents has another number in its folder.
      const own = [...folder.items, ...folder.hidden].find(({ path }) => path === from);
      if (own) folder.ids.set(made, own.id);
      if (made !== item.name) folder.ids.delete(item.name);
      // The next change of a batch comes before the folder is read again.
      const next = { ...own, name: made, path: to, mark: '' };
      for (const list of ['items', 'hidden'])
        folder[list] = folder[list].map((other) => (other === own ? next : other));
      if (item.kind === 'folder' && !item.alias) moveFolder(from, to, place);
      tellMoved(from, to);
      await after(batch, place);
    },

    /** Reads everything that a batch changed, once, and returns the references of what is new. */
    async finish({ places, names }) {
      await refresh(...places, ...virtual());
      return names.map(([place, name]) => madeIn(null, place, name)).filter(Boolean);
    },

    async copyTo(item, to, batch) {
      const made = await call('files.copy', item.path, folders[to].path);
      note(batch, { kind: 'made', path: join(folders[to].path, made) });
      await after(batch, to);
      return madeIn(batch, to, made);
    },

    /** How much a move or a copy is, and which names are taken. See system/src/transfer.rs. */
    plan: (kind, items, to, job) =>
      call('files.plan', { job, kind, paths: items.map(({ path }) => path), to: folders[to].path }),

    /** Does it. What could not be done is in `problems`, and it does not stop the rest. */
    async transfer(kind, items, to, choices, job, batch) {
      const paths = items.map(({ path }) => path);
      const wish = { job, kind, paths, to: folders[to].path, choices };
      const holderOf = (path) => byPath.get(folderOf(path));
      let done;
      try {
        done = await call('files.transfer', wish);
      } finally {
        for (const place of [to, ...paths.map(holderOf)]) if (place) batch.places.add(place);
      }
      for (const step of done.steps) {
        note(batch, step);
        for (const path of [step.path, step.from, step.to])
          if (path && holderOf(path)) batch.places.add(holderOf(path));
        if (step.kind === 'trashed') batch.places.add('trash');
        if (step.kind !== 'moved') continue;
        if (byPath.has(step.from)) moveFolder(step.from, step.to, reach(folderOf(step.to)));
        tellMoved(step.from, step.to);
      }
      for (const name of done.made) madeIn(batch, to, name);
      return done;
    },

    async makeAlias(item, to, batch) {
      const made = await call('files.alias', item.path, folders[to].path);
      note(batch, { kind: 'made', path: join(folders[to].path, made) });
      await after(batch, to);
      return madeIn(batch, to, made);
    },

    /** Puts an app into a folder: a file that names it, so other programs know it too. */
    async makeLauncher(app, name, to, batch) {
      const made = await call('files.launcher', storeId(app), name, folders[to].path);
      note(batch, { kind: 'made', path: join(folders[to].path, made) });
      await after(batch, to);
      return madeIn(batch, to, made);
    },

    async moveTo(place, item, to, batch, name = '') {
      const folder = folders[to].path;
      const made = await call('files.move', item.path, folder, name).catch(async (error) => {
        // Between two disks, a copy can be there although the original could not be deleted.
        await after(batch, place, to);
        throw error;
      });
      const [from, now] = [item.path, join(folder, made)];
      note(batch, { kind: 'moved', from, to: now });
      if (item.kind === 'folder' && !item.alias) moveFolder(from, now, to);
      tellMoved(from, now);
      await after(batch, place, to);
      return madeIn(batch, to, made);
    },

    /** Returns false when the disk has no place for a Trash. Then nothing has happened. */
    async trash(place, item, batch) {
      const { noTrash, name, disk } = (await call('files.trash', item.path)) ?? {};
      if (name) note(batch, { kind: 'trashed', path: item.path, kept: { name, disk } });
      await after(batch, place, 'trash');
      return !noTrash;
    },

    /** Deletes an item for good. It goes through the Trash, unless its disk has none. */
    async erase(place, item, batch) {
      const isTrashed = place === 'trash';
      const kept = isTrashed ? item : ((await call('files.trash', item.path)) ?? {});
      await (
        kept.noTrash
          ? call('files.erase', item.path)
          : call('files.eraseTrashed', kept.name, kept.disk ?? null)
      ).finally(() => after(batch, place, 'trash'));
    },

    async putBack(item, batch) {
      const path = await call('files.putBack', item.name, item.disk ?? null);
      if (path) note(batch, { kind: 'made', path });
      await after(batch, 'trash', ...Object.keys(folders).filter((id) => folders[id].loaded));
    },

    /** What could not be deleted is still in the list afterwards. */
    emptyTrash: () => call('files.emptyTrash').finally(() => refresh('trash')),

    /** `what` are the tags, or something else that has a call of its own. */
    async setMark(place, item, what, value, batch) {
      const done = await call(`files.${what}`, item.path, value ?? '');
      if (what === 'turn') fileChanged(item.path);
      await after(batch, place);
      return done;
    },

    /** The beginning of a text file, or null until it has arrived. */
    textOf(item) {
      if (texts.has(item)) return texts.get(item);
      texts.set(item, null);
      call('files.text', item.path)
        .catch((error) => error.message)
        .then((text) => (texts.set(item, text.slice(0, 50_000)), changed()));
      return null;
    },
  };
}
