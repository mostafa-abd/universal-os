import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openLocked } from './helpers/read-locked.js';

const script = fileURLToPath(new URL('helpers/move-package.ps1', import.meta.url));
const options = { skip: process.platform !== 'win32' && 'it runs in Windows' };
const kinds = ['normal', 'trial', 'running', 'full', 'inside', 'used', 'badfile', 'stop', 'open'];
const password = 'four words are enough';
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

let made;
/** Packs a small made-up computer in each of these ways, and gives what is in the packages. */
function pack(kind) {
  made ??= makeAll();
  const { root, results, sizes, pieces, film } = made;
  const folder = join(root, kind, 'Universal OS Move');
  const move = existsSync(join(folder, 'move.json'))
    ? JSON.parse(readFileSync(join(folder, 'move.json'), 'utf8'))
    : null;
  const names = existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll(sep, '/'))
    : [];
  return { root, sizes, pieces, film, result: results[kinds.indexOf(kind)], folder, move, names };
}

function makeAll() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uos-move-')));
  roots.push(root);
  const words = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Root', root];
  const run = spawnSync('powershell.exe', [...words, '-Case', kinds.join(','), '-Word', password], {
    encoding: 'utf8',
  });
  assert.equal(run.stderr, '');
  return { root, ...JSON.parse(run.stdout) };
}

/** What every package must keep to, whatever is in it. */
function checkPackage({ folder, move, names }) {
  const lines = readFileSync(join(folder, 'files.sha256'), 'utf8').split('\n').filter(Boolean);
  const listed = lines.map((line) => line.slice(66));
  assert.deepEqual(listed, listed.toSorted());
  assert.deepEqual(
    names.filter((name) => !/^(move\.json|files\.sha256)$/.test(name)).toSorted(),
    listed,
  );
  for (const line of lines) {
    const bytes = readFileSync(join(folder, line.slice(66)));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), line.slice(0, 64), line);
    // Nothing that opens an account lies there as it is.
    assert.doesNotMatch(bytes.toString(), /secret-/, line);
  }
  const paths = move.files.map(({ from }) => from);
  assert.equal(new Set(paths).size, paths.length);
  // Only temporary files and personal folders with a place of their own may lie inside of another entry.
  const own = move.files.filter(({ temporary }) => !temporary);
  for (const a of own)
    for (const b of own)
      if (a.from.startsWith(`${b.from}\\`))
        assert.ok(a.to && !a.to.startsWith(`${b.to}/`), `${a.from} is in ${b.from}`);
  for (const { id, way, expect, why, parts } of move.programs) {
    assert.match(id, /^[a-z0-9][a-z0-9-]*$/);
    assert.ok(['linux', 'wine', 'web', 'alternative', 'unknown'].includes(way), id);
    assert.ok(['ready', 'ask', 'no'].includes(expect) && why, id);
    for (const part of parts) {
      assert.match(part.to, /^~\/[^/]/);
      if (part.in) assert.ok(existsSync(join(folder, part.in)), part.in);
    }
  }
}

const short = (path, root) => path.slice(root.length + 1).replaceAll('\\', '/');

