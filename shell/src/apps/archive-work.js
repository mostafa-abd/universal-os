/** What the shell does with archives, from Files and from the window of an archive. */
import { registerActions } from '../core/actions.js';
import { call, system } from '../core/system.js';
import { isBomb, languagesOf, leftOut } from '../data/archives.js';
import { folders, refOf, refreshFolders } from '../data/folders.js';
import { formatBytes } from '../data/home-files.js';
import { chosenLayouts } from '../shell/input.js';
import { notify } from '../shell/notifications.js';
import { letWindowInFront } from '../shell/overlays.js';
import { ask, askForKey, askForRar, askPassword } from './archive-dialogs.js';
import { chooseFile } from './file-dialog.js';
import { runJob, STOPPED } from './archive-jobs.js';

const APP = 'archives';
const RAR_PAGE = 'https://www.rarlab.com/';

export const nameIn = (path) => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Shows why something did not work. What the user stopped needs no word. */
export function tell(name, { message }) {
  if (message !== STOPPED) notify(APP, name, message);
}

const stop = () => {
  throw new Error(STOPPED);
};
export const onlyOnSystem = () => {
  throw new Error('This is a preview. On Universal OS itself, this works with your files.');
};

/** The new items as references, after the folder was read again. */
export async function showNew(path, names) {
  const places = Object.keys(folders).filter((id) => folders[id].path === path);
  await refreshFolders(...places);
  const items = places.length ? folders[places[0]].items : [];
  return items.filter(({ name }) => names.includes(name)).map((item) => refOf(places[0], item));
}

/**
 * Opens an archive and answers with what the bridge says about it. It asks for the password when
 * nothing can be seen without it. `forAll` says that the files are needed too, and `isLocked` that
 * there is surely a password.
 */
export async function openArchive(path, { forAll = false, isLocked = false } = {}) {
  const name = nameIn(path);
  let password = isLocked ? ((await askPassword(name, false)) ?? stop()) : null;
  const languages = languagesOf(chosenLayouts(), navigator.languages);
  for (;;) {
    const about = await runJob('archives.open', { path, password, languages }, `Opening “${name}”`);
    if (!about.needsPassword || (about.id && !forAll)) return about;
    if (about.id) closeArchive(about.id);
    password = (await askPassword(name, Boolean(about.wrong))) ?? stop();
  }
}

export const closeArchive = (id) => void call('archives.close', id).catch(() => {});

/** Takes items out, or everything, and answers with the names of what is new. */
export async function takeOut(about, to, { items = [], own = true } = {}) {
  if (!items.length && isBomb(about)) {
    const text = `It is ${formatBytes(about.packed)} now and requires ${formatBytes(about.size)}. Archives that grow like this are sometimes made to fill a disk.`;
    const go = await ask(`Extract “${about.name}”?`, text, [
      ['', 'Cancel'],
      ['yes', 'Extract'],
    ]);
    if (!go) stop();
  }
  const title = `Extracting “${items.length === 1 ? nameIn(items[0]) : about.name}”`;
  const answer = await runJob('archives.extract', { id: about.id, to, own, items }, title);
  const left = leftOut(answer);
  if (left) notify(APP, about.name, left);
  return answer.names;
}

/* ---------- Making ---------- */

/** Makes sure that the program for RAR is there and may work. Answers false to use 7z instead. */
async function readyForRar() {
  let state = await call('archives.rar');
  if (!state.there) {
    if (!(await askForRar())) stop();
    state = await runJob('archives.getRar', {}, 'Downloading the program for RAR');
  }
  while (!state.key && !state.days) {
    const wish = await askForKey();
    if (wish === '7z') return false;
    if (wish !== 'key') stop();
    const path =
      (await chooseFile('Downloads', 'Choose the key for RAR', /\.key$/i, 'Choose')) ?? stop();
    try {
      state = await call('archives.rarKey', path);
      notify(APP, 'RAR', 'The key works. Thank you for supporting the developers.');
    } catch (error) {
      tell('RAR', error);
    }
  }
  return true;
}

/** Makes an archive of files, and answers with the names of the new ones. */
export async function compress(paths, options, title) {
  if (!system) onlyOnSystem();
  let { format } = options;
  if (format === 'rar' && !(await readyForRar())) format = '7z';
  const {
    names,
    missed,
    special = [],
  } = await runJob('archives.make', { ...options, format, items: paths }, title);
  if (missed.length) {
    const what = missed.length === 1 ? `“${missed[0]}”` : `${missed.length} items`;
    notify(APP, names[0], `You are not allowed to read ${what}, so it is not in this archive.`);
  }
  if (special.length) {
    const text =
      special.length === 1
        ? `“${special[0]}” is not a file or a folder, so it is not in this archive.`
        : `${special.length} items are not files or folders, so they are not in this archive.`;
    notify(APP, names[0], text);
  }
  return names;
}

export function initArchiveWork() {
  registerActions({
    'archives:rar-page': () => {
      if (!system) return open(RAR_PAGE);
      letWindowInFront();
      call('web.open', RAR_PAGE).catch((error) => tell('RAR', error));
    },
  });
}
