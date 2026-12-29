/** Mail: the number of a letter only counts together with the numbering that it came with. */
import { answers, calls } from './pretend-home.js';
import { drawn } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.window = globalThis;
Object.assign(globalThis.document.documentElement.style, {
  getPropertyValue: () => '',
  setProperty() {},
});
// Mail looks at its letters all the time, and a test has an end.
const { setInterval } = globalThis;
globalThis.setInterval = (...all) => setInterval(...all).unref();
const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const { runAction } = await import('../shell/src/core/actions.js');
const { prefs } = await import('../shell/src/core/prefs.js');
const { openWindow } = await import('../shell/src/shell/windows.js');
const { mail } = await import('../shell/src/apps/mail.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
setAppRenderer(() => mail.render());

const who = { name: 'Noor', address: 'noor@example.org' };
const row = (uid) => ({
  ...{ uid, from: who, to: [who], subject: `Letter ${uid}`, time: 1, read: false },
  ...{ flagged: false, files: false, preview: '' },
});
let list = { items: [row(9), row(8)], count: 60, more: true, validity: 7 };
Object.assign(answers, {
  'mail.accounts': () => [{ id: 'a@example.org', address: 'a@example.org', name: 'A' }],
  'mail.boxes': () => [{ name: 'INBOX', title: 'INBOX', role: 'inbox', unread: 2 }],
  'mail.list': (about) =>
    about.before ? { items: [row(3)], count: 60, more: false, validity: 7 } : list,
  'mail.mark': () => null,
  'mail.move': () => null,
});
mail.init();
const shown = () =>
  [...mail.render().middle.matchAll(/<em[^>]*>Letter (\d+)/g)].map(([, uid]) => +uid);
const sent = (name) => calls.filter(([own]) => own === name).at(-1)?.[1];

test('requests say which numbering a number belongs to', async () => {
  openWindow('mail');
  runAction('mail:start');
  await rest();
  assert.deepEqual(shown(), [9, 8]);
  runAction('mail:unread', '9');
  await rest();
  assert.deepEqual(sent('mail.mark'), {
    ...{ account: 'a@example.org', box: 'INBOX', uid: 9, validity: 7 },
    ...{ mark: 'read', on: true },
  });
});

test('rows of an older numbering do not stay when the server gave new numbers', async () => {
  runAction('mail:more');
  await rest();
  assert.deepEqual(shown(), [9, 8, 3]);
  runAction('mail:refresh');
  await rest();
  assert.deepEqual(shown(), [9, 8, 3], 'older letters stay as long as the numbers are the same');
  list = { items: [row(60), row(59)], count: 60, more: true, validity: 8 };
  runAction('mail:refresh');
  await rest();
  assert.deepEqual(shown(), [60, 59]);
});

test('a letter that could not be moved counts as unread again', async () => {
  const unread = () => mail.render().sidebar;
  const before = unread();
  answers['mail.move'] = () => {
    throw new Error('The server does not answer');
  };
  runAction('mail:move-one', 'trash 60');
  assert.notEqual(unread(), before);
  await rest();
  assert.equal(unread(), before);
});

test('the question before the end of a letter is about that letter, also when the numbers are new', async () => {
  answers['mail.boxes'] = () => [
    { name: 'INBOX', title: 'INBOX', role: 'inbox', unread: 0 },
    { name: 'Trash', title: 'Trash', role: 'trash', unread: 0 },
  ];
  list = { items: [row(5), row(4)], count: 2, more: false, validity: 3 };
  runAction('mail:refresh');
  runAction('mail:box', JSON.stringify({ account: 'a@example.org', box: 'Trash' }));
  await rest();
  runAction('mail:move-one', 'trash 5');
  const about = () =>
    /data-action="mail:erase" data-value="([^"]*)"/
      .exec(drawn.findLast((one) => one.includes('mail:erase')))[1]
      .replaceAll('&#34;', '"');
  const asked = about();
  // The server numbers its letters anew while the question is open.
  list = { items: [row(5), row(4)], count: 2, more: false, validity: 9 };
  runAction('mail:refresh');
  await rest();
  answers['mail.erase'] = () => {
    throw new Error('The mailbox has changed');
  };
  runAction('mail:erase', asked);
  assert.deepEqual(shown(), [5, 4], 'the letter that has the number now does not go');
  await rest();
  assert.deepEqual(sent('mail.erase'), {
    ...{ account: 'a@example.org', box: 'Trash', uid: 5, validity: 3 },
  });
  answers['mail.erase'] = () => null;
  runAction('mail:move-one', 'trash 4');
  runAction('mail:erase', about());
  assert.deepEqual(shown(), [5]);
  await rest();
  assert.equal(sent('mail.erase').validity, 9);
});

test('a letter whose account was removed gets another sender, and says so', async () => {
  runAction('mail:write-to', 'noor@example.org');
  await rest();
  assert.ok(mail.render().body.includes('class="compose"'));
  answers['mail.accounts'] = () => [{ id: 'b@example.org', address: 'b@example.org', name: 'B' }];
  runAction('mail:start');
  await rest();
  assert.ok(mail.render().body.includes('The account of this message was removed.'));
  answers['mail.send'] = () => ({ saved: true });
  runAction('mail:send');
  await rest();
  assert.equal(sent('mail.send'), undefined, 'it waits, so that it can be taken back');
  assert.ok(prefs.mailLetters.length, 'and a power cut does not lose it');
  runAction('mail:undo');
  assert.ok(mail.render().body.includes('class="compose"'));
  prefs.mailUndo = 0;
  runAction('mail:send');
  await rest();
  assert.equal(sent('mail.send')?.account, 'b@example.org');
});
