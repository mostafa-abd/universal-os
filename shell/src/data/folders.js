/**
 * The folders that the Files app and the desktop show. On Universal OS itself they hold the
 * files of the user, see home-files.js. Anywhere else they hold samples until the page closes.
 *
 * Every change gives its result back, or a promise for it on the real system.
 */
import { t } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { system } from '../core/system.js';
import { diskAt } from './disks.js';
import { homeFiles } from './home-files.js';
import { keptApart } from './tags.js';

const real = system && homeFiles();

/* ---------- Samples ---------- */

const doc = (name, label, color, size, preview) => ({
  name,
  kind: 'file',
  label,
  color,
  size,
  ...preview,
});
const folder = (name, target) => ({ name, kind: 'folder', target });
const picture = (name, target, size, days) => ({ name, kind: 'picture', target, size, days });
const installer = (name, target, size) => ({ name, kind: 'installer', target, size });

const plan = doc('System plan.odt', 'ODT', '#1c7fd6', '48 KB', {
  days: 1,
  text: 'System plan\n\nOne light base for every computer. Apps from other systems are installed from one Store, and each of them runs in its own space.\n\nFirst release: the desktop, Linux apps, Windows apps and the Store.\nNext release: Android apps.',
});
const expenses = doc('Expenses.ods', 'ODS', '#23803c', '22 KB', {
  days: 12,
  tags: ['green', 'purple'],
  table: [
    ['Item', 'Month', 'Cost'],
    ['Test computer', 'October', '120'],
    ['Memory', 'October', '18'],
    ['Domain name', 'November', '12'],
    ['Disk', 'December', '35'],
    ['Total', '', '185'],
  ],
});
const release = doc('Release notes.txt', 'TXT', '#6b6f78', '4 KB', {
  text: 'Release notes\n\n- New dock with live previews of minimized windows\n- Desktops that slide\n- Quick Look for files',
});

const samples = {
  home: {
    name: 'Home',
    items: [
      folder('Desktop', 'desktop'),
      folder('Documents', 'documents'),
      folder('Downloads', 'downloads'),
      folder('Pictures', 'pictures'),
    ],
    hidden: [
      { ...doc('.profile', 'TXT', '#6b6f78', '1 KB', { text: '# Settings' }), hidden: true },
    ],
  },
  desktop: {
    name: 'Desktop',
    items: [{ ...folder('Documents', 'documents'), alias: true, original: 'Documents' }],
  },
  documents: { name: 'Documents', items: [plan, expenses, release] },
  downloads: {
    name: 'Downloads',
    items: [
      installer('npp-setup.exe', 'npp', '6 MB'),
      installer('7z-setup.exe', '7z', '2 MB'),
      doc('Lecture.mp4', 'MP4', '#d9541e', '310 MB', { video: true, days: 2 }),
    ],
  },
  pictures: {
    name: 'Pictures',
    items: [
      picture('Dunes.png', 'dunes', '3 MB', 1),
      picture('Tide.png', 'tide', '1 MB', 3),
      picture('Bloom.png', 'bloom', '1 MB', 20),
      picture('Meadow.png', 'meadow', '1 MB', 400),
    ],
  },
  trash: { name: 'Trash', items: [] },
};

/* ---------- Both ---------- */

export const folders = real ? real.folders : samples;
const builtIn = new Set([...Object.keys(folders), 'applications']);

let nextId = 1;
const factors = { KB: 1e3, MB: 1e6 };
/** The samples are from different days, so that there is something to sort. */
function withId(item) {
  const id = nextId++;
  const created = item.created ?? new Date(Date.now() - (item.days ?? 0) * 864e5);
  const [number, unit] = (item.size ?? '').split(' ');
  const bytes = item.bytes ?? (unit in factors ? Number(number) * factors[unit] : undefined);
  return { ...item, id, created, modified: item.modified ?? created, bytes };
}
if (!real)
  for (const place of Object.values(folders)) {
    place.items = place.items.map(withId);
    place.hidden = place.hidden?.map(withId) ?? [];
  }

