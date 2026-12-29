/** Which keys a shortcut has: the standard ones, or those that the user chose in Settings. */
import { findShortcut, shortcuts } from '../data/shortcuts.js';
import { hasAppleKeyboard } from './keys.js';
import { prefs } from './prefs.js';

const MODIFIERS = '⌃⌥⇧⌘';

/** Splits ⇧⌘N into { held: '⇧⌘', key: 'N' }. */
export function split(keys) {
  const held = keys.match(/^[⌃⌥⇧⌘]*/)[0];
  return { held, key: keys.slice(held.length) };
}

/** ⇧⌘N as single keys. */
export const partsOf = (keys) => {
  const { held, key } = split(keys);
  return [...held, key].filter(Boolean);
};

export const isChanged = (id) => Object.hasOwn(prefs.shortcuts, id);

const inWindowsStyle = () => prefs.keyStyle === 'windows' && !hasAppleKeyboard;

/** The keys that it has as long as nobody changes them. */
export const standardKeys = (id) => {
  const { keys, windows, mac } = findShortcut(id);
  return [...keys, ...(inWindowsStyle() ? windows : mac)];
};

/** The keys that Settings changes. */
export const mainKeys = (id) => (isChanged(id) ? prefs.shortcuts[id] : standardKeys(id));

/**
 * In the Windows style some keys with the Windows key do in every app what they do in Windows. A
 * menu row with the same keys then has others, see `shownKeys`.
 */
export const isLogoKey = (keys) =>
  inWindowsStyle() &&
  shortcuts.some(({ id, windows }) => windows.includes(keys) && mainKeys(id).includes(keys));

/** The keys of a menu row: with Ctrl instead of such a key, or with Alt where Ctrl does something. */
export function shownKeys(keys) {
  if (!isLogoKey(keys)) return keys;
  const { held, key } = split(keys);
  const instead = (sign) => ordered(held.replace('⌘', sign)) + key;
  return actionFor(instead('⌃')) ? instead('⌥') : instead('⌃');
}

/** Whether the user gave these keys to something. That wins over the standard keys inside the shell. */
const isTaken = (keys) =>
  Object.values(prefs.shortcuts).some((list) => list.includes(keys)) ||
  prefs.ownShortcuts.some((own) => own.keys === keys);

/** More standard keys, which work until the user changes the shortcut or takes them. */
export const insideKeys = (id) =>
  isChanged(id) ? [] : findShortcut(id).inside.filter((keys) => !isTaken(keys));

export const keysFor = (id) => [...mainKeys(id), ...insideKeys(id)];

/** What the row of a menu shows. `keys` are the standard ones that its app gives it. */
export function menuKeys(action, value, keys) {
  if (!keys) return keys;
  const fits = ({ run, rows, also, keys: standard, windows, mac, inside }) =>
    [...standard, ...windows, ...mac, ...inside].includes(keys) &&
    (rows?.includes(action) ||
      also === action ||
      (run?.[0] === action && (run.length < 2 || run[1] === String(value))));
  const found = shortcuts.find(fits);
  const shown = found?.above ? (one) => one : shownKeys;
  if (!found || keysFor(found.id).includes(keys)) return shown(keys);
  const place = found.also === action ? 0 : Math.max(0, found.keys.indexOf(keys));
  return shown(mainKeys(found.id)[place] ?? '');
}

/** The action for keys that belong to no menu, or null. */
export function actionFor(keys) {
  const own = prefs.ownShortcuts.find((one) => one.keys === keys);
  if (own) return ['input:own', own.id];
  const has = ({ id, above, run }) => run && (above ? keysFor(id) : insideKeys(id)).includes(keys);
  return shortcuts.find(has)?.run ?? null;
}

/* ---------- Choosing keys ---------- */

const FREE =
  /^(F\d+|Print|Pause|ScrollLock|Menu|Mute|Play|(Volume|Brightness)(Up|Down)|(Next|Last)Track|(Airplane|WiFi|Bluetooth)Key|KeyLight(Up|Down)?|(Calculator|Files|Computer|Mail|Home|Search|Music)Key)$/;

