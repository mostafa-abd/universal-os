/**
 * Folders with a password, as the bridge knows them, see system/src/vault/mod.rs. The files are
 * encrypted on the disk. The page only asks, and forgets a password as soon as it was sent.
 */
import { call, system } from '../core/system.js';

/** What the list of a closed folder answers instead of files. */
export const CLOSED = 'This folder is locked. First unlock it with its password';

/** When an open folder closes by itself. Every one also closes when the session ends. */
export const stays = [
  ['lock', 'Until the screen locks'],
  ['5', '5 minutes without use'],
  ['15', '15 minutes without use'],
  ['60', '1 hour without use'],
  ['close', 'Until I lock it'],
];
/** A menu knows words only, and the bridge takes minutes as a number. */
export const stayFor = (choice) => (/^\d+$/.test(choice) ? Number(choice) : choice);

/** `problem` says why the list did not come. The folders are then those of the last time. */
let state = { here: true, folders: [], work: null, problem: '' };
const listeners = [];

export const vaults = () => state;
export const onVaultsChange = (listener) => listeners.push(listener);

const isAt = (path, top) => path === top || Boolean(path?.startsWith(`${top}/`));
/** The folder with a password that a path is, or lies in. */
export const vaultAround = (path) =>
  state.folders
    .filter((folder) => isAt(path, folder.path))
    .sort((a, b) => b.path.length - a.path.length)[0] ?? null;
export const isLockedAt = (path) => vaultAround(path)?.state === 'locked';
export const vaultAt = (path) => state.folders.find((folder) => folder.path === path) ?? null;

/** Asks again. Answers with what is new since the last time: the folders that closed. */
export async function loadVaults() {
  if (!system) return { closed: [], news: [] };
  const { news = [], ...list } = await call('vault.list').catch(({ message }) => ({
    ...state,
    problem: message,
  }));
  const next = { problem: '', ...list };
  const isOpen = (path) => next.folders.some((one) => one.path === path && one.state === 'open');
  const closed = state.folders.filter((one) => one.state === 'open' && !isOpen(one.path));
  state = next;
  listeners.forEach((listener) => listener());
  return { closed: closed.map(({ path }) => path), news };
}

export function setWork(work) {
  state = { ...state, work };
}

/** What is wrong with a new password for a folder, or an empty text. The bridge checks it too. */
export function problemWithNew(password, again) {
  if ([...password].length < 8) return 'The password needs at least 8 characters.';
  if (password !== again) return 'The two passwords are not the same.';
  return '';
}

/** Folders of the system cannot get a password, so their menu does not offer it. */
const OF_THE_SYSTEM = ['', 'Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos'];
export const canLock = (path) =>
  typeof path === 'string' && !path.startsWith('/') && !OF_THE_SYSTEM.includes(path);
