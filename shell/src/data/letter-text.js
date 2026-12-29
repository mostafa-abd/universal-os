/**
 * The text of a letter that somebody writes with bold words, colors, lists, links and pictures. It
 * is kept as HTML of a few elements, and the same text without them always goes along with it.
 *
 * What comes from outside, such as a copied page or a draft of another program, is read here too:
 * only what these lists know is taken over, and it is written anew.
 */
import { esc } from '../core/dom.js';
import { goodLink, splitLinks } from './mail.js';

const MARKS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', INS: 'u', S: 's', STRIKE: 's' };
const BLOCKS = {
  ...{ DIV: 'div', P: 'div', PRE: 'div', SECTION: 'div', ARTICLE: 'div', TR: 'div', LI: 'li' },
  ...{ H1: 'h2', H2: 'h2', H3: 'h3', H4: 'h3', H5: 'h3', H6: 'h3' },
  ...{ UL: 'ul', OL: 'ol', BLOCKQUOTE: 'blockquote' },
};
/** Gone with everything in them. */
const DROPPED =
  /^(SCRIPT|STYLE|HEAD|TITLE|TEMPLATE|IFRAME|OBJECT|SVG|MATH|SELECT|TEXTAREA|BUTTON)$/i;

/**
 * Words that a page does not show, such as the lines that a list only shows before a letter is
 * opened. Without the style they would stand there.
 */
const HIDDEN =
  /(?:^|;)\s*(?:display:\s*none|visibility:\s*hidden|opacity:\s*0(?:\.0+)?|font-size:\s*0(?:\.0+)?(?:px|pt|em|%)?|max-height:\s*0(?:px)?)\s*(?:!important\s*)?(?:;|$)/i;
const isHidden = (node) =>
  HIDDEN.test(node.getAttribute?.('style') ?? '') || node.getAttribute?.('hidden') != null;

const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]+\)|[a-z]{3,20})$/i;
const STYLES = {
  color: COLOR,
  'background-color': COLOR,
  'font-size': /^(x-small|small|medium|large|x-large|xx-large|\d{1,2}(\.\d+)?p[xt])$/,
  'text-align': /^(left|right|center|justify|start|end)$/,
};
/** A picture as it is written into a letter. The service gives it a place of its own on the way. */
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/;
/** So that a quoted part looks like one in other programs too. */
const QUOTE = 'border-inline-start:2px solid #b8b8bd;padding-inline-start:12px;color:#6e6e73';

/** The style of an element as { name: value }, with what this program offers itself. */
function styleOf(node, isBlock) {
  const wanted = {};
  const text = node.getAttribute?.('style') ?? '';
  for (const part of text.split(';')) {
    const at = part.indexOf(':');
    const name = part.slice(0, at).trim().toLowerCase();
    const value = part.slice(at + 1).trim();
    if (at > 0 && STYLES[name]?.test(value) && (isBlock || name !== 'text-align'))
      wanted[name] = value;
  }
  const color = node.nodeName === 'FONT' && node.getAttribute?.('color');
  if (color && COLOR.test(color)) wanted.color = color;
  // Copied pages say this all the time, and in a dark window it would be black on black.
  if (/^(transparent|initial|inherit)$/.test(wanted['background-color'] ?? ''))
    delete wanted['background-color'];
  return wanted;
}
const written = (style) =>
  Object.entries(style)
    .map(([name, value]) => `${name}:${value}`)
    .join(';');
const attribute = (style) => (style ? ` style="${esc(style)}"` : '');

/** Two spaces after each other would be shown as one. */
const spaced = (text) => esc(text).replace(/ {2}/g, ' \u00a0');
/** The same goes for one at the start of a line. */
const startOf = (html) => html.replace(/^ /, '\u00a0');

/** The bold of a font without its element, as the pages of some programs have it. */
function marksOf(node) {
  const style = (node.getAttribute?.('style') ?? '').toLowerCase();
  const weight = /font-weight:\s*(\w+)/.exec(style)?.[1];
  const isBold = weight && (weight === 'bold' || Number(weight) >= 600);
  const own = MARKS[node.nodeName];
  return [
    // A page around all of its text says <b> with a usual weight.
    own === 'b' && weight && !isBold ? null : own,
    own !== 'b' && isBold ? 'b' : null,
    own !== 'i' && /font-style:\s*italic/.test(style) ? 'i' : null,
  ].filter(Boolean);
}

