import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  asFile,
  carry,
  decide,
  FORMAT,
  makeWriter,
  partOf,
  takePart,
} from '../shell/src/core/saved.js';
import { defaults } from '../shell/src/core/prefs.js';

const folder = new URL('./states/', import.meta.url);
/** What each earlier version has really left in localStorage. */
const states = readdirSync(folder).map((name) => [
  name,
  JSON.parse(readFileSync(new URL(name, folder), 'utf8')),
]);
const file = (part, all, number = 1, format = FORMAT) =>
  JSON.parse(asFile(format, number, takePart(all, part)));
const filesOf = (all, number = 1) =>
  Object.fromEntries(
    ['settings', 'notes', 'reminders', 'calendar', 'music', 'automations', 'apps'].map((part) => [
      part,
      file(part, all, number),
    ]),
  );
const marks = (number, format = FORMAT) => ({
  format,
  numbers: {
    settings: number,
    notes: number,
    reminders: number,
    calendar: number,
    music: number,
    automations: number,
    apps: number,
  },
});

test('nothing of any earlier version is lost', () => {
  assert.ok(states.length >= 5);
  for (const [name, state] of states) {
    const { data, late, aside } = decide(state, {}, defaults);
    assert.deepEqual(data, state, name);
    assert.deepEqual(aside, [], name);
    // The files are written at the first start. The first versions had no events.
    assert.equal(late.length, 'events' in state ? 5 : 4, name);
    // And they are enough when the profile of the browser is gone.
    const again = decide(null, filesOf(data), defaults);
    assert.deepEqual(again.data, state, name);
    assert.deepEqual(again.late, [], name);
    assert.equal(again.isBehind, true, name);
    // Every value has a form that this version can read.
    assert.deepEqual(Object.values(again.unread), [{}, {}, {}, {}, {}, {}, {}], name);
  }
});

test('the newer one of the two homes wins', () => {
  const [, state] = states.at(-1);
  const newer = { ...state, theme: 'light', notes: [{ id: 9, text: 'New' }] };
  // The power went before localStorage was written.
  let result = decide({ ...state, saved: marks(4) }, filesOf(newer, 5), defaults);
  assert.equal(result.data.theme, 'light');
  assert.deepEqual(result.data.notes, newer.notes);
  assert.equal(result.numbers.notes, 5);
  // The disk was full, and the file could not be written.
  result = decide({ ...newer, saved: marks(6) }, filesOf(state, 5), defaults);
  assert.equal(result.data.theme, 'light');
  assert.deepEqual(result.late, ['settings', 'notes']);
  assert.equal(result.numbers.settings, 6);
  // Both are the same.
  result = decide({ ...state, saved: marks(5) }, filesOf(state, 5), defaults);
  assert.deepEqual([result.late, result.aside, result.isBehind], [[], [], false]);
});

test('what was written after going back to a version without files counts', () => {
  const [, state] = states.at(-1);
  // That version keeps the key "saved" as it is, and knows nothing of the files.
  const written = { ...state, notes: [{ id: 5, text: 'Written there' }, ...state.notes] };
  const { data, late } = decide({ ...written, saved: marks(5) }, filesOf(state, 5), defaults);
  assert.deepEqual(data.notes, written.notes);
  assert.ok(late.includes('notes'));
});

test('an empty profile never wins against notes', () => {
  const [, state] = states.at(-1);
  // A new profile: an older version has written all its defaults, with empty lists.
  const empty = { theme: 'dark', notes: [], reminders: [], events: [], installed: [] };
  const { data, aside } = decide(empty, filesOf(state, 5), defaults);
  assert.deepEqual(data.notes, state.notes);
  assert.deepEqual(data.events, state.events);
  assert.deepEqual(aside, []);
  // Something in it is put aside when the file is the newer one.
  const other = { ...state, notes: [{ id: 1, text: 'Other' }], saved: marks(2) };
  assert.deepEqual(decide(other, filesOf(state, 5), defaults).aside, ['notes']);
});

test('all notes can be deleted, and a reset stays a reset', () => {
  const [, state] = states.at(-1);
  const without = { ...state, notes: [], saved: marks(6) };
  assert.deepEqual(decide(without, filesOf(state, 5), defaults).data.notes, []);
  const reset = { notes: state.notes, saved: marks(6) };
  const { data } = decide(reset, filesOf(state, 5), defaults);
  assert.equal('theme' in data, false);
  assert.deepEqual(data.notes, state.notes);
});

