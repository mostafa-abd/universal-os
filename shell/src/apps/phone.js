/**
 * Phones and other computers: their messages, calls, notifications and files. The program behind
 * the shell talks to them, see system/src/phone. Each part of the window has a file of its own.
 */
import { registerActions, runAction } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { ask, onNews } from '../data/phone-ask.js';
import { batteryLine, isApple, linkFor, readLink, stateLine } from '../data/phone.js';
import { formatBytes } from '../data/home-files.js';
import { setBadge } from '../shell/dock.js';
import { item, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, layerIsOpen, openLayer } from '../shell/overlays.js';
import { placeOfDisk } from './file-disks.js';
import { addPage, initPhoneAdd, stopLooking } from './phone-add.js';
import {
  callsBody,
  callsMiddle,
  heardCalls,
  initPhoneCalls,
  loadCalls,
  phonePanel,
  setNumber,
} from './phone-calls.js';
import { initPhoneRing, startRinging } from './phone-ring.js';
import {
  hotspotPage,
  initPhoneShare,
  linkPage,
  loadHotspot,
  moveRows,
  nearbyPage,
} from './phone-share.js';
import {
  app,
  button,
  current,
  draw,
  emptyPage,
  fail,
  isOpen,
  phoneOf,
  phones,
  reveal,
  show,
  tellPhone,
} from './phone-state.js';
import { heardNotices, initPhoneTalk, loadNotices, noticesPage } from './phone-talk.js';
import { group, heading, row } from './settings-rows.js';
import { heardMessages, heardPhone, newText, openNotice } from './texts.js';
import { segmented, sidebarNav, toolGroup } from './ui.js';

const tabs = [
  ['overview', 'Overview'],
  ['calls', 'Calls'],
  ['notices', 'Notifications'],
];
const places = [
  ['nearby', 'Nearby', 'nearby'],
  ['link', 'Link for Any Device', 'web'],
  ['hotspot', 'Hotspot', 'hotspot'],
];

/* ---------- Loading ---------- */

let looking = null;

/** Devices look for each other only while this window is open. */
function look() {
  if (!isOpen()) return ((looking = clearInterval(looking)), stopLooking());
  ask('look').then(accept, ({ message }) => {
    app.problem = message;
    draw();
  });
}

function accept(data) {
  const isFirst = !app.data;
  Object.assign(app, { data, problem: '' });
  choosePage();
  setBadge('phone', data.asks.length);
  heardCalls(data);
  heardPhone();
  if (isFirst) loadTab();
  draw();
}

/** For Messages: what is known of the linked phones, and one look for those that are not near. */
export async function wakePhones() {
  const data = await ask(system ? 'known' : 'look').catch(() => null);
  if (!data) return;
  accept(data);
  if (system && phones().some(({ near }) => !near)) ask('look').then(accept, () => {});
}

/** Fetches what the part of a device shows, when it is opened. */
function loadTab() {
  const phone = current();
  if (!phone) return app.page === 'hotspot' && loadHotspot();
  if (app.tab === 'calls') loadCalls();
  if (app.tab === 'notices') loadNotices();
}

const go = (page, device, tab) => {
  show(page, device, tab);
  loadTab();
};

/* ---------- The sidebar ---------- */

const icons = { phone: 'phone', tablet: 'tablet', laptop: 'laptop', desktop: 'desktop', tv: 'tv' };
const iconOf = ({ kind }) => icons[kind] ?? 'desktop';

const deviceRow = (phone) =>
  `<button class="phone-row ${phone.near ? '' : 'away'}" ${on('phone:device', phone.id)} ${current()?.id === phone.id ? 'aria-current="page"' : ''}>${symbol(iconOf(phone))}<span><b dir="auto">${esc(phone.name)}</b><small>${phone.near ? 'Connected' : 'Not connected'}</small></span>${phone.battery ? `<small>${phone.battery.charge}%</small>` : ''}</button>`;

const placeRow = ([id, name, icon]) =>
  `<button ${on('phone:page', id)} ${app.page === id ? 'aria-current="page"' : ''}>${symbol(icon)}<span>${name}</span></button>`;

