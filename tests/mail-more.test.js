import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchOf, searchText } from '../shell/src/data/mail-search.js';
import { inThreads, mayHaveThread } from '../shell/src/data/mail-threads.js';
import {
  blockRule,
  doneBy,
  getsAnswer,
  laterTimes,
  signed,
  toldNow,
} from '../shell/src/data/mail-rules.js';

test('a search has parts, and words that only look like parts stay words', () => {
  const now = new Date(2026, 11, 29, 9);
  assert.equal(searchOf('the plan', now), null);
  assert.equal(searchOf('time 10:30 http://x.org', now), null);
  assert.deepEqual(searchOf('from:mona subject:"the plan" hello', now), {
    ...{ from: ['mona'], subject: ['the plan'], text: ['hello'] },
  });
  assert.deepEqual(searchOf('has:attachment is:unread is:starred larger:5M', now), {
    ...{ files: true, unread: true, flagged: true, larger: 5 * 1024 * 1024 },
  });
  assert.deepEqual(searchOf('after:2026/12/1 before:2026-12-20', now), {
    ...{ since: '2026-12-01', before: '2026-12-20' },
  });
  assert.deepEqual(searchOf('older_than:1d', now), { before: '2026-12-28' });
  assert.equal(searchOf('after:2026/02/30', now), null, 'there is no such day');
  assert.deepEqual(searchOf('from:منى فاتورة', now), { from: ['منى'], text: ['فاتورة'] });
});

test('the panel writes what a person could have typed', () => {
  const fields = { from: 'Mona Ali', subject: 'plan', since: '2026-12-01', files: true };
  const text = searchText({ ...fields, text: 'hello' });
  assert.equal(text, 'from:"Mona Ali" subject:plan after:2026/12/01 has:attachment hello');
  assert.deepEqual(searchOf(text), {
    ...{ from: ['Mona Ali'], subject: ['plan'], since: '2026-12-01', files: true },
    text: ['hello'],
  });
  assert.equal(searchText({}), '');
});

test('answers stand together with the letter that began', () => {
  const rows = [
    { uid: 5, id: 'c', references: ['a', 'b'], read: false, flagged: false, files: false },
    { uid: 4, id: 'x', references: [], read: true, flagged: false, files: false },
    { uid: 3, id: 'a', references: [], read: true, flagged: true, files: true },
    { uid: 2, id: '', references: [], read: true },
    { uid: 1, id: '', references: [], read: true },
  ];
  const [first, ...others] = inThreads(rows);
  assert.deepEqual([first.uid, first.all.map(({ uid }) => uid)], [5, [5, 3]]);
  assert.deepEqual([first.read, first.flagged, first.files], [false, true, true]);
  assert.deepEqual(
    others.map(({ uid, all }) => [uid, all.length]),
    [
      [4, 1],
      [2, 1],
      [1, 1],
    ],
    'letters without a name are never mixed',
  );
  assert.equal(mayHaveThread(rows[1], rows), false);
  assert.equal(mayHaveThread(rows[2], rows), true);
});

const letter = {
  from: { name: 'Mona', address: 'Mona@Example.org' },
  to: [{ name: '', address: 'me@example.com' }],
  subject: 'Your invoice',
  preview: 'Dear customer',
  time: 1_000_000,
};

test('filters say what happens with a letter', () => {
  const rule = (parts, then, more) => ({ id: 'r', parts, then, ...more });
  const from = { field: 'from', way: 'has', value: 'example.org' };
  const other = { field: 'subject', way: 'has', value: 'party' };
  assert.equal(doneBy([rule([from, other], { read: true })], letter, 'me'), null);
  assert.deepEqual(doneBy([rule([from, other], { read: true }, { any: true })], letter, 'me'), {
    read: true,
  });
  assert.equal(doneBy([rule([from], { read: true }, { account: 'you' })], letter, 'me'), null);
  assert.equal(doneBy([rule([from], { read: true }, { off: true })], letter, 'me'), null);
  assert.equal(
    doneBy([rule([{ ...from, value: ' ' }], { move: { to: 'trash' } })], letter, 'me'),
    null,
    'an empty filter is about nothing, and not about everything',
  );
  const not = { field: 'subject', way: 'hasNot', value: 'party' };
  const list = [
    rule([not], { label: 'Bills', move: { into: 'Bills' } }),
    rule([from], { flag: true, label: 'Bills', move: { to: 'trash' } }),
  ];
  assert.deepEqual(doneBy(list, letter, 'me'), {
    ...{ label: ['Bills'], move: { into: 'Bills' }, flag: true },
  });
  assert.deepEqual(doneBy([blockRule('mona@example.org')], letter, 'me'), {
    move: { to: 'junk' },
  });
  assert.equal(doneBy([blockRule('ona@example.org')], letter, 'me'), null);
});

test('an automatic answer goes to people, and only once in a while', () => {
  const own = ['me@example.com'];
  const away = { on: true, text: 'I am away.', begun: 500_000 };
  const now = 1_100_000;
  assert.ok(getsAnswer(away, letter, own, now));
  const without = (more) => getsAnswer(away, { ...letter, ...more }, own, now);
  assert.ok(!without({ automatic: true }));
  assert.ok(!without({ from: { address: 'no-reply@shop.example' } }));
  assert.ok(!without({ from: { address: 'ME@example.com' } }), 'never to oneself');
  assert.ok(!without({ to: [{ address: 'list@example.org' }] }));
  assert.ok(!without({ time: 400_000 }), 'older than the answer');
  assert.ok(!getsAnswer({ ...away, on: false }, letter, own, now));
  assert.ok(!getsAnswer({ ...away, until: now }, letter, own, now));
  const told = toldNow({ 'old@example.org': 1 }, 'mona@example.org', 5 * 86_400_000);
  assert.deepEqual(told, { 'mona@example.org': 5 * 86_400_000 });
  assert.ok(!getsAnswer({ ...away, told }, letter, own, 5 * 86_400_000 + 1));
  assert.ok(getsAnswer({ ...away, told }, letter, own, 9 * 86_400_000));
});

test('the signature stands between the answer and the letter that is answered', () => {
  assert.equal(signed('', 'Noor'), '\n\n-- \nNoor');
  assert.equal(signed('\n\nOn Monday…\n> Hi', 'Noor'), '\n\n-- \nNoor\n\nOn Monday…\n> Hi');
  assert.equal(signed('Hi\n\n-- \nNoor', 'Support', 'Noor'), 'Hi\n\n-- \nSupport');
  assert.equal(signed('Hi\n\n-- \nNoor', '', 'Noor'), 'Hi');
  assert.equal(signed('Hi\n\n-- \nNoor', '$& $1', 'Noor'), 'Hi\n\n-- \n$& $1');
  assert.equal(signed('Hi', ' '), 'Hi');
});

test('the times for later lie ahead', () => {
  for (let hour = 0; hour < 24 * 8; hour += 1) {
    const now = new Date(2026, 11, 26, hour, 59);
    const times = laterTimes(now);
    assert.ok(times.every(({ time }) => time > now.getTime()));
    assert.ok(times.length >= 2);
  }
});
