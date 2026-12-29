import test from 'node:test';
import assert from 'node:assert/strict';

import { settingsPanes } from '../shell/src/data/settings-panes.js';

test('the settings are found by the words that people use', () => {
  const found = (text) =>
    settingsPanes
      .filter(({ name, words = '' }) => {
        const all = `${name} ${words}`.toLowerCase();
        return text.split(' ').every((word) => all.includes(word));
      })
      .map(({ id }) => id);
  for (const [text, id] of [
    ['theme', 'displays'],
    ['theme', 'appearance'],
    ['4k', 'displays'],
    ['120 hz', 'displays'],
    ['dark mode', 'appearance'],
    ['taskbar', 'dock'],
    ['mouse buttons', 'pointer'],
    ['ثيم', 'displays'],
    ['أزرار', 'pointer'],
  ])
    assert.ok(found(text).includes(id), `${text} does not find ${id}`);
});
