/** Which apps get the whole screen while they fill it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isBrowser, takesAll } from '../shell/src/data/browsers.js';

test('browsers are known by their names, wherever they come from', () => {
  for (const id of [
    'browser',
    'linux-com.microsoft.Edge',
    'entry-google-chrome',
    'org.mozilla.firefox',
  ])
    assert.ok(isBrowser(id), id);
  for (const id of ['files', 'web-edge-news', 'linux-org.gimp.GIMP', 'entry-claude'])
    assert.ok(!isBrowser(id), id);
});

test('browsers take the whole screen until somebody turns it off, and others when they are chosen', () => {
  assert.ok(takesAll('browser', [], []));
  assert.ok(!takesAll('browser', [], ['browser']));
  assert.ok(!takesAll('entry-claude', [], []));
  assert.ok(takesAll('entry-claude', ['entry-claude'], []));
});
