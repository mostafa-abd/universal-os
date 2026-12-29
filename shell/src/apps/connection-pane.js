/** One connection with all that belongs to it, and the list of all networks this computer knows. */
import { inRow } from '../core/language.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { formatBytes } from '../data/home-files.js';
import { bandOf, kinds, lastUsed, safetyOf } from '../data/network.js';
import { attempt } from '../shell/device.js';
import { notify } from '../shell/notifications.js';
import { renderWindow } from '../shell/windows.js';
import { openForm, send } from './password-dialog.js';
import {
  LOOKING,
  button,
  group,
  heading,
  intro,
  menuRow,
  problem,
  row,
  switchRow,
  value,
} from './settings-rows.js';

const state = { id: '', link: null, list: null, problem: '', error: '', busy: false };
const draw = () => renderWindow('settings');

export const connections = () => state.list ?? [];
/** What stands where no connection is: `text` only when the system has said that there is none. */
export const noConnection = (text) =>
  state.list ? value(text, '') : state.problem ? value(esc(state.problem), '') : LOOKING;
const listeners = [];
/** Tells about every new look at the list. */
export const onConnections = (listener) => listeners.push(listener);

export async function loadConnections() {
  if (!system) return;
  try {
    Object.assign(state, { list: await call('net.list'), problem: '' });
  } catch ({ message }) {
    state.problem = message;
  }
  listeners.forEach((listener) => listener());
  draw();
}

async function load() {
  const { id } = state;
  if (!id) return;
  const answer = await call('net.details', id).then(
    (link) => ({ link, error: '' }),
    ({ message }) => ({ link: null, error: message }),
  );
  // Another one was opened meanwhile.
  if (id !== state.id) return;
  Object.assign(state, answer);
  draw();
}

/** Changes it, and shows what became of that. */
async function change(changes) {
  state.busy = true;
  draw();
  await attempt('The connection was not changed', 'net.change', state.id, changes);
  state.busy = false;
  load();
}

/* ---------- One connection ---------- */

const lines = (list) => list.map(esc).join('<br>');
const fact = (name, text) => (text ? [value(name, text)] : []);

function airRows({ air }) {
  if (!air) return [];
  return [
    ...fact('Signal', `${air.signal}%`),
    ...fact('Speed of the radio', esc(air.rate)),
    ...fact('Channel', esc(inRow([air.channel, bandOf(air.frequency)].filter(Boolean)))),
    ...fact('Protection', esc(safetyOf(air.security))),
  ];
}

function nowPart({ now, kind }) {
  if (!now) return '';
  return (
    heading('Now') +
    group(
      ...airRows(now),
      ...(kind === 'cable' ? fact('Speed', esc(now.speed)) : []),
      ...(now.come == null
        ? []
        : fact(
            'Since the start',
            `${formatBytes(now.come)} received, ${formatBytes(now.gone)} sent`,
          )),
      ...fact(now.addresses.length > 1 ? 'Addresses' : 'Address', lines(now.addresses)),
      ...fact('Router', lines([now.gateway, now.gateway6].filter(Boolean))),
      ...fact('DNS servers', lines(now.dns)),
      ...fact('Hardware address', esc(now.mac)),
      ...fact('Adapter', esc([now.maker, now.model].filter(Boolean).join(' '))),
    )
  );
}

function choices(link) {
  const { kind, auto, metered, mac, own, dns } = link;
  const wireless = kind === 'wifi';
  return (
    heading('Choices') +
    group(
      switchRow('Connect automatically', auto, on('link:auto'), '', state.busy),
      menuRow(
        'data-link="metered"',
        'Metered',
        [
          ['unknown', 'Automatic'],
          ['yes', 'Yes'],
          ['no', 'No'],
        ],
        metered,
        'App updates wait for another network if this connection is charged by use',
      ),
      ...(wireless || kind === 'cable'
        ? [
            menuRow(
              'data-link="mac"',
              'Private address',
              [
                ['stable', 'One for this network'],
                ['random', 'A new one each time'],
                ['real', 'Off'],
              ],
              mac,
              'Networks without a password receive a private address by default, so that they cannot recognize this computer elsewhere',
            ),
          ]
        : []),
    ) +
    (kind === 'vpn'
      ? ''
      : group(
          row(
            'Address',
            button('link:address', '', own ? 'Change…' : 'Set…', state.busy),
            own ? esc(`${link.address}, router ${link.gateway || 'none'}`) : 'From the router',
          ),
          row(
            'DNS servers',
            button('link:dns', '', dns.length ? 'Change…' : 'Set…', state.busy),
            dns.length ? esc(dns.join(', ')) : 'From the router',
          ),
        ))
  );
}

export function connectionPane() {
  const { link } = state;
  if (state.error) return problem(state.error);
  if (!link)
    return group(system ? LOOKING : value('Connections', 'Only available on Universal OS'));
  const { kind, on: isOn, secured, company } = link;
  const actions = [
    kind === 'wifi' && secured && !company ? button('wifi:share', link.id, 'Share…') : '',
    button(isOn ? 'link:leave' : 'link:use', link.id, isOn ? 'Disconnect' : 'Connect', state.busy),
    button('link:forget', link.id, kind === 'wifi' ? 'Forget…' : 'Remove…', state.busy),
  ];
  return `${heading(esc(link.name))}${group(row(kinds[kind] ?? 'Connection', `<span class="setting-buttons">${actions.join('')}</span>`, isOn ? 'Connected' : 'Not connected'))}${nowPart(link)}${choices(link)}`;
}

