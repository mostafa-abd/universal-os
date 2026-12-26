import assert from 'node:assert/strict';
import test from 'node:test';
import {
  linesOf,
  picturesIn,
  plainLines,
  readPage,
  textOf,
  toHtml,
  withPicture,
} from '../shell/src/core/note-text.js';

/** Just enough of a page for reading a note back. */
function page(html) {
  const root = {
    nodeName: 'DIV',
    nodeType: 1,
    childNodes: [],
    classList: { contains: () => false },
  };
  const open = [root];
  for (const [, close, name, more, text] of html.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    if (text != null) {
      const data = text.replace(/&#(\d+);/g, (_all, code) => String.fromCharCode(code));
      open.at(-1).childNodes.push({ nodeType: 3, nodeName: '#text', data });
    } else if (close) open.pop();
    else {
      const classes = /class="([^"]*)"/.exec(more)?.[1].split(' ') ?? [];
      const node = {
        ...{ nodeName: name.toUpperCase(), nodeType: 1, childNodes: [] },
        classList: { contains: (one) => classes.includes(one) },
        dataset: { picture: /data-picture="([^"]*)"/.exec(more)?.[1] },
      };
      node.previousSibling = open.at(-1).childNodes.at(-1);
      open.at(-1).childNodes.push(node);
      if (!/^(br|img)$/.test(name)) open.push(node);
    }
  }
  return root;
}
const read = (html) => textOf(readPage(page(html)));
const again = (text) => read(toHtml({ text, format: 1 }));

test('a note comes back from the page as it was', () => {
  for (const text of [
    '',
    'One line',
    'Title\n\nText after an empty line\n',
    '## Heading\n### Smaller\nText',
    '- a\n- b\n  - deeper\n    - deepest\n- c',
    '1. a\n2. b\n  1. inside\n3. c',
    '- [ ] open\n- [x] done\n  - [ ] inside',
    '- a\n1. b\n- [ ] c\ntext',
    'Some **bold**, *italic*, __under__ and ~~gone~~ words',
    '**bold *both*** and __more__',
    '![](0123456789abcdef.png)\nBelow it',
    '- \n- [ ] \n1. ',
  ])
    assert.equal(again(text), text);
});

test('signs that somebody typed stay signs', () => {
  const typed = ['2 * 3 * 4', '**no**', '__init__', '~~', 'C:\\dir', '- no list', '## no', '1. no'];
  for (const line of [...typed, '![](a.png)', '  - no', 'a_b_c', '***', '[ ] x', '<b>&amp;']) {
    const text = textOf([{ kind: 'text', runs: [{ text: line }] }]);
    const [first, ...more] = linesOf({ text, format: 1 });
    assert.deepEqual([first.kind, more.length], ['text', 0], line);
    assert.equal(first.runs.map((run) => run.text).join(''), line);
    assert.equal(again(text), text, line);
  }
  const box = textOf([{ kind: 'bullet', level: 0, runs: [{ text: '[ ] x' }] }]);
  assert.equal(linesOf({ text: box, format: 1 })[0].kind, 'bullet');
});

test('notes from before are shown exactly as they were typed', () => {
  const old = { text: '- [ ] milk\n**x**\n\n## y' };
  assert.deepEqual(plainLines(old), ['- [ ] milk', '**x**', '', '## y']);
  const now = { text: textOf(readPage(page(toHtml(old)))), format: 1 };
  assert.deepEqual(plainLines(now), plainLines(old));
});

test('what a browser makes of the page is understood', () => {
  assert.equal(
    read('first<div>second</div><div><br></div><div>last<br></div>'),
    'first\nsecond\n\nlast',
  );
  assert.equal(read('<ul><li>a<ul><li>b</li></ul></li><li></li></ul>'), '- a\n  - b\n- ');
  assert.equal(read('<div><strong>a</strong><em>b</em><span>c</span></div>'), '**a***b*c');
  assert.equal(read('<div>one\ntwo</div>'), 'one\ntwo');
  assert.equal(read('<div>a<img data-picture="x.png">b</div>'), 'a\n![](x.png)\nb');
  assert.equal(read('<div>a<b> b</b></div>'), 'a** b**');
  assert.equal(read('<ul><li>a<img data-picture="x.png"><br></li></ul>'), '- a\n![](x.png)');
});

test('what a person reads, and the pictures', () => {
  const note = {
    ...{ format: 1, text: 'Trip\n- [x] *Pack*\n- [ ] Go\n1. a\n1. b\n  - c\n![](1f.webp)\nEnd' },
  };
  assert.deepEqual(plainLines(note), [
    'Trip',
    '☑ Pack',
    '☐ Go',
    '1. a',
    '2. b',
    '  • c',
    '',
    'End',
  ]);
  assert.deepEqual(picturesIn(note), ['1f.webp']);
  assert.deepEqual(picturesIn({ text: '![](1f.webp)' }), []);
});

test('addresses are links, and nothing typed becomes markup', () => {
  const html = toHtml({ text: 'See https://example.org/a?b=1&c=2. <script>', format: 1 });
  assert.match(html, /<a href="https:\/\/example\.org\/a\?b=1&#38;c=2">/);
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /<\/a>\. &#60;script/);
});

test('a picture that took a while goes to the end of its own note', () => {
  // An older note has no signs, so a star in it stays a star.
  const old = { text: 'Two * three\n- four' };
  const text = withPicture(old, 'a.webp');
  assert.deepEqual(picturesIn({ text, format: 1 }), ['a.webp']);
  assert.deepEqual(plainLines({ text, format: 1 }).slice(0, 2), ['Two * three', '- four']);
  assert.equal(withPicture({ text: '', format: 1 }, 'b.webp'), '![](b.webp)\n');
});
