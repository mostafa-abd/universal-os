/** The place "Network" in Files, and the window that connects a server. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { addPlace } from '../data/folders.js';
import {
  changeServer,
  cloudKinds,
  connectServer,
  findServer,
  forgetServer,
  initServerData,
  isOpenWay,
  kindOfAddress,
  listServers,
  lookAround,
  looksAround,
  missingTool,
  needsTool,
  serverKinds,
  serversAround,
  signInTo,
  stopConnecting,
} from '../data/servers.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item as menuItem, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';
import { eyeFor } from '../shell/secret-fields.js';
import { showDisk } from './file-disks.js';

let redraw = () => {};
/** The numbers of the servers that are being connected or left. Their button rests that long. */
const busy = new Set();

/* ---------- The place ---------- */

const isCloud = ({ server }) => server in cloudKinds;
const mark = (name) => `<span class="server-mark">${symbol(name, 1.7)}</span>`;

const row = (icon, name, about, buttons, more = '') =>
  `<li class="server-row" ${more}>${mark(icon)}<span><b>${esc(name)}</b><small>${esc(about)}</small></span>${buttons}</li>`;

function savedRow(server) {
  const { id, name, state, note, address, user } = server;
  const isOpen = state === 'ready';
  const waits = state === 'opening' || busy.has(id);
  const where = isCloud(server) ? cloudKinds[server.server] : address;
  const about = note || [where, user && `as ${user}`, isOpen && 'connected'].filter(Boolean);
  const button = waits
    ? '<button disabled>Connecting…</button>'
    : isOpen
      ? `<button ${on('disks:eject', id)}>Disconnect</button><button class="primary" ${on('files:go', `disk-${id}`)}>Open</button>`
      : `<button class="primary" ${on('servers:open', id)}>Connect</button>`;
  const more = `<button class="server-more" ${on('servers:menu', id)} aria-label="More for ${esc(name)}" title="More">${symbol('more', 2.6)}</button>`;
  const text = Array.isArray(about) ? about.join(' · ') : about;
  return row(
    isCloud(server) ? 'cloud' : 'server',
    name,
    text,
    button + more,
    `data-server="${id}"`,
  );
}

const section = (title, body, side = '') => `<section><h3>${title}${side}</h3>${body}</section>`;
const listOf = (rows) => `<ul class="server-list">${rows.join('')}</ul>`;

function aroundSection() {
  const saved = new Set(listServers().map(({ address }) => address));
  const found = (serversAround() ?? []).filter(({ address }) => !saved.has(address));
  const side = looksAround()
    ? '<small>Searching…</small>'
    : `<button class="link-button" ${on('servers:look')}>Search Again</button>`;
  const body = found.length
    ? listOf(
        found.map(({ name, address }) =>
          row(
            'server',
            name,
            address,
            `<button ${on('servers:connect', address)}>Connect</button>`,
          ),
        ),
      )
    : looksAround() || !serversAround()
      ? '<p>Computers and network disks that share folders appear here.</p>'
      : '<p>No device in this network announces shared folders. Some devices do not announce them: connect to them with their address, such as smb://192.168.1.10.</p>';
  return section('In this network', body, side);
}

function cloudSection() {
  const here = new Set(listServers().map(({ server }) => server));
  const rest = Object.entries(cloudKinds).filter(([kind]) => !here.has(kind));
  if (!rest.length) return '';
  const rows = rest.map(([kind, name]) =>
    row(
      'cloud',
      name,
      'You sign in on its own page',
      `<button ${on('servers:sign-in', kind)}>Connect</button>`,
    ),
  );
  return section('On the internet', listOf(rows));
}

function draw() {
  const saved = listServers();
  return `<div class="network-place" data-key="network">${
    saved.length ? section('Your servers', listOf(saved.map(savedRow))) : ''
  }${aroundSection()}${cloudSection()}<p><button class="server-new" ${on('servers:connect')}>Connect to Server…</button></p></div>`;
}

function status() {
  const open = listServers().filter(({ state }) => state === 'ready').length;
  return open ? `${open} connected` : 'Not connected to a server';
}

