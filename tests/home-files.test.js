import assert from 'node:assert/strict';
import { test } from 'node:test';

/** A small stand-in for the computer: paths with their kind. The Trash remembers old places. */
const disk = new Map([
  ['Desktop', 'folder'],
  ['Documents', 'folder'],
  ['Documents/Work', 'folder'],
  ['Documents/Work/Deep', 'folder'],
  ['Documents/Work/Deep/a.txt', 'text'],
  ['Documents/<b>x.pdf', 'file'],
  ['Pictures', 'folder'],
  ['Pictures/صورة 100% #1.jpg', 'picture'],
]);
const trash = new Map();
const parent = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const join = (folder, name) => (folder ? `${folder}/${name}` : name);
const about = ([path, kind]) => ({
  ...(links.has(path) && {
    alias: true,
    original: disk.has(links.get(path)) ? links.get(path) : null,
    gone: !disk.has(links.get(path)),
  }),
  ...(kind === 'launcher' && { app: links.get(path) }),
  name: nameOf(path),
  kind,
  bytes: 1500,
  modified: 1,
  created: 1,
});
/** What aliases lead to, and which apps launchers start. */
const links = new Map();
const free = (path) => (disk.has(path) ? free(`${path} 2`) : path);
const inside = (path) => [...disk].filter(([p]) => p === path || p.startsWith(`${path}/`));
function put(from, to, keep) {
  const target = free(to);
  for (const [path, kind] of inside(from)) {
    if (!keep) disk.delete(path);
    disk.set(target + path.slice(from.length), kind);
    if (links.has(path)) links.set(target + path.slice(from.length), links.get(path));
  }
  return nameOf(target);
}

const does = {
  status: () => null,
  'files.path': () => '/home/live',
  'files.list': (path) => {
    if (path && disk.get(path) !== 'folder') throw new Error('This item no longer exists');
    return [...disk].filter(([p]) => p && parent(p) === path).map(about);
  },
  'files.trashed': () => [...trash.values()].map(about),
  'files.folder': (path, name) => {
    const made = free(join(path, name));
    disk.set(made, 'folder');
    return nameOf(made);
  },
  'files.rename': (path, name) => put(path, join(parent(path), name)),
  'files.duplicate': (path) => put(path, `${path} copy`, true),
  'files.copy': (path, to) => put(path, join(to, nameOf(path)), true),
  'files.move': (path, to) => put(path, join(to, nameOf(path))),
  'files.alias': (path, to) => {
    const made = free(join(to, nameOf(path)));
    disk.set(made, disk.get(path));
    links.set(made, path);
    return nameOf(made);
  },
  'files.launcher': (app, name, to) => {
    disk.set(join(to, `${name}.desktop`), 'launcher');
    links.set(join(to, `${name}.desktop`), app);
    return `${name}.desktop`;
  },
  'files.trash': (path) => {
    if (path.startsWith('/disk:2/')) return { noTrash: true };
    trash.set(nameOf(path), [path, disk.get(path)]);
    disk.delete(path);
  },
  'files.putBack': (name) => {
    disk.set(...trash.get(name));
    trash.delete(name);
  },
  'files.erase': (path) => inside(path).forEach(([each]) => disk.delete(each)),
  'files.emptyTrash': () => trash.clear(),
  'files.text': () => 'hello',
};
globalThis.host = {
  system: true,
  call: async (name, ...args) => does[name](...args),
  on: () => {},
};

const files = await import('../shell/src/data/folders.js');
const { fileUrl, formatBytes } = await import('../shell/src/data/home-files.js');
const { setDisks } = await import('../shell/src/data/disks.js');
const { largePreview, smallPicture } = await import('../shell/src/apps/previews.js');
const { folders, findItem, refOf } = files;

const refTo = (place, name) => {
  const item = folders[place].items.find((other) => other.name === name);
  return item && refOf(place, item);
};
const open = async (place, name) => {
  const { target } = findItem(refTo(place, name));
  await files.refreshFolders(target);
  return target;
};

test('real folders open at any depth and keep their items after a rename', async () => {
  assert.equal(files.isLoaded('documents'), false);
  await files.refreshFolders('home', 'documents');
  assert.equal(folders.home.items[0].target, 'desktop');
  const work = await open('documents', 'Work');
  const deep = await open(work, 'Deep');
  assert.equal(files.wayTo(deep), 'Home › Documents › Work › Deep');

  const ref = refTo('documents', 'Work');
  await files.renameItem(ref, 'Job');
  assert.equal(findItem(ref).name, 'Job');
  assert.equal(findItem(ref).target, work);
  await files.refreshFolders(deep);
  assert.equal(folders[deep].items[0].path, 'Documents/Job/Deep/a.txt');
});

test('new, copied and moved items are found by their new names', async () => {
  const made = await files.createFolder('documents');
  assert.equal(findItem(made).name, 'untitled folder');
  const copy = await files.copyItem(refTo('documents', 'Job'), findItem(made).target);
  assert.equal(findItem(copy).name, 'Job');
  assert.throws(() => files.moveItem(made, findItem(copy).target), /in itself/);
  const moved = await files.moveItem(made, 'desktop');
  assert.equal(files.parentOf(findItem(moved).target), 'desktop');
  assert.equal(findItem(copy).path, 'Desktop/untitled folder/Job');
});

