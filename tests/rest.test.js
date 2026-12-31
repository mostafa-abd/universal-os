import assert from 'node:assert/strict';
import { test } from 'node:test';
import './pretend-home.js';

const { appOf } = await import('../shell/src/data/activity.js');
const {
  fullNews,
  groupOf,
  groupsOf,
  isAsleep,
  isUnsaved,
  lengthText,
  levelOf,
  namesOf,
  ranBefore,
  tellWindows,
  tightNews,
  WHY,
} = await import('../shell/src/data/rest.js');
const { prefs } = await import('../shell/src/core/prefs.js');

test('the saver is on from the first start, and an unknown level is the usual one', () => {
  assert.equal(prefs.appRest, 'balanced');
  assert.deepEqual(prefs.appRestNever, []);
  assert.deepEqual(['off', 'strong', 'much', undefined].map(levelOf), [
    'off',
    'strong',
    'balanced',
    'balanced',
  ]);
});

test('an app of the dock and its group of processes find each other', () => {
  for (const id of ['browser', 'terminal', 'player', 'writer', 'pdf', 'win-npp'])
    assert.equal(appOf(groupOf(id)), id);
  assert.equal(groupOf('linux-org.example.App'), 'flatpak:org.example.App');
  assert.equal(groupOf('web-whatsapp'), 'browser');
  assert.equal(groupOf('brave-web.example.com__-Profile_1'), 'browser');
  assert.equal(groupOf('waydroid-window'), 'android');
  assert.equal(groupOf('some-program'), null);
  assert.deepEqual(groupsOf('office'), ['writer', 'tables', 'slides', 'pdf']);
});

test('titles tell that something is not saved', () => {
  for (const title of ['*letter.txt', '● main.rs - Code', 'letter.txt*', 'a.svg* - Inkscape'])
    assert.ok(isUnsaved(title), title);
  assert.ok(isUnsaved('a.txt [modified]'));
  for (const title of ['letter.txt', '2 * 3 = 6', 'a – b', '', undefined])
    assert.ok(!isUnsaved(title), title);
});

test('the computer hears which windows can be seen', () => {
  const windows = [
    { id: 1, key: 'browser', title: 'News', seen: false },
    { id: 2, key: 'office', program: 'writer', title: 'Letter', seen: true },
    { id: 3, key: 'linux-org.example.App', title: '*Plan', seen: false },
    { id: 4, key: 'terminal', title: 'foot', seen: true, part: true },
  ];
  const isSeen = ({ seen }) => seen;
  const told = tellWindows(windows, isSeen, 2);
  assert.deepEqual(
    told.map(({ app, seen, careful }) => [app, seen, careful]),
    [
      ['browser', 'hidden', false],
      ['writer', 'front', false],
      ['flatpak:org.example.App', 'hidden', true],
      ['terminal', 'seen', true],
    ],
  );
});

test('a window that nobody knows keeps the apps awake that it could belong to', () => {
  const hidden = { id: 1, key: 'linux-org.example.App', title: 'Plan' };
  const strange = { id: 2, key: 'helper', title: 'Tools' };
  const own = { id: 3, key: 'browser', title: 'News' };
  const carefulWith = (isSeen) =>
    tellWindows([hidden, strange, own], isSeen).map(({ careful }) => careful);
  assert.deepEqual(
    carefulWith(({ id }) => id === 2),
    [true, false],
  );
  assert.deepEqual(
    carefulWith(() => false),
    [false, false],
  );
  const windows = [
    { id: 1, key: 'win-npp', title: 'Notepad' },
    { id: 2, key: 'wine-window', title: 'Setup' },
  ];
  assert.equal(tellWindows(windows, () => false)[0].careful, true);
});

test('Office sleeps when all of its open programs do', () => {
  assert.ok(isAsleep('office', ['writer'], ['writer', 'browser']));
  assert.ok(!isAsleep('office', ['writer'], ['writer', 'tables']));
  assert.ok(!isAsleep('browser', ['writer'], ['browser']));
  assert.ok(!isAsleep('files', ['writer'], ['writer']));
});

test('texts are short', () => {
  assert.equal(namesOf(['writer', 'tables', 'terminal']), 'Office, Terminal');
  assert.equal(namesOf(['writer', 'terminal', 'browser'], 1), 'Office and 2 more');
  assert.deepEqual([1, 80, 90, 3600, 7200].map(lengthText), [
    '1 second',
    '80 seconds',
    '2 minutes',
    '60 minutes',
    '2 hours',
  ]);
  assert.ok(WHY.sound);
});

test('an app that took all the memory is named, and can be opened again', () => {
  const say = (group) => [fullNews(group).id, fullNews(group).title];
  assert.deepEqual(say('browser'), ['browser', 'Brave was closed']);
  assert.deepEqual(say('writer')[0], 'office');
  assert.deepEqual(say('flatpak:org.gimp.GIMP')[1], 'GIMP was closed');
  assert.deepEqual(say(''), [null, 'An app was closed']);
});

test('before the memory is full, the biggest app is named', () => {
  const gimp = tightNews('flatpak:org.gimp.GIMP', 2.1e9);
  assert.match(gimp.text, /^GIMP uses 2\.1 GB\. Save your work/);
  assert.equal(tightNews('writer', 5e8).id, 'office');
  assert.deepEqual([tightNews('', 0).id, tightNews('', 0).title], [null, 'Memory is almost full']);
  assert.match(tightNews('', 0).text, /^Save your work/);
});

test('an app that ran before it was opened is told from one that starts slowly', () => {
  // The computer runs for 100 seconds, and the app was opened 12 seconds ago.
  const look = (start) => ({ at: 100_000, processes: [{ group: 'browser', start }] });
  assert.ok(ranBefore(look(8000), ['browser'], 12_000));
  assert.ok(!ranBefore(look(8900), ['browser'], 12_000));
  assert.ok(!ranBefore(look(8000), ['terminal'], 12_000));
});
