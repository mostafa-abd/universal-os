/** Voice Recorder: a folder that cannot be read is not called empty. */
import { answers } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const { voice } = await import('../shell/src/apps/voice.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
const shown = async (message) => {
  answers['files.list'] = () => {
    throw new Error(message);
  };
  runAction('voice:open', '');
  await rest();
  return voice.render();
};

test('a folder that cannot be read is told from one without recordings', async () => {
  setAppRenderer(() => voice.render());
  voice.init();
  const { body } = await shown('The disk cannot be read. It is damaged, or it was disconnected');
  assert.ok(body.includes('It is damaged, or it was disconnected'));
  assert.ok(!body.includes('No Recordings Yet'));
  const empty = await shown('This item no longer exists');
  assert.ok(empty.body.includes('No Recordings Yet'));
});
