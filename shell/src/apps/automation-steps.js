/**
 * What each step of an automation does. A step throws an error with the reason when it does not
 * work. It uses the same ways as the buttons of the desktop, so the limits of an account and the
 * passwords of apps count here too.
 */
import { isDark, setPref } from '../core/prefs.js';
import { call, installed, refreshStatus, status, system } from '../core/system.js';
import { nameFor } from '../data/archives.js';
import { pageOf } from '../data/automations.js';
import { newNames, problemWith, stepsOf } from '../data/batch-names.js';
import { remember } from '../data/file-undo.js';
import {
  findByPaths,
  findItem,
  finishBatch,
  folders,
  holderOf,
  newBatch,
  renameItem,
} from '../data/folders.js';
import {
  addPicture,
  baseOf,
  fileOf,
  formatOf,
  nameOf,
  readPicture,
} from '../data/picture-files.js';
import { isReal, openApp } from '../data/real-apps.js';
import { listFolder } from '../data/text-files.js';
import { throughDoor } from '../shell/app-lock.js';
import { startFocus, stopFocus } from '../shell/focus.js';
import { openPath } from '../shell/input.js';
import { notify } from '../shell/notifications.js';
import { canChangePicture } from '../shell/picture.js';
import { isOpen } from '../shell/real-windows.js';
import { arrangeApps } from '../shell/snap.js';
import { openWindow, windows } from '../shell/windows.js';
import { compress, folderOf, showNew } from './archive-work.js';
import { playList } from './music.js';

/** How long an app may take until its window is there. Some have none, so nothing fails then. */
const TO_OPEN = 20_000;
const LOOK = 250;

const onlyInside = () => {
  if (!system) throw new Error('This only works on Universal OS itself.');
};

/** Waits, but not longer than the automation goes on. */
export const pause = (time, signal) =>
  new Promise((done, stop) => {
    const timer = setTimeout(done, time);
    signal.addEventListener('abort', () => (clearTimeout(timer), stop(signal.reason)), {
      once: true,
    });
  });

async function openOne(id, { signal, byHand }) {
  // Only this way tells why a real app did not start.
  if (!isReal(id) || isOpen(id)) return void openWindow(id);
  const open = () => openApp(id);
  // Nobody may be there to type a password when it began by itself.
  await (byHand ? throughDoor(open) : open());
  for (let waited = 0; waited < TO_OPEN && !isOpen(id); waited += LOOK) await pause(LOOK, signal);
}

/* ---------- Files ---------- */

/** Folders stand for the files in them. */
async function filesOf(paths) {
  const all = [];
  for (const path of paths) {
    const inside = await listFolder(path).catch(() => null);
    if (!inside) all.push(path);
    else all.push(...inside.filter(({ kind }) => kind !== 'folder').map((one) => one.path));
  }
  return all;
}

async function pack({ format }, { files }) {
  onlyInside();
  const items = files.map((path) => ({ name: nameOf(path) || 'Home', path }));
  const to = folderOf(files[0]);
  const title = items.length === 1 ? `“${items[0].name}”` : `${items.length} items`;
  const options = { name: nameFor(items), format, level: 1, to };
  const names = await compress(files, options, `Compressing ${title}`);
  await showNew(to, names);
  return names.map((name) => (to ? `${to}/${name}` : name));
}

const PICTURE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;

/** Makes smaller copies beside the pictures. The pictures themselves stay as they are. */
async function scale({ size }, { files, signal }) {
  onlyInside();
  const pictures = (await filesOf(files)).filter((path) => PICTURE.test(path));
  if (!pictures.length) throw new Error('There is no picture among these files.');
  const made = [];
  for (const path of pictures) {
    signal.throwIfAborted();
    const picture = await readPicture(path);
    const part = size / Math.max(picture.width, picture.height);
    if (part >= 1) {
      picture.close?.();
      made.push(path);
      continue;
    }
    const [width, height] = [picture.width, picture.height].map((one) =>
      Math.max(1, Math.round(one * part)),
    );
    const sheet = new OffscreenCanvas(width, height);
    const ink = sheet.getContext('2d');
    ink.imageSmoothingQuality = 'high';
    ink.drawImage(picture, 0, 0, width, height);
    picture.close?.();
    const file = await fileOf(sheet, formatOf(path) ?? 'jpg', 0.88);
    made.push(await addPicture(path, `${baseOf(path)} small`, file));
  }
  return made;
}

