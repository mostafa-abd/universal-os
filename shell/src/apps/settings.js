import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { defaults, isDark, prefs, setPref } from '../core/prefs.js';
import { keysFor } from '../core/shortcuts.js';
import { installed, system } from '../core/system.js';
import { folderColors, symbol } from '../art/icons.js';
import { getWallpaper, hasOwnWallpaper, thumbnail, wallpapers } from '../art/wallpapers.js';
import { deviceNames, memoryOptions } from '../data/catalog.js';
import { iconFor } from '../data/apps.js';
import { adminFields, adminLine, isForAdmins } from '../data/admin-only.js';
import { settingsPanes } from '../data/settings-panes.js';
import { accents } from '../shell/appearance.js';
import { cornerActions, corners } from '../shell/hot-corners.js';
import { closeForWindow } from '../shell/overlays.js';
import { openWindow, renderWindow, windows } from '../shell/windows.js';
import { initDevice } from '../shell/device.js';
import { hueOfPerson, initialsOf, knownAccount, loadAccount } from '../shell/account.js';
import { face } from '../shell/face.js';
import { accessPanes, initAccessPanes, openAccessPane } from './access-pane.js';
import { usersPane } from './account-pane.js';
import { defaultsPane } from './defaults-pane.js';
import { capturePane } from './capture-pane.js';
import { initPlaces, openPlacesPane, placesPane } from './places-pane.js';
import { devicePanes, initDevicePanes, openDevicePane } from './device-panes.js';
import { initPointerMenus } from './pointer-pane.js';
import { updatesPane } from './updates-pane.js';
import { backupPane } from './backup-pane.js';
import { menuBarPane } from './menu-bar-pane.js';
import { initMorePanes, morePanes, openMorePane, realPanes } from './more-panes.js';
import { driversPane } from './drivers-pane.js';
import { filesPane, initFindingPanes, searchPane } from './finding-panes.js';
import { focusPane, initFocusPane } from './focus-pane.js';
import {
  initLookPane,
  lockPictureRows,
  saverPane,
  themeTimes,
  wallpaperChange,
} from './look-pane.js';
import { initTextPane, textPane } from './text-pane.js';
import { drawSample, initNotificationsPane, notificationsPane } from './notifications-pane.js';
import { initPhonePane, phonePane } from './phone-pane.js';
import { initLocksPart } from './privacy-locks.js';
import { initKeyboardPane, keyboardPanes, openKeyboardPane } from './keyboard-pane.js';
import { keycaps } from './keys-recorder.js';
import { initMouseButtons, openMouseButtons } from './mouse-buttons.js';
import { pointerPane } from './pointer-pane.js';
import { powerPane } from './power-pane.js';
import { familyPane, initFamilyPane, openFamilyPane } from './family-pane.js';
import { iconsPane, initIconsPane } from './icons-pane.js';
import { initLettersPane, lettersPane } from './letters-pane.js';
import { initRegionPane, regionPane } from './region-pane.js';
import { fillRows } from './fill-pane.js';
import {
  group,
  heading,
  intro,
  paneIcon,
  row,
  select,
  slider,
  toggle,
  value,
} from './settings-rows.js';
import { initTimePane, timePane } from './time-pane.js';
import { toolGroup } from './ui.js';

/** What "Original look" puts back. */
const LOOK = [
  'accent',
  'accentHue',
  'accentShade',
  'glass',
  'sidebarGlass',
  'windowTint',
  'reduceGlass',
  'highlight',
  'iconStyle',
  'folderColor',
];
const state = { pane: 'appearance', back: [], forward: [], query: '' };

/* ---------- Pictures and colors ---------- */

/** Cards with a picture, used for themes and icon styles. */
const pictureChoice = (key, options) =>
  `<div class="picture-choice">${options.map(([id, name, art]) => `<button ${on('pref:set', `${key}=${id}`)} aria-pressed="${prefs[key] === id}">${art}<span>${name}</span></button>`).join('')}</div>`;
