import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, mock, test } from 'node:test';
import { heard } from './pretend-page.js';

mock.timers.enable({ apis: ['setTimeout'] });
const { initMouseButtons, mouseButtonsPart } = await import('../shell/src/apps/mouse-buttons.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { prefs } = await import('../shell/src/core/prefs.js');
const { inOrder, mouseButtonName } = await import('../shell/src/data/input-actions.js');
const { inputFacts, requestFor } = await import('../shell/src/shell/input.js');

initMouseButtons();
// As in a virtual computer, whose mouse says nothing about its buttons.
inputFacts().buttons.length = 0;

const listed = () =>
  [...mouseButtonsPart().matchAll(/data-mouse-button="([^"]+)"/g)].map(([, id]) => id);
const tell = (name, event) => heard[name].forEach((listener) => listener(event));
const press = (button) => tell('pointerdown', { button, preventDefault() {} });
const choose = (id, value) => tell('change', { target: { value, dataset: { mouseButton: id } } });
const find = (button) => (runAction('mouse:find'), press(button));

beforeEach(() => Object.assign(prefs, { mouseButtons: {}, foundButtons: [], mouseKeys: {} }));

test('a button that was found stays in the list, also without any work', () => {
  find(1);
  assert.deepEqual(listed(), ['middle']);
  runAction('mouse:find');
  assert.deepEqual(listed(), ['middle'], 'while the next one is looked for');
  press(3);
  assert.deepEqual(listed(), ['middle', 'side']);
});

test('a button whose keys were not chosen yet stays, and says so', () => {
  find(1);
  prefs.foundButtons = [];
  choose('middle', 'press');
  runAction('mouse:find');
  // Whoever clicks somewhere else has not chosen any keys.
  mock.timers.tick(20_000);
  assert.deepEqual(listed(), ['middle']);
  assert.match(mouseButtonsPart(), /No keys were chosen yet/);
  assert.deepEqual(prefs.mouseButtons, {});
  choose('middle', 'copy');
  assert.doesNotMatch(mouseButtonsPart(), /No keys were chosen yet/);
  assert.deepEqual(requestFor().buttons, { middle: 'copy' });
});

test('a search that ends without a button says why that can be', () => {
  runAction('mouse:find');
  assert.doesNotMatch(mouseButtonsPart(), /No button arrived/);
  mock.timers.tick(20_000);
  assert.match(mouseButtonsPart(), /No button arrived/);
  runAction('mouse:find');
  assert.doesNotMatch(mouseButtonsPart(), /No button arrived/);
  runAction('mouse:find');
  assert.doesNotMatch(
    mouseButtonsPart(),
    /No button arrived/,
    'Cancel is no search without a result',
  );
});

test('a button that was just found asks for its work, and the others keep theirs', () => {
  find(1);
  assert.match(mouseButtonsPart(), /What should this button do\?/);
  runAction('mouse:give', 'copy middle');
  assert.doesNotMatch(mouseButtonsPart(), /What should this button do\?/);
  find(3);
  runAction('mouse:give', 'paste side');
  assert.deepEqual(requestFor().buttons, { middle: 'copy', side: 'paste' });
});

test('buttons that send keys stay as well, each with its own work', () => {
  const type = (event) =>
    tell('keydown', { preventDefault() {}, stopImmediatePropagation() {}, ...event });
  const send = (code) => {
    runAction('mouse:find');
    type({ code: 'ControlLeft', key: 'Control', ctrlKey: true });
    type({ code, key: code.at(-1).toLowerCase(), ctrlKey: true, altKey: true });
  };
  send('KeyK');
  send('KeyJ');
  assert.deepEqual(Object.keys(prefs.mouseKeys), ['⌃⌥K', '⌃⌥J']);
  runAction('mouse:give', 'copy keys ⌃⌥K');
  choose('keys ⌃⌥J', 'app');
  const { shortcuts } = requestFor();
  assert.deepEqual(shortcuts.slice(0, 2), [
    { on: '⌃⌥K', do: 'copy' },
    { on: '⌃⌥J', do: 'mouse-keys-1' },
  ]);
  runAction('mouse:forget', 'keys ⌃⌥K');
  assert.deepEqual(prefs.mouseKeys, { '⌃⌥J': 'app:files' });
});

test('every button can press any keys, and the choice is offered at once', async () => {
  const { initRecorder } = await import('../shell/src/apps/keys-recorder.js');
  const type = (event) =>
    tell('keydown', { preventDefault() {}, stopImmediatePropagation() {}, ...event });
  initRecorder();
  const offer = () =>
    mouseButtonsPart().match(/data-value="([^"]+)"[^>]*>Press Keys, Such as/)?.[1];
  const pressKeys = (letter, more = {}) => {
    type({ code: 'ControlLeft', key: 'Control', ctrlKey: true });
    type({ code: `Key${letter}`, key: letter.toLowerCase(), ctrlKey: true, ...more });
  };
  find(3);
  assert.equal(offer(), 'side');
  runAction('mouse:keys', 'side');
  assert.match(mouseButtonsPart(), /Press the keys/);
  pressKeys('C');
  assert.deepEqual(requestFor().buttons, { side: 'press:⌃C' });

  runAction('mouse:find');
  pressKeys('K', { altKey: true });
  assert.equal(offer(), 'keys ⌃⌥K');
  runAction('mouse:keys', 'keys ⌃⌥K');
  // The button itself is no answer.
  pressKeys('K', { altKey: true });
  assert.match(mouseButtonsPart(), /already sends these keys/);
  pressKeys('V');
  assert.deepEqual(prefs.mouseKeys, { '⌃⌥K': 'press:⌃V' });
  assert.deepEqual(requestFor().shortcuts[0], { on: '⌃⌥K', do: 'press:⌃V' });
});

test('a mouse can have any number of buttons', () => {
  assert.equal(mouseButtonName('middle'), 'Middle button');
  assert.equal(mouseButtonName('button-9'), 'Button 9');
  for (const id of ['button-7', 'button-65', 'button-08', 'button-9"', 'toString', 'left', ''])
    assert.equal(mouseButtonName(id), undefined, id);
  assert.deepEqual(inOrder(['button-12', 'button-9', 'side', 'x', 'middle', 'side']), [
    'middle',
    'side',
    'button-9',
    'button-12',
  ]);
  // The bridge has the same numbers.
  const bridge = readFileSync(new URL('../system/src/mouse.rs', import.meta.url), 'utf8');
  assert.match(bridge, /is_numbered\("button-8"\) && is_numbered\("button-64"\)/);
});