/** Reads folders again. Samples never change by themselves. */
export const refreshFolders = (...places) => real?.refresh(...places) ?? Promise.resolve();
/** Forgets what lies in a folder that was locked. */
export const forgetBelow = (path) => real?.dropBelow(path);
export const onFoldersChange = (listener) => real?.onChange(listener);
/** The disks that are open, each of them a place of its own. */
export const setDiskPlaces = (open) => real?.setDisks(open);
/** The disk that a place is on, or null for the disk of the system. */
export const diskOf = (place) => diskAt(folders[place]?.path);
/** False until the first list of a real folder has arrived. */
export const isLoaded = (place) => folders[place]?.loaded !== false;
/** The text of a file, or null while it is on its way. */
export const textOf = (item) =>
  item.text ?? (real && item.kind === 'text' ? real.textOf(item) : null);

/** This folder lists what is installed at the moment. The Files app says what that is. */
let applications = () => [];
export const listApplications = (list) => (applications = list);
folders.applications = {
  name: 'Applications',
  parent: null,
  get items() {
    return applications();
  },
};

/* ---------- Places that list files of other folders ---------- */

/** Hears { from, to } as two paths when a file or folder was renamed or moved. */
const movers = [];
export const onFileMove = (listener) => (real ? real.onMove(listener) : movers.push(listener));

/** Whether a folder of the samples has this item. The Trash and the list of apps do not count. */
const holds = (id, item) =>
  !folders[id].virtual &&
  !['trash', 'applications'].includes(id) &&
  (folders[id].items.includes(item) || folders[id].hidden?.includes(item));

/** Recents, a tag, or what a search has found. `about` is { name, look, … }. */
export function addPlace(id, about) {
  if (folders[id]) return;
  if (real) return real.addPlace(id, about);
  folders[id] = { items: [], hidden: [], parent: null, virtual: true, ...about };
}
/** Which files are listed there. Samples are given as they are, real ones as the bridge says. */
export function fillPlace(id, found) {
  if (real) return real.fillPlace(id, found);
  if (!folders[id]) return;
  const isThere = (item) => Object.keys(folders).some((place) => holds(place, item));
  Object.defineProperty(folders[id], 'items', {
    configurable: true,
    get: () => found.filter(isThere),
  });
}
/** Whether a place only lists files of other folders. */
export const isListing = (place) => Boolean(folders[place]?.virtual);
export const dropPlace = (id) => (real ? real.dropPlace(id) : delete folders[id]);

/** The folder that really has an item, also when it is chosen in Recents or in a search. */
export function holderOf(ref) {
  const place = placeOf(ref);
  if (!folders[place]?.virtual) return place;
  const item = findItem(ref);
  if (!item) return null;
  if (real) return real.reach(item.path.slice(0, Math.max(0, item.path.lastIndexOf('/'))));
  return Object.keys(folders).find((id) => holds(id, item)) ?? null;
}

/** The path of a folder inside the home folder, or on a disk. Samples get theirs from their names. */
export function folderPath(place) {
  if (real) return folders[place]?.path;
  const parent = parentOf(place);
  return parent ? joinPath(folderPath(parent), folders[place].name) : '';
}
const joinPath = (folder, name) => (folder ? `${folder}/${name}` : name);
export const pathOf = (ref) =>
  findItem(ref)?.path ?? joinPath(folderPath(holderOf(ref)), findItem(ref)?.name);

const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);

/** The folder at a path, also when it was never opened, or null. */
export function placeAt(path) {
  if (real) return real.reach(path);
  const isHere = (id) => !['trash', 'applications'].includes(id) && folderPath(id) === path;
  return Object.keys(folders).find(isHere) ?? null;
}