/** What stays on the screen. The rest comes when the pointer touches its edge. */
const staying = [
  ['both', 'Menu bar and dock', false, false],
  ['bar', 'Menu bar only', false, true],
  ['dock', 'Dock only', true, false],
  ['none', 'Neither', true, true],
];
const stayingChoice = () =>
  `<div class="picture-choice">${staying.map(([id, name, barHide, dockHide]) => `<button ${on('look:stays', id)} aria-pressed="${prefs.barHide === barHide && prefs.dockHide === dockHide}"><span class="theme-art stays-art"><i style="background-image:url(${thumbnail(prefs.wallpaper, isDark())})">${barHide ? '' : '<b></b>'}${dockHide ? '' : '<s></s>'}</i></span><span>${name}</span></button>`).join('')}</div>`;
const themeArt = (id) => {
  const half = (dark) =>
    `<i class="${dark ? 'dark' : ''}" style="background-image:url(${thumbnail(prefs.wallpaper, dark)})"><u></u></i>`;
  return `<span class="theme-art">${id === 'auto' ? half(false) + half(true) : half(id === 'dark')}</span>`;
};
const iconStyleArt = (id) => {
  const saved = prefs.iconStyle;
  prefs.iconStyle = id;
  const art = `<span class="icon-art">${iconFor('calendar')}${iconFor('files')}</span>`;
  prefs.iconStyle = saved;
  return art;
};
const RAINBOW = 'conic-gradient(#f55,#fb3,#5c5,#39f,#b5f,#f55)';
const swatches = (key, options) =>
  `<div class="swatches">${options.map(([id, name, color]) => `<button ${on('pref:set', `${key}=${id}`)} aria-pressed="${prefs[key] === id}" aria-label="${name}" title="${name}" style="--color:${color}"></button>`).join('')}</div>`;
const folderSwatches = (key) => {
  const names = {
    auto: 'Automatic',
    purple: 'Purple',
    pink: 'Pink',
    orange: 'Orange',
    green: 'Green',
    graphite: 'Graphite',
  };
  return swatches(
    key,
    Object.entries(folderColors).map(([id, color]) => [
      id,
      names[id],
      id === 'auto' ? RAINBOW : color,
    ]),
  );
};

/* ---------- Panes ---------- */

