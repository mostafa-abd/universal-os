/** A right click on the menu bar offers to hide it, and does what it says. */
import './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { runAction } = await import('../shell/src/core/actions.js');
const { prefs } = await import('../shell/src/core/prefs.js');
const { barItems } = await import('../shell/src/shell/bar-items.js');
const { initMenuBar } = await import('../shell/src/shell/menu-bar.js');

test('it has the bar, the dock and the settings of the bar', () => {
  const html = barItems();
  for (const part of ['bar:toggle-hide', 'dock:toggle-hide', 'settings:open', 'menu-bar'])
    assert.ok(html.includes(part), part);
});

test('hiding the bar is a switch, and the menu shows its state', () => {
  initMenuBar();
  const before = barItems();
  runAction('bar:toggle-hide');
  assert.equal(prefs.barHide, true);
  assert.notEqual(barItems(), before);
  runAction('bar:toggle-hide');
  assert.equal(prefs.barHide, false);
  assert.equal(barItems(), before);
});
