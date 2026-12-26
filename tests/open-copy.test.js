/** Copies that the computer makes to look at: of an earlier version, and of a file in an archive. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const node = () => ({
  ...{ style: {}, dataset: {}, hidden: true, childNodes: [], attributes: [], isConnected: true },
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
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
};
// Only a system on a disk has earlier versions.
globalThis.location = { search: '?installed=yes' };

const about = { id: 5, name: 'Post.zip', files: 1, folders: 0, size: 9, packed: 9 };
Object.assign(answers, {
  'past.of': () => [{ name: 'Plan.txt', time: 60, kind: 'text', bytes: 9 }],
  'past.look': () => '.cache/looked/Plan.txt',
  'files.text': () => 'the plan',
  'backup.look': () => false,
  'archives.open': () => about,
  'archives.list': () => [{ name: 'Meeting.ics', kind: 'file', bytes: 9 }],
  'archives.look': () => '.cache/archives/Meeting.ics',
  // The app of the desktop is the one that opens it, and the bridge leaves that to the page.
  'files.open': (path) => ({ own: path.endsWith('.txt') ? 'editor' : 'player' }),
});

const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { past } = await import('../shell/src/apps/past.js');
const { archives } = await import('../shell/src/apps/archives.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
setAppRenderer((id) => ({ past, archives })[id].render());
past.init();
archives.init();
const opened = [];
registerActions({
  'editor:open': (path) => opened.push(['editor', path]),
  'player:open': (path) => opened.push(['player', path]),
});
const rest = () => new Promise((resolve) => setTimeout(resolve, 30));

test('an earlier version of a text opens in Text Editor', async () => {
  runAction('past:show', 'file=Documents/Plan.txt');
  await rest();
  runAction('past:look');
  await rest();
  assert.deepEqual(opened.splice(0), [['editor', '.cache/looked/Plan.txt']]);
});

test('a file in an archive opens in an app of the desktop too', async () => {
  runAction('archives:open', 'Documents/Post.zip');
  await rest();
  runAction('archives:pick', 'in/0');
  runAction('archives:look');
  await rest();
  assert.deepEqual(opened.splice(0), [['player', '.cache/archives/Meeting.ics']]);
  // Recents names files of the person, not copies in the cache.
  assert.ok(!calls.some(([name]) => name === 'files.opened'));
});