test('a real move: files stay in place, programs and sign-ins come along', options, () => {
  const all = pack('normal');
  assert.equal(all.result.error, undefined);
  checkPackage(all);
  const { move, root, names } = all;
  // The letters of the drives go along, because they are the names that people know.
  const { drive, serial, drives } = move.from;
  assert.ok(drives.some((one) => one.drive === drive && one.serial === serial));
  assert.ok(drives.every((one) => /^[A-Z]$/.test(one.drive) && /^[0-9A-F]+$/i.test(one.serial)));
  const entries = move.files.filter(({ temporary }) => !temporary);
  const files = Object.fromEntries(entries.map((file) => [short(file.from, root), file]));
  assert.deepEqual(Object.keys(files).toSorted(), [
    'c/Games/notes.txt',
    'c/Old stuff/a.txt',
    'c/Old stuff/b.txt',
    'c/Old stuff/cloud too.txt',
    'c/Program Files/Lost',
    'c/ProgramData/Shared',
    'c/Users/Name/.cache',
    'c/Users/Name/.claude',
    'c/Users/Name/.claude.json',
    'c/Users/Name/.tool',
    'c/Users/Name/.vscode/extensions',
    'c/Users/Name/AppData/Local/Microsoft/Edge',
    'c/Users/Name/AppData/Local/Microsoft/Office',
    'c/Users/Name/AppData/Local/Microsoft/Somebody',
    'c/Users/Name/AppData/LocalLow/Studio',
    'c/Users/Name/AppData/Roaming/Game',
    'c/Users/Name/AppData/Roaming/Notes',
    'c/Users/Name/AppData/Roaming/Telegram Desktop',
    'c/Users/Name/AppData/Roaming/Thrice',
    'c/Users/Name/AppData/Roaming/Twice',
    'c/Users/Name/AppData/Roaming/vlc',
    'c/Users/Name/Documents',
    'c/Users/Name/Downloads',
    'c/Users/Name/OneDrive',
    'c/Users/Name/OneDrive/Pictures',
    'c/Users/Name/Work',
    'c/holiday.mp4',
    'e/Series',
  ]);
  for (const file of move.files) assert.equal(file.place, 'stays');
  assert.ok(!names.some((name) => name.startsWith('files/')));
  // VLC is not transferred, so its folder stays behind too. What nobody knows is kept.
  const inAppData = (name) => files[`c/Users/Name/AppData/${name}`];
  assert.deepEqual(
    ['Roaming/vlc', 'Roaming/Notes', 'Local/Microsoft/Somebody'].map((name) => {
      const { keep, decided } = inAppData(name);
      return [keep, decided];
    }),
    [
      [false, true],
      [true, false],
      [true, false],
    ],
  );
  // What programs make again stays behind, and only where it is certain.
  const caches = move.files.filter(({ temporary }) => temporary);
  const inEdge = 'c/Users/Name/AppData/Local/Microsoft/Edge/User Data/Default';
  assert.deepEqual(caches.map(({ from }) => short(from, root)).toSorted(), [
    'c/Users/Name/.cache/huggingface/hub',
    'c/Users/Name/.cache/tool',
    `${inEdge}/Cache`,
    `${inEdge}/Service Worker/CacheStorage`,
    'c/Users/Name/AppData/Local/Temp',
    'c/Users/Name/AppData/Roaming/Notes/Cache',
  ]);
  for (const { keep, decided, bytes, count } of caches) {
    assert.deepEqual([keep, decided, count], [false, false, 1]);
    assert.ok(bytes > 0);
  }
  const documents = files['c/Users/Name/Documents'];
  assert.deepEqual([documents.keep, documents.decided, documents.to], [true, true, '~/Documents']);
  assert.equal(files['c/Users/Name/Downloads'].keep, false);
  assert.equal(files['c/Old stuff/a.txt'].keep, false);
  // The same places as those of the installer.
  const inDrive = `~/From Windows/Drive ${root[0].toUpperCase()}/`;
  const old = files['c/Old stuff/b.txt'];
  assert.equal(old.to, inDrive + old.from.slice(3).replaceAll('\\', '/'));
  // Nobody decided about these, so they are kept and named.
  for (const name of ['c/Users/Name/Work', 'c/Games/notes.txt', 'c/Program Files/Lost', 'e/Series'])
    assert.deepEqual([files[name].keep, files[name].decided], [true, false], name);
  assert.equal(files['e/Series'].to, null);

  const programs = Object.fromEntries(move.programs.map((program) => [program.id, program]));
  assert.deepEqual(
    [programs.edge.expect, programs.edge.signin, programs.edge.parts.length],
    ['ask', [{ in: 'signin/edge-1.uosmove', profile: 'Home', folder: 'Default' }], 2],
  );
  assert.deepEqual(
    programs.edge.parts.map(({ to }) => to),
    ['~/.config/microsoft-edge/Default/Bookmarks', '~/.config/microsoft-edge/Profile 1/Bookmarks'],
  );
  assert.deepEqual(
    [programs.vlc.keep, programs.vlc.data, programs.vlc.expect],
    [false, false, 'no'],
  );
  assert.deepEqual([programs['x-mouse'].way, programs['x-mouse'].expect], ['alternative', 'no']);
  // A replacement is only an offer. What nobody tried is not called ready.
  const paint = programs.paintdotnet;
  assert.deepEqual([paint.way, paint.offer, paint.expect], ['wine', 'Pinta', 'ask']);
  assert.deepEqual([programs.notes.way, programs.notes.expect], ['unknown', 'ask']);
  assert.match(programs['skype-store'].why, /Microsoft Store/);
  // Two names for one folder are one program with the data of both.
  assert.equal(programs.thrice, undefined);
  assert.deepEqual([programs.twice.name, programs.twice.parts.length], ['Twice, Thrice', 3]);
  // Everything of Telegram opens the account, so it is only in the locked folder.
  assert.deepEqual([programs.telegram.expect, programs.telegram.parts], ['ready', []]);
  assert.deepEqual(
    [programs['github-cli'].expect, programs['claude-code'].expect],
    ['ready', 'ready'],
  );
  const bound = move.left.find(({ from }) => from.endsWith('Notes\\Local State'));
  assert.match(bound.why, /locked by Windows/);
  const again = move.left.find(({ why }) => why === 'can be downloaded again');
  assert.ok(again.from.endsWith('.vscode\\extensions'));
  assert.ok(names.some((name) => /vscode.*extensions\.json$/.test(name)));
  assert.ok(!names.some((name) => name.endsWith('x.js')));
  // What is kept and cannot be taken along is named. What stays behind is not.
  const named = (reason) =>
    move.left
      .filter(({ why }) => why === reason)
      .map(({ from }) => short(from, root))
      .toSorted();
  assert.deepEqual(named('a link to another place'), [
    'c/Old stuff/link',
    'c/Shortcut',
    'c/Users/Name/Work/elsewhere',
  ]);
  assert.deepEqual(named('stored online only'), [
    'c/Old stuff/cloud too.txt',
    'c/Users/Name/Work/cloud.txt',
  ]);
  if (made.closed) assert.deepEqual(named('could not be read'), ['c/Users/Name/Work/closed']);
  // The other drive stays, so its program is not copied.
  assert.equal(programs['big-game'].parts[0].in, null);
});

