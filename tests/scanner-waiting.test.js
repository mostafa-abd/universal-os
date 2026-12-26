/** Scanner: pages that could not be saved are still there, and nobody has to scan them again. */
import { answers, calls } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const { runAction } = await import('../shell/src/core/actions.js');
const { lostAtEnd } = await import('../shell/src/core/prefs.js');
const { scannerApp } = await import('../shell/src/apps/scanner.js');
const { openWindow, setAppRenderer } = await import('../shell/src/shell/windows.js');
setAppRenderer(() => scannerApp.render());
scannerApp.init();
const press = async (...action) => {
  runAction(...action);
  await rest();
  return scannerApp.render().body;
};
const full = 'The pages could not be saved: The disk is full';
const feeder = {
  ...{ id: 'escl a', name: 'Canon', width: 216, height: 297 },
  sources: [{ id: 'Adf', name: 'Paper feeder', pages: true }],
  ...{ modes: [{ id: 'gray', name: 'Gray' }], resolutions: [300] },
};
answers['scan.list'] = () => ({ scanners: [feeder], older: false });
answers['scan.waiting'] = () => 2;

test('pages of before are offered when the window opens', async () => {
  openWindow('scanner');
  await rest();
  const { body } = scannerApp.render();
  assert.ok(body.includes('Pages that are not saved: 2') && body.includes('scanner:save'));
});

test('a scan on a full disk can be saved again, without scanning', async () => {
  answers['scan.start'] = () => ({ files: [], problem: full, waiting: 3 });
  let body = await press('scanner:scan');
  assert.ok(body.includes(full) && body.includes('Pages that are not saved: 3'));
  answers['scan.save'] = () => ({ files: [], problem: full, waiting: 3 });
  body = await press('scanner:save');
  assert.ok(body.includes(full) && body.includes('Pages that are not saved: 3'));
  assert.match(lostAtEnd().join(), /^The scanned pages are not saved/);
  answers['scan.save'] = () => ({ files: ['Documents/Scans/A.pdf'], problem: null, waiting: 0 });
  body = await press('scanner:save');
  assert.ok(body.includes('A.pdf') && !body.includes('not saved') && !body.includes(full));
  assert.equal(calls.filter(([name]) => name === 'scan.start').length, 1);
  assert.deepEqual(lostAtEnd(), []);
});

test('they are only deleted after a question', async () => {
  answers['scan.start'] = () => ({ files: [], problem: full, waiting: 1 });
  await press('scanner:scan');
  answers['scan.forget'] = () => {
    answers['scan.waiting'] = () => 0;
  };
  await press('scanner:ask-forget');
  assert.ok(!calls.some(([name]) => name === 'scan.forget'));
  assert.ok(!(await press('scanner:forget')).includes('not saved'));
});