test('the Trash gives items back or deletes them for good', async () => {
  await files.trashItem(refTo('documents', '<b>x.pdf'));
  assert.equal(folders.trash.items.length, 1);
  await files.putBack(refTo('trash', '<b>x.pdf'));
  assert.equal(folders.trash.items.length, 0);
  assert.ok(refTo('documents', '<b>x.pdf'));
  await files.trashItem(refTo('documents', '<b>x.pdf'));
  await files.emptyTrash();
  assert.equal(folders.trash.items.length, 0);
});

test('a folder that is gone says so, and the main folders stay protected', async () => {
  const { target } = findItem(refTo('documents', 'Job'));
  for (const [path] of inside('Documents/Job')) disk.delete(path);
  await files.refreshFolders(target);
  assert.equal(folders[target].error, 'This item no longer exists');
  assert.equal(files.trashItem(refTo('home', 'Desktop')), null);
});

test('aliases lead to their original, and say when it is gone', async () => {
  disk.set('Documents/Far', 'folder');
  disk.set('Documents/Far/Away', 'folder');
  disk.set('Documents/Far/Away/b.txt', 'text');
  const away = files.placeAt('Documents/Far/Away');
  assert.equal(files.wayTo(away), 'Home › Documents › Far › Away');
  assert.equal(files.placeAt('/disk:9/x'), null);
  await files.refreshFolders('documents', files.placeAt('Documents/Far'));
  const alias = await files.makeAlias(refTo(files.placeAt('Documents/Far'), 'Away'), 'desktop');
  assert.equal(findItem(alias).target, away);
  assert.equal(folders[away].path, 'Documents/Far/Away');

  const text = await files.findByPath('Documents/Far/Away/b.txt');
  const file = await files.makeAlias(text, 'desktop');
  assert.equal(findItem(file).gone, false);
  // Only the alias moves, and the folder that it leads to stays where it is.
  const moved = await files.moveItem(alias, 'pictures');
  assert.equal(folders[findItem(moved).target].path, 'Documents/Far/Away');
  for (const path of ['Documents/Far/Away/b.txt', 'Documents/Far/Away']) disk.delete(path);
  await files.refreshFolders('desktop', 'pictures');
  assert.deepEqual([findItem(file).gone, findItem(file).original], [true, null]);
  assert.equal(findItem(moved).target, null);
  disk.delete('Pictures/Away');
  disk.delete('Desktop/b.txt');
});

test('launchers come from the computer with the name of their app', async () => {
  const ref = await files.makeLauncher('gimp', 'GIMP', 'desktop');
  assert.equal(links.get('Desktop/GIMP.desktop'), 'linux-org.gimp.GIMP');
  assert.equal(findItem(ref).target, 'gimp');
  assert.equal(files.titleOf(findItem(ref)), 'GIMP');
  disk.delete('Desktop/GIMP.desktop');
});

test('names from outside are safe in addresses and markup', async () => {
  await files.refreshFolders('pictures');
  const picture = folders.pictures.items[0];
  const address = 'file:///home/live/Pictures/%D8%B5%D9%88%D8%B1%D8%A9%20100%25%20%231.jpg';
  assert.ok(smallPicture(picture).includes(`"${address}"`));
  const html = largePreview({ kind: 'file', name: '<b>x.pdf', size: '2 KB', path: 'x' });
  assert.ok(!html.includes('<b>') && html.includes('PDF document'));
  assert.equal(formatBytes(1), '1 byte');
  assert.equal(formatBytes(48_300), '48 KB');
  assert.equal(formatBytes(3_140_000), '3.1 MB');
  assert.equal(formatBytes(999_900), '1.0 MB');
});

test('files on a disk behave like files in the home folder, until the disk is gone', async () => {
  const stick = { id: 1, name: 'Stick', state: 'ready', root: '/media/live/A #1' };
  const card = { id: 2, name: 'Card', state: 'ready', root: '/media/live/Card', readOnly: true };
  disk.set('/disk:1', 'folder').set('/disk:1/Trip', 'folder').set('/disk:1/Trip/b.txt', 'text');
  disk.set('/disk:2', 'folder').set('/disk:2/c.pdf', 'file');
  setDisks([stick, card]);
  await files.setDiskPlaces([stick, card]);
  await files.refreshFolders('disk-1', 'disk-2');
  const trip = await open('disk-1', 'Trip');
  assert.equal(files.wayTo(trip), 'Stick › Trip');
  assert.equal(files.diskOf(trip).id, 1);
  assert.equal(files.diskOf('documents'), null);
  assert.equal(fileUrl('/disk:1/Trip/b.txt'), 'file:///media/live/A%20%231/Trip/b.txt');
  assert.equal(fileUrl('/disk:7/b.txt').includes('/media/'), false);

  const copy = await files.copyItem(refTo('disk-1', 'Trip'), 'documents');
  assert.equal(findItem(copy).path, 'Documents/Trip');
  assert.equal(files.fitsInto(findItem(copy), 'disk-2'), false, 'this disk can only be read');

  assert.equal(await files.trashItem(refTo('disk-2', 'c.pdf')), false);
  assert.ok(refTo('disk-2', 'c.pdf'), 'without a Trash nothing happens before the question');
  await files.eraseItem(refTo('disk-2', 'c.pdf'));
  assert.equal(folders['disk-2'].items.length, 0);

  setDisks([card]);
  await files.setDiskPlaces([card]);
  assert.equal(folders['disk-1'] ?? folders[trip], undefined);
  assert.ok(refTo('documents', 'Trip'), 'the copy stays');
});

