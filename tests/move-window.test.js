import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { lock } from '../migration/extension/lock.js';
import { openLocked } from './helpers/read-locked.js';
import { open } from './helpers/read-uosmove.js';

const read = (name) => readFileSync(new URL(`../migration/${name}`, import.meta.url), 'utf8');
const arabic = JSON.parse(read('windows/ar.json'));
const page = read('windows/Move-Window.ps1');
const writer = read('windows/Move-Package.ps1');
const find = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);

test('every text of the window has an Arabic one', () => {
  const map = JSON.parse(read('app-map.json'));
  const used = [
    ...find(page, /\bT '([^']+)'/g),
    ...find(page, /\$Pages = (.+)/g).flatMap((line) => find(line, /'([^']+)'/g)),
    ...find(page, /\$States = (.+)/g).flatMap((line) => find(line, /'([^']+)'/g)),
    // Why a program is expected to be signed in, or not.
    ...find(writer, /return '(?:ready|ask|no)', '([^']+)'/g),
    ...find(writer, /@\{ return 'no', \$\(.*'([^']+)' \}\) \}/g),
    ...map.programs.flatMap(({ signInNote, reason, offer }) => [signInNote, reason, offer]),
    // How a browser exports its passwords.
    ...find(page, /\$Export = @\{([^]+?)\n\}/g).flatMap((all) => find(all, /'([^']+)',?\n/g)),
    ...find(page, /\$Export\[\$id\] \+ '([^']+)'/g),
    // What can go wrong.
    ...find(writer, /throw '([^']+)'/g),
    ...find(read('windows/Programs.ps1') + writer, /New-LeftOut (?:\S+|'[^']+') '([^']+)'/g),
    ...find(read('windows/Common.ps1'), /& \$Tell \S+ '([^']+)'/g),
    ...find(read('windows/Move-Files.ps1'), /New-LeftOut \S+ '([^']+)'/g),
    ...find(read('windows/Programs.ps1'), /return '([a-z][^']+ [^']+)'/g),
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos', 'Saved Games'],
  ];
  assert.ok(used.length > 150);
  assert.deepEqual(
    [...new Set(used.filter(Boolean))].filter((text) => !arabic[text]),
    [],
  );
});

test('an Arabic text has the same places for names and sizes', () => {
  // Windows PowerShell does not tell "Left" from "left" here.
  const names = Object.keys(arabic).map((text) => text.toLowerCase());
  assert.equal(new Set(names).size, names.length);
  // One word for a password everywhere: the one that Universal OS uses.
  assert.doesNotMatch(JSON.stringify(arabic) + read('extension/ar.js'), /مرور/);
  // To keep something is not to save it.
  for (const [text, words] of Object.entries(arabic))
    if (/\b(keep|kept)\b/i.test(text)) assert.doesNotMatch(words, /حفظ/, text);
  const places = (text) => find(text, /(\{\d\})/g).toSorted();
  for (const [text, words] of Object.entries(arabic)) {
    assert.deepEqual(places(words), places(text), text);
    if (/[a-z]/i.test(text)) assert.match(words, /[\u0600-\u06ff]/, text);
  }
});

test('whoever chooses files reads that the Recycle Bin does not come along', () => {
  assert.match(read('windows/Move-Files.ps1'), /\$EveryDrive = '\$RECYCLE\.BIN'/);
  assert.match(read('windows/Move-Window.ps1'), /T 'Everything [^']+ the Recycle Bin\.'/);
  assert.match(read('../shell/src/apps/setup-move.js'), /Recycle Bin of Windows are not kept/);
});

test('the window has no network and starts from the file next to it', () => {
  const files = [
    'Move-Window',
    'Move-Work',
    'Move-Package',
    'Move-Files',
    'Move-Space',
    'New-MoveDisk',
    'Lock',
  ];
  for (const name of files) {
    const text = read(`windows/${name}.ps1`);
    assert.doesNotMatch(
      text,
      /Invoke-(WebRequest|RestMethod)|Net\.WebClient|HttpClient|Start-BitsTransfer/,
      name,
    );
    assert.doesNotMatch(text, /[^ -~\s]/, `${name} is read as ASCII by Windows PowerShell`);
  }
  assert.match(read('windows/Move to Universal OS.cmd'), /-STA .*-File "%~dp0Move-Window\.ps1"/);
});

