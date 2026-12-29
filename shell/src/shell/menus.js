/** What the menus in the menu bar hold. Each app adds its own, see `menus()` in the apps. */
import { installed, system as onComputer } from '../core/system.js';
import { appName } from '../data/apps.js';
import { isReal } from '../data/real-apps.js';
import { appOf, systemApps } from '../data/system-apps.js';
import { item, line, submenu } from './menu.js';
import { realMenus } from './real-menus.js';
import { servicesMenu } from './services.js';
import { deskItems } from './snap.js';
import { writingRows } from './insert-panel.js';
import { frontApp } from './real-windows.js';
import { hasTabs, tabBarShows, tabCount } from './tabs.js';
import { onWindowsChange, windowName, windows } from './windows.js';

const TEXT = 'input:not([type=range], [type=checkbox], [type=radio]), textarea, [contenteditable]';
export const typing = () => Boolean(document.activeElement?.matches(TEXT));

let appMenus = () => ({});
export const setAppMenus = (provider) => (appMenus = provider);

const recent = [];
export const addRecent = (window) => {
  const id = appOf(window);
  if (!id || systemApps[id]?.hidden || recent[0] === id) return;
  recent.splice(0, recent.length, ...[id, ...recent.filter((other) => other !== id)].slice(0, 8));
};
onWindowsChange(addRecent);

const recentItems = () =>
  recent.map((id) => item(appName(id), 'dock:open', id)).join('') +
  line +
  item('Clear Menu', 'menu:forget');

const system = () =>
  item('About This Computer', 'window:open', 'about', { icon: 'laptop' }) +
  line +
  item('System Settings…', 'window:open', 'settings', { icon: 'cog' }) +
  item('u store', 'window:open', 'store', { icon: 'bag' }) +
  line +
  submenu('Recent Items', recentItems(), { disabled: !recent.length }) +
  line +
  item('Force Quit…', 'force-quit', '', { keys: '⌥⌘⎋' }) +
  line +
  item('Sleep', 'power:sleep') +
  item('Restart…', 'power:ask-restart') +
  item('Shut Down…', 'power:ask-off') +
  line +
  item('Lock Screen', 'lock', '', { keys: '⌃⌘Q' }) +
  (installed ? item('Switch User…', 'people:switch') + item('Sign Out…', 'people:ask-leave') : '');

function app(id, own) {
  const shown = appOf(id ?? 'files');
  const name = appName(shown);
  const others = [...windows].some(
    ([key, win]) => appOf(key) !== appOf(id) && !win.away && !win.minimized,
  );
  const hidden = [...windows.values()].some((win) => win.away);
  return (
    item(`About ${name}`, 'window:open', 'about') +
    line +
    item('Settings…', 'window:open', 'settings', { keys: '⌘,', icon: 'cog' }) +
    line +
    (own.app ? own.app + line : '') +
    servicesMenu(own.services) +
    line +
    item(`Hide ${name}`, 'window:hide', id ?? '', { keys: '⌘H', disabled: !id }) +
    item('Hide Others', 'window:hide-others', id ?? '', { keys: '⌥⌘H', disabled: !others }) +
    item('Show All', 'window:show-all', '', { disabled: !hidden }) +
    // Files always runs, because the desktop belongs to it.
    (shown === 'files' ? '' : line + item(`Quit ${name}`, 'window:close', id, { keys: '⌘Q' }))
  );
}

function file(id, own) {
  const many = tabCount(id) > 1;
  return (
    (own.File ? own.File + line : '') +
    (many
      ? item('Close Tab', 'tabs:close-front', id, { keys: '⌘W' }) +
        item('Close Window', 'window:close', id, { keys: '⇧⌘W' })
      : item('Close Window', 'window:close', id ?? '', { keys: '⌘W', disabled: !id }))
  );
}

/**
 * An app names in `edits` what it does by itself when nobody types, such as "undo", and gives rows
 * that belong below Select All in `selection`.
 */
