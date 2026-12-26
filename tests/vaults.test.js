import assert from 'node:assert/strict';
import { test } from 'node:test';

/** The answers of the bridge, which every test changes. */
const does = {
  status: () => null,
  'files.path': () => '/home/live',
  'files.list': () => [],
  'files.trashed': () => [],
  'disks.list': () => ({ disks: [] }),
};
globalThis.host = {
  system: true,
  call: async (name, ...args) => does[name](...args),
  on: () => {},
};
const { bitsOf, makePassword, strengthOf } = await import('../shell/src/data/passwords.js');
const { canLock, loadVaults, problemWithNew, stayFor, stays, vaultAround, vaultAt } =
  await import('../shell/src/data/vaults.js');

test('made passwords are strong, different and can be typed anywhere', () => {
  const made = Array.from({ length: 300 }, makePassword);
  assert.equal(new Set(made).size, 300);
  for (const password of made) {
    assert.match(password, /^[a-zA-Z0-9]{6}-[a-zA-Z0-9]{6}-[a-zA-Z0-9]{6}$/);
    assert.equal(password.match(/[A-Z]/g).length, 1, password);
    assert.equal(password.match(/[0-9]/g).length, 1, password);
    // These look like another letter on paper.
    assert.doesNotMatch(password, /[l01]/, password);
    assert.equal(strengthOf(password).level, 3, password);
  }
});

test('what everybody uses is weak', () => {
  for (const password of [
    'password',
    '12345678',
    'aaaaaaaaaaaa',
    'qwerty123',
    'abcdefgh',
    'Ahmed2026',
  ])
    assert.equal(strengthOf(password).level, 1, password);
  assert.equal(strengthOf('').label, '');
  assert.equal(strengthOf('correct horse battery staple').level, 3);
  assert.equal(strengthOf('قهوة الصباح مع السكر').level, 3);
  assert.ok(bitsOf('gT7#kq2!') < bitsOf('gT7#kq2!mW9$'));
});

test('a new password needs eight letters, twice the same', () => {
  assert.match(problemWithNew('short', 'short'), /8 characters/);
  assert.match(problemWithNew('long enough', 'long enoug'), /not the same/);
  assert.equal(problemWithNew('long enough', 'long enough'), '');
  // Eight letters are eight, also when each of them takes more space.
  assert.equal(problemWithNew('كلمةسريه', 'كلمةسريه'), '');
  assert.match(problemWithNew('😀😀😀😀', '😀😀😀😀'), /8 characters/);
});

test('folders of the system do not offer a password', () => {
  for (const path of ['', 'Documents', 'Desktop', 'Pictures', '/disk:3/Work', null, undefined])
    assert.equal(canLock(path), false, String(path));
  for (const path of ['Documents/Taxes', 'Work', 'Documents/Documents'])
    assert.equal(canLock(path), true, path);
});

test('the bridge gets minutes as a number', () => {
  assert.deepEqual(
    stays.map(([id]) => stayFor(id)),
    ['lock', 5, 15, 60, 'close'],
  );
});

test('a folder that closed is named once, and the parent of a path is found', async () => {
  const folder = (path, state) => ({ path, name: path.split('/').at(-1), state, stay: 'lock' });
  does['vault.list'] = () => ({
    here: true,
    folders: [folder('Work', 'open'), folder('Work/Deep', 'open'), folder('Workshop', 'locked')],
    work: null,
    news: [{ title: 'Hello', text: 'You' }],
  });
  assert.deepEqual(await loadVaults(), { closed: [], news: [{ title: 'Hello', text: 'You' }] });
  assert.equal(vaultAround('Work/a.txt').path, 'Work');
  assert.equal(vaultAround('Work/Deep/a.txt').path, 'Work/Deep');
  assert.equal(vaultAround('Workshop/a.txt').path, 'Workshop');
  assert.equal(vaultAround('Works'), null);
  assert.equal(vaultAround(undefined), null);
  assert.equal(vaultAt('Work/a.txt'), null);

  does['vault.list'] = () => ({ here: true, folders: [folder('Work', 'locked')], work: null });
  const { closed, news } = await loadVaults();
  assert.deepEqual([closed, news], [['Work', 'Work/Deep'], []]);
  assert.deepEqual((await loadVaults()).closed, []);
});

test('a list that did not come does not blame a missing program', async () => {
  const { locksPart } = await import('../shell/src/apps/privacy-locks.js');
  const open = { path: 'Work', name: 'Work', state: 'open', stay: 'lock' };
  does['vault.list'] = () => ({ here: true, folders: [open], work: null });
  await loadVaults();
  does['vault.list'] = () => {
    throw new Error('The system does not answer');
  };
  // The folder is still what it was: it neither closed nor lost its password.
  assert.deepEqual((await loadVaults()).closed, []);
  assert.equal(vaultAt('Work').state, 'open');
  assert.ok(locksPart().includes('The system does not answer'));
  assert.ok(!locksPart().includes('not on this computer'));
  does['vault.list'] = () => ({ here: false, folders: [], work: null });
  await loadVaults();
  assert.ok(locksPart().includes('not on this computer'));
});

test('the menu offers what fits the folder, and a name cannot bring markup', async () => {
  const { vaultRows, closedView } = await import('../shell/src/apps/vault.js');
  const plain = vaultRows({ path: 'Documents/Taxes' });
  assert.match(plain, /Lock with Password…/);
  assert.equal(vaultRows({ path: 'Documents' }), '');
  const locked = vaultRows({ path: 'Taxes', lock: 'locked' });
  assert.match(locked, /Unlock…/);
  assert.match(locked, /Remove Password…/);
  assert.doesNotMatch(locked, /Lock Now/);
  assert.match(vaultRows({ path: 'Taxes', lock: 'open' }), /Lock Now/);
  const bad = '<img src=x onerror="alert(1)">';
  for (const html of [
    vaultRows({ path: `Documents/${bad}` }),
    vaultRows({ path: bad, lock: 'open' }),
    closedView(`Documents/${bad}`),
  ])
    assert.doesNotMatch(html, /<img src=x|onerror="/);
});

test('a folder shows its lock', async () => {
  const { kindOf, smallPicture } = await import('../shell/src/apps/previews.js');
  const item = { kind: 'folder', name: 'Taxes', target: 'x' };
  assert.notEqual(smallPicture({ ...item, lock: 'locked' }), smallPicture(item));
  assert.notEqual(
    smallPicture({ ...item, lock: 'locked' }),
    smallPicture({ ...item, lock: 'open' }),
  );
  assert.equal(kindOf({ ...item, lock: 'locked' }), 'Folder with a password');
  assert.equal(kindOf({ ...item, lock: 'open' }), 'Folder with a password, unlocked');
});
