import assert from 'node:assert/strict';
import { test } from 'node:test';

const listeners = {};
let next = null;
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.document = {
  addEventListener: (event, listener) => (listeners[event] = listener),
  createElement: () => ({ content: { childNodes: [next] } }),
};
const { patch } = await import('../shell/src/core/patch.js');

/** A field as the page has it: `value` is what stands there now, whatever the markup says. */
const field = (value) => ({
  ...{ nodeType: 1, nodeName: 'INPUT', dataset: {}, childNodes: [], attributes: [], value },
  ...{ isEqualNode: () => true, hasAttribute: () => false },
  matches: (selector) => selector !== 'select' && !/^\[type=/.test(selector),
});

test('what somebody writes into a field of Settings stays when Settings draws itself again', () => {
  const shown = field('');
  const draw = () => ((next = field('')), patch({ childNodes: [shown] }, ''));
  globalThis.document.activeElement = shown;
  shown.value = 'Call Lina';
  listeners.input?.({ target: shown });
  draw();
  assert.equal(shown.value, 'Call Lina');
  // Once it was read, the markup has the last word again: a name was added, and the field is empty.
  listeners.change?.({ target: shown });
  draw();
  assert.equal(shown.value, '');
});

test('a time that is typed part by part stays until the field is left', () => {
  const clock = (value) => ({ ...field(value), matches: (selector) => selector !== 'select' });
  const shown = clock('21:00');
  const draw = () => ((next = clock('21:00')), patch({ childNodes: [shown] }, ''));
  globalThis.document.activeElement = shown;
  // The first digit of 23:30 is a time already, so the field tells it as a change.
  shown.value = '02:00';
  listeners.input({ target: shown });
  listeners.change({ target: shown });
  draw();
  assert.equal(shown.value, '02:00');
  // With only the hour, it has no value and tells nothing.
  listeners.focusout?.({ target: shown });
  Object.assign(shown, { value: '', validity: { badInput: true } });
  draw();
  assert.equal(shown.value, '');
  shown.validity.badInput = false;
  draw();
  assert.equal(shown.value, '21:00');
});
