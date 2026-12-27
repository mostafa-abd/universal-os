import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  choose,
  describeProgram,
  emptyText,
  fateOf,
  groupsOf,
  hasPasswords,
  isKept,
  isMixed,
  largest,
  listOf,
  movingFor,
  nameOf,
  partName,
  programNow,
  sampleLook,
  sampleRoom,
  topOf,
  unreadFolder,
  windowsIn,
} from '../shell/src/data/setup-move.js';

const list = listOf(sampleLook, 2);

test('every partition says what becomes of it', () => {
  assert.deepEqual(sampleLook.parts.map(partName), ['System Reserved', 'Windows', 'Data', 'Work']);
  assert.equal(partName({ kind: 'other', name: '', number: 7 }), 'Partition 7');
  assert.match(fateOf({ kind: 'windows' }), /until you remove it yourself/);
  for (const kind of ['files', 'recovery', 'reserved', 'locked', 'other', 'something new'])
    assert.match(fateOf({ kind }), /^Remains unchanged/);
});

test('the list of the program in Windows comes first', () => {
  const package_ = { windows: 2, list: { from: { drive: 'C' }, files: [], programs: [] } };
  assert.equal(listOf({ ...sampleLook, package: package_ }, 2), package_.list);
  // One of another Windows does not count.
  assert.equal(listOf({ ...sampleLook, package: { ...package_, windows: 5 } }, 2), list);
  assert.equal(listOf({ ...sampleLook, package: null }, 2), list);
  assert.equal(windowsIn(sampleLook).length, 1);
  assert.deepEqual(listOf(null, 2), { files: [], programs: [] });
  assert.deepEqual(listOf(sampleLook, 3), { files: [], programs: [] });
});

test('everything is kept until somebody says otherwise, and the longest path decides', () => {
  const videos = 'C:\\Users\\Mona\\Videos';
  assert.equal(isKept(videos, list, {}), true);
  let choices = choose({}, videos, false, list);
  assert.equal(isKept(`${videos}\\Trip`, list, choices), false);
  assert.equal(isKept(`${videos} old`, list, choices), true);
  choices = choose(choices, `${videos}\\Trip`, true, list);
  assert.equal(isKept(`${videos}\\TRIP\\a.mp4`, list, choices), true);
  assert.equal(isKept(`${videos}\\Home`, list, choices), false);
  assert.ok(isMixed(videos, list, choices));
  // A new word about the folder counts for all of it.
  choices = choose(choices, videos, true, list);
  assert.deepEqual(choices, { [videos]: true });
  assert.ok(!isMixed(videos, list, choices));
  const left = { files: [{ from: videos, keep: false }], programs: [] };
  assert.equal(isKept(`${videos}\\a.mp4`, left, {}), false);
});

test('a folder that is turned off takes the entries of the list inside of it along', () => {
  const data = 'C:\\Users\\Mona\\AppData';
  const files = [
    { from: data, keep: true },
    { from: `${data}\\Roaming\\Notes`, keep: true },
    { from: `${data}\\Roaming\\Notes\\Cache`, keep: false, temporary: true },
    { from: `${data}\\Roaming\\vlc`, keep: false },
  ];
  const one = { from: { drive: 'C' }, files };
  assert.ok(isMixed(data, one, {}));
  const without = choose({}, data, false, one);
  for (const { from } of files) assert.equal(isKept(from, one, without), false, from);
  assert.ok(!isMixed(data, one, without));
  // The installer hears about each of them, because there the longest path decides too.
  assert.deepEqual(movingFor({ files: without, programs: {} }).files, [
    { from: `${data}\\Roaming\\Notes`, keep: false },
    { from: data, keep: false },
  ]);
  // Turned on again, everything is as it was decided in Windows.
  const again = choose(without, data, true, one);
  assert.deepEqual(
    files.map(({ from }) => isKept(from, one, again)),
    [true, true, false, false],
  );
});

test('a list with thousands of entries inside of kept folders stays short on the page', () => {
  const data = 'C:\\Users\\Mona\\AppData';
  const files = [{ from: data, keep: true }];
  for (let at = 0; at < 5000; at += 1)
    files.push({ from: `${data}\\Local\\App ${at}\\Cache`, keep: false });
  files.push({ from: 'C:\\Users\\Mona\\Videos', keep: true });
  const long = { from: { drive: 'C' }, files };
  assert.deepEqual(
    topOf(long).map(({ from }) => nameOf(from)),
    ['AppData', 'Videos'],
  );
  assert.equal(groupsOf(long).flatMap(([, all]) => all).length, 2);
  assert.ok(isMixed(data, long, {}));
  assert.ok(!isMixed('C:\\Users\\Mona\\Videos', long, {}));
  assert.equal(isKept(`${data}\\Local\\app 7\\CACHE\\x`, long, {}), false);
  assert.equal(isKept(`${data}\\Local\\app 7\\Settings`, long, {}), true);
  const one = `${data}\\Local\\App 7\\Cache`;
  assert.equal(isKept(one, long, { [one]: true }), true);
  // Whoever leaves the folder out has decided about all of it.
  assert.ok(!isMixed(data, long, { [data]: false }));
  const before = Date.now();
  for (let at = 0; at < 300; at += 1) isMixed(`${data}\\Local\\App ${at}`, long, {});
  for (let at = 0; at < 3000; at += 1) isKept(`${data}\\Local\\App ${at}\\x`, long, {});
  assert.ok(Date.now() - before < 2000);
});