/** Looks for files and folders by their paths: a reference or null for each. Reads each folder once. */
export async function findByPaths(paths) {
  const wanted = paths.map((path) => [placeAt(folderOf(path)), nameOf(path)]);
  const places = [...new Set(wanted.map(([place]) => place))].filter(Boolean);
  if (places.length) await refreshFolders(...places);
  const refs = new Map(
    places.map((place) => [
      place,
      new Map(all(folders[place]).map((item) => [item.name, refOf(place, item)])),
    ]),
  );
  return wanted.map(([place, name]) => refs.get(place)?.get(name) ?? null);
}

export const findByPath = async (path) => (await findByPaths([path]))[0];

/** A reference is "folder/item", for example "documents/4". */
export const refOf = (place, item) => `${place}/${item.id}`;
/** Everything in a folder, also what is hidden. */
const all = (folder) => [...(folder?.items ?? []), ...(folder?.hidden ?? [])];
export const placeOf = (ref) => ref.split('/')[0];

export function findItem(ref) {
  if (!ref) return null;
  const [place, id] = ref.split('/');
  const isIt = (item) => String(item.id) === id;
  return folders[place]?.items.find(isIt) ?? folders[place]?.hidden?.find(isIt) ?? null;
}

export const isProtected = (item) =>
  item.kind === 'app' || (item.kind === 'folder' && !item.alias && builtIn.has(item.target));
export const parentOf = (place) => {
  if (place === 'home') return null;
  if (folders[place]?.parent !== undefined) return folders[place].parent;
  const isIn = (id) =>
    !folders[id].virtual &&
    folders[id].items.some(
      (item) => item.kind === 'folder' && !item.alias && item.target === place,
    );
  return Object.keys(folders).find(isIn) ?? null;
};

/** The same for the folder that an item is in, also when a search has found it. */
export const wayOf = (place, item) => {
  const holder = holderOf(refOf(place, item));
  return holder ? wayTo(holder) : '--';
};

/** The names of the folders on the way to a place, for example "Home › Documents". */
export function wayTo(place) {
  const parent = parentOf(place);
  return parent ? `${wayTo(parent)} › ${folders[place].name}` : folders[place].name;
}

/**
 * Changes of many items take a batch as their last argument. The folders are then read once, in
 * `finishBatch`, which returns the references of all new items. `steps` is what file-undo.js
 * needs to take the change back.
 */
export const newBatch = () => ({ places: new Set(), names: [], made: [], steps: [] });
export const finishBatch = async (batch) => (real ? real.finish(batch) : batch.made);
/** Samples change at once, so a batch only collects what is new. */
const collect = (batch, ref, kind = 'made') => {
  batch?.made.push(ref);
  if (kind) note(batch, { kind, path: pathOf(ref) });
  return ref;
};
const note = (batch, step) => void batch?.steps.push(step);

const NEW_FOLDER = 'untitled folder';

function freeName(place, name) {
  const taken = new Set(all(folders[place]).map((item) => item.name));
  if (!taken.has(name)) return name;
  const [, base, end] = name.match(/^(.*?)(\.[^.]+)?$/);
  let count = 2;
  while (taken.has(`${base} ${count}${end ?? ''}`)) count++;
  return `${base} ${count}${end ?? ''}`;
}

/** Puts an item into a folder of the samples and returns its reference. */
function add(place, item) {
  const folder = folders[place];
  if (item.hidden) (folder.hidden ??= []).push(item);
  else folder.items.push(item);
  return refOf(place, item);
}
/** Takes an item out of a folder of the samples. */
function take(place, item) {
  const folder = folders[place];
  const isOther = (other) => other !== item;
  folder.items = folder.items.filter(isOther);
  folder.hidden = (folder.hidden ?? []).filter(isOther);
}

export function createFolder(place, batch, wanted = t(NEW_FOLDER)) {
  if (real) return real.createFolder(place, wanted, batch);
  const id = `folder-${nextId}`;
  const name = freeName(place, wanted);
  folders[id] = { name, items: [] };
  return collect(batch, add(place, withId(folder(name, id))));
}

