/** The overview of all that connects this computer: connections, VPN, DNS, a proxy, its name. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, status, system } from '../core/system.js';
import { dnsServers, kinds } from '../data/network.js';
import { canFly, isFlying } from '../shell/airplane.js';
import { eyeFor } from '../shell/secret-fields.js';
import { renderWindow } from '../shell/windows.js';
import { connections, loadConnections, openConnection } from './connection-pane.js';
import { openForm, send } from './password-dialog.js';
import {
  LOOKING,
  button,
  group,
  heading,
  intro,
  menuRow,
  row,
  switchRow,
  value,
} from './settings-rows.js';
import { askComputer, computer, loadComputer, partProblem, partRow } from './warden.js';

let proxy = null;
const draw = () => renderWindow('settings');
const open = (pane, label) => button('settings:open', pane, label);

/* ---------- Rows ---------- */

function wirelessRow(network) {
  if (!network.adapter) return value('Wi-Fi', 'No adapter');
  const state =
    !network.wifi || network.locked
      ? 'Off'
      : network.name
        ? `Connected to ${esc(network.name)}`
        : 'Not connected';
  return row('Wi-Fi', open('wifi', 'Networks…'), state);
}

function cableRow(network) {
  const cable = connections().find(({ kind, on }) => kind === 'cable' && on);
  if (!network.wired || !cable)
    return value('Network cable', network.wired ? 'Connected' : 'Not connected');
  return row('Network cable', button('link:open', cable.id, 'Details…'), 'Connected');
}

const otherRows = () =>
  connections()
    .filter(({ kind }) => kind === 'mobile' || kind === 'dsl')
    .map((link) =>
      row(
        esc(link.name),
        button('link:open', link.id, 'Details…'),
        link.on ? 'Connected' : kinds[link.kind],
      ),
    );

function dnsRows() {
  const { dns } = computer() ?? {};
  const now = dns?.server ?? '';
  const about = dnsServers.find(([id]) => id === now)?.[2];
  const own = now === 'own' ? `${dns.own}. ` : '';
  return menuRow(
    'data-dns',
    'Private DNS',
    dnsServers.map(([id, name]) => [id, name]),
    now,
    esc(`${own}${about}`),
  );
}

const proxyText = () =>
  !proxy || proxy.mode === 'off'
    ? 'None. Only some schools and companies require one'
    : proxy.mode === 'script'
      ? proxy.script
      : `${proxy.host}:${proxy.port}`;

const firewallText = {
  on: 'On. No one from the internet can connect',
  strict: 'On, and closed to all other devices',
  off: 'Off',
};

/* ---------- The pane ---------- */

export function networkPane() {
  const head = intro('network', 'Everything that connects this computer to others.');
  const { network } = status() ?? {};
  if (!network) return head + group(LOOKING);
  const all = computer();
  const vpns = network.vpn ?? [];
  return (
    head +
    (canFly()
      ? group(
          switchRow(
            'Airplane Mode',
            isFlying(),
            on('airplane:toggle'),
            'Turns off Wi-Fi, Bluetooth and mobile internet, and restores what was on before',
          ),
        )
      : '') +
    group(wirelessRow(network), cableRow(network), ...otherRows()) +
    group(
      row('VPN', open('vpn', 'Open…'), vpns.length ? `On: ${esc(vpns.join(', '))}` : 'Off'),
      row(
        'Firewall',
        open('firewall', 'Open…'),
        all ? firewallText[all.firewall.mode] : 'Not known yet',
      ),
    ) +
    group(
      row(
        'No internet?',
        open('network-check', 'Check…'),
        'Finds problems, repairs them, and measures the speed',
      ),
    ) +
    (all
      ? heading('For all networks') +
        group(
          dnsRows(),
          row('Proxy', button('net:proxy', '', 'Change…'), esc(proxyText())),
          row(
            'Name of this computer',
            button('net:name', '', 'Change…'),
            `${esc(all.name.shown)}. Others see it only when you share something`,
          ),
          partRow(
            'mobile',
            'Mobile internet',
            'With a SIM card in the computer or in a USB modem',
            {
              onlyGet: true,
            },
          ),
          ...(all.extras.parts.find(({ id }) => id === 'mobile')?.there
            ? [row('SIM card', button('net:mobile', '', 'Set up…'), 'With the PIN of the card')]
            : []),
        ) +
        partProblem()
      : '')
  );
}

