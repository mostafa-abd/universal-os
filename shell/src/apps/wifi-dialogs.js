/** Dialogs for Wi-Fi: other networks, networks with a user name, and showing a password. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, status } from '../core/system.js';
import { qrCode } from '../art/qr.js';
import { runAction } from '../core/actions.js';
import { notify } from '../shell/notifications.js';
import { addressNote } from '../shell/own-address.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { choice, openForm, secret, send } from './password-dialog.js';
import { withProof } from './proof.js';

const field = (id, label, more = '') =>
  `<input id="${id}" placeholder="${label}" aria-label="${label}" autocomplete="off" spellcheck="false" ${more}>`;

const safety = [
  ['wpa', 'WPA2 or WPA3 password'],
  ['wpa3', 'Only WPA3 password'],
  ['company', 'User name and password'],
  ['none', 'No password'],
];
const ways = [
  ['peap', 'PEAP, the most common method'],
  ['ttls', 'TTLS with PAP'],
  ['ttls-mschap', 'TTLS with MSCHAPv2'],
];

/** The fields change with the kind of network, and keep what was typed. */
function fieldsFor(kind) {
  if (kind === 'none') return '';
  if (kind !== 'company') return secret('other-password', 'Password');
  return `${field('other-user', 'User name', 'required maxlength="200"')}${secret('other-password', 'Password')}${choice('other-way', 'Sign-in method', ways)}${field('other-server', 'Name of the server (optional)', 'maxlength="200"')}<small>Your school or company can provide the name of the server. It prevents a false network with the same name from obtaining your password.</small>`;
}

function openOther(name = '', kind = 'wpa') {
  openForm('wifi-other', {
    title: name ? `Join “${esc(name)}”` : 'Hidden network',
    text: name
      ? 'This network requires a user name of your own.'
      : 'For a network that does not show its name.',
    fields: `${name ? '' : field('other-name', 'Name of the network', 'required maxlength="32"')}${name ? '' : choice('other-safety', 'Kind', safety, kind)}<div id="other-more" class="more-fields">${fieldsFor(kind)}</div>${addressNote()}`,
    go: 'Join',
    data: `data-network="${esc(name)}" data-kind="${kind}"`,
  });
}

const typed = (id) => $(`#${id}`)?.value ?? '';

async function submitOther(form) {
  const { network } = form.dataset;
  const wish = {
    name: network || typed('other-name'),
    hidden: !network,
    security: network ? form.dataset.kind : typed('other-safety'),
    user: typed('other-user'),
    password: typed('other-password'),
    way: typed('other-way'),
    server: typed('other-server'),
  };
  if (await send(form, 'Joining…', () => call('net.join', wish))) runAction('wifi:search');
}

/** Shows the password and a code for the camera of a phone. */
async function share(id) {
  let found;
  try {
    found = await withProof(() => call('net.secret', id));
    if (!found) return;
  } catch ({ message }) {
    return notify('settings', 'The password cannot be shown', message);
  }
  openLayer(
    `<div class="dialog wifi-share glass thick" role="dialog" aria-label="Share the network"><h2>${esc(found.name)}</h2><p>Point the camera of a phone at this code, and it joins the network.</p>${qrCode(found.code, 'Code for the network')}${found.password ? `<code>${esc(found.password)}</code>` : '<p>This network has no password.</p>'}<div>${found.password ? `<button ${on('wifi:copy-password', id)}>Copy Password</button>` : ''}<button class="primary" ${on('layer:close')}>Done</button></div></div>`,
    { dim: true },
  );
}

/** Whether this network wants its guests to sign in on a page. Hotels and cafés do. */
export async function lookForSignIn() {
  const page = await call('net.sign-in').catch(() => null);
  if (!page) return false;
  notify(
    'settings',
    status()?.network?.name || 'This network',
    'It first requires you to sign in.',
  );
  call('web.open', page).catch(() => runAction('browser:go', page));
  return true;
}

export function initWifiDialogs() {
  registerActions({
    'wifi:other': () => openOther(),
    'wifi:company': (name) => openOther(name, 'company'),
    'wifi:share': share,
    'wifi:copy-password': async (id) => {
      closeLayer();
      try {
        // The system copies it itself, so that it stays out of the history of the clipboard.
        const done = await withProof(() => call('passwords.copy', 'network', id).then(() => true));
        if (done) notify('settings', 'Copied', 'The password was copied to the clipboard.');
      } catch ({ message }) {
        notify('settings', 'The password was not copied', message);
      }
    },
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'wifi-other') submitOther(target);
  });
  document.addEventListener('change', ({ target }) => {
    if (target.id === 'other-safety') $('#other-more').innerHTML = fieldsFor(target.value);
  });
}
