/** Pictures of windows have no holes where something moved. */
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { fillGaps } = await import('../shell/src/shell/window-looks.js');

/** One letter for each point: a space is a gap. */
const pointsOf = (rows) =>
  Uint8ClampedArray.from(
    [...rows.join('')].flatMap((sign) =>
      sign === ' ' ? [0, 0, 0, 0] : [sign.charCodeAt(0), 0, 0, 255],
    ),
  );
const rowsOf = (points, width) => {
  const signs = [];
  for (let at = 0; at < points.length; at += 4)
    signs.push(points[at + 3] ? String.fromCharCode(points[at]) : ' ');
  return signs.join('').match(new RegExp(`.{${width}}`, 'g'));
};
const filled = (rows) => {
  const points = pointsOf(rows);
  const had = fillGaps(points, rows[0].length, rows.length);
  return [had, rowsOf(points, rows[0].length)];
};

test('what is missing gets the color next to it', () => {
  assert.deepEqual(filled(['  ab', 'c  d', 'ef  ']), [true, ['aaab', 'cccd', 'efff']]);
});

test('a whole row that is missing looks like the nearest one', () => {
  assert.deepEqual(filled(['    ', 'abcd', '    ', '    ']), [
    true,
    ['abcd', 'abcd', 'abcd', 'abcd'],
  ]);
});

test('a picture without gaps, and one without anything, stay as they are', () => {
  assert.deepEqual(filled(['ab', 'cd']), [false, ['ab', 'cd']]);
  assert.deepEqual(filled(['  ', '  ']), [false, ['  ', '  ']]);
});