const endings = {
  empty: '',
  text: '.txt',
  markdown: '.md',
  document: '.docx',
  table: '.xlsx',
  slides: '.pptx',
};
/** Makes a file of a kind of system/src/fresh/, or a copy of the template with this name. */
export function createFile(place, kind, batch, template = '') {
  if (!canHold(place)) return null;
  if (real) return real.createFile(place, kind, template, batch);
  const name = freeName(place, t('untitled') + endings[kind]);
  const label = name.split('.')[1]?.toUpperCase() ?? '';
  const isText = ['text', 'markdown'].includes(kind);
  const item = { name, kind: isText ? 'text' : 'file', label, size: '0 bytes', text: ' ' };
  return collect(batch, add(place, withId(item)));
}

export function renameItem(ref, name, batch) {
  const item = findItem(ref);
  const clean = name.trim().replaceAll('/', ':');
  if (!item || !clean || clean === item.name || isProtected(item)) return;
  if (real) return real.rename(holderOf(ref), item, clean, batch);
  const from = pathOf(ref);
  const place = holderOf(ref);
  item.name = freeName(place, clean);
  if (item.name.startsWith('.') !== Boolean(item.hidden)) {
    take(place, item);
    add(place, Object.assign(item, { hidden: !item.hidden }));
  }
  if (item.kind === 'folder' && !item.alias) folders[item.target].name = item.name;
  movers.forEach((listener) => listener(from, pathOf(ref)));
  note(batch, { kind: 'moved', from, to: pathOf(ref) });
}

/** A name with a dot in front is hidden, and without it the item can be seen again. */
export function hideItem(ref, batch) {
  const { name } = findItem(ref);
  return renameItem(ref, name.startsWith('.') ? name.replace(/^\.+/, '') : `.${name}`, batch);
}

/** Whether another item in the folder has this name. Many disks do not tell “a” from “A”. */
export const isTaken = (ref, name) =>
  all(folders[holderOf(ref)]).some(
    (item) =>
      item.name !== findItem(ref).name &&
      item.name.toLocaleLowerCase() === name.trim().replaceAll('/', ':').toLocaleLowerCase(),
  );

/** A copy of a sample. A folder gets copies of everything inside it. */
function clone(item, name) {
  if (item.kind !== 'folder' || item.alias) return withId({ ...item, name });
  const id = `folder-${nextId}`;
  folders[id] = { name, items: [] };
  const copy = withId({ ...item, name, target: id });
  folders[id].items = folders[item.target].items.map((child) => clone(child, child.name));
  return copy;
}

/** Only for the samples. Files are copied by `carryFiles`. */
export function duplicateItem(ref, batch) {
  const item = findItem(ref);
  if (!item || isProtected(item)) return null;
  const place = holderOf(ref);
  const [, base, end] = item.name.match(/^(.*?)(\.[^.]+)?$/);
  return collect(batch, add(place, clone(item, freeName(place, `${base} copy${end ?? ''}`))));
}

/** A folder cannot go into itself or into a folder inside it. */
export function fitsInto(item, to) {
  for (let place = to; place; place = parentOf(place))
    if (item.kind === 'folder' && !item.alias && place === item.target) return false;
  return canHold(to);
}

/** Whether something can be put into a folder at all. */
const canHold = (to) =>
  Boolean(folders[to]) &&
  !folders[to].virtual &&
  !['trash', 'applications'].includes(to) &&
  !diskOf(to)?.readOnly;

const refuse = () => {
  throw new Error('A folder cannot be placed in itself');
};

export function copyItem(ref, to, batch) {
  const item = findItem(ref);
  if (!item || item.kind === 'app') return null;
  if (!fitsInto(item, to)) return refuse();
  if (real) return real.copyTo(item, to, batch);
  return collect(batch, add(to, clone(item, freeName(to, item.name))));
}

