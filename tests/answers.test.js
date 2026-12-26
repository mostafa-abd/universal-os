import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prefs } from '../shell/src/core/prefs.js';
import { exchange, readMoney } from '../shell/src/data/currencies.js';
import { findOwn } from '../shell/src/data/own-things.js';
import { answerTo, timeIn } from '../shell/src/data/quick-answers.js';
import { convert, workOut } from '../shell/src/data/sums.js';

test('sums know order, brackets, powers, percent and functions', () => {
  const sums = {
    '2+3x4': 14,
    '2 (3+4)^2': 98,
    '15% of 80': 12,
    '80 + 15%': 92,
    '80-10%': 72,
    'sqrt 16 + 1': 5,
    '5!': 120,
    '1,250 * 2': 2500,
    '-3^2': -9,
    '7 mod 3': 1,
    '(2+3': 5,
    '٣+٤': 7,
    '10/4=': 2.5,
  };
  for (const [text, result] of Object.entries(sums)) assert.equal(workOut(text), result, text);
});

test('what is no sum stays what it is', () => {
  for (const text of ['12', 'hello', 'e', 'pi', 'log file', 'a+b', '2+', '1/0', '', 'x2', '3 cats'])
    assert.equal(workOut(text), null, text);
});

test('units are turned into the ones that were asked for, or into the usual ones', () => {
  const units = {
    '12 km in miles': '7.4565 mi',
    '100km': '62.1371 mi',
    '70f to c': '21.1111 °C',
    '20°C': '68 °F',
    '1/2 cup in ml': '118.29 ml',
    '2 hours in minutes': '120 min',
    '1500 mb in gb': '1.5 GB',
    '1 feddan in m2': '4,200 m²',
  };
  for (const [text, result] of Object.entries(units))
    assert.equal(convert(text)?.text, result, text);
  for (const text of ['5 c', '12 km in kg', '3 cats', 'km', '5 m in m'])
    assert.equal(convert(text), null, text);
});

test('money is read in both orders and with signs', () => {
  assert.deepEqual(readMoney('100 usd in egp'), { number: 100, from: 'USD', to: 'EGP' });
  assert.deepEqual(readMoney('€1,250.50 to dollars'), { number: 1250.5, from: 'EUR', to: 'USD' });
  assert.deepEqual(readMoney('٢٠ دولار الى جنيه'), { number: 20, from: 'USD', to: 'EGP' });
  for (const text of ['usd', '3 all', '3 cup', '100 usd in usd', '100 usd in cats', '12'])
    assert.equal(readMoney(text), null, text);
  assert.equal(
    exchange({ number: 100, from: 'EUR', to: 'GBP' }, { USD: 1, EUR: 0.8, GBP: 0.4 }),
    '50 GBP',
  );
  assert.equal(exchange({ number: 1, from: 'EUR', to: 'XOF' }, { USD: 1, EUR: 0.8 }), null);
});

test('rates are only shown after a yes', () => {
  Object.assign(prefs, { askRates: false, currencyRates: { at: 0, rates: { USD: 1, EGP: 50 } } });
  assert.equal(answerTo('100 usd in egp').kind, 'ask');
  prefs.askRates = true;
  assert.equal(answerTo('100 usd in egp').title, '5,000 EGP');
  assert.equal(answerTo('100 usd in egp').copy, '5000 EGP');
  assert.equal(answerTo('3 cup').kind, 'unit');
  assert.equal(answerTo('report'), null);
});

test('the time in another city', () => {
  const now = new Date('2026-01-10T12:00:00Z');
  assert.equal(timeIn('time in tokyo', now).time.replace(/\s/g, ' '), '9:00 PM');
  assert.equal(timeIn('New York time', now).time.replace(/\s/g, ' '), '7:00 AM');
  assert.equal(timeIn('time in mumbai', now).name, 'Mumbai');
  assert.equal(timeIn('time in nowhere', now), null);
  assert.equal(timeIn('screen time', now), null);
});

test('events, reminders and notes are found, coming events first', () => {
  Object.assign(prefs, {
    events: [
      { id: 1, title: 'Dentist', date: '2026-01-02' },
      { id: 2, title: 'Dentist again', date: '2026-03-02' },
    ],
    reminders: [{ text: 'Call the dentist', done: false }],
    notes: [{ id: 4, text: 'Teeth\nThe dentist said so' }],
  });
  const found = findOwn(['dentist'], new Date('2026-02-01T12:00'));
  assert.deepEqual(
    found.map(({ title }) => title),
    ['Dentist again', 'Dentist', 'Call the dentist', 'Teeth'],
  );
  assert.equal(findOwn(['dentist', 'said'])[0].value, '4');
  // "All" has it in every list, and the list of its own is not known here.
  assert.equal(found.find(({ app }) => app === 'reminders').value, 'all');
  assert.deepEqual(findOwn([]), []);
});
