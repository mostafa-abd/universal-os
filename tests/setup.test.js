import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { defaults, prefs } from '../shell/src/core/prefs.js';
import { helps, helpsIn, settingsFrom } from '../shell/src/data/first-start.js';
import { languages } from '../shell/src/data/languages.js';
import { dayOf, problemWithLastGroup, sampleKey } from '../shell/src/data/recovery-key.js';
import {
  asSystemName,
  canReplace,
  choiceAfter,
  describeDisk,
  firstChoice,
  describeNetwork,
  hasWindows,
  modeFor,
  problemWith,
  requestFor,
  sampleDisks,
  sizeOf,
  stepsFor,
  suggestUser,
  systemNameOf,
  warningFor,
  work,
  regionOfWindows,
} from '../shell/src/data/setup.js';

// The country decides how dates and numbers are written.
prefs.region = 'US';

const answers = {
  mode: 'whole',
  confirmed: true,
  name: ' Mona Adel ',
  user: 'mona',
  password: 'correct horse',
  again: 'correct horse',
  encrypt: true,
  zone: 'Africa/Cairo',
  host: 'universal-os',
};
const [windows, empty] = sampleDisks;

test('capital letters and spaces in the name of the computer become what is allowed', () => {
  const answers = { name: 'Mostafa', user: asSystemName('Mostafa'), password: 'long enough' };
  for (const host of ['Mostafa', 'My Computer', 'OFFICE_2'])
    assert.equal(problemWith({ ...answers, again: 'long enough', host: asSystemName(host) }), '');
  assert.equal(asSystemName('My Computer'), 'my-computer');
  assert.equal(systemNameOf(' Mostafa '), 'mostafa');
});

test('an account name is suggested from the name', () => {
  assert.equal(suggestUser('Mona Adel'), 'mona');
  assert.equal(suggestUser('Zoë'), 'zoe');
  assert.equal(suggestUser('2Pac Shakur'), 'pac');
  assert.equal(suggestUser('منى'), '');
  assert.equal(suggestUser(''), '');
});

test('good answers have no problem', () => {
  assert.equal(problemWith(answers), '');
  assert.equal(problemWith({ ...answers, name: 'منى عادل' }), '');
});

test('answers that the installer would refuse are found before', () => {
  const wrong = {
    name: ['', '  ', 'a:b', 'x'.repeat(65)],
    user: ['', 'Mona', '2mona', 'mona-', 'mona adel', 'root', 'live', 'a'.repeat(32)],
    host: ['', '-a', 'My PC'],
    password: ['short', 'كلمة سر طويلة'],
  };
  for (const [key, values] of Object.entries(wrong))
    for (const value of values) {
      const next = { ...answers, [key]: value };
      if (key === 'password') next.again = value;
      assert.notEqual(problemWith(next), '', `${key}: ${value}`);
    }
  assert.match(problemWith({ ...answers, again: 'other' }), /not identical/);
});

test('the last page names everything that is lost', () => {
  const { title, text, button } = warningFor(windows, 'whole');
  assert.match(title, /erased/);
  for (const part of [windows.model, '512 GB', 'Windows', 'Files']) assert.ok(text.includes(part));
  assert.match(button, /Erase/);
});

test('installing next to Windows does not speak of erasing', () => {
  const { title, text, button } = warningFor(windows, 'beside');
  assert.doesNotMatch(title + text + button, /erase/i);
  assert.match(text, /120 GB/);
});

test('Windows can be replaced once, and after that the way back stays open', () => {
  assert.ok(hasWindows(windows) && !hasWindows(empty));
  // The reason why it cannot be replaced has to be seen.
  assert.ok(hasWindows({ contents: ['Windows, encrypted with BitLocker'] }));
  assert.ok(canReplace(windows) && !canReplace(empty));
  const replace = { problem: 'The first partition begins too early', back: true };
  assert.ok(canReplace({ ...windows, replace }));
  assert.ok(!canReplace({ ...windows, replace: { ...replace, back: false } }));
});

