import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  byHand,
  foldersOf,
  handSteps,
  hasSignIns,
  hasWork,
  laterOf,
  leftOf,
  mayRemoveWindows,
  newPlace,
  opens,
  pagesToAdd,
  passwordWay,
  resultOf,
  sampleBrowsers,
  sampleThings,
  savers,
  shortenedOf,
  shortOf,
  sitesOf,
  sources,
  progressOf,
  summary,
  targets,
  thingsOf,
  usedFile,
  wantsPassword,
  wordOf,
} from '../shell/src/data/things.js';

test('each program shows its true state, and what was not begun waits', () => {
  const things = thingsOf(sampleThings);
  const states = Object.fromEntries(things.map(({ id, state }) => [id, state]));
  assert.deepEqual(states, {
    edge: 'ask',
    vlc: 'ready',
    telegram: 'ask',
    notepadpp: 'waiting',
    photoshop: 'no',
    game: 'waiting',
    editor: 'ask',
  });
  const odd = { package: { programs: [{ id: 'a' }] }, state: { items: { a: { state: 'fine' } } } };
  assert.equal(thingsOf(odd)[0].state, 'waiting');
  assert.equal(wordOf('no'), 'Not possible');
  assert.deepEqual(thingsOf({ package: null }), []);
});

test('a program that is a web app gets its icon once, when its turn came', () => {
  const programs = [
    { id: 'chatgpt', page: 'https://chatgpt.com/' },
    { id: 'figma', page: 'https://www.figma.com/' },
    { id: 'vlc', page: null },
  ];
  const items = { chatgpt: { state: 'ask' }, figma: { state: 'waiting' }, vlc: { state: 'ready' } };
  const ids = (known) => pagesToAdd({ package: { programs }, state: { items } }, known);
  assert.deepEqual(
    ids([]).map(({ id }) => id),
    ['chatgpt'],
  );
  assert.deepEqual(ids(['chatgpt']), []);
  assert.deepEqual(pagesToAdd({ package: null }, []), []);
});

test('everything is here only when nothing is open and nothing is left', () => {
  const ready = [{ state: 'ready' }];
  assert.equal(summary(ready, ready, []), 'Everything is in place');
  assert.equal(
    summary(ready, ready, [{ from: 'C:\\a' }]),
    '2 of 2 ready, 1 item still on the Windows drive',
  );
  assert.equal(
    summary([{ state: 'ask' }, { state: 'no' }], ready, []),
    '1 of 3 ready, 1 requires your action, 1 not possible',
  );
  assert.equal(summary([], [], []), 'There is nothing to transfer');
});

test('the top says how far the transfer is, also during the long part with the files', () => {
  const things = [
    { id: 'a', state: 'ready' },
    { id: 'b', state: 'working' },
    { id: 'c', state: 'waiting' },
    { id: 'd', state: 'waiting', reason: 'No internet' },
  ];
  const folders = [
    { state: 'waiting', bytes: 300 },
    { state: 'waiting', bytes: 100 },
  ];
  const { now, ...rest } = progressOf(things, folders);
  assert.deepEqual([now.id, rest], ['b', { done: 2, all: 6, percent: 33 }]);
  const over = things.map((one) => ({ ...one, state: 'ready' }));
  assert.equal(progressOf(over, folders, 200).percent, 83);
  assert.equal(progressOf(over, folders, 900).percent, 100);
  assert.equal(progressOf(over, folders, 200).now, undefined);
  assert.equal(progressOf([], []).percent, 0);
});

test('a folder is ready when the bridge has moved it', () => {
  assert.equal(foldersOf(sampleThings)[0].state, 'waiting');
  const kept = {
    paths: [{ from: 'c:\\users\\demo\\DOWNLOADS', moved: true, bytes: 5, files: 2 }],
    left: [],
  };
  const all = { ...sampleThings, state: { ...sampleThings.state, kept } };
  const [folder] = foldersOf(all);
  assert.deepEqual([folder.state, folder.bytes, folder.count], ['ready', 5, 2]);
  assert.equal(leftOf(sampleThings).length, 1);
  assert.ok(hasWork([], foldersOf(sampleThings)) && !hasWork([{ state: 'ask' }], [folder]));
});

test('only browsers that let something in are offered', () => {
  assert.deepEqual(targets(sampleBrowsers), [['brave', 'Brave']]);
  assert.deepEqual(
    sources(sampleBrowsers).map(([id]) => id),
    ['brave', 'firefox'],
  );
  assert.match(passwordWay('firefox')[0], /Export/);
  assert.equal(passwordWay('chrome'), passwordWay('chromium'));
});

