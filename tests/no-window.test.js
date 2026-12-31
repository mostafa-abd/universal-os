/** An app that still runs but has no window any more can be quit and opened again. */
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
answers['apps.launch'] = answers['apps.end'] = () => null;

const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { initNoWindow } = await import('../shell/src/shell/no-window.js');
const { initNotifications } = await import('../shell/src/shell/notifications.js');
const { initRealWindows } = await import('../shell/src/shell/real-windows.js');
const { openWindow } = await import('../shell/src/shell/windows.js');
const opened = [];
registerActions({ 'dock:open': (id) => opened.push(id) });
initNotifications();
initRealWindows();
initNoWindow(60);
const rest = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const brave = { id: 1, app: 'brave-browser', title: 'Brave', active: true, minimized: false };

/** Brave started this many milliseconds before now. */
let age = 60_000;
answers['processes.list'] = () => ({
  at: 100_000,
  processes: [{ group: 'browser', start: (100_000 - age) / 10 }],
});
const offers = () => drawn.filter((html) => html.includes('runs without a window'));

beforeEach(async () => {
  say('windows', []);
  await rest(20);
  drawn.length = calls.length = opened.length = 0;
  age = 60_000;
});

test('an app that runs but shows no window is quit and opened again', async () => {
  openWindow('browser');
  await rest(150);
  const card = offers().at(-1);
  assert.match(card, /Brave runs without a window/);
  assert.match(card, /Brave and all web apps will quit together/);
  const id = /data-notification="(\d+)"/.exec(card)[1];
  runAction('notification:use', JSON.stringify([Number(id), 'again']));
  await rest(20);
  assert.deepEqual(
    calls.filter(([name]) => name === 'apps.end').map(([, app]) => app),
    ['browser'],
  );
  assert.deepEqual(opened, ['browser']);
});

test('one that got its window is left alone, also when that is closed again soon', async () => {
  openWindow('browser');
  await rest(20);
  say('windows', [brave]);
  await rest(10);
  say('windows', []);
  await rest(150);
  assert.deepEqual(offers(), []);
});

test('one that only takes long to start is left alone', async () => {
  age = 30;
  openWindow('browser');
  await rest(150);
  assert.ok(calls.some(([name]) => name === 'processes.list'));
  assert.deepEqual(offers(), []);
});

test('nobody is asked about apps that tell it themselves', async () => {
  answers['wine.launch'] = () => null;
  openWindow('win-npp');
  await rest(150);
  assert.ok(!calls.some(([name]) => name === 'processes.list'));
});
