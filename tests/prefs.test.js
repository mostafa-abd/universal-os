import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/** Loads the preferences as if the page had this address on a computer with this many cores. */
async function reduceGlassWith(search, cores) {
  Object.defineProperty(globalThis, 'location', { value: { search }, configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: { hardwareConcurrency: cores },
    configurable: true,
  });
  const { defaults } = await import(`../shell/src/core/prefs.js?${cores}${search.slice(1)}`);
  return defaults.reduceGlass;
}

test('the glass is reduced only when two cores have to draw everything', async () => {
  assert.equal(await reduceGlassWith('?graphics=software', 2), true);
  assert.equal(await reduceGlassWith('?graphics=software', 4), false);
  assert.equal(await reduceGlassWith('?graphics=hardware', 2), false);
  assert.equal(await reduceGlassWith('', 2), false);
});

test('the reset of the computer keeps the same as the reset of the settings', async () => {
  const { CONTENT } = await import('../shell/src/core/prefs.js?content');
  const keeper = readFileSync(
    new URL('../system/src/bin/universal-os-keeper/reset.rs', import.meta.url),
    'utf8',
  );
  const list = keeper.match(/const CONTENT: \[&str; \d+\] = \[([^\]]+)\]/)[1];
  assert.deepEqual([...list.matchAll(/"(\w+)"/g)].map(([, key]) => key).sort(), CONTENT.toSorted());
});

test('a reset puts back the settings and keeps what the user wrote', async () => {
  const store = new Map();
  let reloads = 0;
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, text) => store.set(key, text),
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'location', {
    value: { search: '', reload: () => (reloads += 1) },
    configurable: true,
  });
  const first = await import('../shell/src/core/prefs.js?reset-1');
  first.setPref('notes', [{ id: 7, text: 'Keep me' }]);
  first.setPref('events', [{ title: 'Exam' }]);
  first.setPref('installed', ['wa']);
  first.setPref('automations', [{ id: 9, name: 'Mine', steps: [], when: { on: 'hand' } }]);
  first.setPref('replacements', [{ from: 'adr', to: 'My long address' }]);
  first.setPref('ownWords', ['Zamalek']);
  first.setPref('theme', 'dark');
  first.setPref('dockSize', 80);
  // A text in an app is written a while after the last letter, and the page goes before that.
  first.beforeEnd(async () => first.setPref('stickies', [{ id: 1, text: 'Typed last' }]));
  await first.resetPrefs();
  assert.equal(reloads, 1);
  const { prefs, defaults } = await import('../shell/src/core/prefs.js?reset-2');
  assert.deepEqual(prefs.notes, [{ id: 7, text: 'Keep me' }]);
  assert.deepEqual(prefs.events, [{ title: 'Exam' }]);
  assert.deepEqual(prefs.installed, ['wa']);
  assert.equal(prefs.stickies[0].text, 'Typed last');
  assert.equal(prefs.automations[0].name, 'Mine');
  assert.equal(prefs.replacements[0].to, 'My long address');
  assert.deepEqual(prefs.ownWords, ['Zamalek']);
  assert.equal(prefs.theme, defaults.theme);
  assert.equal(prefs.dockSize, defaults.dockSize);
});

test('a change that cannot be saved is told once', async () => {
  let full = true;
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: () => null,
      setItem() {
        if (full) throw new Error('QuotaExceededError');
      },
    },
    configurable: true,
  });
  const { setPref, onSaveFailure } = await import('../shell/src/core/prefs.js?full');
  let told = 0;
  onSaveFailure(() => (told += 1));
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
  setPref('dockSize', 60);
  setPref('dockSize', 61);
  await pause();
  assert.equal(told, 1);
  full = false;
  setPref('dockSize', 62);
  full = true;
  setPref('dockSize', 63);
  await pause();
  assert.equal(told, 2);
});

test('on the system the files are the second home', async (t) => {
  const store = new Map();
  const asked = [];
  const file = (data, number) => ({ format: 1, number, data });
  globalThis.host = {
    system: true,
    takeSaved: () => ({
      notes: file({ notes: [{ id: 2, text: 'From the file' }] }, 7),
      settings: file({ theme: 'dark', dockSize: 70 }, 3),
    }),
    call: async (...request) => void asked.push(request),
    on() {},
  };
  t.after(() => delete globalThis.host);
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, text) => store.set(key, text),
    },
    configurable: true,
  });
  // The profile of the browser is a new one.
  const { prefs, setPref, saveNow } = await import('../shell/src/core/prefs.js?files');
  assert.equal(prefs.theme, 'dark');
  assert.equal(prefs.notes[0].text, 'From the file');
  assert.equal(JSON.parse(store.get('universal-os')).dockSize, 70);
  setPref('notes', []);
  await saveNow();
  const [, part, text] = asked.find(([name]) => name === 'saved.write');
  assert.equal(part, 'notes');
  // The folders of the notes and the sticky notes lie in the same file.
  const data = { notes: [], noteFolders: [], noteLinks: {}, stickies: [] };
  assert.deepEqual(JSON.parse(text), { format: 1, number: 8, data });
  assert.equal(JSON.parse(store.get('universal-os')).saved.numbers.notes, 8);
});