test('a new virtual disk has no letter before it is formatted', () => {
  const text = read('windows/New-MoveDisk.ps1');
  assert.match(text, /Mount-DiskImage .*-NoDriveLetter/);
  // It waits for the word of the program, and cleans up when the program is gone.
  assert.match(text, /while \(-not .*Get-Process -Id \$Owner/);
  assert.match(text, /if \(-not \[IO\.File\]::Exists\("\$Answer\.close"\)\) \{ throw/);
  assert.ok(text.indexOf('Format-Volume') < text.indexOf('-AssignDriveLetter'));
  assert.equal(text.match(/-AssignDriveLetter/g).length, 1);
  assert.doesNotMatch(text, /automount/i);
});

const options = { skip: process.platform !== 'win32' && 'needs Windows PowerShell' };
const helper = fileURLToPath(new URL('helpers/move-window.ps1', import.meta.url));
const show = (...words) => {
  const start = ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, ...words];
  const run = spawnSync('powershell.exe', start, { encoding: 'utf8' });
  assert.equal(run.stderr, '');
  return JSON.parse(run.stdout);
};

test('every page is there in both languages', options, () => {
  const pages = show();
  assert.equal(Object.keys(pages).length, 24);
  for (const [name, texts] of Object.entries(pages)) {
    assert.ok(texts.length > 8, name);
    if (!name.endsWith('-ar')) continue;
    // An English sentence on an Arabic page is a text that nobody translated.
    const plain = texts.filter((text) => /^[A-Z][a-z]+ [a-z]+ [a-z]+/.test(text));
    assert.deepEqual(plain, [], name);
  }
  const files = pages['2-files-en'];
  assert.ok(files.includes('C:\\Family trip.mp4'));
  assert.ok(files.includes('2.3 GB, not decided, therefore kept'));
  // A folder of the person on another drive stays there, so nothing else is said about it.
  assert.ok(files.indexOf('E:\\My music') > files.indexOf('Drive E:'));
  assert.ok(files.indexOf('Drive E:') > files.indexOf('Your folders'));
  assert.ok(files.includes('Folders on your network') && files.includes('\\\\server\\Sam'));
  // The folders of programs have three groups, each with its size.
  for (const text of [
    'Folders that belong to no listed program',
    '3.0 GB',
    'Folders of programs that you do not transfer',
    '2.0 GB, stays behind, because its program or its data is not transferred',
    'Folders of programs that you transfer',
    '4.0 GB, kept, because its program is transferred',
    '5.2 GB',
  ])
    assert.ok(files.includes(text), text);
  const gone = 'C:\\Users\\Sam\\AppData\\Local\\Microsoft\\Office  (2.0 GB)';
  assert.ok(pages['5-summary-en'].includes(gone));
  assert.ok(pages['5-summary-en'].includes('Temporary files of programs  (5.2 GB)'));
  assert.ok(pages['5-summary-en'].some((text) => text.startsWith('C:\\Family trip.mp4')));
  // What waits on another built-in drive is said, and only when there is something.
  const later =
    'Programs on other drives (6.2 GB) are transferred when there is enough space. Their files remain on those drives.';
  for (const name of ['5-summary-en', '5-space-en', '7-space-en'])
    assert.ok(pages[name].includes(later), name);
  // Below the largest folders: where they can be moved to. The package goes to drive E:.
  const words = pages['5-space-en'];
  const room = words.findIndex((text) => text.includes('Drive F: has 28.0 GB available.'));
  assert.ok(room > words.indexOf('The largest folders'));
  assert.match(words[room], /^Drive E: has 210\.\d GB available\.\s+Drive F:/);
  assert.ok(!pages['5-summary-en'].some((text) => text.startsWith('Drive F: has')));
  assert.equal(pages['7-end-en'].filter((text) => text.startsWith('-  ')).length, 4);
  assert.ok(pages['5-summary-en'].includes('Visual Studio Code, 2.6 GB'));
  assert.ok(!pages['4-password-en'].some((text) => text.includes('Developer mode')));
  // Every profile has its own state.
  const signIns = pages['4-sign-ins-en'];
  assert.ok(signIns.includes('Profile: Home') && signIns.includes('Profile: Work'));
  assert.ok(signIns.includes('Sign-ins: chrome - Work.uosmove, saved at 10:32'));
});

test('all pages work while sizes are still counted, and a problem is told calmly', options, () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uos-window-')));
  try {
    const walk = show('-Walk', root);
    assert.equal(walk.Early, false, 'Next has to wait for the programs');
    const way = ['Files', 'Programs', 'Sign-ins', 'Summary', 'Sign-ins', 'Programs', 'Files'];
    const pages = [...way, 'Welcome', 'Files', 'Programs', 'Sign-ins', 'Summary'];
    const expected = ['en', 'ar'].flatMap((language) =>
      [...pages, ...pages].map((page) => `${language} ${page}`),
    );
    assert.deepEqual(walk.Steps, expected);
    assert.ok(walk.Still > 20, `only ${walk.Still} pages while it was counting`);
    assert.equal(walk.Rows, 13, 'every program has its row, also the unknown ones');
    // A bad password is explained next to it. Without one, "Create" waits for a decision.
    const short = 'The password must have at least 10 characters.';
    const other = 'The two passwords do not match.';
    assert.deepEqual(walk.Told.slice(0, 2), [short, other]);
    assert.ok(walk.Told.includes(arabic[short]) && walk.Told.includes(arabic[other]));
    assert.match(walk.Locks, /^(False True )+$/);
    // Nothing went wrong so far. Then the timer failed twice, but there was one box at a time.
    assert.deepEqual(walk.Boxes.slice(0, walk.Calm), []);
    assert.ok(walk.Loud >= 1 && walk.Boxes.length > walk.Loud);
    // A failed search has its own page with a way to go on, and no box.
    assert.deepEqual([walk.Failed.Boxes, walk.Failed.Usable], [0, true]);
    assert.equal(walk.Failed.Next, arabic['Try again']);
    const told = arabic['Your programs and files could not be read. Select "Try again".'];
    assert.ok(walk.Failed.Text.includes(told));
    for (const text of walk.Boxes) assert.equal(text, walk.Boxes[0]);
    assert.ok(Object.values(arabic).includes(walk.Boxes[0]), 'only a text of the window is shown');
    assert.match(walk.Log, /RuntimeException 0x[0-9A-F]{8}/);
    assert.match(walk.Log, /PropertyNotFoundException 0x[0-9A-F]{8}\s+Step-Next:\d+/);
    assert.match(
      walk.Log,
      /RuntimeException 0x[0-9A-F]{8} +Read-Secret:\d+/,
      'work next to the window',
    );
    assert.doesNotMatch(walk.Log, /secret|Users|[A-Z]:\\/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  'the summary and the last page say whether there is space for the replacement',
  options,
  () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uos-window-')));
    try {
      // Files that have a size and take no room.
      for (const [folder, size] of [
        ['Videos', 5e9],
        ['Old', 1e9],
      ]) {
        const file = join(root, folder, 'film.bin');
        mkdirSync(join(root, folder));
        writeFileSync(file, '');
        assert.equal(spawnSync('fsutil', ['sparse', 'setflag', file]).status, 0);
        truncateSync(file, size);
      }
      for (const [folder, name] of [
        ['Small', 's.bin'],
        ['Temp', 't.tmp'],
      ]) {
        mkdirSync(join(root, folder));
        writeFileSync(join(root, folder, name), 'x'.repeat(1000));
      }
      const seen = show('-Fit', root);
      const free = 'Can be made available: 16 GB';
      const more = 'The calculation is still in progress.';
      assert.equal(seen.Early[0], `Required so far: 16 GB. ${more}`);
      // It does not fit, and the package can still be created.
      const red = ['Required: 19 GB', free, 'Missing: 3 GB', 'Visible', true];
      assert.deepEqual(seen.Red, red);
      assert.deepEqual(seen.Kept, red);
      const green = ['Required: 16 GB', free, 'There is enough space.', 'Collapsed', true];
      assert.deepEqual(seen.Left, green);
      assert.deepEqual(seen.Green, green, 'it is counted again after the person comes back');
      assert.deepEqual(
        [seen.Here[1], seen.Here[2]],
        ['Can be made available: 15 GB', 'Missing: 3 GB'],
      );
      // A small folder waits for the button. Temporary files do not, also when they are gone.
      assert.deepEqual(seen.Returned, [1000, 0]);
      assert.equal(seen.Counting, false);
      assert.deepEqual(seen.Counted, [0, true]);
      assert.equal(seen.Trial, false);
      assert.ok(seen.Words.includes('Videos, 4.7 GB'));
      // The page of Windows, the older program for it, or one calm sentence.
      const [first, second] = ['ms-settings:storagesense', 'cleanmgr.exe'];
      assert.deepEqual(seen.Opened, [first, second, first, second, first]);
      assert.equal(seen.Boxes.length, 1);
      assert.ok(arabic[seen.Boxes[0]]);
      assert.equal(seen.Last, 1);
      assert.ok(!seen.Words.some((text) => text.startsWith('Programs on other drives')));
      const cannot = 'The replacement of Windows cannot start yet';
      assert.ok(!seen.End.includes(cannot) && !seen.EndGreen.includes(cannot));
      assert.ok(seen.EndRed.includes(cannot) && seen.EndRed.includes('Missing: 6 GB'));
      assert.ok(seen.EndRed.some((text) => text.startsWith('-  When there is enough space')));
      assert.ok(seen.EndArabic.includes(arabic[cannot]));
      for (const text of [...seen.Arabic, ...seen.EndArabic]) {
        assert.doesNotMatch(text, /^[A-Z][a-z]+ [a-z]+ [a-z]+/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('the buttons lead from the choice to a finished package', options, async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uos-window-')));
  try {
    const password = 'four words are enough';
    const save = async (browser, profile) => {
      const file = await lock({ version: 1, browser, profile, cookies: [] }, password);
      writeFileSync(join(root, `${browser}.uosmove`), file);
    };
    await save('edge', 'Default');
    await save('chrome', 'Work');
    writeFileSync(join(root, 'passwords.csv'), 'name,url,username,password\na,b,c,made-up');
    const done = show('-Pack', root);
    assert.deepEqual(done.Seen, [
      'less than 1 MB, kept',
      'less than 1 MB, stays behind',
      1,
      'This folder is empty.',
      'This folder could not be opened. It is not known what it contains.',
    ]);
    assert.deepEqual([done.Error, done.Files, done.Page], [null, 5, 'Summary']);
    // Each wrong file is refused with its reason.
    assert.equal(done.Early, false, 'a file that is still being checked is not forgotten');
    assert.equal(done.Told.pop(), false, 'only what is in the package can be deleted');
    assert.deepEqual(
      done.Told.map((text) => text.split('.')[0]),
      [
        'Your password does not open this file',
        'This file belongs to another browser',
        'This file contains the name of another profile',
        'This file was not created by the extension',
        'This is not a file with exported passwords',
        'This file is already selected for another profile',
      ],
    );
    // The exported passwords are deleted only after the button was pressed.
    assert.deepEqual([done.Offered, done.Gone], [true, true]);
    assert.ok(done.After.includes('The exported files with your passwords have been deleted.'));
    assert.deepEqual(done.Boxes, []);
    assert.match(done.Again, /already contains a package/);
    const move = JSON.parse(readFileSync(join(done.Folder, 'move.json'), 'utf8'));
    const { chrome, edge } = Object.fromEntries(move.programs.map((one) => [one.id, one]));
    assert.deepEqual(edge.signin, [
      { in: 'signin/edge-1.uosmove', profile: 'Default', folder: 'Default' },
    ]);
    assert.deepEqual([edge.expect, chrome.expect], ['ready', 'ask']);
    assert.equal(
      open(readFileSync(join(done.Folder, chrome.signin[0].in)), password).profile,
      'Work',
    );
    const [secret, ...rest] = openLocked(join(done.Folder, 'locked'), password);
    assert.deepEqual(
      [secret.kind, secret.program, secret.folder],
      ['passwords', 'chrome', 'Profile 1'],
    );
    assert.match(secret.data.toString(), /made-up$/);
    assert.deepEqual(rest, []);
    assert.deepEqual(
      move.files.map(({ keep, decided, place }) => [keep, decided, place]),
      [
        [true, true, 'package'],
        [false, true, 'stays'],
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
