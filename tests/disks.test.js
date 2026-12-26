/** Settings > Disks: another stick must not take the place of the one that was asked about. */
/* global document */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSame } from '../shell/src/data/storage.js';

const listeners = {};
const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{
    append() {},
    remove() {},
    addEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    getAttribute: () => null,
    closest: () => null,
  },
  ...{ focus() {}, select() {}, animate: () => ({}), getAnimations: () => [], after() {} },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, value: '' },
  ...{ querySelector: () => node(), querySelectorAll: () => [], replaceChildren() {} },
  ...{ insertAdjacentHTML() {}, contains: () => false },
});
class Watcher {
  observe() {}
  disconnect() {}
}
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  requestAnimationFrame: (work) => setTimeout(work),
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
/** What stands at a place of the page. Another dialog there is another node. */
const places = new Map();
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  addEventListener: (event, listener) => (listeners[event] ??= []).push(listener),
  querySelector(find) {
    if (!places.has(find)) places.set(find, node());
    return places.get(find);
  },
};
const heard = {};
globalThis.host.on = (event, listener) => (heard[event] = listener);

const stick = (name, serial) => ({
  ...{ device: '/dev/sdb', drive: `/drives/${serial}`, name: 'Acme Stick', size: 8e9 },
  ...{ kind: 'usb', system: false, health: null },
  parts: [{ device: '/dev/sdb1', name, format: 'exfat', size: 8e9, system: false }],
});
let connected = stick('MUSIC', '1');
Object.assign(answers, {
  'storage.disks': () => structuredClone([connected]),
  'storage.work': () => null,
});

const { disksPane, initDisksPane, openDisksPane } = await import('../shell/src/apps/disks-pane.js');
const { runAction } = await import('../shell/src/core/actions.js');
initDisksPane(() => true);
const rest = (time = 20) => new Promise((resolve) => setTimeout(resolve, time));
const formOf = (name) => {
  const form = document.querySelector(`#layer > [data-form="${name}"]`);
  form.dataset.form = name;
  return form;
};
const send = async (target) => {
  listeners.submit.forEach((listener) => listener({ target, preventDefault() {} }));
  await rest();
};
const jobs = () => calls.filter(([name]) => name === 'storage.work');

test('a disk is the same only with everything that can be seen of it', () => {
  const one = stick('MUSIC', '1');
  assert.ok(isSame(one, structuredClone(one)));
  for (const other of [undefined, stick('PHOTOS', '1'), stick('MUSIC', '2'), { ...one, size: 9 }])
    assert.ok(!isSame(one, other));
  const part = (disk) => ({ ...disk.parts[0], on: disk });
  assert.ok(isSame(part(one), part(structuredClone(one))));
  assert.ok(!isSame(part(one), part(stick('MUSIC', '2'))));
  assert.ok(!isSame(one, part(one)));
});

test('a stick that took the place of another one is not erased', async () => {
  openDisksPane();
  await rest();
  runAction('disk:erase', '/dev/sdb');
  connected = stick('PHOTOS', '2');
  await send(formOf('disk-erase'));
  assert.deepEqual(jobs(), []);
  // Asked about anew, it is.
  runAction('disk:erase', '/dev/sdb1');
  await send(formOf('disk-erase'));
  assert.equal(jobs().length, 1);
});

test('a question that comes back is still about its own disk', async () => {
  const before = jobs().length;
  runAction('disk:erase', '/dev/sdb');
  const first = formOf('disk-erase');
  places.clear();
  runAction('disk:erase', '/dev/sdb1');
  await send(first);
  assert.deepEqual(
    jobs()
      .slice(before)
      .map(([, , { disk }]) => disk),
    ['/dev/sdb'],
  );
});

test('the page follows sticks that come and go', async () => {
  connected = stick('VIDEOS', '3');
  heard.disks?.({ disks: [], lost: [] });
  await rest();
  assert.match(disksPane(), /VIDEOS/);
});
