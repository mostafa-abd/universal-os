/** Windows that open while Mission Control shows all of them. */
import './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { node } from './pretend-page.js';

const { runAction } = await import('../shell/src/core/actions.js');
const { initMissionControl } = await import('../shell/src/shell/mission-control.js');
const { focusWindow, setAppRenderer, windows } = await import('../shell/src/shell/windows.js');
setAppRenderer(() => ({ body: '' }));
initMissionControl();

const add = (id) => {
  const box = { offsetLeft: 90, offsetTop: 60, offsetWidth: 500, offsetHeight: 400 };
  const element = node({ ...box, style: {}, dataset: { window: id } });
  windows.set(id, { element, order: 0, space: 1, x: 90, y: 60, width: 500, height: 400 });
  return element;
};

test('a window that opens from the dock ends the view, as it has no place in it', () => {
  const notes = add('notes');
  const mail = add('mail');
  focusWindow('notes');
  runAction('mission-control');
  assert.match(notes.style.transform, /scale/);
  focusWindow('mail');
  assert.match(mail.style.transform, /scale/, 'those that are shown stay in it');
  add('clock');
  focusWindow('clock');
  assert.equal(notes.style.transform, '');
});
