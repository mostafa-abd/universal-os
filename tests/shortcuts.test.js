import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { exactKeysOf, isEngineKey, keysOf, setMacStyle } from '../shell/src/core/keys.js';
import { prefs } from '../shell/src/core/prefs.js';
import {
  actionFor,
  keysFor,
  menuKeys,
  ordered,
  ownersOf,
  shownKeys,
  split,
  standardKeys,
  systemKeys,
  whyNot,
  withKeys,
} from '../shell/src/core/shortcuts.js';
import { answerWithEnter } from '../shell/src/shell/overlays.js';
import { canChange, signs } from '../shell/src/data/keys.js';
import { baseOf, commonLayouts, labelOf } from '../shell/src/data/layouts.js';
import { findShortcut, shortcuts } from '../shell/src/data/shortcuts.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const press = (code, held = {}, key = '') => ({
  code,
  key,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...held,
});

beforeEach(() => {
  Object.assign(prefs, { shortcuts: {}, ownShortcuts: [], keyStyle: 'windows' });
  setMacStyle(false);
});

test('every standard shortcut can be pressed, and has its keys for itself', () => {
  const known = new Set(Object.values(signs));
  assert.equal(new Set(shortcuts.map(({ id }) => id)).size, shortcuts.length);
  for (const { id, keys, inside, above, held } of shortcuts)
    for (const one of [...keys, ...inside]) {
      const parts = split(one);
      assert.equal(parts.held, ordered(parts.held), `${id} ${one}`);
      assert.ok(held || known.has(parts.key), `${id} ${one}`);
      if (above && keys.includes(one)) assert.equal(whyNot(one, findShortcut(id)), '', one);
      const others = ownersOf(one, id).filter((owner) => owner.id);
      // Closing is one shortcut in windows with tabs and another one in the rest. The calendar
      // has no tabs, so ⌘T is free there.
      if (!/^close-|^new-tab$|^calendar-today$/.test(id))
        assert.deepEqual(others, [], `${id} ${one}`);
    }
});

test('the compositor starts with the same keys', () => {
  const text = read('image/config/includes.chroot/etc/xdg/labwc/rc.xml');
  const part = text
    .split('<!-- Standard keys -->')[1]
    .split('<!-- End of the standard keys -->')[0];
  const names = [...read('system/src/keys.rs').matchAll(/\("([^"]+)", "([^"]+)", "[^"]+"\)/g)];
  const nameOf = new Map(names.map(([, sign, name]) => [sign, name]));
  const letters = { '⌃': 'C-', '⌥': 'A-', '⇧': 'S-', '⌘': 'W-' };
  const written = (keys) => {
    if (keys === '⌘') return 'Super_L';
    const { held, key } = split(keys);
    const order = ['⌃', '⌥', '⌘', '⇧'].filter((one) => held.includes(one));
    return order.map((one) => letters[one]).join('') + nameOf.get(key);
  };
  // The compositor enlarges the screen by itself.
  const direct = { ToggleMagnify: 'zoom', ZoomIn: 'zoom-in', ZoomOut: 'zoom-out' };
  const found = [
    ...part.matchAll(/key="([^"]+)".*(?:--key |name=")([a-z0-9-]+|Toggle\w+|Zoom\w+)"/g),
  ].map(([, on, id]) => ['', on, direct[id] ?? id]);
  const template = found.map(([, on, id]) => {
    const order = [...on.matchAll(/([CAWS])-(?=.)/g)].map(([, one]) => one);
    const key = on.replace(/^([CAWS]-(?=.))+/, '');
    return `${['C', 'A', 'W', 'S'].filter((one) => order.includes(one)).join('')} ${key} ${id}`;
  });
  const ours = systemKeys().map(({ on, do: id }) => {
    const text = written(on);
    const key = text.replace(/^([CAWS]-(?=.))+/, '');
    return `${text.slice(0, text.length - key.length).replaceAll('-', '')} ${key} ${id}`;
  });
  assert.deepEqual(template.sort(), ours.sort());
});

