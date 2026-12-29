/** The panes of System Settings that show and change the real computer. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, installed, onStatus, status } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { nameOfSystem } from '../data/updates.js';
import {
  attempt,
  knownFacts,
  loadFacts,
  memoryOf,
  switchBluetooth,
  switchWifi,
} from '../shell/device.js';
import { notify } from '../shell/notifications.js';
import { addressNote, addressText, copyAddress, ownAddress } from '../shell/own-address.js';
import { closeDialog, openLayer } from '../shell/overlays.js';
import { withEye } from '../shell/secret-fields.js';
import { renderWindow } from '../shell/windows.js';
import { initAccountPane, openAccountPane } from './account-pane.js';
import { initAppUpdates, openAppUpdates } from './app-updates.js';
import { connections, loadConnections } from './connection-pane.js';
import { initDefaultsPane, openDefaultsPane } from './defaults-pane.js';
import { displaysPane, initDisplaysPane, openDisplaysPane } from './displays-pane.js';
import { driversPane, initDriversPane, openDriversPane } from './drivers-pane.js';
import { initPointerPane, openPointerPane, pointerPane } from './pointer-pane.js';
import { initPowerPane, openPowerPane, powerPane } from './power-pane.js';
import { openRegionPane } from './region-pane.js';
import { openTextPane } from './text-pane.js';
import { initSoundPane, openSoundPane, soundPane } from './sound-pane.js';
import { backupPane, backupRow, initBackupPane, loadBackup } from './backup-pane.js';
import { initUpdatesPane, loadUpdates, updatesPane, updatesRow } from './updates-pane.js';
import { openTimePane } from './time-pane.js';
import {
  LOOKING,
  button,
  group,
  heading,
  intro,
  problem,
  row,
  switchRow,
  value,
} from './settings-rows.js';
import { initPairing } from './pair-device.js';
import { lookForSignIn } from './wifi-dialogs.js';

const listeners = [];
/** Tells when the networks look different. The list under the sign for Wi-Fi shows them too. */
export const onNetworks = (listener) => listeners.push(listener);
/** The installer shows the networks too. */
const draw = () => {
  ['settings', 'setup'].forEach(renderWindow);
  listeners.forEach((listener) => listener());
};
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const buttons = (...list) => `<span class="setting-buttons">${list.join('')}</span>`;

/* ---------- Wi-Fi ---------- */

const wifi = { list: null, error: '', searching: false, busy: '' };

/** Nothing in the system can change this switch. */
export const LOCKED =
  'Wi-Fi is turned off by the switch or the key of this computer. Older laptops have the switch at the side.';

/** { list, error, searching, busy }, where `busy` is the name of the one that is being joined. */
export const networks = () => wifi;
export async function loadNetworks(search = false) {
  if (wifi.searching) return;
  wifi.searching = true;
  draw();
  try {
    wifi.list = await call('wifi.list', search);
    if (!wifi.busy) wifi.error = '';
  } catch (error) {
    wifi.error = error.message;
  }
  wifi.searching = false;
  loadConnections();
}

export const strengthOf = (signal) => (signal >= 65 ? 'Strong' : signal >= 40 ? 'Good' : 'Weak');

function networkRow({ name, signal, used, secured, known, company }, short) {
  const id = esc(name);
  const marks = `<span class="value" title="${strengthOf(signal)} signal">${secured ? symbol('lock', 2) : ''}<span style="opacity:${0.35 + signal / 154}">${symbol('wifi', 2)}</span></span>`;
  const about = [
    used ? 'Connected' : wifi.busy === name ? 'Connecting…' : '',
    `${strengthOf(signal)} signal`,
    secured ? '' : 'no password, so others can listen',
    company && !known ? 'asks for your own user name' : '',
  ];
  const busy = Boolean(wifi.busy);
  const link = connections().find((other) => other.kind === 'wifi' && other.name === name);
  const actions = [
    link && !short ? button('link:open', link.id, 'Details…', busy) : '',
    used
      ? button('wifi:leave', name, 'Disconnect', busy)
      : button(company && !known ? 'wifi:company' : 'wifi:join', name, 'Connect', busy),
  ];
  return row(id, buttons(marks, ...actions), about.filter(Boolean).join(' · '));
}