async function rename(step, { files }) {
  onlyInside();
  const byFolder = Map.groupBy(await filesOf(files), folderOf);
  const batch = newBatch();
  const now = [];
  let start = 1;
  try {
    for (const [folder, paths] of byFolder) {
      const refs = await findByPaths(paths);
      if (refs.some((ref) => !ref)) throw new Error('A file no longer exists.');
      const items = refs.map((ref) => ({ name: findItem(ref).name, isFolder: false }));
      const names = newNames(items, { ...step, start, places: files.length > 9 ? 2 : 1 });
      start += names.length;
      const place = folders[holderOf(refs[0])];
      const others = [...place.items, ...(place.hidden ?? [])]
        .map(({ name }) => name)
        .filter((name) => !items.some((item) => item.name === name));
      const problem = problemWith(items, names, others);
      if (problem) throw new Error(problem);
      const old = items.map(({ name }) => name);
      for (const { index, name } of stepsOf(old, names)) await renameItem(refs[index], name, batch);
      now.push(...names.map((name) => (folder ? `${folder}/${name}` : name)));
    }
  } finally {
    await finishBatch(batch);
    remember('Rename', batch.steps);
  }
  return now;
}

/* ---------- All steps ---------- */

/** `radio` is "wifi" or "bluetooth". */
async function turn(radio, on) {
  if (!system) return setPref(radio, on);
  const now = radio === 'wifi' ? status()?.network : status()?.bluetooth;
  // Without the adapter it is off already.
  if (!now?.adapter && !on) return;
  if (!now?.adapter) throw new Error('This computer has no adapter for it.');
  if (Boolean(radio === 'wifi' ? now.wifi : now.on) === on) return;
  await call(`${radio}.on`, on);
  await refreshStatus();
}

/**
 * Each gets its step and { files, signal, byHand, opened, name }. `opened` are the apps that this
 * automation opened, the first one first. Steps for files answer with the paths that are there now.
 */
export const does = {
  async app({ target }, now) {
    await openOne(target, now);
    now.opened.push(target);
  },
  file: ({ target }) => openPath(target),
  web: ({ target }) =>
    system
      ? throughDoor(() => call('web.open', pageOf(target)))
      : void window.open(pageOf(target), '_blank', 'noopener'),
  async windows({ layout }, { opened }) {
    const isThere = (id) => windows.has(id) || isOpen(id);
    if (!(await arrangeApps(layout, opened.filter(isThere))))
      throw new Error('No window is open that can be arranged.');
  },
  focus({ mode, minutes }) {
    if (mode === 'off') stopFocus();
    else startFocus(mode, minutes ? Date.now() + minutes * 60_000 : 0);
  },
  async volume({ value }) {
    if (system && !status()?.sound) throw new Error('This computer has no sound output.');
    if (system) await call('sound.volume', value);
    setPref('volume', value);
  },
  brightness({ value }) {
    if (system && status()?.brightness == null && !canChangePicture())
      throw new Error('The brightness of this display cannot be changed.');
    // A picture that is all black could not be made brighter again.
    setPref('brightness', Math.max(5, value));
  },
  look: ({ theme }) => setPref('theme', theme === 'other' ? (isDark() ? 'light' : 'dark') : theme),
  wifi: ({ on }) => turn('wifi', on),
  bluetooth: ({ on }) => turn('bluetooth', on),
  async power({ mode }) {
    if (!installed) throw new Error('This only works on an installed Universal OS.');
    const { energy } = await call('computer.state');
    if (!energy?.can) throw new Error('This computer cannot change how much energy it uses.');
    if (energy.mode !== mode) await call('computer.ask', 'energy', { mode });
  },
  playlist: ({ list, isMixed }) => playList(list, isMixed),
  wait: ({ seconds }, { signal }) => pause(seconds * 1000, signal),
  say: ({ text }, { name }) =>
    void notify('automations', name, text.trim(), { theirs: ['title', 'text'] }),
  copy: ({ text }) => (system ? call('clipboard.put', text) : navigator.clipboard.writeText(text)),
  pack,
  scale,
  rename,
};
