import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  grouped,
  newFormula,
  pressFormula,
  preview,
  solve,
  written,
} from '../shell/src/core/formula.js';
import {
  digitsOf,
  flipBit,
  newProgrammer,
  pressProgrammer,
  setProgrammer,
  spaced,
} from '../shell/src/core/programmer.js';
import {
  addToDate,
  between,
  changeMoney,
  convert,
  converted,
  currencies,
  currencyName,
  measures,
  readRates,
} from '../shell/src/data/units.js';

const type = (keys, options) =>
  keys.split(' ').reduce((state, key) => pressFormula(state, key, options), newFormula());
const value = (text, options) => written(solve(text, options));

test('a formula follows the rules of mathematics', () => {
  assert.equal(value('2+3×4'), '14');
  assert.equal(value('0.1+0.2'), '0.3');
  assert.equal(value('2^3^2'), '512');
  assert.equal(value('−2²'), '−4');
  assert.equal(value('(−2)²'), '4');
  assert.equal(value('2π'), written(2 * Math.PI));
  assert.equal(value('3(4+1)'), '15');
  assert.equal(value('5!÷3!'), '20');
  assert.equal(value('−7mod3'), '2');
  assert.equal(value('(−7)mod3'), '2');
  assert.equal(value('3ʸ√27'), '3');
  assert.equal(value('√(9)+∛(−8)'), '1');
  assert.equal(value('6.02E23×2'), '1.204E24');
  assert.equal(value('10−2−3'), '5');
  assert.equal(value('2×(3+4'), '14');
});

test('percent is a part of what stands before it', () => {
  assert.equal(value('200+10%'), '220');
  assert.equal(value('200−10%'), '180');
  assert.equal(value('200×10%'), '20');
  assert.equal(value('50%'), '0.5');
  assert.equal(value('100+(10%)'), '100.1');
});

test('angles are exact, in degrees and in radians', () => {
  assert.equal(value('sin(30)'), '0.5');
  assert.equal(value('sin(180)'), '0');
  assert.equal(value('cos(90)'), '0');
  assert.equal(value('tan(45)'), '1');
  assert.equal(value('sin⁻¹(1)'), '90');
  assert.equal(value('sin(π÷2)', { degrees: false }), '1');
  assert.equal(value('ln(e)'), '1');
  assert.equal(value('log(1000)'), '3');
});

test('what has no result says why', () => {
  assert.throws(() => solve('5÷0'), /divided by 0/);
  assert.throws(() => solve('tan(90)'), /tangent/);
  assert.throws(() => solve('√(−1)'), /negative/);
  assert.throws(() => solve('171!'), /too large/);
  assert.throws(() => solve('2.5!'), /whole/);
  for (const text of ['', '2+', '2)', 'alert(1)', '()', '2..3', 'constructor(1)'])
    assert.throws(() => solve(text), Error, text);
});

test('keys build a formula', () => {
  assert.equal(type('1 2 + 7 =').text, '19');
  assert.equal(type('1 2 + 7 =').above, '12+7');
  assert.equal(type('2 + 3 × 4 =').text, '14');
  assert.equal(type('8 − × 2 =').text, '16');
  assert.equal(type('5 × − 2 =').text, '−10');
  assert.equal(type('. 1 + . 2 =').text, '0.3');
  assert.equal(type('0 0 7').text, '7');
  assert.equal(type('1 . 2 . 3').text, '1.23');
  assert.equal(type('1 2 3 ⌫').text, '12');
  assert.equal(type('sin ⌫').text, '');
  assert.equal(type('9 = 5').text, '5');
  assert.equal(type('9 + 1 = + 5 =').text, '15');
  assert.equal(type('9 + 1 = √').text, '√(10)');
  assert.equal(type('2 + =').text, '2');
  assert.equal(type('2 + 3 C').text, '');
  assert.equal(type('6 E 2 3').text, '6E23');
  assert.equal(type('6 E − 2 =').text, '0.06');
  assert.equal(type('4 1/x =').text, '0.25');
  assert.equal(type(') × +').text, '');
  assert.equal(type('5 ÷ 0 =').problem, 'Nothing can be divided by 0');
  assert.equal(type('5 ÷ 0 = ⌫ 2 =').text, '2.5');
});

test('the sign of the last number changes, and changes back', () => {
  assert.equal(type('5 ±').text, '−5');
  assert.equal(type('5 ± ±').text, '5');
  assert.equal(type('2 + 5 ±').text, '2+(−5)');
  assert.equal(type('2 + 5 ± =').text, '−3');
  assert.equal(type('2 + 5 ± ±').text, '2+5');
  assert.equal(type('2 + 5 ± = ±').text, '3');
});

