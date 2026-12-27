/** Clock: the time in other cities, alarms, a stopwatch and timers. */
import { registerActions } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { signOf } from '../core/keys.js';
import { t } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { dateText, firstDay } from '../core/region.js';
import { onSystem, system } from '../core/system.js';
import {
  clockCities,
  dayNames,
  daysText,
  findCities,
  leftText,
  lengthText,
  timeIn,
  untilText,
  watchText,
} from '../data/alarms.js';
import { allZones, currentZone } from '../data/zones.js';
import { symbol } from '../art/icons.js';
import {
  canWake,
  dropAlarm,
  dropTimer,
  holdTimer,
  onAlarms,
  saveAlarm,
  startTimer,
  stateOf,
  timeText,
  turnAlarm,
} from '../shell/alarm-service.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, layerIsOpen, openLayer } from '../shell/overlays.js';
import { ringSounds, tryRing } from '../shell/ringing.js';
import { getActive, openWindow, renderWindow, windows } from '../shell/windows.js';
import { segmented, toolGroup } from './ui.js';

const tabs = [
  ['world', 'World Clock'],
  ['alarms', 'Alarms'],
  ['stopwatch', 'Stopwatch'],
  ['timers', 'Timers'],
];
/** Minutes that most timers are for. */
const USUAL = [1, 3, 5, 10, 15, 30, 45, 60];
const state = { tab: 'world', wanted: '', hours: 0, minutes: 5, seconds: 0 };

const draw = () => windows.has('clock') && renderWindow('clock');
const isSeen = () => {
  const win = windows.get('clock');
  return Boolean(win) && !win.minimized && !win.away;
};

/* ---------- World clock ---------- */

let cities = null;
const allCities = () => (cities ??= clockCities(allZones()));

const dial = ({ hour, minute }) => {
  const isDay = hour >= 6 && hour < 18;
  const marks = Array.from(
    { length: 12 },
    (_, at) =>
      `<path d="M50 ${at % 3 ? 9 : 8}v${at % 3 ? 4 : 7}" transform="rotate(${at * 30} 50 50)"/>`,
  ).join('');
  return `<svg class="clock-dial ${isDay ? 'by-day' : 'by-night'}" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="48"/><g class="marks">${marks}</g><path class="hour" d="M50 54V27" transform="rotate(${(hour % 12) * 30 + minute / 2} 50 50)"/><path class="minute" d="M50 56V14" transform="rotate(${minute * 6} 50 50)"/><circle class="pin" cx="50" cy="50" r="3"/></svg>`;
};
const timeOf = ({ hour, minute }) => {
  const [time, half = ''] = timeText(`${hour}:${minute}`).split(' ');
  return `${time}<small>${half}</small>`;
};

function world() {
  const cards = [{ name: hereName(), zone: currentZone(), here: true }, ...prefs.worldClocks];
  return `<div class="clock-cities" data-scroll="world">${cards
    .map(({ name, zone, here }, at) => {
      const there = timeIn(zone);
      return `<article class="clock-city" data-key="${esc(`${name} ${zone}`)}" ${here ? '' : `data-city="${at - 1}"`}>${dial(there)}<b dir="auto">${esc(name)}</b><strong>${timeOf(there)}</strong><small>${here ? 'Here' : `${there.day}, ${there.difference}`}</small>${here ? '' : `<button class="clock-drop" ${on('clock:city-drop', at - 1)} aria-label="Remove ${esc(name)}" title="Remove">${symbol('close', 2.4)}</button>`}</article>`;
    })
    .join(
      '',
    )}<button class="clock-city add" data-key="add" ${on('clock:add')}>${symbol('plus', 2)}<span>Add a City</span></button></div>`;
}
const hereName = () => {
  const zone = currentZone();
  return zone.slice(zone.lastIndexOf('/') + 1).replaceAll('_', ' ');
};