function wifiPane() {
  const head = intro('wifi', 'Choose a network and control how this computer joins it.');
  const { network } = status() ?? {};
  if (!network) return head + group(LOOKING);
  if (!network.adapter)
    return (
      head +
      group(value('Wi-Fi', 'No adapter')) +
      problem(
        'This computer has no Wi-Fi adapter, or the system has no driver for it. A network cable works without one.',
      )
    );
  return head + wifiPart(network.wifi);
}

/** The switch and the networks that are near. `short` leaves out the ways into Settings. */
export function wifiPart(isOn, short = false) {
  const power = group(switchRow('Wi-Fi', isOn, on('device:wifi')));
  if (!isOn) return power;
  if (status()?.network?.locked) return power + problem(LOCKED);
  const list = wifi.list ?? [];
  const rows = list.length
    ? list.map((network) => networkRow(network, short))
    : [wifi.searching ? LOOKING : value('No networks found', '')];
  const again = wifi.searching ? 'Searching…' : 'Search Again';
  const mine = short ? '' : button('settings:open', 'known-networks', 'My Networks…');
  return `${power}${problem(wifi.error)}${heading('Networks')}${group(...rows)}<div class="setting-end"><span class="setting-buttons">${mine}${button('wifi:other', '', 'Hidden Network…')}${button('wifi:search', '', again, wifi.searching)}</span></div>${addressPart()}`;
}

const addressPart = () =>
  ownAddress()
    ? group(
        row(
          'Address of this computer',
          `<span class="setting-buttons"><span class="value">${addressText()}</span><button ${copyAddress}>Copy</button></span>`,
          'A router that admits only devices on its list needs this address. It never changes',
        ),
      )
    : '';

function askPassword(name, reason = '') {
  openLayer(
    `<form class="dialog password-dialog glass thick" data-form="wifi-password" data-network="${esc(name)}" role="dialog" aria-label="Password for the network"><span class="way-icon">${symbol('wifi')}</span><h2>Join “${esc(name)}”</h2><p>${reason ? esc(reason) : 'This network needs a password.'}</p>${withEye(`<input id="wifi-password" type="password" aria-label="Password" autocomplete="off" spellcheck="false" required maxlength="64">`)}${reason ? addressNote() : ''}<div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Join</button></div></form>`,
    { dim: true },
  );
  $('#wifi-password').focus();
}

async function joinNetwork(name, password = '') {
  Object.assign(wifi, { busy: name, error: '' });
  draw();
  const reason = await call('wifi.join', name, password).then(
    () => '',
    (error) => error.message,
  );
  wifi.busy = '';
  await loadNetworks();
  wifi.error = reason && `${name}: ${reason}`;
  draw();
  if (!reason) lookForSignIn();
  return reason;
}

async function submitPassword(form) {
  const { network } = form.dataset;
  const field = $('#wifi-password', form);
  const go = $('.primary', form);
  go.disabled = true;
  go.textContent = 'Joining…';
  const reason = await joinNetwork(network, field.value);
  if (!form.isConnected) return reason && notify('settings', network, reason);
  if (!reason) return closeDialog(form);
  go.disabled = false;
  go.textContent = 'Join';
  $('p', form).textContent = reason;
  if (!$('.own-address', form))
    $('div:last-of-type', form).insertAdjacentHTML('beforebegin', addressNote());
  field.select();
}

