import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  alertsBetween,
  dayKey,
  eventsBetween,
  eventsOn,
  fromClock,
  layOut,
  movedEnd,
  shortDay,
  timeName,
  toClock,
} from '../shell/src/core/events.js';
import { prefs } from '../shell/src/core/prefs.js';

// The country decides how dates and numbers are written.
prefs.region = 'US';

const event = (change) => ({
  id: 1,
  title: 'A',
  date: '2026-01-31',
  start: 600,
  end: 660,
  repeat: 'never',
  ...change,
});
const happens = (change, ...day) => eventsOn([event(change)], new Date(...day)).length === 1;

test('an event is on its own day only', () => {
  assert.ok(happens({}, 2026, 0, 31, 23, 59));
  assert.ok(!happens({}, 2026, 1, 1));
  assert.ok(!happens({ repeat: 'daily' }, 2026, 0, 30));
});

test('events repeat', () => {
  assert.ok(happens({ repeat: 'daily' }, 2026, 1, 1));
  assert.ok(happens({ repeat: 'weekly' }, 2026, 1, 7));
  assert.ok(!happens({ repeat: 'weekly' }, 2026, 1, 8));
  assert.ok(happens({ repeat: 'monthly' }, 2026, 2, 31));
  assert.ok(!happens({ repeat: 'monthly' }, 2026, 1, 28));
  assert.ok(happens({ repeat: 'yearly' }, 2027, 0, 31));
});

test('times are written and read', () => {
  assert.equal(toClock(fromClock('09:05')), '09:05');
  assert.equal(timeName(0), '12 AM');
  assert.equal(timeName(750), '12:30 PM');
  assert.equal(dayKey(new Date(2026, 0, 5, 23)), '2026-01-05');
});

const told = (events, from, to) =>
  alertsBetween(events, from.getTime(), to.getTime()).map(({ before }) => before);

test('an event is announced before it begins, also over midnight', () => {
  const early = event({ date: '2026-02-01', start: 5 });
  const at = (minute, more = 0) => new Date(2026, 0, 31, 23, minute, more);
  assert.deepEqual(told([early], at(54), at(55)), [10]);
  assert.deepEqual(told([early], at(55), at(56)), []);
  assert.deepEqual(told([early], at(50), new Date(2026, 1, 1, 0, 5)), [10, 0]);
});

test('an event has the reminders that were chosen', () => {
  const day = (date, hour) => new Date(2026, 0, date, hour);
  const own = event({ date: '2026-01-10', alerts: [1440, 60] });
  assert.deepEqual(told([own], day(9, 9), day(10, 9)), [1440, 60]);
  assert.deepEqual(told([event({ alerts: [] })], day(30, 0), day(31, 23)), []);
  // On the morning of a whole day, and nothing at midnight.
  const whole = event({ date: '2026-01-10', allDay: true, start: 0, end: 0 });
  assert.deepEqual(told([whole], day(9, 0), day(11, 0)), []);
  assert.deepEqual(told([{ ...whole, alerts: [-540] }], day(10, 8), day(10, 9)), [-540]);
});

test('an event can last several days', () => {
  const trip = event({ last: '2026-02-02', allDay: true, start: 0, end: 0 });
  const days = eventsBetween([trip], '2026-01-01', '2026-03-01');
  assert.deepEqual([...days.keys()], ['2026-01-31', '2026-02-01', '2026-02-02']);
  const night = event({ start: 1320, end: 120, last: '2026-02-01' });
  const parts = [...eventsBetween([night], '2026-01-01', '2026-03-01').values()].flat();
  assert.deepEqual(
    parts.map(({ start, end, isFirst }) => [start, end, isFirst]),
    [
      [1320, 1440, true],
      [0, 120, false],
    ],
  );
  assert.equal(eventsOn([{ ...night, end: 0 }], new Date(2026, 1, 1)).length, 0);
});

