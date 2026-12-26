/** A choice in System Settings that did not work: the page goes back to what is true. */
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
const changed = [];
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  // Nothing is held by the mouse.
  querySelector: (selector) => (selector.includes(':active') ? null : node()),
  addEventListener: (event, listener) => event === 'change' && changed.push(listener),
};

const refuse = () => {
  throw new Error('It does not answer.');
};
const device = (key, used) => ({ key, name: key, plug: '', used });
Object.assign(answers, {
  'sound.list': () => ({
    ...{ outputs: [device('node 1', true), device('node 2', false)], inputs: [], input: null },
  }),
  'sound.use': refuse,
  'print.state': () => ({
    ready: true,
    printers: [{ id: 'office', name: 'Office', state: 'ready', address: 'ipp://office' }],
    jobs: [],
  }),
  'print.options': () => ({ papers: ['A4', 'A3'], paper: 'A4', both: false, canBoth: true }),
  'print.ink': () => [],
  'print.choose': refuse,
});

const { initSoundPane, soundPane } = await import('../shell/src/apps/sound-pane.js');
const { initPrintersPane, openPrintersPane, printerPane } =
  await import('../shell/src/apps/printers-pane.js');
const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { openWindow, setAppRenderer } = await import('../shell/src/shell/windows.js');
let draws = 0;
let pane = soundPane;
setAppRenderer(() => {
  draws += 1;
  return { body: pane() };
});
registerActions({ 'settings:open': () => {} });
initSoundPane(() => true);
initPrintersPane(() => true);
openWindow('settings');
const rest = (time = 20) => new Promise((resolve) => setTimeout(resolve, time));
const until = async (isSo) => {
  for (let i = 0; i < 200 && !isSo(); i++) await rest(25);
  return isSo();
};
const choose = (target) =>
  changed.forEach((listener) =>
    listener({ target: { dataset: {}, matches: () => false, ...target } }),
  );

test('the menu of the sound output is drawn again', async () => {
  const pick = () =>
    choose({ value: 'node 2', matches: (selector) => selector === 'select[data-sound]' });
  pick();
  assert.ok(await until(() => /value="node 1" selected/.test(soundPane())));
  // The list is the same as before from now on, but the menu on the screen says "node 2".
  draws = 0;
  pick();
  assert.ok(await until(() => draws > 0));
});

test('a printer keeps the paper that it had', async () => {
  pane = printerPane;
  openPrintersPane();
  await rest();
  runAction('printers:open', 'office');
  await rest();
  assert.ok(/value="A4" selected/.test(printerPane()));
  choose({
    value: 'A3',
    dataset: { printerPaper: '' },
    matches: (selector) => selector === '[data-printer-paper]',
  });
  await rest();
  assert.ok(/value="A4" selected/.test(printerPane()));
});
