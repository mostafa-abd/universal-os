/** What belongs to the whole computer, and the password that some of it needs. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

let form = null;
const watchers = new Set();
const node = () => ({
  ...{ style: {}, dataset: {}, hidden: true, isConnected: true, value: '', textContent: '' },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, removeAttribute() {} },
  ...{ focus() {}, select() {}, closest: () => null, matches: () => false },
  ...{ querySelector: () => node(), querySelectorAll: () => [], cloneNode: node, after() {} },
});
const layer = {
  ...node(),
  set innerHTML(html) {
    const name = /data-form="([^"]+)"/.exec(html)?.[1];
    if (form) form.isConnected = false;
    form = name ? { ...node(), dataset: { form: name } } : null;
    queueMicrotask(() => watchers.forEach((tell) => tell()));
  },
};
const password = { ...node(), value: 'a password' };
const find = (selector) => {
  if (selector === '#layer') return layer;
  if (selector === 'form.password-dialog') return form;
  if (selector.startsWith('#layer [data-form=')) {
    return form && selector.includes(form.dataset.form) ? form : null;
  }
  return selector === '#warden-password' ? password : node();
};
const heard = [];
class Watcher {
  constructor(tell) {
    this.tell = tell;
  }
  observe() {
    watchers.add(this.tell);
  }
  disconnect() {
    watchers.delete(this.tell);
  }
}
Object.assign(globalThis, {
  ...{ MutationObserver: Watcher, ResizeObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  querySelector: find,
  addEventListener: (event, listener) => event === 'submit' && heard.push(listener),
};
const asked = [];
globalThis.host = {
  system: true,
  async call(name, ...args) {
    asked.push([name, ...args]);
    if (name !== 'computer.ask') return { extras: { parts: [] } };
    if (!args[1].password) throw new Error('password');
    return null;
  },
  on() {},
};

const { askComputer, initWarden } = await import('../shell/src/apps/warden.js');
const { closeLayer } = await import('../shell/src/shell/overlays.js');
initWarden();
const turn = () => new Promise((resolve) => setTimeout(resolve, 5));

test('without the password nothing was changed, and whoever asked hears of it', async () => {
  const answer = askComputer('Not changed', 'firewall', { mode: 'off' });
  await turn();
  assert.equal(form.dataset.form, 'warden-password');
  closeLayer();
  assert.equal(await Promise.race([answer, turn().then(() => 'nobody knows')]), false);
});

test('with the password it is changed', async () => {
  const answer = askComputer('Not changed', 'firewall', { mode: 'off' });
  await turn();
  heard.forEach((submit) => submit({ target: form }));
  assert.equal(await Promise.race([answer, turn().then(() => 'nobody knows')]), true);
  assert.deepEqual(
    asked.findLast(([name]) => name === 'computer.ask'),
    ['computer.ask', 'firewall', { mode: 'off', password: 'a password' }],
  );
});