/** What a browser and the test app show. On the system, `devicePanes` take over their names. */
const panes = {
  wifi: () =>
    intro('wifi', 'Choose a network and control how this computer joins it. Sample networks.') +
    group(toggle('wifi', 'Wi-Fi')) +
    (prefs.wifi
      ? group(
          row(
            'Home',
            `<span class="value">${symbol('check', 2.4)}${symbol('lock', 2)}${symbol('wifi', 2)}</span>`,
            'Connected',
          ),
        )
      : ''),
  bluetooth: () =>
    intro('bluetooth', 'Connect headphones, keyboards and other accessories.') +
    group(toggle('bluetooth', 'Bluetooth')) +
    group(value('Nearby devices', 'None')),
  network: () =>
    intro('network', 'Everything that connects this computer to others.') +
    group(value('Wi-Fi', prefs.wifi ? 'Connected' : 'Off'), value('Firewall', 'On by default')),
  battery: () =>
    intro('battery', 'Battery level is a sample.') +
    group(value('Charge', '86%'), toggle('menuBattery', 'Show in menu bar')),
  general: () =>
    intro('general', 'About this computer and software updates.') +
    group(
      value('Version', 'Prototype 0.1'),
      select(
        'memory',
        'Preview as',
        memoryOptions.map((gb) => [gb, `${gb} GB`]),
        deviceNames[prefs.memory],
      ),
      toggle(
        'autoUpdates',
        'Automatic updates',
        'With a return to the previous version if an update fails',
      ),
    ) +
    group(
      row(
        'Reset the prototype',
        `<button class="text-button" ${on('settings:ask-reset')}>Reset…</button>`,
        'Notes, reminders, events and apps stay',
      ),
    ),
  ...accessPanes,
  appearance: () =>
    pictureChoice('theme', [
      ['auto', 'Auto', themeArt('auto')],
      ['light', 'Light', themeArt('light')],
      ['dark', 'Dark', themeArt('dark')],
    ]) +
    themeTimes() +
    group(
      slider('glass', 'Liquid glass', 'Clear', 'Tinted'),
      slider('sidebarGlass', 'Sidebar transparency', 'Solid', 'Clear'),
      toggle('reduceGlass', 'Reduce glass', 'Best for computers without a graphics card'),
    ) +
    heading('Theme') +
    group(
      row(
        'Color',
        swatches('accent', [
          ...Object.entries(accents).map(([id, [name, color]]) => [id, name, color]),
          ['custom', 'Your own color', RAINBOW],
        ]),
      ),
      ...(prefs.accent === 'custom'
        ? [
            slider('accentHue', 'Hue', '', '', 0, 360, 'hue'),
            slider('accentShade', 'Shade', 'Deep', 'Bright', 0, 100, 'shade'),
          ]
        : []),
      slider('windowTint', 'Color in windows', 'None', 'Strong'),
      row('Text highlight', folderSwatches('highlight')),
    ) +
    heading('Icon &amp; folder style') +
    pictureChoice('iconStyle', [
      ['default', 'Default', iconStyleArt('default')],
      ['dark', 'Dark', iconStyleArt('dark')],
      ['clear', 'Clear', iconStyleArt('clear')],
      ['tinted', 'Tinted', iconStyleArt('tinted')],
    ]) +
    group(row('Folder color', folderSwatches('folderColor'))) +
    group(
      row(
        'Original look',
        `<button class="text-button" ${on('look:reset')}>Reset</button>`,
        'Colors, glass and icons. Your wallpaper and dock stay.',
      ),
    ),
  dock: () =>
    heading('Always on the screen') +
    stayingChoice() +
    `<p class="setting-note">What is hidden appears when the pointer touches the edge of the screen.</p>` +
    fillRows() +
    heading('Dock') +
    group(
      slider('dockSize', 'Size', 'Small', 'Large', 36, 80),
      toggle('dockMagnify', 'Magnification'),
      select('minimizeEffect', 'Minimize windows using', [
        ['genie', 'Genie effect'],
        ['scale', 'Scale effect'],
      ]),
      toggle('minimizeToIcon', 'Minimize windows into the app icon'),
    ) +
    heading('Desktop &amp; Stage Manager') +
    group(
      toggle('stageManager', 'Stage Manager', 'One window in the middle, the others on the left'),
      row('Widgets', `<button class="text-button" ${on('widgets:edit')}>Edit…</button>`),
    ) +
    heading('Mission Control') +
    group(
      ...[
        ['Show all windows', 'mission-control'],
        ['Show windows of one app', 'app-windows'],
        ['Show desktop', 'show-desktop'],
      ].map(([name, id]) => value(name, keysFor(id).map(keycaps).join('') || 'Off')),
      row(
        'All shortcuts',
        `<button class="text-button" ${on('settings:open', 'shortcuts')}>Shortcuts…</button>`,
      ),
    ) +
    heading('Hot corners') +
    group(
      ...Object.entries(corners).map(([key, name]) =>
        select(
          key,
          name,
          Object.entries(cornerActions).map(([id, action]) => [id, action.name]),
        ),
      ),
    ),
  displays: () =>
    intro('displays', 'Brightness and size of this display.') +
    group(
      slider('brightness', 'Brightness', 'Dim', 'Bright', 20, 100),
      value('Resolution', `${innerWidth} × ${innerHeight}`),
    ),
  'menu-bar': menuBarPane,
  files: filesPane,
  search: searchPane,
  wallpaper: () =>
    `<div class="wallpaper-now"><img src="${thumbnail(prefs.wallpaper)}" alt=""><div><h2>${getWallpaper(prefs.wallpaper).name}</h2><p>${prefs.wallpaper === 'own' ? 'The same by day and by night.' : 'Changes with light and dark appearance.'}</p></div></div>` +
    (system
      ? `<div class="setting-end"><button class="text-button" ${on('window:open', 'photos')}>Choose Your Own Picture…</button></div>`
      : '') +
    heading('Universal OS') +
    `<div class="wallpaper-choice">${Object.entries({
      ...(hasOwnWallpaper() ? { own: getWallpaper('own') } : {}),
      ...wallpapers,
    })
      .map(
        ([id, w]) =>
          `<button ${on('pref:set', `wallpaper=${id}`)} aria-pressed="${prefs.wallpaper === id}"><img src="${thumbnail(id)}" alt=""><span>${w.name}</span></button>`,
      )
      .join('')}</div>` +
    wallpaperChange() +
    lockPictureRows(),
  saver: saverPane,
  notifications: notificationsPane,
  capture: capturePane,
  places: placesPane,
  sound: () =>
    intro('sound', 'Output volume. The prototype plays no sound.') +
    group(slider('volume', 'Output volume', 'Quiet', 'Loud')),
  focus: focusPane,
  text: () => textPane((id) => keysFor(id).map(keycaps).join('')),
  ...keyboardPanes,
  defaults: defaultsPane,
  language: regionPane,
  letters: lettersPane,
  icons: iconsPane,
  'screen-time': familyPane,
  time: timePane,
  users: usersPane,
  updates: updatesPane,
  backup: backupPane,
  drivers: driversPane,
  phone: phonePane,
  pointer: pointerPane,
  power: powerPane,
};