test('erasing never takes the place of another answer', () => {
  const none = { disk: null, mode: '' };
  for (const mode of ['whole', 'replace', ''])
    assert.deepEqual(choiceAfter(windows, mode), { disk: windows.id, mode });
  const replace = { problem: 'Windows is hibernated', back: false };
  assert.deepEqual(choiceAfter({ ...windows, replace }, 'replace'), none);
  assert.deepEqual(choiceAfter({ ...windows, beside: { free: 0 } }, 'beside'), none);
  assert.deepEqual(choiceAfter({ ...windows, problem: 'It is in use' }, 'whole'), none);
  assert.deepEqual(choiceAfter(undefined, 'replace'), none);
});

test('only an empty disk is erased without a decision, and Windows is replaced with its files kept', () => {
  assert.equal(modeFor(windows), 'replace');
  assert.equal(modeFor(empty), 'whole');
  const replace = { problem: 'Windows is hibernated', back: false };
  assert.equal(modeFor({ ...windows, replace }), '');
  assert.equal(modeFor({ ...empty, contents: ['Files'] }), '');
  assert.equal(modeFor({ ...empty, contents: ['A Linux system', 'Files'] }), '');
});

test('only a disk where Windows is kept is chosen by itself, and only when there is no other', () => {
  const none = { disk: null, mode: '' };
  const stick = { ...empty, id: 'stick', removable: true };
  assert.deepEqual(firstChoice([stick, windows]), { disk: windows.id, mode: 'replace' });
  assert.deepEqual(firstChoice([windows, { ...empty, removable: false }]), none);
  assert.deepEqual(firstChoice([{ ...empty, removable: false }]), none);
  assert.deepEqual(firstChoice([{ ...windows, problem: 'It is in use' }]), none);
  const replace = { problem: 'Windows is hibernated', back: false };
  assert.deepEqual(firstChoice([{ ...windows, replace }]), none);
  assert.deepEqual(firstChoice([]), none);
});

test('disks are described in a few words', () => {
  assert.equal(describeDisk(windows), 'Contains Windows and Files');
  assert.equal(describeDisk(empty), 'Empty');
  assert.equal(
    describeDisk({ contents: ['An encrypted Linux system'] }),
    'Contains an encrypted Linux system',
  );
  assert.equal(sizeOf(1e12), '1 TB');
  assert.equal(sizeOf(1.5e12), '1.5 TB');
  assert.equal(sizeOf(500_107_862_016), '500 GB');
});

test('the installer gets the disk as it was shown', () => {
  const request = requestFor(answers, windows, ['us', 'ara']);
  assert.deepEqual(
    [request.disk, request.size, request.state, request.removable],
    [windows.id, windows.size, windows.state, false],
  );
  assert.equal(request.name, 'Mona Adel');
  assert.equal(request.confirmed, true);
  assert.deepEqual(request.layouts, ['us', 'ara']);
  assert.ok(!('again' in request));
  const chosen = { language: 'ar', region: 'EG', helps: ['reader'] };
  const { language, region, helps } = requestFor({ ...answers, ...chosen }, windows, ['us']);
  assert.deepEqual({ language, region, helps }, chosen);
});

test('language and help are asked first, and the new system begins with them', () => {
  assert.deepEqual(stepsFor(answers).slice(0, 3), ['language', 'keyboard', 'access']);
  const chosen = helpsIn({ ...defaults, textSize: 125, reader: true }, defaults);
  assert.deepEqual(chosen, ['large-text', 'reader']);
  assert.deepEqual(helpsIn(defaults, defaults), []);
  assert.deepEqual(settingsFrom({ language: 'ar', region: 'EG', helps: chosen }, languages), {
    language: 'ar',
    region: 'EG',
    textSize: 125,
    reader: true,
  });
  // A system that was installed before knows nothing of it.
  assert.deepEqual(settingsFrom(undefined, languages), {});
  assert.deepEqual(settingsFrom({ language: 'xx', region: 'x', helps: ['rm'] }, languages), {});
});

test('the page about the network says how the computer is connected', () => {
  assert.equal(stepsFor(answers).indexOf('network'), 4);
  assert.equal(describeNetwork(undefined).online, false);
  assert.equal(describeNetwork({ wired: false, name: null }).state, 'Not connected');
  assert.equal(describeNetwork({ wired: true, name: null }).online, true);
  assert.match(describeNetwork({ wired: false, name: 'Home' }).state, /“Home”/);
});

