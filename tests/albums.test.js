import assert from 'node:assert/strict';
import test from 'node:test';
import {
  choose,
  foldersOf,
  renamed,
  withAlbum,
  withoutAlbum,
  withoutPhotos,
  withPhotos,
} from '../shell/src/data/albums.js';
import { news } from '../shell/src/apps/photo-import.js';

test('albums are lists of pictures with a name', () => {
  let albums = withAlbum([], ' Summer ', ['a.jpg', 'a.jpg']);
  assert.deepEqual(albums, [{ id: 1, name: 'Summer', paths: ['a.jpg'] }]);
  albums = withAlbum(albums, 'Winter');
  assert.equal(albums[1].id, 2);
  albums = withPhotos(albums, '2', ['b.jpg', 'c.jpg']);
  albums = withPhotos(albums, 2, ['c.jpg', 'a.jpg']);
  assert.deepEqual(albums[1].paths, ['b.jpg', 'c.jpg', 'a.jpg']);
  assert.deepEqual(withoutPhotos(albums, 2, ['c.jpg'])[1].paths, ['b.jpg', 'a.jpg']);
  assert.equal(renamed(albums, 1, 'Sea')[0].name, 'Sea');
  assert.deepEqual(albums[0].paths, ['a.jpg']);
});

test('an album is deleted although it changed since it was chosen', () => {
  const albums = withAlbum(withAlbum([], 'Sea'), 'Hills');
  const changed = withPhotos(albums, 1, ['a.jpg']);
  assert.deepEqual(
    withoutAlbum(changed, '1').map(({ name }) => name),
    ['Hills'],
  );
});

test('folders with pictures show up with their number', () => {
  const photos = [
    'Pictures/a.jpg',
    'Pictures/Trip/b.jpg',
    'Pictures/Trip/Day/c.jpg',
    'Pictures/Art/d.png',
  ];
  assert.deepEqual(foldersOf(photos.map((path) => ({ path }))), [
    ['Art', 1],
    ['Trip', 2],
  ]);
});

test('clicks choose one picture, more, or everything between two', () => {
  const list = ['a', 'b', 'c', 'd'];
  const one = choose(list, new Set(), 'b');
  assert.deepEqual([...one], ['b']);
  assert.deepEqual([...choose(list, one, 'b')], []);
  assert.deepEqual([...choose(list, one, 'd', { isRange: true, last: 'b' })], ['b', 'c', 'd']);
  assert.deepEqual([...choose(list, one, 'a', { isRange: true, last: 'b' })].sort(), ['a', 'b']);
  // Without a click before, there is no range.
  assert.deepEqual([...choose(list, new Set(), 'c', { isRange: true })], ['c']);
});

test('only pictures that are not here yet count as new on a card', () => {
  const modified = Date.UTC(2026, 11, 1, 10, 0, 1);
  const hour = 3_600_000;
  const card = [
    { path: '/disk:1/DCIM/100/IMG_1.jpg', bytes: 10, modified },
    { path: '/disk:1/DCIM/100/IMG_2.jpg', bytes: 20, modified },
    { path: '/disk:1/DCIM/100/IMG_3.raw', bytes: 30, modified },
    { path: '/disk:1/DCIM/100/IMG_4.jpg', bytes: 40, modified },
  ];
  const here = [
    { path: 'Pictures/Imported 2026-12-01/IMG_1.jpg', bytes: 10, modified },
    // The same name with another size is another picture: cameras begin again with 1.
    { path: 'Pictures/IMG_2.jpg', bytes: 21, modified },
    // So is one of another time, because all raw pictures of a camera can have the same size.
    { path: 'Pictures/IMG_3.raw', bytes: 30, modified: modified - 400 * 24 * hour },
    // It came in before the summer time began.
    { path: 'Pictures/IMG_4.jpg', bytes: 40, modified: modified - hour + 1000 },
  ];
  assert.deepEqual(news(card, here), [card[1], card[2]]);
});
