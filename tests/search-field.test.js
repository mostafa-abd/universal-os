import assert from 'node:assert/strict';
import { test } from 'node:test';

/** Just enough of a page for the Files app. */
const heard = {};
const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ focus() {}, select() {}, animate: () => ({}), getAnimations: () => [] },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  ...{ querySelector: () => node(), querySelectorAll: () => [], setSelectionRange() {}, value: '' },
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
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  addEventListener: (event, listener) => (heard[event] ??= []).push(listener),
};

const { files } = await import('../shell/src/apps/files.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
let shown = '';
setAppRenderer((id) => {
  const view = files.render(id);
  shown = JSON.stringify(view);
  return view;
});
files.init();
const field = () => /id=\\"files-find\\" value=\\"(.*?)\\"/.exec(shown)?.[1];
const type = (value) => {
  const target = Object.assign(node(), { id: 'files-find', value });
  heard.input.forEach((listener) => listener({ target }));
};

const { folders } = await import('../shell/src/data/folders.js');
const { closeWindow } = await import('../shell/src/shell/windows.js');
const searches = () => Object.keys(folders).filter((id) => id.startsWith('search-')).length;

test('a search in an open window is shown there, and is forgotten with the window', async () => {
  runAction('files:go', 'home');
  runAction('files:search', 'report');
  await null;
  assert.deepEqual([searches(), field()], [1, 'report']);
  closeWindow('files');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(searches(), 0);
});

test('the first letters of a search stay when Files draws itself again', async () => {
  runAction('files:go', 'home');
  runAction('files:find');
  assert.equal(field(), '');
  type('rep');
  // A copy goes on in this folder, or a disk was plugged in.
  runAction('files:unfold', 'documents');
  assert.equal(field(), 'rep');
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(field(), 'rep', 'the search has begun');
  // The next search begins with an empty field.
  runAction('files:go', 'home');
  runAction('files:find');
  assert.equal(field(), '');
});
