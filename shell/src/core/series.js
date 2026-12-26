/**
 * Changing and deleting events that repeat, with no DOM. All functions take the whole list and answer
 * with a new one. A row is one event with a rule. What was changed on one day is an event of its own
 * with `of` and `was`, and that day is among the `except` of the row. So a version of the system that
 * knows nothing of this still shows both at the right time.
 */
import {
  addDays,
  daysBetween,
  doesRepeat,
  numberOfDay,
  timesBefore,
  weekdayOfKey,
} from './repeats.js';

/** What belongs to a row and not to one of its days. */
const OF_ROWS = ['every', 'days', 'until', 'count', 'rule', 'except', 'also'];
const ofRow = (row) => (event) => event.of === row.id;
export const without = (event, keys) =>
  Object.fromEntries(Object.entries(event).filter(([key]) => !keys.includes(key)));
/** Fields without a value are no fields, so the files stay small. */
const tidy = (event) =>
  Object.fromEntries(
    Object.entries(event).filter(
      ([, value]) =>
        value !== undefined && value !== '' && !(Array.isArray(value) && !value.length),
    ),
  );
/** No reminder at all is something else than the usual ones. */
const clean = (event) => ({
  ...tidy(event),
  ...(event.alerts && { alerts: event.alerts }),
});

/** `Date.now()` as it always was, but never one that is there already. */
export function freshId(events, now = Date.now()) {
  const used = new Set(events.map(({ id }) => id));
  let id = now;
  while (used.has(id)) id++;
  return id;
}

export function freshUid() {
  const parts = crypto.getRandomValues(new Uint8Array(16));
  return `${[...parts].map((part) => part.toString(16).padStart(2, '0')).join('')}@universal-os`;
}

const daysApart = (from, to) => numberOfDay(to) - numberOfDay(from);
const moved = (event, days) => ({
  ...event,
  date: addDays(event.date, days),
  ...(event.last && { last: addDays(event.last, days) }),
});

/** One day of a row, as the dialog shows it. */
export const oneOf = (event, day) =>
  doesRepeat(event) && day ? moved(event, daysApart(event.date, day)) : event;

/** A row on chosen weekdays begins on one of them. */
export function aligned(event) {
  if (event.repeat !== 'weekly' || !event.days?.length) return event;
  const days = [...event.days].sort();
  for (let more = 0; more < 7; more++)
    if (days.includes(weekdayOfKey(addDays(event.date, more))))
      return { ...moved(event, more), days };
  return event;
}

const isEmptyRow = (row) =>
  !daysBetween(row, numberOfDay(row.date), numberOfDay(row.date) + 40_000, 1).length;

/** What only makes sense together. */
const TOGETHER = [
  ['date', 'last', 'start', 'end', 'allDay', 'zone'],
  ['repeat', 'every', 'days', 'until', 'count', 'rule'],
];

/**
 * The fields of a dialog that are not as it showed them. A server can bring another version of the
 * event while the dialog is open, and what nobody touched is not put back to the old one.
 */
export function touched(shown, fields) {
  const plain = (event) => tidy({ ...event, every: event.every === 1 ? undefined : event.every });
  const [before, after] = [plain(shown), plain(fields)];
  const isOther = (key) =>
    key in fields && JSON.stringify(before[key]) !== JSON.stringify(after[key]);
  const partOf = (key) => TOGETHER.find((keys) => keys.includes(key)) ?? [key];
  return Object.fromEntries(Object.entries(fields).filter(([key]) => partOf(key).some(isOther)));
}

/* ---------- Saving ---------- */

export const addEvent = (events, event) => [...events, clean(aligned(event))];

/**
 * An event that somebody was changing while it was deleted in its account comes back as a new one.
 * `scope` is "one" when only one day of a row was meant.
 */
export const addAgain = (events, event, scope = 'all') =>
  addEvent(events, {
    ...without(event, ['uid', 'of', 'was', ...(scope === 'one' ? OF_ROWS : [])]),
    ...(scope === 'one' && { repeat: 'never' }),
    id: freshId(events),
  });

/** Changes an event that does not repeat, or turns it into a row. */
export const changeSingle = (events, id, next) =>
  events.map((event) => (event.id === id ? clean(aligned({ ...event, ...next })) : event));

/** Changes one day of a row. */
export function changeOne(events, id, day, next) {
  const row = events.find((event) => event.id === id);
  const child = clean({
    ...without({ ...row, ...next }, OF_ROWS),
    ...{ id: freshId(events), of: id, was: day, repeat: 'never', calendar: row.calendar },
  });
  return [
    ...events.map((event) =>
      event === row ? { ...row, except: [...(row.except ?? []), day] } : event,
    ),
    child,
  ];
}

