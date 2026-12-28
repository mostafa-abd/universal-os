/** The start from the medium leads straight to the installation. */
import { answers } from './pretend-home.js';
import { found, node } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

found['#layer > .dialog'] = node({ isConnected: true });
let going = { state: 'none' };
answers['install.watch'] = () => going;
const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { setup, welcome } = await import('../shell/src/apps/setup.js');
const { initArchiveDialogs } = await import('../shell/src/apps/archive-dialogs.js');
const { isKeptFromDesktop } = await import('../shell/src/shell/alone.js');

// The page remembers whether the installation has the whole screen.
const names = new Set();
globalThis.document.body.classList = {
  contains: (name) => names.has(name),
  toggle: (name, isOn) => (isOn ? names.add(name) : names.delete(name)),
  add: (name) => names.add(name),
  remove: (name) => names.delete(name),
};
const isAlone = () => names.has('installing');

const done = [];
registerActions({
  'window:open': (id) => done.push(`open ${id}`),
  'window:close': (id) => done.push(`close ${id}`),
  'power:restart': () => done.push('restart'),
});
const disk = {
  ...{ id: 'one', size: 5e11, model: 'Disk', name: 'sda', removable: false, problem: null },
  ...{ contents: ['Windows'], beside: { problem: 'No' }, replace: { problem: null, back: false } },
};
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
const page = () => setup.render().page;
initArchiveDialogs();
setup.init();
// Before anything is drawn, so that the desktop is never seen.
const wasAloneAtOnce = isAlone();
await pause();
const first = [...done];
const start = () => {
  done.length = 0;
  return welcome();
};

test('the installation opens by itself on the whole screen, and can be left to try the system', () => {
  assert.deepEqual([wasAloneAtOnce, first, page()], [true, ['open setup'], 'language']);
  const { sidebar, footer } = setup.render();
  assert.match(sidebar, /setup:cancel[^>]*>.*Try Without Installing</s);
  assert.match(sidebar, /power:ask-off/);
  assert.doesNotMatch(footer, /setup:cancel/);

  runAction('setup:cancel');
  assert.deepEqual([done.at(-1), page(), prefs.wasWelcomed], ['close setup', 'language', true]);
  assert.equal(isAlone(), false);
});

test('it does not open again by itself, and the icon shows a plain window', async () => {
  await start();
  assert.deepEqual([done, page(), isAlone()], [[], 'language', false]);
  const { sidebar, footer } = setup.render();
  assert.match(footer, /setup:cancel[^>]*>Cancel</);
  assert.equal(sidebar, '');
});

test('the desktop comes only after a question, and the keys of the desktop wait for it', async () => {
  setPref('wasWelcomed', false);
  await start();
  runAction('setup:next');
  assert.deepEqual([done, page(), isAlone()], [['open setup'], 'keyboard', true]);
  assert.deepEqual(['search', 'close', 'louder'].map(isKeptFromDesktop), [true, true, false]);

  runAction('setup:cancel');
  runAction('archives:answer', '');
  await pause();
  assert.deepEqual([page(), isAlone(), prefs.wasWelcomed], ['keyboard', true, false]);

  runAction('setup:cancel');
  runAction('archives:answer', 'try');
  await pause();
  assert.deepEqual([page(), isAlone(), prefs.wasWelcomed], ['language', false, true]);
  assert.equal(isKeptFromDesktop('search'), false);
});

test('a step that is over can be opened again, and a later one cannot', async () => {
  setPref('wasWelcomed', false);
  await start();
  runAction('setup:next');
  runAction('setup:next');
  const isOff = (step) =>
    new RegExp(`data-value="${step}" disabled`).test(setup.render().sidebar.replace(/ +/g, ' '));
  assert.deepEqual(['language', 'keyboard', 'access', 'disk'].map(isOff), [
    false,
    false,
    true,
    true,
  ]);
  runAction('setup:step', 'language');
  assert.equal(page(), 'language');
});

test('whoever left the medium in after installing is told so, and does not install again by mistake', async () => {
  runAction('setup:cancel');
  setPref('wasWelcomed', false);
  let disks = [{ ...disk, installed: 'ar' }];
  answers['install.disks'] = () => disks;
  await start();
  await pause();
  assert.deepEqual([page(), prefs.language], ['already', 'ar'], 'in the language of that system');
  assert.match(setup.render().footer, /setup:next[^>]*>Restart</);
  // No app is open that could lose something, so the computer restarts without a question.
  runAction('setup:next');
  assert.equal(done.at(-1), 'restart');
  runAction('setup:step', 'language');
  assert.equal(page(), 'language');

  runAction('setup:cancel');
  setPref('wasWelcomed', false);
  disks = [disk];
  await start();
  await pause();
  assert.equal(page(), 'language');
});

test('an installation that ended is shown, and offers no way around its end', async () => {
  going = { state: 'done', updates: '' };
  await start();
  assert.deepEqual([done.includes('open setup'), page()], [true, 'done']);
  assert.doesNotMatch(setup.render().sidebar, /setup:cancel/);
});
