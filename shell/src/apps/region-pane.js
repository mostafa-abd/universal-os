/** System Settings › Language & Region: how dates, numbers and measures are written. */
import { registerActions } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import {
  appLocales,
  country,
  currency,
  dateOrder,
  dateText,
  firstDay,
  measurement,
  moneyText,
  numberStyles,
  numberText,
  paper,
  secondDate,
  shortDate,
  temperature,
  timeText,
} from '../core/region.js';
import { call, system } from '../core/system.js';
import { languages } from '../data/languages.js';
import { countries, currencies } from '../data/regions.js';
import { notify } from '../shell/notifications.js';
import { renderWindow, windows } from '../shell/windows.js';
import {
  button,
  group,
  heading,
  intro,
  menuRow,
  select,
  row,
  toggle,
  value,
} from './settings-rows.js';

/** 2026-02-01 is a Sunday. */
const dayName = (day) => dateText(new Date(2026, 1, 1 + Number(day)), { weekday: 'long' });

const orders = { dmy: 'Day, month, year', mdy: 'Month, day, year', ymd: 'Year, month, day' };
const measures = { metric: 'Metric', us: 'US', uk: 'UK, with miles' };
const scales = { c: 'Celsius (°C)', f: 'Fahrenheit (°F)' };
const papers = { A4: 'A4', Letter: 'US Letter' };
/** Names that Intl knows, in the words of people. */
export const calendars = {
  none: 'None',
  'islamic-umalqura': 'Islamic, Umm al-Qura',
  'islamic-civil': 'Islamic, by the tables',
  coptic: 'Coptic',
  hebrew: 'Hebrew',
  persian: 'Persian',
  indian: 'Indian national',
  chinese: 'Chinese',
  dangi: 'Korean',
  buddhist: 'Buddhist',
  japanese: 'Japanese',
  roc: 'Minguo',
  ethiopic: 'Ethiopic',
};

/** What "Automatic" stands for now is a part of its name, so nobody has to guess. */
function choice(key, name, options, now, detail) {
  const kept = prefs[key];
  prefs[key] = 'auto';
  const usual = options.find(([id]) => String(id) === String(now()));
  prefs[key] = kept;
  return select(key, name, [['auto', `Automatic (${usual?.[1] ?? now()})`], ...options], detail);
}