test('the Trash keeps files with one name from two disks apart', async () => {
  const listed = does['files.trashed'];
  const back = does['files.putBack'];
  const old = { name: 'Old.txt', kind: 'text', bytes: 1, modified: 1, created: 1 };
  const path = '/disk:2/.Trash-1000/files/Old.txt';
  does['files.trashed'] = () => [old, { ...old, disk: 2, path }];
  const asked = [];
  does['files.putBack'] = (...args) => void asked.push(args);
  await files.refreshFolders('trash');
  const refs = folders.trash.items.map((item) => refOf('trash', item));
  assert.equal(new Set(refs).size, 2);
  for (const ref of refs) await files.putBack(ref);
  assert.deepEqual(asked, [
    ['Old.txt', null],
    ['Old.txt', 2],
  ]);
  does['files.trashed'] = listed;
  does['files.putBack'] = back;
});

test('many items are changed with one look at each folder', async () => {
  for (const name of ['one.txt', 'two.txt', 'three.txt']) disk.set(`Documents/${name}`, 'text');
  await files.refreshFolders('documents', 'desktop');
  const list = does['files.list'];
  let looks = 0;
  does['files.list'] = (path) => (looks++, list(path));
  const refs = folders.documents.items.map((item) => refOf('documents', item));
  const names = folders.documents.items.map(({ name }) => name);
  assert.ok(refs.length > 2);
  const batch = files.newBatch();
  for (const ref of refs) assert.equal(await files.copyItem(ref, 'desktop', batch), null);
  assert.equal(looks, 0);
  const made = await files.finishBatch(batch);
  assert.equal(looks, 1);
  assert.deepEqual(
    made.map((ref) => findItem(ref).name),
    names,
  );
  does['files.list'] = list;
});

test('what somebody asked for is found, also when a later question is still on its way', async () => {
  await files.refreshFolders('documents');
  const list = does['files.list'];
  disk.set('Documents/Fresh.txt', 'text');
  const found = files.findByPath('Documents/Fresh.txt');
  // The disk tells about the new file, and the answer to that takes long.
  let answer;
  does['files.list'] = () => new Promise((resolve) => (answer = resolve));
  const later = files.refreshFolders('documents');
  assert.equal(findItem(await found)?.name, 'Fresh.txt');
  answer(list('Documents'));
  await later;
  // An old answer that comes late does not take the place of a newer one.
  const old = files.refreshFolders('documents');
  const late = answer;
  does['files.list'] = list;
  disk.set('Documents/Fresher.txt', 'text');
  await files.refreshFolders('documents');
  late([]);
  await old;
  assert.ok(refTo('documents', 'Fresher.txt'));
});

test('many files are found by their paths with one look at each folder', async () => {
  const list = does['files.list'];
  let looks = 0;
  does['files.list'] = (path) => (looks++, list(path));
  const names = Array.from({ length: 50 }, (_, i) => `Page ${i}.txt`);
  for (const name of names) disk.set(`Documents/${name}`, 'text');
  const paths = names.map((name) => `Documents/${name}`);
  const refs = await files.findByPaths([...paths, 'Documents/Gone.txt', '/elsewhere/x']);
  assert.equal(looks, 1);
  assert.deepEqual(
    refs.map((ref) => ref && findItem(ref).name),
    [...names, null, null],
  );
  does['files.list'] = list;
});

test('a folder that was moved into Home has Home around it', async () => {
  disk.set('Documents/Trip', 'folder');
  await files.refreshFolders('home', 'documents');
  const place = findItem(refTo('documents', 'Trip')).target;
  does['files.transfer'] = ({ paths, to }) => {
    const [from] = paths;
    put(from, join(to, nameOf(from)));
    return {
      made: [nameOf(from)],
      steps: [{ kind: 'moved', from, to: nameOf(from) }],
      problems: [],
    };
  };
  const batch = files.newBatch();
  await files.carryFiles('move', [refTo('documents', 'Trip')], 'home', {}, 1, batch);
  await files.finishBatch(batch);
  assert.equal(folders[place].path, 'Trip');
  assert.equal(files.parentOf(place), 'home');
  assert.equal(findItem(refTo('home', 'Trip')).target, place);
});
