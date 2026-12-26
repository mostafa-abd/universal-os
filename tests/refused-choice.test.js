/** A choice in System Settings that did not work: the page goes back to what is true. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const node = () => ({
  ...{
    style: { setProperty() {}, removeProperty() {} },
    dataset: {},
    hidden: false,
    childNodes: [],
    attributes: [],
    isConnected: true,
  },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, closest: () => null },
  ...{ focus() {}, select() {}, animate: () => ({}), getAnimations: () => [] },
  ...{ matches: () => false, content: { childNodes: [] }, insertBefore() {}, after() {} },
  ...{ querySelector: () => node(), querySelectorAll: () => [], value: '' },
});
/** All that was drawn. The Notification Center is open, so every message is in here. */
const drawn = [];
const made = () => ({
  ...node(),
  set innerHTML(html) {
    drawn.push(html);
  },
});
class Watcher {
  observe() {}
}
const changed = [];
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {},
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: made },
  // Nothing is held by the mouse.
  querySelector: (selector) => (selector.includes(':active') ? null : node()),
  addEventListener: (event, listener) => event === 'change' && changed.push(listener),
};

const refuse = () => {
  throw new Error('It does not answer.');
};
const device = (key, used) => ({ key, name: key, plug: '', used });
Object.assign(answers, {
  'sound.list': () => ({
    ...{ outputs: [device('node 1', true), device('node 2', false)], inputs: [], input: null },
  }),
  'sound.use': refuse,
  'print.state': () => ({
    ready: true,
    printers: [{ id: 'office', name: 'Office', state: 'ready', address: 'ipp://office' }],
    jobs: [],
  }),
  'print.options': () => ({ papers: ['A4', 'A3'], paper: 'A4', both: false, canBoth: true }),
  'print.ink': () => [],
  'print.choose': refuse,
});

const { initSoundPane, soundPane } = await import('../shell/src/apps/sound-pane.js');
const { initPrintersPane, openPrintersPane, printerPane } =
  await import('../shell/src/apps/printers-pane.js');
const { registerActions, runAction } = await import('../shell/src/core/actions.js');
const { openWindow, setAppRenderer } = await import('../shell/src/shell/windows.js');
let draws = 0;
let pane = soundPane;
setAppRenderer(() => {
  draws += 1;
  return { body: pane() };
});
registerActions({ 'settings:open': () => {} });
initSoundPane(() => true);
initPrintersPane(() => true);
openWindow('settings');
const rest = (time = 20) => new Promise((resolve) => setTimeout(resolve, time));
const until = async (isSo) => {
  for (let i = 0; i < 200 && !isSo(); i++) await rest(25);
  return isSo();
};
const choose = (target) =>
  changed.forEach((listener) =>
    listener({ target: { dataset: {}, matches: () => false, ...target } }),
  );

test('the menu of the sound output is drawn again', async () => {
  const pick = () =>
    choose({ value: 'node 2', matches: (selector) => selector === 'select[data-sound]' });
  pick();
  assert.ok(await until(() => /value="node 1" selected/.test(soundPane())));
  // The list is the same as before from now on, but the menu on the screen says "node 2".
  draws = 0;
  pick();
  assert.ok(await until(() => draws > 0));
});

test('a printer keeps the paper that it had', async () => {
  pane = printerPane;
  openPrintersPane();
  await rest();
  runAction('printers:open', 'office');
  await rest();
  assert.ok(/value="A4" selected/.test(printerPane()));
  choose({
    value: 'A3',
    dataset: { printerPaper: '' },
    matches: (selector) => selector === '[data-printer-paper]',
  });
  await rest();
  assert.ok(/value="A4" selected/.test(printerPane()));
});

test('a time or a button that the system refused is not shown as chosen', async () => {
  const { initPowerPane } = await import('../shell/src/apps/power-pane.js');
  const { prefs, setPref } = await import('../shell/src/core/prefs.js');
  Object.assign(prefs, { screenOff: '10', sleepAfter: '30', powerButton: 'off' });
  Object.assign(answers, { 'idle.set': () => null, 'buttons.set': refuse });
  initPowerPane();
  setPref('screenOff', '5');
  await rest();
  answers['idle.set'] = refuse;
  setPref('screenOff', '20');
  setPref('powerButton', 'ask');
  await rest();
  assert.deepEqual([prefs.screenOff, prefs.sleepAfter, prefs.powerButton], ['5', '30', 'off']);
  // The answer to an older choice says nothing about a newer one.
  let answer;
  answers['idle.set'] = () => new Promise((resolve, reject) => (answer = reject));
  setPref('screenOff', '2');
  answers['idle.set'] = () => null;
  setPref('screenOff', '30');
  answer(new Error('It does not answer.'));
  await rest();
  assert.equal(prefs.screenOff, '30');
});