function examples() {
  const now = new Date();
  const long = dateText(now, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const other = secondDate(now);
  return group(
    value('Date', `${esc(long)}, ${esc(shortDate(now))}`),
    ...(other ? [value('Second calendar', esc(other))] : []),
    value('Time', esc(timeText(now))),
    value('Number and price', `${esc(numberText(1234567.8))}, ${esc(moneyText(4500.5))}`),
  );
}

/* ---------- Real apps ---------- */

/** Of these, apps get to know. The rest is only for the shell. */
const SHARED = [
  'language',
  'region',
  'dateOrder',
  'clockHours',
  'numbers',
  'currency',
  'measurement',
  'paper',
  'regionInApps',
];
/** "none", "working", "ready", or the reason why it did not work. */
let apps = 'none';
let waiting;

function appRows() {
  if (!system) return '';
  const words = {
    none: 'They use plain formats until you choose something here',
    working: 'Downloading the formats. The first time, this is about 5 MB…',
    ready: 'Apps that are open use them after they are opened again',
  };
  return (
    heading('Apps') +
    group(
      toggle('regionInApps', 'Use this in apps too', 'Apps from the Store and the browser'),
      ...(prefs.regionInApps
        ? [
            row(
              'State',
              words[apps] ? '' : button('region:again', '', 'Try Again'),
              words[apps] ?? esc(apps),
            ),
          ]
        : []),
    )
  );
}

/** Whether the letters of the Far East are there: null, false, true, or "working". */
let farFont = null;

function letterRows() {
  if (!system || farFont === null) return '';
  const words = {
    true: 'They were downloaded. Open apps show them after they are opened again',
    false: 'Not included in the system, to keep it small. 1.6 MB from Debian, downloaded once',
    working: 'Downloading…',
  };
  return (
    heading('Letters') +
    group(
      row(
        'Chinese, Japanese and Korean',
        farFont === true ? '' : button('region:font', '', 'Get Them', farFont === 'working'),
        words[farFont],
      ),
    )
  );
}

async function getFarFont() {
  farFont = 'working';
  draw();
  farFont = await call('region.font').then(
    () => true,
    ({ message }) => {
      notify('settings', 'The letters were not downloaded', message);
      return false;
    },
  );
  draw();
}

const draw = () => windows.has('settings') && renderWindow('settings');

/** Apps go back to plain formats, also those that already had the ones of the region. */
async function untellApps() {
  if (apps === 'none') return draw();
  try {
    await call('region.set', null);
    apps = 'none';
  } catch ({ message }) {
    notify('settings', 'The setting was not changed', message);
  }
  draw();
}

async function tellApps() {
  if (!system) return draw();
  if (!prefs.regionInApps) return untellApps();
  apps = 'working';
  draw();
  apps = await call('region.set', appLocales()).then(
    () => 'ready',
    ({ message }) => message,
  );
  draw();
}

export async function openRegionPane() {
  if (!system) return;
  const state = await call('region.state').catch(() => null);
  if (state?.ready && apps === 'none') apps = 'ready';
  if (farFont !== 'working') farFont = state?.font ?? null;
  draw();
}

export const regionPane = () =>
  intro(
    'language',
    'The language of this computer, and how it writes dates, numbers and measures.',
  ) +
  group(
    select(
      'language',
      'Language',
      Object.entries(languages).map(([id, { name }]) => [id, name]),
      prefs.language === 'en'
        ? ''
        : 'Text that has no translation yet is shown in English. Apps follow the next time they are opened.',
    ),
    menuRow(
      'id="region-country"',
      'Region',
      countries(prefs.language),
      country(),
      'All settings below follow it, until you choose something else',
    ),
  ) +
  heading('For example') +
  examples() +
  heading('Dates') +
  group(
    choice(
      'firstDay',
      'First day of the week',
      [6, 0, 1, 2, 3, 4, 5].map((day) => [day, dayName(day)]),
      firstDay,
    ),
    choice('dateOrder', 'Order of a date', Object.entries(orders), dateOrder),
    select(
      'secondCalendar',
      'Second calendar',
      Object.entries(calendars),
      'Shown beside the Gregorian dates in Calendar and with the clock',
    ),
    toggle('weekNumbers', 'Week numbers', 'In Calendar, counted according to ISO 8601'),
  ) +
  heading('Numbers and measures') +
  group(
    select('numbers', 'Numbers', [['auto', 'Automatic'], ...Object.entries(numberStyles)]),
    choice(
      'currency',
      'Currency',
      currencies().map((code) => [
        code,
        `${code}, ${new Intl.DisplayNames([prefs.language], { type: 'currency' }).of(code)}`,
      ]),
      currency,
    ),
    choice('temperature', 'Temperature', Object.entries(scales), temperature),
    choice('measurement', 'Measures', Object.entries(measures), measurement),
    choice('paper', 'Paper', Object.entries(papers), paper),
  ) +
  letterRows() +
  appRows();

/** The formats need the internet once, and right after the installation there may be none yet. */
async function finishLater() {
  if (!system || !prefs.regionInApps || (!prefs.region && prefs.language === 'en')) return;
  const state = await call('region.state').catch(() => null);
  if (!state || state.ready) return;
  if (navigator.onLine) tellApps();
  else window.addEventListener('online', tellApps, { once: true });
}

export function initRegionPane() {
  setTimeout(finishLater, 30_000);
  registerActions({ 'region:again': tellApps, 'region:font': getFarFont });
  document.addEventListener('change', ({ target }) => {
    if (target.id === 'region-country') setPref('region', target.value);
  });
  onPrefChange((key) => {
    if (!SHARED.includes(key)) return;
    clearTimeout(waiting);
    waiting = setTimeout(tellApps, 800);
  });
}