test('each format is reached by small steps, and a copy stays readable', () => {
  const steps = {
    1: (data, part) => (part === 'notes' ? { notes: data.notes.map((n) => [n.id, n.text]) } : data),
    2: (data) => ('theme' in data ? { ...data, look: { theme: data.theme } } : data),
  };
  const [, state] = states[0];
  const { data, late } = decide(state, {}, defaults, 3, steps);
  assert.deepEqual(data.notes[0], [3, 'Shopping\n\nخبز، milk & <eggs>']);
  assert.deepEqual(data.look, { theme: 'dark' });
  assert.equal(late.length, 4);
  // Files of format 1 are written anew in the new form, and those of format 3 are not.
  const early = Object.fromEntries(Object.keys(defaults).map((key) => [key, state[key]]));
  assert.equal(decide(null, filesOf(early), defaults, 3, steps).late.length, 7);
  const now = Object.fromEntries(
    ['settings', 'notes', 'reminders', 'calendar', 'music', 'automations', 'apps'].map((p) => [
      p,
      file(p, data, 1, 3),
    ]),
  );
  assert.deepEqual(decide(null, now, defaults, 3, steps).late, []);
});

test('an older version leaves alone what it cannot read', () => {
  // A newer version made an object of the widgets, and has a setting that nobody knows here.
  const newer = {
    format: 2,
    number: 8,
    data: { theme: 'dark', widgets: { left: ['weather'] }, sky: [1] },
  };
  const here = carry(newer, defaults, 'settings', 1, {});
  assert.deepEqual(here.data, { theme: 'dark', sky: [1] });
  assert.deepEqual(here.unread, { widgets: { left: ['weather'] } });
  // It works with its own widgets meanwhile, and the ones of the newer version are still there.
  const written = JSON.parse(
    asFile(1, 9, { ...here.data, theme: 'light', widgets: ['calendar'] }, here.unread),
  );
  const again = carry(written, defaults, 'settings', 1, {});
  assert.deepEqual(again.data.widgets, ['calendar']);
  assert.deepEqual(again.unread, { widgets: { left: ['weather'] } });
  const forward = carry(written, { ...defaults, widgets: {} }, 'settings', 2, {
    1: (data) => ({ ...data, widgets: { left: data.widgets } }),
  });
  assert.deepEqual(forward.data, { theme: 'light', sky: [1], widgets: { left: ['weather'] } });
  assert.deepEqual(forward.unread, {});
});

test('damaged data does not stop the start', () => {
  const broken = { notes: 'text', dock: null, theme: 5, monitorEvery: '5', widgets: null };
  const { data, unread } = decide(broken, {}, defaults);
  assert.equal('notes' in data, false);
  assert.equal('widgets' in data, false);
  assert.equal(data.monitorEvery, '5');
  assert.equal(unread.notes.notes, 'text');
});

test('every kind of content has a file of its own', () => {
  assert.equal(partOf('notes'), 'notes');
  // A reset that keeps the notes keeps their folders too.
  assert.equal(partOf('noteFolders'), 'notes');
  assert.equal(partOf('stickies'), 'notes');
  assert.equal(partOf('reminderLists'), 'reminders');
  assert.equal(partOf('events'), 'calendar');
  assert.equal(partOf('liveApps'), 'apps');
  assert.equal(partOf('playlists'), 'music');
  assert.equal(partOf('automations'), 'automations');
  assert.equal(partOf('something new'), 'settings');
});

test('changes are written soon, not with every letter, and again when it failed', async () => {
  const pause = (time) => new Promise((resolve) => setTimeout(resolve, time));
  const sent = [];
  const results = [];
  let fails = false;
  const writer = makeWriter(
    async (part) => {
      if (fails) throw new Error('The disk is full');
      sent.push(part);
    },
    { onResult: (good) => results.push(good), pause: 60, retry: 40 },
  );
  writer.soon('notes');
  await pause(15);
  assert.deepEqual(sent, ['notes'], 'the first one at once');
  for (let i = 0; i < 5; i += 1) writer.soon('notes');
  writer.soon('settings');
  await pause(10);
  assert.equal(sent.length, 1);
  await pause(80);
  assert.deepEqual(sent, ['notes', 'notes', 'settings']);
  fails = true;
  writer.soon('calendar');
  await writer.flush();
  assert.equal(results.at(-1), false);
  fails = false;
  await pause(80);
  assert.deepEqual([sent.at(-1), results.at(-1)], ['calendar', true]);
});

test('turning off waits for a change that is still on its way', async () => {
  let arrive;
  const writer = makeWriter(() => new Promise((resolve) => (arrive = resolve)), { pause: 1 });
  writer.soon('notes');
  await new Promise((resolve) => setTimeout(resolve, 15));
  let isDone = false;
  const all = writer.flush().then(() => (isDone = true));
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(isDone, false);
  arrive();
  await all;
});
