import assert from 'node:assert/strict';
import test from 'node:test';
import { prefs } from '../shell/src/core/prefs.js';
import {
  findNotes,
  freePictures,
  grouped,
  notesIn,
  shortDate,
  summaryOf,
  titleOf,
  withoutOld,
} from '../shell/src/data/notes.js';

// The country decides how dates and numbers are written.
prefs.region = 'US';

const now = new Date(2026, 11, 23, 14, 30).getTime();
const ago = (days) => new Date(2026, 11, 23 - days, 10).getTime();

test('the title and the first words of a note', () => {
  const list = { format: 1, text: '- [ ] **Milk**\n\n- [x] Bread' };
  assert.deepEqual([titleOf(list), summaryOf(list)], ['Milk', 'Bread']);
  assert.deepEqual(
    [titleOf({ text: '' }), summaryOf({ text: '' })],
    ['New Note', 'No additional text'],
  );
  assert.equal(titleOf({ text: '- [ ] as typed' }), '- [ ] as typed');
  assert.equal(summaryOf({ format: 1, text: 'Trip\n![](1f.webp)' }), 'Picture');
});

test('folders, and a note whose folder is gone', () => {
  const notes = [
    { id: 1, text: 'a' },
    { id: 2, text: 'b', folder: 1 },
    { id: 3, text: 'c', folder: 9 },
    { id: 4, text: 'd', folder: 1, deleted: now },
  ];
  const ids = (place) => notesIn(notes, place, [{ id: 1, name: 'Work' }]).map(({ id }) => id);
  assert.deepEqual(ids('all'), [1, 2, 3]);
  assert.deepEqual(ids(0), [1, 3]);
  assert.deepEqual(ids(1), [2]);
  assert.deepEqual(ids('deleted'), [4]);
});

test('groups by day, and old notes without a day keep their order', () => {
  const notes = [
    ...[
      { id: 1, text: '' },
      { id: 2, text: '' },
    ],
    ...[
      { id: 3, text: '', changed: ago(1) },
      { id: 4, text: '', changed: ago(0) },
    ],
    ...[
      { id: 5, text: '', changed: ago(3), pinned: true },
      { id: 6, text: '', changed: ago(60) },
    ],
  ];
  assert.deepEqual(
    grouped(notes, now).map(([name, list]) => [name, ...list.map(({ id }) => id)]),
    [
      ['Pinned', 5],
      ['Today', 4],
      ['Yesterday', 3],
      ['October 2026', 6],
      ['Earlier', 1, 2],
    ],
  );
  assert.equal(shortDate(ago(0), now), '10:00 AM');
  assert.equal(shortDate(ago(2), now), 'Monday');
  assert.equal(shortDate(ago(20), now), '12/3/26');
});

test('every word is looked for, also in lists', () => {
  const notes = [
    { id: 1, format: 1, text: 'Shop\n- [ ] Fresh **mi**lk' },
    { id: 2, text: 'Milk' },
  ];
  assert.deepEqual(
    findNotes(notes, 'milk fresh').map(({ id }) => id),
    [1],
  );
  assert.equal(findNotes(notes, ' MILK ').length, 2);
  // Who deletes the word in a found note goes on writing in that note, and not in the next one.
  const [{ id }] = notes;
  const rest = notes.map((note) => (note.id === id ? { ...note, text: 'Bread' } : note));
  assert.ok(findNotes(rest, 'milk', id).some((note) => note.id === id));
  assert.ok(!findNotes(rest, 'milk').some((note) => note.id === id));
});

test('deleted notes stay thirty days, and their pictures as long as a note shows them', () => {
  const notes = [
    { id: 1, format: 1, text: '![](1f.webp)\n![](2f.webp)', deleted: ago(31) },
    { id: 2, format: 1, text: '![](2f.webp)', deleted: ago(29) },
    { id: 3, text: 'x' },
  ];
  const { notes: left, gone } = withoutOld(notes, now);
  assert.deepEqual([left.map(({ id }) => id), gone.map(({ id }) => id)], [[2, 3], [1]]);
  assert.deepEqual(freePictures(gone, left), ['1f.webp']);
  assert.equal(withoutOld(left, now).notes, left);
});
