import assert from 'node:assert/strict';
import { test } from 'node:test';

const listeners = {};
/** Just enough of a page for a pane of Settings. */
const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ focus() {}, animate: () => ({}), getAnimations: () => [], querySelectorAll: () => [] },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  querySelector: () => node(),
});
class Watcher {
  observe() {}
}
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
  document: { ...node(), body: node(), documentElement: node(), createElement: node },
});
globalThis.document.addEventListener = (event, listener) =>
  (listeners[event] ??= []).push(listener);
globalThis.host = {
  system: true,
  takeSaved: () => ({}),
  on() {},
  /** Everything else takes for ever. */
  call: (name) =>
    name === 'time.state' ? Promise.resolve({ automatic: false }) : new Promise(() => {}),
};
const { initTimePane, openTimePane, timePane } = await import('../shell/src/apps/time-pane.js');

test('a day that was chosen stays while Settings draws itself again', async () => {
  initTimePane();
  await openTimePane();
  const day = () => /name="day" value="([^"]*)"/.exec(timePane())[1];
  assert.notEqual(day(), '2031-05-06');
  const form = { dataset: { form: 'time-set' } };
  const target = { ...node(), form, name: 'day', value: '2031-05-06' };
  for (const listen of listeners.input) listen({ target });
  assert.equal(day(), '2031-05-06');
  // The page was left and opened anew.
  await openTimePane();
  assert.notEqual(day(), '2031-05-06');
});
