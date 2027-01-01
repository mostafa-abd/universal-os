import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prefs } from '../shell/src/core/prefs.js';
import { idOfWindow } from '../shell/src/data/window-owner.js';

test('windows of the browser and the Terminal belong to their apps', () => {
  assert.equal(idOfWindow({ app: 'brave-browser' }), 'browser');
  assert.equal(idOfWindow({ app: 'foot' }), 'terminal');
});

test('a window of a web app belongs to it, in whatever profile it opened', () => {
  prefs.installed = ['wa'];
  for (const app of [
    'brave-web.whatsapp.com__-app-web-whatsapp',
    'brave-web.whatsapp.com__-Default',
  ])
    assert.equal(idOfWindow({ app }), 'wa', app);
  assert.notEqual(idOfWindow({ app: 'brave-example.com__-Default' }), 'wa');
});

test('an unknown window still gets a name of its own', () => {
  const one = idOfWindow({ app: 'org.example.One' });
  assert.ok(one);
  assert.notEqual(one, idOfWindow({ app: 'org.example.Two' }));
});

test('a window of an unknown Windows program is known as one', () => {
  assert.equal(idOfWindow({ app: 'Setup.exe' }), 'wine-window');
  // Many installers unpack themselves and go on under such a name.
  for (const app of ['msiexec.exe', 'setup.tmp', 'GLB1A2B.tmp', '_INS5576._MP'])
    assert.equal(idOfWindow({ app }), 'wine-window', app);
  for (const app of ['org.example.Template', 'tmp', 'exe'])
    assert.notEqual(idOfWindow({ app }), 'wine-window', app);
});

test('a program of another maker is known by each name of its windows', async () => {
  const { fromComputer } = await import('../shell/src/data/live-apps.js');
  const app = fromComputer({
    entry: 'entry-microsoft-edge',
    name: 'Microsoft Edge',
    about: '',
    icon: null,
    windows: ['microsoft-edge', 'com.microsoft.Edge'],
  });
  assert.equal(app.id, 'entry-microsoft-edge');
  prefs.liveApps = { [app.id]: app };
  prefs.installed = [app.id];
  assert.equal(idOfWindow({ app: 'Microsoft-edge' }), app.id);
  assert.equal(idOfWindow({ app: 'com.microsoft.edge' }), app.id);
  assert.equal(idOfWindow({ app: 'something' }), 'something');
});
