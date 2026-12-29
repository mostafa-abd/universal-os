/** A system that says UTC was never told where it is. Windows knows it, or somebody has to say it. */
process.env.TZ = 'UTC';
import { answers } from './pretend-home.js';
import { found, node } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const typed = [];
globalThis.document.addEventListener = (event, listener) =>
  event === 'input' && typed.push(listener);
const windows = (removable, zone, country) => ({
  ...{ id: `${removable}`, size: 5e11, model: 'Disk', name: 'sda', removable, problem: null },
  ...{ contents: ['Windows'], beside: { problem: 'No' }, replace: { problem: null, back: false } },
  region: { zone, country },
});
let disks = [];
answers['install.watch'] = () => ({ state: 'none' });
answers['install.disks'] = () => disks;
found['#layer > .dialog'] = node();
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { registerActions } = await import('../shell/src/core/actions.js');
const { setup, welcome } = await import('../shell/src/apps/setup.js');
registerActions({ 'window:open': () => {}, 'window:close': () => {} });
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
setup.init();
await pause();
const go = () => /<button[^>]*setup:next[^>]*>/.exec(setup.render().footer)[0];
const type = (key, value) =>
  typed.forEach((listener) =>
    listener({ target: { dataset: { setup: key }, value, closest: () => null } }),
  );
const chosen = (key) =>
  /value="([^"]*)" selected/.exec(setup.render().body.split(`data-setup="${key}"`)[1])[1];

test('nobody goes on with a clock that is set to nowhere', () => {
  assert.match(go(), /disabled/);
  assert.match(setup.render().footer, /Choose your region to continue/);
  assert.deepEqual([chosen('region'), chosen('zone')], ['', '']);
});

test('a country with several time zones asks for one, and one with a single zone does not', () => {
  type('region', 'US');
  assert.match(setup.render().footer, /Choose your time zone to continue/);
  type('zone', 'America/Chicago');
  assert.doesNotMatch(go(), /disabled/);
  type('region', 'EG');
  assert.deepEqual([chosen('zone'), /disabled/.test(go())], ['Africa/Cairo', false]);
});

test('Windows is asked first, and what somebody chose stays', async () => {
  setPref('region', null);
  type('zone', '');
  disks = [windows(true, 'Tokyo Standard Time', 'JP'), windows(false, 'Egypt Standard Time', 'EG')];
  setPref('wasWelcomed', false);
  await welcome();
  await pause();
  assert.deepEqual([prefs.region, chosen('zone')], ['EG', 'Africa/Cairo']);

  type('region', 'DE');
  await welcome();
  await pause();
  assert.equal(prefs.region, 'DE');
});
