/** Settings > Disks: another stick must not take the place of the one that was asked about. */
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
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  addEventListener: (event, listener) => (listeners[event] ??= []).push(listener),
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
const send = async (form) => {
  const target = { ...node(), dataset: { form, disk: '/dev/sdb' } };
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
  await send('disk-erase');
  assert.deepEqual(jobs(), []);
  // Asked about anew, it is.
  runAction('disk:erase', '/dev/sdb1');
  await send('disk-erase');
  assert.equal(jobs().length, 1);
});

test('the page follows sticks that come and go', async () => {
  connected = stick('VIDEOS', '3');
  heard.disks?.({ disks: [], lost: [] });
  await rest();
  assert.match(disksPane(), /VIDEOS/);
});