const sidebar = () =>
  sidebarNav(
    `${phones().length ? `<h3>Devices</h3>${phones().map(deviceRow).join('')}` : ''}<button ${on('phone:page', 'add')} ${app.page === 'add' ? 'aria-current="page"' : ''}>${symbol('plus')}<span>Add Device…</span></button><h3>Share</h3>${places.map(placeRow).join('')}`,
  );

/* ---------- Questions ---------- */

const listOf = ({ files, count }) =>
  `${files
    .slice(0, 3)
    .map((name) => esc(name))
    .join(', ')}${count > 3 ? ` and ${count - 3} more` : ''}`;

function question({ key, kind, name, code, files, count, size, text }) {
  const answer = (yes, label) =>
    `<button class="text-button ${yes ? 'primary' : ''}" ${on('phone:answer', `${yes ? 'yes' : 'no'} ${key}`)}>${label}</button>`;
  const isLink = kind !== 'files';
  const title = isLink ? `Link with “${esc(name)}”?` : `“${esc(name)}” wants to send you something`;
  const what = isLink
    ? code
      ? `Only link it if that device shows the same code: <strong>${esc(code)}</strong>`
      : 'Only link a device that you have in front of you.'
    : text
      ? `A text: “${esc(text)}”`
      : `${listOf({ files, count })}${size ? ` · ${formatBytes(size)}` : ''}`;
  return `<div class="phone-ask" role="alert" data-key="${esc(key)}">${symbol(isLink ? 'link' : 'downloads', 1.6)}<div><b>${title}</b><p>${what}</p></div><div class="setting-buttons">${answer(false, 'Decline')}${answer(true, isLink ? 'Link' : 'Accept')}</div></div>`;
}

const questions = () => (app.data?.asks ?? []).map(question).join('');

/* ---------- A device ---------- */

/** A drawing of a device in its own shape, with the light of the desktop on its screen. */
function deviceArt(phone) {
  const [w, h, r] = { phone: [54, 104, 12], tablet: [84, 108, 10] }[phone.kind] ?? [132, 84, 8];
  const isFlat = w > h;
  const base = isFlat
    ? `<rect class="base" x="-12" y="${h + 1}" width="${w + 24}" height="7" rx="3.5"/>`
    : '';
  const pill =
    phone.kind === 'phone'
      ? `<rect class="pill" x="${w / 2 - 8}" y="7" width="16" height="4.500" rx="2.200"/>`
      : '';
  return `<svg class="device-art ${phone.near ? '' : 'away'}" viewBox="-14 -2 ${w + 28} ${h + 14}" style="height:${h + 14}px" aria-hidden="true"><defs><linearGradient id="phone-screen" x2="1" y2="1"><stop stop-color="#7cd4ff"/><stop offset=".5" stop-color="#3d7bff"/><stop offset="1" stop-color="#8a4dff"/></linearGradient></defs><rect class="case" width="${w}" height="${h}" rx="${r}"/><rect x="3" y="3" width="${w - 6}" height="${h - 6}" rx="${r - 3}" fill="url(#phone-screen)"/>${pill}${base}</svg>`;
}

const bigButton = (icon, label, action, value, disabled) =>
  `<button ${on(action, value)} ${disabled ? 'disabled' : ''}><i>${symbol(icon, 1.7)}</i>${label}</button>`;

function mediaCard(phone) {
  const media = phone.wifi?.near && phone.wifi.talk?.media;
  if (!media) return '';
  const press = (action, label, icon) => ({
    action: 'phone:media',
    value: action,
    label,
    icon,
  });
  return `<div class="group phone-media"><i>${symbol('note', 1.7)}</i><div><b dir="auto">${esc(media.title)}</b><small dir="auto">${esc(media.artist || media.player)}</small></div>${toolGroup([press('Previous', 'Previous', 'prev'), press('PlayPause', media.playing ? 'Pause' : 'Play', media.playing ? 'pause' : 'play'), press('Next', 'Next', 'next')])}</div>`;
}

