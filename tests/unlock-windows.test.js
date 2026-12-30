/** Windows of apps are in front again when the screen is unlocked. */
import { answers, calls } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const listeners = [];
globalThis.host.on = (event, listener) => listeners.push([event, listener]);
const say = (event, news) => listeners.forEach(([name, tell]) => name === event && tell(news));
let locked = false;
for (const name of ['front', 'back', 'list', 'desktop'])
  answers[`windows.${name}`] = () => {
    // As the bridge does behind a locked screen, see owner.rs.
    if (locked && name === 'back') throw new Error('The screen is locked');
    return name === 'list' ? [] : null;
  };
const { initRealWindows } = await import('../shell/src/shell/real-windows.js');
initRealWindows();
const rest = () => new Promise((resolve) => setTimeout(resolve, 200));
const lock = (now) => {
  locked = now;
  say('locked', now);
  return rest();
};
const terminal = { id: 7, app: 'foot', title: 'Terminal', active: true, minimized: false };
const asked = () => calls.filter(([name]) => name === 'windows.back').map(([, ids]) => ids);

beforeEach(async () => {
  await lock(false);
  say('windows', []);
  await rest();
  calls.length = 0;
});

test('an app that was in front is in front again after unlocking', async () => {
  say('windows', [terminal]);
  await rest();
  calls.length = 0;
  await lock(true);
  assert.deepEqual(asked(), []);
  await lock(false);
  assert.deepEqual(asked(), [[7]]);
});

test('without windows of apps the desktop stays in front', async () => {
  await lock(true);
  await lock(false);
  assert.deepEqual(asked(), []);
});
