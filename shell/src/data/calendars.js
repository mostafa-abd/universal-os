/** The calendars and what is in them. An event belongs to one by its id. */
import { t } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { freshId, freshUid } from '../core/series.js';
import { system } from '../core/system.js';
import { COLOR } from './birthdays.js';
import { calendarEvents } from './demo.js';
import { isOnline, keepSynced, syncedCalendars, syncedEvents } from './synced.js';

/** The first three have their names as ids, because the events of all versions say so. */
export const usualCalendars = [
  { id: 'Home', name: 'Home', color: '#0a84ff' },
  { id: 'Work', name: 'Work', color: '#bf3fd6' },
  { id: 'Family', name: 'Family', color: '#ff9500' },
];
export const birthdays = { id: 'birthdays', name: 'Birthdays', color: COLOR };
export const calendarColors = [
  ...['#0a84ff', '#bf3fd6', '#ff9500', '#ff3b30', '#34c759'],
  ...['#a2845e', '#00a6c4', '#ff2d78', '#5b626a'],
];

/** One that still has its first name says it in the chosen language. */
const inWords = (one) =>
  usualCalendars.some(({ id, name }) => id === one.id && name === one.name)
    ? { ...one, name: t(one.name) }
    : one;
export const localCalendars = () =>
  (prefs.calendars?.length ? prefs.calendars : usualCalendars).map(inWords);
export const allCalendars = () => [...localCalendars(), ...syncedCalendars()];
/** Those that take new events. Some calendars on servers can only be read. */
export const openCalendars = () => allCalendars().filter(({ readOnly }) => !readOnly);
export const isReadOnly = (event) => Boolean(calendarOf(event).readOnly);

/** An event whose calendar is gone is in the first one, as it always was. */
export const calendarOf = ({ calendar }) =>
  allCalendars().find(({ id }) => id === calendar) ?? allCalendars()[0];
export const colorOf = (event) => event.color ?? calendarOf(event).color;

/* ---------- Showing ---------- */

export const isHidden = (id) => prefs.hiddenCalendars.includes(id);
export const toggleCalendar = (id) =>
  setPref(
    'hiddenCalendars',
    isHidden(id)
      ? prefs.hiddenCalendars.filter((one) => one !== id)
      : [...prefs.hiddenCalendars, id],
  );

/** The events of this computer and those of the accounts. */
export const ownEvents = () => {
  const synced = syncedEvents();
  return synced.length ? [...prefs.events, ...synced] : prefs.events;
};
export const allEvents = () => (system ? ownEvents() : [...calendarEvents, ...ownEvents()]);
export const shownEvents = () => {
  const all = allEvents();
  return prefs.hiddenCalendars.length
    ? all.filter((event) => !isHidden(calendarOf(event).id))
    : all;
};
export const eventWith = (id) => ownEvents().find((event) => String(event.id) === String(id));

/**
 * The server can still have an older version of the same event. With one number for both, who
 * deletes the one here would delete the other one there too.
 */
function copies(lost, calendar) {
  const all = [...ownEvents()];
  const ids = new Map();
  for (const { id } of lost) {
    ids.set(id, freshId(all));
    all.push({ id: ids.get(id) });
  }
  return lost.map((event) => ({
    ...event,
    ...{ calendar, id: ids.get(event.id) },
    ...(event.of != null && { of: ids.get(event.of) ?? event.of }),
  }));
}

let onFailure = () => {};
/** Hears of events that a server did not take: (title, calendar, error). */
export const onNotKept = (listener) => (onFailure = listener);

/**
 * Keeps the whole list, each event where its calendar is. What cannot go to a server comes into the
 * first calendar of this computer.
 */
export function keepEvents(events) {
  const isAway = ({ calendar }) => isOnline(calendar);
  const local = events.filter((event) => !isAway(event));
  if (local.length !== prefs.events.length || local.some((event, i) => event !== prefs.events[i]))
    setPref('events', local);
  if (!syncedCalendars().length) return;
  keepSynced(withUids(events.filter(isAway)), (lost, error) => {
    const { id: calendar, name } = localCalendars()[0];
    if (lost.length) setPref('events', [...prefs.events, ...copies(lost, calendar)]);
    onFailure(lost[0]?.title, name, error);
  });
}

/* ---------- Changing ---------- */

/** Adds a calendar or changes one: { id, name, color }. Answers with its id. */
export function saveCalendar({ id = `calendar-${Date.now()}`, name, color }) {
  const list = localCalendars();
  setPref(
    'calendars',
    list.some((one) => one.id === id)
      ? list.map((one) => (one.id === id ? { ...one, name, color } : one))
      : [...list, { id, name, color }],
  );
  return id;
}

export const eventsIn = (id) => ownEvents().filter((event) => calendarOf(event).id === id);

export function deleteCalendar(id) {
  const gone = new Set(eventsIn(id));
  const list = localCalendars().filter((one) => one.id !== id);
  if (!list.length) return;
  setPref(
    'events',
    prefs.events.filter((event) => !gone.has(event)),
  );
  setPref('calendars', list);
}

/** Every event has a name that is the same in all files, so it can be found again in another one. */
export function withUids(events) {
  const uids = new Map();
  const uidOf = (event) => {
    if (!uids.has(event.id)) uids.set(event.id, event.uid ?? freshUid());
    return uids.get(event.id);
  };
  for (const event of events) if (event.of == null) uidOf(event);
  return events.map((event) => {
    const uid = uids.get(event.of) ?? uidOf(event);
    return event.uid === uid ? event : { ...event, uid };
  });
}
