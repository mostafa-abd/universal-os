/** Windows of the shell that lie under an app stay there when another one is opened or closed. */
import { answers, calls } from './pretend-home.js';
import * as pages from './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const { node } = pages;
globalThis.Image = class {
  style = {};
  decode = async () => {};
};
const listeners = [];
globalThis.host.on = (event, listener) => listeners.push([event, listener]);
const say = (event, news) => listeners.forEach(([name, tell]) => name === event && tell(news));
for (const name of ['front', 'back', 'list', 'desktop', 'act', 'renew', 'pictures'])
  answers[`windows.${name}`] = () => (name === 'list' ? [] : null);
answers['screen.picture'] = () => '/run/screen-1.png';
const { appsAreSeen, frontApp, initRealWindows } =
  await import('../shell/src/shell/real-windows.js');
const { closeWindow, focusWindow, getActive, windows } =
  await import('../shell/src/shell/windows.js');
const { currentSpace } = await import('../shell/src/shell/spaces.js');
initRealWindows();
const rest = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const app = (more) => ({ id: 1, app: 'foot', title: 'Terminal', minimized: false, ...more });
const orders = () => calls.filter(([name]) => name === 'windows.back').map(([, ids]) => ids);
let order = 0;

function openOwn(id) {
  windows.set(id, { element: node({ style: {} }), space: currentSpace(), order: ++order });
  focusWindow(id);
}

beforeEach(async () => {
  for (const id of [...windows.keys()]) windows.delete(id);
  focusWindow(null);
  say('windows', []);
  await rest(200);
  calls.length = 0;
});

test('closing the window in front brings the app back, and not the window under it', async () => {
  openOwn('files');
  say('windows', [app({ active: true, maximized: true })]);
  await rest(300);
  assert.equal(frontApp(), 'terminal');
  // The page comes to the front for this one. Files lay under the app, and stays there.
  openOwn('calculator');
  await rest(600);
  assert.equal(frontApp(), null);
  assert.ok(appsAreSeen());
  calls.length = 0;
  closeWindow('calculator');
  await rest(400);
  assert.equal(getActive(), null, 'Files did not come in front of the app');
  assert.deepEqual(orders(), [[1]]);
  assert.equal(frontApp(), 'terminal');
});

test('a window that no app lies over is next when the one in front closes', async () => {
  say('windows', [app({ active: true })]);
  await rest(100);
  openOwn('files');
  await rest(600);
  openOwn('calculator');
  await rest(100);
  calls.length = 0;
  closeWindow('calculator');
  await rest(400);
  assert.equal(getActive(), 'files');
  assert.deepEqual(orders(), []);
  assert.equal(frontApp(), null);
});
