/**
 * The files that the Text Editor reads and writes. On Universal OS the computer does it, see
 * system/src/text.rs. Anywhere else they are the samples of the Files app, which are only there
 * until the page closes. A path is then the name of the folder there, and the name of the file.
 */
import { call, system } from '../core/system.js';
import { diskPath, listDisks } from './disks.js';
import {
  createFolder,
  findItem,
  folders,
  parentOf,
  refOf,
  refreshFolders,
  renameItem,
  trashItem,
} from './folders.js';
import { endOf, formatBytes } from './home-files.js';

export const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const pathIn = (folder, name) => (folder ? `${folder}/${name}` : name);

/** Files that are surely no text. Every other one is looked at when it is opened. */
const OTHERS = ['picture', 'audio', 'video', 'installer'];
const OTHER_ENDS = /\.(pdf|zip|gz|xz|7z|rar|iso|img|od[tsp]|docx?|xlsx?|pptx?)$/i;

/** Where the search for a file begins, and where the disks are. */
export const startFolders = () =>
  system
    ? [
        { path: 'Documents', name: 'Documents', icon: 'documents' },
        { path: '', name: 'Home', icon: 'home' },
        ...listDisks()
          .filter(({ state }) => state === 'ready')
          .map(({ id, name }) => ({ path: diskPath(id), name, icon: 'disk' })),
      ]
    : [
        { path: 'documents', name: 'Documents', icon: 'documents' },
        { path: 'home', name: 'Home', icon: 'home' },
      ];

export const picturesFolder = () => ({
  path: system ? 'Pictures' : 'pictures',
  name: 'Pictures',
  icon: 'pictures',
});

const isDisk = (path) => /^\/disk:\d+$/.test(path);

/** The folder that holds a folder, or null at the top. */
export function folderAbove(path) {
  if (!system) return parentOf(path);
  return path && !isDisk(path) ? folderOf(path) : null;
}

export const folderName = (path) =>
  startFolders().find((one) => one.path === path)?.name ??
  (system ? nameOf(path) : folders[path]?.name);

/** Another disk has aliases as small files, and what they stand for is what counts. */
function entryIn(folder, { name, kind, target, bytes, link, original }) {
  const isFolder = kind === 'folder';
  const isOther = OTHERS.includes(kind) || OTHER_ENDS.test(name) || (link && !original);
  return {
    name: link ? name.replace(/\.desktop$/, '') : name,
    path: link && original ? original : system || !isFolder ? pathIn(folder, name) : target,
    ...{ bytes, is: kind, kind: isFolder ? 'folder' : isOther ? 'other' : 'text' },
  };
}

/** Files that a search found, as `listFolder` has them. */
export const listFound = (items) =>
  items.map((item) => {
    if (system) return entryIn(folderOf(item.path), item);
    const place = Object.keys(folders).find((id) => folders[id].items.includes(item));
    return entryIn(place, { ...item, bytes: item.text?.length });
  });

/** What is in a folder: { name, path, kind, bytes }. Folders come first. */
export async function listFolder(path, hidden = false) {
  const found = system
    ? await call('files.list', path, hidden)
    : folders[path].items.map((item) => ({ ...item, bytes: item.text?.length }));
  const items = found.map((item) => entryIn(path, item));
  return items.sort((a, b) => (b.kind === 'folder') - (a.kind === 'folder'));
}

/** Makes a folder and answers with its path. Another number is added when the name is taken. */
export async function makeFolder(folder, name) {
  if (!system) return findItem(createFolder(folder, undefined, name)).target;
  const made = await call('files.folder', folder, name);
  showChange(folder);
  return pathIn(folder, made);
}

/** Files and the desktop show what changed. */
export const showChange = (folder) =>
  refreshFolders(...Object.keys(folders).filter((id) => folders[id].path === folder));

/* ---------- Samples ---------- */

