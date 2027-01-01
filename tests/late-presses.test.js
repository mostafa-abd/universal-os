/** What is pressed or answered when the thing that it was about is gone. */
import { answers } from './pretend-home.js';
import { heard } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.host.on = () => {};
const { runAction } = await import('../shell/src/core/actions.js');
const { prefs } = await import('../shell/src/core/prefs.js');
const { notes } = await import('../shell/src/apps/notes.js');
const { initSoundCheck, soundCheckPane } = await import('../shell/src/apps/sound-check.js');
const { samples } = await import('../shell/src/data/sound-check.js');
const rest = (time = 20) => new Promise((done) => setTimeout(done, time));

test('the menu of a note that is gone does nothing', () => {
  prefs.notes = [{ id: 1, text: 'Milk' }];
  notes.init();
  for (const action of ['notes:pin', 'notes:copy']) runAction(action, '2');
  assert.deepEqual(prefs.notes, [{ id: 1, text: 'Milk' }]);
  runAction('notes:pin', '1');
  assert.equal(prefs.notes[0].pinned, true);
});

test('a volume can be undone, also when the sound check begins again before the sound answers', async () => {
  initSoundCheck(() => true);
  let answer;
  Object.assign(answers, {
    'sound-check.look': () => ({
      ...samples(),
      answers: true,
      input: { volume: 70, muted: false },
    }),
    'sound.apps': () => [],
    'sound-check.level': () => new Promise((done) => (answer = done)),
  });
  runAction('sound-check:kind', 'voice');
  await rest();
  const field = { dataset: { soundCheck: 'input' }, type: 'range', value: '90' };
  heard.change.forEach((listener) => listener({ target: field }));
  await rest();
  runAction('sound-check:start');
  answer();
  await rest();
  assert.match(soundCheckPane(), /The volume of the microphone was changed/);
});
