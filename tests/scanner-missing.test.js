/** Scanner: pages that are missing after a scan are told, also when some of them were saved. */
import { answers } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const { runAction } = await import('../shell/src/core/actions.js');
const { scannerApp } = await import('../shell/src/apps/scanner.js');
scannerApp.init?.();

test('a scan that ended early says why', async () => {
  const feeder = {
    ...{ id: 'sane a', name: 'Canon', width: 216, height: 297 },
    sources: [{ id: 'Adf', name: 'Paper feeder', pages: true }],
    ...{ modes: [{ id: 'gray', name: 'Gray' }], resolutions: [300] },
  };
  answers['scan.list'] = () => ({ scanners: [feeder], older: false });
  runAction('scanner:look');
  await rest();
  const problem = 'Not all pages were saved: There is a paper jam';
  answers['scan.start'] = () => ({ files: ['Documents/Scans/Letter.pdf'], problem });
  runAction('scanner:scan');
  await rest();
  assert.ok(scannerApp.render().body.includes(problem));
  answers['scan.start'] = () => ({ files: ['Documents/Scans/Other.pdf'], problem: null });
  runAction('scanner:scan');
  await rest();
  assert.ok(!scannerApp.render().body.includes('setting-problem'));
});
