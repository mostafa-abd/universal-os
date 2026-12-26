import assert from 'node:assert/strict';
import { test } from 'node:test';

/** Just enough of a page for windows without a look. */
const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [] },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  ...{ querySelector: () => node(), querySelectorAll: () => [], getAnimations: () => [] },
});
Object.assign(globalThis, {
  ...{ innerWidth: 1200, innerHeight: 800, CSS: { supports: () => false } },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  ...{ addEventListener() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {} },
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
  document: { ...node(), body: node(), documentElement: node(), createElement: node },
});
const { setPref } = await import('../shell/src/core/prefs.js');
const { addSpace, currentSpace, spaces } = await import('../shell/src/shell/spaces.js');
const { closeApp, openInPlace, openWindow, switchSpace } =
  await import('../shell/src/shell/windows.js');
setPref('reduceMotion', true);

test('an app in full screen that is closed from another desktop leaves the person there', () => {
  openWindow('notes');
  openInPlace('notes', 'full');
  const full = currentSpace();
  assert.notEqual(full, 1);
  const second = addSpace();
  switchSpace(second);
  closeApp('notes');
  assert.equal(currentSpace(), second);
  assert.ok(!spaces.some(({ id }) => id === full), 'its space is gone');
  // Closed in its own space, the desktop behind it is there.
  openWindow('notes');
  openInPlace('notes', 'full');
  closeApp('notes');
  assert.equal(currentSpace(), second);
});
