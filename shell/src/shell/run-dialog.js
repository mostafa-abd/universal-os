/** "Run", as on Windows: opens apps, folders, settings and pages by name. It runs no commands. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { appName } from '../data/apps.js';
import { allApps, wordsOf } from '../data/launcher.js';
import { settingsPanes } from '../data/settings-panes.js';
import { showContextMenu } from './context-menu.js';
import { item, line, submenu } from './menu.js';
import { notify } from './notifications.js';
import { closeLayer, closePopovers, layerIsOpen, openLayer } from './overlays.js';

/** Names from Windows, and what does the same here. */
const app = (id) => ['launch', id];
const pane = (id) => ['settings:open', id];
const known = {
  notepad: app('editor'),
  write: app('writer'),
  wordpad: app('writer'),
  winword: app('writer'),
  excel: app('tables'),
  powerpnt: app('slides'),
  calc: app('calculator'),
  cmd: app('terminal'),
  powershell: app('terminal'),
  pwsh: app('terminal'),
  wt: app('terminal'),
  bash: app('terminal'),
  taskmgr: app('activity'),
  perfmon: app('activity'),
  resmon: app('activity'),
  explorer: app('files'),
  finder: app('files'),
  snippingtool: app('screenshot'),
  cleanmgr: app('cleaner'),
  iexplore: app('browser'),
  msedge: app('browser'),
  chrome: app('browser'),
  safari: app('browser'),
  wmplayer: app('player'),
  control: app('settings'),
  'ms-settings:': app('settings'),
  sysdm: pane('general'),
  winver: ['window:open', 'about'],
  msinfo32: ['window:open', 'about'],
  dxdiag: pane('drivers'),
  devmgmt: pane('drivers'),
  ncpa: pane('network'),
  inetcpl: pane('network'),
  mmsys: pane('sound'),
  sndvol: pane('sound'),
  desk: pane('displays'),
  main: pane('pointer'),
  powercfg: pane('power'),
  access: pane('accessibility'),
  utilman: pane('accessibility'),
  osk: pane('accessibility'),
  firewall: pane('privacy'),
  netplwiz: pane('users'),
  lusrmgr: pane('users'),
  appwiz: ['launcher', ''],
  logoff: ['lock', ''],
  shutdown: ['power:ask-off', ''],
};
const places = ['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos'];

/**
 * What the words mean: { run } with an action, { page } with an address, { path } inside the home
 * folder or absolute, or null.
 */
export function meaningOf(text, { apps = [], panes = settingsPanes } = {}) {
  const words = text.trim().replace(/^"(.*)"$/, '$1');
  const small = words.toLowerCase();
  if (!words) return null;
  const plain = small.replace(/\.(exe|msc|cpl)$/, '');
  if (Object.hasOwn(known, plain)) return { run: known[plain] };

  if (/^https?:\/\/\S+$/i.test(words)) return { page: words };
  if (
    /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(words) &&
    !words.includes('\\')
  )
    return { page: `https://${words}` };

  const path = words.replace(/^(%userprofile%|shell:|~|\$HOME)[\\/]?/i, './').replaceAll('\\', '/');
  if (path.startsWith('./')) return { path: path.slice(2).replace(/\/$/, '') };
  if (path.startsWith('/')) return { path };
  const place = places.find((one) => one === small);
  if (place) return { path: place[0].toUpperCase() + place.slice(1) };

  const named = (name) => name.toLowerCase() === small;
  const id =
    apps.find((one) => named(appName(one))) ??
    apps.find((one) => appName(one).toLowerCase().startsWith(small)) ??
    apps.find((one) => wordsOf(one).split(' ').includes(small));
  if (id) return { run: app(id) };
  const found = panes.find(({ name }) => name.toLowerCase().includes(small));
  return found ? { run: pane(found.id) } : null;
}

/** The last words, for this session only. */
let last = '';

function open() {
  if (layerIsOpen() && $('.run-dialog')) return closeLayer();
  closePopovers();
  openLayer(
    `<form class="dialog run-dialog glass thick" role="dialog" aria-label="Run"><h2>Run</h2><p>The name of an app, a folder, a setting or a web address.</p><input id="run-words" aria-label="Open" value="${esc(last)}" autocomplete="off" spellcheck="false" autocapitalize="off"><small role="status"></small><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Open</button></div></form>`,
    { above: true },
  );
  $('#run-words').select();
}

async function run(form) {
  const words = $('input', form).value;
  const meaning = meaningOf(words, { apps: allApps() });
  if (!meaning) {
    if (words.trim())
      $('small', form).textContent = `Nothing with the name “${words.trim()}” was found.`;
    return $('input', form).select();
  }
  last = words;
  closeLayer();
  if (meaning.run) return runAction(...meaning.run);
  if (meaning.page)
    return system
      ? call('web.open', meaning.page).catch(({ message }) =>
          notify('browser', 'The page did not open', message),
        )
      : runAction('launch', 'browser');
  runAction('files:open-path', meaning.path);
}

/** The menu of Windows key + X: what looks after the computer. */
const quickItems = () =>
  item('Installed Apps', 'launcher') +
  item('Power &amp; Lock', 'settings:open', 'power') +
  item('Drivers', 'settings:open', 'drivers') +
  item('Network', 'settings:open', 'network') +
  item('Displays', 'settings:open', 'displays') +
  item('About This Computer', 'window:open', 'about') +
  line +
  item('Terminal', 'dock:open', 'terminal') +
  item('Activity', 'window:open', 'activity') +
  item('Cleaner', 'window:open', 'cleaner') +
  item('System Settings…', 'window:open', 'settings') +
  line +
  item('Files', 'window:open', 'files') +
  item('Search…', 'search') +
  item('Run…', 'run:open') +
  line +
  submenu(
    'Screen Tools',
    item('Copy Text or QR Code', 'capture:text') +
      item('Copy a Color', 'capture:color') +
      item('Measure', 'capture:ruler') +
      item('Screenshot…', 'capture:tools'),
  ) +
  submenu(
    'Shut Down or Lock',
    item('Lock Screen', 'lock') +
      item('Sleep', 'power:sleep') +
      item('Restart…', 'power:ask-restart') +
      item('Shut Down…', 'power:ask-off'),
  ) +
  item('Desktop', 'desktop:show');

function quickMenu() {
  const dock = $('#dock').getBoundingClientRect();
  showContextMenu(8, dock.top > innerHeight / 2 ? dock.top - 8 : innerHeight - 8, quickItems());
}

export function initRunDialog() {
  registerActions({ 'run:open': open, 'quick-menu': quickMenu });
  document.addEventListener('submit', (event) => {
    if (!event.target.matches?.('.run-dialog')) return;
    event.preventDefault();
    run(event.target);
  });
}
