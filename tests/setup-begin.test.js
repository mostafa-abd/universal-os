/** The start from the medium leads straight to the installation. */
import { answers } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

let going = { state: 'none' };
answers['install.watch'] = () => going;
const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { setup, welcome } = await import('../shell/src/apps/setup.js');

const done = [];
registerActions({
  'window:open': (id) => done.push(`open ${id}`),
  'window:close': (id) => done.push(`close ${id}`),
});
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
const page = () => setup.render().page;
setup.init();
await pause();
const first = [...done];
const start = () => {
  done.length = 0;
  return welcome();
};

test('the installation opens by itself, and can be left to try the system', async () => {
  assert.deepEqual([first, page()], [['open setup'], 'language']);
  assert.match(setup.render().footer, /setup:cancel[^>]*>Try Without Installing<.*setup:next/s);

  runAction('setup:cancel');
  assert.deepEqual([done.at(-1), page(), prefs.wasWelcomed], ['close setup', 'language', true]);
});

test('it does not open again by itself, and the icon shows a plain window', async () => {
  await start();
  assert.deepEqual([done, page()], [[], 'language']);
  assert.match(setup.render().footer, /setup:cancel[^>]*>Cancel</);
});

test('whoever goes on is not asked either', async () => {
  setPref('wasWelcomed', false);
  await start();
  runAction('setup:next');
  assert.deepEqual([done, page() === 'language', prefs.wasWelcomed], [['open setup'], false, true]);
  assert.match(setup.render().footer, />Cancel</);
  runAction('setup:cancel');
});

test('an installation that ended is not hidden', async () => {
  setPref('wasWelcomed', false);
  going = { state: 'done', updates: '' };
  await start();
  assert.deepEqual([done.includes('open setup'), page()], [false, 'done']);
});
