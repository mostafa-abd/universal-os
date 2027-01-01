/** A package for Debian: opening it installs it, and what has no window is removed in the Store. */
import { answers, calls } from './pretend-home.js';
import { drawn, node } from './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { initNotifications } = await import('../shell/src/shell/notifications.js');
const { initPackages, packageForm, packageRows } = await import('../shell/src/apps/packages.js');
const { hasInside, isArchive } = await import('../shell/src/data/archives.js');

const wanted = [];
registerActions({ install: (id) => wanted.push(id) });
initNotifications();
initPackages();

const path = 'Downloads/notes_1.2_amd64.deb';
const file = {
  ...{ package: 'notes', version: '1.2', about: 'Writes notes', maker: 'Someone', size: 9 },
  ...{ here: null, from: 'example.org', since: 1, sum: 'a'.repeat(64) },
};
const look = (more = {}) => (answers['packages.look'] = () => ({ ...file, ...more }));
const shown = () => drawn.join('\n');
const asked = (name) => calls.filter(([call]) => call === name).map(([, ...args]) => args);
/** The dialog with the password, as far as the code looks at it. */
const form = (password) => {
  const [button, input] = [node({ textContent: 'Install' }), node({ value: password })];
  const text = node();
  const parts = { '.primary': button, input };
  return node({ text, querySelector: (selector) => parts[selector] ?? text });
};

beforeEach(() => {
  drawn.length = calls.length = wanted.length = 0;
  for (const name of ['apps.list', 'wine.list', 'android.list', 'other.list'])
    answers[name] = () => [];
  answers['packages.begin'] = () => null;
  answers['packages.finish'] = () => [{ id: 'entry-notes', name: 'Notes' }];
  look();
});

test('a package is an installer and no archive, but its content can be seen', () => {
  assert.ok(!isArchive('a.deb') && hasInside('a.deb'));
  assert.ok(isArchive('a.rpm'));
});

test('opening one asks for the password, and then its app is there', async () => {
  await runAction('packages:open', path);
  assert.deepEqual(asked('packages.look'), [[path]]);
  assert.match(shown(), /Install notes\?/);
  for (const part of [/example\.org/, /Someone/, /not been verified/, /all your files/, /password/])
    assert.match(shown(), part);
  assert.deepEqual(asked('packages.begin'), []);

  await packageForm.submit(form('secret'));
  assert.deepEqual(asked('packages.begin'), [[path, file.sum, 'secret']]);
  assert.deepEqual(asked('packages.finish'), [['notes']]);
  assert.match(shown(), /Installing notes/);
  assert.match(shown(), /Installed\. You can find it in Apps\./);
});

test('a wrong password installs nothing, and it can be entered again', async () => {
  await runAction('packages:open', path);
  answers['packages.begin'] = () => Promise.reject(new Error('The password is not correct'));
  await packageForm.submit(form('wrong'));
  assert.deepEqual(asked('packages.finish'), []);
  answers['packages.begin'] = () => null;
  await packageForm.submit(form('right'));
  assert.deepEqual(asked('packages.finish'), [['notes']]);
});

test('an installer that fails says why, and the next one can begin', async () => {
  answers['packages.finish'] = () => Promise.reject(new Error('It requires parts'));
  await runAction('packages:open', path);
  await packageForm.submit(form('secret'));
  assert.match(shown(), /notes was not installed/);
  assert.match(shown(), /It requires parts/);
  drawn.length = 0;
  await runAction('packages:open', path);
  assert.match(shown(), /Install notes\?/);
});

test('a newer file takes the place of the older one', async () => {
  look({ here: '1.1' });
  await runAction('packages:open', path);
  assert.match(shown(), /Replace notes\?/);
  assert.match(shown(), /Version 1\.1 is installed, and the file has version 1\.2\./);
});

test('what only works from the Store comes from there', async () => {
  look({ package: 'steam-launcher', store: { app: 'com.valvesoftware.Steam', name: 'Steam' } });
  await runAction('packages:open', path);
  assert.match(shown(), /Get Steam from the Store\?/);
  const id = /data-action="packages:store" data-value="([^"]+)"/.exec(shown())?.[1];
  assert.equal(id, 'steam');
  await runAction('packages:store', id);
  assert.deepEqual(wanted, ['steam']);
  assert.deepEqual(asked('packages.begin'), []);
});

test('a program of a known developer comes from their server', async () => {
  look({ known: { id: 'chrome', name: 'Google Chrome' } });
  answers['packages.known'] = () => null;
  await runAction('packages:open', path);
  assert.match(shown(), /Install Google Chrome\?/);
  await runAction('packages:known', 'chrome Google Chrome');
  assert.deepEqual(asked('packages.known'), [['chrome']]);
  assert.deepEqual(asked('packages.begin'), []);
});

test('a package that does not fit says why', async () => {
  look({ sum: undefined, problem: 'It was made for computers with another processor (arm64)' });
  await runAction('packages:open', path);
  assert.match(shown(), /notes cannot be installed/);
  assert.match(shown(), /arm64/);
});

test('a package without a window is in the Store, and can be removed there', async () => {
  answers['packages.finish'] = () => [];
  await runAction('packages:open', path);
  await packageForm.submit(form('secret'));
  assert.match(shown(), /The Store lists it under Installed/);

  const [row] = packageRows([{ package: 'notes', version: '1.2', size: 5_000_000 }]);
  assert.match(row, /notes/);
  assert.match(row, /Installed from a file · 1\.2 · 5\.0 MB/);
  assert.match(row, /packages:remove-ask/);
  assert.deepEqual(packageRows(), []);
  answers['packages.remove'] = () => null;
  await runAction('packages:remove', 'notes');
  assert.deepEqual(asked('packages.remove'), [['notes']]);
  assert.match(shown(), /notes was removed/);
});