if (system) Object.assign(panes, devicePanes, realPanes);
Object.assign(panes, morePanes);

/* ---------- Window ---------- */

function sidebarItems() {
  const query = state.query.trim().toLowerCase();
  const list = settingsPanes.filter((pane) => {
    const words = `${pane.name} ${t(pane.name)} ${pane.words ?? ''}`.toLowerCase();
    return query.split(/\s+/).every((word) => words.includes(word)) && (query || !pane.parent);
  });
  const { parent } = settingsPanes.find((pane) => pane.id === state.pane);
  const isOpen = ({ id }) => id === state.pane || (!query && id === parent);
  if (!list.length) return '<p class="empty">No results</p>';
  let last = list[0].group;
  return list
    .map((pane) => {
      const gap = pane.group !== last ? '<hr>' : '';
      last = pane.group;
      return `${gap}<button ${on('settings:open', pane.id)} ${isOpen(pane) ? 'aria-current="page"' : ''}>${paneIcon(pane)}<span>${pane.name}</span></button>`;
    })
    .join('');
}

function accountButton() {
  const show = (picture, name, detail) =>
    `${face(picture, hueOfPerson(knownAccount()?.uid))}<span><b>${esc(name)}</b><small>${detail}</small></span>`;
  if (!system) return show('DU', 'Demo User', 'Local account');
  if (!installed) return show('U', 'This computer', 'Live system, no password');
  const name = knownAccount()?.name ?? 'This computer';
  return show(initialsOf(name), name, 'Local account');
}

/** For an account that does not manage the computer: what it cannot change is gray, with a line why. */
function forThisAccount(html) {
  if (!installed || knownAccount()?.admin !== false) return html;
  const page = document.createElement('template');
  page.innerHTML = html;
  const all = [...page.content.querySelectorAll('button, select, input')];
  const isClosed = (one) =>
    one.matches(adminFields) || isForAdmins(one.dataset.action, one.dataset.value);
  const closed = all.filter(isClosed);
  if (!closed.length) return html;
  for (const one of closed) one.setAttribute('disabled', '');
  // A button that only leads to another page changes nothing.
  const some = all.some((one) => !isClosed(one) && one.dataset.action !== 'settings:open');
  const line = `<p class="setting-note for-admins">${symbol('lock', 2)} ${adminLine(some)}</p>`;
  const top = page.content.querySelector('.intro');
  if (!top) return line + page.innerHTML;
  top.insertAdjacentHTML('afterend', line);
  return page.innerHTML;
}

