/** Things that a press names and that are gone by then, and a clock with 24 hours. */
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { runAction } = await import('../shell/src/core/actions.js');
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { clock } = await import('../shell/src/apps/clock.js');
const { automations } = await import('../shell/src/apps/automations.js');
const { music } = await import('../shell/src/apps/music.js');

test('the time of an alarm has no word after it when the day has 24 hours', () => {
  clock.init();
  setPref('alarms', [{ id: 1, time: '17:05', on: true }]);
  runAction('clock:tab', 'alarms');
  for (const [hours, wanted] of [
    ['24', '<strong>17:05<small></small></strong>'],
    ['12', '<strong>5:05<small>PM</small></strong>'],
  ]) {
    setPref('clockHours', hours);
    assert.ok(clock.render().body.includes(wanted), clock.render().body);
  }
});

test('nothing happens to what was deleted meanwhile', async () => {
  music.init();
  automations.init();
  const before = structuredClone([prefs.playlists, prefs.automations]);
  for (const name of ['music:delete', 'music:twin', 'automations:twin', 'automations:keys'])
    await runAction(name, '99');
  assert.deepEqual([prefs.playlists, prefs.automations], before);
});
