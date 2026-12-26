/** The small picture of a file that changes here and in another program. */
import { answers } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { askThumb } = await import('../shell/src/data/thumbs.js');
const { fileChanged } = await import('../shell/src/data/home-files.js');

test('a small picture is made again after every change, also after one in another program', async () => {
  let made = 0;
  answers['files.thumb'] = () => `data:${++made}`;
  const boat = { path: 'Pictures/Boat.png', name: 'Boat.png', kind: 'picture', bytes: 9e6 };
  const at = (modified) => askThumb({ ...boat, modified });
  assert.equal(await at(1000), 'data:1');
  assert.equal(await at(1000), 'data:1');
  // Turning it leaves the date as it is.
  fileChanged(boat.path);
  assert.equal(await at(1000), 'data:2');
  // Somebody paints on it in another program, or puts an older picture in its place.
  assert.equal(await at(Date.now() + 1000), 'data:3');
  assert.equal(await at(500), 'data:4');
});
