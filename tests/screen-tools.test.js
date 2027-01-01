/** Tools that look at the screen, when the picture of it or a download comes late. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { node } from './pretend-page.js';

/** What the system tells the page: news.card and so on. */
const news = {};
globalThis.host.on = (event, listener) => (news[event] ??= []).push(listener);
/** The tools that cover the screen now. */
const open = new Set();
const known = {
  measureText: () => ({ width: 7 }),
  getImageData: (x, y, width, height) => ({
    data: new Uint8ClampedArray(4 * width * height),
    ...{ width, height },
  }),
};
const paper = new Proxy(known, { get: (own, key) => own[key] ?? (() => {}), set: () => true });
Object.assign(globalThis, { devicePixelRatio: 1, Path2D: class {} });
globalThis.document.fonts = { load: async () => [] };
let pictures = 0;
const element = () => {
  const own = node({
    getContext: () => paper,
    toDataURL: () => `data:image/png;base64,STILL${pictures}`,
    remove: () => open.delete(own),
    querySelector: () => element(),
  });
  return own;
};
globalThis.document.createElement = element;
globalThis.document.body.append = (one) => open.add(one);
globalThis.Image = class {
  naturalWidth = 8;
  naturalHeight = 8;
  async decode() {
    pictures++;
  }
};

const { runAction } = await import('../shell/src/core/actions.js');
const { initCards } = await import('../shell/src/shell/cards.js');
const { initCapture } = await import('../shell/src/shell/capture.js');
const { optionRows } = await import('../shell/src/shell/capture-paper.js');
const { capturePane } = await import('../shell/src/apps/capture-pane.js');
const { initScreenTools } = await import('../shell/src/shell/screen-tools.js');
initCards?.();
initCapture();
initScreenTools();
const { prefs } = await import('../shell/src/core/prefs.js');
const { focusWindow, windows } = await import('../shell/src/shell/windows.js');
const rest = (time) => new Promise((done) => setTimeout(done, time));

test('the color picker that is asked for twice does not stay on the screen', async () => {
  answers['capture.still'] = () => 'PICTURE';
  runAction('capture:color');
  await rest(20);
  runAction('capture:color');
  await rest(700);
  assert.equal(open.size, 0);
  // After that it opens as always.
  runAction('capture:color');
  await rest(400);
  assert.equal(open.size, 1);
  runAction('capture:color');
  await rest(20);
  assert.equal(open.size, 0);
});

test('the text that was chosen is read, and not what is there after the download', async () => {
  let finish;
  Object.assign(answers, {
    'capture.end': () => null,
    'capture.choose': () => null,
    'capture.words.state': () => false,
    'capture.words.get': () => new Promise((resolve) => (finish = resolve)),
    'capture.words': () => 'Words',
    'clipboard.put': () => null,
  });
  runAction('capture:text');
  await rest(20);
  for (const listener of news.card ?? []) listener({ event: 'chosen', area: [1, 2, 30, 40] });
  await rest(40);
  const then = `STILL${pictures}`;
  runAction('screen-text:get');
  await rest(20);
  finish();
  await rest(40);
  const [, wish] = calls.findLast(([name]) => name === 'capture.words');
  assert.equal(wish.picture, then);
  assert.equal(wish.area, undefined);
  assert.ok(calls.some(([name, text]) => name === 'clipboard.put' && text === 'Words'));
});

test('a window of the shell says that it is measured from its own display', async () => {
  answers['capture.take'] = () => ({ path: 'Pictures/a.png' });
  prefs.captureClick = prefs.notices = false;
  windows.set('notes', { element: node(), order: 0, space: 1, x: 0, y: 0, width: 9, height: 9 });
  focusWindow('notes');
  runAction('capture:window');
  await rest(20);
  const [, wish] = calls.findLast(([name]) => name === 'capture.take');
  assert.deepEqual([wish.what, wish.own], ['area', true]);
});

test('a picture of the screen is copied too, unless somebody does not want that', async () => {
  const wish = async () => {
    runAction('capture:picture');
    await rest(20);
    return calls.findLast(([name]) => name === 'capture.take')[1];
  };
  answers['capture.take'] = () => ({ path: 'Pictures/a.png', copied: true });
  const { to, copy } = await wish();
  assert.deepEqual([to, copy], ['folder', true]);
  prefs.captureCopy = false;
  assert.equal((await wish()).copy, false);
  prefs.captureCopy = true;
  const offers = () => optionRows(false).some(([, name]) => name === 'captureCopy');
  assert.ok(offers() && /captureCopy/.test(capturePane()));
  prefs.captureTo = 'clipboard';
  assert.ok(!offers() && !/captureCopy/.test(capturePane()));
  prefs.captureTo = 'folder';
  assert.ok(!optionRows(true).some(([, name]) => name === 'captureCopy'), 'films are not copied');
});

test('an area is only taken when one is there, and the tools stay until then', async () => {
  const hear = (event) => news.card.forEach((listener) => listener(event));
  const count = (wanted) => calls.filter(([name]) => name === wanted).length;
  Object.assign(answers, { 'cards.show': () => null, 'cards.hide': () => null });
  answers['capture.record'] = () => null;
  Object.assign(prefs, { captureMode: 'record-area', captureArea: [1, 2, 30, 40] });
  runAction('capture:tools');
  await rest(40);
  // The user clicked beside it, so nothing is selected on the screen any more.
  hear({ event: 'area', area: null });
  const hidden = count('cards.hide');
  hear({ event: 'key', name: 'enter' });
  await rest(20);
  assert.deepEqual([count('capture.record'), count('cards.hide')], [0, hidden]);
  hear({ event: 'area', area: [5, 6, 70, 80] });
  hear({ event: 'key', name: 'enter' });
  await rest(20);
  const [, wish] = calls.findLast(([name]) => name === 'capture.record');
  assert.deepEqual(wish.area, [5, 6, 70, 80]);
  assert.ok(count('cards.hide') > hidden);
  news.recorded.forEach((listener) => listener({ path: 'Videos/a.mp4' }));
});