test('the result says what was added and what was not', () => {
  const sites = [
    { site: 'a.example', wanted: 2, kept: 2 },
    { site: 'b.example', wanted: 5, kept: 4 },
  ];
  assert.deepEqual(resultOf({ sites, ended: 3, bookmarks: { added: 1, there: 2, refused: 0 } }), [
    'Bookmarks added: 1. Already present: 2.',
    'Sites with all sign-ins accepted by the browser: 1 of 2.',
    'Expired sign-ins that were left out: 3.',
  ]);
  assert.deepEqual(resultOf({ history: { added: 10_000, all: 10_000, older: 3 } }), [
    'Pages added to the history: 10000. They are listed with the current time.',
    'Older pages that were not added: 3.',
  ]);
  assert.deepEqual(resultOf({}), ['There was nothing to add.']);
  assert.deepEqual(sitesOf(sites), [
    { site: 'b.example', profile: '', isWhole: false },
    { site: 'a.example', profile: '', isWhole: true },
  ]);
});

test('a file whose sign-ins are still only in it is not offered for deletion', () => {
  assert.equal(usedFile('edge', { signins: true, bookmarks: false }), 'edge');
  assert.equal(usedFile('edge', { signins: false, bookmarks: true }), '');
});

/** A small browser for the helper: its bookmarks and its history are in memory. */
function pretend() {
  let last = 2;
  const nodes = new Map([
    ['0', { id: '0', children: ['1', '2'] }],
    ['1', { id: '1', title: 'Bar', children: [] }],
    ['2', { id: '2', title: 'Other', children: [] }],
  ]);
  const view = (id) => {
    const { children, ...node } = nodes.get(id);
    return children ? { ...node, children: children.map(view) } : node;
  };
  const visited = [];
  const chrome = {
    bookmarks: {
      getTree: async () => [view('0')],
      getChildren: async (id) => view(id).children,
      create: async ({ parentId, title, url }) => {
        if (url?.startsWith('bad:')) throw new Error('Invalid URL');
        const id = String((last += 1));
        nodes.set(id, url ? { id, title, url } : { id, title, children: [] });
        nodes.get(parentId).children.push(id);
        return view(id);
      },
    },
    history: {
      getVisits: async ({ url }) => visited.filter((one) => one === url),
      addUrl: async ({ url }) => visited.push(url),
      search: async () => visited.map((url) => ({ url, title: '', lastVisitTime: 1, id: 9 })),
    },
  };
  const helper = readFileSync(new URL('../system/src/moving/helper.js', import.meta.url), 'utf8');
  const context = vm.createContext({ chrome });
  vm.runInContext(helper, context);
  return { context, view, visited };
}

test('Windows can be removed only when nothing is missing', () => {
  const all = (complete, busy, hasWindows = true) => ({
    hasWindows,
    state: { busy, kept: { complete } },
  });
  assert.ok(mayRemoveWindows(all(true, false)));
  assert.ok(!mayRemoveWindows(all(false, false)) && !mayRemoveWindows(all(true, true)));
  assert.ok(!mayRemoveWindows(all(true, false, false)) && !mayRemoveWindows({}));
});

test('names that were too long are counted for programs and files together', () => {
  const items = { a: { shortened: 2 }, b: {} };
  assert.equal(shortenedOf({ state: { items, kept: { shortened: 1 } } }), 3);
  assert.equal(shortenedOf({}), 0);
});

test('a full disk says how much has to be freed, and only while nothing is being done', () => {
  assert.equal(shortOf({ state: { short: 3_210_000_000 } }), 3_300_000_000);
  assert.equal(shortOf({ state: { short: 1 } }), 100_000_000);
  assert.equal(shortOf({ state: { short: 5, busy: true } }), 0);
  assert.equal(shortOf({ state: { short: null } }) + shortOf({}), 0);
});