test('a trial copies what was chosen, and nothing else', options, () => {
  const all = pack('trial');
  assert.equal(all.result.error, undefined);
  checkPackage(all);
  const { move, root, names } = all;
  assert.equal(move.trial, true);
  const placed = move.files.filter(({ place }) => place === 'package');
  assert.deepEqual(placed.map(({ from }) => short(from, root)).toSorted(), [
    'c/Old stuff/b.txt',
    'c/Users/Name/Documents',
    'c/Users/Name/OneDrive',
    'c/Users/Name/OneDrive/Pictures',
    'c/holiday.mp4',
  ]);
  for (const file of placed) assert.ok(existsSync(join(all.folder, file.in)), file.in);
  // Pictures lie in OneDrive and are copied once, and nothing of them is called missing.
  assert.equal(names.filter((name) => name.endsWith('/OneDrive/Pictures/2025/cat.jpg')).length, 1);
  assert.ok(!move.left.some(({ from }) => from.includes('OneDrive')));
  assert.ok(names.some((name) => name.endsWith('/Documents/old/note.txt')));
  assert.equal(move.programs.find(({ id }) => id === 'edge').expect, 'ready');
  assert.equal(move.programs.find(({ id }) => id === 'github-cli').expect, 'ask');
  assert.ok(move.left.some(({ from }) => from === 'GitHub CLI'));
  assert.ok(
    move.left.some(({ from, why }) => from.endsWith('projects') && /your choice/.test(why)),
  );
  assert.ok(!names.some((name) => name.includes('talk.jsonl')));
  assert.ok(move.programs.find(({ id }) => id === 'big-game').parts[0].in);
  // A name in Arabic letters gives the same id in every package, whatever else is on the list.
  const arabic = 'سن';
  const mark = createHash('sha256').update(arabic).digest('hex').slice(0, 8);
  assert.equal(move.programs.find(({ name }) => name === arabic).id, `app-${mark}`);
});

