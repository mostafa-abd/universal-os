import assert from 'node:assert/strict';
import { test } from 'node:test';
import { largest, placeFor } from '../shell/src/shell/scroll-keys.js';

test('Page Up, Page Down, Home and End lead to a place that is there', () => {
  const area = { scrollTop: 300, scrollHeight: 1000, clientHeight: 400 };
  assert.equal(placeFor('Home', area), 0);
  assert.equal(placeFor('End', area), 600);
  assert.equal(placeFor('PageDown', { ...area, scrollTop: 0 }), 350);
  assert.equal(placeFor('PageDown', area), 600);
  assert.equal(placeFor('PageUp', area), 0);
  assert.equal(placeFor('a', area), null);
});

test('the largest place that can scroll is meant', () => {
  const side = { scrollHeight: 900, clientHeight: 400, clientWidth: 200 };
  const body = { scrollHeight: 900, clientHeight: 400, clientWidth: 600 };
  const full = { scrollHeight: 400, clientHeight: 400, clientWidth: 900 };
  assert.equal(largest([side, body, full]), body);
  assert.equal(largest([full]), undefined);
});
