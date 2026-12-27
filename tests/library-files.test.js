/** Photos and Music, and files that change in Files while their windows are open. */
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
    /\.(edit-frame|mark-text)$/.test(selector) ? null : node(),
  addEventListener: (event, listener) => (heard[event] ??= []).push(listener),
};

const missing = (path) => {
  if (!at(path)) throw new Error('This item no longer exists');
};
Object.assign(answers, {
  'files.picture': () => 'AAAA',
  'pictures.mark': (path) => (missing(path), 'a mark'),
  'pictures.save': (path) => (missing(path), 'a mark'),
  'pictures.changed': () => false,
  'files.collect': (folder, kind) =>
    kind === 'picture'
      ? names(folder)
          .filter((name) => name.endsWith('.png'))
          .map((name) => ({ path: `${folder}/${name}`, name, kind, bytes: 4, modified: 1 }))
      : [],
  'pictures.add': (folder, name) => {
    const { items } = at(folder);
    const free = items[`${name}.png`] ? `${name} 2.png` : `${name}.png`;
    items[free] = { bytes: 4 };
    return `${folder}/${free}`;
  },
});
at('Pictures').items = { 'Boat.png': { bytes: 4 }, 'Cat.png': { bytes: 4 } };

const { music } = await import('../shell/src/apps/music.js');
const { photos } = await import('../shell/src/apps/photos.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { lostAtEnd, prefs, saveAll } = await import('../shell/src/core/prefs.js');
const files = await import('../shell/src/data/folders.js');
const { loadVaults } = await import('../shell/src/data/vaults.js');
const { tabStates } = await import('../shell/src/shell/tabs.js');
const { closeWindow, openWindow, setAppRenderer, windows } =
  await import('../shell/src/shell/windows.js');
// Nobody looks at it, so nothing is painted.
const apps = { music, photos };
setAppRenderer((id) => (apps[id] ? { ...apps[id].render(), ready() {} } : { body: '' }));
prefs.notices = false;
const mark = await answers['pictures.mark']?.('Pictures/Cat.png');
prefs.photoEdit = { path: 'Pictures/Cat.png', mark, edit: { look: 'mono' } };
photos.init();
const rest = () => new Promise((resolve) => setTimeout(resolve, 40));
const open = () => tabStates('photos').map(({ state }) => state.open);
const rename = async (path, name) => {
  await files.refreshFolders('pictures');
  await files.renameItem(await files.findByPath(path), name);
  await rest();
};

test('changes to a picture that are not saved are there again after a restart', async () => {
  // The desktop can stop again while they come back.
  await saveAll();
  assert.equal(prefs.photoEdit?.path, 'Pictures/Cat.png');
  // Somebody was faster and wants to change another picture.
  runAction('photos:edit', 'Pictures/Boat.png');
  await rest();
  assert.deepEqual(open(), ['Pictures/Cat.png']);
  // It can also stop suddenly, a moment after they are back.
  assert.equal(prefs.photoEdit?.path, 'Pictures/Cat.png');
  // The computer turns off once more.
  await saveAll();
  assert.equal(prefs.photoEdit.path, 'Pictures/Cat.png');
  assert.equal(prefs.photoEdit.edit.look, 'mono');
  assert.deepEqual(lostAtEnd(), []);
  // In a folder with a password they are not kept, and a question about the end says so.
  const lock = (folders) => {
    answers['vault.list'] = () => ({ here: true, folders, work: null });
    return loadVaults();
  };
  await lock([{ path: 'Pictures', state: 'open' }]);
  assert.match(lostAtEnd().join(), /“Cat.png” are not saved/);
  await lock([]);
  // Whoever saves them after all does not get them back later.
  await runAction('photos:save');
  assert.equal(prefs.photoEdit, null);
});

test('changes to a picture are kept while somebody makes them, in case the desktop stops', async (t) => {
  await runAction('photos:edit', 'Pictures/Cat.png');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  runAction('photos:look', 'mono');
  assert.equal(prefs.photoEdit, null);
  runAction('photos:look', 'sepia');
  t.mock.timers.tick(5000);
  assert.equal(prefs.photoEdit?.edit.look, 'sepia');
  // One step back is a change too, and with the first one nothing is left to keep.
  runAction('photos:undo');
  t.mock.timers.tick(5000);
  assert.equal(prefs.photoEdit.edit.look, 'mono');
  runAction('photos:undo');
  t.mock.timers.tick(5000);
  assert.equal(prefs.photoEdit, null);
  // What was saved does not come back.
  runAction('photos:look', 'noir');
  await runAction('photos:save');
  t.mock.timers.tick(5000);
  assert.equal(prefs.photoEdit, null);
});

test('a picture with another name stays open, a favorite and in its album', async () => {
  prefs.photoAlbums = [{ id: 1, name: 'Sea', paths: ['Pictures/Cat.png', 'Pictures/Boat.png'] }];
  prefs.favoritePhotos = ['Pictures/Boat.png'];
  await runAction('photos:open', 'Pictures/Boat.png');
  await rest();
  await rename('Pictures/Boat.png', 'Ship.png');
  assert.deepEqual(prefs.photoAlbums[0].paths, ['Pictures/Cat.png', 'Pictures/Ship.png']);
  assert.deepEqual(prefs.favoritePhotos, ['Pictures/Ship.png']);
  assert.deepEqual(open(), ['Pictures/Ship.png']);
  runAction('photos:show', '');
  assert.match(photos.render().body, /Ship\.png/);
});

test('Photos shows a picture that came while Files was in front', async () => {
  openWindow('files');
  at('Pictures').items['Late.png'] = { bytes: 4 };
  openWindow('photos');
  await rest();
  assert.match(photos.render().body, /Late\.png/);
});

test('changes go into the file with its new name', async () => {
  const saved = [];
  const { 'pictures.save': save } = answers;
  answers['pictures.save'] = (path) => (saved.push(path), save(path));
  await runAction('photos:open', 'Pictures/Ship.png');
  await runAction('photos:edit');
  runAction('photos:look', 'mono');
  await rename('Pictures/Ship.png', 'Ferry.png');
  await runAction('photos:save');
  assert.deepEqual(saved, ['Pictures/Ferry.png']);
  assert.deepEqual(open(), ['Pictures/Ferry.png']);
});

test('changes are kept in a new file when the old one was deleted', async () => {
  await runAction('photos:edit');
  runAction('photos:look', 'mono');
  delete at('Pictures').items['Ferry.png'];
  await runAction('photos:save');
  assert.ok(at('Pictures').items['Ferry.png']);
});

test('a text that is being typed on a picture keeps the window from closing', async () => {
  await runAction('photos:edit');
  const { document } = globalThis;
  const { querySelector: find } = document;
  let field = { ...node(), value: 'صباح الخير', place: [40, 30], remove: () => (field = null) };
  document.querySelector = (selector) => (selector.endsWith('.mark-text') ? field : find(selector));
  closeWindow('photos');
  document.querySelector = find;
  assert.ok(windows.has('photos'));
  assert.equal(field, null);
  await runAction('photos:save');
});

test('another picture opens in a tab of its own while one is changed', async () => {
  await runAction('photos:edit');
  await runAction('photos:open', 'Pictures/Cat.png');
  assert.deepEqual(open(), ['Pictures/Ferry.png', 'Pictures/Cat.png']);
});

test('Music shows a song that came while Files was in front', async () => {
  let all = [];
  Object.assign(answers, { 'songs.all': () => all, 'songs.about': () => [] });
  music.init();
  openWindow('music');
  await rest();
  assert.match(music.render().body, /No Music Yet/);
  openWindow('files');
  all = [{ path: 'Music/Sea.mp3', size: 4, modified: 1 }];
  openWindow('music');
  await rest();
  assert.doesNotMatch(music.render().body, /No Music Yet/);
});

test('Office shows a document that came while it was closed', async () => {
  const { office } = await import('../shell/src/data/office.js');
  const { officeHome } = await import('../shell/src/apps/office.js');
  answers['office.status'] = () => ({ apps: ['pdf'], version: '1' });
  answers['office.recent'] = () => [];
  officeHome.init();
  openWindow('office');
  officeHome.render();
  await rest();
  assert.deepEqual([office.loaded, office.documents], [true, []]);
  closeWindow('office');
  const plan = { name: 'Plan.pdf', path: 'Documents/Plan.pdf', app: 'pdf', modified: 1 };
  answers['office.recent'] = () => [plan];
  openWindow('office');
  await rest();
  assert.deepEqual(office.documents, [plan]);
});

test('a picture can be saved as another size in its own place', async () => {
  const { convert } = await import('../shell/src/apps/photo-export.js');
  const { 'files.picture': read } = answers;
  answers['files.picture'] = (path) => (missing(path), read(path));
  const wish = { format: 'png', longest: 800, quality: 0.9 };
  const place = { folder: 'Pictures', name: 'Cat', replaces: 'Pictures/Cat.png' };
  await convert(['Pictures/Cat.png'], wish, place);
  assert.ok(at('Pictures').items['Cat.png']);
  // One that cannot be read leaves the file that it was to replace.
  answers['files.picture'] = () => {
    throw new Error('It cannot be read');
  };
  calls.length = 0;
  await convert(['Pictures/Ferry.png'], wish, place);
  assert.ok(at('Pictures').items['Cat.png']);
  assert.ok(!calls.some(([name]) => name === 'files.trash'));
});

test('a full disk leaves the file that was to be replaced', async () => {
  const { convert } = await import('../shell/src/apps/photo-export.js');
  const { 'files.picture': read, 'pictures.add': add } = answers;
  answers['files.picture'] = () => 'AAAA';
  answers['pictures.add'] = () => {
    throw new Error('There is no more room on this disk');
  };
  const place = { folder: 'Pictures', name: 'Cat', replaces: 'Pictures/Cat.png' };
  await convert(['Pictures/Ferry.png'], { format: 'png', longest: 800, quality: 0.9 }, place);
  Object.assign(answers, { 'files.picture': read, 'pictures.add': add });
  assert.ok(at('Pictures').items['Cat.png']);
});

test('Quick Look knows its keys on an Arabic keyboard', async () => {
  const { quickLookKey } = await import('../shell/src/apps/quick-look.js');
  assert.ok(quickLookKey({ key: 'غ', code: 'KeyY', ctrlKey: true, target: {} }));
  assert.ok(!quickLookKey({ key: 'ش', code: 'KeyA', target: {} }));
});
