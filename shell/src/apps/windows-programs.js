/** Opening .exe and .msi files on Universal OS itself. Wine is downloaded the first time. */
import { symbol } from '../art/icons.js';
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { findApp } from '../data/catalog.js';
import { formatBytes } from '../data/home-files.js';
import {
  getWindowsSupport,
  lookAround,
  onInstallerStep,
  removeWindowsSupport,
  runInstaller,
  stopProgram,
  windowsSupport,
} from '../data/real-apps.js';
import { notify } from '../shell/notifications.js';
import { closeLayer } from '../shell/overlays.js';
import { renderWindow } from '../shell/windows.js';
import { dialog, endProgress, fail, progress, showProgress, startApp } from './installer.js';
import { hasRoom } from './store-room.js';
import { askWhereFrom } from './unknown-programs.js';

/** Windows support itself, as it is named in the list of apps. */
export const WINE = 'wine';
const HONEST = 'Wine does not run every Windows program.';

/** The installer that is open at the moment: { name, id, dialog, stopped }. */
let current = null;
/** The last answer about Wine, for the Store. */
let support = null;

const cancel = `<button ${on('layer:close')}>Cancel</button>`;
const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
/** Changes a dialog only as long as it is still the one on the screen. */
const isShown = (dialog) => Boolean(dialog) && $('#layer > .dialog') === dialog;

/** Asks before anything is downloaded or started. */
async function open(path) {
  const name = nameOf(path);
  if (current) return busy();
  if (progress.has(WINE)) {
    return notify(WINE, name, 'Windows support is still being downloaded. Try again afterwards.');
  }
  try {
    support = await windowsSupport();
  } catch ({ message }) {
    return fail(WINE, `${esc(name)} did not open`, message);
  }
  if (support.installed) return ask(path);
  dialog(
    WINE,
    'Install support for Windows programs?',
    `${esc(name)} needs Wine, which is downloaded once: about ${formatBytes(support.download)}, and ${formatBytes(support.disk)} on the disk. ${HONEST}`,
    `${cancel}<button class="primary" ${on('windows:get', path)}>Download</button>`,
  );
}

async function ask(path) {
  const around = await lookAround(path).catch(() => null);
  const from = await askWhereFrom(path);
  const files = around?.files === 1 ? 'one more file' : `${around?.files} more files`;
  const folder = around
    ? ` Its folder “${esc(around.folder)}” holds ${files} (${formatBytes(around.size)}). An unpacked program often needs them. They are copied into the space.`
    : '';
  const open = around
    ? `<button ${on('windows:run', path)}>File Only</button><button class="primary" ${on('windows:run-whole', path)}>With Folder</button>`
    : `<button class="primary" ${on('windows:run', path)}>Open</button>`;
  dialog(
    WINE,
    `Open ${esc(nameOf(path))}?`,
    `It runs through Wine in a space of its own, which takes about 400 MB. It cannot see your files, but it can use the internet. ${from} ${HONEST}${folder}`,
    `${cancel}${open}`,
  );
}

/** Downloads Wine. Answers with false after a dialog has said why it did not work. */
export async function bringWine() {
  if (progress.has(WINE)) return false;
  showProgress(WINE, 0);
  renderWindow('store');
  try {
    await getWindowsSupport((value) => showProgress(WINE, value));
    return true;
  } catch (error) {
    fail(WINE, 'Windows support was not installed', error);
    return false;
  } finally {
    endProgress(WINE);
    readSupport();
  }
}

/** Then it goes on with the file that needed Wine, if there was one. */
async function get(path) {
  closeLayer();
  const needs = support ?? (await windowsSupport().catch(() => null));
  if (needs && !(await hasRoom(WINE, needs.disk))) return;
  if (!(await bringWine())) return;
  notify(WINE, 'Windows support is ready', 'Open an .exe or .msi file in Files.');
  if (path) ask(path);
}

