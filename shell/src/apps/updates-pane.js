/** Settings > Software Update: what waits, when it comes, what is new, and the way back. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { dateText } from '../core/region.js';
import { call, installed, system } from '../core/system.js';
import { describeBase, describeWayBack, isBaseShown, warningsOf } from '../data/base.js';
import { newsBetween, readNews, wordsOf } from '../data/news.js';
import { describeEvent, describeUpdates, nameOfSystem, nameOfVersion } from '../data/updates.js';
import { attempt } from '../shell/device.js';
import { notify } from '../shell/notifications.js';
import { openLayer } from '../shell/overlays.js';
import { lossPart } from '../shell/power.js';
import { renderWindow, windows } from '../shell/windows.js';
import { appUpdatesPart } from './app-updates.js';
import { openForm, secret, send } from './password-dialog.js';
import { button, group, heading, intro, menuRow, row, switchRow, value } from './settings-rows.js';

let updates = null;
/** The next big version of Debian. */
let base = null;
/** The keeper did not answer, so what is known may be old. */
let isSilent = false;
let timer;
/** Whether the page is on the screen. */
let isOpen = () => false;

const draw = () => renderWindow('settings');
const buttons = (...list) => `<span class="setting-buttons">${list.join('')}</span>`;

const known = () => JSON.stringify([updates, base, isSilent]);

async function ask() {
  clearTimeout(timer);
  let isAnswered = true;
  [updates, base] = await Promise.all([
    call('updates.state').catch(() => {
      isAnswered = false;
      return updates;
    }),
    call('base.state').catch(() => base),
  ]);
  isSilent = !isAnswered;
  // Two at once would go on as two.
  clearTimeout(timer);
  if (!windows.has('settings')) return;
  // Updates also come by themselves, so an open page does not keep what it said first.
  if (updates?.running || base?.running) timer = setTimeout(renew, 1500);
  else if (isOpen()) timer = setTimeout(renew, 10_000);
}

async function renew() {
  const before = known();
  await ask();
  if (known() !== before && windows.has('settings')) draw();
}

export async function loadUpdates() {
  await ask();
  if (windows.has('settings')) draw();
}

/** The row in Settings > General that leads here. */
export const updatesRow = () =>
  row(
    'Software Update',
    buttons(
      `<span class="value">${installed ? describeUpdates(updates, isSilent).text : 'After installing'}</span>`,
      button('settings:open', 'updates', 'Open…'),
    ),
  );

/* ---------- Now ---------- */

function bar({ running, step, percent }) {
  if (!running) return '';
  // Looking has no length that anybody knows.
  const known = step !== 'check' && percent !== null && percent !== undefined;
  return known
    ? `<div class="job-bar" role="progressbar" aria-label="Update" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><i style="width:${percent}%"></i></div>`
    : '<div class="job-bar busy" role="progressbar" aria-label="Update"><i></i></div>';
}

function nowPart() {
  const { text, detail } = describeUpdates(updates, isSilent);
  const { running, restart, old, found, why } = updates ?? {};
  const isReady = found && !running && !restart && !old;
  const actions = [
    isReady && why !== 'night' ? button('updates:wait', 'night', 'Tonight') : '',
    isReady && !updates.waits ? button('updates:wait', 'later', 'Later') : '',
    restart && !running
      ? `<button class="text-button" ${on('power:ask-restart')}>Restart…</button>`
      : button('updates:start', '', 'Update Now', running || old || !updates || isSilent),
  ];
  return group(
    row(text, running ? '' : buttons(...actions), `${esc(detail)}${bar(updates ?? {})}`),
    row(
      esc(nameOfSystem(updates?.version)),
      button('updates:news', '', 'What Is New…', !updates),
      updates?.ours === false
        ? 'Updates come from Debian. The desktop itself still requires a new image.'
        : '',
    ),
  );
}

/* ---------- The next big version ---------- */

const BASE_BUTTONS = {
  load: () => button('updates:base', 'load', 'Check and Download', updates?.running),
  start: () => `<button class="text-button primary" ${on('updates:ask-base')}>Upgrade…</button>`,
  cancel: () => button('updates:base', 'cancel', 'Cancel'),
  restart: () => `<button class="text-button" ${on('power:ask-restart')}>Restart…</button>`,
};

function basePart() {
  if (!isBaseShown(base)) return '';
  const { text, detail, actions } = describeBase(base);
  return (
    heading('New big version') +
    group(
      row(
        esc(text),
        buttons(...actions.map((action) => BASE_BUTTONS[action]())),
        `${esc(detail)}${bar(base)}`,
      ),
      ...warningsOf(base).map((warning) => row(esc(warning), '')),
    )
  );
}

function askBase() {
  const list = warningsOf(base).map((warning) => `<li>${esc(warning)}</li>`);
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Upgrade"><h2>Upgrade to Debian ${esc(String(base.next))}?</h2><p>The computer restarts and installs the new version. This can take an hour, and you cannot use the computer during that time. Keep it connected to power. If the installation fails, the current version is restored automatically.</p>${list.length ? `<ul class="base-notes">${list.join('')}</ul>` : ''}${lossPart()}<div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('updates:base-start')}>Upgrade</button></div></div>`,
    { dim: true },
  );
}

/* ---------- When ---------- */

const PAUSES = [
  ['', 'Not paused'],
  ['1', 'For a day'],
  ['7', 'For a week'],
  ['14', 'For 2 weeks'],
  ['28', 'For 4 weeks'],
];