function edit(own) {
  const isTyping = typing();
  const disabled = !isTyping;
  const row = (label, command, keys) =>
    item(label, 'edit', command, {
      keys,
      disabled: !isTyping && !own.edits?.includes(command),
    });
  return (
    ((!isTyping && own.undo) || row('Undo', 'undo', '⌘Z')) +
    ((!isTyping && own.redo) || row('Redo', 'redo', '⇧⌘Z')) +
    line +
    row('Cut', 'cut', '⌘X') +
    row('Copy', 'copy', '⌘C') +
    row('Paste', 'paste', '⌘V') +
    item('Paste as Plain Text', 'paste:plain', '', { keys: '⌃⌥⌘V', disabled }) +
    row('Delete', 'delete', '') +
    row('Select All', 'selectAll', '⌘A') +
    ((!isTyping && own.selection) || '') +
    line +
    writingRows() +
    (own.Edit ? line + own.Edit : '')
  );
}

const view = (id, own) =>
  (own.View ? own.View + line : '') +
  (hasTabs(id)
    ? item(`${tabBarShows(id) ? 'Hide' : 'Show'} Tab Bar`, 'tabs:bar', id, {
        keys: '⇧⌘T',
        disabled: tabCount(id) > 1,
      }) +
      item('Show All Tabs', 'tabs:overview', id, { keys: '⇧⌘\\' }) +
      line
    : '') +
  item(`${windows.get(id)?.full ? 'Exit' : 'Enter'} Full Screen`, 'window:zoom', id ?? '', {
    keys: '⌃⌘F',
    icon: 'max',
    disabled: !id,
  });

function windowMenu(id) {
  const disabled = !id;
  const tile = (label, zone) => item(label, 'window:tile', `${id}=${zone}`);
  const move =
    tile('Left', 'left') +
    tile('Right', 'right') +
    tile('Top', 'top') +
    tile('Bottom', 'bottom') +
    line +
    tile('Top Left', 'topLeft') +
    tile('Top Right', 'topRight') +
    tile('Bottom Left', 'bottomLeft') +
    tile('Bottom Right', 'bottomRight') +
    line +
    tile('Left Third', 'leftThird') +
    tile('Middle Third', 'middleThird') +
    tile('Right Third', 'rightThird') +
    line +
    tile('Return to Previous Size', '');
  const list = [...windows]
    .filter(([key]) => !systemApps[appOf(key)]?.hidden)
    .map(([key]) => item(windowName(key), 'window:show', key, { checked: key === id }))
    .join('');
  return (
    item('Minimize', 'window:minimize', id ?? '', { keys: '⌘M', disabled }) +
    item('Fill', 'window:tile', `${id}=fill`, { disabled }) +
    item('Center', 'window:center', id ?? '', { disabled }) +
    line +
    submenu('Move &amp; Resize', move, { disabled }) +
    submenu('Move to Desktop', id ? deskItems(id) : '', { disabled }) +
    (tabCount(id) > 1
      ? line +
        item('Show Previous Tab', 'tabs:step', '-1', { keys: '⌃⇧⇥' }) +
        item('Show Next Tab', 'tabs:step', '1', { keys: '⌃⇥' }) +
        item('Show All Tabs', 'tabs:overview', id)
      : '') +
    (list ? line + list : '')
  );
}

const help = () =>
  item('Search', 'search', '', { keys: '⌘Space' }) +
  item('What Do You Want to Do?', 'window:open', 'tips') +
  item('Keyboard Shortcuts', 'settings:open', 'keyboard') +
  line +
  (onComputer
    ? item('Get Apps', 'window:open', 'store')
    : item('Try Installing a Windows App', 'files:go', 'downloads')) +
  line +
  item('Report a Problem…', 'report:open');

/** The menus of the app in front, in order: { File: '<markup>', … }. */
export function menusOf(id) {
  // Office has a page here and windows of its own.
  if (id && (isReal(id) || id === frontApp()))
    return { system: system(), ...realMenus(id), Help: help() };
  const own = appMenus(appOf(id ?? 'files'));
  return {
    system: system(),
    app: app(id, own),
    [own.fileName ?? 'File']: file(id, own),
    Edit: edit(own),
    ...own.beforeView,
    View: view(id, own),
    ...own.afterView,
    Window: windowMenu(id),
    Help: help(),
  };
}

export const forgetRecent = () => recent.splice(0);