/* ---------- Dialogs ---------- */

const field = (id, label, now) =>
  `<label class="field">${label}<input id="${id}" value="${esc(now)}" autocomplete="off" spellcheck="false" maxlength="200"></label>`;

const dialogs = {
  address: {
    title: 'Own address',
    text: 'Only if you were given these numbers. Empty fields let the router choose.',
    fields: ({ address, gateway }) =>
      field('link-address', 'Address', address) + field('link-gateway', 'Router', gateway),
    read() {
      const address = $('#link-address').value.trim();
      return { own: Boolean(address), address, gateway: $('#link-gateway').value.trim() };
    },
  },
  dns: {
    title: 'DNS servers',
    text: 'They translate the names of pages into addresses. For encrypted ones for all networks, use Private DNS.',
    fields: ({ dns }) =>
      field('link-dns-1', 'First', dns[0] ?? '') + field('link-dns-2', 'Second', dns[1] ?? ''),
    read: () => ({ dns: [$('#link-dns-1').value, $('#link-dns-2').value] }),
  },
};

function openDialog(what) {
  const { title, text, fields } = dialogs[what];
  openForm('link', {
    title,
    text,
    fields: fields(state.link),
    go: 'Save',
    data: `data-what="${what}"`,
  });
}

async function submit(form) {
  const changes = dialogs[form.dataset.what].read();
  if (await send(form, 'Saving…', () => call('net.change', state.id, changes))) load();
}

/* ---------- Known networks ---------- */

function knownRow(link, at, list) {
  const move = (to, label, icon) =>
    `<button class="icon-button" ${on('link:move', `${link.id} ${to}`)} aria-label="${label}" ${list[at + to] ? '' : 'disabled'}>${icon}</button>`;
  const order =
    list.length > 1 ? move(-1, 'Before the others', '↑') + move(1, 'After the next', '↓') : '';
  return row(
    esc(link.name),
    `<span class="setting-buttons">${order}${button('link:open', link.id, 'Details…')}</span>`,
    link.on
      ? 'Connected'
      : `${lastUsed(link.used)}${link.auto ? '' : ' · does not connect by itself'}`,
  );
}

const known = () => connections().filter(({ kind, hotspot }) => kind === 'wifi' && !hotspot);

export function knownPane() {
  const list = known();
  return (
    intro(
      'known-networks',
      'When several networks are in range, the first one in this list is used.',
    ) + group(...(list.length ? list.map(knownRow) : [noConnection('No networks yet')]))
  );
}

async function move(id, by) {
  const ids = known().map((link) => link.id);
  const at = ids.indexOf(id);
  [ids[at], ids[at + by]] = [ids[at + by], ids[at]];
  await attempt('The order was not changed', 'net.order', ids);
  loadConnections();
}

export function openConnection(id) {
  Object.assign(state, { id, link: null, error: '' });
  runAction('settings:open', 'connection');
}

/** Runs one of the simple requests and shows the connection as it is after that. */
async function act(title, name, id) {
  state.busy = true;
  draw();
  const worked = await attempt(title, name, id);
  state.busy = false;
  await loadConnections();
  if (id === state.id) load();
  return worked;
}

export function openConnectionPane(id) {
  if (id === 'connection') load();
  if (id === 'known-networks') loadConnections();
}

export function initConnectionPane() {
  registerActions({
    'link:open': openConnection,
    'link:auto': () => change({ auto: !state.link.auto }),
    'link:address': () => openDialog('address'),
    'link:dns': () => openDialog('dns'),
    'link:use': (id) => act('Not connected', 'net.use', id),
    'link:leave': (id) => act('Still connected', 'net.leave', id),
    'link:move': (what) => {
      const [id, by] = what.split(' ');
      move(id, Number(by));
    },
    'link:forget': (id) => {
      const { name, kind } = state.link;
      openForm('link-forget', {
        title: kind === 'wifi' ? `Forget “${esc(name)}”?` : `Remove “${esc(name)}”?`,
        text:
          kind === 'wifi'
            ? 'Its password will be deleted from this computer.'
            : 'The settings of this connection will be deleted from this computer.',
        fields: '',
        go: kind === 'wifi' ? 'Forget' : 'Remove',
        data: `data-link-id="${esc(id)}"`,
      });
    },
  });
  document.addEventListener('submit', async ({ target }) => {
    if (target.dataset.form === 'link') submit(target);
    if (target.dataset.form === 'link-forget') {
      const { name } = state.link;
      const { linkId } = target.dataset;
      if (await send(target, 'Please wait…', () => call('net.forget', linkId))) {
        notify('settings', name, 'This connection was removed.');
        runAction('settings:back');
        loadConnections();
      }
    }
  });
  document.addEventListener('change', ({ target }) => {
    if (target.dataset.link) change({ [target.dataset.link]: target.value });
  });
}
