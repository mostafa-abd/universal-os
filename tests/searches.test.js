import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerTo } from '../shell/src/data/quick-answers.js';
import {
  emptyQuery,
  fits,
  fold,
  isBlank,
  rankOf,
  readText,
  specOf,
} from '../shell/src/data/searches.js';

const now = new Date('2026-12-25T15:00:00');
const spec = (query) => specOf({ ...emptyQuery, ...query }, { now });

test('typed words, sentences and filters are told apart', () => {
  assert.deepEqual(readText('tax "my car" -draft').words, ['tax', 'my car']);
  assert.deepEqual(readText('tax -draft').not, ['draft']);
  assert.deepEqual(readText('boat lake OR sea OR "a river" AND may').words, [
    'boat',
    ['lake', 'sea', 'a river'],
    'may',
  ]);
  assert.deepEqual(readText('OR lake OR').words, ['OR', 'lake']);
  assert.deepEqual(readText('lake or sea').words, ['lake', 'or', 'sea']);
  assert.deepEqual(readText('lake OR -sea').not, ['sea']);
  assert.equal(readText('kind:images beach').kind, 'picture');
  assert.deepEqual(readText('ext:.PDF').ends, ['pdf']);
  assert.deepEqual(readText('size:>10mb').sizes, [10e6]);
  assert.deepEqual(readText('size:1mb-5mb').sizes, [1e6, 5e6]);
  assert.equal(readText('date:today').date, 'today');
  // A word with a colon that means nothing here stays a word.
  assert.deepEqual(readText('12:30 kind:sofa').words, ['12:30', 'kind:sofa']);
  assert.deepEqual(readText('"').words, []);
});

test('a query becomes plain data for the computer', () => {
  const wanted = spec({ text: 'tag:red bill', in: 'Documents', size: 'small', date: 'today' });
  assert.deepEqual([wanted.in, wanted.words, wanted.tags], ['Documents', ['bill'], ['red']]);
  assert.deepEqual([wanted.from, wanted.to], [0, 1e6]);
  assert.equal(wanted.since, new Date('2026-12-25T00:00:00').getTime());
  assert.equal(spec({ where: 'home', in: 'Documents', text: 'a' }).in, null);
  assert.ok(isBlank({ ...emptyQuery, text: '  ' }));
  assert.ok(!isBlank({ ...emptyQuery, kind: 'pdf' }));
});

test('letters are compared without case, accents and Arabic signs', () => {
  assert.equal(fold('Crème'), 'creme');
  assert.equal(fold('أحمد'), fold('احمد'));
  assert.equal(fold('مُحَمَّد'), fold('محمد'));
  assert.equal(fold('مدرسة'), fold('مدرسه'));
  assert.equal(fold('مستشفى'), fold('مستشفي'));
});

test('the best names come first', () => {
  const rank = (name) => rankOf(name, ['plan']);
  assert.deepEqual(
    ['Plan.txt', 'Planet.txt', 'My plan.txt', 'Airplane.txt', 'Notes.txt'].map(rank),
    [0, 1, 2, 3, 4],
  );
  assert.equal(rankOf('a+b (1).txt', ['(1)']) < 4, true);
  assert.equal(rankOf('Sea.jpg', [['lake', 'sea']]), 0);
  assert.equal(rankOf('Hill.jpg', [['lake', 'sea']]), 4);
});

test('samples are filtered as the computer does it', () => {
  const item = {
    name: 'Bill.pdf',
    kind: 'file',
    bytes: 5000,
    tags: ['blue', 'red'],
    modified: now,
  };
  const about = { family: 'pdf', text: 'Rent for October' };
  const ok = (query) => fits(item, spec(query), about);
  assert.ok(ok({ text: 'october' }));
  assert.ok(!ok({ text: 'october', by: 'name' }));
  assert.ok(!ok({ text: 'bill -rent' }));
  assert.ok(ok({ text: 'ext:pdf', date: 'today', size: 'small', kind: 'pdf', tag: 'red' }));
  assert.ok(ok({ text: 'tag:red tag:blue' }) && !ok({ text: 'tag:red', tag: 'green' }));
  assert.ok(!ok({ text: 'bill', kind: 'picture' }));
  assert.ok(!ok({ text: 'bill', date: 'before' }));
});

test('a day is a day when the clocks change, and every word can be typed', () => {
  const before = process.env.TZ;
  process.env.TZ = 'Africa/Cairo';
  const [today, yesterday] = [new Date(2026, 3, 25, 12), new Date(2026, 3, 24)];
  const found = specOf({ ...emptyQuery, text: 'date:yesterday' }, { now: today });
  assert.equal(found.since, yesterday.getTime(), 'this day had 23 hours');
  if (before === undefined) delete process.env.TZ;
  else process.env.TZ = before;
  for (const word of ['constructor', '__proto__']) {
    assert.deepEqual(spec({ text: `date:${word}` }).words, [`date:${word}`]);
    assert.equal(spec({ text: `kind:${word}` }).kind, '');
    assert.equal(answerTo(`time in ${word}`), null);
  }
});
