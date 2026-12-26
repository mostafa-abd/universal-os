/** Settings > Wi-Fi: the password of a network is copied by the system, and only then it says so. */
import { answers, calls } from './pretend-home.js';
import { drawn } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { runAction } = await import('../shell/src/core/actions.js');
const { initWifiDialogs } = await import('../shell/src/apps/wifi-dialogs.js');
initWifiDialogs();
const rest = () => new Promise((resolve) => setTimeout(resolve, 20));

test('it stays out of the history of the clipboard, and a failure is told', async () => {
  answers['passwords.copy'] = () => null;
  runAction('wifi:copy-password', 'id-1');
  await rest();
  assert.deepEqual(
    calls.filter(([name]) => name === 'passwords.copy'),
    [['passwords.copy', 'network', 'id-1']],
  );
  assert.ok(drawn.join().includes('was copied to the clipboard'));
  drawn.length = 0;
  answers['passwords.copy'] = () => {
    throw new Error('The clipboard is not there');
  };
  runAction('wifi:copy-password', 'id-1');
  await rest();
  assert.ok(drawn.join().includes('The clipboard is not there'));
  assert.ok(!drawn.join().includes('was copied to the clipboard'));
});