test('a row of another place keeps its time there', () => {
  const zone = 'America/New_York';
  const row = event({ date: '2026-03-02', repeat: 'weekly', zone });
  const days = eventsBetween([row], '2026-02-25', '2026-03-20');
  for (const [day] of [...days].filter(([, [part]]) => part.isFirst)) {
    const [part] = days.get(day);
    const [year, month, date] = part.day.split('-').map(Number);
    const moment = new Date(year, month - 1, date, 0, part.start);
    const there = moment.toLocaleTimeString('en-GB', { timeZone: zone, timeStyle: 'short' });
    assert.equal(there, '10:00');
  }
});

test('events that overlap share the width', () => {
  const list = layOut([
    event({ id: 1, start: 0, end: 120 }),
    event({ id: 2, start: 60, end: 90 }),
    event({ id: 3, start: 90, end: 150 }),
    event({ id: 4, start: 150, end: 200 }),
  ]);
  assert.deepEqual(
    list.map(({ event, column, columns }) => [event.id, column, columns]),
    [
      [1, 0, 2],
      [2, 1, 2],
      [3, 1, 2],
      [4, 0, 1],
    ],
  );
});

test('a short list of the day lets go of what is over first', () => {
  const day = [60, 120, 180, 240].map((start) => ({ start, end: start + 30 }));
  assert.deepEqual(shortDay(day, 200, 4), { shown: day, left: 0 });
  assert.deepEqual(shortDay(day, 200, 3), { shown: [day[2], day[3]], left: 0 });
  assert.deepEqual(shortDay(day, 0, 3), { shown: day.slice(0, 3), left: 1 });
  const whole = { start: 0, end: 0, allDay: true };
  assert.deepEqual(shortDay([whole, ...day], 1400, 2).shown, [whole]);
});

test('an event that lasts for years and begins every day does not fill the calendar', () => {
  const long = event({ date: '1900-01-01', last: '2300-01-01', repeat: 'daily' });
  const days = eventsBetween([long], '2026-12-01', '2027-01-11');
  assert.equal(days.size, 42);
  for (const [day, parts] of days) {
    assert.equal(parts.length, 20, day);
    // Those that begin last are shown.
    assert.ok(parts.some(({ on }) => on === day));
  }
  // Two that really overlap are both there.
  const camp = event({ date: '2026-12-01', last: '2026-12-10', repeat: 'weekly' });
  const both = eventsBetween([camp], '2026-12-09', '2026-12-09').get('2026-12-09');
  assert.deepEqual(both.map(({ on }) => on).sort(), ['2026-12-01', '2026-12-08']);
  // One that does not repeat can last as long as it wants.
  const once = event({ date: '1900-01-01', last: '2300-01-01', allDay: true });
  assert.equal(eventsBetween([once], '2026-12-01', '2026-12-31').size, 31);
});

test('very many events at the same time are laid out quickly', () => {
  const start = performance.now();
  const list = layOut(Array.from({ length: 4000 }, (_, id) => event({ id, start: 0, end: 60 })));
  assert.equal(list.at(-1).columns, 4000);
  assert.ok(performance.now() - start < 4000);
});

test('the end of an event goes along with its beginning', () => {
  const at = (date, start) => ({ date, start });
  const old = at('2026-12-26', '22:00');
  const end = { last: '2026-12-26', end: '23:00' };
  assert.deepEqual(movedEnd(end, old, at('2026-12-26', '14:00')), { ...end, end: '15:00' });
  const late = movedEnd(end, old, at('2026-12-26', '23:30'));
  assert.deepEqual(late, { last: '2026-12-27', end: '00:30' });
  // Every digit that is typed is a change, and the last one counts.
  assert.deepEqual(movedEnd(late, at('2026-12-26', '23:30'), old), end);
  const other = movedEnd(end, old, at('2027-01-02', '22:00'));
  assert.deepEqual(other, { last: '2027-01-02', end: '23:00' });
});