/** What is linked, and what the other link would add. */
function linkRows(phone) {
  const isPhone = ['phone', 'tablet'].includes(phone.kind);
  const apple = isApple(phone);
  const word = (link) => (link.near ? 'Connected' : 'Out of range');
  const rows = [];
  if (phone.wifi)
    rows.push(
      row('Wi-Fi', `<span class="value">${word(phone.wifi)}</span>`, 'With the app KDE Connect'),
    );
  else if (isPhone)
    rows.push(
      row(
        'Wi-Fi',
        button('phone:guide', apple ? 'iphone' : 'android', 'Set Up…'),
        apple
          ? 'For files, the clipboard and finding devices'
          : 'For files, notifications, music and the clipboard',
      ),
    );
  if (phone.blue)
    rows.push(
      row(
        'Bluetooth',
        phone.blue.near
          ? `<span class="value">Connected</span>`
          : button('phone:connect', phone.blue.id, 'Connect'),
        phone.blue.talk?.trouble ? esc(phone.blue.talk.trouble) : 'Calls, messages and contacts',
      ),
    );
  else if (isPhone)
    rows.push(
      row(
        'Bluetooth',
        button('phone:guide', 'bluetooth', 'Set Up…'),
        'Take calls here, with the microphone and speakers of this computer',
      ),
    );
  return rows.length ? heading('Links') + group(...rows) : '';
}

/** Said where people look for it, not only in the documentation. */
const appleNote = `<p class="phone-note">${symbol('info')}<span>An iPhone shares less with other systems than an Android phone does. Calls, contacts and new messages work over Bluetooth, but older messages, groups and pictures in messages do not. Notifications of other apps cannot be shown here yet.</span></p>`;

function overview(phone) {
  const has = (ability) => Boolean(linkFor(phone, ability));
  const moves = app.data.moves.filter(({ device }) => device === phone.name);
  const battery = batteryLine(phone.battery);
  const isPhone = ['phone', 'tablet'].includes(phone.kind) || phone.blue;
  return `<div class="phone-page"><header class="phone-hero">${deviceArt(phone)}<h2 dir="auto">${esc(phone.name)}</h2><p>${stateLine(phone)}${battery ? ` · Battery ${battery}` : ''}</p><div class="big-buttons">${isPhone ? bigButton('bubble', 'Messages', 'phone:messages', phone.id, false) : ''}${bigButton('share', 'Send Files', 'phone:pick', phone.id, !has('files'))}${bigButton('copy', 'Send Clipboard', 'phone:clip', phone.id, !has('clipboard'))}${bigButton('documents', 'Open Files', 'phone:browse', phone.id, !has('browse'))}${bigButton('ring', 'Ring the Phone', 'phone:ring', phone.id, !has('find'))}</div></header>${phone.near ? '' : `<p class="phone-note">${symbol('info')}<span>Connect it to the same network as this computer, with KDE Connect open, or bring it near enough for Bluetooth. It then connects automatically.</span></p>`}${mediaCard(phone)}${moves.length ? heading('Files') + moveRows(moves) : ''}${linkRows(phone)}${isApple(phone) ? appleNote : ''}<div class="phone-end">${button('phone:rules', '', 'Permissions…')}${button('phone:unlink-ask', phone.id, 'Unlink…')}</div></div>`;
}

function askUnlink(id) {
  const phone = phoneOf(id);
  if (!phone) return;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Unlink the device"><span class="way-icon">${symbol(iconOf(phone))}</span><h2>Unlink “${esc(phone.name)}”?</h2><p>It can no longer send you anything, and its messages and calls are no longer shown here. You can link it again at any time.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('phone:unlink', id)}>Unlink</button></div></div>`,
    { dim: true },
  );
}

/* ---------- The window ---------- */

const titles = {
  add: 'Add a Device',
  nearby: 'Nearby',
  link: 'Link for Any Device',
  hotspot: 'Hotspot',
};

function body(phone) {
  if (app.page === 'add') return addPage();
  if (app.page === 'nearby') return nearbyPage();
  if (app.page === 'link') return linkPage();
  if (app.page === 'hotspot') return hotspotPage();
  if (app.tab === 'calls') return callsBody(phone);
  if (app.tab === 'notices') return noticesPage(phone);
  return overview(phone);
}

/** When the device on the page is gone, or there was none yet. */
function choosePage() {
  if (app.page === 'device' && !phoneOf(app.device)) app.page = '';
  if (app.page) return;
  const best = phones().find(({ near }) => near) ?? phones()[0];
  Object.assign(app, best ? { page: 'device', device: best.id } : { page: 'add' });
}

