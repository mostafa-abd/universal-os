import assert from 'node:assert/strict';
import { test } from 'node:test';

/** The installer is asked, and the test answers when it wants to. */
const asked = [];
const dialog = { isConnected: true, focus() {}, querySelector: () => null };
const layer = { classList: { toggle() {} }, removeAttribute() {}, querySelector: () => dialog };
class Observer {
  observe() {}
  disconnect() {}
}
Object.assign(globalThis, {
  localStorage: { getItem: () => null, setItem() {} },
  MutationObserver: Observer,
  ResizeObserver: Observer,
  CSS: { supports: () => false },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  document: {
    addEventListener() {},
    querySelector: (name) => ({ '#layer': layer, '#layer > .dialog': dialog })[name] ?? null,
    querySelectorAll: () => [],
    documentElement: { dataset: {}, style: { setProperty() {} } },
  },
  host: {
    system: true,
    on() {},
    call: (name, question) =>
      new Promise((answer, refuse) => asked.push({ name, question, answer, refuse })),
  },
});
const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { initArchiveDialogs } = await import('../shell/src/apps/archive-dialogs.js');
const { setup } = await import('../shell/src/apps/setup.js');
initArchiveDialogs();
setup.init();
registerActions({ 'window:close': () => {} });

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
/** The oldest open question with this name. */
async function next(name) {
  await pause();
  const at = asked.findIndex((one) => one.name === name);
  assert.ok(at >= 0, `${name} was not asked`);
  return asked.splice(at, 1)[0];
}
async function answer(name, value) {
  (await next(name)).answer(value);
  await pause();
}
const page = () => setup.render().body;

const isOff = (action, value) =>
  new RegExp(`data-action="${action}" data-value="${value}"[^>]* disabled`).test(page());

const list = (path) => ({
  from: { drive: 'C' },
  files: [{ from: path, keep: true }],
  programs: [],
});
const part = (number, back) => ({
  ...{ number, name: `Windows ${number}`, size: 1e11, kind: 'windows', problem: null, back },
  list: list('C:\\Users\\Mona'),
});
const looked = (back) => ({ parts: [part(2, back), part(3, false)], package: null });
const disk = (id, back) => ({
  ...{ id, size: 5e11, state: id, model: id, name: id, removable: false, problem: null },
  ...{ contents: ['Windows'], bitlocker: false, beside: { problem: 'No' } },
  replace: { problem: null, back },
});

async function open(back) {
  runAction('setup:cancel');
  while (setup.render().page !== 'disk') runAction('setup:next');
  runAction('setup:look');
  await pause();
  for (const one of asked.filter(({ name }) => name === 'install.disks'))
    one.answer([disk('one', back), disk('two', false)]);
  await pause();
  asked.length = 0;
  runAction('setup:disk', 'one');
  runAction('setup:mode', 'replace');
  await answer('install.look', looked(back));
}

test('the size of a folder never counts for another copy of Windows', async () => {
  await open(false);
  runAction('setup:next');
  const first = await next('install.size');
  assert.equal(first.question.windows, 2);
  runAction('setup:back');
  runAction('move:windows', '3');
  first.answer({ bytes: 77e9, count: 1, closed: 0 });
  await pause();
  runAction('setup:next');
  assert.doesNotMatch(page(), /77 GB/);
  await answer('install.size', { bytes: 5e9, count: 1, closed: 0 });
  assert.match(page(), /5 GB/);
});

test('the Windows that is chosen already keeps the choices', async () => {
  await open(false);
  runAction('setup:next');
  runAction('move:file', 'C:\\Users\\Mona');
  assert.match(page(), /aria-checked="false"/);
  runAction('setup:back');
  runAction('move:windows', '2');
  runAction('setup:next');
  assert.match(page(), /aria-checked="false"/);
});

test('while Windows gets its place back, nothing else can be chosen, and the end is always said', async () => {
  await open(true);
  runAction('move:back');
  runAction('archives:answer', 'back');
  const back = await next('install.back');
  assert.deepEqual([back.question.disk, back.question.confirmed], ['one', true]);
  assert.match(page(), /Windows is being restored/);
  assert.ok(isOff('setup:disk', 'two') && isOff('setup:mode', 'whole') && isOff('setup:look', ''));
  assert.match(setup.render().footer, /data-action="setup:cancel"[^>]* disabled/);
  back.refuse(new Error('The disk is in use'));
  await answer('install.disks', [disk('one', true), disk('two', false)]);
  // The new look at the disk fails as well, and says less.
  (await next('install.look')).refuse(new Error('Something else'));
  await pause();
  assert.match(page(), /The disk is in use/);
});
