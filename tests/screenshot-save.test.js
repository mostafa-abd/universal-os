/** Drawing on a screenshot while it is being saved, and closing it while a text is written. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawn, found, node } from './pretend-page.js';

const inked = [];
const paper = new Proxy(
  {},
  {
    get:
      (_, name) =>
      (...values) => {
        inked.push([name, ...values]);
        return { width: 1 };
      },
    set: () => true,
  },
);
let canvas = null;
globalThis.document.createElement = (tag) => {
  const listeners = {};
  const own = node({
    listeners,
    ...{ getContext: () => paper, setPointerCapture() {} },
    addEventListener: (event, listener) => (listeners[event] = listener),
    toBlob: (done) => done({}),
  });
  if (tag === 'canvas' && !canvas) canvas = own;
  return own;
};
globalThis.devicePixelRatio = 1;
globalThis.Image = class {
  width = 100;
  height = 100;
  async decode() {}
};
globalThis.FileReader = class {
  result = 'data:image/png;base64,NEW';
  readAsDataURL() {
    setTimeout(() => this.onload());
  }
};

const { runAction } = await import('../shell/src/core/actions.js');
const { closeWindow } = await import('../shell/src/shell/windows.js');
const { screenshot } = await import('../shell/src/apps/screenshot.js');
screenshot.init();
const rest = (time = 20) => new Promise((done) => setTimeout(done, time));
const asks = () => drawn.filter((html) => /Save your drawing/.test(html)).length;
const FIELD = '[data-window="screenshot"] .mark-text';
found[FIELD] = null;

function drawArrow() {
  const at = (clientX, clientY) => ({ button: 0, pointerId: 1, clientX, clientY });
  canvas.listeners.pointerdown(at(5, 5));
  canvas.listeners.pointermove(at(80, 80));
  canvas.listeners.pointerup(at(80, 80));
}
async function openPicture() {
  canvas = null;
  await runAction('screenshot:open', 'Pictures/a.png');
  await rest();
}

test('what is drawn while the picture is being saved is not taken for saved', async () => {
  let finish;
  answers['capture.read'] = () => 'OLD';
  answers['capture.save'] = () => new Promise((done) => (finish = done));
  await openPicture();
  drawArrow();
  runAction('screenshot:save');
  await rest();
  assert.ok(calls.some(([name]) => name === 'capture.save'));
  drawArrow();
  finish();
  await rest();
  const before = asks();
  runAction('screenshot:back');
  await rest();
  assert.equal(asks(), before + 1);
  // Everything is in the file after the next time.
  runAction('screenshot:save');
  await rest();
  finish();
  await rest();
  runAction('screenshot:back');
  await rest();
  assert.equal(asks(), before + 1);
});

test('an Arabic text begins where it was clicked, and stays there on the picture', async () => {
  await openPicture();
  runAction('screenshot:tool', 'text');
  const { createElement } = globalThis.document;
  let field = null;
  globalThis.document.createElement = (tag) => (field = createElement(tag));
  canvas.listeners.pointerdown({ button: 0, clientX: 70, clientY: 40 });
  globalThis.document.createElement = createElement;
  Object.assign(field, { offsetWidth: 50, value: 'مرحبًا' });
  field.listeners.input();
  assert.equal(field.style.left, '20px');
  found[FIELD] = field;
  field.remove = () => (found[FIELD] = null);
  inked.length = 0;
  runAction('screenshot:tool', 'text');
  const [, , x] = inked.find(([name]) => name === 'fillText');
  assert.ok(x > 0 && x <= canvas.width, `${x} is on the picture`);
  answers['capture.save'] = () => null;
  runAction('screenshot:save');
  await rest();
});

test('a text that is still being written is asked about before the window closes', async () => {
  await openPicture();
  found[FIELD] = node({
    value: 'Look here',
    place: [10, 10],
    remove: () => (found[FIELD] = null),
  });
  const before = asks();
  closeWindow('screenshot');
  await rest();
  assert.equal(asks(), before + 1);
});
