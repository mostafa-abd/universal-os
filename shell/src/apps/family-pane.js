/** System Settings › Screen Time: the own use of the computer, and limits for children. */
import { joined } from '../core/language.js';
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs } from '../core/prefs.js';
import { country, dateText, timeText } from '../core/region.js';
import { call, installed } from '../core/system.js';
import { appName, iconFor } from '../data/apps.js';
import { findApp } from '../data/catalog.js';
import {
  appLimits,
  dayLimits,
  kinds,
  lastDays,
  lengthText,
  mostUsed,
  sitesIn,
  totalOf,
} from '../data/family.js';
import { weekendOf } from '../data/regions.js';
import { avatar } from '../art/icons.js';
import { hueOfPerson, initialsOf, knownAccount } from '../shell/account.js';
import { ownLimits, whenCounted } from '../shell/family.js';
import { notify } from '../shell/notifications.js';
import { forgetUsage, usedDays } from '../shell/usage.js';
import { renderWindow, windows } from '../shell/windows.js';
import {
  button,
  group,
  heading,
  intro,
  menuRow,
  problem,
  row,
  switchRow,
  toggle,
  value,
} from './settings-rows.js';

/** Everybody with a standard account, as the keeper knows them. Null before the first answer. */
let children = null;
/** Whose limits are open, the day that was clicked in a chart, and what was wrong with a site. */
const state = { open: null, day: null, problem: '', noList: '' };

const draw = () => windows.has('settings') && renderWindow('settings');
const dayDate = (day) => new Date(`${day}T12:00`);
const clock = (minutes) => timeText(new Date(2026, 0, 1, 0, minutes));

export async function openFamilyPane() {
  if (!installed || knownAccount()?.admin === false) return draw();
  try {
    children = await call('family.list');
    state.noList = '';
  } catch ({ message }) {
    state.noList = message;
  }
  draw();
}

/* ---------- The week ---------- */

/** One bar for each day. `minutes` is how long, and `chosen` the day that is shown below. */
function chart(days, minutes, chosen) {
  const most = Math.max(60, ...days.map(minutes));
  const bar = (day) => {
    const time = minutes(day);
    const name = dateText(dayDate(day), { weekday: 'long' });
    return `<button ${on('family:day', day)} aria-pressed="${day === chosen}" aria-label="${name}, ${lengthText(time)}" title="${lengthText(time)}"><i style="height:${Math.round((time / most) * 100)}%"></i><small>${dateText(dayDate(day), { weekday: 'short' })}</small></button>`;
  };
  return `<div class="use-chart">${days.map(bar).join('')}</div>`;
}

const appRow = (id, name, minutes, most) =>
  `<div class="setting use-app">${iconFor(id)}<span>${esc(name)}<i style="--part:${Math.round((minutes / most) * 100)}%"></i></span><span class="value">${lengthText(minutes)}</span></div>`;

