import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanPage, isRich, pageOfText, textOfPage } from '../shell/src/data/letter-text.js';

const letters = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' };
const plain = (text) =>
  text.replace(/&(?:#(\d+)|(\w+));/g, (all, code, name) =>
    code ? String.fromCharCode(code) : (letters[name] ?? all),
  );

/** Just enough of a page for reading a letter. */
function page(html) {
  const root = { nodeName: 'BODY', nodeType: 1, childNodes: [] };
  const open = [root];
  const put = (node) => {
    const all = open.at(-1).childNodes;
    node.previousSibling = all.at(-1) ?? null;
    node.nextSibling = null;
    if (all.length) all.at(-1).nextSibling = node;
    all.push(node);
  };
  for (const [, close, name, more, text] of html.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    if (text != null) put({ nodeType: 3, nodeName: '#text', data: plain(text) });
    else if (close) open.pop();
    else {
      const getAttribute = (key) => {
        const found = new RegExp(`\\b${key}="([^"]*)"`).exec(more);
        return found && plain(found[1]);
      };
      const node = { nodeName: name.toUpperCase(), nodeType: 1, childNodes: [], getAttribute };
      put(node);
      if (!/^(br|img)$/.test(name)) open.push(node);
    }
  }
  return root;
}
const clean = (html, options) => cleanPage(page(html), options).replaceAll(' dir="auto"', '');
const outside = (html) => clean(html, { outside: true });
const words = (html) => textOfPage(page(html));

test('a plain text comes back from the page as it was', () => {
  for (const text of [
    '',
    'One',
    'One\n\nTwo\n',
    '  far  in ',
    '> quoted\n> more',
    'سلام\nHi <b> &',
  ]) {
    const html = pageOfText(text);
    assert.equal(words(html), text);
    assert.equal(cleanPage(page(html)), html);
    assert.equal(isRich(html), false);
  }
});

test('what a person chose for words stays, and nothing else', () => {
  assert.equal(
    clean(
      '<div>A <b>bold</b> <strike>gone</strike> <span style="color: rgb(1, 2, 3); position: fixed">red</span></div>',
    ),
    '<div>A <b>bold</b> <s>gone</s> <span style="color:rgb(1, 2, 3)">red</span></div>',
  );
  assert.equal(
    clean(
      '<div style="text-align: center; background: url(https://x.example/a)">In the middle</div>',
    ),
    '<div style="text-align:center">In the middle</div>',
  );
  assert.equal(
    clean('<font color="#ff0000">x</font>'),
    '<div><span style="color:#ff0000">x</span></div>',
  );
  assert.ok(isRich(clean('<div>A <b>word</b></div>')));
  assert.ok(isRich(clean('<div style="text-align:center">A</div>')));
});

test('nothing that acts by itself comes in', () => {
  const html = clean(
    '<div onclick="x()">a<script>evil()</script><iframe src="https://x.example"></iframe><img src="https://x.example/pixel.png"><a href="javascript:x()">go</a></div>',
  );
  assert.equal(html, '<div>ago</div>');
  assert.equal(
    clean('<div style="color:red;color:expression(alert(1))">a</div>'),
    '<div style="color:red">a</div>',
  );
  assert.equal(
    clean('<div>&lt;img src=x onerror=y&gt;</div>'),
    '<div>&#60;img src=x onerror=y&#62;</div>',
  );
});

test('a copied page becomes lines', () => {
  assert.equal(
    outside('<h1>Plan</h1>\n  <p>One\n   two</p>\n\n<p>Three</p> last'),
    '<h2>Plan</h2><div>One two</div><div>Three</div><div>\u00a0last</div>',
  );
  assert.equal(
    outside(
      '<table><tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></tbody></table>',
    ),
    '<div>a b </div><div>c d </div>',
  );
  assert.equal(
    outside(
      '<b style="font-weight:normal"><p><span style="font-weight:700">Bold</span> not</p></b>',
    ),
    '<div><b>Bold</b> not</div>',
  );
  assert.equal(outside('<b><div>One</div><div>Two</div></b>'), '<div>One</div><div>Two</div>');
  assert.equal(
    clean('<span style="color:#000;font-size:11pt">x</span>', { outside: true, colors: false }),
    '<div>x</div>',
  );
});

test('what a page hides does not appear', () => {
  assert.equal(
    outside(
      '<div style="display:none;max-height:0">Preview</div><p style="opacity: 0.9">Hello</p>',
    ),
    '<div>Hello</div>',
  );
  assert.equal(outside('<span style="color:red; font-size:0px">x</span>a'), '<div>a</div>');
});

test('lists and quotes are read as text too', () => {
  const html =
    '<div>Dear</div><ul><li>one</li><li>two<ul><li>in</li></ul></li><ul><li>deep</li></ul></ul><ol><li>a</li><li><div>b</div></li></ol><blockquote><div>said</div><div><br></div><div>more</div></blockquote><div>End</div>';
  assert.equal(
    words(html),
    'Dear\n• one\n• two\n  • in\n  • deep\n1. a\n2. b\n> said\n>\n> more\nEnd',
  );
  assert.equal(words(clean(html)), words(html));
});

test('links say where they lead', () => {
  const html = clean(
    '<div>See https://example.org/a?b=1&amp;c=2. Or <a href="https://example.org/">this</a></div>',
  );
  assert.match(html, /<a href="https:\/\/example\.org\/a\?b=1&#38;c=2">/);
  assert.equal(words(html), 'See https://example.org/a?b=1&c=2. Or this <https://example.org/>');
  assert.ok(isRich(html));
  assert.equal(isRich(clean('<div>https://example.org and mailto:sam@example.org</div>')), false);
  assert.equal(
    words('<div><a href="mailto:sam@example.org">sam@example.org</a></div>'),
    'sam@example.org',
  );
});

test('pictures come along only when they are in the letter', () => {
  const data = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(
    clean(`<div>a<img src="${data}" alt="Sea" width="300"></div>`),
    `<div>a<img src="${data}" alt="Sea" width="300"></div>`,
  );
  assert.equal(
    clean('<img src="cid:1@x">', { pictures: { '1@x': data } }),
    `<div><img src="${data}" alt=""></div>`,
  );
  assert.equal(clean('<img src="cid:2@x">'), '');
  assert.equal(words(`<div>a <img src="${data}" alt="Sea"></div>`), 'a [Sea]');
  assert.ok(isRich(`<div><img src="${data}" alt=""></div>`));
});
