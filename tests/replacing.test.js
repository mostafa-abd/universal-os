/** "Replace" in the dialog for saving, when the new file cannot be written. */
import { at } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('an older file comes back when the new one cannot be written', async () => {
  const { replacing } = await import('../shell/src/data/text-files.js');
  const old = at('Documents').items['Plan.odt'];
  const target = { path: 'Documents/Plan.odt', replaces: true };
  await assert.rejects(
    replacing(target, () => {
      throw new Error('The disk is full');
    }),
    /full/,
  );
  assert.equal(at('Documents').items['Plan.odt'], old);
});