const cityRows = () => {
  const found = findCities(allCities(), state.wanted).slice(0, 80);
  if (!found.length)
    return '<p class="quiet-note">No city with this name was found. Try a large city nearby.</p>';
  return found
    .map(
      ({ name, zone }) =>
        `<button type="button" ${on('clock:city-add', `${name}|${zone}`)}><span>${esc(name)}</span><small>${esc(zone.split('/')[0])}</small><b>${esc(timeText(`${timeIn(zone).hour}:${timeIn(zone).minute}`))}</b></button>`,
    )
    .join('');
};

function askCity() {
  state.wanted = '';
  openLayer(
    `<section class="dialog clock-find glass thick" role="dialog" aria-label="Add a City"><h2>Add a City</h2><input type="search" data-clock-find placeholder="Search" aria-label="Search for a city" autocomplete="off" spellcheck="false"><div class="clock-found">${cityRows()}</div><div class="dialog-buttons"><button type="button" ${on('layer:close')}>Cancel</button></div></section>`,
    { dim: true },
  );
  $('.clock-find input').focus();
}

/* ---------- Alarms ---------- */

const honest = () => {
  if (!system) return 'Alarms ring only while this page is open.';
  if (canWake())
    return 'Alarms wake the computer from sleep. They do not ring when it is shut down.';
  if (canWake() === null) return '';
  return 'This computer cannot wake for an alarm here. Alarms ring only while it is on and not asleep.';
};

function alarms() {
  if (!prefs.alarms.length)
    return `<div class="clock-empty">${symbol('ring', 1.4)}<h2>No Alarms</h2><p>An alarm also rings when Clock is closed.</p><button class="text-button primary" ${on('clock:add')}>Add an Alarm</button></div>`;
  return `<div class="clock-alarms" data-scroll="alarms">${prefs.alarms
    .map((alarm) => {
      const [time, half = ''] = timeText(alarm.time).split(' ');
      const about = [alarm.label, daysHere(alarm.days)].filter(Boolean).map(esc).join(', ');
      const isOn = alarm.on || Boolean(alarm.snooze);
      return `<div class="clock-alarm ${isOn ? '' : 'off'}" data-key="${alarm.id}" data-alarm="${alarm.id}"><button class="open" ${on('clock:alarm', alarm.id)} aria-label="Change the alarm at ${esc(timeText(alarm.time))}"><strong>${time}<small>${half}</small></strong><span dir="auto">${about || t('Once')}</span><small class="next">${esc(stateOf(alarm))}</small></button><button class="switch" role="switch" aria-checked="${isOn}" aria-label="Alarm at ${esc(timeText(alarm.time))}" ${on('clock:turn', alarm.id)}><i></i></button></div>`;
    })
    .join('')}<p class="quiet-note" data-key="note">${honest()}</p></div>`;
}

/** The days of an alarm in the language of the page. */
const daysHere = (days) => daysText(days).split(', ').map(t).join(', ');

const options = (list, now) =>
  list
    .map(([id, name]) => `<option value="${id}" ${id === now ? 'selected' : ''}>${name}</option>`)
    .join('');

function askAlarm(id) {
  const old = prefs.alarms.find((alarm) => alarm.id === Number(id));
  const next = new Date(Date.now() + 3600_000);
  const alarm = old ?? { time: `${String(next.getHours()).padStart(2, '0')}:00`, days: [] };
  // As in the calendar: the week begins where it does in this country, and has the letters of the language.
  const days = Array.from({ length: 7 }, (_, at) => (firstDay() + at) % 7)
    .map((day) => {
      // January 4, 2026 is a Sunday.
      const letter = dateText(new Date(2026, 0, 4 + day), { weekday: 'narrow' });
      return `<label title="${dayNames[day]}"><input type="checkbox" name="day" value="${day}" ${alarm.days.includes(day) ? 'checked' : ''} aria-label="${dayNames[day]}"><i>${letter}</i></label>`;
    })
    .join('');
  openLayer(
    `<form class="dialog event-dialog alarm-dialog glass thick" data-form="alarm" data-id="${old?.id ?? ''}" role="dialog" aria-label="${old ? 'Change the Alarm' : 'New Alarm'}"><input type="time" name="time" value="${alarm.time}" aria-label="Time" required><fieldset aria-label="Repeat">${days}</fieldset><label>Name<input name="label" value="${esc(alarm.label ?? '')}" placeholder="Alarm" maxlength="80" autocomplete="off" dir="auto"></label><label>Sound<select name="sound" data-ring>${options(ringSounds, alarm.sound ?? 'dawn')}</select></label><div>${old ? `<button type="button" ${on('clock:alarm-drop', old.id)}>Delete</button>` : `<button type="button" ${on('layer:close')}>Cancel</button>`}<button class="primary">Save</button></div></form>`,
    { dim: true },
  );
  $('.alarm-dialog [name="time"]').focus();
}

