/**
 * What the signs of the menu bar open: the networks and the VPN, the battery and what uses it, and
 * the sound. Each has a link to its page of System Settings. Nothing is asked while they are closed.
 */
import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { onPrefChange, prefs } from '../core/prefs.js';
import { onStatus, status, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { connections, loadConnections, onConnections } from '../apps/connection-pane.js';
import { LOCKED, loadNetworks, networks, onNetworks, strengthOf } from '../apps/device-panes.js';
import {
  busyApps,
  chooseMode,
  gauge,
  muchOf,
  onEnergy,
  openEnergyPane,
} from '../apps/energy-pane.js';
import { computer } from '../apps/warden.js';
import { canFly, isFlying } from './airplane.js';
import { openPanel, panelIsOpen, redrawPanel } from './bar-panel.js';
import { addressText, copyAddress, ownAddress } from './own-address.js';
import { loadMixer, mixerPage, onMixer } from './mixer.js';
import { iconOf } from './monitor.js';

/** What the preview shows, where no computer answers. */
const samples = {
  networks: [
    { name: 'Home', signal: 88, used: true, secured: true, known: true },
    { name: 'Café Corner', signal: 61 },
    { name: 'Blue Door', signal: 34, secured: true },
  ],
  battery: { charge: 86, state: 'Discharging' },
  busy: [
    { group: 'browser', name: 'Browser', cpu: 27 },
    { group: 'player', name: 'Videos', cpu: 9 },
  ],
};

const power = (name, isOn, action, detail = '') =>
  `<div class="quick-line"><span dir="auto" data-ours>${name}${detail ? `<small>${detail}</small>` : ''}</span><button class="switch" role="switch" aria-checked="${isOn}" aria-label="${name}" ${action}><i></i></button></div>`;
const foot = (label, pane) =>
  `<footer data-closes><button ${on('settings:open', pane)}>${label}</button></footer>`;
const quiet = (text) => `<p>${text}</p>`;

/* ---------- Networks ---------- */

function networkRow({ name, signal, used, secured, known, company }) {
  const isBusy = networks().busy === name;
  const about = isBusy
    ? 'Connecting…'
    : used
      ? 'Connected. Click to disconnect'
      : secured
        ? ''
        : 'No password, so others can read the traffic';
  const does = used ? 'wifi:leave' : company && !known ? 'wifi:company' : 'wifi:join';
  return `<button class="quick-row" data-key="${esc(`net ${name}`)}" ${on(does, name)} aria-pressed="${Boolean(used)}" title="${strengthOf(signal)} signal" ${networks().busy ? 'disabled' : ''}><i style="opacity:${0.35 + signal / 154}">${symbol('wifi', 2.2)}</i><span dir="auto">${esc(name)}${about ? `<small>${t(about)}</small>` : ''}</span>${secured ? symbol('lock', 2) : ''}</button>`;
}

function wifiPart() {
  const { network } = system ? (status() ?? {}) : { network: { adapter: true, wifi: prefs.wifi } };
  if (!network?.adapter) return '';
  const turn = system ? on('device:wifi') : on('pref:toggle', 'wifi');
  const head = power('Wi-Fi', network.wifi, turn);
  if (!network.wifi) return head;
  if (network.locked) return head + quiet(LOCKED);
  const { list, error, searching } = networks();
  const all = (system ? list : samples.networks) ?? [];
  const sorted = all.toSorted((a, b) => Boolean(b.used) - Boolean(a.used) || b.signal - a.signal);
  const none = quiet(searching || !list ? 'Searching…' : 'No networks found');
  return `${head}${error ? `<p role="alert">${esc(error)}</p>` : ''}<div class="quick-list">${sorted.map(networkRow).join('') || none}</div><button class="quick-row" data-key="hidden" ${on('wifi:other')}><i>${symbol('plus', 2.2)}</i><span>Hidden Network…</span></button>${network.name ? '' : addressRow()}`;
}

/** Whoever cannot join yet may have to enter it in the router first. */
const addressRow = () =>
  ownAddress()
    ? `<div class="quick-line" data-key="address"><span>Address of this computer<small>${addressText()}</small></span><button class="text-button" ${copyAddress}>Copy</button></div>`
    : '';

function vpnPart() {
  const known = connections().filter(({ kind }) => kind === 'vpn');
  const rows = known.map(({ id, name, on: isOn }) =>
    power(esc(name), Boolean(isOn), on('vpn:turn', id), isOn ? 'On' : 'Off'),
  );
  return `<h3>VPN</h3>${rows.join('') || `<div class="quick-line" data-closes><span>None yet</span><button class="text-button" ${on('settings:open', 'vpn')}>Set Up…</button></div>`}`;
}

const cable = () =>
  status()?.network?.wired
    ? '<div class="quick-line"><span>Network cable<small>Connected</small></span></div>'
    : '';
/** The same in Control Center, which draws its own heading. */
export const networksPage = () => `${wifiPart()}${foot('Wi-Fi Settings…', 'wifi')}`;
const networkPanel = () =>
  `${canFly() ? power('Airplane Mode', isFlying(), on('airplane:toggle')) : ''}${wifiPart()}${cable()}${vpnPart()}${foot('Wi-Fi Settings…', 'wifi')}`;

function openNetwork(_, sign) {
  if (!openPanel('network', sign, networkPanel, { label: 'Networks' }) || !system) return;
  loadConnections();
  listenForNetworks(() => panelIsOpen('network'));
}

/** A router that was just turned on appears while one looks. Joining is not disturbed. */
let listening = 0;
export async function listenForNetworks(isOpen) {
  const mine = ++listening;
  if (!status()?.network?.wifi) return;
  // What is known comes at once, and what is new when the adapter has listened.
  await loadNetworks();
  while (mine === listening && isOpen() && status()?.network?.wifi) {
    if (!networks().busy) await loadNetworks(true);
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
}

/* ---------- Battery ---------- */

const modes = [
  ['saver', 'Save energy'],
  ['balanced', 'Balanced'],
  ['fast', 'Highest speed'],
];

function modePart() {
  const energy = system ? computer()?.energy : { can: true, mode: 'balanced' };
  if (!energy?.can) return '';
  const button = ([id, name]) =>
    `<button ${on('quick:mode', id)} aria-pressed="${energy.mode === id}">${name}</button>`;
  return `<h3>Energy mode</h3><div class="quick-modes">${modes.map(button).join('')}</div>`;
}

function busyPart() {
  const busy = system ? busyApps() : samples.busy;
  const row = ({ group, name, cpu }) =>
    `<div class="quick-line" data-key="${esc(`app ${group}`)}">${iconOf(group)}<span dir="auto" data-ours>${esc(name)}</span><small>${muchOf(cpu)}</small></div>`;
  const text = busy ? 'No app uses much energy at the moment' : 'Searching…';
  return `<h3>Currently uses the most energy</h3><div>${busy?.map(row).join('') || quiet(text)}</div>`;
}

const batteryPanel = () =>
  `${gauge((system ? status()?.battery : samples.battery) ?? {})}${modePart()}${busyPart()}${foot('Battery Settings…', 'battery')}`;

function openBattery(_, sign) {
  if (openPanel('battery', sign, batteryPanel, { label: 'Battery' })) openEnergyPane();
}

/* ---------- Sound ---------- */

/** Apps start and stop playing while the panel is open. */
const LOOK_AGAIN = 2500;
let looking;

const soundPanel = () =>
  `<label class="quick-volume"><span>Volume</span><input type="range" min="0" max="100" data-pref="volume" value="${prefs.volume}" style="--value:${prefs.volume}%"></label>${system ? mixerPage() : ''}${foot('Sound Settings…', 'sound')}`;

function openSound(_, sign) {
  const isOpen = openPanel('sound', sign, soundPanel, {
    label: 'Sound',
    onClose: () => clearInterval(looking),
  });
  if (!isOpen || !system) return;
  loadMixer();
  looking = setInterval(
    () => (panelIsOpen('sound') ? loadMixer() : clearInterval(looking)),
    LOOK_AGAIN,
  );
}

export function initQuickLists() {
  registerActions({
    'quick:network': openNetwork,
    'quick:battery': openBattery,
    'quick:sound': openSound,
    'quick:mode': (mode) => system && chooseMode(mode),
  });
  onPrefChange((key) => key === 'airplane' && redrawPanel('network'));
  onNetworks(() => redrawPanel('network'));
  onConnections(() => redrawPanel('network'));
  onEnergy(() => redrawPanel('battery'));
  onMixer(() => redrawPanel('sound'));
  // After those who take the new volume over.
  onStatus(() => queueMicrotask(() => ['network', 'battery', 'sound'].forEach(redrawPanel)));
}
