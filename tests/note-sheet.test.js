/* global document */
import assert from 'node:assert/strict';
import { test } from 'node:test';

/** As much of a page as the sheet needs. A focused element that is taken out loses the focus first. */
class Part extends EventTarget {
  constructor() {
    super();
    Object.assign(this, { childNodes: [], dataset: {}, style: {}, parentNode: null });
  }
  setAttribute() {}
  closest() {}
  replaceChildren() {}
  append(node) {
    const from = node.parentNode;
    if (from && document.activeElement === node) {
      document.activeElement = null;
      node.dispatchEvent(new Event('blur'));
    }
    if (node.parentNode !== from) throw new Error('The node to be removed is no longer a child');
    node.parentNode = this;
  }
}

globalThis.document = Object.assign(new EventTarget(), {
  createElement: () => (document.made = new Part()),
  execCommand() {},
});
globalThis.addEventListener ??= () => {};
globalThis.getSelection = () => ({ rangeCount: 0 });
const { showNote, startSheet } = await import('../shell/src/apps/note-editor.js');

test('a sheet that is written on moves to another page with what was typed last', () => {
  const sheet = document.made;
  const [first, second] = [new Part(), new Part()];
  let note = { id: 1, text: 'before', format: 1 };
  let page = first;
  const saved = [];
  // Notes draws its window again with every change.
  startSheet((id, text) => {
    saved.push([id, text]);
    note = { ...note, text };
    showNote(page, note, false);
  });
  showNote(page, note, false);
  assert.equal(sheet.parentNode, first);

  document.activeElement = sheet;
  sheet.childNodes = [{ nodeType: 3, nodeName: '#text', data: 'after', textContent: 'after' }];
  sheet.innerHTML = 'after';
  sheet.dispatchEvent(new Event('input'));
  page = second;
  showNote(page, note, false);
  assert.equal(sheet.parentNode, second);
  assert.deepEqual(saved, [[1, 'after']]);
  assert.equal(sheet.innerHTML, 'after', 'the older text does not come back');
});