function submit(form) {
  const fields = new FormData(form);
  const next = saveAlarm({
    ...(form.dataset.id ? { id: Number(form.dataset.id) } : {}),
    time: fields.get('time'),
    days: fields.getAll('day').map(Number),
    label: fields.get('label').trim(),
    sound: fields.get('sound'),
  });
  closeLayer();
  draw();
  if (canWake() === false)
    notify(
      'clock',
      `The alarm rings ${untilText(next)}`,
      'Leave the computer on, and do not let it sleep.',
    );
}

/* ---------- Stopwatch ---------- */

/** `before` is the time of all runs that were stopped, and `since` when this one began. */
const watch = () => prefs.stopwatch ?? { before: 0, since: null, laps: [] };
const watched = ({ before, since } = watch()) => before + (since ? Date.now() - since : 0);

function runWatch() {
  const { before, since, laps } = watch();
  setPref(
    'stopwatch',
    since ? { before: watched(), since: null, laps } : { before, since: Date.now(), laps },
  );
  draw();
}

/** The time of a lap while it runs, or all back to zero. */
function lap() {
  const { before, since, laps } = watch();
  if (!since) setPref('stopwatch', null);
  else {
    const done = laps.reduce((sum, time) => sum + time, 0);
    setPref('stopwatch', { before, since, laps: [...laps, watched() - done].slice(-500) });
  }
  draw();
}

function stopwatch() {
  const now = watch();
  const all = watched(now);
  const done = now.laps.reduce((sum, time) => sum + time, 0);
  const [best, worst] = now.laps.length > 1 ? [Math.min(...now.laps), Math.max(...now.laps)] : [];
  const rows = now.laps
    .map((time, at) => {
      const name = time === best ? 'best' : time === worst ? 'worst' : '';
      return `<li class="${name}"><span>Lap ${at + 1}</span>${name ? `<small>${name === 'best' ? 'fastest' : 'slowest'}</small>` : ''}<b>${watchText(time)}</b></li>`;
    })
    .reverse();
  if (now.laps.length)
    rows.unshift(
      `<li><span>Lap ${now.laps.length + 1}</span><b data-watch="${done}">${watchText(all - done)}</b></li>`,
    );
  return `<div class="clock-watch"><strong data-watch="0" role="timer">${watchText(all)}</strong><div class="clock-buttons"><button ${on('clock:lap')} ${all ? '' : 'disabled'}>${now.since || !all ? 'Lap' : 'Reset'}</button><button class="${now.since ? 'stop' : 'go'}" ${on('clock:watch')}>${now.since ? 'Stop' : 'Start'}</button></div><ol data-scroll="laps">${rows.join('')}</ol></div>`;
}

/* ---------- Timers ---------- */

const leftOf = ({ ends, left }) => (ends ? Math.max(0, ends - Date.now()) : left);
const AROUND = 2 * Math.PI * 54;

