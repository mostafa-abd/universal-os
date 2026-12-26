/** Adding a printer: a list of drivers that cannot be read is not an empty one. */
import { answers } from './pretend-home.js';
import { drawn } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const rest = (time = 10) => new Promise((resolve) => setTimeout(resolve, time));
const { runAction } = await import('../shell/src/core/actions.js');
const warden = await import('../shell/src/apps/warden.js');
const state = {
  extras: { parts: [{ id: 'old-printers', there: true }], work: null },
};
const refuse = (message) => () => {
  throw new Error(message);
};

test('a list of drivers that cannot be read is not called empty', async () => {
  const printers = await import('../shell/src/apps/printers-pane.js');
  printers.initPrintersPane(() => true);
  answers['computer.state'] = () => state;
  await warden.loadComputer();
  answers['print.state'] = () => ({ ready: true, printers: [], jobs: [] });
  answers['print.look'] = () => [{ name: 'Jet 4', address: 'usb://Jet', driverless: false }];
  runAction('printers:look');
  await rest();
  answers['computer.ask'] = refuse('The printing service does not answer');
  runAction('printers:add', '0');
  await rest();
  assert.ok(drawn.at(-1).includes('could not be read: The printing service does not answer'));
  answers['computer.ask'] = () => [];
  runAction('printers:add', '0');
  await rest();
  assert.ok(drawn.at(-1).includes('There is no driver'));
});
