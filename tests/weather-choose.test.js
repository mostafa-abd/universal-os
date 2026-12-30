/** Cities that are chosen in Weather, also with two quick clicks on the same result. */
import './pretend-home.js';
import { heard } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { weather } = await import('../shell/src/apps/weather.js');
const { runAction } = await import('../shell/src/core/actions.js');
const { prefs } = await import('../shell/src/core/prefs.js');
// Nobody waits for the next forecast here.
globalThis.setInterval = () => 0;
weather.init();
const search = (value) =>
  heard.input.forEach((on) => on({ target: { id: 'weather-search', value } }));

test('the second of two quick clicks on a city changes nothing', () => {
  search('Cairo');
  runAction('weather:choose', 0);
  const [cairo] = prefs.weatherPlaces;
  assert.equal(cairo.name, 'Cairo');
  runAction('weather:choose', 0);
  runAction('weather:show', 7);
  assert.deepEqual(prefs.weatherPlaces, [cairo]);
  assert.equal(prefs.weatherPlace.name, 'Cairo');
});

test('an empty place that an earlier version wrote does no harm', () => {
  prefs.weatherPlaces = [null, ...prefs.weatherPlaces];
  assert.match(weather.menus().File, /Remove City/);
  search('Alexandria');
  runAction('weather:choose', 0);
  assert.deepEqual(
    prefs.weatherPlaces.map(({ name }) => name),
    ['Cairo', 'Alexandria'],
  );
});
