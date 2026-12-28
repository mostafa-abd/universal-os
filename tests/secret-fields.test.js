import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../shell/src/', import.meta.url);
const files = readdirSync(root, { recursive: true })
  .map((name) => name.replaceAll('\\', '/'))
  .filter((name) => name.endsWith('.js') && name !== 'shell/secret-fields.js');

test('every field for a password has an eye', () => {
  let count = 0;
  for (const name of files) {
    const text = readFileSync(new URL(name, root), 'utf8');
    for (const { index } of text.matchAll(/<input\b[^>\n]*?type="password"/g)) {
      count += 1;
      assert.match(text.slice(Math.max(0, index - 40), index), /withEye\(\s*[`']$/, name);
    }
    // Attributes for a function that makes the field.
    if (/'type="password"/.test(text)) {
      count += 1;
      assert.match(text, /eyeFor\(/, name);
    }
  }
  assert.ok(count >= 12, `only ${count} were found`);
});

test('the setup draws its fields again with the eye as it was', () => {
  const setup = readFileSync(new URL('apps/setup.js', root), 'utf8');
  assert.match(setup, /isSecret && eyeIsOpen\(`setup-\$\{key\}`\) \? 'text' : type/);
  assert.match(setup, /isSecret \? withEye\(input, `setup-\$\{key\}`\) : input/);
});

test('a password that is shown is neither copied, corrected nor read aloud', () => {
  const read = (name) => readFileSync(new URL(name, root), 'utf8');
  const field = read('shell/secret-fields.js');
  assert.match(field, /for \(const kind of \['copy', 'cut'\]\)/);
  assert.match(field, /input\.spellcheck = false;\n\s*input\.type = isShown/);
  for (const name of ['shell/reader.js', 'shell/services.js']) {
    assert.match(read(name), /isSecret\(/, name);
    assert.doesNotMatch(read(name), /type [!=]== 'password'/, name);
  }
});
