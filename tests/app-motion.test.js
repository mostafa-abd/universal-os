/** Windows of real apps that are put away, and the ways of their pictures out of the dock and back. */
import { answers, calls } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const listeners = [];
globalThis.host.on = (event, listener) => listeners.push([event, listener]);
const say = (event, news) => listeners.forEach(([name, tell]) => name === event && tell(news));
for (const name of ['front', 'back', 'list', 'desktop', 'act', 'renew', 'pictures'])
  answers[`windows.${name}`] = () => (name === 'list' ? [] : null);
const { allRealWindows, frontApp, initRealWindows, minimizeRealApp, minimizeRealWindows } =
  await import('../shell/src/shell/real-windows.js');
const { goalOf } = await import('../shell/src/shell/real-motion.js');
initRealWindows();
const rest = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const win = (id, more) => ({
  ...{ id, app: 'foot', title: 'Terminal', active: true, minimized: false },
  ...more,
});
const minimized = () => calls.filter(([, , what]) => what === 'minimize').map(([, id]) => id);

beforeEach(async () => {
  say('windows', []);
  await rest(450);
  calls.length = 0;
});

test('a press on the desktop puts all apps away in one step', async () => {
  say('windows', [win(1, { active: false }), win(2)]);
  assert.equal(frontApp(), 'terminal');
  assert.deepEqual(minimizeRealWindows({ atOnce: true }), [1, 2]);
  assert.equal(frontApp(), null);
  await rest();
  assert.deepEqual(minimized(), [1, 2]);
});

test('older news does not bring a window back that was just put away', () => {
  say('windows', [win(3)]);
  minimizeRealWindows({ atOnce: true });
  say('windows', [win(3)]);
  assert.equal(frontApp(), null);
  assert.equal(allRealWindows()[0].minimized, true);
});

test('only the app in front is put away by its icon', async () => {
  say('windows', [win(4)]);
  assert.equal(minimizeRealApp('files'), false);
  assert.equal(minimizeRealApp('terminal'), true);
  await rest(300);
  assert.deepEqual(minimized(), [4]);
});

test('a picture ends where the window is, or near the middle when nobody knows', () => {
  const area = { x: 0, y: 30, width: 1000, height: 700 };
  const screen = { width: 1000, height: 800 };
  const picture = { width: 400, height: 200 };
  assert.deepEqual(goalOf({ maximized: true }, picture, area, screen), area);
  assert.deepEqual(goalOf({ full: true }, picture, area, screen), { x: 0, y: 0, ...screen });
  assert.deepEqual(goalOf({}, picture, area, screen), { x: 200, y: 230, width: 600, height: 300 });
});
