import assert from 'node:assert/strict';
import { test } from 'node:test';

/** Just enough of a page for the Files app. `field` is what a person has typed into the new name. */
let field = null;
const shown = {};
const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ focus() {}, animate: () => ({}), getAnimations: () => [], querySelectorAll: () => [] },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  querySelector: (selector) => (/rename/.test(selector) ? find() : node()),
});
const find = () => {
  if (!Object.values(shown).some((html) => html.includes('class="rename"'))) return (field = null);
  return (field ??= { focus() {}, setSelectionRange() {}, value: 'New Folder' });
};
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

const { files, fileButton, onFilesChange } = await import('../shell/src/apps/files.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { folders, refOf } = await import('../shell/src/data/folders.js');
const { focusWindow, setAppRenderer } = await import('../shell/src/shell/windows.js');

/** What the page does to the fields while it draws. */
let afterBody = () => {};
const count = (html) => html.split('class="rename"').length - 1;
const drawDesktop = () =>
  (shown.desktop = folders.desktop.items.map((item) => fileButton('desktop', item)).join(''));
setAppRenderer((id) => {
  const view = files.render(id);
  shown.window = view.body;
  afterBody();
  return view;
});
files.init();
onFilesChange(drawDesktop);
const [item] = folders.desktop.items;
const ref = refOf('desktop', item);

test('a file on the desktop gets its new name where it was asked for', () => {
  runAction('files:go', 'desktop');
  runAction('files:rename', ref);
  assert.deepEqual([count(shown.window), count(shown.desktop)], [1, 0], 'in the window');

  // Something else draws the window again, such as a disk that was plugged in.
  field.value = 'Letters';
  runAction('files:unfold', 'documents');
  assert.match(shown.window, /class="rename" value="Letters"/);

  // A click on the desktop puts the window behind, and there the field is on the desktop.
  field.value = item.name;
  focusWindow(null);
  runAction('files:rename', ref);
  assert.deepEqual([count(shown.window), count(shown.desktop)], [0, 1], 'on the desktop');
});

test('who types a name goes on typing when a new file comes before it', () => {
  field = null;
  runAction('files:go', 'desktop');
  runAction('files:rename', ref);
  assert.equal(count(shown.window), 1);
  // Everything moves by one place, so the field is a new one after the drawing.
  const old = Object.assign(field, { value: 'Letters', selectionStart: 3, selectionEnd: 5 });
  globalThis.document.activeElement = old;
  const next = { value: 'Letters' };
  next.focus = () => (globalThis.document.activeElement = next);
  next.setSelectionRange = (...caret) => (next.caret = caret);
  afterBody = () => {
    globalThis.document.activeElement = globalThis.document.body;
    field = next;
  };
  runAction('files:unfold', 'documents');
  afterBody = () => {};
  assert.equal(globalThis.document.activeElement, next);
  assert.deepEqual(next.caret, [3, 5]);
});
