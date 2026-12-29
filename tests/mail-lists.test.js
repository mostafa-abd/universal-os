/** One list of the inboxes of all accounts. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL, firstOfAll, freshOfAll, nextOfAll } from '../shell/src/data/mail-lists.js';

const sources = ['a', 'b'].map((account) => ({ account, box: 'INBOX' }));
/** The letters of two servers: number and time. */
const servers = {
  a: [
    [9, 90],
    [8, 80],
    [7, 30],
    [6, 20],
  ],
  b: [
    [5, 85],
    [4, 70],
    [3, 60],
    [2, 50],
    [1, 10],
  ],
};
let broken = '';
answers['mail.list'] = ({ account, before = Infinity }) => {
  if (account === broken) throw new Error('No answer');
  const left = servers[account].filter(([uid]) => uid < before);
  return {
    items: left.slice(0, 2).map(([uid, time]) => ({ uid, time, id: `${account}${uid}` })),
    ...{ more: left.length > 2, count: servers[account].length, validity: 1 },
  };
};
const names = ({ items }) => items.map(({ id }) => id).join(' ');

test('nothing is shown before what may still come between', async () => {
  const first = await firstOfAll(ALL, sources, {});
  assert.equal(names(first), 'a9 b5 a8', 'b4 waits, because a has more');
  assert.deepEqual([first.count, first.more], [9, true]);
  const next = await nextOfAll(ALL, sources, {}, first.cursors);
  assert.equal(names(next), 'b4 b3 b2');
  const last = await nextOfAll(ALL, sources, {}, next.cursors);
  assert.equal(names(last), 'a7 a6 b1');
  assert.equal(last.more, false);
});

test('a new letter comes on top, and older ones stay', async () => {
  const first = await firstOfAll(ALL, sources, {});
  const next = await nextOfAll(ALL, sources, {}, first.cursors);
  const tab = { items: [...first.items, ...next.items], cursors: next.cursors };
  servers.b.unshift([6, 95]);
  const fresh = await freshOfAll(ALL, sources, {}, tab);
  assert.equal(names(fresh), 'b6 a9 b5 a8 b4 b3 b2');
  const last = await nextOfAll(ALL, sources, {}, fresh.cursors);
  assert.equal(names(last), 'a7 a6 b1');
  servers.b.shift();
});

test('one account without an answer does not empty the list', async () => {
  broken = 'b';
  assert.equal(names(await firstOfAll(ALL, sources, {})), 'a9 a8');
  broken = '';
  const first = await firstOfAll(ALL, sources, {});
  assert.equal(new Set(first.items.map(({ uid }) => uid)).size, 3, 'each has a number of its own');
  assert.deepEqual(first.items[1].real, { account: 'b', box: 'INBOX', validity: 1, uid: 5 });
});
