/** Texts that are typed for the phone, while it takes them and when it does not. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], isConnected: true, value: '' },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{
    focus() {},
    getAttribute: () => null,
    removeAttribute() {},
    animate: () => ({}),
    getAnimations: () => [],
    matches: () => false,
  },
  ...{ querySelector: () => node(), querySelectorAll: () => [], content: { childNodes: [] } },
});
class Watcher {
  observe() {}
}
// Nobody waits half a minute for a phone that is not there.
const later = globalThis.setTimeout;
globalThis.setTimeout = (work, time) => {
  const timer = later(work, time);
  if (time > 10_000) timer.unref();
  return timer;
};
const listeners = { submit: [], input: [] };
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false, escape: (text) => text } },
  ...{ innerWidth: 1200, innerHeight: 800, addEventListener() {} },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  addEventListener: (event, listener) => listeners[event]?.push(listener),
};

const ada = { name: 'Ada', number: '1' };
const threads = [];
let take = () => null;
Object.assign(answers, {
  'phone.threads': () => threads,
  'phone.thread': () => ({ messages: [], near: true }),
  'phone.people': () => [],
  'phone.see': () => null,
  'phone.text': (about) => take(about),
  'contacts.load': () => '',
  'online.books': () => [],
});
const { runAction } = await import('../shell/src/core/actions.js');
const texts = await import('../shell/src/apps/texts.js');
const { app } = await import('../shell/src/apps/phone-state.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
setAppRenderer(() => ({ body: '' }));
app.data = {
  ...{ asks: [], moves: [] },
  devices: [
    {
      ...{ id: 'p', name: 'Phone', kind: 'phone', linked: true, near: true, bluetooth: false },
      ...{ off: [], can: null, battery: null, talk: {} },
    },
  ],
};
const { prefs, saveAll } = await import('../shell/src/core/prefs.js');
// The desktop stopped while this one was on its way.
prefs.textDrafts = [{ to: ['7'], name: 'Bo', text: 'And you?', sending: 'I am here.' }];
texts.initTexts({ onShow() {}, onPhone() {} });

const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const key = () => /data-text-draft="([^"]*)"/.exec(texts.textBody())[1];
const typed = () => /<textarea[^>]*>([^<]*)</.exec(texts.textBody())[1];
const receivers = () =>
  /data-text-to="([^"]*)"/.exec(texts.textBody())?.[1].replaceAll('&#34;', '"');
const type = (value) => {
  const target = { dataset: { textDraft: key(), textTo: receivers() }, value };
  listeners.input.forEach((listener) => listener({ target }));
  return target;
};
const send = (field) => {
  const target = { dataset: { form: 'text' }, querySelector: () => field };
  listeners.submit.forEach((listener) => listener({ target }));
};

test('a message that was on its way when the desktop stopped is there again', async () => {
  await texts.loadTexts();
  texts.newText();
  assert.match(texts.textBody(), /Bo/);
  assert.equal(typed(), 'I am here.\nAnd you?');
  let done;
  take = () => new Promise((resolve) => (done = resolve));
  send(type('I am here.'));
  await saveAll();
  // Until the phone has it, it is kept.
  assert.deepEqual(prefs.textDrafts, [{ to: ['7'], name: 'Bo', text: '', sending: 'I am here.' }]);
  type('And you?');
  await saveAll();
  assert.equal(prefs.textDrafts[0].text, 'And you?');
  done(null);
  await rest();
  type('');
  await saveAll();
  assert.deepEqual(prefs.textDrafts, []);
});

test('what is typed while a message goes out stays, in the conversation with the same person', async () => {
  let done;
  take = () => new Promise((resolve) => (done = resolve));
  texts.newText({ person: ada });
  await rest();
  send(type('First'));
  type('Second');
  done(null);
  await rest();
  assert.equal(typed(), 'Second');
  threads.push({ id: 't1', people: [ada], text: 'First', date: 1, out: true, read: true });
  await texts.heardMessages({ device: 'p', threads: ['t1'] });
  assert.deepEqual([key(), typed()], ['t1', 'Second']);
  texts.newText();
  assert.equal(typed(), '', 'the next person does not get it');
});

test('a message that did not go out is there again', async () => {
  take = () => Promise.reject(new Error('Not connected'));
  texts.newText({ person: ada });
  await rest();
  send(type('Third'));
  await rest();
  assert.equal(typed(), 'Third');
});

test('each receiver has a draft of their own, and another receiver takes the text along', async () => {
  const eve = { name: 'Eve', number: '555 0100' };
  texts.newText({ person: eve });
  type('Hello');
  texts.newText({ person: { name: 'Finn', number: '8' } });
  assert.equal(typed(), '', 'the words for one person do not go to another one');
  texts.newText();
  assert.match(texts.textBody(), /Eve/);
  assert.equal(typed(), 'Hello');
  runAction('texts:no-receiver');
  runAction('texts:receiver', JSON.stringify({ name: 'Finn', number: '8' }));
  assert.equal(typed(), 'Hello');
});

test('an answer without the app that was not sent goes to its conversation', async () => {
  const { document } = globalThis;
  const old = document.querySelector;
  const parts = { textarea: { value: 'On my way' }, '.primary': { disabled: false } };
  const form = {
    ...node(),
    querySelector: (selector) => parts[selector] ?? node(),
  };
  document.querySelector = (selector) => (selector === '#layer > .dialog' ? form : old(selector));
  document.querySelectorAll = (selector) => (selector === '.text-reply' ? [form] : []);
  const text = { title: 'Gus', text: 'Where are you?', people: [{ name: 'Gus', number: '9' }] };
  await texts.openNotice({ device: 'p', action: 'reply', text });
  await saveAll();
  await saveAll();
  document.querySelector = old;
  document.querySelectorAll = () => [];
  const kept = prefs.textDrafts.filter(({ to }) => to[0] === '9');
  assert.deepEqual(
    kept.map((one) => one.text),
    ['On my way'],
  );
});

test('what is typed while the phone changes its link stays with its conversation', async () => {
  threads.push({
    id: 't2',
    people: [{ name: 'Hal', number: '12' }],
    text: 'Hi',
    date: 2,
    read: true,
  });
  await texts.loadTexts();
  runAction('texts:open', 't2');
  await rest();
  const field = type('See you');
  // Until the list is there again, the field is still on the page.
  app.data.devices[0].id = 'p2';
  texts.heardPhone();
  field.value = 'See you soon';
  listeners.input.forEach((listener) => listener({ target: field }));
  await rest();
  runAction('texts:open', 't2');
  await rest();
  assert.equal(typed(), 'See you soon');
  await saveAll();
  assert.ok(prefs.textDrafts.every(({ to }) => to.length));
  assert.equal(prefs.textDrafts.at(-1).name, 'Hal');
});
