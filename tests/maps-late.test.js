/** Maps, when an answer comes after something else was asked. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heard, node } from './pretend-page.js';

// The map is never in the page, so only its parts have to be there.
globalThis.document.createElement = () =>
  node({ isConnected: false, children: [node(), node(), node(), node()] });

const { runAction } = await import('../shell/src/core/actions.js');
const { maps } = await import('../shell/src/apps/maps.js');
maps.init();
// Those of the other apps want more of an element.
const [hearInput, hearKey] = [heard.input.at(-1), heard.keydown.at(-1)];
const rest = (time = 15) => new Promise((done) => setTimeout(done, time));

/** The questions to the map services that wait: { url, answer }. */
const asked = [];
answers['web.fetch'] = (url) =>
  new Promise((done) =>
    asked.push({ url, answer: (data) => done({ status: 200, text: JSON.stringify(data) }) }),
  );
const place = (name) => [{ name, display_name: name, lat: '30', lon: '31' }];
const way = (seconds) => ({
  code: 'Ok',
  routes: [{ distance: 1000, duration: seconds, geometry: { coordinates: [[31, 30]] }, legs: [] }],
});
const type = (id, value) => hearInput({ target: { id, value } });
const enter = (id, value) => hearKey({ key: 'Enter', target: { id, value } });
const last = () => maps.render().sidebar;

test('the way on foot is not shown with the time of the car', async () => {
  runAction('maps:way');
  type('maps-from', '30.1, 31.1');
  type('maps-to', '30.2, 31.2');
  runAction('maps:way-go');
  await rest();
  const [car] = asked.splice(0);
  assert.match(car.url, /routed-car/);
  runAction('maps:mode', 'foot');
  await rest();
  const [foot] = asked.splice(0);
  assert.match(foot?.url ?? '', /routed-foot/);
  foot.answer(way(7200));
  await rest();
  car.answer(way(600));
  await rest();
  assert.match(last(), /2 h/);
  assert.doesNotMatch(last(), /10 min/);
});

test('what is typed while a way is searched stays', async () => {
  runAction('maps:way-close');
  runAction('maps:way');
  type('maps-from', 'Giza');
  type('maps-to', '30.2, 31.2');
  runAction('maps:way-go');
  await rest();
  type('maps-from', 'Alexandria');
  asked.splice(0)[0].answer(place('Giza'));
  await rest();
  assert.equal(asked.length, 0);
  assert.match(last(), /value="Alexandria"/);
});

test('a late search does not close the directions', async () => {
  runAction('maps:way-close');
  asked.length = 0;
  enter('maps-find', 'Luxor');
  await rest();
  runAction('maps:way');
  type('maps-from', 'My street');
  asked.splice(0)[0].answer(place('Luxor'));
  await rest();
  assert.match(last(), /value="My street"/);
});
