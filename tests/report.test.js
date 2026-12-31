import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ISSUES,
  letterFor,
  pageFor,
  REPORT_MAIL,
  stopToTell,
  textOf,
  titleOf,
  titleOfStop,
} from '../shell/src/data/report.js';

test('a report has the words of the person first', () => {
  assert.equal(textOf(' It went white. \n', 'Version: 1\n'), 'It went white.\n\nVersion: 1');
  assert.equal(textOf('', 'Version: 1'), 'Version: 1');
});

test('the title says what stopped, or what the person wrote first', () => {
  assert.equal(titleOf('mail', 'I was reading'), 'Mail stopped unexpectedly');
  assert.equal(
    titleOf('universal-os-keeper.service', ''),
    'universal-os-keeper.service stopped unexpectedly',
  );
  assert.equal(titleOf('computer', ''), 'The computer stopped without being shut down');
  assert.equal(titleOf('', '\nNo sound\nsince today'), 'No sound');
  assert.equal(titleOf('', '  '), 'A problem');
  assert.equal(titleOf('', 'a'.repeat(200)).length, 80);
  assert.equal(
    titleOfStop('universal-os-keeper.service'),
    'A part of the system stopped unexpectedly',
  );
});

test('the page of GitHub gets exactly what was shown', () => {
  const text = 'No sound & no picture?\n\n```\na=b #1 “x”\n```';
  const { address, fits } = pageFor('No sound', text);
  const url = new URL(address);
  assert.ok(fits && address.startsWith(`${ISSUES}?`));
  // The bridge opens no address with spaces in it.
  assert.doesNotMatch(address, /\s/);
  assert.equal(url.searchParams.get('body'), text);
  assert.equal(url.searchParams.get('title'), 'No sound');
});

test('a report that is too long for an address is pasted', () => {
  const { address, fits } = pageFor('مشكلة', 'م'.repeat(3000));
  assert.equal(fits, false);
  assert.ok(address.length < 200 && !new URL(address).searchParams.has('body'));
});

test('a letter is a way only when there is an address', () => {
  assert.equal(REPORT_MAIL, '');
  const url = new URL(letterFor('a@example.com', 'x & y', '1\n2'));
  assert.equal(url.searchParams.get('subject'), 'x & y');
  assert.equal(url.searchParams.get('body'), '1\n2');
});

test('each stop is told once, and one that comes again and again once a day', () => {
  const stops = [
    { program: 'mail', time: 100_000 },
    { program: 'desktop', time: 90_000 },
  ];
  assert.equal(stopToTell([], {}), null);
  assert.equal(stopToTell(stops, {}).program, 'mail');
  assert.equal(stopToTell(stops, { mail: 100_000 }).program, 'desktop');
  assert.equal(stopToTell(stops, { mail: 50_000, desktop: 90_000 }), null);
  assert.equal(stopToTell(stops, { mail: 10_000, desktop: 90_000 }).program, 'mail');
});
