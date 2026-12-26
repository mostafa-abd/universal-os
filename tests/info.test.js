/** Get Info says what is true at the moment when somebody opens it. */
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
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
};

let opens = 'a.desktop';
let bytes = 1000;
const apps = ['a.desktop', 'b.desktop'].map((id) => ({ id, name: id, app: '', icon: '' }));
Object.assign(answers, {
  'defaults.apps': () => ({
    ...{ type: 'text/plain', about: 'Text', ends: ['txt'], apps },
    app: apps.find(({ id }) => id === opens),
  }),
  'files.measure': () => ({ bytes, taken: bytes, files: 1, folders: 0, done: true }),
  'files.properties': () => null,
  'files.stop': () => null,
});

const { info } = await import('../shell/src/apps/info.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
const { folders, refreshFolders } = await import('../shell/src/data/folders.js');
setAppRenderer(() => info.render());
info.init();
const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
const look = async (name) => {
  const { id } = folders.documents.items.find((item) => item.name === name);
  runAction('info:show', `documents/${id}`);
  await rest();
  return info.render().body;
};
await refreshFolders('documents');
await rest();

test('it names the app that opens the file now', async () => {
  const chosen = (body) => /value="([^"]+)" selected>[ab]\.desktop/.exec(body)?.[1];
  assert.equal(chosen(await look('Plan.odt')), 'a.desktop');
  // "Always open files of this type with this app" in another dialog.
  opens = 'b.desktop';
  assert.equal(chosen(await look('Plan.odt')), 'b.desktop');
});

test('it counts a folder again', async () => {
  assert.match(await look('Work'), /1,000 bytes/);
  // Something was put into a folder deep inside, so the folder itself looks the same.
  bytes = 9000;
  assert.match(await look('Work'), /9,000 bytes/);
});