/** The rule of a row after a change that began on `day`, with all its days moved along. */
function changedRow(row, day, next) {
  const away = daysApart(day, next.date);
  const isSame = (key) => JSON.stringify(row[key] ?? null) === JSON.stringify(next[key] ?? null);
  const isSameRule = ['repeat', 'every', 'days', 'rule'].every(isSame);
  const shift = (list) => list?.map((key) => addDays(key, away));
  // The day that was opened has the names of its old row.
  const fields = without(next, ['id', 'uid', 'sequence']);
  const all = { ...row, ...fields, date: addDays(row.date, away) };
  if (next.last) all.last = addDays(all.date, daysApart(next.date, next.last));
  if (away && isSameRule) {
    all.days = row.days?.map((one) => (((one + away) % 7) + 7) % 7);
    // "The second Tuesday" is not true any more on another day.
    if (row.rule) all.rule = undefined;
  }
  all.except = shift(row.except);
  all.also = shift(row.also);
  return { row: clean(aligned(all)), away };
}

/** Moves the events that were changed on their own along with their row. */
const follow = (event, row, away) => ({
  ...event,
  ...{ of: row.id, was: addDays(event.was, away), calendar: row.calendar },
  ...(row.uid && { uid: row.uid }),
});

/** Changes all days of a row. `next.date` is the new day of the one that was opened on `day`. */
export function changeAll(events, id, day, next) {
  const old = events.find((event) => event.id === id);
  const { row, away } = changedRow(old, day, next);
  return events.map((event) =>
    event === old ? row : ofRow(old)(event) ? follow(event, row, away) : event,
  );
}

/** Ends a row before a day. */
function ended(row, day) {
  return clean({
    ...without(row, ['count']),
    until: addDays(day, -1),
    except: row.except?.filter((key) => key < day),
    also: row.also?.filter((key) => key < day),
  });
}

/** Changes a day and all that come later: they become a row of their own. */
export function changeFollowing(events, id, day, next) {
  const old = events.find((event) => event.id === id);
  if (day <= old.date) return changeAll(events, id, day, next);
  const later = (key) => key >= day;
  const start = {
    ...without(old, ['uid', 'sequence']),
    ...{ id: freshId(events), date: day },
    ...(old.last && { last: addDays(day, daysApart(old.date, old.last)) }),
    except: old.except?.filter(later),
    also: old.also?.filter(later),
  };
  // Who did not touch the number of times wants as many as there were.
  const count =
    old.count && next.count === old.count
      ? Math.max(1, old.count - timesBefore(old, day))
      : next.count;
  const { row, away } = changedRow(start, day, { ...next, count });
  return [
    ...events.map((event) => {
      if (event === old) return ended(old, day);
      return ofRow(old)(event) && later(event.was)
        ? { ...without(follow(event, row, away), ['uid']) }
        : event;
    }),
    row,
  ];
}

/* ---------- Deleting ---------- */

/** Deletes an event, and with a row everything that belongs to it. */
export function deleteAll(events, id) {
  return events.filter((event) => event.id !== id && event.of !== id);
}

export function deleteOne(events, id, day) {
  const next = events.map((event) =>
    event.id === id ? { ...event, except: [...(event.except ?? []), day] } : event,
  );
  const row = next.find((event) => event.id === id);
  // Nothing is left of it when all its days are gone.
  return isEmptyRow(row) && !next.some(ofRow(row)) ? deleteAll(events, id) : next;
}

export function deleteFollowing(events, id, day) {
  const row = events.find((event) => event.id === id);
  if (day <= row.date) return deleteAll(events, id);
  return events
    .filter((event) => !(ofRow(row)(event) && event.was >= day))
    .map((event) => (event === row ? ended(row, day) : event));
}

/* ---------- Files ---------- */

/**
 * Puts events of a file together again: the ones that were changed on their own find their row by
 * its `uid`. `nextId` gives each a number of ours.
 */
export function joined(events, nextId) {
  const rows = new Map();
  const all = events.map((event) => ({ id: nextId(), ...event }));
  for (const event of all) if (!event.was && event.uid) rows.set(event.uid, event);
  const isGone = ({ extra }) => extra?.some((line) => /^STATUS:CANCELLED/i.test(line));
  const kept = [];
  for (const event of all) {
    const row = event.was ? rows.get(event.uid) : null;
    if (row) {
      row.except = [...new Set([...(row.except ?? []), event.was])];
      event.of = row.id;
    }
    if (!isGone(event)) kept.push(event);
  }
  return kept.map(clean);
}

/** The other way round: days with an event of their own are no days without one. */
export function apart(events) {
  return events.map((event) => {
    if (!event.except) return event;
    const own = new Set(events.filter(ofRow(event)).map(({ was }) => was));
    const except = event.except.filter((day) => !own.has(day));
    return { ...without(event, ['except']), ...(except.length && { except }) };
  });
}
