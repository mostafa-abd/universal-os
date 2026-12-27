/** Drawing and a picture whose file was deleted while it was open. */
import { answers, at, calls, names } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const heard = {};
/** A canvas whose brush takes everything and paints nothing. */
const ink = () =>
  new Proxy(
    { getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w }) },
    { get: (own, key) => own[key] ?? (() => ({})), set: () => true },
  );
const node = () => ({
  ...{ style: {}, dataset: {}, hidden: true, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, removeAttribute() {} },
  ...{
    focus() {},
    blur() {},
    select() {},
    animate: () => ({ finished: Promise.resolve() }),
    getAnimations: () => [],
  },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  ...{ toggleAttribute() {}, contains: () => false, closest: () => null, scrollTo() {} },
  ...{ querySelector: () => node(), querySelectorAll: () => [], value: '', children: [] },
  ...{ setSelectionRange() {}, replaceChildren() {}, prepend() {}, width: 8, height: 8 },
  getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 100, height: 100 }),
  getContext: ink,
  toBlob: (give, type) => give(new Blob([new Uint8Array(4)], { type })),
});
let dialog = '';
const layer = {
  ...node(),
  set innerHTML(html) {
    dialog = html;
  },
};
const fileName = node();
const frame = {
  ...node(),
  querySelector: (selector) => (selector === '[name="name"]' ? fileName : node()),
};
class Watcher {
  observe() {}
  disconnect() {}
}
class Sheet {
  constructor(width, height) {
    Object.assign(this, { width, height });
  }
  getContext = () => (this.ink ??= ink());
  convertToBlob = async ({ type } = {}) => new Blob([new Uint8Array(4)], { type });
}
class Reader {
  readAsDataURL() {
    this.result = 'data:,AAAA';
    queueMicrotask(this.onload);
  }
}
Object.assign(globalThis, {
  FileReader: Reader,
  OffscreenCanvas: Sheet,
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
  createImageBitmap: async () => ({ ...node(), close() {} }),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame() {},
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  querySelector: (selector) =>
    // Nobody writes a text into the picture.
    selector === '.draw-field'
      ? null
      : ({ '#layer': layer, '#layer > .dialog': frame, '.file-dialog': frame }[selector] ?? node()),
  addEventListener: (event, listener) => (heard[event] ??= []).push(listener),
};

let mark = 'a mark';
const missing = (path) => {
  if (!at(path)) throw new Error('This item no longer exists');
};
const tell = (event, news) => globalThis.host.listeners[event].forEach((listen) => listen(news));
globalThis.host.listeners = {};
globalThis.host.on = (event, listen) => (globalThis.host.listeners[event] ??= []).push(listen);
Object.assign(answers, {
  'files.picture': () => 'AAAA',
  'pictures.mark': (path) => (missing(path), mark),
  'pictures.save': (path) => (missing(path), 'a mark'),
  'pictures.add': (folder, name) => {
    at(folder).items[`${name}.png`] = { bytes: 4 };
    return `${folder}/${name}.png`;
  },
  'drawing.kept': () => [],
  'drawing.keep': () => null,
  'drawing.forget': () => null,
});
at('Pictures').items['Boat.png'] = { bytes: 4 };

const { drawing } = await import('../shell/src/apps/drawing.js');
const { followSize } = await import('../shell/src/apps/drawing-panels.js');
const { initEditorDialogs } = await import('../shell/src/apps/editor-dialogs.js');
const { initFileDialog } = await import('../shell/src/apps/file-dialog.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { closeWindow, setAppRenderer } = await import('../shell/src/shell/windows.js');
const { lostAtEnd, prefs, saveAll } = await import('../shell/src/core/prefs.js');
const { loadVaults } = await import('../shell/src/data/vaults.js');
prefs.notices = false;
// Nobody looks at it, so nothing is painted.
setAppRenderer(() => ({ ...drawing.render(), ready() {} }));
drawing.init();
initFileDialog();
initEditorDialogs(() => {});
const rest = () => new Promise((resolve) => setTimeout(resolve, 40));

test('the size of the first drawing follows what was chosen, before any picture is open', () => {
  const field = (value) => ({ value });
  const [width, height, preset] = [field('1280'), field('800'), field('1080 1080')];
  const box = { ...node(), elements: { width, height, preset } };
  preset.closest = () => box;
  followSize({ target: preset });
  assert.deepEqual([width.value, height.value], ['1080', '1080']);
  Object.assign(width, { value: '500', closest: () => box });
  followSize({ target: width });
  assert.equal(preset.value, '', 'it is a custom size now');
});

test('a picture that another program changed is read again when it is opened again', async () => {
  const count = () => calls.filter(([name]) => name === 'files.picture').length;
  runAction('drawing:open', 'Pictures/Boat.png');
  await rest();
  mark = 'another mark';
  const before = count();
  runAction('drawing:open', 'Pictures/Boat.png');
  await rest();
  assert.equal(count(), before + 1);
  assert.match(drawing.render().heading, /Boat\.png/);
});

test('a picture whose file was deleted can be saved under the same name', async () => {
  runAction('drawing:open', 'Pictures/Boat.png');
  await rest();
  assert.match(drawing.render().heading, /Boat\.png/);
  delete at('Pictures').items['Boat.png'];
  runAction('drawing:save-as');
  await rest();
  assert.match(dialog, /Save As:/);
  fileName.value = 'Boat.png';
  const target = { dataset: { form: 'file-dialog' } };
  heard.submit.forEach((listener) => listener({ target, preventDefault() {} }));
  await rest();
  assert.deepEqual(names('Pictures'), ['Boat.png']);
});

test('of two drawings that were not saved, the other one comes when the first is closed', async () => {
  const kept = (number, name) => {
    const layers = [{ file: `${number}-1.png`, name: 'Layer 1', isActive: true }];
    return { number, name, path: null, width: 8, height: 8, paper: null, layers };
  };
  answers['drawing.kept'] = () => [kept(1, 'First'), kept(2, 'Second')];
  answers['drawing.read'] = () => 'AAAA';
  tell('vault', { opened: 'Documents/Secret' });
  await rest();
  closeWindow('drawing');
  await rest();
  assert.match(drawing.render().heading, /Second/);
  // Nobody wants this one.
  answers['drawing.kept'] = () => [kept(1, 'First')];
  closeWindow('drawing');
  await rest();
  runAction('editor:answer', 'drop');
  await rest();
  assert.match(drawing.render().heading, /First/);
});

test('the copy of a layer is named like every other copy', () => {
  runAction('drawing:layer-copy');
  assert.match(drawing.render().body, /Copy of /);
});

test('a drawing whose folder was locked while it was open is named before the end', async () => {
  const lock = (state) => {
    answers['vault.list'] = () => ({
      here: true,
      folders: [{ path: 'Pictures', state }],
      work: null,
    });
    return loadVaults();
  };
  runAction('editor:answer', 'drop');
  runAction('drawing:open', 'Pictures/Boat.png');
  await rest();
  runAction('editor:answer', 'drop');
  await rest();
  assert.match(drawing.render().heading, /Boat/);
  await lock('open');
  runAction('drawing:layer-copy');
  assert.deepEqual(lostAtEnd(), [], 'it is kept in its folder at the end');
  await saveAll();
  await lock('locked');
  assert.deepEqual(lostAtEnd(), [], 'it was kept before');
  answers['drawing.keep'] = () => {
    throw new Error('This folder is locked');
  };
  runAction('drawing:layer-copy');
  await saveAll();
  assert.deepEqual(lostAtEnd(), ['The changes to “Boat.png” are not saved, and will be lost.']);
});

test('at the end a drawing is kept as it is then, also while it is being written', async () => {
  answers['vault.list'] = () => ({ here: true, folders: [], work: null });
  await loadVaults();
  let written;
  const kept = () => calls.filter(([name]) => name === 'drawing.keep').map((all) => all[2].layers);
  answers['drawing.keep'] = () => new Promise((resolve) => (written = resolve));
  runAction('drawing:layer-copy');
  const first = saveAll();
  await rest();
  const before = kept().length;
  // Somebody goes on, and only then turns the computer off.
  runAction('drawing:layer-copy');
  const end = saveAll();
  await rest();
  answers['drawing.keep'] = () => null;
  written(null);
  await Promise.all([first, end]);
  assert.equal(kept().length, before + 1);
  assert.equal(kept().at(-1).length, kept().at(-2).length + 1);
  assert.deepEqual(lostAtEnd(), []);
});
