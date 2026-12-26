/**
 * The text of a note, and the page that is written on.
 *
 * A note is kept as lines of plain text with few signs, much like Markdown, so another program
 * can read it too: "## " and "### " are headings, "- ", "1. " and "- [ ] " are lists, two spaces
 * before them are one step to the right, and "![](name)" is a picture. In a line, **bold**,
 * *italic*, __underlined__ and ~~crossed out~~. A backslash keeps a sign as it is. Notes from
 * before have no `format`: every sign in them is only a sign.
 */
import { esc } from './dom.js';

const MARKS = [
  ['b', '**'],
  ['i', '*'],
  ['u', '__'],
  ['s', '~~'],
];
const TAGS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', S: 's', STRIKE: 's', DEL: 's' };
const LISTS = { bullet: 'ul', number: 'ol', check: 'ul' };
const LINK = /\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]}'’”]/g;
export const DEEPEST = 5;

/* ---------- Text to lines ---------- */

const same = (a, b) => MARKS.every(([mark]) => Boolean(a[mark]) === Boolean(b[mark]));

function add(runs, text, marks) {
  if (!text) return;
  const last = runs.at(-1);
  if (last && same(last, marks)) last.text += text;
  else runs.push({ text, ...marks });
}

function readRuns(line) {
  const runs = [];
  let marks = {};
  for (const [part, kept] of line.matchAll(/\\([^\sA-Za-z0-9])|\*\*|\*|__|~~|[^\\*_~]+|[\s\S]/g)) {
    const mark = MARKS.find(([, sign]) => sign === part)?.[0];
    if (mark) marks = { ...marks, [mark]: !marks[mark] };
    else add(runs, kept ?? part, marks);
  }
  return runs;
}

