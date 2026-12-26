import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayKey, eventsBetween } from '../shell/src/core/events.js';
import {
  aligned,
  apart,
  changeAll,
  changeFollowing,
  changeOne,
  deleteFollowing,
  deleteOne,
  joined,
  touched,
} from '../shell/src/core/series.js';

const row = {
  ...{ id: 1, title: 'Class', date: '2026-01-05', start: 600, end: 660 },
  ...{ repeat: 'weekly', calendar: 'Home' },
};
const shown = (events, from = '2026-01-01', to = '2026-02-10') =>
  [...eventsBetween(events, from, to)]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, list]) => `${day} ${list.map(({ title }) => title).join('+')}`);
/** What the dialog hands over: all its fields for the day that was opened. */
const next = (day, change = {}) => ({
  ...{ title: 'Class', date: day, start: 600, end: 660, repeat: 'weekly', calendar: 'Home' },
  ...change,
});

test('one day of a row is changed and moved', () => {
  const events = changeOne([row], 1, '2026-01-12', next('2026-01-13', { title: 'Moved' }));
  assert.deepEqual(shown(events, '2026-01-01', '2026-01-20'), [
    '2026-01-05 Class',
    '2026-01-13 Moved',
    '2026-01-19 Class',
  ]);
  const [, child] = events;
  assert.equal(child.repeat, 'never');
  assert.deepEqual([child.of, child.was, child.except], [1, '2026-01-12', undefined]);
});

test('this and the following become another row', () => {
  const events = changeFollowing([row], 1, '2026-01-19', next('2026-01-20', { title: 'New' }));
  assert.deepEqual(shown(events, '2026-01-01', '2026-02-04'), [
    '2026-01-05 Class',
    '2026-01-12 Class',
    '2026-01-20 New',
    '2026-01-27 New',
    '2026-02-03 New',
  ]);
  // The dialog gives back the names of the row too, but the new one needs its own.
  const names = { id: 1, uid: 'a' };
  const two = changeFollowing([{ ...row, uid: 'a' }], 1, '2026-01-19', next('2026-01-19', names));
  assert.equal(new Set(two.map(({ id }) => id)).size, 2);
  assert.equal(two[1].uid, undefined);
  const counted = { ...row, count: 4 };
  const later = changeFollowing([counted], 1, '2026-01-19', next('2026-01-19', { count: 4 }));
  assert.equal(shown(later, '2026-01-01', '2027-01-01').length, 4);
});

test('all days of a row move together with what was changed on its own', () => {
  const one = changeOne([row], 1, '2026-01-12', next('2026-01-12', { title: 'Special' }));
  const all = changeAll(one, 1, '2026-01-19', next('2026-01-20', { title: 'Course' }));
  assert.deepEqual(shown(all, '2026-01-01', '2026-01-28'), [
    '2026-01-06 Course',
    '2026-01-12 Special',
    '2026-01-20 Course',
    '2026-01-27 Course',
  ]);
  const days = { ...row, days: [1, 3] };
  const moved = changeAll([days], 1, '2026-01-07', next('2026-01-08', { days: [1, 3] }));
  assert.deepEqual(shown(moved, '2026-01-01', '2026-01-16'), [
    '2026-01-06 Class',
    '2026-01-08 Class',
    '2026-01-13 Class',
    '2026-01-15 Class',
  ]);
});

test('days are deleted', () => {
  assert.deepEqual(shown(deleteOne([row], 1, '2026-01-12'), '2026-01-01', '2026-01-20'), [
    '2026-01-05 Class',
    '2026-01-19 Class',
  ]);
  assert.deepEqual(shown(deleteFollowing([row], 1, '2026-01-19')), [
    '2026-01-05 Class',
    '2026-01-12 Class',
  ]);
  assert.deepEqual(deleteFollowing([row], 1, '2026-01-05'), []);
  assert.deepEqual(deleteOne([{ ...row, count: 1 }], 1, '2026-01-05'), []);
});

test('a row on chosen days begins on one of them', () => {
  const event = aligned({ date: '2026-01-06', last: '2026-01-07', repeat: 'weekly', days: [5, 1] });
  assert.deepEqual([event.date, event.last, event.days], ['2026-01-09', '2026-01-10', [1, 5]]);
});

test('rows of a file find their changed days', () => {
  let id = 10;
  const events = joined(
    [
      { uid: 'a', title: 'Row', date: '2026-01-05', start: 0, end: 60, repeat: 'daily', count: 3 },
      { uid: 'a', was: '2026-01-06', title: 'Late', date: '2026-01-06', start: 90, end: 120 },
      {
        uid: 'a',
        was: '2026-01-07',
        title: 'Row',
        date: '2026-01-07',
        extra: ['STATUS:CANCELLED'],
      },
    ],
    () => id++,
  );
  assert.deepEqual(shown(events), ['2026-01-05 Row', '2026-01-06 Late']);
  assert.deepEqual(apart(events)[0].except, ['2026-01-07']);
  assert.equal(dayKey(new Date(2026, 0, 5)), '2026-01-05');
});

test('only what was touched in the dialog is changed', () => {
  const shown = { ...row, place: 'Hall', zone: 'Europe/Berlin' };
  // The dialog hands over every field, and an empty one is the same as none.
  const all = { ...next(row.date), place: 'Hall', notes: '', every: undefined, zone: shown.zone };
  assert.deepEqual(touched(shown, all), {});
  assert.deepEqual(touched(shown, { ...all, notes: 'Bring it' }), { notes: 'Bring it' });
  assert.ok('place' in touched(shown, { ...all, place: '' }), 'what was emptied is empty');
  const later = touched(shown, { ...all, start: 630 });
  assert.deepEqual([later.start, later.end, later.zone], [630, 660, shown.zone]);
  assert.ok(!('title' in later || 'repeat' in later));
  assert.ok('every' in touched({ ...shown, every: 2 }, all));
});
