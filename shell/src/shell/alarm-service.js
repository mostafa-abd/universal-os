/**
 * Keeps the alarms and timers of Clock, and lets them ring, also when Clock is closed. Nothing
 * runs here while no alarm and no timer is on.
 */
import { prefs, setPref } from '../core/prefs.js';
import { timeText as clockText } from '../core/region.js';
import { call, onSystem, system } from '../core/system.js';
import {
  SNOOZE,
  again,
  due,
  lengthText,
  nearer,
  nextMoment,
  nextRing,
  turned,
  untilText,
} from '../data/alarms.js';
import { currentZone } from '../data/zones.js';
import { notify } from './notifications.js';
import { endRing, initRinging, startRing } from './ringing.js';

/**
 * A timer of the browser stands still while the computer sleeps. So the time is looked at this
 * often as long as something waits.
 */
const LOOK = 15_000;
/** How often an alarm that nobody stops rings again. */
const TRIES = 2;

let timer = null;
let zone = null;
/** What the bridge was told last, in seconds since 1970. */
let told = 0;
/** Whether the computer wakes from sleep for an alarm, or null as long as nobody asked. */
let wakes = null;
const listeners = [];

export const canWake = () => wakes;
/** Hears that an alarm or a timer has changed by itself. */
export const onAlarms = (listener) => listeners.push(listener);
const tell = () => listeners.forEach((listener) => listener());

const newId = () => Math.max(0, ...[...prefs.alarms, ...prefs.timers].map(({ id }) => id)) + 1;

export const timeText = (time) => {
  const [hours, minutes] = time.split(':').map(Number);
  return clockText(new Date(2000, 0, 1, hours, minutes));
};

function keep(alarms, timers = prefs.timers) {
  if (alarms !== prefs.alarms) setPref('alarms', alarms);
  if (timers !== prefs.timers) setPref('timers', timers);
  wait();
}

/** Looks again at the next moment, or never when there is none. */
function wait() {
  clearTimeout(timer);
  const next = nextMoment(prefs.alarms, prefs.timers);
  tellBridge(next ? Math.floor(next / 1000) : 0);
  timer = next ? setTimeout(look, Math.min(LOOK, Math.max(0, next - Date.now()))) : null;
}

function tellBridge(at) {
  if (!system || (at === told && wakes !== null)) return;
  told = at;
  call('clock.next', at).then(
    (answer) => {
      wakes = Boolean(answer?.wakes);
      tell();
    },
    () => (wakes = false),
  );
}

function look() {
  if (zone !== currentZone()) {
    zone = currentZone();
    setPref('alarms', again(prefs.alarms));
  }
  const { alarms, timers } = nearer(prefs.alarms, prefs.timers);
  if (alarms !== prefs.alarms || timers !== prefs.timers) {
    keep(alarms, timers);
    tell();
  }
  const now = due(prefs.alarms, prefs.timers);
  if (!now.rings.length && !now.missed.length) return wait();
  keep(now.alarms, now.timers);
  now.rings.forEach(ring);
  now.missed.forEach(tellMissed);
  tell();
}

function ring({ kind, thing }) {
  if (kind === 'timer') {
    return startRing({
      title: thing.label || 'Timer',
      text: `Time is up: ${lengthText(thing.seconds)}.`,
      sound: thing.sound,
      actions: [
        ['again', 'Start Again'],
        ['stop', 'Stop'],
      ],
      act: (how) => how === 'again' && startTimer(thing.seconds, thing),
    });
  }
  startRing({
    key: `alarm ${thing.id}`,
    title: thing.label || 'Alarm',
    text: timeText(thing.time),
    sound: thing.sound,
    actions: [
      ['snooze', 'Snooze'],
      ['stop', 'Stop'],
    ],
    later: 'snooze',
    act: (how) => {
      if (how === 'snooze') snooze(thing.id);
      // Nobody was there: it rings again later, but not all day.
      else if (how === 'nobody' && (thing.tries ?? 0) < TRIES) snooze(thing.id, thing.tries ?? 0);
      else if (how === 'nobody') tellMissed({ kind: 'alarm', thing, at: Date.now() }, true);
    },
  });
}

/** It should have rung while the computer was off, or asleep and not able to wake. */
function tellMissed({ kind, thing, at }, nobody = false) {
  const time = clockText(new Date(at));
  notify(
    'clock',
    kind === 'timer'
      ? 'A timer has ended'
      : nobody
        ? 'An alarm was not stopped'
        : 'An alarm did not ring',
    `${thing.label ? `${thing.label}, ` : ''}${time}.${nobody ? '' : ' The computer was off or asleep at that time.'}`,
  );
}

function snooze(id, tries = -1) {
  // It may have been deleted while it rang.
  const alarms = prefs.alarms.map((alarm) =>
    alarm.id === id ? { ...alarm, snooze: Date.now() + SNOOZE, tries: tries + 1 } : alarm,
  );
  keep(alarms);
  tell();
}

/* ---------- Alarms ---------- */

/** Saves a new alarm or a changed one, and turns it on. Returns when it rings. */
export function saveAlarm({ id, ...rest }) {
  const alarm = turned({ id: id ?? newId(), ...rest }, true);
  const others = prefs.alarms.filter((one) => one.id !== alarm.id);
  keep([...others, alarm].sort((a, b) => a.time.localeCompare(b.time)));
  return alarm.next;
}

/** Whoever turns an alarm off while it rings wants quiet. */
export function turnAlarm(id, on) {
  keep(prefs.alarms.map((alarm) => (alarm.id === id ? turned(alarm, on) : alarm)));
  if (!on) endRing(`alarm ${id}`);
}

export function dropAlarm(id) {
  keep(prefs.alarms.filter((alarm) => alarm.id !== id));
  endRing(`alarm ${id}`);
}

/** What an alarm says about itself: "in 7 h", "Snoozed until 7:09 AM". */
export function stateOf(alarm, now = Date.now()) {
  if (alarm.snooze) {
    const until = new Date(alarm.snooze);
    return `Again at ${clockText(until)}`;
  }
  return alarm.on ? `Rings ${untilText(alarm.next ?? nextRing(alarm, now), now)}` : 'Off';
}

/* ---------- Timers ---------- */

export function startTimer(seconds, { label = '', sound = 'dawn' } = {}) {
  const ends = Date.now() + seconds * 1000;
  keep(prefs.alarms, [...prefs.timers, { id: newId(), seconds, label, sound, ends }]);
  tell();
}

/** Stops the time of a timer, or lets it go on. */
export function holdTimer(id) {
  const now = Date.now();
  keep(
    prefs.alarms,
    prefs.timers.map((one) => {
      if (one.id !== id) return one;
      const { ends, left, ...rest } = one;
      return ends ? { ...rest, left: Math.max(1000, ends - now) } : { ...rest, ends: now + left };
    }),
  );
}

export const dropTimer = (id) =>
  keep(
    prefs.alarms,
    prefs.timers.filter((one) => one.id !== id),
  );

export function startAlarms() {
  zone = currentZone();
  initRinging();
  // The computer locks when it goes to sleep, so this comes soon after it is awake again.
  onSystem('locked', () => timer && look());
  look();
}
