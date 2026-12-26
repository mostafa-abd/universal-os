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
              html,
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
  remove() {
    this.parent.childNodes = this.parent.childNodes.filter((node) => node !== this);
    this.parent = null;
  }
  get className() {
    return this.html ? /class="([^"]*)/.exec(this.html)[1] : this.name;
  }
  matches(selector) {
    return ` ${this.className} `.includes(` ${selector.slice(1)} `);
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
  closest(selector) {
    if (selector !== '#layer > form') return null;
    return this.isForm && this.parent === layer ? this : (this.parent?.closest(selector) ?? null);
  }
  removeAttribute() {}
  /** The page is in Arabic, so no name is what the code wrote. */
  getAttribute(name) {
    return `بالعربية ${new RegExp(`${name}="([^"]*)`).exec(this.html ?? '')?.[1] ?? ''}`;
  }
  setAttribute() {}
  addEventListener() {}
  select() {}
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
const listeners = {};
const happens = (type, target) => listeners[type]?.forEach((listener) => listener({ target }));
globalThis.document = {
  ...{ documentElement: new Element(), body: new Element() },
  querySelectorAll: () => [],
  activeElement: null,
  createElement: () => new Element(),
  addEventListener: (type, listener) => (listeners[type] ??= []).push(listener),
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
const overlays = await import('../shell/src/shell/overlays.js');
const { closeDialog, closeForLock, closeForWindow, closeLayer, closeLayers } = overlays;
const { initOverlays, layerIsOpen, openLayer, putAside } = overlays;
initOverlays();

const typeInDialog = (name = 'dialog') => {
  openLayer(`<form class="${name}" aria-label="Event"></form>`, { dim: true });
  const dialog = layer.childNodes[0];
  const field = new Element('field');
  dialog.append(field);
  field.value = 'Bring the old pictures';
  field.focus();
  happens('input', field);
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

test('the end of the day closes both', () => {
  typeInDialog();
  openLayer('<div class="spotlight"></div>', { above: true });
  closeLayers();
  assert.ok(!layerIsOpen());
});

test('only the next step of a form takes its place', () => {
  const { dialog, field } = typeInDialog();
  openLayer('<div class="dialog" aria-label="Malicious files"></div>');
  closeLayer();
  assert.deepEqual(layer.childNodes, [dialog]);
  happens('submit', dialog);
  // It said what is wrong, and somebody goes on writing.
  happens('input', field);
  openLayer('<div class="dialog" aria-label="Malicious files"></div>');
  closeLayer();
  assert.deepEqual(layer.childNodes, [dialog]);
  happens('submit', dialog);
  openLayer('<div class="dialog" aria-label="Which days"></div>');
  closeLayer();
  assert.ok(!layerIsOpen());
});

test('a dialog that ends by itself closes only itself', () => {
  const { dialog } = typeInDialog();
  openLayer('<div class="spotlight"></div>', { above: true });
  const [search] = layer.childNodes;
  closeDialog(dialog);
  assert.deepEqual(layer.childNodes, [search], 'what lies above it stays');
  closeDialog(dialog);
  assert.deepEqual(layer.childNodes, [search], 'it was gone already');
  closeLayer();
  assert.ok(!layerIsOpen(), 'it does not come back');
});

test('the next step of a dialog waits where the dialog waited', () => {
  const { dialog } = typeInDialog();
  openLayer('<div class="spotlight"></div>', { above: true });
  const [search] = layer.childNodes;
  const next = openLayer('<form class="dialog" aria-label="Password"></form>', { instead: dialog });
  assert.equal(layer.childNodes[0], search);
  assert.ok(!dialog.isConnected && next.isConnected);
  closeLayer();
  assert.deepEqual(layer.childNodes, [next]);
  closeLayer();
  assert.ok(!layerIsOpen());
});

test('two dialogs wait below a third one, and the same question comes only once', () => {
  const { dialog } = typeInDialog();
  const ask = (name) =>
    openLayer(`<div class="dialog" aria-label="${name}"></div>`, { above: true });
  const first = ask('Shut down?');
  const second = ask('Shut down?');
  assert.ok(!first.isConnected);
  ask('The device is here');
  closeLayer();
  assert.equal(layer.childNodes[0], second);
  closeLayer();
  assert.deepEqual(layer.childNodes, [dialog]);
  closeLayer();
  assert.ok(!layerIsOpen());
});

test('a second dialog of the same kind leaves the one in which somebody wrote', () => {
  const { dialog } = typeInDialog();
  const next = openLayer('<form class="dialog" aria-label="Event"></form>', { many: true });
  assert.ok(next !== dialog && dialog.isConnected);
  closeLayer();
  assert.deepEqual(layer.childNodes, [dialog]);
  closeLayer();
});

test('each name that is asked for goes to who asked', async () => {
  const { askText } = await import('../shell/src/apps/ask-text.js');
  const got = [];
  const ask = async (who) => {
    const answer = askText({ title: 'New Playlist' });
    const dialog = layer.childNodes[0];
    dialog.dataset.ask = '';
    dialog.querySelector = () => ({ value: `for ${who}` });
    answer.then((text) => got.push([who, text]));
    happens('input', Object.assign(new Element(), { closest: () => dialog }));
    return dialog;
  };
  const send = (dialog) =>
    listeners.submit.forEach((listen) => listen({ target: dialog, preventDefault() {} }));
  const first = await ask('the first');
  send(await ask('the second'));
  assert.deepEqual(layer.childNodes, [first]);
  send(first);
  await null;
  assert.deepEqual(got, [
    ['the second', 'for the second'],
    ['the first', 'for the first'],
  ]);
  assert.ok(!layerIsOpen());
});

test('the next step of a form that is aside for Mission Control comes back', () => {
  const { dialog } = typeInDialog();
  const comeBack = putAside();
  const next = openLayer('<form class="dialog" aria-label="Password"></form>', { instead: dialog });
  assert.ok(!layerIsOpen());
  comeBack();
  assert.ok(layerIsOpen());
  assert.deepEqual(layer.childNodes, [next]);
  closeLayer();
});

test('a signature waits like every other form', async () => {
  const { askSignature } = await import('../shell/src/apps/signature.js');
  askSignature();
  const [dialog] = layer.childNodes;
  openLayer('<div class="dialog" aria-label="Malicious files"></div>');
  assert.ok(dialog.isConnected);
  closeLayer();
  assert.deepEqual(layer.childNodes, [dialog]);
  closeLayer();
});

test('the lock keeps what was written, but no password and no question', () => {
  const { dialog } = typeInDialog();
  typeInDialog('dialog password-dialog');
  openLayer('<div class="spotlight"></div>', { above: true });
  closeForLock();
  assert.deepEqual(layer.childNodes, [dialog]);
  closeLayer();
  openLayer('<form class="dialog" aria-label="Alarm"></form>');
  closeForLock();
  assert.ok(!layerIsOpen(), 'nothing was written');
});

test('a window that a key opens, and Mission Control, leave a form there', () => {
  const { dialog } = typeInDialog();
  openLayer('<div class="spotlight"></div>', { above: true });
  closeForWindow();
  closeForWindow();
  assert.deepEqual(layer.childNodes, [dialog]);
  const comeBack = putAside();
  assert.ok(!layerIsOpen() && dialog.isConnected);
  comeBack();
  assert.ok(layerIsOpen());
  assert.deepEqual(layer.childNodes, [dialog]);
  closeLayer();
  openLayer('<div class="dialog"></div>');
  putAside()();
  assert.ok(!layerIsOpen(), 'a question does not come back');
});

test('an app that is ready or fails minutes later does not take the dialog away', async () => {
  const { store } = await import('../shell/src/apps/store.js');
  const { runAction } = await import('../shell/src/core/actions.js');
  const { prefs } = await import('../shell/src/core/prefs.js');
  const { initInstaller } = await import('../shell/src/apps/installer.js');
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

test('an .apk whose dialog was cancelled is not offered after another way to set up Android', async () => {
  const { runAction } = await import('../shell/src/core/actions.js');
  const about = { download: 1, disk: 1 };
  Object.assign(answers, {
    'android.status': () => ({ installed: false, free: about, play: about }),
    'android.look': () => null,
    'android.setup': () => null,
  });
  await runAction('android:open', 'Downloads/old game.apk');
  const [asked] = layer.childNodes;
  assert.match(asked.html ?? '', /old game/);
  closeLayer();
  await runAction('play:free');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(layerIsOpen());
  assert.doesNotMatch(layer.childNodes[0].html ?? '', /old game/);
  // Whoever goes on from that dialog gets the file.
  await runAction('android:open', 'Downloads/old game.apk');
  const [, value] = /data-value="(free [^"]*)"/.exec(layer.childNodes[0].html);
  await runAction('android:set-up', value);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.match(layer.childNodes[0].html, /Install old game\.apk/);
});
