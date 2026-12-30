/** Apps stay in sight when another one opens, and old pictures of the screen are not shown again. */
import { answers, calls } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const listeners = [];
globalThis.host.on = (event, listener) => listeners.push([event, listener]);
const say = (event, news) => listeners.forEach(([name, tell]) => name === event && tell(news));
for (const name of ['front', 'back', 'list', 'desktop', 'act', 'renew', 'pictures'])
  answers[`windows.${name}`] = () => (name === 'list' ? [] : null);
answers['cards.show'] = answers['cards.hide'] = () => null;
const { frontApp, initRealWindows, showRealWindow } =
  await import('../shell/src/shell/real-windows.js');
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
