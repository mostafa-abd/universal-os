/** Panes of Settings: an answer that comes late is not shown for something else. */
import { answers } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const later = (time, answer) => new Promise((resolve) => setTimeout(resolve, time, answer));
const { registerActions, runAction } = await import('../shell/src/core/actions.js');
registerActions({ 'settings:open': () => {} });
const connection = await import('../shell/src/apps/connection-pane.js');
connection.initConnectionPane();
const printers = await import('../shell/src/apps/printers-pane.js');
printers.initPrintersPane(() => false);

const link = (id) => ({
  ...{ id, kind: 'wifi', name: `Network ${id}`, auto: true, metered: 'unknown', hidden: false },
  ...{ secured: true, company: false, user: '', mac: 'stable', own: true, dns: [], on: false },
  ...{ address: `10.0.0.${id.length}/24`, gateway: '', now: null },
});

test('the network that was opened last is shown, also when the one before answers later', async () => {
  answers['net.details'] = (id) => later(id === 'slow' ? 40 : 1, link(id));
  runAction('link:open', 'slow');
  connection.openConnectionPane('connection');
  runAction('link:open', 'next');
  connection.openConnectionPane('connection');
  await later(80);
  const pane = connection.connectionPane();
  assert.ok(pane.includes('Network next') && !pane.includes('Network slow'));
});

test('the choices of a printer are not shown for another one', async () => {
  const choices = (papers) => ({ papers, paper: papers[0], canBoth: false, canColor: false });
  const one = (id) => ({ id, name: id, state: 'ready', first: false, address: '', problem: '' });
  answers['print.state'] = () => ({ ready: true, printers: ['Old', 'New'].map(one), jobs: [] });
  answers['print.options'] = (id) =>
    id === 'Old' ? later(40, choices(['Letter'])) : later(1, choices(['A4']));
  answers['print.ink'] = () => [];
  answers['computer.state'] = () => null;
  printers.openPrintersPane();
  await later(5);
  runAction('printers:open', 'Old');
  runAction('printers:open', 'New');
  await later(80);
  const pane = printers.printerPane();
  assert.ok(pane.includes('A4') && !pane.includes('Letter'));
});
