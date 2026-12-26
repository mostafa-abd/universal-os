import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  forgetHistory,
  goBack,
  nextRedo,
  nextUndo,
  remember,
} from '../shell/src/data/file-undo.js';
import {
  copyItem,
  createFolder,
  findItem,
  finishBatch,
  folders,
  makeAlias,
  moveItem,
  newBatch,
  refOf,
  renameItem,
  reverse,
  giveTag,
  trashItem,
} from '../shell/src/data/folders.js';

const namesIn = (place) => folders[place].items.map(({ name }) => name);
const refAt = (place, name) =>
  refOf(
    place,
    folders[place].items.find((item) => item.name === name),
  );
/** Does something and remembers it, as the Files app does. */
async function act(name, work) {
  const batch = newBatch();
  const result = await work(batch);
  await finishBatch(batch);
  remember(name, batch.steps);
  return result;
}
const undo = () => goBack(false, (step) => reverse(step, newBatch()));
const redo = () => goBack(true, (step) => reverse(step, newBatch()));

beforeEach(forgetHistory);

test('a new name goes back and forth', async () => {
  const before = namesIn('documents');
  await act('Rename', (batch) => renameItem(refAt('documents', before[0]), 'Other.odt', batch));
  const after = namesIn('documents');
  assert.ok(after.includes('Other.odt'));
  assert.equal(nextUndo(), 'Rename');
  await undo();
  assert.deepEqual(namesIn('documents'), before);
  assert.deepEqual([nextUndo(), nextRedo()], [null, 'Rename']);
  await redo();
  assert.deepEqual(namesIn('documents'), after);
  await undo();
});

test('moving, copying and throwing away can be taken back', async () => {
  const [one] = folders.documents.items;
  const start = { documents: namesIn('documents').sort(), pictures: namesIn('pictures').sort() };
  const now = () => ({
    documents: namesIn('documents').sort(),
    pictures: namesIn('pictures').sort(),
  });
  await act('Move', (batch) => moveItem(refOf('documents', one), 'pictures', batch));
  assert.ok(namesIn('pictures').includes(one.name));
  await act('Copy', (batch) => copyItem(refAt('pictures', one.name), 'documents', batch));
  await act('Alias', (batch) => makeAlias(refAt('pictures', one.name), 'documents', batch));
  await act('Trash', (batch) => trashItem(refAt('pictures', one.name), batch));
  assert.deepEqual(namesIn('trash'), [one.name]);
  for (let i = 0; i < 4; i++) assert.equal((await undo()).problem, '');
  assert.deepEqual(now(), start);
  for (let i = 0; i < 4; i++) assert.equal((await redo()).problem, '');
  assert.ok(!namesIn('pictures').includes(one.name) && namesIn('trash').includes(one.name));
  for (let i = 0; i < 4; i++) await undo();
  assert.deepEqual(now(), start);
});

test('many items are one step, and a folder comes back with what is in it', async () => {
  const folder = await act('New Folder', (batch) => createFolder('documents', batch));
  const { target, name } = findItem(folder);
  const refs = folders.documents.items
    .filter((item) => item.kind !== 'folder')
    .map((item) => refOf('documents', item));
  await act('Move', async (batch) => {
    for (const ref of refs) await moveItem(ref, target, batch);
  });
  assert.equal(folders[target].items.length, refs.length);
  await act('Trash', (batch) => trashItem(refAt('documents', name), batch));
  await undo();
  assert.equal(folders[target].items.length, refs.length);
  await undo();
  assert.equal(folders[target].items.length, 0);
  await undo();
  assert.ok(!namesIn('documents').includes(name));
});

test('a tag comes back as it was', async () => {
  const ref = refOf('documents', folders.documents.items[0]);
  await act('Tags', (batch) => giveTag(ref, 'red', true, batch));
  await act('Tags', (batch) => giveTag(ref, 'blue', true, batch));
  await undo();
  assert.deepEqual(findItem(ref).tags, ['red']);
  await undo();
  assert.deepEqual(findItem(ref).tags ?? [], []);
});

test('one item that cannot go back does not hold the others', async () => {
  const [one, two, three] = ['One.txt', 'Two.txt', 'Three.txt'];
  const steps = [one, two, three].map((name) => ({
    ...{ kind: 'moved', from: `Desktop/${name}`, to: `Documents/New/${name}` },
  }));
  remember('Move of 4 Items', [{ kind: 'made', path: 'Documents/New' }, ...steps]);
  const back = [];
  const done = await goBack(false, async (step) => {
    if (step.to?.endsWith(two)) throw new Error('This item no longer exists');
    back.push(step.to ?? step.path);
    return step;
  });
  // The folder still has a file in it, so it stays.
  assert.deepEqual(back, [`Documents/New/${three}`, `Documents/New/${one}`]);
  assert.equal(done.problem, '“Two.txt”: This item no longer exists (and 1 more)');
  assert.equal(nextRedo(), 'Move of 4 Items');
});

test('what is gone is said, and a new change ends the way forward', async () => {
  const copy = await act('Copy', (batch) =>
    copyItem(refOf('documents', folders.documents.items[0]), 'pictures', batch),
  );
  const { name } = findItem(copy);
  folders.pictures.items = folders.pictures.items.filter((item) => item.name !== name);
  assert.match((await undo()).problem, /no longer exists/);
  assert.equal(nextUndo(), null);
  await act('New Folder', (batch) => createFolder('documents', batch));
  await undo();
  assert.equal(nextRedo(), 'New Folder');
  await act('New Folder', (batch) => createFolder('documents', batch));
  assert.equal(nextRedo(), null);
  assert.equal(await redo(), null);
});
