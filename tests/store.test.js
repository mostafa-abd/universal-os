/** What the Store knows and says, with a computer that only pretends. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';

const answers = {};
const listeners = {};
const calls = [];
globalThis.host = {
  system: true,
  on: (event, listener) => (listeners[event] ??= []).push(listener),
  call: async (name, ...args) => {
    calls.push([name, ...args]);
    const answer = answers[name];
    return typeof answer === 'function' ? answer(...args) : (answer ?? null);
  },
};
answers['apps.list'] = [];
answers.about = { memoryKb: 3_900_000 };

const { prefs } = await import('../shell/src/core/prefs.js');
// The country decides how dates and numbers are written.
prefs.region = 'US';
const { call } = await import('../shell/src/core/system.js');
const { describeRights, rightsOf, rightsOfWords } = await import('../shell/src/data/app-rights.js');
const { findNews, isNewer } = await import('../shell/src/data/app-news.js');
const { arrived, arriving, forgetArrivals, listenForArrivals } =
  await import('../shell/src/data/arrivals.js');
const { findApp, rate, storeOf } = await import('../shell/src/data/catalog.js');
const { favourites, isFavourite, toggleFavourite } =
  await import('../shell/src/data/favourites.js');
const { accept, searchStore } = await import('../shell/src/data/live-apps.js');
const { installApp, syncApps, updateApp } = await import('../shell/src/data/real-apps.js');
const { windowsId } = await import('../shell/src/data/store-ids.js');
const { memoryText, setTests, testOf } = await import('../shell/src/data/tested.js');
const { refreshUos, searchUos, searchUosFrom, uosApps, uosEntry, uosKinds, uosOfKind, uosPage } =
  await import('../shell/src/data/uos-store.js');
const { iconFor } = await import('../shell/src/data/apps.js');

beforeEach(async () => {
  Object.assign(answers, { 'apps.list': [], 'wine.list': [], 'android.list': [] });
  prefs.installed = [];
  prefs.favourites = {};
  await syncApps();
  calls.length = 0;
});

test('every store has an icon and a name from the start', () => {
  assert.deepEqual(Object.keys(storeOf), ['uos', 'linux', 'android', 'windows', 'apple', 'web']);
  for (const { real, name } of Object.values(storeOf)) {
    assert.ok(name);
    assert.match(iconFor(real), /^<(svg|img|span)/, real);
  }
});

test('a test says what it saw, and nothing more', () => {
  const app = (more) => setTests({ version: 1, apps: { 'linux-org.a.B': more } });
  app({ result: 'works', date: '2026-12-24', memory: 240, version: '1' });
  assert.equal(testOf('linux-org.a.B').label, 'Works');
  assert.equal(testOf('linux-org.a.B').when, 'Dec 24, 2026');
  app({ result: 'works', date: '2026-12-24', memory: 1230 });
  assert.equal(testOf('linux-org.a.B').label, 'Works, requires 1.2 GB of memory');
  app({ result: 'fails', date: '2026-12-24', why: 'memory' });
  assert.equal(testOf('linux-org.a.B').works, false);
  assert.match(testOf('linux-org.a.B').reason, /memory/);
  app({ result: 'works', date: '<b>' });
  assert.equal(testOf('linux-org.a.B'), null);
  setTests({ version: 2, apps: {} });
  setTests(null);
  assert.equal(testOf('constructor'), null);
  assert.equal(memoryText(947), '950 MB');
});

test('the uos Store is there without a network, and finds apps by what they replace', () => {
  assert.ok(uosApps().length > 50);
  for (const id of uosApps()) assert.ok(uosEntry(id), id);
  const [first, ...others] = searchUos('vs code');
  assert.equal(first.id, 'code');
  assert.ok(others.length && others.some(({ why }) => why));
  assert.ok(searchUos('Photoshop').some(({ id, why }) => id === 'gimp' && why));
  assert.deepEqual(searchUos('x'), []);
  assert.match(uosPage('web-photopea') ?? uosPage('photopea'), /^https:/);
});

test('our code editor is on the front of the uos Store, and the search in Linux finds it', () => {
  const ucode = 'linux-io.github.mostafa_abd.ucode';
  assert.equal(uosOfKind('development')[0], ucode);
  for (const kind of Object.keys(uosKinds)) {
    const featured = uosOfKind(kind).map((id) => Boolean(uosEntry(id).featured));
    assert.ok(!featured.includes(true, featured.indexOf(false) >>> 0), kind);
  }
  const found = (place) => searchUosFrom(place, 'ucode').map(({ id }) => id);
  for (const place of ['', 'uos', 'linux']) assert.deepEqual(found(place), [ucode], place);
  assert.deepEqual(found('android'), []);
  // Flathub finds its own apps.
  assert.deepEqual(searchUosFrom('linux', 'gimp'), []);
});

test('every app of the uos Store can be drawn, also one with limits', async () => {
  const rated = () =>
    uosApps()
      .filter((id) => findApp(id))
      .map((id) => rate(findApp(id)));
  for (const { label, reason } of rated()) assert.equal(typeof (label + reason), 'string');
  const shipped = JSON.parse(await readFile(new URL('../stores/uos/index.json', import.meta.url)));
  const apps = shipped.apps.map((app) =>
    app.id === 'ucode' ? { ...app, limits: ['no debugging yet', 'It is young.'] } : app,
  );
  answers['store.catalogue'] = { index: { version: 1, apps }, tested: null };
  assert.equal(await refreshUos(true), true);
  assert.ok(rated().some(({ label }) => label === 'No debugging yet'));
});

test('a newer catalogue is taken without the entries that are not good', async () => {
  const entry = (more) => ({
    id: 'tiny',
    name: 'Tiny',
    summary: 'A small app',
    description: ['It is small.'],
    developer: 'Somebody',
    license: 'MIT',
    website: 'https://tiny.example',
    category: 'utilities',
    from: { type: 'web', url: 'https://tiny.example/' },
    ...more,
  });
  const before = uosApps().length;
  const bad = entry({ from: { type: 'web', url: 'javascript:alert(1)' } });
  answers['store.catalogue'] = { index: { version: 1, apps: [bad] }, tested: null };
  assert.equal(await refreshUos(true), false);
  assert.equal(uosApps().length, before);
  answers['store.catalogue'] = { index: { version: 1, apps: [bad, entry()] }, tested: null };
  assert.equal(await refreshUos(true), true);
  assert.deepEqual(uosApps(), ['web-tiny']);
  assert.equal(await refreshUos(true), false);
  await installApp('web-tiny', () => {});
  assert.deepEqual(prefs.installed, ['web-tiny']);
});

test('rights are said in words, the strongest first', () => {
  const words = (rights) => describeRights(rights).map(({ text }) => text);
  assert.match(words(rightsOf({}))[0], /Cannot access your files/);
  const strong = rightsOf({
    shared: ['network', 'ipc'],
    sockets: ['x11', 'pulseaudio'],
    devices: ['all'],
    filesystems: ['host', 'xdg-documents'],
    'session-bus': { talk: ['org.freedesktop.Flatpak'] },
  });
  assert.deepEqual(strong, ['network', 'files', 'devices', 'sound', 'screen', 'free']);
  assert.ok(describeRights(strong)[0].strong && /outside/.test(words(strong)[0]));
  assert.deepEqual(rightsOf({ filesystems: ['xdg-music:ro', 'xdg-run/pipewire-0'] }), ['media']);
  assert.deepEqual(rightsOf({ filesystems: ['home:ro'] }), ['readFiles']);
  assert.deepEqual(rightsOfWords(['network', 'sound']), ['network', 'sound', 'nothing']);
  assert.deepEqual(rightsOfWords(['home', 'commands']), ['files', 'free']);
});

test('versions are compared by their numbers', () => {
  assert.ok(isNewer('8.10', '8.9.9'));
  assert.ok(isNewer('v2', '1.9-beta'));
  assert.ok(!isNewer('1.0', '1.0.0'));
  assert.ok(!isNewer('', '1'));
});

test('new versions come from every store, and one that fails hides nothing', async () => {
  const program = { id: 'win-npp', name: 'Notepad++', icon: null, from: 'Notepad++.Notepad++' };
  answers['apps.list'] = [{ id: 'org.videolan.VLC', name: 'VLC' }];
  answers['wine.list'] = [program, { ...program, id: 'win-npp.2', name: 'Updater' }];
  await syncApps();
  const old = { version: '8.8', from: program.from };
  answers['store.details'] = {
    linux: { 'org.videolan.VLC': { version: '3.0.1' } },
    windows: { 'win-npp': old, 'win-npp.2': old },
    web: {},
  };
  answers['store.news'] = [
    { id: 'org.videolan.VLC', version: '3.0.2', download: 5, app: true },
    { id: 'org.kde.Platform', version: '6', download: 7, app: false },
  ];
  answers['store.bundles'] = {};
  answers['wine.versions'] = { 'Notepad++.Notepad++': '8.9' };
  const news = await findNews();
  assert.deepEqual(
    news.apps.map(({ id, version, old: before }) => [id, before, version]),
    [
      ['vlc', '3.0.1', '3.0.2'],
      ['win-npp', '8.8', '8.9'],
    ],
  );
  assert.deepEqual(news.parts, { count: 1, download: 7 });
  answers['store.news'] = () => Promise.reject(new Error('There is no internet connection'));
  const rest = await findNews();
  assert.deepEqual(
    rest.apps.map(({ id }) => id),
    ['win-npp'],
  );
  assert.match(rest.problem, /internet/);

  answers['wine.get'] = null;
  await updateApp('win-npp', () => {});
  assert.ok(calls.some((asked) => asked.join() === 'wine.get,Notepad++.Notepad++,win-npp'));
  await updateApp('vlc', () => {});
  assert.ok(calls.some((asked) => asked.join() === 'apps.update,org.videolan.VLC'));
});

test('programs of winget and of the Microsoft Store are installed by their name', async () => {
  assert.equal(windowsId('npp'), 'Notepad++.Notepad++');
  assert.equal(windowsId('microsoft-XPDM1ZW6815MQM'), 'XPDM1ZW6815MQM');
  assert.equal(windowsId('microsoft-9NKSQGP7F2NH'), null);
  await installApp('npp', () => {});
  assert.ok(calls.some((asked) => asked.join() === 'wine.get,Notepad++.Notepad++,'));
  answers['web.fetch'] = () => Promise.reject(new Error('There is no internet connection'));
  answers['wine.search'] = [{ id: 'A-B.C+D', name: 'C+D', version: '1' }];
  const [found] = await searchStore('microsoft', 'c+d');
  assert.equal(found.id, 'winget-A-B.C+D');
  assert.equal(found.way, 'wine');
});

test('hearts stay with name and picture, also when no list shows the app', () => {
  accept({ id: 'linux-org.a.Heart', store: 'linux', way: 'direct', name: 'Heart' });
  toggleFavourite('linux-org.a.Heart');
  toggleFavourite('vlc');
  toggleFavourite('no-such-app');
  assert.deepEqual(favourites(), ['vlc', 'linux-org.a.Heart']);
  assert.equal(prefs.favourites['linux-org.a.Heart'].name, 'Heart');
  toggleFavourite('vlc');
  assert.ok(!isFavourite('vlc') && isFavourite('linux-org.a.Heart'));
  assert.equal(findApp('linux-org.a.Heart').name, 'Heart');
});

test('answers come later, once, and failures can be asked again', async () => {
  const drawn = [];
  listenForArrivals((key) => drawn.push(key));
  let asked = 0;
  const load = async () => {
    asked += 1;
    if (asked === 1) throw new Error('no');
    return 7;
  };
  assert.ok(arriving('a b', load).loading);
  arriving('a b', load);
  await new Promise(setImmediate);
  assert.equal(arriving('a b', load).error.message, 'no');
  assert.equal(asked, 1);
  forgetArrivals('a', { failed: true });
  arriving('a b', load);
  await new Promise(setImmediate);
  assert.equal(arrived('a b'), 7);
  forgetArrivals('a', { failed: true });
  assert.equal(arrived('a b'), 7);
  assert.deepEqual(drawn, ['a b', 'a b']);
});

test('the words of a program that failed are kept apart from the reason', async () => {
  answers.broken = () => Promise.reject(new Error('Try again\nerror: 0x1\nmore'));
  await assert.rejects(call('broken'), { message: 'Try again', details: 'error: 0x1\nmore' });
  answers.broken = () => Promise.reject(new Error('Only this'));
  await assert.rejects(call('broken'), (error) => error.message === 'Only this' && !error.details);
});