test('the installer and the page know the same names', async () => {
  const text = await readFile('system/src/bin/universal-os-installer/request.rs', 'utf8');
  const [, list] = text.match(/const HELPS: .*? = \[(.*?)\];/);
  assert.deepEqual(
    JSON.parse(`[${list}]`),
    helps.map(([id]) => id),
  );
});

test('the summary is the last question, after the recovery key of an encrypted disk', () => {
  assert.deepEqual(stepsFor(answers).slice(-3), ['user', 'key', 'summary']);
  assert.deepEqual(stepsFor({ encrypt: false }).slice(-2), ['user', 'summary']);
});

test('the installer gets a recovery key only for an encrypted disk', () => {
  const withKey = { ...answers, key: sampleKey, lastGroup: 'x' };
  assert.equal(requestFor(withKey, windows, ['us']).key, sampleKey);
  assert.equal(requestFor({ ...withKey, encrypt: false }, windows, ['us']).key, null);
  assert.ok(!('lastGroup' in requestFor(withKey, windows, ['us'])));
});

test('updates are loaded only with a network, and only if they are wanted', () => {
  const wants = (more) => requestFor({ ...answers, ...more }, windows, ['us']).updates;
  assert.equal(wants({ updates: true, online: true }), true);
  assert.equal(wants({ updates: true, online: false }), false);
  assert.equal(wants({ updates: false, online: true }), false);
  assert.equal(wants({}), false);
});

test('every step of the installer has its words', async () => {
  const folder = 'system/src/bin/universal-os-installer/';
  const texts = await Promise.all(
    ['main.rs', 'install.rs', 'swap.rs', 'updates.rs'].map((name) =>
      readFile(folder + name, 'utf8'),
    ),
  );
  const steps = texts.join('').matchAll(/tell\("(\w+)"|=> \("(\w+)", [A-Z]|step: "(\w+)"/g);
  const names = new Set([...steps].map((found) => found.slice(1).find(Boolean)));
  assert.deepEqual([...names].sort(), Object.keys(work).sort());
});

test('the last group shows that the key was written down', () => {
  for (const typed of ['ESAMP', 'esamp', ' Esamp-'])
    assert.equal(problemWithLastGroup(sampleKey, typed), '');
  assert.match(problemWithLastGroup(sampleKey, ''), /Write the key down/);
  for (const typed of ['SAMPL', 'ESAM', sampleKey])
    assert.match(problemWithLastGroup(sampleKey, typed), /not the last group/);
  assert.equal(dayOf('2026-12-23'), 'December 23, 2026');
});

test('the place of Windows brings its own pages and its own warning', () => {
  const steps = stepsFor({ ...answers, mode: 'replace' });
  assert.deepEqual(steps.slice(5, 9), ['disk', 'files', 'programs', 'user']);
  assert.ok(!stepsFor(answers).includes('files'));
  const { points, button, ...warning } = warningFor(windows, 'replace');
  const title = warning.title;
  const text = points.join(' ');
  assert.match(text, /stays on the disk with all its files until you remove it yourself/);
  assert.doesNotMatch(title + text + button, /erase/i);
  const moving = { files: [], programs: [] };
  const request = requestFor({ ...answers, mode: 'replace', windows: 2, moving }, windows, ['us']);
  assert.deepEqual([request.windows, request.moving], [2, moving]);
  assert.ok(!('moving' in requestFor({ ...answers, moving }, windows, ['us'])));
});

test('the Windows that was there says where the computer is', () => {
  const egypt = { country: 'EG', zone: 'Africa/Cairo' };
  assert.deepEqual(regionOfWindows({ zone: 'Egypt Standard Time', country: 'EG' }), egypt);
  // Many people never set the country, and the clock is right.
  assert.deepEqual(regionOfWindows({ zone: 'Egypt Standard Time', country: 'US' }), egypt);
  assert.deepEqual(regionOfWindows({ zone: 'Egypt Standard Time', country: '' }), egypt);
  // One name of Windows stands for several countries with the same clock.
  const rome = regionOfWindows({ zone: 'W. Europe Standard Time', country: 'IT' });
  assert.deepEqual(rome, { country: 'IT', zone: 'Europe/Rome' });
  for (const unknown of [undefined, {}, { zone: 'UTC', country: 'US' }, { zone: 'Nowhere' }])
    assert.equal(regionOfWindows(unknown), null);
});
