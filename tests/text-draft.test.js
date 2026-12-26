/** Texts that are typed for the phone, while it takes them and when it does not. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], isConnected: true, value: '' },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ focus() {}, animate: () => ({}), getAnimations: () => [], matches: () => false },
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
texts.initTexts({ onShow() {}, onPhone() {} });

const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const key = () => /data-text-draft="([^"]*)"/.exec(texts.textBody())[1];
const typed = () => /<textarea[^>]*>([^<]*)</.exec(texts.textBody())[1];
const type = (value) => {
  const target = { dataset: { textDraft: key() }, value };
  listeners.input.forEach((listener) => listener({ target }));
  return target;
};
const send = (field) => {
  const target = { dataset: { form: 'text' }, querySelector: () => field };
  listeners.submit.forEach((listener) => listener({ target }));
};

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
