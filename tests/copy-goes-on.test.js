import assert from 'node:assert/strict';
import { test } from 'node:test';

/** Just enough of a page for the panel of the copies. `drawn` is what the panel shows. */
let drawn = '';
let panel = null;
const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [] },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, animate: () => ({}) },
  ...{ querySelector: () => null, querySelectorAll: () => [] },
  remove() {
    if (this === panel) panel = null;
  },
  set innerHTML(html) {
    if (html.includes('file-job')) drawn = html;
  },
});
class Watcher {
  observe() {}
}
const page = node();
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', getPropertyValue: () => '' }),
});
globalThis.document = Object.assign(node(), {
  ...{ body: page, documentElement: node(), createElement: node },
  querySelector: (selector) => (selector === '#file-jobs' ? panel : null),
});
page.append = (one) => (panel = one);
const heard = {};
const asked = [];
globalThis.host = {
  system: true,
  on: (event, listener) => (heard[event] = listener),
  call: (...args) => (asked.push(args), new Promise(() => {})),
};
const { initCopies } = await import('../shell/src/apps/file-copy.js');
const { runAction } = await import('../shell/src/core/actions.js');
initCopies();
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

test('a copy that a page from before has begun is shown until it ends', async () => {
  const job = Date.now() - 60_000;
  const news = { job, kind: 'copy', bytes: 5, items: 0, name: 'Film.mkv', rests: false };
  heard.transfer(news);
  await wait(800);
  heard.transfer(news);
  assert.match(drawn, /Copying files.*Film\.mkv.*Cancel/);
  runAction('jobs:stop', String(job));
  assert.deepEqual(asked.at(-1), ['files.stop', job]);
  heard.transfer({ job, ended: true, failed: 0 });
  assert.equal(panel, null);
  // News of work that this page has begun and ended bring nothing back.
  heard.transfer({ ...news, job: Date.now() + 5 });
  await wait(800);
  assert.equal(panel, null);
});
