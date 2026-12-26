/** "Keep Only the First" in Settings > Storage, when the files changed after they were compared. */
import { answers, at, root, trash } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './pretend-page.js';

const { runAction } = await import('../shell/src/core/actions.js');
const { initStoragePane } = await import('../shell/src/apps/storage-pane.js');
initStoragePane();
const file = (name) => ({ path: `Documents/${name}`, name, size: 60, time: 1 });
Object.assign(answers, {
  'storage.look': () => ({ disk: 100, room: 50, parts: {}, big: [] }),
  'storage.twins': () => [{ size: 60, files: ['a.bin', 'b.bin', 'c.bin'].map(file) }],
  'files.same': (one, other) => {
    if (!at(one) || !at(other)) throw new Error('This item no longer exists');
    return at(one).text === at(other).text;
  },
});

const { items } = root.items.Documents;
const put = (texts) => {
  trash.clear();
  for (const [name, text] of Object.entries(texts)) items[name] = { bytes: 60, text };
};

test('only what is still the same goes to the Trash', async () => {
  put({ 'a.bin': 'film', 'b.bin': 'film', 'c.bin': 'film' });
  await runAction('storage:twins');
  items['c.bin'].text = 'the film with a new end';
  await runAction('storage:keep-one', '0');
  assert.ok(items['a.bin'] && !items['b.bin'] && items['c.bin']);
});

test('nothing goes when the first one is gone or another one by now', async () => {
  for (const change of [() => delete items['a.bin'], () => (items['a.bin'].text = 'new')]) {
    put({ 'a.bin': 'film', 'b.bin': 'film', 'c.bin': 'film' });
    await runAction('storage:twins');
    change();
    await runAction('storage:keep-one', '0');
    assert.equal(trash.size, 0);
  }
});

test('very large files count as the same with their size and time', async () => {
  answers['files.same'] = () => null;
  put({ 'a.bin': 'film', 'b.bin': 'film', 'c.bin': 'film' });
  await runAction('storage:twins');
  items['b.bin'].bytes = 61;
  answers['files.list'] = () =>
    Object.entries(items).map(([name, { bytes }]) => ({ name, bytes, modified: 1500 }));
  await runAction('storage:keep-one', '0');
  assert.ok(items['b.bin'] && !items['c.bin']);
});