const timerCard = (timer) => {
  const left = leftOf(timer);
  // Only what somebody has written stays as it is. The length is a text of the system.
  const name = timer.label
    ? `<span dir="auto">${esc(timer.label)}</span>`
    : `<span>${lengthText(timer.seconds)}</span>`;
  return `<article class="clock-timer ${timer.ends ? '' : 'held'}" data-key="${timer.id}"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54"/><circle class="left" cx="60" cy="60" r="54" stroke-dasharray="${AROUND}" stroke-dashoffset="${AROUND * (1 - left / (timer.seconds * 1000))}" data-ring-of="${timer.id}"/></svg><strong data-left="${timer.id}" role="timer">${leftText(left)}</strong>${name}<div>${toolGroup(
    [
      {
        action: 'clock:hold',
        value: timer.id,
        label: timer.ends ? 'Pause' : 'Go On',
        icon: timer.ends ? 'pause' : 'play',
      },
      { action: 'clock:timer-drop', value: timer.id, label: 'Delete the Timer', icon: 'close' },
    ],
  )}</div></article>`;
};

function timers() {
  const field = (name, label, most) =>
    `<label><input type="number" name="${name}" min="0" max="${most}" value="${state[name]}" inputmode="numeric" aria-label="${label}"><small>${label}</small></label>`;
  return `<div class="clock-timers" data-scroll="timers">${prefs.timers.length ? `<div class="clock-running" data-key="running">${prefs.timers.map(timerCard).join('')}</div>` : ''}<form class="clock-new" data-key="new" data-form="timer"><div class="clock-fields">${field('hours', 'Hours', 23)}<i>:</i>${field('minutes', 'Minutes', 59)}<i>:</i>${field('seconds', 'Seconds', 59)}</div><button class="text-button primary">Start</button></form><div class="clock-usual" data-key="usual">${USUAL.map((minutes) => `<button ${on('clock:usual', minutes)}><b>${minutes === 60 ? 1 : minutes}</b><small>${minutes === 60 ? 'hour' : 'min'}</small></button>`).join('')}</div></div>`;
}

function submitTimer(form) {
  const fields = Object.fromEntries(
    [...new FormData(form)].map(([name, text]) => [
      name,
      Math.max(0, Math.floor(Number(text) || 0)),
    ]),
  );
  const seconds = Math.min(86_399, fields.hours * 3600 + fields.minutes * 60 + fields.seconds);
  if (!seconds) return $('[name="minutes"]', form).select();
  Object.assign(state, fields);
  startTimer(seconds);
}

/* ---------- What changes with the time ---------- */

let ticking = null;

/** Goes on only while the window is seen and shows something that moves. */
function tick() {
  clearTimeout(ticking);
  ticking = null;
  if (!isSeen()) return;
  const now = Date.now();
  if (state.tab === 'stopwatch') {
    if (!watch().since) return;
    const all = watched();
    for (const element of $$('.clock [data-watch]'))
      element.textContent = watchText(all - Number(element.dataset.watch));
    ticking = setTimeout(tick, 40);
  } else if (state.tab === 'timers') {
    const running = prefs.timers.filter(({ ends }) => ends);
    if (!running.length) return;
    for (const timer of running) {
      const left = leftOf(timer);
      const text = $(`.clock [data-left="${timer.id}"]`);
      if (text) text.textContent = leftText(left);
      const ring = $(`.clock [data-ring-of="${timer.id}"]`);
      ring?.setAttribute('stroke-dashoffset', AROUND * (1 - left / (timer.seconds * 1000)));
    }
    const nearest = Math.min(...running.map((timer) => leftOf(timer) % 1000 || 1000));
    ticking = setTimeout(tick, nearest + 5);
  } else {
    ticking = setTimeout(
      () => {
        draw();
        tick();
      },
      60_000 - (now % 60_000) + 20,
    );
  }
}

/* ---------- The window ---------- */

const pages = { world, alarms, stopwatch, timers };

const menus = () => ({
  File:
    item('New Alarm…', 'clock:alarm', '', { keys: '⌘N' }) +
    item('Add a City…', 'clock:add-city') +
    line +
    item(watch().since ? 'Stop the Stopwatch' : 'Start the Stopwatch', 'clock:watch-show'),
  View: tabs
    .map(([id, name], at) =>
      item(name, 'clock:tab', id, { keys: `⌘${at + 1}`, checked: id === state.tab }),
    )
    .join(''),
});