const wifiActions = {
  'device:wifi': async () => {
    const turnsOn = !status()?.network?.wifi;
    if (!(await switchWifi()) || !turnsOn) return;
    wifi.list = null;
    // The adapter needs a moment before it hears anything.
    await wait(2500);
    loadNetworks(true);
  },
  'wifi:search': () => loadNetworks(true),
  'wifi:join': async (name) => {
    const network = wifi.list?.find((other) => other.name === name);
    if (!network) return;
    if (network.secured && !network.known) return askPassword(name);
    const reason = await joinNetwork(name);
    if (reason && network.secured) askPassword(name, reason);
  },
  'wifi:leave': async (name) => {
    await attempt(name, 'wifi.leave', name);
    loadNetworks();
  },
};

/* ---------- Bluetooth ---------- */

/** `error` is about the device that was used last, and `lost` about the list. */
const bluetooth = { list: null, error: '', lost: '', searching: false, busy: '' };

async function loadDevices(search = false) {
  if (bluetooth.searching) return;
  bluetooth.searching = search;
  draw();
  try {
    bluetooth.list = await call('bluetooth.list', search);
    bluetooth.lost = '';
  } catch (error) {
    bluetooth.lost = error.message;
  }
  bluetooth.searching = false;
  draw();
}

function deviceRow({ address, name, paired, connected }) {
  const busy = Boolean(bluetooth.busy);
  const state =
    bluetooth.busy === address
      ? 'Please wait…'
      : connected
        ? 'Connected'
        : paired
          ? 'Not connected'
          : 'Nearby';
  const change = connected ? 'disconnect' : 'connect';
  return row(
    esc(name),
    buttons(
      paired ? button('bluetooth:use', `${address} remove`, 'Forget', busy) : '',
      button('bluetooth:use', `${address} ${change}`, connected ? 'Disconnect' : 'Connect', busy),
    ),
    state,
  );
}

function bluetoothPane() {
  const head = intro('bluetooth', 'Connect headphones, mice and other accessories.');
  const { bluetooth: radio } = status() ?? {};
  if (!radio) return head + group(LOOKING);
  if (!radio.adapter)
    return (
      head +
      group(value('Bluetooth', 'No adapter')) +
      problem('This computer has no Bluetooth, or the system has no driver for it.')
    );
  const power = group(switchRow('Bluetooth', radio.on, on('device:bluetooth')));
  if (!radio.on) return head + power;
  const list = bluetooth.list ?? [];
  const mine = list.filter(({ paired }) => paired);
  const others = list.filter(({ paired }) => !paired);
  const nearby = others.length
    ? others.map(deviceRow)
    : [bluetooth.searching ? LOOKING : value('Nothing found', '')];
  const again = bluetooth.searching ? 'Searching…' : 'Search Again';
  return `${head}${power}${problem(bluetooth.error || bluetooth.lost)}${mine.length ? heading('My devices') + group(...mine.map(deviceRow)) : ''}${heading('Nearby devices')}${group(...nearby)}<div class="setting-end">${button('bluetooth:search', '', again, bluetooth.searching)}</div><p class="setting-note">First put the device in pairing mode. If it needs a code, such as many keyboards do, the code is shown here.</p>`;
}

const bluetoothActions = {
  'device:bluetooth': async () => {
    const turnsOn = !status()?.bluetooth?.on;
    if ((await switchBluetooth()) && turnsOn) loadDevices(true);
  },
  'bluetooth:search': () => {
    bluetooth.error = '';
    loadDevices(true);
  },
  'bluetooth:use': async (value) => {
    const [address, what] = value.split(' ');
    Object.assign(bluetooth, { busy: address, error: '' });
    draw();
    await call('bluetooth.use', address, what).catch(({ message }) => (bluetooth.error = message));
    bluetooth.busy = '';
    loadDevices();
  },
};

/* ---------- General ---------- */

