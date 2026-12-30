/** Fonts for languages and icons of the user, as far as no page is needed. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchIcons, pictureInIcns, plain } from '../shell/src/data/icon-library.js';
import {
  facesOf,
  familiesOf,
  forAllApps,
  scripts,
  without,
} from '../shell/src/data/language-fonts.js';

test('each language has its font, and only for its own letters', () => {
  const chosen = { latin: 'Amiri', arabic: 'Cairo' };
  assert.equal(familiesOf(chosen), 'own-arabic, own-latin, ');
  assert.equal(familiesOf({}), '');
  assert.deepEqual(without(chosen, 'Cairo'), { latin: 'Amiri' });
  const styles = [
    { own: 'a.ttf', weight: 80, slant: 0 },
    { own: 'a.ttf', weight: 200, slant: 0 },
    { own: 'i.ttf', weight: 80, slant: 100 },
    { weight: 80, slant: 0 },
  ];
  const faces = facesOf('arabic', { styles });
  assert.deepEqual(
    faces.map(({ file, weight, style }) => [file, weight, style]),
    [
      ['a.ttf', '400 700', 'normal'],
      ['i.ttf', '400', 'italic'],
    ],
  );
  assert.ok(faces.every(({ range }) => range === scripts.arabic.range));
});

test('all apps get the font for English letters first, and each font once', () => {
  const chosen = {
    thai: 'Kanit',
    arabic: 'Cairo',
    latin: 'Amiri',
    greek: 'Amiri',
    hebrew: 'Cairo',
  };
  assert.deepEqual(forAllApps(chosen), ['Amiri', ['Cairo', 'Kanit']]);
  assert.deepEqual(forAllApps({ arabic: 'Cairo' }), ['', ['Cairo']]);
  assert.deepEqual(forAllApps({}), ['', []]);
});

test('pictures find their apps by name', () => {
  assert.equal(plain('Google-Chrome_icon (1) 512x512@2x.png'), 'googlechrome');
  const files = ['Finder.icns', 'safari.png', 'Google Chrome.png', 'Notes.txt', 'App Store.svg'];
  const found = matchIcons(
    [
      ['files', 'Files'],
      ['browser', 'Brave'],
      ['notes', 'Notes'],
      ['store', 'u store'],
      ['com.google.Chrome', 'Google Chrome'],
    ],
    files.map((name) => ({ name, path: `Icons/${name}` })),
  );
  assert.deepEqual(Object.fromEntries(found), {
    files: 'Icons/Finder.icns',
    browser: 'Icons/safari.png',
    store: 'Icons/App Store.svg',
    'com.google.Chrome': 'Icons/Google Chrome.png',
  });
});

test('the largest picture of a Mac icon is taken, and a broken file does no harm', () => {
  const png = (length) => [0x89, 0x50, 0x4e, 0x47, ...Array(length - 4).fill(1)];
  const part = (type, data) => {
    const length = data.length + 8;
    return [...Buffer.from(type), 0, 0, length >> 8, length & 255, ...data];
  };
  const parts = [...part('ic07', png(20)), ...part('ic10', png(300)), ...part('TOC ', [1, 2])];
  const bytes = Uint8Array.from([...Buffer.from('icns'), 0, 0, 0, 0, ...parts]);
  assert.equal(pictureInIcns(bytes).length, 300);
  for (let end = 0; end < bytes.length; end++) pictureInIcns(bytes.subarray(0, end));
  assert.equal(pictureInIcns(Uint8Array.from(png(40))), null);
});
