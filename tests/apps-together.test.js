/** Apps stay in sight when another one opens, and old pictures of the screen are not shown again. */
import { answers, calls } from './pretend-home.js';
import { node } from './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

globalThis.Image = class {
  style = {};
  decode = async () => {};
};
const listeners = [];
globalThis.host.on = (event, listener) => listeners.push([event, listener]);
const say = (event, news) => listeners.forEach(([name, tell]) => name === event && tell(news));
for (const name of ['front', 'back', 'list', 'desktop', 'act', 'renew', 'pictures'])
  answers[`windows.${name}`] = () => (name === 'list' ? [] : null);
answers['cards.show'] = answers['cards.hide'] = () => null;
const { appsAreSeen, appsByAge, frontApp, initRealWindows, showRealWindow } =
  await import('../shell/src/shell/real-windows.js');
const { focusWindow, windows } = await import('../shell/src/shell/windows.js');
const { currentSpace } = await import('../shell/src/shell/spaces.js');
const { behindCards, hideCard, initCards, newCard, showCard } =
  await import('../shell/src/shell/cards.js');
initCards();
initRealWindows();
const rest = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const win = (id, app, more) => ({ id, app, title: app, active: false, minimized: false, ...more });
const orders = () => calls.filter(([name]) => name === 'windows.back').map(([, ids]) => ids);

beforeEach(async () => {
  say('windows', []);
  await rest(200);
  calls.length = 0;
});

test('an app that opens over the page brings the other apps along', async () => {
  say('windows', [win(1, 'one'), win(2, 'two')]);
  assert.equal(frontApp(), null);
  say('windows', [win(1, 'one'), win(2, 'two'), win(3, 'foot', { active: true })]);
  await rest();
  assert.deepEqual(orders(), [[1, 2, 3]]);
  assert.equal(frontApp(), 'terminal');
});

test('while the apps are in front already, nothing is ordered again', async () => {
  say('windows', [win(1, 'one'), win(2, 'foot', { active: true })]);
  await rest();
  calls.length = 0;
  say('windows', [win(1, 'one'), win(2, 'foot'), win(3, 'three', { active: true })]);
  await rest();
  assert.deepEqual(orders(), []);
});

test('one that comes back from the dock is above the others', async () => {
  say('windows', [win(1, 'one'), win(2, 'foot', { minimized: true })]);
  showRealWindow(2);
  await rest(400);
  assert.deepEqual(orders(), [[1, 2]]);
});

test('it is shown only when the others have their places', async () => {
  let done;
  answers['windows.back'] = () => new Promise((resolve) => (done = resolve));
  say('windows', [win(1, 'one'), win(2, 'foot', { minimized: true })]);
  showRealWindow(2);
  await rest(400);
  const shown = () => calls.filter(([name]) => name === 'windows.act').map(([, id]) => id);
  assert.deepEqual([orders(), shown()], [[[1, 2]], []]);
  done(null);
  await rest();
  assert.deepEqual(shown(), [2]);
  answers['windows.back'] = () => null;
});

/** A window of the shell, as far as the order of windows needs it. */
function openOwn(id) {
  const element = node();
  windows.set(id, { element, space: currentSpace(), order: 1 });
  focusWindow(id);
}

test('an app that opens over a window of the shell comes alone', async () => {
  answers['screen.picture'] = () => '/run/screen-1.png';
  say('windows', [win(1, 'one'), win(2, 'two'), win(3, 'foot', { active: true })]);
  openOwn('files');
  await rest(500);
  assert.equal(frontApp(), null);
  assert.ok(appsAreSeen());
  calls.length = 0;
  showRealWindow(2);
  await rest(900);
  // The others are only in front for their picture, and then behind the page again.
  assert.deepEqual(orders(), [[1, 3], [2]]);
  assert.ok(calls.filter(([name]) => name === 'windows.back').every(([, , alone]) => alone));
  say('windows', [win(1, 'one'), win(3, 'foot'), win(2, 'two', { active: true })]);
  assert.equal(frontApp(), 'two');
  // It goes, and the window of the shell is in front of the others as before.
  calls.length = 0;
  say('windows', [win(1, 'one'), win(3, 'foot'), win(2, 'two', { minimized: true })]);
  await rest(600);
  assert.deepEqual(orders(), []);
  assert.equal(frontApp(), null);
  assert.ok(appsAreSeen());
  windows.delete('files');
  focusWindow(null);
});