const sampleAt = (path) =>
  folders[folderOf(path)]?.items.find(
    ({ name, kind }) => kind !== 'folder' && name === nameOf(path),
  );

function sampleText(path) {
  const item = sampleAt(path);
  if (!item) throw new Error('This item no longer exists');
  if (typeof item.text !== 'string' || OTHER_ENDS.test(item.name))
    throw new Error('This is not a text file');
  return item;
}

const samples = {
  open(path) {
    const { text } = sampleText(path);
    return { text, mark: text, readOnly: false };
  },
  save(path, text, mark) {
    const item = sampleAt(path);
    if (!item) return { gone: true };
    if (item.text !== mark) return { changed: true, mark: item.text };
    Object.assign(item, { text, size: formatBytes(text.length) });
    return { mark: text };
  },
  create(folder, name, text) {
    const [label, size] = [endOf(name), formatBytes(text.length)];
    const id = `text-${Date.now()}`;
    const about = { id, name, kind: 'file', label, color: '#6b6f78', created: new Date() };
    folders[folder].items.push({ ...about, size, text });
    return { name, mark: text };
  },
};

/* ---------- Both ---------- */

/** Answers { text, mark, readOnly }. The mark stands for exactly this version of the file. */
export const openFile = async (path) => (system ? call('text.open', path) : samples.open(path));

/**
 * Writes a file if it is still the version that `mark` stands for, and answers { mark }.
 * Otherwise nothing is written, and the answer is { changed, mark } or { gone }.
 */
export async function saveFile(path, text, mark) {
  if (!system) return samples.save(path, text, mark);
  const answer = await call('text.save', path, text, mark);
  if (!answer.changed && !answer.gone) showChange(folderOf(path));
  return answer;
}

/** Makes a new file and answers { path, mark }. It never replaces another one. */
export async function createFile(folder, name, text) {
  if (!system) return { ...samples.create(folder, name, text), path: pathIn(folder, name) };
  const made = await call('text.create', folder, name, text);
  showChange(folder);
  return { mark: made.mark, path: pathIn(folder, made.name) };
}

/** Answers with the new path. A name that is taken gets a number. */
export async function renameFile(path, name) {
  const folder = folderOf(path);
  if (!system) {
    const item = sampleText(path);
    renameItem(refOf(folder, item), name);
    return pathIn(folder, item.name);
  }
  const made = await call('files.rename', path, name);
  showChange(folder);
  return pathIn(folder, made);
}

/** Puts a file into the Trash, to make place for another one. */
export async function throwAway(path) {
  if (!system) return void trashItem(refOf(folderOf(path), sampleAt(path)));
  const answer = await call('files.trash', path);
  if (answer?.noTrash)
    throw new Error('This disk has no Trash for the older file. Choose another name.');
  showChange(folderOf(path));
  return answer;
}

/**
 * Makes a file with `make`. When the user wants it in the place of an older one, that goes to the
 * Trash first, and comes back when the new one cannot be written, such as on a full disk.
 */
export async function replacing({ replaces, path }, make) {
  const old = replaces ? await throwAway(path) : null;
  try {
    return await make();
  } catch (error) {
    if (old?.name) {
      await call('files.putBack', old.name, old.disk).catch(() => {});
      showChange(folderOf(path));
    }
    throw error;
  }
}

/* ---------- Text that was not saved yet ---------- */

/** Only the real system keeps it. */
export const keepText = (id, document) => (system ? call('text.keep', id, document) : null);
export const forgetText = (id) => (system ? call('text.forget', id) : null);
export const keptTexts = async () => (system ? call('text.kept') : []);
/**
 * Which kept texts come back into windows. Those of a folder with a password are only found while
 * it is open, so this is asked again each time. Some are in a window already, and others were saved
 * or let go while their folder was locked.
 */
export const comingBack = (kept, inWindows, letGo) =>
  kept.filter(
    (one) =>
      typeof one?.text === 'string' && one.id && !inWindows.includes(one.id) && !letGo.has(one.id),
  );
