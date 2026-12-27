import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const folder = new URL(
  '../image/config/includes.chroot/usr/share/plymouth/themes/universal-os/',
  import.meta.url,
);
const script = readFileSync(new URL('universal-os.script', folder), 'utf8');

test('every picture that the start-up screen shows is there, and no other', () => {
  const shown = [...script.matchAll(/Image\("([\w-]+)\.png"\)/g)].map(([, name]) => name);
  const steps = Number(script.match(/^DRAWING_STEPS = (\d+);/m)[1]);
  const letters = Number(script.match(/^LETTERS = (\d+);/m)[1]);
  for (let i = 1; i <= steps; i++) shown.push(`draw-${i}`);
  for (let i = 0; i < letters; i++) shown.push(`letter-${i}`);
  for (const [, width] of script.matchAll(/^.*\bside = (\d+);/gm))
    if (width !== '0') shown.push(`side-${width}`);
  const there = readdirSync(folder)
    .filter((name) => name.endsWith('.png'))
    .map((name) => name.slice(0, -4));
  assert.deepEqual([...new Set(shown)].sort(), there.sort());
});

test('the last pictures of the animation are drawn in every mode', () => {
  // Nothing is drawn from the third second on, so no mode may begin there.
  assert.match(script, /if \(time < 3\) \{\s+draw_u\(\);/);
  for (const [, time] of script.matchAll(/^\s+time = ([\d.]+);/gm)) assert.ok(Number(time) < 3);
});
