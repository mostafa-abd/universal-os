/**
 * More that the menus of files do: copy the path, move or copy to another folder, open the terminal
 * there, and share the clipboard with other apps. A copied picture or text becomes a file.
 */
import { registerActions, runAction } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { listDisks } from '../data/disks.js';
import {
  createFile,
  diskOf,
  findByPaths,
  findItem,
  folderPath,
  folders,
  holderOf,
  parentOf,
  pathOf,
  placeAt,
  placeOf,
} from '../data/folders.js';
import { writtenPath } from '../data/typed-path.js';
import { item as menuItem, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { chooseFolder } from './file-dialog.js';
import { markOf } from './previews.js';

/* ---------- Rows ---------- */

/** The folders that everybody has, and the disks that take something. */
function goals() {
  const own = ['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos'];
  const disks = listDisks().filter(({ root, readOnly }) => root && !readOnly);
  return [...own, ...disks.map(({ id }) => `disk-${id}`)].filter((place) => folders[place]);
}

function goalMenu(label, kind, ref, refs, disabled) {
  const rows = goals().map((place) =>
    menuItem(esc(folders[place].name), 'files:send-to', `${kind}=${ref}=${place}`, {
      icon: markOf(place) ?? '',
      disabled: refs.every((one) => holderOf(one) === place),
    }),
  );
  const other = menuItem('Another Folder…', 'files:send-to', `${kind}=${ref}=`);
  return submenu(label, rows.join('') + line + other, { disabled });
}

/** `fixed` says that the items have to stay where they are. */
export function moreRows(ref, refs, fixed) {
  const items = refs.map(findItem);
  if (items.some((item) => !item || item.kind === 'app')) return '';
  return (
    menuItem(refs.length > 1 ? 'Copy Paths' : 'Copy Path', 'files:copy-path', ref, {
      keys: '⌥⌘C',
    }) +
    goalMenu('Move to', 'move', ref, refs, fixed) +
    goalMenu('Copy to', 'copy', ref, refs, false)
  );
}

/** For a folder, or for the place where the menu was opened. */
export const terminalRow = (place) =>
  folders[place]?.path === undefined && system
    ? ''
    : menuItem('Open Terminal Here', 'files:terminal', place, { icon: 'terminal' });

/* ---------- The clipboard ---------- */

/** Tells other apps which files were copied here. */
export function shareFiles(refs) {
  const paths = refs.map((ref) => findItem(ref)?.path).filter(Boolean);
  if (system && paths.length) call('files.toClipboard', paths).catch(() => {});
}

/**
 * What another app left on the clipboard since the last file was copied here: { kind, refs }, or
 * null when the files from here are still the newest.
 */
export async function fromOthers() {
  if (!system) return null;
  const { kind, paths = [] } = await call('files.fromClipboard').catch(() => ({ kind: 'ours' }));
  if (!kind || kind === 'ours') return null;
  const refs = await findByPaths(paths);
  return { kind, refs: refs.filter(Boolean) };
}

export const pasteAsFile = (place, batch) =>
  createFile(place, (path) => call('files.paste', path), batch);

async function copyPaths(paths) {
  try {
    if (system) await call('files.copyPaths', paths);
    else await navigator.clipboard.writeText(paths.map(writtenPath).join('\n'));
    const what = paths.length > 1 ? `${paths.length} paths were` : 'The path was';
    notify('files', 'Copied', `${what} copied. You can paste it anywhere.`);
  } catch ({ message }) {
    notify('files', 'The path was not copied', message);
  }
}

/** The terminal opens in the folder. The sample one only opens. */
function openTerminal(place) {
  if (!system) return runAction('window:open', 'terminal');
  return call('files.terminal', folders[place].path).catch(({ message }) =>
    notify('files', 'Terminal', message),
  );
}

/** `put(refs, place, kind)` moves or copies, as in files.js. */
export function initMore({ targets, put, place }) {
  registerActions({
    /** For what is chosen, or for a folder in the path bar and in the sidebar. */
    'files:copy-path': (value) => {
      if (folders[value]) return copyPaths([folderPath(value)]);
      const refs = targets(value).filter((one) => findItem(one) && placeOf(one) !== 'trash');
      if (refs.length) copyPaths(refs.map(pathOf));
    },
    'files:terminal': (value) => openTerminal(value || place()),
    'files:send-to': async (value) => {
      const [kind, ref, goal] = value.split('=');
      const refs = targets(ref);
      if (goal) return put(refs, goal, kind);
      const holder = holderOf(ref) ?? 'home';
      const start = diskOf(holder)?.readOnly ? 'downloads' : holder;
      const from = parentOf(start) ?? start;
      const chosen = await chooseFolder(
        system ? folderPath(from) : from,
        kind === 'move' ? 'Move Here' : 'Copy Here',
      );
      const to = chosen === null ? null : system ? placeAt(chosen) : chosen;
      if (to) put(refs, to, kind);
    },
  });
}
