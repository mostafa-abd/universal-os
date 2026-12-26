/** Saving energy by itself when the battery gets low, and who has the last word about it. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  ...{ querySelector: () => node(), querySelectorAll: () => [] },
});
class Watcher {
  observe() {}
}
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
};
let mode = 'balanced';
let battery = { charge: 30, state: 'Discharging' };
Object.assign(answers, {
  status: () => ({ battery }),
  'computer.state': () => ({ energy: { can: true, mode } }),
  'computer.ask': (_, wish) => void (mode = wish.mode),
});

const { initBatteryWatch } = await import('../shell/src/shell/battery-watch.js');
const { setPref } = await import('../shell/src/core/prefs.js');
const { refreshStatus } = await import('../shell/src/core/system.js');
initBatteryWatch();
const now = async (charge, state = 'Discharging') => {
  battery = { charge, state };
  await refreshStatus();
  await new Promise((resolve) => setTimeout(resolve, 5));
  return mode;
};

test('it saves energy when the battery is low, and not any more with the plug', async () => {
  assert.equal(await now(21), 'balanced');
  assert.equal(await now(20), 'saver');
  assert.equal(await now(30, 'Charging'), 'balanced');
});

test('a mode that somebody chose with a low battery stays', async () => {
  assert.equal(await now(18), 'saver');
  // What the menu in System Settings does.
  setPref('saverBefore', null);
  mode = 'fast';
  assert.equal(await now(17), 'fast');
  assert.equal(await now(40, 'Charging'), 'fast');
  assert.equal(await now(16), 'saver');
});
