/** Dialogs that somebody closed while the answer to them was on its way. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawn, found, heard, node } from './pretend-page.js';

const { runAction } = await import('../shell/src/core/actions.js');
const { initOnlineAccounts } = await import('../shell/src/apps/online-accounts.js');
const { initGoTo } = await import('../shell/src/apps/file-path.js');
const { findHome } = await import('../shell/src/data/home-files.js');
await findHome();
const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const isDrawn = (text) => drawn.some((html) => html.includes(text));
const send = (form) =>
  heard.submit.forEach((listen) => listen({ target: form, preventDefault() {} }));

test('the browser is not waited for when the sign-in was cancelled', async () => {
  initOnlineAccounts();
  let open;
  answers['online.visit'] = () => new Promise((resolve) => (open = resolve));
  answers['online.leave'] = () => null;
  const form = node({ dataset: { form: 'account-website' } });
  send(form);
  form.isConnected = false;
  open();
  await rest();
  assert.ok(!isDrawn('Sign in in your browser'));
  assert.ok(calls.some(([name]) => name === 'online.leave'));
  form.isConnected = true;
  send(form);
  open();
  await rest();
  assert.ok(isDrawn('Sign in in your browser'));
});

test('a folder that is found late does not open after Cancel', async () => {
  const gone = [];
  initGoTo({ current: () => 'home', reveal: (ref) => gone.push(ref) });
  const form = node({ dataset: { form: 'go-to' } });
  found['[data-form="go-to"]'] = form;
  found['#go-to'] = node({ value: '~/Documents/Plan.odt' });
  const layer = node();
  found['#layer'] = layer;
  send(form);
  form.isConnected = false;
  await rest();
  assert.deepEqual(gone, []);
  assert.equal(layer.hidden, false, 'what is open by now stays');
  form.isConnected = true;
  runAction('files:go-path', 'Documents/Plan.odt');
  await rest();
  assert.equal(gone.length, 1);
});