test('apps in the dock keep their order when another one is used', () => {
  say('windows', [win(5, 'one'), win(6, 'two', { active: true })]);
  assert.deepEqual(appsByAge(), ['one', 'two']);
  say('windows', [win(6, 'two'), win(5, 'one', { active: true })]);
  assert.deepEqual(appsByAge(), ['one', 'two']);
});

const drawing = (height) => ({
  ...{ width: 380, height, radius: 20, tint: [0, 0, 0], cover: 1, dark: false, hot: [] },
  canvas: {
    width: 1,
    height: 1,
    getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(4) }) }),
  },
});
const top = { event: 'behind', path: '/run/behind-top.png', area: [471, 0, 424, 320] };

test('what was behind a card is only shown as long as there is one', async () => {
  const first = newCard();
  await showCard(first, 'center', drawing(80));
  say('card', top);
  assert.deepEqual(behindCards(), [
    { path: top.path, area: top.area, event: 'behind', height: 162 },
  ]);
  hideCard(first);
  assert.deepEqual(behindCards(), []);
  // The next one has no picture until a new one was made.
  const second = newCard();
  await showCard(second, 'center', drawing(80));
  assert.deepEqual(behindCards(), []);
  say('card', top);
  assert.equal(behindCards().length, 1);
  // That program has ended, and never told that the card is gone.
  say('card', { event: 'empty' });
  assert.deepEqual(behindCards(), []);
});

test('tools at the bottom bring no picture of the top back', async () => {
  const card = newCard();
  await showCard(card, 'center', drawing(80));
  say('card', top);
  await showCard(newCard(), 'bottom', drawing(60));
  hideCard(card);
  assert.deepEqual(behindCards(), []);
});

/* ---------- Pictures and places while things change quickly ---------- */

const pages = await import('./pretend-page.js');

test('the picture stays until the apps are really asked back, however long that takes', async () => {
  const picture = node({ hidden: false });
  pages.found['#apps-picture'] = picture;
  let done;
  answers['windows.back'] = () => new Promise((resolve) => (done = resolve));
  say('windows', [win(1, 'one'), win(2, 'two')]);
  await rest(200);
  picture.hidden = false;
  showRealWindow(2);
  await rest(250);
  assert.equal(picture.hidden, false);
  done();
  await rest(200);
  assert.equal(picture.hidden, true);
  answers['windows.back'] = () => null;
  delete pages.found['#apps-picture'];
});

test('a window that stops filling the screen is made to fit, and others are left alone', async () => {
  answers['windows.place'] = () => null;
  const placed = () =>
    calls.filter(([name]) => name === 'windows.place').map((call) => call.slice(1));
  say('windows', [win(8, 'foot', { active: true, maximized: true })]);
  await rest(700);
  assert.deepEqual(placed(), []);
  say('windows', [win(8, 'foot', { active: true })]);
  await rest(700);
  assert.deepEqual(placed(), [
    [8, 'fit'],
    [8, 'center'],
  ]);
  say('windows', [win(8, 'foot', { active: true, title: 'new' })]);
  await rest(700);
  assert.equal(placed().length, 2);
  // Another window with a place of its own is not moved when the app that fills the room leaves.
  say('windows', [win(8, 'foot', { maximized: true }), win(7, 'mpv', { active: true })]);
  say('windows', [win(7, 'mpv', { active: true })]);
  await rest(700);
  assert.ok(!placed().some(([id, how]) => id === 7 && how === 'center'));
});

test('a place on an app that fills the room is not the desktop', async () => {
  const guards = [];
  const { classList } = globalThis.document.body;
  const { toggle } = classList;
  classList.toggle = (name, on) => name === 'under-apps' && guards.push(on);
  const { isOnApp } = await import('../shell/src/shell/real-windows.js');
  say('windows', [win(9, 'foot', { active: true })]);
  assert.equal(isOnApp({ clientY: 300 }), false);
  say('windows', [win(9, 'foot', { active: true, maximized: true })]);
  assert.equal(isOnApp({ clientY: 300 }), true);
  assert.equal(guards.at(-1), true);
  say('windows', []);
  assert.equal(isOnApp({ clientY: 300 }), false);
  assert.equal(guards.at(-1), false);
  classList.toggle = toggle;
});
