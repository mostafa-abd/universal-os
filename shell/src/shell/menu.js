/** Markup shared by the menu bar menus and the context menus. */
import { esc, on } from '../core/dom.js';
import { menuKeys } from '../core/shortcuts.js';
import { symbol } from '../art/icons.js';

const check = `<i class="check">${symbol('check', 2.8)}</i>`;

/**
 * `keys` is written the way it is shown, such as ⇧⌘N. The same text is the shortcut itself. When
 * the user has changed the shortcut, the row has the new keys.
 */
export const item = (label, action, value = '', { keys = '', ...more } = {}) =>
  row(label, action, value, menuKeys(action, value, keys), more);

/** `isOwn` says that a person gave the name, so it is not translated. */
const row = (label, action, value, keys, { disabled, icon, checked, isOwn }) =>
  `<button role="menuitem" ${on(action, value)} ${keys ? `data-keys="${esc(keys)}"` : ''} ${disabled ? 'disabled' : ''}>${checked ? check : ''}${icon ? `<i>${symbol(icon, 2)}</i>` : ''}<span${isOwn ? ' translate="no"' : ''}>${label}</span>${keys ? `<kbd>${esc(keys)}</kbd>` : ''}</button>`;

/** A row that opens another menu beside it. See submenu.js. */
export const submenu = (label, items, { disabled = false, icon = '' } = {}) =>
  `<button role="menuitem" aria-haspopup="menu" data-sub ${disabled ? 'disabled' : ''}>${icon ? `<i>${symbol(icon, 2)}</i>` : ''}<span>${label}</span>${symbol('chevron', 2.6)}</button><template>${items}</template>`;

export const line = '<hr>';