function render() {
  if (!looking && isOpen()) {
    looking = setInterval(look, 25_000);
    look();
  }
  const className = 'phone three-columns';
  if (!app.data)
    return {
      className,
      sidebar: sidebarNav(''),
      heading: '',
      body: app.problem
        ? emptyPage(
            'phone',
            'Phone did not start',
            esc(app.problem),
            button('phone:again', '', 'Try Again'),
          )
        : '<p class="empty">Loading…</p>',
    };
  // System Settings can have fetched the devices before this window was open.
  choosePage();
  const phone = current();
  const isPhone = phone && (['phone', 'tablet'].includes(phone.kind) || phone.blue);
  const middle = app.tab === 'calls' ? callsMiddle(phone) : '';
  return {
    className,
    page: `${app.page} ${app.device} ${app.tab}`,
    sidebar: sidebar(),
    middle: phone ? middle : '',
    heading: `<div class="title"><b ${phone ? 'dir="auto"' : ''}>${phone ? esc(phone.name) : titles[app.page]}</b></div>`,
    tools: isPhone ? segmented('phone:tab', tabs, app.tab) : '',
    body: `${questions()}${phonePanel()}${body(phone)}`,
  };
}

function menus() {
  const phone = current();
  const can = (ability) => ({ disabled: !phone || !linkFor(phone, ability) });
  const id = phone?.id ?? '';
  return {
    app: item('Phone & Devices Settings…', 'phone:rules', '', { icon: 'gear' }),
    File:
      item('Add Device…', 'phone:page', 'add', { keys: '⌘N', icon: 'plus' }) +
      line +
      item('Send Files…', 'phone:pick', id, { keys: '⌘O', icon: 'share', ...can('files') }) +
      item('Send Clipboard', 'phone:clip', id, { keys: '⇧⌘V', icon: 'copy', ...can('clipboard') }) +
      item('Open Files of the Phone', 'phone:browse', id, can('browse')),
    View: tabs
      .map(([tab, name], i) =>
        item(name, 'phone:tab', tab, {
          keys: `⌘${i + 1}`,
          checked: Boolean(phone) && app.tab === tab,
          disabled: !phone,
        }),
      )
      .join(''),
    afterView: {
      Device:
        item('Messages', 'phone:messages', id, { icon: 'bubble', disabled: !phone }) +
        submenu(
          'Show',
          phones()
            .map((one) =>
              item(esc(one.name), 'phone:device', one.id, { checked: one === phone, isOwn: true }),
            )
            .join(''),
          { disabled: !phones().length },
        ) +
        line +
        item('Ring the Phone', 'phone:ring', id, { icon: 'ring', ...can('find') }) +
        item('Unlink…', 'phone:unlink-ask', id, { disabled: !phone }),
    },
  };
}

/* ---------- News ---------- */

/** The last page that each device sent. */
const pages = new Map();

function openPage(address) {
  closeLayer();
  call('web.open', address, false).catch(fail('The page did not open'));
}