/** Says why these keys cannot be a shortcut, or returns ''. `one` is the shortcut they are for. */
export function whyNot(keys, one = {}) {
  const { held, key } = split(keys);
  if (!key) {
    if (one.held && ['⌥⇧', '⌃⇧', '⌃⌥'].includes(held)) return '';
    if (one.above && keys === '⌘' && prefs.keyStyle === 'windows') return '';
    return 'Press one more key, such as a letter.';
  }
  if (keys === '⌃⌥⌫') return 'These keys restart the desktop when it does not respond.';
  if (held === '⌃⌥' && /^F([1-9]|1[0-2])$/.test(key)) return 'These keys open the text console.';
  if (!/[⌃⌥⌘]/.test(held) && !FREE.test(key))
    return 'Also hold ⌃, ⌥ or ⌘. Otherwise you could no longer type this key.';
  return '';
}

/** Keys that nearly every app has for itself, with what they do there. */
const COMMON = {
  A: 'Select All',
  C: 'Copy',
  F: 'Find',
  S: 'Save',
  T: 'New Tab',
  V: 'Paste',
  W: 'Close Tab',
  X: 'Cut',
  Z: 'Undo',
};

/** Who has these keys already: [{ id, name }]. Without an id it is what all apps do with them. */
export function ownersOf(keys, id) {
  const mine = findShortcut(id);
  // A menu row leaves a key of the Windows key to what works above every app.
  const isLogo = isLogoKey(keys) || (inWindowsStyle() && mine?.windows.includes(keys));
  const isAbove = mine ? Boolean(mine.above) : true;
  const meets = (other) =>
    (!mine?.app || !other.app || mine.app === other.app) &&
    !(isLogo && Boolean(other.above) !== isAbove);
  const taken = shortcuts
    .filter((other) => other.id !== id && meets(other) && keysFor(other.id).includes(keys))
    .map(({ id: other, name }) => ({ id: other, name }));
  const own = prefs.ownShortcuts
    .filter((other) => other.id !== id && other.keys === keys)
    .map(({ id: other, name }) => ({ id: other, name }));
  const { held, key } = split(keys);
  const forApps = prefs.keyStyle === 'windows' ? '⌃' : '⌘';
  const common = held === forApps && COMMON[key] && (!mine || mine.above);
  return [...taken, ...own, ...(common ? [{ id: null, name: COMMON[key] }] : [])];
}

/** The changed shortcuts and the own ones after `id` got `keys`. Others that had them lose them. */
export function withKeys(id, keys) {
  const next = { shortcuts: { ...prefs.shortcuts }, ownShortcuts: [...prefs.ownShortcuts] };
  const owners = new Set(keys.flatMap((one) => ownersOf(one, id).map((owner) => owner.id)));
  for (const other of owners) {
    // Keys that only work inside the shell go to the new owner by themselves.
    if (!findShortcut(other) || !mainKeys(other).some((one) => keys.includes(one))) continue;
    next.shortcuts[other] = mainKeys(other).filter((one) => !keys.includes(one));
  }
  next.ownShortcuts = next.ownShortcuts.map((one) =>
    one.id === id
      ? { ...one, keys: keys[0] ?? '' }
      : owners.has(one.id)
        ? { ...one, keys: '' }
        : one,
  );
  const standard = findShortcut(id);
  if (standard) {
    if (standardKeys(id).join() === keys.join()) delete next.shortcuts[id];
    else next.shortcuts[id] = keys;
  }
  return next;
}

/** What the compositor passes on: [{ on: '⌘Space', do: 'search' }]. */
export function systemKeys() {
  const pairs = shortcuts
    .filter(({ above, held }) => above && !held)
    .flatMap(({ id }) => mainKeys(id).map((one) => ({ on: one, do: id })));
  const own = prefs.ownShortcuts
    .filter(({ keys }) => keys)
    .map(({ id, keys }) => ({ on: keys, do: id }));
  // Keys can only do one thing. What the user made comes first.
  const seen = new Set();
  return [...own, ...pairs].filter(({ on }) => !seen.has(on) && seen.add(on));
}

/** ⌃⌥⇧⌘ in this order, whatever the order in which they were pressed. */
export const ordered = (held) => [...MODIFIERS].filter((one) => held.includes(one)).join('');
