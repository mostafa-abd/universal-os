/** System Settings › Date & Time: the time, the place it is for, and the clock in the menu bar. */
import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { dayKey } from '../core/events.js';
import { prefs, setPref } from '../core/prefs.js';
import { hoursBetween, timeText } from '../core/region.js';
import { call, system } from '../core/system.js';
import { allZones, cityOf, currentZone } from '../data/zones.js';
import { symbol } from '../art/icons.js';
import { attempt } from '../shell/device.js';
import { notify } from '../shell/notifications.js';
import { updateClock } from '../shell/menu-bar.js';
import { renderWindow, windows } from '../shell/windows.js';
import {
  button,
  group,
  heading,
  intro,
  menuRow,
  row,
  select,
  switchRow,
  toggle,
} from './settings-rows.js';

const draw = () => windows.has('settings') && renderWindow('settings');

/** What the system says: { automatic, reached }. null until it answered. */
let clock = null;
/** The browser hears about a new time zone a moment later, so the choice is kept here. */
let zone = null;
let looking = false;
/** What somebody has put into the fields for the time and has not set yet: { day, time }. */
let typed = {};

export async function openTimePane() {
  typed = {};
  if (!system) return;
  clock = await call('time.state').catch(() => null);
  draw();
}

const zoneNames = () => allZones().map((id) => [esc(id), esc(id.replaceAll('_', ' '))]);

const two = (number) => String(number).padStart(2, '0');

function byHand() {
  const now = new Date();
  const { day = dayKey(now), time = `${two(now.getHours())}:${two(now.getMinutes())}` } = typed;
  return row(
    'Set the time',
    `<form class="time-form" data-form="time-set"><input type="date" name="day" value="${day}" aria-label="Date" required><input type="time" name="time" value="${time}" aria-label="Time" required><button class="text-button">Set</button></form>`,
  );
}

function timeRows() {
  if (!system) return '';
  const isOn = clock?.automatic ?? true;
  return group(
    switchRow(
      'Set the time automatically',
      isOn,
      on('time:automatic'),
      !isOn
        ? 'An incorrect clock can prevent web pages and updates from working'
        : clock?.reached
          ? 'It is correct, as confirmed by a time server of Debian'
          : 'No time server has answered yet. This requires the internet',
      !clock,
    ),
    ...(isOn ? [] : [byHand()]),
  );
}

/** "Tokyo, 6 hours ahead" */
export function describeZone(id, now = new Date()) {
  const hours = hoursBetween(id, now);
  const amount = Math.abs(hours);
  const words = `${amount % 1 ? amount.toFixed(2).replace(/0$/, '') : amount} hour${amount === 1 ? '' : 's'}`;
  if (!hours) return 'Same time as here';
  return `${words} ${hours > 0 ? 'ahead' : 'behind'}`;
}

const clockRow = (id) =>
  row(
    esc(cityOf(id)),
    `<span class="value">${esc(timeText(new Date(), { zone: id }))}</span><button class="round-button" ${on('time:drop', id)} aria-label="Remove ${esc(cityOf(id))}">${symbol('minus', 2.6)}</button>`,
    describeZone(id),
  );

export function timePane() {
  const now = zone ?? currentZone();
  const rest = zoneNames().filter(([id]) => !prefs.clocks.includes(id));
  return (
    intro('time', 'The clock of this computer, and the clocks of other places.') +
    timeRows() +
    group(
      menuRow('id="time-zone"', 'Time zone', zoneNames(), now),
      ...(system
        ? [
            row(
              'Find the time zone',
              button('time:find', '', looking ? 'Searching…' : 'Find Now', looking),
              'Asks a server of the KDE project once. It receives your internet address, and answers with a time zone',
            ),
          ]
        : []),
    ) +
    heading('Clock in the menu bar') +
    group(
      select('clockHours', 'Hours', [
        ['auto', 'As in your region'],
        ['12', '12 hours, 9:41 PM'],
        ['24', '24 hours, 21:41'],
      ]),
      toggle('clockSeconds', 'Show the seconds', 'The page is then drawn every second'),
      toggle('clockWeekday', 'Show the day of the week'),
      toggle('clockDate', 'Show the date'),
      select(
        'sayTime',
        'Announce the time',
        [
          ['', 'Never'],
          ['60', 'Every hour'],
          ['30', 'Every half hour'],
          ['15', 'Every quarter of an hour'],
        ],
        'With the voice from Accessibility. Silent while Focus is on',
      ),
    ) +
    heading('Clocks of other places') +
    group(
      ...prefs.clocks.map(clockRow),
      menuRow('id="clock-add"', 'Add a clock', [['', 'Choose a city…'], ...rest], ''),
      toggle('clocksInBar', 'Show them in the menu bar', 'They are also in the World Clock widget'),
    )
  );
}

async function setZone(id) {
  zone = id;
  if (!system) return;
  if (!(await attempt('The time zone was not changed', 'time.zone', id))) zone = null;
  draw();
}

async function findZone() {
  looking = true;
  draw();
  const found = await call('time.find').catch(({ message }) => {
    notify('settings', 'The time zone was not found', message);
    return null;
  });
  looking = false;
  if (!found) return draw();
  await setZone(found);
  if (zone) notify('settings', 'Time zone', `The time is now ${found.replaceAll('_', ' ')}.`);
}

export function initTimePane() {
  registerActions({
    'time:automatic': async () => {
      await attempt('The clock was not changed', 'time.automatic', !(clock?.automatic ?? true));
      openTimePane();
    },
    'time:find': findZone,
    'time:drop': (id) =>
      setPref(
        'clocks',
        prefs.clocks.filter((other) => other !== id),
      ),
  });
  document.addEventListener('change', ({ target }) => {
    if (target.id === 'time-zone') setZone(target.value);
    if (target.id === 'clock-add' && target.value)
      setPref('clocks', [...prefs.clocks, target.value].slice(0, 8));
  });
  document.addEventListener('input', ({ target }) => {
    if (target.form?.dataset.form === 'time-set' && target.value) typed[target.name] = target.value;
  });
  document.addEventListener('submit', async ({ target }) => {
    if (target.dataset.form !== 'time-set') return;
    const { day, time } = Object.fromEntries(new FormData(target));
    if (await attempt('The clock was not changed', 'time.set', `${day} ${time}:00`)) {
      typed = {};
      updateClock();
    }
    draw();
  });
}
