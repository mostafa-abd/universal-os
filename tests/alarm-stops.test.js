/** An alarm that rings while somebody turns it off in Clock. */
import { answers, calls } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

let sounds = 0;
/** A sound that nobody hears. */
const part = () =>
  new Proxy(() => part(), {
    get: (own, key) => (key === 'value' || key === 'currentTime' ? 0 : part()),
    set: () => true,
  });
globalThis.AudioContext = class {
  constructor() {
    sounds += 1;
  }
  currentTime = 0;
  createGain = part;
  createOscillator = part;
  async close() {
    sounds -= 1;
  }
};
// The card is not drawn: this is about the sound.
globalThis.document.fonts = { load: () => new Promise(() => {}) };
Object.assign(answers, {
  'clock.next': () => ({ wakes: true }),
  'clock.ring': () => null,
});
const { prefs } = await import('../shell/src/core/prefs.js');
const { dropAlarm, startAlarms, turnAlarm } = await import('../shell/src/shell/alarm-service.js');

const days = [0, 1, 2, 3, 4, 5, 6];
const due = (id) => ({ id, time: '07:00', days, on: true, next: Date.now() - 500, sound: 'dawn' });
const isTold = () => calls.findLast(([name]) => name === 'clock.ring')[1];
after(() => prefs.alarms.forEach(({ id }) => dropAlarm(id)));

test('an alarm that is turned off or deleted while it rings stops ringing', () => {
  prefs.alarms = [due(1), due(2), due(3)];
  startAlarms();
  assert.equal(sounds, 1);
  assert.equal(isTold(), true);
  // The second one waits for its turn, and never comes.
  turnAlarm(2, false);
  assert.equal(sounds, 1);
  turnAlarm(1, true);
  assert.equal(sounds, 1, 'only whoever turns it off wants quiet');
  turnAlarm(1, false);
  assert.equal(sounds, 1, 'now the third one rings');
  assert.equal(isTold(), true);
  dropAlarm(3);
  assert.equal(sounds, 0);
  assert.equal(isTold(), false);
  assert.ok(prefs.alarms.every(({ on, snooze }) => !on && !snooze));
});
