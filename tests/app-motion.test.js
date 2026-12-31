/** Windows of real apps that are put away, and the ways of their pictures out of the dock and back. */
import { answers, calls } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

globalThis.removeEventListener ??= () => {};
const listeners = [];
globalThis.host.on = (event, listener) => listeners.push([event, listener]);
const say = (event, news) => listeners.forEach(([name, tell]) => name === event && tell(news));
for (const name of ['front', 'back', 'list', 'desktop', 'act', 'renew', 'pictures'])
  answers[`windows.${name}`] = () => (name === 'list' ? [] : null);
const { allRealWindows, frontApp, initRealWindows, minimizeRealApp, minimizeRealWindows } =
  await import('../shell/src/shell/real-windows.js');
const { goalOf } = await import('../shell/src/shell/real-motion.js');
const { openWindow } = await import('../shell/src/shell/windows.js');
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { pressAt, restsOnPress } = await import('../shell/src/shell/pressed.js');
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
  const place = [0.25, 0.125, 0.5, 0.25];
  assert.deepEqual(goalOf({}, picture, area, screen, place), {
    ...{ x: 250, y: 100, width: 500, height: 200 },
  });
  assert.deepEqual(goalOf({ maximized: true }, picture, area, screen, place), area);
});

const margins = () => calls.filter(([name]) => name === 'session.margins').map(([, ...all]) => all);
const brave = (more) => win(20, { app: 'brave-browser', title: 'New Tab', ...more });

test('a browser that filled the screen gets the room before it opens again', async () => {
  say('windows', [brave({ maximized: true })]);
  await rest(2050);
  assert.deepEqual(prefs.filled, ['browser']);
  say('windows', []);
  const [usual] = margins().slice(-1);
  assert.notDeepEqual(usual, [0, 1], 'the bar and the dock are back');
  calls.length = 0;
  openWindow('browser');
  assert.deepEqual(calls[0], ['session.margins', 0, 1], 'before anything is started');
  say('windows', [brave({ maximized: true })]);
  assert.deepEqual(margins().at(-1), [0, 1]);

  say('windows', []);
  openWindow('browser');
  say('windows', [brave()]);
  await rest(700);
  assert.deepEqual(margins().at(-1), usual, 'it came small this time');
});

test('one that did not fill the screen last time finds the bar and the dock', async () => {
  setPref('filled', []);
  openWindow('browser');
  await rest();
  assert.deepEqual(margins(), []);
});

test('nothing opens for a pointer that rests on the icon that it pressed', () => {
  pressAt({ clientX: 100, clientY: 700 });
  assert.equal(restsOnPress({ clientX: 102, clientY: 701 }), true);
  assert.equal(restsOnPress({ clientX: 110, clientY: 700 }), false);
  assert.equal(restsOnPress({ clientX: 100, clientY: 700 }), false, 'it went away and came back');
});