const render = () => ({
  className: 'settings',
  title: settingsPanes.find((pane) => pane.id === state.pane).name,
  leading: toolGroup([
    {
      action: 'settings:back',
      label: 'Back',
      icon: 'back',
      way: 'back',
      disabled: !state.back.length,
    },
    {
      action: 'settings:forward',
      label: 'Forward',
      icon: 'forward',
      way: 'forward',
      disabled: !state.forward.length,
    },
  ]),
  sidebar: `<label class="search-field">${symbol('search', 2)}<input id="settings-search" placeholder="Search" aria-label="Search settings" value="${esc(state.query)}"></label><nav data-scroll="sidebar" id="settings-nav"><button class="account" ${on('settings:open', 'users')}>${accountButton()}</button><div>${sidebarItems()}</div></nav>`,
  body: forThisAccount(panes[state.pane]()),
  ready: drawSample,
});

function show(id) {
  if (id !== state.pane) {
    state.back.push(state.pane);
    state.forward = [];
    state.pane = id;
  }
  openWindow('settings');
  renderWindow('settings');
  $('[data-window="settings"] .body').scrollTop = 0;
  openPane(id);
}

function openPane(id) {
  openKeyboardPane(id);
  openAccessPane(id);
  if (id === 'pointer') openMouseButtons();
  if (id === 'places') openPlacesPane();
  if (id === 'screen-time') openFamilyPane();
  if (system) openDevicePane(id);
  openMorePane(id);
}

function step(from, to) {
  if (!from.length) return;
  to.push(state.pane);
  state.pane = from.pop();
  renderWindow('settings');
  openPane(state.pane);
}

export const settings = {
  render,
  init() {
    // The window can be drawn before the computer has said who uses it.
    if (installed) loadAccount().then(() => windows.has('settings') && renderWindow('settings'));
    initDevice();
    initFindingPanes();
    initLocksPart();
    initNotificationsPane();
    initFocusPane();
    initLookPane();
    initTextPane();
    initPhonePane();
    initKeyboardPane();
    initMouseButtons();
    initPlaces();
    initMorePanes(() => (windows.has('settings') ? state.pane : null));
    initRegionPane();
    initLettersPane();
    initIconsPane();
    initFamilyPane();
    initAccessPanes();
    initTimePane();
    initPointerMenus();
    if (system) initDevicePanes(() => (windows.has('settings') ? state.pane : null));
    registerActions({
      'settings:open': (id) => {
        closeForWindow();
        show(id);
      },
      'settings:back': () => step(state.back, state.forward),
      'settings:forward': () => step(state.forward, state.back),
      'pref:set': (pair) => {
        const [key, choice] = pair.split('=');
        setPref(key, choice);
      },
      'mode:set': (id) => setPref('mode', id),
      'look:stays': (id) => {
        const [, , barHide, dockHide] = staying.find(([one]) => one === id);
        setPref('barHide', barHide);
        setPref('dockHide', dockHide);
      },
      'look:reset': () => {
        for (const key of LOOK) prefs[key] = defaults[key];
        // One change is enough to save and draw them all.
        setPref('theme', defaults.theme);
      },
    });
    document.addEventListener('input', ({ target }) => {
      if (target.id !== 'settings-search') return;
      state.query = target.value.trim();
      $('#settings-nav > div').innerHTML = sidebarItems();
    });
    // Enter opens the first page that was found.
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.target.id !== 'settings-search')
        return;
      if (state.query) $('#settings-nav > div button')?.click();
    });
  },
};
