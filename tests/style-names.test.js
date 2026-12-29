import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const files = (folder, end) =>
  readdirSync(folder, { recursive: true })
    .filter((name) => name.endsWith(end))
    .map((name) => readFileSync(join(folder, name), 'utf8'))
    .join('\n');

test('every color and size that a style asks for by name exists', () => {
  const all = files('shell/styles', '.css') + files('shell/src', '.js');
  const names = (pattern) => new Set([...all.matchAll(pattern)].map(([, name]) => name));
  // With something after the name, the style says itself what happens without it.
  const used = names(/var\((--[a-z0-9-]+)\)/g);
  const made = names(/(--[a-z0-9-]+)\s*[:'"`]/g);
  assert.ok(used.size > 50);
  assert.deepEqual(
    [...used].filter((name) => !made.has(name)),
    [],
  );
});
