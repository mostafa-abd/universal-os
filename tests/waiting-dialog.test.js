/** A dialog in which somebody types, and a panel that a key opens above it. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

/** As much of a page as the layer needs. Markup becomes one element with its first class. */
class Element {
  constructor(name = '') {
    Object.assign(this, {
      name,
      dataset: {},
      style: { setProperty() {}, getPropertyValue: () => '' },
      childNodes: [],
      parent: null,
      hidden: false,
    });
    const classes = new Set();
    this.classList = {
      add: (one) => classes.add(one),
      contains: (one) => classes.has(one),
      toggle: (one, isOn) => (isOn ? classes.add(one) : classes.delete(one)),
    };
  }
  set className(name) {
    this.name = name;
  }
  set innerHTML(html) {
    this.replaceChildren(
      ...(html
        ? [
            Object.assign(new Element(/class="([\w-]+)/.exec(html)?.[1]), {
              isForm: html.startsWith('<form'),
            }),
          ]
        : []),
    );
  }
  replaceChildren(...list) {
    for (const one of this.childNodes) one.parent = null;
    this.childNodes = [];
    this.append(...list);
  }
  append(...list) {
    for (const one of list) {
      if (one.parent) one.parent.childNodes = one.parent.childNodes.filter((node) => node !== one);
      one.parent = this;
      this.childNodes.push(one);
    }
  }
  get isConnected() {
    return layer.contains(this);
  }
  contains(one) {
    return one === this || Boolean(one?.parent && this.contains(one.parent));
  }
  querySelector(selector) {
    const all = this.childNodes.flatMap((node) => [node, ...node.childNodes]);
    return (
      all.find(({ name }) => `.${name}` === selector) ?? (this === layer ? null : new Element())
    );
  }
  querySelectorAll() {
    return [];
  }
  replaceWith() {}
  closest() {
    return null;
  }
  removeAttribute() {}
  /** The page is in Arabic. */
  getAttribute() {
    return 'جارٍ التحضير';
  }
  setAttribute() {}
  addEventListener() {}
  focus() {
    globalThis.document.activeElement = this;
  }
}
const heard = {};
globalThis.host.on = (event, listener) => (heard[event] ??= []).push(listener);
const tell = (event, news) => heard[event].forEach((listener) => listener(news));
const layer = Object.assign(new Element('layer'), { hidden: true });
class Watcher {
  observe() {}
}
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false, escape: (text) => text }, innerWidth: 1200, innerHeight: 800 },
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  addEventListener() {},
});
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.document = {
  ...{ documentElement: new Element(), body: new Element() },
  querySelectorAll: () => [],
  activeElement: null,
  createElement: () => new Element(),
  addEventListener() {},
  querySelector(selector) {
    if (selector === '#layer') return layer;
    if (selector === '#layer .pair-dialog') return layer.childNodes[0];
    if (selector.startsWith('#layer > '))
      return (
        layer.childNodes.find(
          (one) =>
            `#layer > .${one.name}` === selector || (selector === '#layer > form' && one.isForm),
        ) ?? null
      );
    return /^(#layer|\.dialog|\.stand)/.test(selector)
      ? null
      : Object.assign(new Element(), { hidden: true });
  },
};
Object.assign(answers, {
  ...{ 'apps.list': () => [], 'wine.list': () => [], 'android.list': () => [] },
});
const { closeLayer, closeLayers, layerIsOpen, openLayer } =
  await import('../shell/src/shell/overlays.js');

const typeInDialog = () => {
  openLayer('<form class="dialog"></form>', { dim: true });
  const dialog = layer.childNodes[0];
  const field = new Element('field');
  dialog.append(field);
  field.value = 'Bring the old pictures';
  field.focus();
  return { dialog, field };
};

test('it comes back with everything that was typed', () => {
  const { dialog, field } = typeInDialog();
  openLayer('<div class="insert-panel"></div>', { above: true });
  assert.equal(layer.childNodes[0].name, 'insert-panel');
  assert.ok(layer.contains(dialog), 'whoever asked still finds the dialog');
  assert.ok(!layer.classList.contains('dim'));
  closeLayer();
  assert.deepEqual(layer.childNodes, [dialog]);
  assert.ok(layer.classList.contains('dim') && layerIsOpen());
  assert.equal(globalThis.document.activeElement, field);
  closeLayer();
  assert.ok(!layerIsOpen());
});

test('one panel after another leaves it there', () => {
  const { dialog } = typeInDialog();
  openLayer('<div class="spotlight"></div>', { above: true });
  openLayer('<div class="insert-panel"></div>', { above: true });
  closeLayer();
  assert.deepEqual(layer.childNodes, [dialog]);
  closeLayer();
});

test('the lock closes both, and another dialog takes the place of the first', () => {
  typeInDialog();
  openLayer('<div class="spotlight"></div>', { above: true });
  closeLayers();
  assert.ok(!layerIsOpen());
  typeInDialog();
  openLayer('<div class="dialog"></div>');
  closeLayer();
  assert.ok(!layerIsOpen());
});

test('an app that is ready or fails minutes later does not take the dialog away', async () => {
  const { store } = await import('../shell/src/apps/store.js');
  const { runAction, registerActions } = await import('../shell/src/core/actions.js');
  const { prefs } = await import('../shell/src/core/prefs.js');
  const { initInstaller } = await import('../shell/src/apps/installer.js');
  registerActions({ 'layer:close': closeLayer });
  initInstaller();
  store.init();
  let answer;
  Object.assign(answers, {
    'store.plan': () => null,
    'apps.install': (name) =>
      new Promise((resolve, reject) => (answer = name.includes('gimp') ? reject : resolve)),
  });
  const until = async (isSo) => {
    for (let i = 0; i < 200 && !isSo(); i++) await new Promise((done) => setTimeout(done, 10));
    assert.ok(isSo());
  };
  const asked = (name) => calls.some((one) => one[0] === 'apps.install' && one[1].includes(name));
  prefs.notices = false;
  prefs.favourites = { gimp: { id: 'gimp' }, krita: { id: 'krita' } };
  const all = runAction('store:get-all');
  await until(() => asked('krita'));
  const { dialog } = typeInDialog();
  answer();
  // The next one begins.
  await until(() => asked('gimp'));
  assert.deepEqual(layer.childNodes, [dialog]);
  answer(new Error('There is no internet'));
  await all;
  assert.equal(layer.childNodes.length, 2, 'it says what went wrong');
  closeLayer();
  assert.deepEqual(layer.childNodes, [dialog]);
  closeLayer();
});

test('a device that asks to connect lets the dialog wait', async () => {
  const { initPairing } = await import('../shell/src/apps/pair-device.js');
  const ask = (news) => tell('pairing', news);
  initPairing(() => 'Phone');
  const { dialog } = typeInDialog();
  ask({ address: '00:11', allow: true });
  assert.ok(layer.contains(dialog) && layer.childNodes[0] !== dialog);
  // It asks for something else, and then it is done.
  ask({ address: '00:11', same: '123456' });
  ask({ address: '00:11', end: true });
  assert.deepEqual(layer.childNodes, [dialog]);
  closeLayer();
});

test('what waits for a program closes when it is there, in every language', async () => {
  const { initWindowsPrograms } = await import('../shell/src/apps/windows-programs.js');
  const { initAndroidApps } = await import('../shell/src/apps/android-apps.js');
  const { runAction } = await import('../shell/src/core/actions.js');
  initWindowsPrograms();
  initAndroidApps();
  let finish;
  const work = () => new Promise((resolve) => (finish = resolve));
  Object.assign(answers, { 'wine.run': work, 'android.install': work });
  runAction('windows:run', 'Downloads/setup.exe');
  assert.ok(layerIsOpen());
  tell('wine', { step: 'prepare', id: 7 });
  assert.ok(layerIsOpen());
  tell('wine', { step: 'run', id: 7 });
  assert.ok(!layerIsOpen(), 'the window of the program is not behind the dialog');
  finish({ installer: true, programs: [{ id: 'one', name: 'One' }] });

  const done = runAction('android:install', 'Downloads/one.apk');
  assert.ok(layerIsOpen());
  finish(null);
  await done;
  assert.ok(!layerIsOpen());
});