/**
 * Writes the content of an element anew.
 * @param {object} root the element
 * @param {object} options `outside`: line breaks between its words mean nothing, as in every page.
 * `pictures`: data addresses by the ids of pictures that came with the letter. `colors`: false
 * leaves out how large the letters of another page are, and their colors
 */
export function cleanPage(root, { outside = false, pictures = {}, colors = true } = {}) {
  const inside = (node, about) => [...node.childNodes].map((one) => read(one, about)).join('');

  const textIn = (node, { isLink }) => {
    let { data } = node;
    if (outside) data = data.replace(/[ \t\r\n\f]+/g, ' ');
    data = data.replaceAll('\u200b', '').replaceAll('\u00a0', ' ');
    // The space between two blocks is only how a page was written.
    if (outside && !data.trim() && (isBlock(node.previousSibling) || isBlock(node.nextSibling)))
      return '';
    if (isLink) return spaced(data);
    const linked = splitLinks(data).map(({ text, link }) =>
      link ? `<a href="${esc(link)}">${esc(text)}</a>` : spaced(text),
    );
    return outside ? linked.join('') : linked.join('').replaceAll('\n', '<br>');
  };

  function read(node, about) {
    const { nodeName } = node;
    if (node.nodeType === 3) return textIn(node, about);
    if (node.nodeType !== 1 || DROPPED.test(nodeName)) return '';
    if (nodeName === 'BR') return '<br>';
    if (outside && isHidden(node)) return '';
    if (nodeName === 'IMG') return picture(node);
    const block = BLOCKS[nodeName];
    if (nodeName === 'A') return link(node, about);
    const style = styleOf(node, Boolean(block));
    if (!colors)
      for (const name of Object.keys(style)) if (name !== 'text-align') delete style[name];
    if (!block) {
      let html = inside(node, about);
      // The cells of a table stand beside each other.
      if (/^T[DH]$/.test(nodeName)) html += ' ';
      if (!html) return '';
      // Letters that are bold from outside of whole lines would tear those lines apart.
      if (hasBlock(html)) return html;
      if (Object.keys(style).length) html = `<span${attribute(written(style))}>${html}</span>`;
      return marksOf(node).reduce((text, mark) => `<${mark}>${text}</${mark}>`, html);
    }
    const html = inside(node, about);
    if (block === 'ul' || block === 'ol') return html ? `<${block}>${html}</${block}>` : '';
    if (block === 'blockquote')
      return `<blockquote dir="auto" style="${QUOTE}">${html || '<br>'}</blockquote>`;
    // A block that only holds others is none of its own, unless it says where they stand.
    if (block === 'div' && !style['text-align'] && /^<(div|h2|h3|ul|ol|blockquote)\b/.test(html))
      return html;
    return `<${block} dir="auto"${attribute(written(style))}>${startOf(html) || '<br>'}</${block}>`;
  }

  function link(node, about) {
    const address = goodLink((node.getAttribute('href') ?? '').trim());
    const html = inside(node, { ...about, isLink: Boolean(address) || about.isLink });
    return address && html && !about.isLink && !hasBlock(html)
      ? `<a href="${esc(address)}">${html}</a>`
      : html;
  }

  function picture(node) {
    const source = (node.getAttribute('src') ?? '').trim();
    const data = /^cid:/i.test(source) ? pictures[source.slice(4)] : source;
    if (!PICTURE.test(data ?? '')) return '';
    const width = Math.round(Number(node.getAttribute('width')));
    const size = width > 0 && width <= 2000 ? ` width="${width}"` : '';
    return `<img src="${data}" alt="${esc(node.getAttribute('alt') ?? '')}"${size}>`;
  }

  return blocksAround(inside(root, {}));
}

const isBlock = (node) =>
  !node || Object.hasOwn(BLOCKS, node.nodeName) || /^(TABLE|TBODY|THEAD|BR)$/.test(node.nodeName);

const START = /<(div|h2|h3|ul|ol|blockquote)\b[^>]*>/g;
const hasBlock = (html) => /<(div|h2|h3|ul|ol|li|blockquote)\b/.test(html);