/** The chart with the most used apps of one day. `appsOf` gives { id: minutes } of a day. */
function week(days, minutes, appsOf) {
  const day = days.includes(state.day) ? state.day : days.at(-1);
  const used = days.map(minutes);
  const average =
    used.reduce((sum, time) => sum + time, 0) / Math.max(1, used.filter(Boolean).length);
  const apps = mostUsed([appsOf(day)]);
  const long = dateText(dayDate(day), { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    group(
      row(
        day === days.at(-1) ? 'Today' : long,
        `<span class="value">${lengthText(minutes(day))}</span>`,
        `${lengthText(average)} a day in this week`,
      ),
      chart(days, minutes, day),
    ) +
    (apps.length
      ? group(...apps.map(([id, time]) => appRow(id, nameOf(id), time, apps[0][1])))
      : '')
  );
}

/** Flathub has the id "org.gimp.GIMP", which is "linux-org.gimp.GIMP" here. */
const pageId = (id) => (id in kinds || !id.includes('.') ? id : `linux-${id}`);
function nameOf(id) {
  if (kinds[id]) return kinds[id][0];
  const known = pageId(id);
  const name = findApp(known) || !id.includes('.') ? appName(known) : id.split('.').at(-1);
  return name === 'App' ? id : name;
}

function ownPart() {
  const isOn = prefs.screenTime;
  const top = group(
    toggle(
      'screenTime',
      'Count my time',
      'Which app is in front, and for how long. It stays on this computer, and no one else sees it',
    ),
  );
  if (!isOn) return top;
  const days = usedDays();
  const appsOf = (day) =>
    Object.fromEntries(Object.entries(days[day] ?? {}).map(([id, time]) => [id, time / 60]));
  return (
    top +
    week(lastDays(), (day) => totalOf(days[day]) / 60, appsOf) +
    `<div class="setting-end">${button('family:forget', '', 'Forget My Time')}</div>`
  );
}

/* ---------- Own limits ---------- */

function limitsOfOwn() {
  const limits = ownLimits();
  if (!limits) return '';
  const apps = Object.entries(limits.apps ?? {});
  return (
    heading('Limits of this account') +
    group(
      value('Used today', lengthText(limits.used)),
      ...(limits.left === null ? [] : [value('Left', lengthText(limits.left))]),
      ...(limits.rest
        ? [value('The computer is resting', `${clock(limits.rest[0])} – ${clock(limits.rest[1])}`)]
        : []),
      ...apps.map(([id, { limit, used }]) =>
        value(
          esc(nameOf(id)),
          limit ? `${lengthText(used)} of ${lengthText(limit)}` : 'Not allowed',
        ),
      ),
      ...(limits.store ? [] : [value('New apps', 'Ask a parent')]),
    ) +
    '<p class="setting-note" id="own-limits">The person who manages this computer has set them, can add time, and sees how long each app was used.</p>'
  );
}

/* ---------- Limits of others ---------- */

const limitMenu = (key, name, options, now, detail = '') =>
  menuRow(
    `data-family="${esc(key)}"`,
    name,
    [
      ['', 'No limit'],
      ...options,
      ...(now && !options.some(([minutes]) => minutes === now) ? [[now, lengthText(now)]] : []),
    ],
    now ?? '',
    detail,
  );
const NEVER = [0, 'Not allowed'];

function weekendText() {
  const names = weekendOf(country()).map((day) =>
    dateText(new Date(2026, 1, 1 + day), { weekday: 'long' }),
  );
  return joined(names);
}

function restRows({ rest }) {
  const field = (at, name) =>
    `<input type="time" data-family="rest${at}" value="${toField(rest[at])}" aria-label="${name}">`;
  return [
    switchRow(
      'Rest at night',
      Boolean(rest),
      on('family:rest'),
      'The desktop is locked during this time',
    ),
    ...(rest
      ? [row('From, to', `<span class="time-form">${field(0, 'From')}${field(1, 'To')}</span>`)]
      : []),
  ];
}
const toField = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

function siteRows({ mode, sites, safe }) {
  return (
    group(
      menuRow(
        'data-family="mode"',
        'Websites',
        [
          ['off', 'All'],
          ['block', 'All except some'],
          ['only', 'Only some'],
        ],
        mode,
        'In Brave and in web apps. Other browsers are not affected',
      ),
      ...(mode === 'off'
        ? []
        : [
            `<label class="setting site-list"><span>${mode === 'only' ? 'Only these sites can be opened' : 'These sites cannot be opened'}<small>One in each line, such as example.com</small></span><textarea data-family="sites" rows="4" spellcheck="false" dir="ltr">${esc(sites.join('\n'))}</textarea></label>`,
          ]),
      switchRow(
        'Safe search',
        safe,
        on('family:safe'),
        'Google and YouTube leave out content that is not suitable for children',
      ),
    ) + problem(state.problem)
  );
}

/** The keeper lets nobody in without a parent then, so somebody has to choose the limits again. */
const unknownPart = ({ unknown }) =>
  unknown
    ? group(
        row(
          'The limits of this account cannot be read',
          button('family:again', '', 'Use These Limits'),
          'Until they are chosen again, only the password of a parent opens it. Please check everything below first',
        ),
      )
    : '';

function childPart(child) {
  const { rules } = child;
  const day = (key) => child.days[key];
  return (
    unknownPart(child) +
    week(
      lastDays(dayDate(child.today)),
      (key) => day(key)?.used ?? 0,
      (key) => day(key)?.apps ?? {},
    ) +
    heading('Time') +
    group(
      limitMenu('day', 'Each day', dayLimits, rules.day),
      limitMenu('free', 'On free days', dayLimits, rules.free, weekendText()),
      ...restRows(rules),
      row(
        'Add time now',
        `<span class="setting-buttons">${[15, 30, 60].map((minutes) => button('family:more', `${child.user} ${minutes}`, lengthText(minutes))).join('')}</span>`,
        'On the locked screen, your password also adds half an hour',
      ),
    ) +
    heading('Apps') +
    group(
      switchRow('Can install apps', rules.store, on('family:store'), ''),
      ...Object.entries(kinds).map(([id, [name, detail]]) =>
        limitMenu(`app:${id}`, name, [NEVER], rules.apps[id], detail),
      ),
      ...child.apps.map((id) =>
        limitMenu(`app:${id}`, esc(nameOf(id)), [...appLimits, NEVER], rules.apps[id]),
      ),
    ) +
    heading('Web') +
    siteRows(rules)
  );
}

function childRow(child) {
  const isOpen = state.open === child.user;
  const used = child.days[child.today]?.used ?? 0;
  const about = [
    `${lengthText(used)} today`,
    child.unknown && 'the limits cannot be read',
    !child.unknown &&
      child.left !== null &&
      (child.left ? `${lengthText(child.left)} left` : 'the time has ended'),
  ];
  return `<button class="setting person" ${on('family:open', child.user)} aria-expanded="${isOpen}">${avatar(esc(initialsOf(child.name)), hueOfPerson(child.uid))}<span><b dir="auto">${esc(child.name)}</b><small>${about.filter(Boolean).join(' · ')}</small></span><span class="value">${isOpen ? 'Close' : 'Limits'}</span></button>`;
}

function childrenPart() {
  if (!installed || knownAccount()?.admin === false) return '';
  const open = children?.find(({ user }) => user === state.open);
  return (
    heading('Children') +
    group(
      ...(children ?? []).map(childRow),
      row(
        children?.length ? 'Another child' : 'Limits for a child',
        button('settings:open', 'users', 'Add Account…'),
        'Every standard account can have limits. Those who manage the computer have none',
      ),
    ) +
    problem(state.noList) +
    (open ? childPart(open) : '') +
    (open
      ? '<p class="setting-note">Limits apply within this system. Anyone who starts the computer from another disk can bypass them.</p>'
      : '')
  );
}

export const familyPane = () =>
  intro('screen-time', 'How this computer is used, and limits for children.') +
  limitsOfOwn() +
  heading('My time') +
  ownPart() +
  childrenPart();

/* ---------- Changes ---------- */

const openChild = () => children?.find(({ user }) => user === state.open);

/** Everything counts at once. Without an answer the last rules come back. */
async function change(more) {
  const child = openChild();
  if (!child) return;
  child.rules = { ...child.rules, ...more, weekend: weekendOf(country()) };
  draw();
  try {
    await call('family.set', child.user, child.rules);
  } catch ({ message }) {
    notify('settings', 'The limits were not changed', message);
  }
  openFamilyPane();
}

function setApp(id, minutes) {
  const apps = { ...openChild().rules.apps };
  if (minutes === null) delete apps[id];
  else apps[id] = minutes;
  change({ apps });
}

function setSites(text) {
  const { good, bad } = sitesIn(text);
  state.problem = bad.length ? `This is not the name of a site: ${bad[0]}` : '';
  change({ sites: good });
}

function onChange({ target }) {
  const key = target.dataset?.family;
  if (!key || !openChild()) return;
  const minutes = target.value === '' ? null : Number(target.value);
  const { rest } = openChild().rules;
  if (key.startsWith('app:')) setApp(key.slice(4), minutes);
  else if (key === 'day' || key === 'free') change({ [key]: minutes });
  else if (key === 'mode') change({ mode: target.value });
  else if (key === 'sites') setSites(target.value);
  else if (key.startsWith('rest') && target.value) {
    const [hours, left] = target.value.split(':').map(Number);
    const next = [...rest];
    next[Number(key.at(-1))] = hours * 60 + left;
    change({ rest: next });
  }
}

export function initFamilyPane() {
  whenCounted(() => $('#own-limits') && draw());
  registerActions({
    'family:day': (day) => {
      state.day = day;
      draw();
    },
    'family:open': (user) => {
      Object.assign(state, { open: state.open === user ? null : user, day: null, problem: '' });
      draw();
    },
    'family:forget': () => {
      forgetUsage();
      draw();
    },
    'family:rest': () => change({ rest: openChild().rules.rest ? null : [21 * 60, 7 * 60] }),
    'family:again': () => change({}),
    'family:store': () => change({ store: !openChild().rules.store }),
    'family:safe': () => change({ safe: !openChild().rules.safe }),
    'family:more': async (wish) => {
      const [user, minutes] = wish.split(' ');
      try {
        await call('family.more', user, Number(minutes));
        notify('settings', 'Time was added', `${lengthText(Number(minutes))} from now on`);
      } catch ({ message }) {
        notify('settings', 'No time was added', message);
      }
      openFamilyPane();
    },
  });
  document.addEventListener('change', onChange);
  document.addEventListener('keydown', ({ key, target }) => {
    if (key === 'Enter' && target.dataset?.family?.startsWith('rest')) target.blur();
  });
}
