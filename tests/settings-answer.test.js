/** Panes of Settings: no answer is not the same as an answer that says "none" or "on". */
import { answers } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const rest = (time = 10) => new Promise((resolve) => setTimeout(resolve, time));
const { refreshStatus } = await import('../shell/src/core/system.js');
const warden = await import('../shell/src/apps/warden.js');
const state = {
  firewall: { mode: 'off', ports: [] },
  name: { shown: 'Desk' },
  dns: { server: 'off' },
  extras: { parts: [{ id: 'old-printers', there: true }], work: null },
};
const refuse = (message) => () => {
  throw new Error(message);
};

test('the firewall is not called on before the system has said so', async () => {
  const { networkPane } = await import('../shell/src/apps/network-pane.js');
  answers.status = () => ({ network: { adapter: true, wifi: true, vpn: [] } });
  await refreshStatus();
  const { firewallPane, openFirewallPane } = await import('../shell/src/apps/firewall-pane.js');
  const text = () => networkPane().split('Firewall')[1].split('No internet?')[0];
  assert.ok(text().includes('Not known yet') && !text().includes('On'));
  answers['computer.state'] = () => state;
  await warden.loadComputer();
  assert.ok(text().includes('Off'));
  answers['computer.ask'] = refuse('The warden does not answer');
  openFirewallPane();
  await rest();
  assert.ok(firewallPane().includes('The warden does not answer'));
});

test('a list of networks or passwords that failed is not called empty', async () => {
  const { vpnPane, openVpnPane } = await import('../shell/src/apps/vpn-pane.js');
  const { knownPane } = await import('../shell/src/apps/connection-pane.js');
  const { passwordsPane, openPasswordsPane } = await import('../shell/src/apps/passwords-pane.js');
  answers['net.list'] = refuse('NetworkManager does not answer');
  answers['passwords.list'] = refuse('The key ring does not answer');
  openVpnPane();
  openPasswordsPane();
  await rest();
  for (const pane of [vpnPane, knownPane])
    assert.ok(pane().includes('NetworkManager does not answer') && !/No (VPN|net)/.test(pane()));
  assert.ok(passwordsPane().includes('The key ring does not answer'));
  assert.ok(!passwordsPane().includes('No password is saved yet'));
  answers['net.list'] = () => [];
  answers['passwords.list'] = () => ({});
  openVpnPane();
  openPasswordsPane();
  await rest();
  assert.ok(vpnPane().includes('No VPN yet') && knownPane().includes('No networks yet'));
  assert.ok(passwordsPane().includes('No password is saved yet'));
});

test('a clipboard that does not answer is not called empty', async () => {
  const { textPane, openTextPane } = await import('../shell/src/apps/text-pane.js');
  answers['clipboard.list'] = refuse('The clipboard does not answer');
  await openTextPane();
  assert.ok(
    textPane(() => '').includes('The clipboard does not answer') &&
      !textPane(() => '').includes('Empty'),
  );
  answers['clipboard.list'] = () => [];
  await openTextPane();
  assert.ok(textPane(() => '').includes('Empty'));
});
