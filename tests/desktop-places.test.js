import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  carryOver,
  cellFor,
  cells,
  cleanUp,
  dropAround,
  layOut,
  shift,
  sorts,
} from '../shell/src/data/desktop-places.js';

const cell = { width: 100, height: 100 };
const area = { left: 0, top: 30, right: 500, bottom: 330 };

test('new icons come from the top right, one below the other', () => {
  const places = layOut(['a', 'b', 'c', 'd'], {}, area, cell);
  assert.deepEqual(places, { a: [400, 30], b: [400, 130], c: [400, 230], d: [300, 30] });
  assert.equal(cells(area, cell).length, 15);
  assert.deepEqual(cellFor(62), { width: 100, height: 112 });
});

test('an icon stays where it was put, and new ones go around it', () => {
  const places = layOut(['a', 'b', 'c'], { b: [390, 40] }, area, cell);
  assert.deepEqual(places, { a: [400, 130], b: [390, 40], c: [400, 230] });
});

test('a disk that comes back lies on no file that took its place', () => {
  const known = { disk: [400, 30], file: [400, 30], stick: [400, 130] };
  const places = layOut(['disk', 'stick', 'file'], known, area, cell, ['disk', 'stick']);
  assert.deepEqual(places, { file: [400, 30], stick: [400, 130], disk: [400, 230] });
});

test('an icon outside of the screen comes back into view', () => {
  const places = layOut(['a', 'b'], { a: [4000, -50], b: [-10, 900] }, area, cell);
  assert.deepEqual(places, { a: [400, 30], b: [0, 230] });
});

test('a full desktop still shows every icon', () => {
  const keys = Array.from({ length: 40 }, (_, i) => `file ${i}`);
  const places = layOut(keys, {}, area, cell);
  assert.equal(Object.keys(places).length, 40);
  for (const [x, y] of Object.values(places)) {
    assert.ok(x >= area.left && x <= area.right - cell.width);
    assert.ok(y >= area.top && y <= area.bottom - cell.height);
  }
});

test('several icons move together, freely or to the grid', () => {
  const places = { a: [400, 30], b: [400, 130], c: [300, 30] };
  const free = shift(['a', 'b'], places, [-203, 7], area, cell, false);
  assert.deepEqual(free, { a: [197, 37], b: [197, 137], c: [300, 30] });
  const snapped = shift(['a', 'b'], places, [-203, 7], area, cell, true);
  assert.deepEqual(snapped, { a: [200, 30], b: [200, 130], c: [300, 30] });
  // On the cell of another icon there is no room, so it goes beside it.
  const beside = shift(['a'], places, [-98, 3], area, cell, true);
  assert.notDeepEqual(beside.a, places.c);
});

test('what is dropped lies where the pointer was, and more of it around that', () => {
  const places = dropAround(['x', 'y'], { a: [400, 30] }, [110, 120], area, cell, false);
  assert.deepEqual(places.x, [110, 120]);
  assert.notDeepEqual(places.y, places.x);
  assert.deepEqual(places.a, [400, 30]);
});

test('Clean Up puts every icon on a cell of its own', () => {
  const messy = { a: [397, 36], b: [391, 50], c: [12, 140] };
  const clean = cleanUp(messy, area, cell);
  assert.deepEqual(clean.a, [400, 30]);
  assert.deepEqual(clean.c, [0, 130]);
  assert.notDeepEqual(clean.b, clean.a);
  assert.deepEqual(cleanUp(clean, area, cell), clean);
});

test('on another screen icons keep their distance to the nearer side', () => {
  const places = carryOver({ left: [10, 50], right: [400, 50] }, [500, 330], [1000, 700]);
  assert.deepEqual(places, { left: [10, 50], right: [900, 50] });
});

test('files are sorted by name, kind, date and size', () => {
  const files = [
    { name: 'b10.txt', kind: 'text', modified: 1, bytes: 5 },
    { name: 'B9.txt', kind: 'text', modified: 3, bytes: 9 },
    { name: 'a.pdf', kind: 'file', modified: 2 },
  ];
  const by = (sort) =>
    files
      .toSorted(sorts[sort](({ kind }) => kind))
      .map(({ name }) => name)
      .join(' ');
  assert.equal(by('name'), 'a.pdf B9.txt b10.txt');
  assert.equal(by('kind'), 'a.pdf B9.txt b10.txt');
  assert.equal(by('date'), 'B9.txt a.pdf b10.txt');
  assert.equal(by('size'), 'B9.txt b10.txt a.pdf');
});
