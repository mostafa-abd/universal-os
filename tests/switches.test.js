/** Switches of System Settings: each one reaches the system, and the page shows what is true. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const node = () => ({
  ...{ style: {}, dataset: {}, hidden: false, childNodes: [], attributes: [], isConnected: true },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ focus() {}, select() {}, animate: () => ({}), getAnimations: () => [], after() {} },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, value: '' },
  ...{ querySelector: () => null, querySelectorAll: () => [], replaceChildren() {} },
});
const listeners = {};
const listen = (event, listener) => (listeners[event] ??= []).push(listener);
class Watcher {
  observe() {}
}
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener: listen,
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
const rule = node();
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: node },
  // Every element is there, except for a dialog.
  querySelector: (selector) => (/:active|form/.test(selector) ? null : node()),
  querySelectorAll: (selector) => (selector === '.setting.rule' ? [rule] : []),
  addEventListener: listen,
};
const offer = { name: 'Jet', address: 'dnssd://Jet', driverless: true, known: false };
Object.assign(answers, {
  'print.state': () => ({ ready: true, printers: [], jobs: [] }),
  'print.look': () => [offer],
  'computer.state': () => ({ extras: { parts: [{ id: 'printing', there: true, on: true }] } }),
  'computer.ask': () => {
    throw new Error('It does not answer.');
  },
  'places.set': () => ({}),
  'places.old': () => 0,
  'places.sort': () => null,
  'region.state': () => ({ ready: true, font: false }),
  'region.set': () => ({ ready: true }),
});

const { refreshStatus } = await import('../shell/src/core/system.js');
const { devicePanes, openDevicePane } = await import('../shell/src/apps/device-panes.js');
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { initPlaces } = await import('../shell/src/apps/places-pane.js');
const { initPrintersPane, openPrintersPane, printersPane } =
  await import('../shell/src/apps/printers-pane.js');
const { finishLater, initRegionPane, openRegionPane, regionPane } =
  await import('../shell/src/apps/region-pane.js');
const { initTextPane, textPane } = await import('../shell/src/apps/text-pane.js');
const { openWindow, setAppRenderer } = await import('../shell/src/shell/windows.js');
setAppRenderer(() => ({ body: '' }));
openWindow('settings');
const rest = (time = 20) => new Promise((resolve) => setTimeout(resolve, time));
const told = (wanted) =>
  calls.filter(([name]) => name === wanted).map((call) => JSON.stringify(call[1]));

test('new downloads are sorted from the moment of the switch, and no longer after it', async () => {
  initPlaces();
  setPref('sortDownloads', true);
  setPref('sortDownloads', false);
  await rest();
  assert.deepEqual(told('places.sort'), ['true', 'false']);
});

test('apps get plain formats again when they shall not follow the region', async () => {
  initRegionPane();
  await openRegionPane();
  setPref('regionInApps', false);
  await rest(1000);
  assert.deepEqual(told('region.set'), ['null']);
  setPref('regionInApps', true);
  await rest(1000);
  assert.match(told('region.set')[1], /LC_TIME/);
  assert.match(regionPane(), /after they are opened again/);
});

test('the last language counts, also when the one before it takes longer', async () => {
  const before = told('region.set').length;
  let finish;
  answers['region.set'] = () => new Promise((resolve) => (finish = resolve));
  setPref('language', 'ar');
  await rest(900);
  setPref('language', 'en');
  await rest(900);
  assert.equal(told('region.set').length, before + 1, 'the second one waits');
  answers['region.set'] = () => ({ ready: true });
  finish({ ready: true });
  await rest();
  assert.match(told('region.set').at(-1), /"LANG":\["en_US"\]/);
});

test('a language that did not reach the apps before the end is told at the next start', async () => {
  const start = async (wish) => {
    const before = told('region.set').length;
    answers['region.state'] = () => ({ ready: true, wish });
    await finishLater();
    await rest();
    return told('region.set').slice(before);
  };
  const [now] = await start({ LANG: ['ar_EG'] });
  assert.match(now, /"LANG":\["en_US"\]/);
  const { clock, ...names } = JSON.parse(now);
  assert.deepEqual(await start({ clock, ...names }), [], 'nothing to say when it arrived');
});

test('a printer that was refused can be added again', async () => {
  initPrintersPane(() => true);
  openPrintersPane();
  runAction('printers:look', '');
  await rest();
  assert.match(printersPane(), /printers:add/);
  runAction('printers:add', '0');
  await rest(100);
  assert.doesNotMatch(printersPane(), /Added/);
  answers['computer.ask'] = () => null;
  runAction('printers:add', '0');
  await rest(100);
  assert.match(printersPane(), /Added/);
});

test('a replacement that is still being typed is kept when the page ends', () => {
  initTextPane();
  textPane(() => '');
  const target = { value: 'on my long way', dataset: { rule: 'to' }, closest: () => rule };
  listeners.input.at(-1)({ target });
  assert.equal(prefs.replacements[0].to, 'on my way');
  listeners.pagehide.forEach((listener) => listener());
  assert.equal(prefs.replacements[0].to, 'on my long way');
});

test('an error of the list of devices goes away when the list comes', async () => {
  const bluetooth = { adapter: true, on: true };
  answers.status = () => ({ bluetooth });
  answers['bluetooth.list'] = () => {
    throw new Error('It is starting.');
  };
  await refreshStatus();
  openDevicePane('bluetooth');
  await rest();
  assert.match(devicePanes.bluetooth(), /It is starting/);
  answers['bluetooth.list'] = () => [];
  openDevicePane('bluetooth');
  await rest();
  assert.doesNotMatch(devicePanes.bluetooth(), /It is starting/);
});
