/** The dock that hides comes at the lower edge, stays near the pointer and leaves without a flicker. */
import './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const classes = new Set();
const heard = {};
let panels = [];
Object.assign(globalThis.document, {
  body: {
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    matches: () => classes.has('dock-hides'),
  },
  addEventListener: (event, listener) => (heard[event] = listener),
  documentElement: { addEventListener: (event, listener) => (heard[event] = listener) },
  querySelector: () => ({
    offsetHeight: 80,
    getBoundingClientRect: () => ({ left: 200, right: 1000 }),
  }),
  querySelectorAll: () => panels,
});
globalThis.innerHeight = 800;
const { dropDock, EDGE, initHiddenDock } = await import('../shell/src/shell/hidden-dock.js');
initHiddenDock();
const outside = { closest: () => null };
const move = (clientX, clientY, more) =>
  heard.pointermove({ clientX, clientY, buttons: 0, target: outside, ...more });
const isShown = () => classes.has('dock-peek') && !classes.has('dock-leaves');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

beforeEach(() => {
  dropDock();
  classes.clear();
  classes.add('dock-hides');
  panels = [];
});

test('the last lines of the screen call it at once, and nothing above them does', () => {
  move(600, 800 - EDGE - 1);
  assert.equal(isShown(), false);
  move(600, 800 - EDGE);
  assert.equal(isShown(), true);
});

test('a dock that does not hide is left alone', () => {
  classes.delete('dock-hides');
  move(600, 799);
  assert.equal(classes.size, 0);
});

test('it stays while the pointer is anywhere near it', async () => {
  move(600, 799);
  for (const y of [790, 770, 730, 700, 795]) move(600, y);
  await pause(700);
  assert.equal(isShown(), true);
});

test('a pointer that comes back soon never left', async () => {
  move(600, 799);
  move(600, 400);
  await pause(120);
  move(600, 760);
  await pause(700);
  assert.equal(isShown(), true);
});

test('it slides away before an app may lie over it again', async () => {
  move(600, 799);
  move(600, 400);
  await pause(400);
  assert.equal(isShown(), false);
  assert.equal(classes.has('dock-peek'), true);
  await pause(350);
  assert.deepEqual([...classes], ['dock-hides']);
});

test('it also leaves when the pointer goes away beside it', async () => {
  move(600, 799);
  move(60, 760);
  await pause(700);
  assert.equal(isShown(), false);
});

test('an open menu of the dock keeps it, and the next move asks again', async () => {
  move(600, 799);
  panels = [{ hidden: false }];
  move(600, 400);
  await pause(700);
  assert.equal(isShown(), true);
  panels = [];
  move(600, 390);
  await pause(700);
  assert.equal(isShown(), false);
});

test('a window that is moved down to the edge does not call it, and a file does', () => {
  move(600, 799, { buttons: 1, target: { closest: (selector) => selector === '#windows' } });
  assert.equal(isShown(), false);
  move(600, 799, { buttons: 1 });
  assert.equal(isShown(), true);
});
