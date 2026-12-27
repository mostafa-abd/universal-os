/** What a script puts at a place on the screen, and the arrow keys, in a page from right to left. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// As much of a page as another language needs. There is no text on it.
const page = { nodeType: 1, dir: 'ltr', querySelectorAll: () => [], getAttribute: () => null };
const nothing = { nextNode: () => null };
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
};
globalThis.NodeFilter ??= {};
globalThis.Node ??= { TEXT_NODE: 3, ELEMENT_NODE: 1 };
globalThis.document = {
  documentElement: page,
  styleSheets: [],
  createTreeWalker: () => nothing,
  addEventListener() {},
};
const kept = new Map();
globalThis.localStorage = {
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => kept.set(key, String(value)),
  removeItem: (key) => kept.delete(key),
};
globalThis.fetch = async () => ({ json: async () => ({ words: {} }) });

const { STAYS, turnStyles } = await import('../shell/src/core/mirror.js');
const { initLanguage } = await import('../shell/src/core/language.js');
const { setPref } = await import('../shell/src/core/prefs.js');
const { nearest, neighbour } = await import('../shell/src/apps/file-views.js');
const { step } = await import('../shell/src/data/launcher.js');

const folder = new URL('../shell/styles/', import.meta.url);
const styles = readdirSync(folder)
  .map((name) => readFileSync(new URL(name, folder), 'utf8'))
  .join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '');
/** The names of all rules that say something about the sides. */
const sided = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , body]) => /(^|[\s;])(left|right|translate|inset):|to right/.test(body))
  .map(([, selector]) => selector.trim());

test('what scripts put at a place on the screen keeps its sides', () => {
  const places = [
    ...['.map-tiles img', '.map-pin', '.draw-stage > canvas', '.draw-ring', '.draw-pad'],
    ...["input[type='range'].draw-hue", '.voice-wave > i', '.voice-grip', '.sticky > i'],
    ...["[data-handle$='w']", "[data-handle$='e']", '#screen-tool .lens', '#apps-behind img'],
    '#saver .clock',
  ];
  for (const place of places) {
    const rules = sided.filter((selector) => selector.includes(place));
    assert.ok(rules.length, `${place} is in the styles`);
    for (const rule of rules) assert.match(rule, STAYS, `${rule} is not turned around`);
  }
  // Drawn small around a corner, by the numbers of a script.
  for (const small of ['.window-copy', '.space .thumb > *', '.shot > div'])
    assert.match(small, STAYS, `${small} is not turned around`);
  for (const other of ['.map-scale', '.sidebar .nav-row > .nav-side', '.switch i'])
    assert.doesNotMatch(other, STAYS);
});

const icon = (name, left, top) => ({
  name,
  getBoundingClientRect: () => ({ left, top, width: 80, height: 80 }),
});

test('the left and the right key lead to what lies there, also in Arabic', async () => {
  const english = [icon('a', 0, 0), icon('b', 100, 0), icon('c', 200, 0)];
  assert.equal(neighbour(english, english[1], 'ArrowLeft').name, 'a');
  const middles = (list) => list.map(({ getBoundingClientRect: box }) => ({ x: box().left, y: 0 }));
  assert.equal(step(middles(english), 1, 'ArrowRight'), 2);

  await new Promise((resolve, reject) => {
    initLanguage(resolve, reject);
    setPref('language', 'ar');
  });
  assert.equal(page.dir, 'rtl');
  const arabic = [icon('a', 200, 0), icon('b', 100, 0), icon('c', 0, 0)];
  assert.equal(neighbour(arabic, arabic[1], 'ArrowLeft').name, 'c');
  assert.equal(neighbour(arabic, arabic[1], 'ArrowRight').name, 'a');
  assert.equal(step(middles(arabic), 1, 'ArrowLeft'), 2);
  assert.equal(step(middles(arabic), 1, 'ArrowRight'), 0);
});

test('on the desktop every arrow key leads to the icon in its direction', () => {
  // The icons begin at the right, one below the other.
  const [disk, stick, text] = [icon('disk', 900, 0), icon('stick', 900, 110), icon('text', 780, 4)];
  const all = [disk, stick, text];
  assert.equal(nearest(all, disk, 'ArrowLeft').name, 'text');
  assert.equal(nearest(all, disk, 'ArrowDown').name, 'stick');
  assert.equal(nearest(all, disk, 'ArrowRight'), null);
  assert.equal(nearest(all, text, 'ArrowRight').name, 'disk');
});

test('a line at one side goes to the other one, also with a variable as its color', () => {
  globalThis.CSSKeyframesRule ??= class {};
  globalThis.CSSFontFaceRule ??= class {};
  // As in a browser: with a variable in it, the parts of a line are empty.
  const values = new Map([['border-left', '3px solid var(--color)']]);
  const style = {
    getPropertyValue: (name) => values.get(name) ?? '',
    getPropertyPriority: () => '',
    setProperty: (name, value) => values.set(name, value),
    removeProperty: (name) => values.delete(name),
  };
  const sheets = globalThis.document.styleSheets;
  globalThis.document.styleSheets = [{ cssRules: [{ selectorText: '.event', style }] }];
  turnStyles();
  assert.deepEqual([...values], [['border-right', '3px solid var(--color)']]);
  turnStyles();
  assert.deepEqual([...values], [['border-left', '3px solid var(--color)']]);
  globalThis.document.styleSheets = sheets;
});