const gigabytes = (bytes) => `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;
const nameOf = (facts) => [facts.maker, facts.model].filter(Boolean).join(' ') || 'Not known';

/** The facts about this computer, as pairs of a name and safe text. */
export const factRows = (facts) =>
  [
    ['Computer', nameOf(facts)],
    ['Processor', facts.processor && `${facts.processor} · ${facts.cores} threads`],
    ['Memory', `${memoryOf(facts)} GB`],
    [
      'Graphics',
      facts.graphics === 'hardware' ? 'Drawn by the graphics card' : 'Drawn by the processor',
    ],
    [
      facts.live ? 'Temporary space in memory' : 'Storage',
      `${gigabytes(facts.free)} free of ${gigabytes(facts.disk)}`,
    ],
    ['Base', facts.base],
    ['Kernel', facts.kernel],
  ]
    .filter(([, text]) => text)
    .map(([name, text]) => [name, esc(text)]);

export const LIVE_NOTE = 'Live system: all data is deleted at shutdown.';

function generalPane() {
  const facts = knownFacts();
  const rows = facts ? factRows(facts).map(([name, text]) => value(name, text)) : [LOOKING];
  return (
    intro('general', 'About this computer and its system.') +
    group(value('Universal OS', esc(nameOfSystem(facts?.version))), ...rows) +
    (facts?.live ? `<p class="setting-note">${LIVE_NOTE}</p>` : '') +
    group(
      row(
        'Is this computer compatible?',
        button('settings:open', 'fit', 'Look…'),
        'What works on it, what works with limitations, and why',
      ),
    ) +
    group(
      row('Date and time', button('settings:open', 'time', 'Date &amp; Time…')),
      row('Language and region', button('settings:open', 'language', 'Language &amp; Region…')),
    ) +
    group(
      updatesRow(),
      backupRow(),
      row(
        'Reset the settings',
        button('settings:ask-reset', '', 'Reset…'),
        'Your files, notes, reminders, events and apps stay.',
      ),
    )
  );
}

/* ---------- All panes ---------- */

export const devicePanes = {
  wifi: wifiPane,
  bluetooth: bluetoothPane,
  sound: soundPane,
  displays: displaysPane,
  drivers: driversPane,
  pointer: pointerPane,
  power: powerPane,
  general: generalPane,
  updates: updatesPane,
  backup: backupPane,
};

/** Gets what a pane needs when it opens. */
export function openDevicePane(id) {
  if (id === 'wifi' && status()?.network?.wifi) loadNetworks();
  if (id === 'bluetooth' && status()?.bluetooth?.on) loadDevices().then(() => loadDevices(true));
  if (id === 'general') loadFacts().then(draw);
  if (id === 'defaults') openDefaultsPane();
  if (id === 'displays') openDisplaysPane();
  if (id === 'drivers') openDriversPane();
  if (id === 'sound') openSoundPane();
  if (id === 'pointer') openPointerPane();
  if (id === 'power') openPowerPane();
  if (id === 'text') openTextPane();
  if (id === 'time') openTimePane();
  if (id === 'language') openRegionPane();
  if (id === 'updates') openAppUpdates();
  openAccountPane(id);
  if (installed && id === 'backup') loadBackup();
  if (installed && ['general', 'updates'].includes(id)) loadUpdates();
}

/** `openPane` tells which pane is on the screen, or null. */
export function initDevicePanes(openPane) {
  initAccountPane();
  initUpdatesPane();
  initBackupPane();
  initDefaultsPane();
  initDisplaysPane();
  initDriversPane(() => openPane() === 'drivers');
  initSoundPane(() => openPane() === 'sound');
  initPointerPane();
  initPowerPane();
  initAppUpdates();
  initPairing((address) => bluetooth.list?.find((one) => one.address === address)?.name ?? address);
  registerActions({
    ...wifiActions,
    ...bluetoothActions,
  });
  let before = '';
  onStatus(({ network }) => {
    const now = JSON.stringify(network);
    if (now !== before && openPane() === 'wifi' && network?.wifi && !wifi.busy) loadNetworks();
    before = now;
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'wifi-password') submitPassword(target);
  });
}