const whenPart = ({ automatic, metered, waits, why }) =>
  heading('When') +
  group(
    switchRow(
      'Install updates automatically',
      automatic,
      on('updates:automatic'),
      'In the background, while you work. Nothing restarts automatically',
    ),
    switchRow(
      'Also over a connection that is charged by use',
      metered,
      on('updates:metered'),
      'For example the hotspot of a phone',
    ),
    menuRow(
      'data-updates-pause',
      'Pause',
      waits && why === 'pause' ? [['now', 'Paused'], ...PAUSES] : PAUSES,
      waits && why === 'pause' ? 'now' : '',
      'Updates also include protection against attacks, so a pause ends automatically',
    ),
  ) +
  '<p class="setting-note">On battery, an update waits until the charge is above 40%.</p>';

/* ---------- Back ---------- */

const versionsPart = ({ versions = [], running }) =>
  versions.length
    ? heading('Go back') +
      (base?.back ? `<p class="setting-note">${esc(describeWayBack(base))}</p>` : '') +
      group(
        ...versions.map((name) =>
          row(esc(nameOfVersion(name)), button('updates:back', name, 'Go Back…', running)),
        ),
      ) +
      '<p class="setting-note">Your files, apps, settings, networks and passwords are not changed. If the computer does not reach the desktop after an update, the previous version starts automatically. You can also press Esc immediately after turning it on and choose a version there.</p>'
    : '';

const historyPart = ({ history }) =>
  history?.length
    ? heading('History') +
      group(
        ...history
          .slice(-12)
          .reverse()
          .map((event) => {
            const { time, text } = describeEvent(event);
            return row(esc(text), `<span class="value">${esc(time)}</span>`);
          }),
      )
    : '';

export function updatesPane() {
  const head = intro('updates', 'New versions of the system and of your apps.');
  if (!installed)
    return (
      head +
      group(
        value('Updates of the system', 'After installing'),
        row(
          system
            ? 'A live system does not change. Once it is installed on a disk, it updates itself.'
            : 'An installed system updates itself.',
          '',
        ),
      )
    );
  if (!updates) return head + nowPart();
  return (
    head +
    nowPart() +
    basePart() +
    whenPart(updates) +
    heading('Apps') +
    appUpdatesPart() +
    versionsPart(updates) +
    historyPart(updates)
  );
}

/* ---------- What is new ---------- */

const say = (text) =>
  wordsOf(text)
    .map((part) => (part.strong ? `<b>${esc(part.text)}</b>` : esc(part.text)))
    .join('');

const describeDate = (date) =>
  dateText(new Date(`${date}T12:00`), { year: 'numeric', month: 'long', day: 'numeric' });

const chapter = ({ version, date, groups }) =>
  `<section><h3>${/^\d/.test(version) ? `Version ${esc(version)}` : 'Newest build'}${date ? ` <small>${esc(describeDate(date))}</small>` : ''}</h3>${groups
    .filter(({ items }) => items.length)
    .map(
      ({ name, items }) =>
        `<h4>${esc(name)}</h4><ul>${items.map((item) => `<li>${say(item)}</li>`).join('')}</ul>`,
    )
    .join('')}</section>`;

/** Reads the list that came with the version on the disk, also before the restart. */
export async function openNews() {
  const [state, text] = await Promise.all([
    call('updates.state').catch(() => updates),
    call('updates.news').catch(() => ''),
  ]);
  const last = state?.history?.findLast(
    ({ what, from, version }) => what === 'update' && from !== version,
  );
  const news = newsBetween(readNews(text), last?.from ?? '', state?.version ?? '');
  openLayer(
    `<div class="dialog news-dialog glass thick" role="dialog" aria-label="What is new"><h2>What is new</h2><article class="news" tabindex="0">${
      news.map(chapter).join('') || '<p>This version does not include a list of changes.</p>'
    }</article><div><button class="primary" ${on('layer:close')}>Done</button></div></div>`,
    { dim: true },
  );
  $('.news-dialog .news').focus();
}

/* ---------- Choices ---------- */

const change = async (name, ...args) => {
  await attempt('The setting was not changed', name, ...args);
  loadUpdates();
};

function askBack(version) {
  openForm('go-back', {
    title: 'Go back?',
    text: `The system returns to the version from ${esc(nameOfVersion(version).replace('Before', 'before'))}. Your files, apps and settings stay, and you can return from there. Updates pause for a week. Enter your password.`,
    fields: secret('back-password', 'Password'),
    go: 'Go Back',
    data: `data-version="${esc(version)}"`,
  });
}

async function submitBack(form) {
  const { version } = form.dataset;
  const password = $('input', form).value;
  const done = await send(form, 'Please wait…', () => call('updates.back', version, password));
  if (done)
    notify('settings', 'Older version', 'It will be used after a restart.', {
      actions: [['restart', 'Restart…']],
      act: (name) => name === 'restart' && runAction('power:ask-restart'),
    });
  loadUpdates();
}

/** `isOnScreen` tells whether this page is the one on the screen. */
export function initUpdatesPane(isOnScreen) {
  if (!installed) return;
  isOpen = isOnScreen;
  registerActions({
    'updates:start': async () => {
      if (await attempt('The update did not start', 'updates.start')) setTimeout(loadUpdates, 800);
    },
    'updates:wait': (choice) => change('updates.wait', choice),
    'updates:automatic': () => change('updates.set', 'automatic', !updates.automatic),
    'updates:metered': () => change('updates.set', 'metered', !updates.metered),
    'updates:base': (what) => change('base.change', what),
    'updates:ask-base': askBase,
    'updates:base-start': async () => {
      if (await attempt('The upgrade did not start', 'base.change', 'start'))
        runAction('power:restart');
      loadUpdates();
    },
    'updates:news': openNews,
    'updates:back': askBack,
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'go-back') submitBack(target);
  });
  document.addEventListener('change', ({ target }) => {
    if ('updatesPause' in target.dataset && target.value !== 'now')
      change('updates.wait', target.value);
  });
}