test('every key in a menu can be changed in Settings', () => {
  const files = ['apps', 'shell'].flatMap((folder) =>
    readdirSync(new URL(`../shell/src/${folder}`, import.meta.url)).map(
      (name) => `shell/src/${folder}/${name}`,
    ),
  );
  const fixed = ['Space', '↩'];
  let count = 0;
  for (const file of files.filter((name) => name.endsWith('.js')))
    for (const [part, keys] of read(file).matchAll(
      /\b(?:item|row)\((?:(?!\bitem\(|\brow\()[^;])*?keys: '([^']+)'/g,
    )) {
      if (fixed.includes(keys)) continue;
      const text = keys.replace('\\\\', '\\');
      const quoted = [...part.matchAll(/'([^']*)'/g)].map(([, one]) => one);
      const fits = shortcuts.some(
        ({ keys: standard, windows, mac, inside, run, rows, also }) =>
          [...standard, ...windows, ...mac, ...inside].includes(text) &&
          [run?.[0], ...(rows ?? []), also].some((action) => action && quoted.includes(action)),
      );
      assert.ok(fits, `${file}: ${part}`);
      count++;
    }
  assert.ok(count > 50, `only ${count} were found`);
});

test('a changed shortcut moves to its new keys everywhere', () => {
  assert.equal(menuKeys('search', '', '⌘Space'), '⌘Space');
  assert.deepEqual(actionFor('⌃Space'), ['search']);
  Object.assign(prefs, withKeys('search', ['⌃⌥S']));
  assert.equal(menuKeys('search', '', '⌘Space'), '⌃⌥S');
  assert.equal(actionFor('⌃Space'), null);
  assert.deepEqual(actionFor('⌃⌥S'), ['search']);
  assert.ok(systemKeys().some(({ on, do: id }) => on === '⌃⌥S' && id === 'search'));
  assert.ok(!systemKeys().some(({ on }) => on === '⌘Space'));

  Object.assign(prefs, withKeys('search', []));
  assert.equal(menuKeys('search', '', '⌘Space'), '');
  assert.ok(!systemKeys().some(({ do: id }) => id === 'search'));

  Object.assign(prefs, withKeys('search', ['⌘Space', '⌘S', 'SearchKey']));
  assert.deepEqual(prefs.shortcuts, {}, 'the standard keys are no change');
  assert.deepEqual(actionFor('⌃Space'), ['search']);
});

test('the desktop shows the new keys of a function key', () => {
  assert.equal(menuKeys('desktop:show', '', 'F11'), 'F11');
  Object.assign(prefs, withKeys('show-desktop', ['F9']));
  assert.equal(menuKeys('desktop:show', '', 'F11'), 'F9');
});

test('keys that only work inside the shell go to whoever takes them', () => {
  assert.deepEqual(actionFor('F3'), ['mission-control']);
  assert.deepEqual(
    ownersOf('F3', 'new-tab').map(({ id }) => id),
    ['mission-control'],
  );
  Object.assign(prefs, withKeys('new-tab', ['F3']));
  assert.equal(actionFor('F3'), null, 'the row of the menu has it');
  assert.deepEqual(actionFor('⌃↑'), ['mission-control']);
  assert.ok(!systemKeys().some(({ on }) => on === '⌃↑'), 'other apps keep these keys');
  assert.equal(menuKeys('mission-control', '', 'F3'), '⌃⌥↑');
});

test('keys do one thing: whoever had them loses them', () => {
  assert.deepEqual(ownersOf('⌃⌘Q', 'search'), [{ id: 'lock', name: 'Lock the screen' }]);
  assert.deepEqual(
    ownersOf('⌘N', 'mail-reply').map(({ id }) => id),
    ['mail-compose'],
  );
  assert.deepEqual(ownersOf('⌃C', 'search'), [{ id: null, name: 'Copy' }]);

  prefs.ownShortcuts = [{ id: 'own-1', name: 'Notes', keys: '⌃⌥M', kind: 'app', target: 'notes' }];
  assert.deepEqual(actionFor('⌃⌥M'), ['input:own', 'own-1']);
  assert.ok(systemKeys().some(({ on, do: id }) => on === '⌃⌥M' && id === 'own-1'));
  Object.assign(prefs, withKeys('search', ['⌃⌥M']));
  assert.equal(prefs.ownShortcuts[0].keys, '');
  Object.assign(prefs, withKeys('own-1', ['⌃⌘Q']));
  assert.deepEqual(keysFor('lock'), ['⌘L']);
  assert.equal(prefs.ownShortcuts[0].keys, '⌃⌘Q');
});

test('keys that would lock somebody out are refused', () => {
  const app = findShortcut('search');
  for (const bad of ['A', '⇧A', 'Space', '↩', '⌃⌥⌫', '⌃⌥F2', '⌃', '⌥⇧', '⇧⇥'])
    assert.notEqual(whyNot(bad, app), '', bad);
  for (const good of ['⌘A', '⌃⌥F13', 'F9', '⇧F9', 'Print', '⌘', 'VolumeUp', '⌥⇥'])
    assert.equal(whyNot(good, app), '', good);
  assert.equal(whyNot('⌥⇧', findShortcut('input-next')), '');
});

test('keys are read by their place, and Alt counts as ⌘ only in the shell', () => {
  assert.equal(keysOf(press('KeyC', { altKey: true }, 'ؤ')), '⌘C');
  assert.equal(exactKeysOf(press('KeyC', { altKey: true }, 'ؤ')), '⌥C');
  assert.equal(exactKeysOf(press('Digit4', { metaKey: true, shiftKey: true }, '$')), '⇧⌘4');
  assert.equal(exactKeysOf(press('PrintScreen', {}, 'PrintScreen')), 'Print');
  assert.equal(exactKeysOf(press('Numpad1', { ctrlKey: true }, 'End')), '⌃Num1');
  assert.equal(exactKeysOf(press('ShiftLeft', { shiftKey: true }, 'Shift')), null);
  setMacStyle(true);
  assert.equal(exactKeysOf(press('KeyC', { ctrlKey: true }, 'c')), '⌘C');
});

test('the bridge knows the same keys', () => {
  const rust = read('system/src/keys.rs');
  const places = new Set([...rust.matchAll(/at\("([^"]+)"/g)].map(([, code]) => code));
  const known = new Map(
    [...rust.matchAll(/\("([^"]+)", "[^"]+", "([^"]+)"\)/g)].map(([, sign, code]) => [
      code,
      sign.replace('\\\\', '\\'),
    ]),
  );
  for (const [code, sign] of Object.entries(signs)) assert.equal(known.get(code), sign, code);
  assert.deepEqual(
    [...places].filter((code) => !canChange(code) && !signs[code]),
    [],
  );
  for (const code of ['CapsLock', 'AltRight', 'F17', 'NumLock']) assert.ok(canChange(code), code);
});

test('the menu bar has a short name for every layout', () => {
  assert.equal(labelOf('us'), 'EN');
  assert.equal(labelOf('us(dvorak)'), 'EN');
  assert.equal(labelOf('eg'), 'ع');
  assert.equal(labelOf('rs(latin)'), 'RS');
  assert.equal(labelOf('cz'), 'CZ');
  assert.equal(baseOf('ara(mac)'), 'ara');
  assert.ok(Object.keys(commonLayouts).every((id) => labelOf(id)));
});

test('the key with which the bridge pastes is no shortcut', () => {
  const bridge = read('system/src/browser.rs');
  const [, key, code] = bridge.match(/"commands": \["Paste"\], "key": "(\w+)", "code": "(\w+)"/);
  assert.equal(exactKeysOf(press(code, {}, key)), null);
  assert.equal(keysOf(press(code, {}, key)), null);
});

test('the browser that shows the desktop does not get its commands', () => {
  const ctrl = { ctrlKey: true };
  const both = { ctrlKey: true, shiftKey: true };
  const engine = (letter, held) => isEngineKey(press(`Key${letter}`, held, letter.toLowerCase()));
  for (const letter of 'DFGHJLNOPRSTW') assert.ok(engine(letter, ctrl), letter);
  for (const letter of 'BCIJNPRTW') assert.ok(engine(letter, both), letter);
  for (const key of ['F3', 'F5', 'F7', 'F12', 'BrowserBack', 'BrowserHome'])
    assert.ok(isEngineKey(press(key, {}, key)), key);
  assert.ok(isEngineKey(press('ArrowLeft', { altKey: true }, 'ArrowLeft')));
  assert.ok(isEngineKey(press('Equal', ctrl, '=')));
});

test('writing goes on as in every field', () => {
  const ctrl = { ctrlKey: true };
  const both = { ctrlKey: true, shiftKey: true };
  for (const letter of 'ABCIUVXYZ') assert.ok(!isEngineKey(press(`Key${letter}`, ctrl, letter)));
  for (const letter of 'VZ') assert.ok(!isEngineKey(press(`Key${letter}`, both, letter)));
  assert.ok(!isEngineKey(press('KeyF', {}, 'f')));
  for (const code of ['ArrowLeft', 'Backspace', 'Enter', 'Space'])
    assert.ok(!isEngineKey(press(code, ctrl, code)), code);
  // AltGr writes signs, on Windows and in some layouts as Ctrl and Alt together.
  const altGr = { ctrlKey: true, altKey: true, getModifierState: (name) => name === 'AltGraph' };
  assert.ok(!isEngineKey(press('KeyQ', altGr, '@')));
});

test('Enter presses the blue button, but only when the question itself has the focus', () => {
  let pressed = 0;
  const target = (isDialog) => ({
    matches: () => isDialog,
    querySelector: () => ({ click: () => pressed++ }),
  });
  const enter = (more, isDialog = true) =>
    answerWithEnter({ key: 'Enter', preventDefault() {}, target: target(isDialog), ...more });
  enter();
  assert.equal(pressed, 1);
  enter({ repeat: true });
  enter({ key: 'a' });
  enter({}, false);
  assert.equal(pressed, 1);
});

test('the Windows key does what Windows people expect, and menus show keys that work', () => {
  assert.deepEqual(actionFor('⌘E'), ['window:open', 'files']);
  assert.ok(systemKeys().some(({ on, do: id }) => on === '⌘D' && id === 'show-desktop'));
  assert.equal(menuKeys('files:duplicate', '', '⌘D'), '⌃D');
  assert.equal(menuKeys('edit', 'undo', '⌘Z'), '⌃Z');
  assert.equal(menuKeys('insert:copies', '', '⌃⌘V'), '⌘V');
  // Ctrl and an arrow already go to another desktop.
  assert.equal(shownKeys('⌘→'), '⌥→');
  assert.equal(shownKeys('⌘T'), '⌘T');
  // Whoever takes these keys away from the system gives them back to the menus.
  Object.assign(prefs, withKeys('show-desktop', ['⌃⌥D']));
  assert.equal(menuKeys('files:duplicate', '', '⌘D'), '⌘D');
});

test('in the Mac style those keys belong to the apps', () => {
  prefs.keyStyle = 'mac';
  assert.ok(!systemKeys().some(({ on }) => ['⌘E', '⌘D', '⌘Z', '⌘←', '⌘'].includes(on)));
  assert.ok(systemKeys().some(({ on, do: id }) => on === '⌃⌘←' && id === 'snap-left'));
  assert.deepEqual(standardKeys('next-app'), ['⌥⇥', '⌘⇥']);
  assert.equal(menuKeys('files:duplicate', '', '⌘D'), '⌘D');
});