test('what opens an account is in the package only in a locked form', options, () => {
  const all = pack('normal');
  const { root } = all;
  const items = openLocked(join(all.folder, 'locked'), password);
  const seen = items.map(({ program, kind = 'file', folder, from, to, data }) => [
    `${program} ${kind} ${folder ?? '-'} ${data}`,
    short(from, root),
    to,
  ]);
  const edge = '~/.config/microsoft-edge';
  const data = 'c/Users/Name/AppData';
  const notes = `~/.local/share/universal-os/windows/notes/drive_${root[0].toLowerCase()}`;
  const find = (start) => seen.find(([text]) => text.startsWith(start));
  assert.deepEqual(seen.map(([text]) => text).toSorted(), [
    'claude-code file - secret-account',
    'claude-code file - secret-claude',
    'edge file Default secret-db',
    'edge file Default secret-local',
    'edge file Profile 1 secret-work',
    'edge passwords Profile 1 secret-csv',
    'github-cli token - secret-token',
    'notes file - secret-notes',
    'telegram file - secret-telegram',
  ]);
  assert.deepEqual(find('edge file Profile 1').slice(1), [
    `${data}/Local/Microsoft/Edge/User Data/Profile 1/Local Storage/leveldb/3.log`,
    `${edge}/Profile 1/Local Storage/leveldb/3.log`,
  ]);
  assert.equal(find('claude-code file - secret-claude')[2], '~/.claude/.credentials.json');
  assert.equal(find('telegram')[2], '~/.local/share/TelegramDesktop/tdata/key');
  assert.ok(find('notes')[2].startsWith(notes) && find('notes')[2].endsWith('/Network/Cookies'));
  assert.deepEqual([find('github-cli')[2], find('edge passwords')[2]], [null, null]);
  // In a trial, chosen files are looked through too. Nobody owns them.
  const trial = openLocked(join(pack('trial').folder, 'locked'), password);
  const mine = trial
    .filter(({ program }) => program === null)
    .map(({ to, data }) => `${to} ${data}`);
  assert.deepEqual(mine.toSorted(), [
    '~/Documents/old/.npmrc secret-npm',
    '~/Documents/old/id_rsa secret-key',
  ]);
  assert.equal(trial.filter(({ kind }) => kind === 'token').length, 0);
});

