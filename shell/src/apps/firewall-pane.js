/** The firewall: how open it is, which doors the user opened, and who waits behind them. */
import { registerActions } from '../core/actions.js';
import { $, esc } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { doorName, knownDoors } from '../data/network.js';
import { withEye } from '../shell/secret-fields.js';
import { renderWindow } from '../shell/windows.js';
import { openForm, send } from './password-dialog.js';
import { LOOKING, button, group, heading, intro, menuRow, row, value } from './settings-rows.js';
import { askComputer, computer, loadComputer } from './warden.js';

let heard = null;
let problem = '';

const about = {
  on: 'No one from the internet can connect. Devices in your own network only reach what you have turned on: linked phones, shared folders and the ports below.',
  strict:
    'No one can connect, including your own phone and shared folders. Recommended for public networks. Printers may not be found.',
  off: 'Every program that waits for connections can be reached from your network. This is not safe in a café or a hotel.',
};

const isOpen = ({ firewall }, kind, port) =>
  firewall.ports.some((one) => one.kind === kind && one.port === port);

function heardRow(all, door) {
  const { kind, port } = door;
  const open = isOpen(all, kind, port);
  const { mode } = all.firewall;
  const reach = mode === 'off' || (mode === 'on' && open);
  return row(
    esc(doorName(door)),
    open || mode !== 'on'
      ? `<span class="value">${reach ? 'Open' : 'Closed'}</span>`
      : button('door:let', `${kind} ${port} ${doorName(door)}`, 'Allow…'),
    `Port ${port} (${kind.toUpperCase()})${reach ? '' : ', closed by the firewall'}`,
  );
}

function heardPart(all) {
  if (problem) return `<p class="setting-problem" role="alert">${esc(problem)}</p>`;
  if (!heard) return group(LOOKING);
  return group(...(heard.length ? heard.map((door) => heardRow(all, door)) : [value('None', '')]));
}

export function firewallPane() {
  const head = intro('firewall', 'Decides which other devices may connect to this computer.');
  if (!system) return head + group(value('Firewall', 'On by default'));
  const all = computer();
  if (!all) return head + group(LOOKING);
  const { mode, ports } = all.firewall;
  const doors = ports.map(({ kind, port, name }) =>
    row(
      esc(name || `Port ${port}`),
      button('door:close', `${kind} ${port}`, 'Close'),
      `Port ${port} (${kind.toUpperCase()}), for devices in your network`,
    ),
  );
  return `${head}${group(
    menuRow(
      'data-firewall',
      'Firewall',
      [
        ['on', 'On'],
        ['strict', 'On, closed to all devices'],
        ['off', 'Off'],
      ],
      mode,
    ),
  )}<p class="${mode === 'off' ? 'setting-problem' : 'setting-note'}">${about[mode]}</p>${heading('Open ports')}${group(...(doors.length ? doors : [value('None', '')]))}<div class="setting-end">${button('door:open', '', 'Open a Port…')}</div>${heading('Programs that wait for connections')}${heardPart(all)}`;
}

/** Whatever opens a door asks for the password, in the same dialog. */
function openDoor(name = '', port = '', kind = 'tcp') {
  const presets = knownDoors
    .map(
      ([label, number, way]) =>
        `<option value="${number} ${way}">${label}, ${number} ${way.toUpperCase()}</option>`,
    )
    .join('');
  openForm('door', {
    title: name ? `Allow others to reach ${esc(name)}?` : 'Open a port',
    text: 'Every device in your network will be able to connect to it. Devices on the internet still cannot.',
    fields: `${name ? '' : `<label class="select"><select id="door-known" aria-label="For what"><option value="">For another purpose…</option>${presets}</select>${symbol('select', 2.2)}</label>`}<label class="field">Name<input id="door-name" value="${esc(name)}" autocomplete="off" required maxlength="60"></label><label class="field">Port<input id="door-port" value="${esc(port)}" inputmode="numeric" autocomplete="off" required maxlength="5"></label><label class="select"><select id="door-kind" aria-label="Kind"><option value="tcp">TCP</option><option value="udp" ${kind === 'udp' ? 'selected' : ''}>UDP</option></select>${symbol('select', 2.2)}</label>${computer().password ? withEye('<input id="door-password" type="password" placeholder="Your password" aria-label="Your password" autocomplete="off" required maxlength="128">') : ''}`,
    go: 'Open',
  });
}

async function submit(form) {
  const wish = {
    name: $('#door-name').value.trim(),
    port: Number($('#door-port').value),
    kind: $('#door-kind').value,
    password: $('#door-password')?.value ?? '',
  };
  if (await send(form, 'Opening…', () => call('computer.ask', 'open', wish))) loadComputer();
}

async function loadHeard() {
  try {
    heard = await call('computer.ask', 'heard');
    problem = '';
  } catch ({ message }) {
    // An empty list would say that no program waits.
    problem = message;
  }
  renderWindow('settings');
}

export function openFirewallPane() {
  if (!system) return;
  loadComputer();
  loadHeard();
}

export function initFirewallPane() {
  registerActions({
    'door:open': () => openDoor(),
    'door:let': (what) => {
      const [kind, port, ...name] = what.split(' ');
      openDoor(name.join(' '), port, kind);
    },
    'door:close': (what) => {
      const [kind, port] = what.split(' ');
      askComputer('The port is still open', 'close', { kind, port: Number(port) });
    },
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'door') submit(target);
  });
  document.addEventListener('change', ({ target }) => {
    if ('firewall' in target.dataset) {
      askComputer(
        'The firewall was not changed',
        'firewall',
        { mode: target.value },
        'Without the firewall, others in your network can reach the programs of this computer.',
      ).then(() => renderWindow('settings'));
    }
    if (target.id === 'door-known' && target.value) {
      const [port, kind] = target.value.split(' ');
      const [name] = knownDoors.find((door) => `${door[1]} ${door[2]}` === target.value);
      $('#door-name').value = name;
      $('#door-port').value = port;
      $('#door-kind').value = kind;
    }
  });
}
