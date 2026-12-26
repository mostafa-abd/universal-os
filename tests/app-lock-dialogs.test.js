/** The dialogs that give an app a password. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heard, node } from './pretend-page.js';

const { runAction } = await import('../shell/src/core/actions.js');
const { prefs } = await import('../shell/src/core/prefs.js');
const { initAppLock } = await import('../shell/src/shell/app-lock.js');
prefs.notices = false;
const lists = { set: false, again: 'close', apps: [] };
Object.assign(answers, {
  'applock.list': () => lists,
  'vault.key': () => 'AAAA-BBBB-CCCC',
  'applock.start': () => null,
});
initAppLock();

const rest = () => new Promise((done) => setTimeout(done, 20));
/** Fills in a dialog and sends it. Returns what it says then. */
async function send(name, app, values, checked) {
  const text = node();
  const form = node({
    dataset: { form: name, app },
    elements: { encrypt: { checked } },
    querySelector: (selector) =>
      selector === 'p'
        ? text
        : selector.slice(1) in values
          ? { value: values[selector.slice(1)] }
          : node(),
  });
  heard.submit.forEach((listener) => listener({ target: form }));
  await rest();
  return text.textContent;
}

test('an app that was still running is locked with the second try', async () => {
  const password = 'four long words';
  runAction('app-lock:add', 'notes');
  const both = { 'vault-new': password, 'vault-again': password };
  await send('app-lock-first', 'notes', both, true);
  let isRunning = true;
  answers['applock.add'] = () => {
    if (isRunning) throw new Error('First quit the app');
  };
  const key = { 'last-group': 'CCCC' };
  assert.equal(await send('app-lock-key', 'notes', key), 'First quit the app');
  isRunning = false;
  await send('app-lock-key', 'notes', key);
  const asked = (name) => calls.filter(([one]) => one === name);
  // The password is set once, as it is never replaced.
  assert.equal(asked('applock.start').length, 1);
  assert.deepEqual(asked('applock.add').at(-1), [
    'applock.add',
    'notes',
    { password, encrypt: true },
  ]);
  assert.equal(asked('applock.add').length, 2);
});