test('a folder that could not be read is never called empty', () => {
  assert.equal(emptyText({ items: [], more: 0, unread: 0 }), 'This folder is empty');
  assert.match(emptyText({ items: [], more: 0, unread: 1 }), /could not be read/);
  assert.match(emptyText(unreadFolder), /could not be read/);
});

test('files are shown by person, and data of programs comes last', () => {
  const files = [
    'C:\\ProgramData',
    'C:\\Users\\Mona\\AppData',
    'C:\\Users\\Mona\\Desktop',
    'D:\\Music',
    'C:\\Projects',
    'C:\\Users\\Sam\\Desktop',
  ].map((from) => ({ from }));
  const names = groupsOf({ from: { drive: 'C' }, files }).map(([title, all]) => [
    title,
    all.length,
  ]);
  assert.deepEqual(names, [
    ['Files of Mona', 1],
    ['Drive C', 1],
    ['Files of Sam', 1],
    ['Data of programs', 2],
    ['Other drives', 1],
  ]);
  assert.equal(nameOf('C:\\Users\\Mona'), 'Mona');
});

test('a program says how it comes along, and promises nothing', () => {
  const [browser, tool] = list.programs;
  assert.equal(describeProgram(browser), 'Sample Browser for Linux is installed. You sign in once');
  assert.equal(describeProgram(tool), 'The version for Windows is used');
  assert.match(describeProgram({ ...tool, signin: 'x' }), /You should remain signed in/);
  assert.equal(
    describeProgram({ ...tool, expect: 'ask', account: false }),
    'The version for Windows is used',
  );
  const unknown = 'It is not known yet whether you will need to sign in.';
  assert.match(
    describeProgram({ ...tool, expect: 'ask', why: unknown }),
    /used\. If it has an acc/,
  );
  assert.equal(describeProgram({ expect: 'no', why: 'It is a driver' }), 'It is a driver');
  assert.match(describeProgram({ way: 'unknown' }), /is tried/);
  assert.equal(
    describeProgram({ way: 'unknown', expect: 'ask' }),
    'The version for Windows is tried',
  );
  assert.match(describeProgram({ way: 'wine', expect: 'ask', again: true }), /installed again/);
  assert.match(
    describeProgram({ ...browser, expect: 'ready', stays: true }),
    /You should remain signed in/,
  );
  assert.equal(
    describeProgram({ ...browser, expect: 'ready' }),
    'Sample Browser for Linux is installed',
  );
});

test('only a browser with passwords says that Windows has locked them', () => {
  const place = 'C:\\Users\\Mona\\AppData\\Local\\Browser\\User Data\\Default\\Login Data';
  assert.equal(hasPasswords({ locked: [place] }), true);
  assert.equal(hasPasswords({ locked: ['C:\\Users\\Mona\\chat\\Local State'] }), false);
  assert.equal(hasPasswords({}), false);
});

test('what needs the most room stays on the page after it was left out', () => {
  const room = sampleRoom([]);
  assert.equal(room.fits, false);
  const first = largest(room);
  assert.equal(first.length, 5);
  assert.ok(first[0].bytes >= first[1].bytes);
  const later = sampleRoom([first[0].from]);
  assert.equal(later.fits, true);
  assert.deepEqual(largest(later, first), first);
  const program = { kind: 'program', id: 'x', name: 'X', bytes: 1 };
  assert.deepEqual(largest({ items: [program] }, first), [...first, program]);
  assert.equal(
    largest({ items: [{ ...first[1], from: first[1].from.toUpperCase() }] }, first).length,
    5,
  );
});

test('the installer gets only what was chosen', () => {
  const [browser] = list.programs;
  assert.deepEqual(programNow(browser, {}), { keep: true, data: true });
  assert.deepEqual(programNow(browser, { [browser.id]: { keep: false } }), {
    keep: false,
    data: false,
  });
  assert.deepEqual(movingFor({ files: {}, programs: {} }), { files: [], programs: [] });
  assert.deepEqual(
    movingFor({ files: { 'C:\\a': false }, programs: { x: { keep: true, data: false } } }),
    { files: [{ from: 'C:\\a', keep: false }], programs: [{ id: 'x', keep: true, data: false }] },
  );
});
