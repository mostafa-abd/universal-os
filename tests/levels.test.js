/** What the keys for the sound do. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { volumeAfter } from '../shell/src/data/levels.js';

test('the keys go in steps and stop at both ends', () => {
  assert.equal(volumeAfter('louder', 40, 40), 46);
  assert.equal(volumeAfter('louder', 98, 98), 100);
  assert.equal(volumeAfter('quieter', 40, 40), 34);
  assert.equal(volumeAfter('quieter', 3, 3), 0);
});

test('the key that turns the sound off brings it back', () => {
  assert.equal(volumeAfter('mute', 40, 40), 0);
  assert.equal(volumeAfter('mute', 0, 40), 40);
  assert.equal(volumeAfter('louder', 0, 40), 46);
  assert.ok(volumeAfter('mute', 0, 0) > 0, 'also when nobody knows how loud it was');
});