/* ---------- Dialogs ---------- */

const field = (id, label, now = '', more = '') =>
  `<label class="field">${label}${eyeFor(more, `<input id="${id}" value="${esc(now)}" autocomplete="off" spellcheck="false" maxlength="400" ${more}>`)}</label>`;
const typed = (id) => $(`#${id}`).value.trim();

const forms = {
  name: {
    open: () => ({
      title: 'Name of this computer',
      text: 'Other devices in your network find it by this name.',
      fields: field('net-name', 'Name', computer().name.shown, 'required'),
      go: 'Save',
    }),
    send: () => call('computer.ask', 'name', { name: typed('net-name') }),
  },
  dns: {
    open: () => ({
      title: 'Another DNS server',
      text: 'It has to speak DNS over TLS. Write its address and its name, such as 9.9.9.9 dns.quad9.net',
      fields: field('net-dns', 'Address and name', computer().dns?.own, 'required'),
      go: 'Use',
    }),
    send: () => call('computer.ask', 'dns', { server: 'own', own: typed('net-dns') }),
  },
  proxy: {
    open: () => ({
      title: 'Proxy',
      text: 'The people who manage the network can tell you what to enter here. Leave all fields empty for no proxy.',
      fields:
        field('net-host', 'Server', proxy?.host) +
        field('net-port', 'Port', proxy?.port, 'inputmode="numeric"') +
        `<label><input type="checkbox" id="net-socks" ${proxy?.kind === 'socks' ? 'checked' : ''}> It is a SOCKS proxy</label>` +
        field('net-except', 'No proxy for', proxy?.except) +
        field('net-script', 'Or the address of a script', proxy?.script),
      go: 'Save',
    }),
    send() {
      const [host, script] = [typed('net-host'), typed('net-script')];
      const wish = script
        ? { mode: 'script', script }
        : host
          ? {
              mode: 'server',
              kind: $('#net-socks').checked ? 'socks' : 'http',
              host,
              port: typed('net-port'),
              except: typed('net-except'),
            }
          : { mode: 'off' };
      return call('net.set-proxy', wish);
    },
  },
  mobile: {
    open: () => ({
      title: 'Mobile internet',
      text: 'The access point is only needed if the connection does not work without one. Your phone company can provide it.',
      fields:
        field('net-pin', 'PIN of the card', '', 'type="password" inputmode="numeric"') +
        field('net-point', 'Access point (APN)') +
        field('net-user', 'User name') +
        field('net-secret', 'Password', '', 'type="password"'),
      go: 'Connect',
    }),
    send: () =>
      call('net.mobile', {
        pin: typed('net-pin'),
        point: typed('net-point'),
        user: typed('net-user'),
        password: typed('net-secret'),
      }),
  },
};

const openNetworkForm = (what) =>
  openForm('network', { ...forms[what].open(), data: `data-what="${what}"` });

async function submit(form) {
  if (!(await send(form, 'Please wait…', forms[form.dataset.what].send))) return;
  if (form.dataset.what === 'proxy') loadProxy();
  loadComputer();
  loadConnections();
}

async function loadProxy() {
  proxy = await call('net.proxy').catch(() => proxy);
  draw();
}

export function openNetworkPane() {
  if (!system) return;
  loadConnections();
  loadComputer();
  loadProxy();
}

export function initNetworkPane() {
  registerActions({
    'net:proxy': () => openNetworkForm('proxy'),
    'net:name': () => openNetworkForm('name'),
    'net:mobile': () => openNetworkForm('mobile'),
    /** From the menu bar: the connection that is used now. */
    'net:now': async () => {
      await loadConnections();
      const link = connections().find(({ on, kind }) => on && kind !== 'vpn');
      if (link) openConnection(link.id);
      else runAction('settings:open', 'network');
    },
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'network') submit(target);
  });
  document.addEventListener('change', ({ target }) => {
    if (!('dns' in target.dataset)) return;
    if (target.value === 'own') {
      draw();
      openNetworkForm('dns');
    } else askComputer('The DNS server was not changed', 'dns', { server: target.value });
  });
}
