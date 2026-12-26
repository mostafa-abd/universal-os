/** The Text Editor and a file that was deleted or changed while it was open. */
import { answers, at, calls, names } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const heard = {};
const node = (more) => ({
  ...{ style: {}, dataset: {}, hidden: true, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, removeAttribute() {} },
  ...{ focus() {}, blur() {}, select() {}, animate: () => ({}), getAnimations: () => [] },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  ...{
    toggleAttribute() {},
    contains: () => false,
    closest: () => null,
    scrollTo() {},
    setSelectionRange() {},
  },
  ...{ querySelector: () => node(), querySelectorAll: () => [], value: '', children: [] },
  ...more,
});
/** The dialog that is open, and the name that somebody typed into it. */
let dialog = '';
const layer = {
  ...node(),
  set innerHTML(html) {
    dialog = html;
  },
};
const fileName = node();
const frame = node({
  querySelector: (selector) => (selector === '[name="name"]' ? fileName : node()),
});
class Watcher {
  observe() {}
  disconnect() {}
}
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  querySelector: (selector) =>
    ({ '#layer': layer, '#layer > .dialog': frame, '.file-dialog': frame })[selector] ?? node(),
  addEventListener: (event, listener) => (heard[event] ??= []).push(listener),
};

const markOf = (text) => `mark of ${text}`;
Object.assign(answers, {
  'text.open': (path) => ({ text: at(path).text, mark: markOf(at(path).text), readOnly: false }),
  'text.save': (path, text, mark) => {
    if (!at(path)) return { gone: true };
    if (markOf(at(path).text) !== mark) return { changed: true, mark: markOf(at(path).text) };
    at(path).text = text;
    return { mark: markOf(text) };
  },
  'text.create': (folder, name, text) => {
    at(folder).items[name] = { bytes: text.length, text };
    return { name, mark: markOf(text) };
  },
  'text.keep': () => null,
  'text.kept': () => [],
  'text.forget': () => null,
});
at('Documents').items['Plan.txt'] = { bytes: 8, text: 'the plan' };

const { editor } = await import('../shell/src/apps/editor.js');
const { initFileDialog } = await import('../shell/src/apps/file-dialog.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { lostAtEnd, prefs, saveAll } = await import('../shell/src/core/prefs.js');
const { loadVaults } = await import('../shell/src/data/vaults.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
setAppRenderer(() => editor.render());
editor.init();
initFileDialog();
const rest = () => new Promise((resolve) => setTimeout(resolve, 30));
const type = (value) =>
  heard.input.forEach((listener) =>
    listener({ target: node({ id: 'editor-text', value, closest: () => null }) }),
  );
const text = () => />\n([^<]*)<\/textarea>/.exec(editor.render().body)[1];
const open = async () => {
  runAction('editor:open', 'Documents/Plan.txt');
  await rest();
};

test('a text whose file was deleted can be saved under the same name', async () => {
  await open();
  assert.equal(text(), 'the plan');
  type('the better plan');
  delete at('Documents').items['Plan.txt'];
  runAction('editor:save');
  await rest();
  assert.match(dialog, /no longer exists/);
  runAction('editor:answer', 'save');
  await rest();
  assert.match(dialog, /Save As:/);
  dialog = '';
  fileName.value = 'Plan.txt';
  const target = { dataset: { form: 'file-dialog' } };
  heard.submit.forEach((listener) => listener({ target, preventDefault() {} }));
  await rest();
  assert.ok(names('Documents').includes('Plan.txt'));
  assert.equal(at('Documents/Plan.txt').text, 'the better plan');
  assert.doesNotMatch(dialog, /no longer exists/);
  assert.equal(calls.filter(([name]) => name === 'text.create').length, 1);
});

test('opening a text again shows what is in the file now', async () => {
  // An earlier version was restored, or a program wrote into it.
  at('Documents/Plan.txt').text = 'the restored plan';
  await open();
  assert.equal(text(), 'the restored plan');
  // What somebody typed and did not save yet stays.
  type('my own words');
  at('Documents/Plan.txt').text = 'something else';
  await open();
  assert.equal(text(), 'my own words');
});

test('a text whose folder was locked while it was open is named before the end', async () => {
  prefs.notices = false;
  const lock = (state) => {
    answers['vault.list'] = () => ({
      here: true,
      folders: [{ path: 'Documents', state }],
      work: null,
    });
    return loadVaults();
  };
  await lock('open');
  await open();
  assert.deepEqual(lostAtEnd(), []);
  type('a secret plan');
  assert.deepEqual(lostAtEnd(), [], 'it is kept in its folder at the end');
  await saveAll();
  await lock('locked');
  assert.deepEqual(lostAtEnd(), [], 'it was kept before');
  answers['text.keep'] = () => {
    throw new Error('This folder is locked');
  };
  type('a more secret plan');
  assert.deepEqual(lostAtEnd(), ['The changes to “Plan.txt” are not saved, and will be lost.']);
  await saveAll();
  assert.equal(lostAtEnd().length, 1);
  answers['text.keep'] = () => null;
  await lock('open');
  type('a last plan');
  await saveAll();
  assert.deepEqual(lostAtEnd(), []);
});
