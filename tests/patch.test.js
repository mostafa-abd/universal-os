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
  matches: (selector) => selector !== 'select',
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