/* ---------- Connecting ---------- */

const hints = {
  smb: 'Leave the name and password empty to connect as a guest.',
  sftp: 'Without a password, your SSH key opens it.',
  webdav: 'For Nextcloud, copy the WebDAV address from its settings.',
  ftp: 'Leave both fields empty to connect without an account.',
};

const field = (id, label, value, more = '') =>
  `<label for="${id}">${label}</label>${eyeFor(more, `<input id="${id}" value="${esc(value)}" autocomplete="off" spellcheck="false" autocapitalize="off" ${more}>`)}`;

/** `wish` has the address, and for one that is saved also its id and user. */
function askFor({ id = '', name = '', address = '', user = '' }, reason = '') {
  const kinds = Object.entries(serverKinds)
    .map(([kind, [title]]) => `<button type="button" ${on('servers:kind', kind)}>${title}</button>`)
    .join('');
  const title = name ? `Connect to “${esc(name)}”` : 'Connect to a server';
  openLayer(
    `<form class="dialog server-dialog glass thick" data-form="server" data-server="${esc(id)}" role="dialog" aria-label="${title}"><span class="way-icon">${symbol('server')}</span><h2>${title}</h2><p class="server-note" role="status">${esc(reason)}</p>${id ? '' : `<div class="server-kinds" role="group" aria-label="Kind">${kinds}</div>`}<div class="server-fields">${field('server-address', 'Address', address, `placeholder="smb://server/folder" required maxlength="1000" ${id ? 'disabled' : ''}`)}${field('server-user', 'Name', user, 'maxlength="200"')}${field('server-password', 'Password', '', 'type="password" maxlength="1000"')}</div><label class="server-keep"><input type="checkbox" id="server-keep" checked> Remember this password</label><p class="server-hint"></p><div class="server-buttons"><button type="button" ${on('servers:cancel')}>Cancel</button><button class="primary">Connect</button></div></form>`,
    { dim: true },
  );
  follow();
  const first = address ? (user ? '#server-password' : '#server-user') : '#server-address';
  $(first).focus();
}

/** What the window says about the address that stands there now. */
function follow() {
  const text = $('#server-address')?.value ?? '';
  const kind = kindOfAddress(text);
  document
    .querySelectorAll('.server-kinds button')
    .forEach((node) => node.setAttribute('aria-pressed', node.dataset.value === kind));
  const needs = needsTool(text) && missingTool();
  const lacksFolder = kind === 'smb' && needsTool(text) && !/[/\\]{2}$/.test(text.trim());
  $('.server-hint').textContent = [
    isOpenWay(text) &&
      'This connection is not encrypted: others in the network can read the password.',
    kind && hints[kind],
    lacksFolder &&
      (needs
        ? `With a folder, such as ${text.trim().replace(/[/\\]+$/, '')}/films, it opens immediately. Without one, a program of ${needs} MB is downloaded once from Debian to request the list of folders from the server.`
        : 'Next, you choose one of its folders.'),
    needs &&
      !lacksFolder &&
      kind !== 'smb' &&
      `The first time, a program of ${needs} MB for servers is downloaded from Debian.`,
  ]
    .filter(Boolean)
    .join(' ');
  $('.server-dialog .primary').textContent = needs ? 'Download and Connect' : 'Connect';
}