test('a microphone, a shared screen and a VPN say what did not work', async () => {
  const { setPref } = await import('../shell/src/core/prefs.js');
  const { initSharingPane, loadScreen, screenState } =
    await import('../shell/src/apps/sharing-pane.js');
  const { initVpnPane } = await import('../shell/src/apps/vpn-pane.js');
  const { loadConnections } = await import('../shell/src/apps/connection-pane.js');
  const isTold = (title) => drawn.some((html) => html.includes(title));
  Object.assign(answers, {
    ...{ 'sound.input': refuse, 'remote.stop': refuse, 'net.leave': refuse },
    'remote.state': () => ({ on: true, viewers: 1, control: true }),
    'computer.state': () => null,
    'computer.ask': () => null,
    'net.list': () => [{ id: 'work', name: 'Work', kind: 'vpn', on: true }],
  });
  setPref('inputVolume', 40);
  assert.ok(await until(() => isTold('The input volume was not changed')));
  initSharingPane();
  initVpnPane();
  await loadScreen();
  await runAction('remote:switch');
  assert.ok(isTold('The sharing of the screen did not end'));
  assert.ok(screenState().on, 'it is not shown as off');
  assert.ok(calls.some(([name, what, about]) => what === 'turn' && about.on === false && name));
  await loadConnections();
  await runAction('vpn:turn', 'work');
  assert.ok(isTold('The VPN is still connected'));
});

test('a switch that the system refused goes back, and says why', async () => {
  const { prefs, setPref } = await import('../shell/src/core/prefs.js');
  const { initPicture } = await import('../shell/src/shell/picture.js');
  const { initPointerPane } = await import('../shell/src/apps/pointer-pane.js');
  const { initPlaces } = await import('../shell/src/apps/places-pane.js');
  const { initInsertPanel } = await import('../shell/src/shell/insert-panel.js');
  const { initAssist } = await import('../shell/src/shell/assist.js');
  Object.assign(prefs, { textLook: 'soft', swipeBackWeb: true, sortDownloads: false });
  Object.assign(prefs, { clipboardHistory: true, stickyKeys: false, dwellClick: false });
  for (const name of ['web.swipe', 'clipboard.keep', 'access.set', 'pointer.set', 'places.state'])
    answers[name] = () => null;
  // Nothing goes on after the test.
  const every = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  initPicture(() => {});
  initPointerPane();
  initPlaces();
  initInsertPanel();
  initAssist();
  globalThis.setInterval = every;
  await rest();
  for (const name of [
    'display.text',
    'web.swipe',
    'places.sort',
    'clipboard.keep',
    'access.set',
    'access.dwell',
  ])
    answers[name] = refuse;
  drawn.length = 0;
  setPref('textLook', 'sharp');
  setPref('swipeBackWeb', false);
  setPref('sortDownloads', true);
  setPref('clipboardHistory', false);
  setPref('stickyKeys', true);
  setPref('dwellClick', true);
  await rest();
  assert.deepEqual(
    [prefs.textLook, prefs.swipeBackWeb, prefs.sortDownloads, prefs.clipboardHistory],
    ['soft', true, false, true],
  );
  assert.ok(!prefs.stickyKeys && !prefs.dwellClick);
  assert.ok(drawn.some((html) => html.includes('The setting was not changed')));
});

test('a search for printers that failed does not say that there is none', async () => {
  const { printersPane } = await import('../shell/src/apps/printers-pane.js');
  pane = printersPane;
  answers['print.look'] = refuse;
  await openPrintersPane();
  await runAction('printers:look');
  assert.ok(drawn.some((html) => html.includes('The search for printers failed')));
  assert.ok(!printersPane().includes('No printer found'));
});

test('no airplane sign while every radio is still on', async () => {
  const { prefs } = await import('../shell/src/core/prefs.js');
  const { initAirplane } = await import('../shell/src/shell/airplane.js');
  const { refreshStatus } = await import('../shell/src/core/system.js');
  answers.status = () => ({
    network: { adapter: true, wifi: true },
    bluetooth: { adapter: true, on: false },
  });
  answers['radios.set'] = refuse;
  await refreshStatus();
  initAirplane();
  await runAction('airplane:toggle');
  assert.equal(prefs.airplane, null);
});