function readLine(line) {
  const picture = /^!\[\]\(([\w.-]+)\)$/.exec(line)?.[1];
  if (picture) return { kind: 'picture', name: picture, runs: [] };
  const [, space, sign, box, rest] =
    /^( *)(- |\d{1,9}\. |#{2,3} )(\[[ x]\] )?(.*)$/s.exec(line) ?? [];
  if (!sign || (sign.startsWith('#') && space)) return { kind: 'text', runs: readRuns(line) };
  if (sign.startsWith('#'))
    return { kind: sign.length === 3 ? 'head' : 'subhead', runs: readRuns((box ?? '') + rest) };
  const level = Math.min(DEEPEST, Math.floor(space.length / 2));
  if (sign !== '- ') return { kind: 'number', level, runs: readRuns((box ?? '') + rest) };
  if (!box) return { kind: 'bullet', level, runs: readRuns(rest) };
  return { kind: 'check', level, done: box[1] === 'x', runs: readRuns(rest) };
}

/** Every line as { kind, runs, level, done, name }. */
export const linesOf = ({ text, format }) =>
  text
    .split('\n')
    .map((line) =>
      format ? readLine(line) : { kind: 'text', runs: line ? [{ text: line }] : [] },
    );

/* ---------- Lines to text ---------- */

const keep = (text) => text.replace(/[\\*_~]/g, '\\$&');
/** The start of a line that would be read as a list, a heading or a picture. */
const keepStart = (text) => text.replace(/^( *)(?=- |#{2,3} |!\[)|^( *\d{1,9})(?=\. )/, '$1$2\\');

function writeRuns(runs) {
  let text = '';
  let now = {};
  for (const run of [...runs, {}]) {
    for (const [mark, sign] of MARKS) if (Boolean(now[mark]) !== Boolean(run[mark])) text += sign;
    text += keep(run.text ?? '');
    now = run;
  }
  return text;
}

export function textOf(lines) {
  const numbers = [];
  return lines
    .map(({ kind, runs, level = 0, done, name }) => {
      if (kind !== 'number') numbers.length = LISTS[kind] ? level : 0;
      if (kind === 'picture') return `![](${name})`;
      const text = writeRuns(runs);
      if (kind === 'text') return keepStart(text);
      if (kind === 'head') return `## ${text}`;
      if (kind === 'subhead') return `### ${text}`;
      const space = '  '.repeat(level);
      if (kind === 'check') return `${space}- [${done ? 'x' : ' '}] ${text}`;
      if (kind === 'bullet') return `${space}- ${/^\[[ x]\] /.test(text) ? '\\' : ''}${text}`;
      numbers.length = level + 1;
      numbers[level] = (numbers[level] ?? 0) + 1;
      return `${space}${numbers[level]}. ${text}`;
    })
    .join('\n');
}

/** What a person reads, for the list of notes, for searching and for a text file. */
export function plainLines(note) {
  const numbers = [];
  return linesOf(note).map(({ kind, runs, level = 0, done }) => {
    if (kind !== 'number') numbers.length = LISTS[kind] ? level : 0;
    if (kind === 'picture') return '';
    const text = runs.map((run) => run.text).join('');
    if (!LISTS[kind]) return text;
    const space = '  '.repeat(level);
    if (kind === 'check') return `${space}${done ? '☑' : '☐'} ${text}`;
    if (kind === 'bullet') return `${space}• ${text}`;
    numbers.length = level + 1;
    numbers[level] = (numbers[level] ?? 0) + 1;
    return `${space}${numbers[level]}. ${text}`;
  });
}

export const picturesIn = (note) =>
  note.format
    ? linesOf(note)
        .filter(({ kind }) => kind === 'picture')
        .map(({ name }) => name)
    : [];

/** The text of a note with one more picture at its end. */
export function withPicture(note, name) {
  const lines = note.text.trim() ? linesOf(note) : [];
  return textOf([...lines, { kind: 'picture', name, runs: [] }, { kind: 'text', runs: [] }]);
}

/* ---------- Lines to the page ---------- */

const linked = (text) => {
  let html = '';
  let from = 0;
  for (const { 0: link, index } of text.matchAll(LINK)) {
    html += `${esc(text.slice(from, index))}<a href="${esc(link)}">${esc(link)}</a>`;
    from = index + link.length;
  }
  return html + esc(text.slice(from));
};

const runsToHtml = (runs) =>
  runs
    .map((run) =>
      MARKS.reduce(
        (html, [mark]) => (run[mark] ? `<${mark}>${html}</${mark}>` : html),
        linked(run.text),
      ),
    )
    .join('') || '<br>';

/** `address` answers with where a picture is. */
export function toHtml(note, address = (name) => name) {
  let html = '';
  /** The lists that are open: the kinds, the outermost first. */
  const open = [];
  const closeTo = (count) => {
    while (open.length > count) html += `</${LISTS[open.pop()]}>`;
  };
  for (const { kind, runs, level = 0, done, name } of linesOf(note)) {
    if (LISTS[kind]) {
      closeTo(level + 1);
      if (open.length === level + 1 && open[level] !== kind) closeTo(level);
      while (open.length <= level) {
        open.push(kind);
        html += kind === 'check' ? '<ul class="checks">' : `<${LISTS[kind]}>`;
      }
      html += `<li${done ? ' class="done"' : ''}>${runsToHtml(runs)}</li>`;
      continue;
    }
    closeTo(0);
    if (kind === 'picture')
      html += `<div><img data-picture="${esc(name)}" src="${esc(address(name))}" alt=""></div>`;
    else {
      const tag = { head: 'h2', subhead: 'h3' }[kind] ?? 'div';
      html += `<${tag}>${runsToHtml(runs)}</${tag}>`;
    }
  }
  closeTo(0);
  return html;
}

/* ---------- The page to lines ---------- */

const isText = (node) => node.nodeType === 3;
const BLOCKS = /^(DIV|P|H[1-6]|LI|UL|OL|BLOCKQUOTE|PRE|SECTION|ARTICLE)$/;

/** Reads the page after somebody wrote on it. The browser may have changed how it is built. */
export function readPage(root) {
  const lines = [];
  let line = null;

  const write = (text, { kind, level, done, marks }) => {
    line ??= { kind, ...(level != null && { level }), ...(done && { done }), runs: [] };
    add(line.runs, text.replaceAll('\u00a0', ' ').replaceAll('\u200b', ''), marks);
  };
  const end = () => {
    if (line) lines.push(line);
    line = null;
  };

  function read(node, about) {
    if (isText(node)) {
      node.data.split('\n').forEach((text, i) => {
        if (i) {
          write('', about);
          end();
        }
        if (text) write(text, about);
      });
      return;
    }
    if (node.nodeName === 'BR') {
      // The browser puts one behind a picture, so that the caret has a place.
      if (!line && node.previousSibling?.dataset?.picture) return;
      write('', about);
      return end();
    }
    const picture = node.nodeName === 'IMG' && node.dataset.picture;
    if (picture) {
      end();
      return void lines.push({ kind: 'picture', name: picture, runs: [] });
    }
    const mark = TAGS[node.nodeName];
    if (mark) return inside(node, { ...about, marks: { ...about.marks, [mark]: true } });
    if (!BLOCKS.test(node.nodeName)) return inside(node, about);
    end();
    const before = lines.length;
    inside(node, blockOf(node, about));
    end();
    if (node.nodeName === 'LI' && lines.length === before) {
      write('', blockOf(node, about));
      end();
    }
  }

  function inside(node, about) {
    for (const child of node.childNodes) read(child, about);
  }

  inside(root, { kind: 'text', marks: {} });
  end();
  return lines;
}

function blockOf(node, about) {
  const { nodeName } = node;
  if (/^H[1-6]$/.test(nodeName))
    return { kind: nodeName < 'H3' ? 'head' : 'subhead', marks: about.marks };
  if (nodeName === 'UL' || nodeName === 'OL') {
    const depth = about.list ? about.list.depth + 1 : 0;
    const isChecks = node.classList.contains('checks');
    const kind = nodeName === 'OL' ? 'number' : isChecks ? 'check' : 'bullet';
    return { kind: 'text', marks: about.marks, list: { kind, depth } };
  }
  if (nodeName === 'LI' && about.list) {
    const { kind, depth } = about.list;
    return {
      ...{ kind, level: Math.min(DEEPEST, depth), marks: about.marks, list: about.list },
      ...(kind === 'check' && { done: node.classList.contains('done') }),
    };
  }
  return about;
}
