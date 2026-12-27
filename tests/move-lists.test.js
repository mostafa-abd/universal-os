import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const options = { skip: process.platform !== 'win32' && 'needs Windows PowerShell' };
const helper = fileURLToPath(new URL('helpers/move-lists.ps1', import.meta.url));
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

let made;
/** What the functions say about a small made-up computer. */
function look() {
  if (made) return made;
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uos-lists-')));
  roots.push(root);
  const words = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Root', root];
  const run = spawnSync('powershell.exe', words, { encoding: 'utf8' });
  assert.equal(run.stderr, '');
  return (made = JSON.parse(run.stdout));
}

test('a program on a drive that is gone does not stop the search', options, () => {
  const { Gone, Games } = look();
  assert.deepEqual([Gone, Games], ['old-game ', 0]);
});

test('every tool of a maker is named, although they have one entry', options, () => {
  assert.deepEqual(look().Tools, ['jetbrains: PyCharm 2023.3, WebStorm 2024.1']);
});

test('the downloads never belong to a program that was opened from there', options, () => {
  assert.deepEqual(look().Folders, [
    'Downloads shared',
    'Downloads\\Tool own',
    'AppData\\Local shared',
    'AppData\\Local\\Programs shared',
    'AppData\\Local\\Programs\\Tool own',
    '.. shared',
    '..\\..\\Data\\Mine shared',
  ]);
});

test('the folder of a program is found when the list of Windows does not name it', options, () => {
  const { Places, Packed, Noted, Library } = look();
  assert.deepEqual(Places, ['Q:\\Apps\\Pick', 'Q:\\Apps\\cam', 'Q:\\Apps\\Maker\\One', '']);
  assert.equal(Packed, '2C6A1CF1E675A984B9A4292DF1451263');
  assert.deepEqual([Noted, Library], ['Q:\\Apps\\Tool', '']);
});

test('a second file with the same name does not take the first copy away', options, () => {
  assert.deepEqual(look().Twice, [1, 1, true]);
});

test(
  'a file with an unusual or very long name is copied when it is chosen by itself',
  options,
  () => {
    assert.deepEqual(look().Odd, ['odd/end ', 'odd/nul.txt', `odd/${'x'.repeat(90)}`]);
  },
);

test('a cache in a very full folder is counted once', options, () => {
  assert.deepEqual(look().Full, [202, 1]);
});

test('a folder that cannot be opened stays in the list, also with a program in it', options, () => {
  assert.deepEqual(look().Closed, ['Closed']);
});

test('a folder of the person is listed, also with a name that Windows uses', options, () => {
  assert.deepEqual(look().Named, ['Boot False True', 'Recovery False True', 'Windows True True']);
});