test('a wrong password and a changed locked file are refused', options, () => {
  const folder = join(pack('normal').folder, 'locked');
  assert.throws(() => openLocked(folder, 'four words are wrong'), /password is wrong/);
  const copy = join(roots[0], 'changed');
  /** Opens a copy of the folder after something happened to it. */
  const after = (change) => {
    rmSync(copy, { recursive: true, force: true });
    cpSync(folder, copy, { recursive: true });
    change((name) => join(copy, name));
    return () => openLocked(copy, password);
  };
  assert.doesNotThrow(after(() => {}));
  const flip = (place) => (at) => {
    const bytes = readFileSync(at('0001'));
    bytes[place < 0 ? bytes.length + place : place] ^= 1;
    writeFileSync(at('0001'), bytes);
  };
  // In the mark, the salt, the IV, the data and the HMAC.
  assert.throws(after(flip(0)), /Not a locked file/);
  for (const place of [9, 30, 45, -40, -1]) assert.throws(after(flip(place)), /was changed/, place);
  const cut = (count) => (at) =>
    writeFileSync(at('0002'), readFileSync(at('0002')).subarray(0, -count));
  assert.throws(after(cut(1)), /Not a locked file/);
  assert.throws(after(cut(16)), /Not a locked file|was changed/);
  const swap = (at) => {
    copyFileSync(at('0001'), at('x'));
    copyFileSync(at('0002'), at('0001'));
    copyFileSync(at('x'), at('0002'));
  };
  assert.throws(after(swap), /not the file the index names/);
  // Every file starts in its own way, so equal files do not look equal.
  const starts = readdirSync(folder).map((name) => readFileSync(join(folder, name)));
  assert.equal(new Set(starts.map((bytes) => bytes.toString('hex', 24, 40))).size, starts.length);
  assert.equal(new Set(starts.map((bytes) => bytes.toString('hex', 8, 24))).size, 1);
});

test('without a password, what opens an account is only named', options, () => {
  const { move, names } = pack('open');
  assert.ok(!names.some((name) => name.startsWith('locked/')));
  const lost = move.left.find(({ program }) => program === 'telegram');
  assert.equal(lost.to, '~/.local/share/TelegramDesktop/tdata');
  const telegram = move.programs.find(({ id }) => id === 'telegram');
  assert.match(`${telegram.expect} ${telegram.why}`, /^ask Choose a password/);
  assert.ok(move.left.some(({ from }) => from.endsWith('Notes\\Network\\Cookies')));
});

test('every program knows its size, and a large folder is a piece of its own', options, () => {
  const { sizes, pieces, root } = pack('normal');
  assert.deepEqual(
    pieces.map((path) => short(path, root)),
    ['c/Users/Name/.claude/projects'],
  );
  // Without the locked files, with them, and as a trial.
  assert.deepEqual(sizes['claude-code'], [13, 40, 40]);
  assert.deepEqual(sizes['big-game'], [0, 0, 3]);
  assert.deepEqual(sizes.vscode, [0, 0, 0]);
});

test('what could go wrong is said before anything is written', options, () => {
  for (const [kind, text] of [
    ['running', /Close these programs first: Notes/],
    ['full', /not enough space/],
    ['inside', /cannot be created inside/],
    ['used', /not empty/],
    ['badfile', /does not contain sign-ins/],
  ]) {
    const { result, names } = pack(kind);
    assert.match(result.error ?? '', text, kind);
    assert.deepEqual(names, kind === 'used' ? ['mine'] : [], kind);
  }
});

test('a copy that was stopped is not a package, and a busy file is named', options, () => {
  const stopped = pack('stop');
  assert.match(stopped.result.error, /Stopped/);
  assert.deepEqual(stopped.names, [], 'nothing half is left');
  const busy = pack('open');
  assert.equal(busy.result.error, undefined);
  checkPackage(busy);
  assert.ok(busy.move.left.some(({ from }) => from.endsWith('open.xml')));
});

test('a large file is copied in pieces, and stopping does not wait for its end', options, () => {
  const { root, film } = pack('normal');
  const whole = readFileSync(join(root, 'large', 'whole', 'film.mkv'));
  const sum = createHash('sha256').update(whole).digest('hex');
  assert.deepEqual([film.failed, film.sums], [0, [`${sum}  whole/film.mkv`]]);
  assert.ok(whole.equals(readFileSync(join(root, 'large', 'film.mkv'))));
  assert.deepEqual([film.pieces, film.bytes], [11, whole.length]);
  const time = (folder) => statSync(join(root, 'large', folder, 'film.mkv')).mtimeMs;
  assert.equal(time('whole'), time('.'));
  assert.deepEqual([film.error, film.after], ['Stopped.', 4]);
  assert.deepEqual(readdirSync(join(root, 'large', 'half')), []);
});
