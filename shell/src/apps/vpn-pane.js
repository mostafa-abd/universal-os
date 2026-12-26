/** VPN: files of WireGuard and OpenVPN, as providers, companies and routers give them. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { attempt } from '../shell/device.js';
import { notify } from '../shell/notifications.js';
import { renderWindow } from '../shell/windows.js';
import { chooseFile } from './file-dialog.js';
import { connections, loadConnections, noConnection } from './connection-pane.js';
import { openForm, secret, send } from './password-dialog.js';
import { button, group, heading, intro, row, value } from './settings-rows.js';

let busy = '';
const draw = () => renderWindow('settings');
const list = () => connections().filter(({ kind }) => kind === 'vpn');

function vpnRow({ id, name, on: isOn, busy: starts }) {
  const isBusy = busy === id || starts;
  const change = `<button class="switch" role="switch" aria-checked="${isOn}" aria-label="${esc(name)}" ${on('vpn:turn', id)} ${isBusy ? 'disabled' : ''}><i></i></button>`;
  return row(
    esc(name),
    `<span class="setting-buttons">${button('link:open', id, 'Details…')}${change}</span>`,
    isBusy ? 'Please wait…' : isOn ? 'On. All outgoing data passes through it' : 'Off',
  );
}

export function vpnPane() {
  const all = list();
  return `${intro('vpn', 'Connects to the internet, or to your company, through an encrypted tunnel that no one in between can read.')}${group(...(all.length ? all.map(vpnRow) : [system ? noConnection('No VPN yet') : value('VPN', 'Only available on Universal OS')]))}<div class="setting-end"><span class="setting-buttons">${button('vpn:paste', '', 'Paste…')}${button('vpn:add', '', 'Add from File…')}</span></div>${heading('Where the file comes from')}<p class="setting-note">Your VPN provider, your company or your router provides a file for WireGuard (.conf) or OpenVPN (.ovpn). On the website of a provider, look for “manual setup” or “router”. A VPN hides your activity from the network, but the provider of the VPN can see it.</p>`;
}

function askWho({ id, name }) {
  openForm('vpn-who', {
    title: esc(name),
    text: 'This VPN requires you to sign in.',
    fields: `<input id="vpn-user" placeholder="User name" aria-label="User name" autocomplete="off" spellcheck="false" required maxlength="200">${secret('vpn-password', 'Password')}`,
    go: 'Connect',
    data: `data-link-id="${esc(id)}"`,
  });
}

async function added(work) {
  const made = await work;
  await loadConnections();
  if (made.asks) askWho(made);
  else notify('settings', made.name, 'Ready. Turn it on here or in the menu bar.');
}

const importFile = (path) =>
  added(call('net.vpn', path)).catch(({ message }) =>
    notify('settings', 'The VPN was not added', message),
  );

async function turn(id) {
  const vpn = list().find((one) => one.id === id);
  if (!vpn || busy) return;
  busy = id;
  draw();
  if (vpn.on) await attempt('The VPN is still connected', 'net.leave', id);
  else
    await call('net.vpn-on', id).catch(({ message }) => {
      if (/password|secret/i.test(message)) askWho(vpn);
      else notify('settings', `${vpn.name} is not connected`, message);
    });
  busy = '';
  loadConnections();
}

export const openVpnPane = () => system && loadConnections();

export function initVpnPane() {
  registerActions({
    'vpn:turn': turn,
    'vpn:add': async () => {
      const ends = /\.(conf|ovpn)$/i;
      const path = await chooseFile('Downloads', 'Choose the file of the VPN', ends, 'Add');
      if (path) importFile(path);
    },
    'vpn:paste': () =>
      openForm('vpn-text', {
        title: 'Paste a VPN',
        text: 'Some websites show the text in place of a file.',
        fields:
          '<input id="vpn-name" placeholder="Name" aria-label="Name" autocomplete="off" required maxlength="60"><textarea id="vpn-words" rows="7" aria-label="The words" placeholder="[Interface]" spellcheck="false" required maxlength="15000"></textarea>',
        go: 'Add',
      }),
  });
  document.addEventListener('submit', async ({ target: form }) => {
    if (form.dataset.form === 'vpn-text')
      send(form, 'Adding…', () =>
        added(call('net.vpn-text', $('#vpn-name').value, $('#vpn-words').value)),
      );
    if (form.dataset.form === 'vpn-who') {
      const who = { user: $('#vpn-user').value, password: $('#vpn-password').value };
      await send(form, 'Connecting…', () => call('net.vpn-on', form.dataset.linkId, who));
      loadConnections();
    }
  });
}
