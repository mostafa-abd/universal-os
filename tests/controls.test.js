import assert from 'node:assert/strict';
import test from 'node:test';
import { prefs } from '../shell/src/core/prefs.js';
import { chosenTiles, otherTiles, saveTiles, tiles } from '../shell/src/shell/control-tiles.js';
import { byApp } from '../shell/src/shell/mixer.js';

test('the tiles keep the order of the user', () => {
  const first = chosenTiles();
  assert.equal(first[0], 'wifi');
  const all = Object.keys(tiles).length + prefs.automations.length;
  assert.equal(new Set([...first, ...otherTiles()]).size, all);
  saveTiles(['volume', 'wifi']);
  assert.deepEqual(chosenTiles(), ['volume', 'wifi']);
  // A tile of another version, and one that is there twice.
  prefs.controls = ['volume', 'teleport', 'volume'];
  assert.deepEqual(chosenTiles(), ['volume']);
  // One of an automation goes with it.
  prefs.controls = ['automation-1', 'volume', 'automation-99'];
  assert.deepEqual(chosenTiles(), ['automation-1', 'volume']);
  saveTiles(first);
  assert.equal(prefs.controls, null);
});

test('every app has one slider for all it plays', () => {
  const stream = (id, names, volume, more) => ({ id, names, volume, muted: false, ...more });
  const apps = byApp([
    stream(1, ['firefox', 'Firefox'], 40),
    stream(2, ['firefox', 'Firefox'], 70),
    stream(3, ['brave', 'Brave'], 50, { shell: true }),
    stream(4, ['odd-player', 'Odd Player'], 90, { muted: true }),
  ]);
  assert.deepEqual(
    apps.map(({ name, streams, volume }) => [name, streams, volume]),
    [
      ['Firefox', [1, 2], 70],
      ['Odd Player', [4], 0],
      ['Universal OS', [3], 50],
    ],
  );
});

test('the sign for Wi-Fi turns it off, and its name leads to the networks', () => {
  const [sign, name] = tiles.wifi.draw().match(/<button [^>]*>/g);
  assert.match(sign, /pref:toggle/);
  assert.match(name, /data-action="controls:page" data-value="networks"/);
});