test('the result can be seen while typing', () => {
  assert.equal(preview(type('2 + 3')), '5');
  assert.equal(preview(type('2 + 3 ×')), '5');
  assert.equal(preview(type('2 5')), '');
  assert.equal(preview(type('5 ÷ 0')), '');
  assert.equal(grouped('1234567.1234+9999E10'), '1,234,567.1234+9,999E10');
  assert.equal(written(1 / 3), '0.33333333333333');
  assert.equal(written(1.5e-9), '1.5E−9');
});

const bits = (keys, settings) => keys.split(' ').reduce(pressProgrammer, newProgrammer(settings));

test('whole numbers stay in their bits', () => {
  assert.equal(bits('F F', { base: 16 }).value, 255n);
  assert.equal(bits('1 2 8', { bits: 8 }).value, 12n);
  assert.equal(bits('1 2 7 + 1 =', { bits: 8 }).value, -128n);
  assert.equal(bits('2 5 5 + 1 =', { bits: 8, signed: false }).value, 0n);
  assert.equal(bits('6 AND 3 =').value, 2n);
  assert.equal(bits('6 XOR 3 OR 8 =').value, 13n);
  assert.equal(bits('1 << 4 =').value, 16n);
  assert.equal(bits('0 NOT').value, -1n);
  assert.equal(bits('1 7 mod 5 =').value, 2n);
  assert.match(bits('1 ÷ 0 =').problem, /divided by 0/);
  assert.equal(bits('8', { base: 8 }).value, 0n);
  assert.equal(bits('1 2 3 ⌫').value, 12n);
  assert.equal(bits('5 + − 2 =').value, 3n);
  assert.equal(bits('C AC C', { base: 16 }).value, 12n);
});

test('a number is written in every base', () => {
  const minus = bits('1 ±', { bits: 16 });
  assert.equal(digitsOf(minus.value, 16, 16), 'FFFF');
  assert.equal(digitsOf(minus.value, 10, 16), '−1');
  assert.equal(setProgrammer(minus, { signed: false }).value, 65535n);
  assert.equal(setProgrammer(bits('5 1 3'), { bits: 8 }).value, 1n);
  assert.equal(flipBit(newProgrammer(), 63).value, -(2n ** 63n));
  assert.equal(spaced('11110000', 2), '1111 0000');
  assert.equal(spaced('12345', 10), '12,345');
});

test('units become other units, and the same again', () => {
  const show = (...args) => converted(convert(...args));
  assert.equal(show('length', 1, 'in', 'cm'), 2.54);
  assert.equal(show('temperature', 100, 'c', 'f'), 212);
  assert.equal(show('temperature', -40, 'f', 'c'), -40);
  assert.equal(show('weight', 1, 'lb', 'g'), 453.59237);
  assert.equal(show('data', 1, 'gib', 'mb'), 1073.741824);
  assert.equal(show('fuel', 5, 'l100', 'kml'), 20);
  for (const [measure, { units, from }] of Object.entries(measures)) {
    const ids = units.map(([id]) => id);
    assert.equal(new Set(ids).size, ids.length, measure);
    for (const id of from) assert.ok(ids.includes(id), `${measure} ${id}`);
    for (const id of ids)
      assert.equal(converted(convert(measure, convert(measure, 7, ids[0], id), id, ids[0])), 7, id);
  }
});

test('money is changed with the rates of one day', () => {
  const list = readRates(
    '{"date":"2026-12-24","usd":{"usd":1,"egp":50,"eur":0.5,"xyz":2,"gbp":-1}}',
  );
  assert.deepEqual(list, { date: '2026-12-24', rates: { EGP: 50, USD: 1, EUR: 0.5 } });
  assert.equal(changeMoney(10, 'EUR', 'EGP', list), 1000);
  assert.throws(() => readRates('{"date":"2026-12-24"}'));
  for (const code of currencies) assert.notEqual(currencyName(code), code, code);
});

test('dates are counted with their months', () => {
  assert.deepEqual(between('2026-12-25', '2024-02-29'), {
    ...{ days: 1030, years: 2, months: 9, rest: 26 },
  });
  assert.equal(addToDate('2026-01-31', { months: 1 }), '2026-02-28');
  assert.equal(addToDate('2024-02-29', { years: 1 }), '2025-02-28');
  assert.equal(addToDate('2026-01-15', { months: -1, days: -20 }), '2025-11-25');
});

test('numbers can be written with Arabic digits, as in the field of the converter', () => {
  assert.equal(solve('٣'), 3);
  assert.equal(solve('٣٫٥ × ٢٫٥'), 8.75);
  assert.equal(solve('١٬٠٠٠ + 1'), 1001);
});