test('when the browser has no room for all of it, a new page begins with the newest files', async (t) => {
  const store = new Map();
  const files = {};
  const asides = [];
  const room = 23000;
  let loads = 0;
  const load = () => import(`../shell/src/core/prefs.js?room-${(loads += 1)}`);
  globalThis.host = {
    system: true,
    takeSaved: () => structuredClone(files),
    // Like write_in in saved.rs: what has a lower number was overtaken.
    async call(name, part, text) {
      if (name === 'saved.aside') asides.push(part);
      if (name !== 'saved.write') return;
      const file = JSON.parse(text);
      if ((files[part]?.number ?? 0) <= file.number) files[part] = file;
    },
  };
  t.after(() => delete globalThis.host);
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem(key, text) {
        if (text.length > room) throw new Error('QuotaExceededError');
        store.set(key, text);
      },
      removeItem: (key) => store.delete(key),
    },
    configurable: true,
  });
  const again = [];
  Object.defineProperty(globalThis, 'location', {
    value: { search: '', reload: () => again.push('reload') },
    configurable: true,
  });
  const long = (id) => ({ id, text: 'A long note. '.repeat(3000) });
  const first = await load();
  first.setPref('notes', [{ id: 1, text: 'Short' }]);
  first.setPref('notes', [{ id: 1, text: 'Short' }, long(2)]);
  first.setPref('theme', 'dark');
  await first.saveNow();
  assert.equal(files.notes.data.notes.length, 2);
  // What the browser still has is from before, and it must not win or be put aside at each start.
  for (let start = 0; start < 3; start += 1) {
    const { prefs, setPref, saveNow } = await load();
    assert.equal(prefs.notes.length, 2 + start);
    setPref('notes', [...prefs.notes, { id: 3 + start, text: 'One more' }]);
    await saveNow();
    assert.equal(files.notes.data.notes.length, 3 + start);
  }
  assert.deepEqual(asides, []);

  // Settings are put back, and the page that comes then gets its files from the disk again.
  const last = await load();
  const calls = [];
  const { call } = globalThis.host;
  globalThis.host.call = (...args) => (calls.push(args[0]), call(...args));
  last.setPref('notes', [long(9)]);
  await last.resetPrefs();
  assert.equal(files.settings.data.theme ?? last.defaults.theme, last.defaults.theme);
  assert.equal(files.notes.data.notes[0].id, 9);
  assert.equal(calls.at(-1), 'page.again');
  assert.deepEqual(again, []);
});

test('before the end every app writes what it has put off, and then the settings follow', async () => {
  const { beforeEnd, saveAll } = await import('../shell/src/core/prefs.js');
  const done = [];
  beforeEnd(() => {
    throw new Error('The disk is full');
  });
  beforeEnd(async () => void done.push('text'));
  await saveAll();
  assert.deepEqual(done, ['text']);
  // A disk that does not answer does not keep the computer on.
  beforeEnd(() => new Promise(() => {}));
  await saveAll(10);
});

test('settings from a file take the place of the present ones, and those are put aside', async () => {
  const store = new Map();
  const calls = [];
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, text) => store.set(key, text),
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'location', {
    value: { search: '', reload() {} },
    configurable: true,
  });
  globalThis.host = {
    system: true,
    takeSaved: () => ({}),
    call: async (...args) => void calls.push(args),
  };
  try {
    const first = await import('../shell/src/core/prefs.js?over-1');
    first.setPref('theme', 'light');
    first.setPref('dockSize', 77);
    first.setPref('notes', [{ id: 7, text: 'Mine' }]);
    const before = JSON.parse(store.get('universal-os')).saved.numbers.settings;
    await first.takeOver({ settings: { format: 1, data: { theme: 'dark', notes: [] } } });
    const aside = calls.find(([name]) => name === 'saved.aside');
    assert.equal(JSON.parse(aside[2]).data.dockSize, 77);
    const last = calls.findLast(([name, part]) => name === 'saved.write' && part === 'settings');
    assert.equal(JSON.parse(last[2]).data.theme, 'dark');
    assert.equal(JSON.parse(last[2]).number, before + 1);
    const { prefs, defaults } = await import('../shell/src/core/prefs.js?over-2');
    assert.equal(prefs.theme, 'dark');
    assert.equal(prefs.dockSize, defaults.dockSize);
    assert.deepEqual(prefs.notes, [{ id: 7, text: 'Mine' }], 'settings cannot take notes away');
  } finally {
    delete globalThis.host;
  }
});
