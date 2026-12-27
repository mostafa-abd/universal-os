import { runAction } from '../core/actions.js';
import { $ } from '../core/dom.js';
import { exactKeysOf, isEngineKey, keysOf } from '../core/keys.js';
import { prefs } from '../core/prefs.js';
import { actionFor, isLogoKey, shownKeys } from '../core/shortcuts.js';
import { system } from '../core/system.js';
import { isAlone } from './alone.js';
import { flashTitle } from './menu-bar.js';
import { menusOf, typing } from './menus.js';
import { layerIsOpen } from './overlays.js';
import { getActive } from './windows.js';

/** Finds the menu row with these keys. A disabled row keeps its keys to itself. */
function findRow(keys) {
  const holder = document.createElement('template');
  for (const [name, html] of Object.entries(menusOf(getActive()))) {
    if (!html.includes(keys)) continue;
    holder.innerHTML = html;
    const row = holder.content.querySelector(`[data-keys="${CSS.escape(keys)}"]`);
    if (row) return { name, row };
  }
  return null;
}

const isPlainControl = (keys) => prefs.keyStyle === 'windows' && /^⌃⇧?[^⌥⌘]+$/.test(keys);

/** Whoever knows Windows presses Ctrl. Text fields do their part of it by themselves. */
function findWindowsRow(keys) {
  if (!isPlainControl(keys)) return null;
  const found = findRow(keys.replace('⌃', '').replace(/^⇧?/, '$&⌘'));
  if (!found || ['system', 'app'].includes(found.name)) return null;
  // Some apps have an undo or a copy of their own, which works when nobody types.
  if (found.row.dataset.action === 'edit' && (typing() || found.row.disabled)) return null;
  return found;
}

function onKey(event) {
  if (event.defaultPrevented || event.getModifierState('AltGraph')) return;
  const [exact, keys] = [exactKeysOf(event), keysOf(event)];
  if (!exact) return;
  if (document.body.classList.contains('locked') || isAlone() || !$('#power').hidden) return;
  // Alt is no Windows key for what only that one does.
  const isLogo = keys && keys !== exact && isLogoKey(keys);
  const direct = actionFor(exact) ?? (keys && !isLogo && actionFor(keys));
  if (direct) {
    event.preventDefault();
    if (!event.repeat) runAction(...direct);
    return;
  }
  // Whoever types deletes a word or a line with these, and never a message or a file.
  if (typing() && /[⌫⌦]$/.test(exact)) return;
  // In Files the same keys pick a view, and its menu says so.
  const place = keys?.match(/^⌘([1-9])$/)?.[1];
  if (place && ['browser', 'terminal'].includes(getActive())) {
    event.preventDefault();
    return runAction('tabs:at', place);
  }
  // Without ⌃, ⌥ or ⌘ it is typing, except for keys such as F5.
  const isTyping = !/[⌃⌥⌘]/.test(exact) && !/^⇧?F\d/.test(exact);
  const found =
    (!isTyping && findRow(exact)) || (keys && (findRow(shownKeys(keys)) ?? findWindowsRow(exact)));
  // Text fields do these by themselves.
  if (!found || (found.row.dataset.action === 'edit' && isPlainControl(exact))) return;
  event.preventDefault();
  const { name, row: chosen } = found;
  const covered = layerIsOpen() || document.body.classList.contains('overview');
  if (chosen.disabled || (covered && name !== 'Edit')) return;
  flashTitle(name);
  runAction(chosen.dataset.action, chosen.dataset.value, chosen);
}

export function initShortcuts() {
  document.addEventListener('keydown', onKey);
  // After everybody else who may want the key.
  if (system) addEventListener('keydown', (event) => isEngineKey(event) && event.preventDefault());
}