/** A page of the web opens only after a click, because its address comes from another device. */
function offerPage({ device, name, address }) {
  pages.set(device, address);
  if (layerIsOpen()) return;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="A page"><span class="way-icon">${symbol('web')}</span><h2>“${esc(name)}” sent a page</h2><p class="phone-address">${esc(address)}</p><div><button ${on('layer:close')}>Close</button><button class="primary" ${on('phone:open-page', address)}>Open</button></div></div>`,
    { dim: true },
  );
}

/** The newest file that arrived, or nothing. */
function lastArrived() {
  const last = app.data?.moves.findLast(({ out, state: now }) => !out && now === 'done');
  return last?.place ? `${last.place}/${last.name}` : '';
}

/** Somebody clicked a message of the system. */
function openFrom({ what, device, action, text }) {
  if (text) return openNotice({ device, action, text });
  if (what === 'files') return runAction('phone:downloads', lastArrived());
  if (what === 'share' && pages.has(device)) return openPage(pages.get(device));
  const tab = { note: 'notices', call: 'calls', missed: 'calls', hands: 'calls' }[what];
  const phone = phoneOf(device);
  reveal(phone ? 'device' : app.page || 'add', phone?.id, tab);
  loadTab();
}

/**
 * A number that somebody clicked, for example on a page. It is only filled in: nothing is called or
 * sent before the user says so.
 */
async function openNumber(link) {
  const wish = readLink(link);
  if (!wish) throw new Error('This link has no number that can be called.');
  if (!app.data) accept(await ask('look'));
  const ability = wish.write ? 'messages' : 'calls';
  const phone = phones().find((one) => linkFor(one, ability)) ?? phones()[0];
  if (!phone) {
    reveal('add');
    throw new Error(`First link a phone. The number is ${wish.number}.`);
  }
  if (wish.write) {
    const person = { name: wish.number, number: wish.number };
    return newText({ person, text: wish.text, device: phone.id });
  }
  reveal('device', phone.id, ability);
  await loadCalls();
  setNumber(wish.number);
}

const listeners = {
  state: accept,
  linked({ device, name }) {
    closeAdd(device);
    notify('phone', name, 'This device is linked now.');
  },
  refused: ({ name, late }) =>
    notify(
      'phone',
      'Not linked',
      late
        ? 'The link was not accepted on the other device.'
        : `“${name ?? 'The device'}” declined.`,
    ),
  find: startRinging,
  page: offerPage,
  messages: heardMessages,
  notices: heardNotices,
  open: openFrom,
  opened({ disk, error, name }) {
    if (error) return notify('phone', name || 'Files of the phone', error);
    runAction('window:open', 'files');
    runAction('files:go', placeOfDisk(disk));
  },
  talking() {
    const phone = phoneOf(app.data?.hands?.calls[0]?.device);
    if (phone) reveal('device', phone.id, 'calls');
  },
};

/** After linking, the window shows the new device. */
function closeAdd(device) {
  stopLooking();
  if (app.page === 'add') Object.assign(app, { page: 'device', device, tab: 'overview' });
}

const send = (ability, name) => (id) => {
  const link = linkFor(phoneOf(id) ?? { off: [] }, ability);
  if (link) return tellPhone('The action failed', name, { device: link.id });
};

export const phone = {
  render,
  menus,
  init() {
    initPhoneAdd(go);
    initPhoneCalls();
    initPhoneRing();
    initPhoneShare();
    initPhoneTalk();
    registerActions({
      'phone:again': look,
      'phone:device': (id) => go('device', id, current()?.id === id ? app.tab : 'overview'),
      'phone:page': (page) => go(page),
      'phone:messages'(id) {
        runAction('window:open', 'messages');
        runAction('texts:phone', id);
      },
      'phone:tab': (tab) => current() && go('device', app.device, tab),
      'phone:answer'(value) {
        const [yes, ...key] = value.split(' ');
        const about = { key: key.join(' '), on: yes === 'yes' };
        tellPhone('This request no longer exists', 'answer', about);
      },
      'phone:clip': async (id) => {
        const phone = phoneOf(id);
        const link = phone && linkFor(phone, 'clipboard');
        if (!link) return;
        const sent = await ask('clip', { device: link.id }).then(
          () => 'You can paste there what you copied here.',
          ({ message }) => message,
        );
        notify('phone', phone.name, sent);
      },
      'phone:browse': send('browse', 'browse'),
      'phone:ring': send('find', 'ring'),
      'phone:connect': (id) => tellPhone('Not connected', 'connect', { device: id }),
      'phone:media'(action) {
        const { wifi } = current() ?? {};
        const { player } = wifi?.talk?.media ?? {};
        if (player) tellPhone('The action failed', 'media', { device: wifi.id, player, action });
      },
      'phone:number': openNumber,
      'phone:rules': () => runAction('settings:open', 'phone'),
      'phone:unlink-ask': askUnlink,
      'phone:unlink'(id) {
        closeLayer();
        const { wifi, blue } = phoneOf(id) ?? {};
        for (const link of [wifi, blue].filter(Boolean))
          tellPhone('Not unlinked', 'unlink', { device: link.id });
      },
      'phone:open-page': openPage,
      'phone:downloads'(path) {
        if (path) return runAction('files:show-path', path);
        runAction('window:open', 'files');
        runAction('files:go', 'downloads');
      },
    });
    onNews((news) => {
      const [[name, about] = []] = Object.entries(news);
      listeners[name]?.(about);
    });
    // The number in the dock and incoming calls are there before Phone was opened.
    if (system)
      ask('known').then(
        (data) => data && accept(data),
        () => {},
      );
  },
};
