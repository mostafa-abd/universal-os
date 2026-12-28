/** Music: a playlist that is exported says which of its songs are not in the file. */
import { answers, calls, root } from './pretend-home.js';
import { drawn, found, heard, node } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const { runAction } = await import('../shell/src/core/actions.js');
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { initFileDialog } = await import('../shell/src/apps/file-dialog.js');
const { music } = await import('../shell/src/apps/music.js');
initFileDialog();
music.init();
// The layer and the dialog in it are the same elements each time.
found['#layer'] = node();
found['#layer > .dialog'] = found['.file-dialog'] = node();
root.items.Music = { items: {}, bytes: 0 };

const entry = (name) => ({ path: `Music/${name}.mp3`, size: 5, name, artist: 'Fairuz' });
const press = () =>
  heard.submit.forEach((listener) =>
    listener({ target: node({ dataset: { form: 'file-dialog' } }), preventDefault() {} }),
  );
async function save(names) {
  setPref('playlists', [{ id: 1, name: 'Mornings', songs: names.map(entry) }]);
  drawn.length = calls.length = 0;
  runAction('music:export', '1');
  await rest();
  press();
  await rest();
  return calls.find(([name]) => name === 'text.create')?.[3];
}

test('songs that are gone are left out, and that is told', async () => {
  answers['songs.all'] = () => [
    { path: 'Music/One.mp3', size: 5, time: 1, tags: { title: 'One' } },
    { path: 'Music/Two.mp3', size: 5, time: 1, tags: { title: 'Two' } },
  ];
  answers['songs.routes'] = (_, paths) => paths.map((path) => path.split('/')[1]);
  answers['text.create'] = (_, name) => ({ name, mark: 1 });
  answers['files.list'] = () => [];
  const text = await save(['One', 'Gone', 'Two']);
  assert.ok(text.includes('One.mp3') && text.includes('Two.mp3') && !text.includes('Gone'));
  assert.ok(drawn.join().includes('The playlist was saved'));
  assert.ok(drawn.join().includes('One entry was left out'));
  assert.ok((await save(['One'])) && !drawn.join().includes('left out'));
});

test('a playlist without any song that is there makes no file', async () => {
  assert.equal(await save(['Gone', 'Lost']), undefined);
  assert.ok(drawn.join().includes('No song of this playlist was found'));
});

test('a folder that could not be read is not said to have no songs', async () => {
  const { takers } = await import('../shell/src/apps/file-drag.js');
  setPref('playlists', [{ id: 1, name: 'Mornings', songs: [] }]);
  answers['files.collect'] = () => {
    throw new Error('The disk cannot be read');
  };
  drawn.length = 0;
  takers.at(-1).take({ place: 'list 1', at: 0 }, [{ kind: 'folder', path: 'Documents' }]);
  await rest();
  const text = drawn.join(' ');
  assert.ok(text.includes('The disk cannot be read') && !text.includes('There are no songs in it'));
});

test('a playlist that is gone while its menu is open is not renamed, and nothing is asked', async () => {
  setPref('playlists', []);
  drawn.length = 0;
  await runAction('music:rename', '1');
  assert.deepEqual(prefs.playlists, []);
  assert.ok(!drawn.some((text) => String(text).includes('Rename Playlist')));
});
