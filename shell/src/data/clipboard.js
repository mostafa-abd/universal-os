/**
 * What was copied lately. The computer keeps it, see system/src/clipboard.rs. In a browser this page
 * knows only what was copied in it.
 */
import { onPrefChange, prefs } from '../core/prefs.js';
import { call, onSystem, system } from '../core/system.js';

const MOST = 25;
const listeners = [];
let own = [];
let nextId = 1;

export const onClipboard = (listener) => listeners.push(listener);
const changed = () => listeners.forEach((listener) => listener());

/** The same thing again only moves to the front. Pinned things are not counted. */
export function addCopy(list, text, id) {
  if (!text.trim()) return list;
  const old = list.find((one) => one.text === text);
  const thing = old ?? { id, kind: 'text', text, length: [...text].length, names: [] };
  let count = 0;
  return [thing, ...list.filter((one) => one !== old)].filter(
    (one) => one.pinned || ++count <= MOST,
  );
}

const pretend = {
  list: () => own,
  pin: (id, pinned) => (own = own.map((one) => (one.id === id ? { ...one, pinned } : one))),
  remove: (id) => (own = own.filter((one) => one.id !== id)),
  clear: () => (own = own.filter((one) => one.pinned)),
};
const ask = async (name, ...args) =>
  system ? call(`clipboard.${name}`, ...args) : pretend[name](...args);

export const copies = () => ask('list');
export const pinCopy = (id, isOn) => ask('pin', id, isOn);
export const removeCopy = (id) => ask('remove', id);
export const clearCopies = () => ask('clear');
export const textOf = (id) => own.find((one) => one.id === id)?.text ?? '';

/** `tell` hears of changed settings, and tells the system about them. */
export function initClipboard(tell = () => {}) {
  onSystem('clipboard', changed);
  onPrefChange((key) => {
    if (key !== 'clipboardHistory') return;
    if (!prefs.clipboardHistory) pretend.clear();
    if (system) tell(key);
    changed();
  });
  if (system) call('clipboard.keep', prefs.clipboardHistory).catch(() => {});
  if (system) return;
  for (const kind of ['copy', 'cut'])
    document.addEventListener(kind, ({ target }) => {
      if (!prefs.clipboardHistory || target.type === 'password') return;
      const { selectionStart, selectionEnd, value } = target;
      const text = value?.slice(selectionStart, selectionEnd) || String(getSelection());
      own = addCopy(own, text, nextId++);
      changed();
    });
}
