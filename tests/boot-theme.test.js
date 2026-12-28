import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { languages as allLanguages } from '../shell/src/data/languages.js';

const folder = new URL(
  '../image/config/includes.chroot/usr/share/plymouth/themes/universal-os/',
  import.meta.url,
);
const script = readFileSync(new URL('universal-os.script', folder), 'utf8');

const languages = [
  'en',
  ...[...script.matchAll(/start-language-([a-z-]+)\.png/g)].map(([, language]) => language),
];

test('every picture that the start-up screen shows is there in each language, and no other', () => {
  const shown = [...script.matchAll(/Image\("([\w-]+)\.png"\)/g)].map(([, name]) => name);
  const steps = Number(script.match(/^DRAWING_STEPS = (\d+);/m)[1]);
  const letters = Number(script.match(/^LETTERS = (\d+);/m)[1]);
  for (let i = 1; i <= steps; i++) shown.push(`draw-${i}`);
  for (let i = 0; i < letters; i++) shown.push(`letter-${i}`);
  const said = [...script.matchAll(/picture_of\("(\w+)"\)/g)].map(([, name]) => name);
  shown.push(...languages.flatMap((language) => said.map((name) => `${name}-${language}`)));
  const there = readdirSync(folder)
    .filter((name) => name.endsWith('.png'))
    .map((name) => name.slice(0, -4));
  assert.deepEqual([...new Set(shown)].sort(), there.sort());
});

test('the start-up screen knows every language of the system', () => {
  assert.deepEqual(languages.sort(), Object.keys(allLanguages).sort());
});

test('the last pictures of the animation are drawn in every mode', () => {
  // Nothing is drawn from the third second on, so no mode may begin there.
  assert.match(script, /if \(time < 3\) \{\s+draw_u\(\);/);
  for (const [, time] of script.matchAll(/^\s+time = ([\d.]+);/gm)) assert.ok(Number(time) < 3);
});

test('the arrow of the mouse shows only while the password is asked', () => {
  assert.match(script, /pointer\.SetOpacity\(asking\);/);
  assert.match(script, /pointer\.SetOpacity\(has_mouse \* \(1 - visible\)\);/);
});
