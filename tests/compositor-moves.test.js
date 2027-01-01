/**
 * When the compositor moves the windows of apps itself, the page tells it where the icons of the
 * dock are, and does not come over the apps with a picture of them. See system/motion/motion.c.
 */
import { answers, calls } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

globalThis.Image = class {
  style = {};
  decode = async () => {};
};
// What the script that starts the page adds to its address.
globalThis.location = { ...globalThis.location, search: '?motion=compositor' };
const listeners = [];
globalThis.host.on = (event, listener) => listeners.push([event, listener]);
const say = (event, news) => listeners.forEach(([name, tell]) => name === event && tell(news));
for (const name of ['front', 'back', 'list', 'desktop', 'act', 'renew', 'pictures', 'spots'])
  answers[`windows.${name}`] = () => (name === 'list' ? [] : null);
answers['screen.picture'] = () => '/run/screen-1.png';
const { compositorMoves } = await import('../shell/src/core/system.js');
const { setPref } = await import('../shell/src/core/prefs.js');
const { frontApp, initRealWindows, minimizeRealApp, showRealWindow } =
  await import('../shell/src/shell/real-windows.js');
initRealWindows();
const rest = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const app = (more) => ({ id: 1, app: 'foot', title: 'Terminal', minimized: false, ...more });
const browser = (more) => app({ id: 2, app: 'brave-browser', maximized: true, ...more });
const asked = (name) => calls.filter(([request]) => request === name).map(([, ...rest]) => rest);
// Every element of the pretend page is 100 wide and high, in a page of 1200 by 800.
const spot = [0, 0, 0.0833, 0.125];

beforeEach(async () => {
  setPref('reduceMotion', false);
  say('windows', []);
  await rest(700);
  calls.length = 0;
});

test('the compositor hears where the icons of the open apps are, and only what is new', async () => {
  assert.ok(compositorMoves);
  say('windows', [browser(), app({ active: true })]);
  await rest(700);
  assert.deepEqual(asked('windows.spots'), [[true, { 'brave-browser': spot, foot: spot }]]);
  calls.length = 0;
  say('windows', [browser(), app({ active: true, title: 'Another title' })]);
  await rest(700);
  assert.deepEqual(asked('windows.spots'), []);
});

test('with less motion it hears that nothing may move', async () => {
  say('windows', [app({ active: true })]);
  await rest(100);
  calls.length = 0;
  setPref('reduceMotion', true);
  await rest();
  assert.deepEqual(asked('windows.spots'), [[false, { foot: spot }]]);
});

test('the page does not come over the apps to put one away or to bring it back', async () => {
  say('windows', [browser(), app({ active: true })]);
  await rest(700);
  assert.equal(frontApp(), 'terminal');
  calls.length = 0;
  minimizeRealApp('terminal');
  await rest(900);
  assert.deepEqual(asked('windows.act'), [[1, 'minimize']]);
  // It would come to the front with a picture of the window, and go back when that is in the dock.
  assert.deepEqual([...asked('windows.front'), ...asked('windows.back')], []);
  say('windows', [browser({ active: true }), app({ minimized: true })]);
  await rest(700);
  calls.length = 0;
  showRealWindow(1);
  await rest(900);
  assert.deepEqual(asked('windows.act'), [[1, 'show']]);
  assert.deepEqual([...asked('windows.front'), ...asked('windows.back')], []);
});
