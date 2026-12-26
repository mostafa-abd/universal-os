/** The notifications of two phones, when the first one answers late. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heard } from './pretend-page.js';

const { app } = await import('../shell/src/apps/phone-state.js');
const talk = await import('../shell/src/apps/phone-talk.js');
talk.initPhoneTalk();

const phone = (id) => ({
  ...{ id, name: 'Home', kind: 'phone', linked: true, near: true, bluetooth: false },
  ...{ off: [], can: [], battery: null, talk: {} },
});
const waiting = {};
Object.assign(answers, {
  'phone.notices': ({ device }) => new Promise((resolve) => (waiting[device] = resolve)),
  'phone.reply': () => null,
});
const notice = (title) => ({
  ...{ id: '1', app: 'Chat', title, text: 'Hello', time: Date.now() },
  ...{ actions: [], reply: true, clear: true },
});
const page = (id) => talk.noticesPage({ id, near: true, wifi: phone(id) });
const rest = () => new Promise((resolve) => setTimeout(resolve, 10));

test('a phone that answers late does not show its notifications as those of another one', async () => {
  app.data = { asks: [], moves: [], devices: [phone('one'), phone('two')] };
  Object.assign(app, { page: 'device', device: 'one', tab: 'notices' });
  talk.loadNotices();
  app.device = 'two';
  talk.loadNotices();
  waiting.two([notice('Bo')]);
  await rest();
  waiting.one([notice('Ada')]);
  await rest();
  assert.match(page('two'), /Bo/);
  assert.doesNotMatch(page('two'), /Ada/);

  // What is typed below one is not below that of the other phone with the same number.
  const key = /data-draft="([^"]*)"/.exec(page('two'))[1];
  const field = { dataset: { draft: key }, value: 'Yes' };
  heard.input.forEach((listen) => listen({ target: field }));
  assert.match(page('two'), />Yes</);
  app.device = 'one';
  talk.loadNotices();
  assert.doesNotMatch(page('one'), /Bo|Yes/, 'nothing of the other phone while this one is asked');
  waiting.one([notice('Ada')]);
  await rest();
  assert.doesNotMatch(page('one'), />Yes</);
  const target = { dataset: { form: 'phone-reply', notice: '1' }, querySelector: () => field };
  field.value = 'No';
  heard.submit.forEach((listen) => listen({ target }));
  assert.equal(calls.findLast(([name]) => name === 'phone.reply')[1].device, 'one');
});
