/** The panel for emoji and copied items, as somebody uses it with the keyboard. */
import { answers, calls } from './pretend-home.js';
import { drawn, found, heard, node } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const news = {};
globalThis.host.on = (event, listen) => (news[event] ??= []).push(listen);
const copy = (id) => ({ id, kind: 'text', text: `Copy ${id}`, length: 6, names: [] });
let list = [copy(3), copy(2), copy(1)];
Object.assign(answers, {
  'clipboard.keep': () => null,
  'clipboard.list': () => list,
  'clipboard.paste': () => null,
  paste: () => null,
});
const words = node({ id: 'insert-words', closest: () => null });
words.closest = (selector) => (selector === '.insert-panel' ? words : null);
Object.assign(found, { '#insert-words': words, '#layer': node({ hidden: true }) });
const { initInsertPanel } = await import('../shell/src/shell/insert-panel.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { prefs } = await import('../shell/src/core/prefs.js');
prefs.notices = false;
initInsertPanel();
const rest = () => new Promise((resolve) => setTimeout(resolve, 10));
const press = (key, more) => {
  const event = { key, target: words, preventDefault: () => (event.isTaken = true), ...more };
  heard.keydown.forEach((listen) => listen(event));
  return event;
};

test('the mark of the clipboard stays on its item when another one is copied', async () => {
  await runAction('insert:copies');
  await rest();
  press('ArrowDown');
  const marked = () =>
    /class="copy selected" data-copy="(\d+)"/.exec(
      drawn.findLast((html) => html.includes('data-copy')),
    )[1];
  assert.equal(marked(), '2');
  list = [copy(4), ...list];
  news.clipboard.forEach((listen) => listen());
  await rest();
  assert.equal(marked(), '2');
  // When its item is gone, the next one has the mark.
  list = list.filter(({ id }) => id !== 2);
  news.clipboard.forEach((listen) => listen());
  await rest();
  assert.equal(marked(), '1');
  press('Enter');
  await rest();
  assert.equal(calls.findLast(([name]) => name === 'clipboard.paste')[1], 1);
});

test('what was taken with Shift goes in when the panel is closed, and only once', async () => {
  const written = [];
  const field = node({ selectionStart: 0, selectionEnd: 0 });
  field.closest = (selector) => (selector.startsWith('textarea') ? field : null);
  globalThis.getSelection = () => ({ rangeCount: 0 });
  Object.assign(globalThis.document, {
    activeElement: field,
    execCommand: (name, _, text) => written.push(text),
  });
  const layer = (found['#layer'] = node({ hidden: true }));
  const click = (target, shiftKey = false) => {
    const event = { target, shiftKey, stopPropagation: () => (event.isTaken = true) };
    heard.click.forEach((listen) => listen(event));
    return event;
  };
  const take = (sign) => {
    click(words, true);
    runAction('insert:sign', sign);
  };
  const open = async () => {
    layer.hidden = true;
    await runAction('insert:emoji');
    layer.hidden = false;
  };
  await open();
  assert.ok(!press('Escape').isTaken, 'with nothing taken, it only closes');
  await open();
  take('🍕');
  take('🍋');
  assert.deepEqual(written, []);
  assert.ok(press('Escape').isTaken);
  assert.deepEqual(written, ['🍕🍋']);
  await open();
  take('🍎');
  layer.id = 'layer';
  assert.ok(click(layer).isTaken);
  assert.deepEqual(written, ['🍕🍋', '🍎']);
  await open();
  take('🍓');
  runAction('insert:emoji');
  assert.deepEqual(written, ['🍕🍋', '🍎', '🍓']);
  await open();
  assert.ok(!click(layer).isTaken);
  assert.equal(written.length, 3);
});
