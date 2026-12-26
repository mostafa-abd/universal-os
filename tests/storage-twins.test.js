/** Settings > Storage: of files that are there twice, one always stays. */
import { answers, at, trash } from './pretend-home.js';
import { drawn } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { runAction } = await import('../shell/src/core/actions.js');
const { initStoragePane, storagePane } = await import('../shell/src/apps/storage-pane.js');
initStoragePane();
const rest = () => new Promise((resolve) => setTimeout(resolve, 20));

const file = (path) => ({ path, name: path.split('/').at(-1), size: 10, time: 0, kind: 'picture' });
const folder = (path) => Object.keys(at(path).items);
Object.assign(answers, {
  'storage.look': () => ({ disk: 9e10, room: 8e10, parts: {}, big: [] }),
  'storage.twins': () => [
    { size: 10, files: ['Documents/IMG_1.jpg', 'Documents/IMG_2.jpg'].map(file) },
  ],
});

test('the other one stays when the first one is gone since the search', async () => {
  runAction('storage:twins');
  await rest();
  const { items } = at('Documents');
  const first = items['IMG_1.jpg'];
  delete items['IMG_1.jpg'];
  runAction('storage:keep-one', '0');
  await rest();
  assert.ok(folder('Documents').includes('IMG_2.jpg'));
  assert.ok(drawn.join().includes('changed or deleted after the search'));
  // One that was changed since then is not the same any more.
  items['IMG_1.jpg'] = { ...first, bytes: 11 };
  runAction('storage:keep-one', '0');
  await rest();
  assert.equal(trash.size, 0);
  items['IMG_1.jpg'] = first;
  runAction('storage:keep-one', '0');
  await rest();
  assert.deepEqual([folder('Documents').includes('IMG_1.jpg'), trash.size], [true, 1]);
  assert.ok(storagePane().includes('There are no duplicates'));
});
