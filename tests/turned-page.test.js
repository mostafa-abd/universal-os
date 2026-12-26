/** What a script puts at a place on the screen, in a page from right to left. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STAYS } from '../shell/src/core/mirror.js';

const folder = new URL('../shell/styles/', import.meta.url);
const styles = readdirSync(folder)
  .map((name) => readFileSync(new URL(name, folder), 'utf8'))
  .join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '');
/** The names of all rules that say something about the sides. */
const sided = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , body]) => /(^|[\s;])(left|right|translate|inset):|to right/.test(body))
  .map(([, selector]) => selector.trim());

test('what scripts put at a place on the screen keeps its sides', () => {
  const places = [
    ...['.map-tiles img', '.map-pin', '.draw-stage > canvas', '.draw-ring', '.draw-pad'],
    ...["input[type='range'].draw-hue", '.voice-wave > i', '.voice-grip', '.sticky > i'],
    ...["[data-handle$='w']", "[data-handle$='e']", '#screen-tool .lens', '#apps-behind img'],
    '#saver .clock',
  ];
  for (const place of places) {
    const rules = sided.filter((selector) => selector.includes(place));
    assert.ok(rules.length, `${place} is in the styles`);
    for (const rule of rules) assert.match(rule, STAYS, `${rule} is not turned around`);
  }
  for (const other of ['.map-scale', '.sidebar .nav-row > .nav-side', '.switch i'])
    assert.doesNotMatch(other, STAYS);
});
