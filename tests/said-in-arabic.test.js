import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { makeDictionary } from '../shell/src/core/language.js';
import { birthdayText } from '../shell/src/apps/contacts.js';
import { stepText } from '../shell/src/data/map-ask.js';
import { describeEvent, describeFound } from '../shell/src/data/updates.js';

// Sentences that are put together from pieces. The search for texts in the code cannot see them whole.
const { words } = JSON.parse(await readFile('shell/languages/ar.json', 'utf8'));
const look = makeDictionary('ar', words);
const isSaid = (text) => {
  const said = look(text)?.replace(/Universal OS|Debian/g, '');
  assert.ok(said && !/[A-Za-z]/.test(said), `${text} => ${said}`);
};

test('every step of a way', () => {
  const types = ['depart', 'arrive', 'roundabout', 'rotary', 'merge', 'on ramp', 'off ramp'];
  const turns = ['left', 'right', 'slight left', 'slight right', 'sharp left', 'sharp right'];
  for (const name of ['', 'شارع التحرير']) {
    for (const type of [...types, 'new name', 'turn'])
      isSaid(stepText({ maneuver: { type }, name }));
    for (const modifier of [...turns, 'straight', 'uturn'])
      isSaid(stepText({ maneuver: { type: 'turn', modifier }, name }));
    isSaid(stepText({ maneuver: { type: 'roundabout', exit: 2 }, name }));
  }
});

test('what an update brings, and what it was', () => {
  for (const bytes of [0, 42_000_000])
    for (const count of [1, 2, 3, 12]) {
      isSaid(describeFound({ count, bytes }));
      // Only the name and the number are the same in every language.
      if (count > 1 || bytes) isSaid(describeFound({ version: '0.3.0+1', count, bytes }));
      isSaid(describeEvent({ time: 0, what: 'update', count }).text);
    }
  isSaid(describeEvent({ time: 0, what: 'update', from: '0.2.0', version: '0.3.0' }).text);
});

test('when an event is', () => {
  for (const time of ['Starts now.', 'Started at 10:00.', 'Starts in 1 minute, at 10:00.'])
    isSaid(time);
  for (const time of ['Starts in 5 minutes, at 10:00.', 'Starts in 1 hour, at 10:00.'])
    isSaid(time);
  for (const day of ['today', 'tomorrow', 'on الجمعة 3 مايو'])
    for (const text of [`Starts ${day} at 10:00.`, `All day ${day}.`]) isSaid(text);
});

test('how old somebody is', () => {
  for (const year of [1990, 2016, 2024, 2025, 2026])
    isSaid(birthdayText(`${year}-02-03`, new Date(2026, 11, 26)).split(' · ')[1]);
});

test('what stands above the letter that is answered', () => {
  // The names of the months come from the language of the system.
  isSaid('22 ديسمبر 2026 at 9:05 ص');
  isSaid(`On ${look('22 ديسمبر 2026 at 9:05 ص')}, نور wrote:`);
  for (const text of ['Begin forwarded message:', 'From:', 'Subject:', 'Date:', 'To:'])
    isSaid(text);
});

test('how an app in the Dock and a network are called for a screen reader', () => {
  for (const text of ['Messages, 1 new', 'Mail, asleep', 'Mail, 3 new, asleep', '3 more, 2 new'])
    isSaid(text);
  for (const text of ['Strong signal', 'Good signal', 'Weak signal']) isSaid(text);
});