/** Words that stand in no block get one, so that a letter is a row of blocks. */
function blocksAround(html) {
  let made = '';
  const loose = (text) => {
    if (text) made += `<div dir="auto">${startOf(text).replace(/<br>$/, '') || '<br>'}</div>`;
  };
  let from = 0;
  START.lastIndex = 0;
  for (let next; (next = START.exec(html));) {
    loose(html.slice(from, next.index));
    const end = endOf(html, next.index, next[1]);
    made += html.slice(next.index, end);
    from = START.lastIndex = end;
  }
  loose(html.slice(from));
  return made;
}

/** Where the block ends that begins at `at`. Only this file wrote it, so every block has its end. */
function endOf(html, at, name) {
  const tags = new RegExp(`<(/?)${name}\\b[^>]*>`, 'g');
  tags.lastIndex = at;
  let depth = 0;
  for (let tag; (tag = tags.exec(html));) {
    depth += tag[1] ? -1 : 1;
    if (!depth) return tags.lastIndex;
  }
  return html.length;
}

/** A plain text as the page that is written on. */
export const pageOfText = (text) =>
  text
    .split('\n')
    .map((line) => `<div dir="auto">${startOf(spaced(line)) || '<br>'}</div>`)
    .join('');

/** Whether a page says more than its plain text does. */
export const isRich = (html) =>
  /<(?!\/?(?:div|br|a)\b)[a-z]/.test(html) || / style="/.test(html) || hasNamedLink(html);

const unescaped = (html) => html.replace(/&#(\d+);/g, (_all, code) => String.fromCharCode(code));

/** Whether a link only says where it leads. */
const isSameLink = (words, address) =>
  goodLink(words) === address || goodLink(`mailto:${words}`) === address;
const hasNamedLink = (html) =>
  [...html.matchAll(/<a href="([^"]*)">(.*?)<\/a>/g)].some(
    ([, ...both]) => !isSameLink(...both.map(unescaped).reverse()),
  );

const wordsOf = (node) =>
  node.nodeType === 3 ? node.data : [...(node.childNodes ?? [])].map(wordsOf).join('');

/** The same without anything but words, for programs that show no pages, and for the lists. */
export function textOfPage(root) {
  const lines = [];
  let now = null;
  /** Only the sign of a list stands in the line until now. */
  let isFresh = false;
  const write = (text, before) => {
    now = (now ?? before) + text;
    isFresh = false;
  };
  const end = () => {
    if (now !== null) lines.push(/^[> ]*> $/.test(now) ? now.trimEnd() : now);
    now = null;
    isFresh = false;
  };
  /** `before` stands at the start of every line. */
  const inside = (node, before) => {
    const isList = /^[UO]L$/.test(node.nodeName);
    let number = 0;
    for (const one of node.childNodes) {
      if (one.nodeName === 'LI') number += 1;
      const isDeeper = isList && /^[UO]L$/.test(one.nodeName);
      read(one, isDeeper ? `${before}  ` : before, node.nodeName === 'OL' ? `${number}. ` : '• ');
    }
  };
  function read(node, before, sign) {
    const { nodeName } = node;
    if (node.nodeType === 3) {
      node.data.split('\n').forEach((text, at) => {
        if (at) {
          write('', before);
          end();
        }
        if (text) write(text.replaceAll('\u00a0', ' ').replaceAll('\u200b', ''), before);
      });
      return;
    }
    if (node.nodeType !== 1) return;
    if (nodeName === 'BR') {
      write('', before);
      return end();
    }
    if (nodeName === 'IMG') {
      const name = node.getAttribute('alt');
      return void (name && write(`[${name}]`, before));
    }
    const block = BLOCKS[nodeName];
    if (!block) {
      inside(node, before);
      const address = nodeName === 'A' && goodLink(node.getAttribute('href') ?? '');
      const words = wordsOf(node).trim();
      if (address && words && !isSameLink(words, address))
        write(` <${address.replace(/^mailto:/, '')}>`, before);
      return;
    }
    if (block === 'ul' || block === 'ol') {
      if (!isFresh) end();
      return inside(node, before);
    }
    if (block === 'li') {
      end();
      now = before + sign;
      isFresh = true;
      inside(node, `${before}  `);
      return end();
    }
    if (!isFresh) end();
    const count = lines.length;
    const start = block === 'blockquote' ? `${before}> ` : before;
    inside(node, start);
    end();
    if (lines.length === count) lines.push(start.trimEnd());
  }
  inside(root, '');
  end();
  return lines.join('\n');
}
