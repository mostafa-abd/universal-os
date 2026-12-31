/** Mail with several accounts, and with letters just as the servers send them. */
import { answers } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerTo, shortAddress } from '../shell/src/data/mail.js';

globalThis.window = globalThis;
Object.assign(globalThis.document.documentElement.style, {
  getPropertyValue: () => '',
  setProperty() {},
});
const { setInterval } = globalThis;
globalThis.setInterval = (...all) => setInterval(...all).unref();
const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const { runAction } = await import('../shell/src/core/actions.js');
const { ask } = await import('../shell/src/data/mail-ask.js');
const { openWindow, setAppRenderer } = await import('../shell/src/shell/windows.js');
const { mail } = await import('../shell/src/apps/mail.js');
setAppRenderer(() => mail.render());

const noor = { name: 'Noor', address: 'noor@example.org' };
// Nobody got a copy, so the server names no list.
const head = (uid, account) => ({
  ...{ uid, from: noor, to: [{ name: '', address: account }], cc: null, bcc: null, replyTo: null },
  ...{ subject: `Letter ${uid}`, time: uid, id: `${uid}@x`, read: true, flagged: false },
});
const inboxes = { 'sam@first.example': 9, 'kim@second.example': 5 };
let arrives = Promise.resolve();
Object.assign(answers, {
  'mail.accounts': () => Object.keys(inboxes).map((id) => ({ id, address: id, name: 'Sam' })),
  'mail.boxes': ({ account }) => [
    { name: 'INBOX', title: 'INBOX', role: 'inbox', unread: account.startsWith('kim') ? 3 : 0 },
    { name: `Work of ${account}`, title: `Work of ${account}`, role: null, unread: 0 },
  ],
  'mail.list': ({ account }) => ({
    items: [{ ...head(inboxes[account], account), files: false, preview: 'Hello' }],
    ...{ count: 1, more: false, validity: 1 },
  }),
  'mail.read': async ({ account, uid }) => {
    await arrives;
    return { ...head(uid, account), text: 'The whole text', html: '', files: [], references: [] };
  },
});
mail.init();
openWindow('mail');
runAction('mail:start');
await rest();
const rows = () => mail.render().middle.match(/<em[^>]*>Letter \d+/g).length;
const sidebar = () => mail.render().sidebar;
const nameAbove = () => /mail-account".*?<b[^>]*>(.*?)<\/b><small[^>]*>(.*?)</.exec(sidebar());

test('a letter without a copy to anybody opens', async () => {
  let arrive;
  arrives = new Promise((resolve) => (arrive = resolve));
  const uid = /data-value="(\d+)"[^>]*><i[^>]*><svg/.exec(mail.render().middle)[1];
  runAction('mail:open', uid);
  await rest();
  const before = mail.render().body;
  assert.ok(before.includes('Letter 9') && before.includes('Loading'), 'its row says who wrote');
  arrive();
  await rest();
  assert.ok(mail.render().body.includes('The whole text'));
});

test('and it can be answered', async () => {
  const letter = await ask('read', { account: 'sam@first.example', uid: 9 });
  assert.deepEqual([letter.cc, letter.bcc, letter.replyTo], [[], [], []]);
  const { to, cc } = answerTo(letter, 'sam@first.example', true);
  assert.deepEqual([to, cc], ['Noor <noor@example.org>', '']);
});

test('the top of the sidebar says whose letters these are', async () => {
  assert.deepEqual(nameAbove().slice(1), ['All Accounts', '2 accounts']);
  assert.equal(rows(), 2);
  assert.match(mail.render().middle, /<mark class="account"[^>]*>sam<\/mark>/);
  runAction('mail:account', 'kim@second.example');
  await rest();
  assert.deepEqual(nameAbove().slice(1), ['kim', '@second.example']);
  assert.equal(rows(), 1);
  assert.ok(!mail.render().middle.includes('class="account"'), 'all of them are of one account');
  assert.ok(sidebar().includes('Work of kim@second.example'));
  assert.ok(!sidebar().includes('Work of sam@first.example'), 'the others are away');
  runAction('mail:account', '*');
  await rest();
  assert.equal(nameAbove()[1], 'All Accounts');
  assert.ok(sidebar().includes('Work of sam@first.example'));
});

test('two accounts with the same name are told apart', () => {
  const all = ['sam@one.example', 'sam@two.example', 'kim@two.example'];
  assert.deepEqual(
    all.map((address) => shortAddress(address, all)),
    ['sam@one.example', 'sam@two.example', 'kim'],
  );
});
