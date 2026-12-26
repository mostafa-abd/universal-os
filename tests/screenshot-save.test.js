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
const { saveAll } = await import('../shell/src/core/prefs.js');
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

test('marks that are not saved are kept when the computer turns off', async () => {
  Object.assign(answers, { 'drawing.keep': () => null, 'drawing.forget': () => null });
  answers['pictures.mark'] = () => 'a mark';
  answers['capture.save'] = () => null;
  const told = (name) => calls.filter(([one]) => one === name);
  runAction('screenshot:save');
  await rest();
  await openPicture();
  await saveAll();
  assert.equal(told('drawing.keep').length, 0, 'nothing was drawn');
  runAction('screenshot:tool', 'arrow');
  drawArrow();
  await saveAll();
  const [[, number, about, files]] = told('drawing.keep');
  assert.deepEqual([about.path, about.fileMark], ['Pictures/a.png', 'a mark']);
  assert.deepEqual(Object.keys(files), [about.layers[0].file]);
  assert.match(about.layers[0].file, /^[\d-]{1,40}\.png$/);
  // The computer stayed on, and the marks are in the file now.
  runAction('screenshot:save');
  await rest();
  assert.deepEqual(told('drawing.forget').at(-1), ['drawing.forget', number]);
  // A picture that was only copied is in no file.
  await runAction('screenshot:open', ':copied');
  await rest();
  drawArrow();
  await saveAll();
  assert.equal(told('drawing.keep').at(-1)[2].path, null);
});