function show(tab) {
  state.tab = tab;
  draw();
}

export const clock = {
  menus,
  render: () => ({
    className: 'clock',
    title: 'Clock',
    heading: `<span class="grow"></span>${segmented('clock:tab', tabs, state.tab)}`,
    tools:
      state.tab === 'world' || state.tab === 'alarms'
        ? toolGroup([
            {
              action: 'clock:add',
              label: state.tab === 'world' ? 'Add a City' : 'New Alarm',
              icon: 'plus',
            },
          ])
        : '',
    body: pages[state.tab](),
    ready: tick,
  }),
  init() {
    registerActions({
      'clock:tab': show,
      'clock:show': (tab) => {
        state.tab = tab;
        openWindow('clock');
        draw();
      },
      'clock:add': () => (state.tab === 'alarms' ? askAlarm('') : askCity()),
      'clock:add-city': () => {
        show('world');
        askCity();
      },
      'clock:city-add': (value) => {
        const [name, zone] = value.split('|');
        const isThere = prefs.worldClocks.some((city) => city.name === name && city.zone === zone);
        if (!isThere) setPref('worldClocks', [...prefs.worldClocks, { name, zone }]);
        closeLayer();
        draw();
      },
      'clock:city-drop': (at) => {
        setPref(
          'worldClocks',
          prefs.worldClocks.filter((_, index) => index !== Number(at)),
        );
        draw();
      },
      'clock:alarm': (id) => {
        if (state.tab !== 'alarms') show('alarms');
        askAlarm(id);
      },
      'clock:alarm-drop': (id) => {
        dropAlarm(Number(id));
        closeLayer();
        draw();
      },
      'clock:turn': (id) => {
        const alarm = prefs.alarms.find((one) => one.id === Number(id));
        if (alarm) turnAlarm(alarm.id, !(alarm.on || alarm.snooze));
        draw();
      },
      'clock:watch': runWatch,
      'clock:watch-show': () => {
        state.tab = 'stopwatch';
        runWatch();
      },
      'clock:lap': lap,
      'clock:usual': (minutes) => startTimer(Number(minutes) * 60),
      'clock:hold': (id) => {
        holdTimer(Number(id));
        draw();
      },
      'clock:timer-drop': (id) => {
        dropTimer(Number(id));
        draw();
      },
    });
    onAlarms(draw);
    onSystem('locked', (locked) => locked || draw());
    addContextMenu(
      '.clock-alarm',
      ({ dataset }) =>
        item('Change…', 'clock:alarm', dataset.alarm, { icon: 'pen' }) +
        item('Turn On or Off', 'clock:turn', dataset.alarm) +
        line +
        item('Delete', 'clock:alarm-drop', dataset.alarm, { icon: 'trash' }),
    );
    addContextMenu('.clock-city[data-city]', ({ dataset }) =>
      item('Remove', 'clock:city-drop', dataset.city, { icon: 'trash' }),
    );
    document.addEventListener('submit', (event) => {
      const { form } = event.target.dataset;
      if (form !== 'alarm' && form !== 'timer') return;
      event.preventDefault();
      if (form === 'alarm') submit(event.target);
      else submitTimer(event.target);
    });
    document.addEventListener('input', ({ target }) => {
      if (!('clockFind' in target.dataset)) return;
      state.wanted = target.value;
      $('.clock-found').innerHTML = cityRows();
    });
    document.addEventListener('change', ({ target }) => {
      if ('ring' in target.dataset) tryRing(target.value);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && 'clockFind' in event.target.dataset)
        return $('.clock-found button')?.click();
      if (getActive() !== 'clock' || layerIsOpen() || state.tab !== 'stopwatch') return;
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.target.closest('button, input')) return;
      if (event.key === ' ') runWatch();
      else if (signOf(event) === 'L' && watch().since) lap();
      else return;
      event.preventDefault();
    });
  },
};
