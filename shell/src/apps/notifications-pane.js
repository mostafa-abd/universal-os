/** Notifications: how banners look and where they are, and which apps may show them. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { symbol } from '../art/icons.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { system } from '../core/system.js';
import { thumbnail } from '../art/wallpapers.js';
import { appName, iconFor } from '../data/apps.js';
import { findApp } from '../data/catalog.js';
import { systemApps } from '../data/system-apps.js';
import { drawNotice } from '../shell/notice-paper.js';
import { ways } from '../shell/notice-rules.js';
import { notify } from '../shell/notifications.js';
import { button, group, heading, intro, row, select, slider, toggle } from './settings-rows.js';

const colors = [
  ['#0a4fb4', 'Blue'],
  ['#5b2bc4', 'Purple'],
  ['#b3123c', 'Red'],
  ['#a84300', 'Orange'],
  ['#ffd60a', 'Yellow'],
  ['#1f7a37', 'Green'],
  ['#0b7285', 'Teal'],
  ['#101014', 'Black'],
];

const sample = {
  app: 'messages',
  key: 'messages',
  isKnown: true,
  isSample: true,
  title: 'Sample',
  text: 'This is how a message looks. رسالة بالعربية 👋',
  actions: [],
};

/** Built-in apps that tell something, and every app that did or could. */
export const senders = () => {
  const own = [
    'messages',
    'mail',
    'calendar',
    'reminders',
    'store',
    'files',
    'screenshot',
    'settings',
  ];
  const real = prefs.installed.map((id) => [id, appName(id)]);
  const seen = Object.entries(prefs.noticeSeen);
  const all = [...own.map((id) => [id, appName(id)]), ...real, ...seen];
  return [...new Map(all)].toSorted(([, a], [, b]) => a.localeCompare(b));
};

const senderRow = ([id, name]) => {
  const icon = systemApps[id] || findApp(id) ? iconFor(id) : iconFor(null);
  const now = prefs.noticeApps[id] ?? 'banner';
  const options = Object.entries(ways).map(
    ([way, label]) => `<option value="${way}" ${way === now ? 'selected' : ''}>${label}</option>`,
  );
  return row(
    `<span class="sender">${icon}${esc(name)}</span>`,
    `<label class="select"><select data-notices="${esc(id)}" aria-label="${esc(name)}">${options.join('')}</select>${symbol('select', 2.2)}</label>`,
  );
};

export function notificationsPane() {
  return (
    intro(
      'notifications',
      'What apps report, at the top of the screen and in Notification Center.',
    ) +
    `<div class="notice-sample" aria-hidden="true"></div>` +
    group(
      toggle('notices', 'Show banners', 'Without them, messages only wait in Notification Center'),
      row('Focus', button('settings:open', 'focus', 'Focus…'), 'Keeps banners away for a time'),
    ) +
    heading('In Notification Center') +
    group(
      toggle('centerMonth', 'Calendar'),
      toggle('centerWeather', 'Weather'),
      toggle('centerReminders', 'Reminders'),
      row(
        'On the desktop',
        button('widgets:edit', '', 'Edit Widgets…'),
        'The same can also stand on the desktop',
      ),
    ) +
    heading('Appearance') +
    group(
      select('noticePlace', 'Position', [
        ['center', 'Top, in the middle'],
        ['right', 'Top right'],
      ]),
      select('noticeSize', 'Size', [
        ['small', 'Small'],
        ['medium', 'Medium'],
        ['large', 'Large'],
      ]),
      select('noticeLook', 'Background', [
        ['glass', 'As on the desktop'],
        ['light', 'Light'],
        ['dark', 'Dark'],
        ['own', 'Custom color'],
      ]),
      ...(prefs.noticeLook === 'own'
        ? [
            row(
              'Color',
              `<div class="swatches">${colors.map(([color, name]) => `<button ${on('pref:set', `noticeColor=${color}`)} aria-pressed="${prefs.noticeColor === color}" aria-label="${name}" title="${name}" style="--color:${color}"></button>`).join('')}</div>`,
            ),
          ]
        : []),
      ...(prefs.reduceGlass ? [] : [slider('noticeClear', 'Transparency', 'Solid', 'Clear')]),
    ) +
    heading('Behavior') +
    group(
      select(
        'noticeSeconds',
        'Banners stay for',
        [
          ['3', '3 seconds'],
          ['5', '5 seconds'],
          ['8', '8 seconds'],
          ['15', '15 seconds'],
          ['0', 'Until you close them'],
        ],
        'Urgent messages always stay until you close them',
      ),
      toggle('noticeSound', 'Play a sound'),
      ...(system
        ? [toggle('noticeLocked', 'On the locked screen', 'Only their number, not their content')]
        : []),
      row('Test', button('notices:test', '', 'Show a message')),
    ) +
    heading('Apps') +
    group(...senders().map(senderRow))
  );
}

/** The sample is drawn like a real message, by the same hand. */
export async function drawSample() {
  const place = $('.notice-sample');
  if (!place) return;
  const { canvas, width, height, radius, tint, cover, dark } = await drawNotice(sample);
  Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` });
  canvas.dataset.extra = 'sample';
  const card = Object.assign(document.createElement('div'), {
    className: `card glass thick ${dark ? 'dark' : ''}`,
  });
  card.dataset.extra = 'sample';
  Object.assign(card.style, {
    width: `${width}px`,
    height: `${height}px`,
    borderRadius: `${radius}px`,
    background: `rgb(${tint.join(' ')} / ${cover})`,
  });
  card.style.setProperty('--card', `rgb(${tint.join(' ')})`);
  card.append(canvas);
  place.dataset.place = prefs.noticePlace;
  place.style.setProperty('--wallpaper-small', `url("${thumbnail(prefs.wallpaper)}")`);
  place.replaceChildren(card);
}

export function initNotificationsPane() {
  registerActions({
    'notices:test': () =>
      notify('messages', 'Sample', 'This is how a message looks. رسالة بالعربية 👋', {
        actions: [
          ['reply', 'Reply'],
          ['later', 'Later'],
        ],
        act: () => {},
      }),
  });
  document.addEventListener('change', ({ target }) => {
    const { notices: id } = target.dataset;
    if (!id) return;
    const next = { ...prefs.noticeApps, [id]: target.value };
    if (target.value === 'banner') delete next[id];
    setPref('noticeApps', next);
  });
  onPrefChange((key) => (key.startsWith('notice') || key === 'theme') && drawSample());
}