test('parts on other drives stay visible, and Windows can go before them', () => {
  const part = { from: 'D:\\Games\\X', bytes: 5, why: 'w', waits: true };
  const all = {
    hasWindows: true,
    package: { programs: [{ id: 'x', name: 'X' }], files: [] },
    state: {
      items: { x: { state: 'waiting', why: 'w', later: [part] } },
      kept: { complete: true },
    },
  };
  assert.deepEqual(laterOf(all), [{ ...part, id: 'x', name: 'X' }]);
  const things = thingsOf(all);
  // It comes by itself, so there is nothing to start.
  assert.ok(things[0].isLater && !hasWork(things, []));
  assert.equal(
    summary(things, [], [], laterOf(all)),
    '0 of 1 ready, 1 part on other drives to follow',
  );
  assert.ok(mayRemoveWindows(all));
  const during = (onlyLater) => ({ ...all, state: { ...all.state, busy: true, onlyLater } });
  assert.ok(mayRemoveWindows(during(true)) && !mayRemoveWindows(during(false)));
  assert.deepEqual(laterOf({}), []);
});

test('the password from Windows is asked for only while it helps', () => {
  const all = (locked, unlocked) => ({ package: { locked: true }, state: { locked }, unlocked });
  assert.ok(wantsPassword(all(undefined, false)));
  assert.ok(wantsPassword(all({ left: [{ from: 'x' }] }, false)));
  assert.ok(!wantsPassword(all({ left: [] }, false)));
  assert.ok(!wantsPassword(all({ left: [{ from: 'x' }] }, true)));
  assert.ok(!wantsPassword({ package: { locked: false }, state: {} }) && !wantsPassword({}));
  assert.ok(hasSignIns({ id: 'edge' }, true) && !hasSignIns({ id: 'edge' }, false));
  assert.ok(!hasSignIns({ id: 'vlc' }, true) && !opens('git') && opens('vlc'));
  assert.deepEqual(
    resultOf({ passwords: { added: 2, refused: 1 }, siteData: 'It stays' }).slice(0, 2),
    [
      'Passwords added: 2. Already present or not accepted by the browser: 1.',
      'The saved data of the sites was not added. It stays.',
    ],
  );
});

test('the helper adds bookmarks in their folders, and only once', async () => {
  const { context, view, visited } = pretend();
  const page = (name) => ({ title: name, url: `https://${name}.example/` });
  const roots = [
    [page('a'), { title: 'Folder', children: [page('b'), { title: 'x', url: 'bad:x' }] }],
    [page('c')],
    [page('d')],
  ];
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(await context.uosAddBookmarks(roots)), { added: 4, there: 0, refused: 1 });
  assert.deepEqual(plain(await context.uosAddBookmarks(roots)), { added: 0, there: 4, refused: 1 });
  const names = (id) => view(id).children.map(({ title }) => title);
  assert.deepEqual(
    [names('1'), names('2')],
    [
      ['a', 'Folder'],
      ['c', 'd'],
    ],
  );
  assert.equal(await context.uosAddHistory([page('old'), page('new'), page('old')]), 2);
  assert.deepEqual(visited, ['https://old.example/', 'https://new.example/']);
  const all = plain(await context.uosRead());
  assert.deepEqual(all.history[0], { url: 'https://old.example/', title: '', lastVisitTime: 1 });
});

test('Chrome and Edge get their sign-ins from the extension that the person adds', () => {
  const all = [
    ...sampleBrowsers,
    { id: 'chrome', name: 'Google Chrome', installed: false, speaks: false },
  ];
  assert.deepEqual(byHand(all), [['edge', 'Microsoft Edge']]);
  assert.deepEqual(
    savers(all).map(([id]) => id),
    ['brave', 'edge'],
  );
  assert.ok(targets(all).every(([id]) => !byHand(all).some(([own]) => own === id)));
  const now = {
    browserName: 'Microsoft Edge',
    page: 'edge://extensions',
    folder: 'Sign-Ins to Add',
  };
  const steps = handSteps({ ...now, way: 'add' });
  assert.ok(steps[0].includes('edge://extensions') && steps[2].includes('Sign-Ins to Add'));
  assert.notEqual(steps[3], handSteps({ ...now, way: 'save' })[3]);
  // The page cannot see what the browser took, so it only repeats what the person said.
  assert.deepEqual(resultOf({ isConfirmed: true }).length, 1);
  assert.match(resultOf({ isConfirmed: true })[0], /^You confirmed/);
});

test('the new place of a folder is a name and no path of the system', () => {
  assert.equal(newPlace('~/Documents/Taxes'), 'Documents › Taxes');
  const own = '~/.local/share/universal-os/from-windows/Sam';
  assert.equal(newPlace(`${own}/AppData`), 'Data of programs');
  assert.equal(newPlace(`${own}/ProgramData`), 'Shared data of programs');
});
