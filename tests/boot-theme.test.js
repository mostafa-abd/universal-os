import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { languages as allLanguages } from '../shell/src/data/languages.js';

const folder = new URL(
  '../image/config/includes.chroot/usr/share/plymouth/themes/universal-os/',
  import.meta.url,
);
const script = readFileSync(new URL('universal-os.script', folder), 'utf8');
const keyLetters = script.match(/^KEY = "(\w+)";/m)[1];

const languages = [
  'en',
  ...[...script.matchAll(/start-language-([a-z-]+)\.png/g)].map(([, language]) => language),
];

test('every picture that the start-up screen shows is there in each language, and no other', () => {
  const shown = [...script.matchAll(/Image\("([\w-]+)\.png"\)/g)].map(([, name]) => name);
  const number = (name) => Number(script.match(new RegExp(`^${name} = (\\d+);`, 'm'))[1]);
  for (let i = 1; i <= number('DRAWING_STEPS'); i++) shown.push(`draw-${i}`);
  for (let i = 0; i < number('LETTERS'); i++) shown.push(`letter-${i}`);
  for (let i = 0; i < number('GROUPS'); i++) shown.push(`number-${i}`);
  for (const letter of keyLetters) shown.push(`key-${letter}`);
  const said = [...script.matchAll(/(?:picture_of|show_title)\("([\w-]+)"\)/g)].map(
    ([, name]) => name,
  );
  // Both pages have a title, one after a wrong answer, and a line below.
  for (const page of ['password', 'key']) said.push(page, `${page}-wrong`, `${page}-link`);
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
  assert.match(script, /pointer\.SetOpacity\(asking \* has_mouse\);/);
});

test('the boxes check the letters of a recovery key as the system does', () => {
  const rust = readFileSync(new URL('../system/src/recovery_key.rs', import.meta.url), 'utf8');
  assert.equal(rust.match(/LETTERS: &\[u8; 16\] = b"(\w+)"/)[1], keyLetters);
  // The language of the theme is nearly JavaScript.
  const functions = ['without_carry', 'twice', 'check_of'].map((name) =>
    script
      .match(new RegExp(`^fun ${name}\\([^]*?^}`, 'm'))[0]
      .replace('fun ', 'function ')
      .replace(/^( +)(\w+) = /gm, '$1var $2 = ')
      .replace('for (bit', 'for (var bit'),
  );
  const checkOf = new Function(
    'key_typed',
    'group',
    `const GROUP = 5; ${functions.join('\n')} return check_of(group);`,
  );
  const times = (one, other) => {
    let result = 0;
    for (; other; other >>= 1) {
      if (other & 1) result ^= one;
      one = one & 8 ? (one << 1) ^ 0b1_0011 : one << 1;
    }
    return result;
  };
  for (let round = 0; round < 500; round++) {
    const typed = Array.from(
      { length: 40 },
      (_, i) => (i * 7 + round * 11 + ((i * round) >> 2)) % 16,
    );
    for (let group = 0; group < 8; group++) {
      const four = typed.slice(group * 5, group * 5 + 4);
      const right = four.reduce((sum, number, i) => sum ^ times(number, i + 2), group);
      assert.equal(checkOf(typed, group), right);
    }
  }
});

test('a name that a function of the theme fills is known outside of it', () => {
  // Otherwise it is forgotten at the end of the function.
  const top = script.replace(/^fun [^]*?^}/gm, '');
  const filled = [...script.matchAll(/^fun [^]*?^}/gm)].flatMap(([body]) => [
    ...[...body.matchAll(/^ +(\w+)\[[^\]]+\] = /gm)].map(([, name]) => `${name}[`),
    ...[...body.matchAll(/\bglobal\.(\w+) =/g)].map(([, name]) => `${name} = `),
  ]);
  assert.ok(filled.includes('key_typed[') && filled.includes('asking = '));
  for (const name of filled) assert.ok(top.includes(`\n${name}`), name);
});