/** How much a move or a copy is, and which names are taken there. See transfer.js. */
export const planFiles = (kind, refs, to, job) =>
  real ? real.plan(kind, refs.map(findItem).filter(Boolean), to, job) : null;
export const carryFiles = (kind, refs, to, choices, job, batch) =>
  real.transfer(kind, refs.map(findItem).filter(Boolean), to, choices, job, batch);

/** Makes a second way to an item in another folder, or beside it. For an app that is a launcher. */
export function makeAlias(ref, to, batch) {
  const item = findItem(ref);
  if (!item || !canHold(to)) return null;
  if (item.kind === 'app') return makeLauncher(item.target, item.name, to, batch);
  if (item.kind === 'launcher') return copyItem(ref, to, batch);
  if (real) return real.makeAlias(item, to, batch);
  const [, base, end] = item.name.match(/^(.*?)(\.[^.]+)?$/);
  const isThere = folders[to].items.some(({ name }) => name === item.name);
  const name = isThere ? freeName(to, `${base} alias${end ?? ''}`) : item.name;
  const original = item.original ?? pathOf(ref);
  return collect(batch, add(to, withId({ ...item, name, alias: true, original, tags: [] })));
}

/** Puts an app into a folder, where a double click starts it. */
export function makeLauncher(app, name, to, batch) {
  if (!canHold(to)) return null;
  if (real) return real.makeLauncher(app, name, to, batch);
  const file = freeName(to, `${name.replaceAll('/', ':')}${LAUNCHER}`);
  const item = { name: file, kind: 'launcher', target: app, app, size: '--' };
  return collect(batch, add(to, withId(item)));
}

/** The end of a launcher's name. It is not shown, and it stays when the launcher is renamed. */
export const LAUNCHER = '.desktop';
/** Apps in a folder, and aliases on other disks. */
export const isEntry = ({ kind, link }) => kind === 'launcher' || Boolean(link);
const noEnd = ['folder', 'app', 'launcher'];
/** The name as it is shown. It is always the beginning of the real one. */
export function titleOf({ name, kind, link }) {
  if (isEntry({ kind, link }) && name.endsWith(LAUNCHER)) return name.slice(0, -LAUNCHER.length);
  if (prefs.filesEndings !== false || noEnd.includes(kind)) return name;
  return name.replace(/(.)\.[A-Za-z0-9]{1,5}$/, '$1');
}
/** The name with its end, also when Files hides the ends: where Plan.txt and Plan.md would look alike. */
export const fullTitleOf = (item) => (item.kind === 'launcher' ? titleOf(item) : item.name);

/** Moves an item. `name` is the one that it gets there, when it is another one. */
export function moveItem(ref, to, batch, name) {
  const item = findItem(ref);
  if (!item || isProtected(item)) return null;
  if (!fitsInto(item, to)) return refuse();
  if (holderOf(ref) === to) return ref;
  if (real) return real.moveTo(holderOf(ref), item, to, batch, name);
  const from = pathOf(ref);
  const moved = collect(batch, move(ref, to, name && { name }), null);
  movers.forEach((listener) => listener(from, pathOf(moved)));
  note(batch, { kind: 'moved', from, to: pathOf(moved) });
  return moved;
}

function move(ref, to, extra) {
  const item = findItem(ref);
  take(holderOf(ref), item);
  const next = { ...item, ...extra };
  next.name = freeName(to, next.name);
  if (item.kind === 'folder' && !item.alias && to !== 'trash')
    folders[item.target].name = next.name;
  return add(to, next);
}

export function trashItem(ref, batch) {
  const item = findItem(ref);
  if (!item || isProtected(item) || placeOf(ref) === 'trash') return null;
  if (real) return real.trash(holderOf(ref), item, batch);
  const path = pathOf(ref);
  const kept = move(ref, 'trash', { from: holderOf(ref), oldName: item.name });
  note(batch, { kind: 'trashed', path, kept: { name: findItem(kept).name } });
  return kept;
}