async function run(path, whole = false) {
  if (current) return busy();
  const name = nameOf(path);
  const mine = { name, id: null, stopped: false };
  current = mine;
  closeLayer();
  mine.dialog = dialog(
    WINE,
    `Preparing ${esc(name)}`,
    'Wine creates a space for it. This can take a few minutes on a slow computer. Its window opens automatically.',
    `<button ${on('windows:stop')}>Stop</button><button class="primary" ${on('layer:close')}>Hide</button>`,
  );
  try {
    const { installer, programs } = await runInstaller(path, whole);
    const [first, ...others] = programs;
    const names = others.length ? `${first.name} and ${others.length} more` : first.name;
    notify(
      first.id,
      names,
      `${installer ? 'Installed' : 'Added'}. You can find it in the dock and in Apps.`,
    );
  } catch ({ message }) {
    if (!mine.stopped) fail(WINE, `${esc(name)} failed`, message);
  } finally {
    current = null;
  }
}

function onStep({ step, id }) {
  if (current) current.id = id;
  // From here on the program shows its own window.
  if (current && step !== 'prepare' && isShown(current.dialog)) closeLayer();
}

const busy = () =>
  dialog(
    WINE,
    `${esc(current.name)} is still open`,
    'Only one installer can run at a time. Finish it first. If it does not respond, you can stop it.',
    `<button ${on('windows:stop')}>Stop It</button><button class="primary" ${on('layer:close')}>OK</button>`,
  );

function stop() {
  closeLayer();
  if (!current?.id) return;
  current.stopped = true;
  stopProgram(current.id).catch(({ message }) =>
    fail(WINE, `${esc(current?.name ?? 'It')} was not stopped`, message),
  );
}

/** For a program that was closed but goes on without a window. */
function askRestart(id) {
  const { name, with: others = [] } = findApp(id) ?? {};
  const shared = others.length
    ? ` This can also be ${esc(others.join(' or '))}: programs of one installer cannot be open at the same time yet.`
    : '';
  dialog(
    id,
    `${esc(name ?? 'This program')} is still running`,
    `A program in its space is still open or runs without a window.${shared} Stopping it loses unsaved work.`,
    `${cancel}<button class="primary" ${on('windows:restart', id)}>Stop and Open</button>`,
  );
}

async function restart(id) {
  closeLayer();
  try {
    await stopProgram(id);
  } catch ({ message }) {
    return fail(id, 'The action failed', message);
  }
  startApp(id);
}

/* ---------- Wine itself, in the Store ---------- */

export async function readSupport() {
  support = await windowsSupport().catch(() => null);
  renderWindow('store');
}

export function supportRow() {
  if (!support) return '';
  const { installed, version, download } = support;
  const state = installed
    ? `Installed${version ? ` · Wine ${esc(version)}` : ''}`
    : `Not installed · about ${formatBytes(download)}`;
  const button = progress.has(WINE)
    ? `<span class="progress-ring" data-progress="${WINE}" style="--done:${progress.get(WINE)}%" role="progressbar" aria-label="Installing"></span>`
    : installed
      ? `<button class="get" ${on('windows:remove-ask')}>Remove</button>`
      : `<button class="get" ${on('windows:get')} aria-label="Install Windows support">Get</button>`;
  return `<article class="store-row"><span class="way-icon">${symbol('windowsApp')}</span><div><b>Windows support</b><span>Opens .exe and .msi files from Files, through Wine</span><small class="rating">${state}</small></div>${button}</article>`;
}

const askRemove = () =>
  dialog(
    WINE,
    'Remove Windows support?',
    'Windows programs stay on the disk with their documents, but they cannot open until you install it again.',
    `${cancel}<button class="primary" ${on('windows:remove')}>Remove</button>`,
  );

async function remove() {
  closeLayer();
  try {
    await removeWindowsSupport();
  } catch ({ message }) {
    fail(WINE, 'Windows support was not removed', message);
  }
  readSupport();
}

export function initWindowsPrograms() {
  onInstallerStep(onStep);
  registerActions({
    'windows:open': open,
    'windows:get': get,
    'windows:run': (path) => run(path),
    'windows:run-whole': (path) => run(path, true),
    'windows:stop': stop,
    'windows:restart': restart,
    'windows:remove-ask': askRemove,
    'windows:remove': remove,
    'app:running': askRestart,
  });
}
