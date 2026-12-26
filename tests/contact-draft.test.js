/** A contact that somebody writes, and what happens to it when another one is opened. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ focus() {}, select() {}, animate: () => ({}), getAnimations: () => [] },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  ...{ querySelector: () => node(), querySelectorAll: () => [], value: '' },
});
class Watcher {
  observe() {}
}
const typed = [];
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  addEventListener: (event, listener) => event === 'input' && typed.push(listener),
};
const card = (first) =>
  `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${first}\r\nFN:${first}\r\nN:;${first};;;\r\nEND:VCARD\r\n`;
let kept = card('Amal') + card('Basem');
Object.assign(answers, {
  'contacts.load': () => kept,
  'contacts.save': (text) => void (kept = text),
  'online.books': () => [],
});

const { contacts } = await import('../shell/src/apps/contacts.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
const { contacts: people } = await import('../shell/src/data/contacts.js');
setAppRenderer(() => contacts.render());
contacts.init();
const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const type = (path, value) =>
  typed.forEach((listener) => listener({ target: { dataset: { contact: path }, value } }));
const idOf = (first) => people().find((one) => one.first === first)?.id;
contacts.render();
await rest();

test('a new contact without a word does not stay in front of the others', async () => {
  runAction('contacts:new');
  runAction('contacts:pick', idOf('Basem'));
  await rest();
  assert.ok(!contacts.render().body.includes('contact-form'));
  assert.equal(contacts.render().page, idOf('Basem'));
  assert.equal(people().length, 2);
});

test('a contact that comes from another app does not throw away the one that is written', async () => {
  runAction('contacts:new');
  type('first', 'Dina');
  await runAction('contacts:add', JSON.stringify({ first: 'Emad' }));
  await rest();
  assert.ok(contacts.render().body.includes('value="Emad"'));
  assert.ok(idOf('Dina'));
  assert.match(kept, /Dina/);
});