/** Deletes an item for good, in the Trash or anywhere else. */
export function eraseItem(ref, batch) {
  const item = findItem(ref);
  if (!item || isProtected(item)) return null;
  if (real) return real.erase(holderOf(ref), item, batch);
  take(holderOf(ref), item);
  return null;
}

export function putBack(ref, batch) {
  const item = findItem(ref);
  if (!item || placeOf(ref) !== 'trash') return null;
  if (real) return real.putBack(item, batch);
  const name = item.oldName ?? item.name;
  const back = { from: undefined, oldName: undefined, name };
  return collect(batch, move(ref, folders[item.from] ? item.from : 'home', back));
}

export const emptyTrash = () => (real ? real.emptyTrash() : void (folders.trash.items = []));

/** Gives an item a tag, see tags.js, or takes it away. The other ones stay. */
export function giveTag(ref, id, isOn, batch) {
  const item = findItem(ref);
  if (!item) return;
  const rest = (item.tags ?? []).filter((one) => one !== id);
  return setMark(ref, 'tags', isOn ? [...rest, id] : rest, batch);
}

/** Gives an item another icon, see looks.js. Null brings its first one back. */
export const setLook = (ref, look, batch) => setMark(ref, 'look', look || null, batch);

/** Changes something that lists do not have. `before` is how it was. */
export const giveMark = (ref, what, value, batch, before) =>
  setMark(ref, what, value, batch, before);

/** Gives an item its tags, or what else `what` is. Null takes it away. */
async function setMark(ref, what, value, batch, before = findItem(ref)[what] ?? null) {
  const item = findItem(ref);
  const step = { kind: 'set', what, path: pathOf(ref), before, after: value };
  const done = real && (await real.setMark(holderOf(ref), item, what, value, batch));
  if (!real) item[what] = value;
  if (done?.apart && value.length) keptApart(item.path);
  note(batch, step);
}

/* ---------- Undo ---------- */

/** Finds an item that a step is about, without reading its folder again when it is known. */
async function itemAt(path) {
  const place = placeAt(folderOf(path));
  const known = all(folders[place]).find((item) => item.name === nameOf(path));
  const ref = known ? refOf(place, known) : await findByPath(path);
  if (!ref) throw new Error(`“${nameOf(path)}” no longer exists`);
  return ref;
}

/** Undoes one step of file-undo.js and returns the step that does it again. */
export async function reverse(step, batch) {
  const own = { ...newBatch(), places: batch.places, names: batch.names, made: batch.made };
  if (step.kind === 'moved') {
    const ref = await itemAt(step.to);
    const [folder, name] = [folderOf(step.from), nameOf(step.from)];
    if (folder === folderOf(step.to)) await renameItem(ref, name, own);
    else {
      const to = placeAt(folder);
      if (!to) throw new Error('Its previous folder no longer exists');
      await moveItem(ref, to, own, name);
    }
  } else if (step.kind === 'made') {
    if ((await trashItem(await itemAt(step.path), own)) === false)
      throw new Error('This disk has no Trash, so the new item was not deleted');
  } else if (step.kind === 'trashed') {
    const isIt = ({ name, disk }) =>
      name === step.kept.name && String(disk ?? '') === String(step.kept.disk ?? '');
    if (real) await refreshFolders('trash');
    const item = folders.trash.items.find(isIt);
    if (!item) throw new Error(`“${nameOf(step.path)}” is no longer in the Trash`);
    await putBack(refOf('trash', item), own);
  } else if (step.kind === 'removed') {
    const to = placeAt(folderOf(step.path));
    if (!to) throw new Error('Its previous folder no longer exists');
    await createFolder(to, own, nameOf(step.path));
  } else await setMark(await itemAt(step.path), step.what, step.before, own, step.after);
  return own.steps[0] ?? step;
}