/** Puts the beginning of another kind in front of the address. */
function useKind(kind) {
  const node = $('#server-address');
  const rest = node.value.replace(/^\s*[a-z]*:\/\//i, '').replace(/^\\\\/, '');
  node.value = serverKinds[kind][1] + rest;
  node.focus();
  follow();
}

/** While something runs, the window waits and says how far it is. */
function wait(form, text) {
  form
    .querySelectorAll('input, .primary, .server-kinds button, .server-folders button')
    .forEach((node) => {
      node.dataset.rest ??= node.disabled;
      node.disabled = text !== null || node.dataset.rest === 'true';
      if (text === null) delete node.dataset.rest;
    });
  if (text !== null) $('.server-note', form).textContent = text;
}

const progressOf = ({ percent }) =>
  percent === undefined
    ? 'Connecting…'
    : `Downloading the program for servers, ${Math.round(percent)} %…`;

async function submit(form) {
  const user = $('#server-user').value.trim();
  const password = $('#server-password').value;
  const wish = {
    ...(form.dataset.server && { id: Number(form.dataset.server) }),
    address: $('#server-address').value.trim(),
    user,
    password,
    keep: $('#server-keep').checked,
    guest: !user,
  };
  wait(form, 'Connecting…');
  const say = (news) => form.isConnected && wait(form, progressOf(news));
  try {
    const { id, folders } = await connectServer(wish, (news) => {
      say(news);
      if (news.percent >= 80) say({});
    });
    if (folders) return form.isConnected && chooseFolder(form, folders);
    if (form.isConnected) {
      closeDialog(form);
      showDisk(id);
    } else notify('files', findServer(id)?.name ?? 'Files', 'It is now connected.');
  } catch ({ message }) {
    if (!form.isConnected) return message !== 'Stopped' && notify('files', wish.address, message);
    wait(form, null);
    form.classList.remove('picks-folder');
    follow();
    $('.server-note', form).textContent = message;
    $('#server-password').select();
  }
}

/** The server named its folders. One click connects one of them. */
function chooseFolder(form, folders) {
  wait(form, null);
  const say = (text) => ($('.server-note', form).textContent = text);
  if (!folders.length) return say('This server does not share any folder with this user.');
  if (folders.length === 1) return connectFolder(folders[0]);
  say('Which folder do you want to connect?');
  form.classList.add('picks-folder');
  $('.server-hint', form).innerHTML = `<span class="server-folders">${folders
    .map(
      (name) =>
        `<button type="button" ${on('servers:folder', name)}>${symbol('folder')}<span dir="auto">${esc(name)}</span></button>`,
    )
    .join('')}</span>`;
  $('.server-folders button', form).focus();
}
function connectFolder(name) {
  const field = $('#server-address');
  const address = field.value.trim().replaceAll('\\', '/').replace(/^\/\//, 'smb://');
  field.value = `${address.replace(/\/+$/, '')}/${name.replace(/[%?#]/g, encodeURIComponent)}`;
  submit($('.server-dialog'));
}

/** Connects one that is saved. When that fails, the window for its password says why. */
async function open(id) {
  const server = findServer(id);
  if (!server || busy.has(server.id)) return;
  if (server.asks) return askFor(server);
  busy.add(server.id);
  redraw();
  try {
    await call('disks.open', server.id);
    showDisk(server.id);
  } catch ({ message }) {
    if (isCloud(server)) notify('files', server.name, message);
    else askFor(server, message);
  }
  busy.delete(server.id);
  redraw();
}

/* ---------- Disks on the internet ---------- */

let link = '';

function askCloud(kind) {
  const needs = missingTool();
  const name = cloudKinds[kind];
  openLayer(
    `<form class="dialog server-dialog glass thick" data-form="cloud" data-kind="${kind}" role="dialog" aria-label="Connect ${name}"><span class="way-icon">${symbol('cloud')}</span><h2>Connect ${name}</h2><p class="server-note" role="status">Your browser opens the page of ${name}. Sign in there and allow access: Universal OS never sees your password.</p><p class="server-hint">The files stay on the internet and are downloaded when you open them, so this requires a connection.${needs ? ` The first time, a program of ${needs} MB for servers is downloaded from Debian.` : ''}</p><div class="server-buttons"><button type="button" ${on('servers:cancel')}>Cancel</button><button class="primary">Continue</button></div></form>`,
    { dim: true },
  );
}

async function signIn(form) {
  const { kind } = form.dataset;
  link = '';
  wait(form, 'Waiting for the page…');
  const listen = ({ percent, signIn: page }) => {
    if (!form.isConnected) return;
    if (page) {
      link = page;
      wait(form, 'Sign in on the page in your browser. This window continues automatically.');
      $('.server-hint', form).innerHTML =
        `Did no page open? <button type="button" class="link-button" ${on('servers:page')}>Open It Again</button>`;
    } else if (percent !== undefined) wait(form, progressOf({ percent }));
  };
  try {
    const { id } = await signInTo(kind, listen);
    closeDialog(form);
    showDisk(id);
  } catch ({ message }) {
    if (!form.isConnected) return;
    wait(form, null);
    $('.server-note', form).textContent = message;
  }
}

/* ---------- Changing what is saved ---------- */

const tell = (id, work) =>
  work.catch(({ message }) => notify('files', findServer(id)?.name ?? 'Files', message));

function askName(id) {
  const { name } = findServer(id);
  openLayer(
    `<form class="dialog server-dialog glass thick" data-form="server-name" data-server="${id}" role="dialog" aria-label="Rename the server"><h2>Rename “${esc(name)}”</h2><p>Only its name on this computer changes.</p><div class="server-fields one">${field('server-name', 'Name', name, 'required maxlength="60"')}</div><div class="server-buttons"><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Rename</button></div></form>`,
    { dim: true },
  );
  $('#server-name').select();
}

function askForget(id) {
  const { name } = findServer(id);
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Forget the server"><h2>Forget “${esc(name)}”?</h2><p>Its address and password will be deleted from this computer. Nothing on the server changes.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('servers:forget', id)}>Forget</button></div></div>`,
    { dim: true },
  );
}

function serverMenu(id) {
  const server = findServer(id);
  if (!server) return null;
  const isOpen = server.state === 'ready';
  return (
    (isOpen
      ? menuItem('Open', 'files:go', `disk-${id}`) + menuItem('Disconnect', 'disks:eject', id)
      : menuItem('Connect', 'servers:open', id)) +
    (isCloud(server) ? '' : menuItem('Change Name and Password…', 'servers:edit', id)) +
    line +
    menuItem('Connect at Sign-In', 'servers:auto', id, {
      checked: server.auto,
      disabled: server.asks,
    }) +
    menuItem('Rename…', 'servers:rename', id) +
    line +
    menuItem('Forget…', 'servers:forget-ask', id, { icon: 'trash' })
  );
}

/** `changed()` draws the window of Files again. */
export function initServers({ changed }) {
  redraw = changed;
  addPlace('network', { name: 'Network', mark: 'server', look: 'network', draw, status });
  initServerData(changed);
  addContextMenu('[data-server]', ({ dataset }) => serverMenu(dataset.server));
  registerActions({
    'servers:connect': (address) => askFor({ address }),
    'servers:open': open,
    'servers:edit': (id) => askFor(findServer(id)),
    'servers:look': lookAround,
    'servers:folder': connectFolder,
    'servers:kind': useKind,
    'servers:sign-in': askCloud,
    'servers:page': () => link && call('web.open', link).catch(() => {}),
    'servers:cancel': () => (stopConnecting(), closeLayer()),
    'servers:rename': askName,
    'servers:auto': (id) => tell(id, changeServer(id, { auto: !findServer(id).auto })),
    'servers:forget-ask': askForget,
    'servers:forget': (id) => (closeLayer(), tell(id, forgetServer(id))),
    'servers:menu': (id) => {
      const node = $(`[data-server="${id}"] .server-more`);
      const { right, bottom } = node.getBoundingClientRect();
      node.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: right, clientY: bottom + 4 }),
      );
    },
  });
  document.addEventListener('input', ({ target }) => target.id === 'server-address' && follow());
  document.addEventListener('submit', (event) => {
    const form = event.target;
    const run = {
      server: submit,
      cloud: signIn,
      'server-name': () => {
        const { server } = form.dataset;
        const name = $('#server-name').value.trim();
        closeLayer();
        tell(server, changeServer(server, { name }));
      },
    }[form.dataset.form];
    if (!run) return;
    event.preventDefault();
    run(form);
  });
}

/** The place was opened. */
export const enterNetwork = () => {
  if (!serversAround()) lookAround();
};
