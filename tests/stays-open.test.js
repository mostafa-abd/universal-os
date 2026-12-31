/** An app that was told to quit and is still open says so, and can be ended from there. */
import { answers, calls } from './pretend-home.js';
import { drawn } from './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

globalThis.removeEventListener = () => {};
const listeners = [];
globalThis.host.on = (event, listener) => listeners.push([event, listener]);
const say = (event, news) => listeners.forEach(([name, tell]) => name === event && tell(news));
for (const name of ['front', 'back', 'list', 'desktop', 'act', 'renew', 'pictures'])
  answers[`windows.${name}`] = () => (name === 'list' ? [] : null);

const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { initStaysOpen } = await import('../shell/src/shell/stays-open.js');
const { initNotifications } = await import('../shell/src/shell/notifications.js');
const { closeRealWindow, initRealWindows } = await import('../shell/src/shell/real-windows.js');
const { closeApp } = await import('../shell/src/shell/windows.js');
const asked = [];
registerActions({ 'force-quit:ask': (id) => asked.push(id) });
initNotifications();
initRealWindows();
initStaysOpen(60);
const rest = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const brave = { id: 1, app: 'brave-browser', title: 'Brave', active: true, minimized: false };
const other = { ...brave, id: 2, active: false };
const notes = () => drawn.filter((html) => html.includes('is still open'));
const closed = () =>
  calls.filter(([name, , what]) => name === 'windows.act' && what === 'close').map(([, id]) => id);
const press = (what) => {
  const id = /data-notification="(\d+)"/.exec(notes().at(-1))[1];
  runAction('notification:use', JSON.stringify([Number(id), what]));
};

beforeEach(async () => {
  say('windows', []);
  await rest(80);
  drawn.length = calls.length = asked.length = 0;
});

test('an app that does not quit says so, and Force Quit asks about it', async () => {
  say('windows', [brave, other]);
  closeApp('browser');
  await rest(150);
  assert.deepEqual(closed().sort(), [1, 2]);
  assert.match(notes().at(-1), /Brave is still open/);
  press('force');
  assert.deepEqual(asked, ['browser']);
});

test('nobody is asked about an app that quit in the meantime', async () => {
  say('windows', [brave]);
  closeApp('browser');
  await rest(150);
  say('windows', []);
  press('force');
  assert.deepEqual(asked, []);
});

test('an app that quits says nothing', async () => {
  say('windows', [brave]);
  closeApp('browser');
  say('windows', []);
  await rest(150);
  assert.deepEqual(notes(), []);
});

test('a question about unsaved work in a window of its own is enough', async () => {
  say('windows', [brave]);
  closeApp('browser');
  say('windows', [
    { ...brave, active: false },
    { ...other, title: 'Save?', active: true },
  ]);
  await rest(150);
  assert.deepEqual(notes(), []);
});

test('one window of several closes, and the others do not count', async () => {
  say('windows', [brave, other]);
  closeRealWindow(2);
  say('windows', [brave]);
  await rest(150);
  assert.deepEqual(closed(), [2]);
  assert.deepEqual(notes(), []);
});
