/**
 * Compares a language with the texts of the shell:
 *   node scripts/language.mjs ar            how much is there, and texts that are gone
 *   node scripts/language.mjs ar missing    every text without a translation, by file
 * It guesses from the source what is a text for people, so the list also has a few other words.
 */
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parse } from 'espree';

const root = fileURLToPath(new URL('../shell/', import.meta.url));
const options = { ecmaVersion: 'latest', sourceType: 'module' };
/** What people read in a tag, not only between tags. */
const ATTRIBUTES = /\b(?:aria-label|title|placeholder|alt)="([^"]*)"/g;
const LETTERS = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&nbsp;': ' ' };

const plain = (text) =>
  text
    .replace(/&\w+;/g, (sign) => LETTERS[sign] ?? sign)
    .replace(/\s+/g, ' ')
    .trim();

/** A sentence or a name: begins with a capital letter or a hole, and has a word. */
const isText = (text) =>
  /^[A-Z“{‘]|^[\d⌃⌥⌘⇧+−].* [a-z]+ [a-z]+/.test(text) &&
  /[a-z]{2}/.test(text.replace(/\{\}/g, '')) &&
  !/^[A-Z][a-zA-Z]*[A-Z_]\w*$|^[\w{}-]+[/:.=]\S+$|[<>=]|^\W*$|;$|px|--|var\(|^M\d/.test(text) &&
  !/^(Arrow|Key|Digit|Numpad)\w+$/.test(text);

/** How a sentence goes on after a bold word or a key in it: "<b>Bluetooth</b>. Leave that page open." */
const GOES_ON = /<\/?(?:b|i|em|strong|kbd|a|code|u)\b[^<>]*>([^<>]+)/g;
const isRest = (text) =>
  /[a-z]{2}/.test(text.replace(/\{\}/g, '')) &&
  !/[<>=]|;$|px|--|var\(|^[\w{}-]+[/:.=]\S+$/.test(text);

function textsOf(text) {
  const inTags = [...text.matchAll(ATTRIBUTES)].map(([, value]) => value);
  const rests = [...text.matchAll(GOES_ON)].map(([, rest]) => plain(rest)).filter(isRest);
  const whole = [...text.replace(/<[^<>]*>/g, '\n').split('\n'), ...inTags].map(plain);
  return [...whole.filter(isText), ...rests];
}

function* literals(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const each of node) yield* literals(each);
    return;
  }
  if (/^(Import|Export(All|Named).*Source)/.test(node.type)) return;
  if (node.type === 'Literal' && typeof node.value === 'string') yield node.value;
  if (node.type === 'TemplateLiteral')
    yield node.quasis.map(({ value }) => value.cooked).join('{}');
  for (const [key, value] of Object.entries(node))
    if (value && typeof value === 'object' && key !== 'source') yield* literals(value);
}

/** Messages of the system, such as why something did not work. Not its tests and its journal. */
function* messagesOf(source) {
  const code = source
    .replace(/#\[cfg\(test\)\]\s*(?:pub(?:\(\w+\))? )?mod \w+ \{[^]*$/, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/eprintln!\(.*$/gm, '');
  for (const [, text] of code.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
    const message = text.replace(/\{[^{}]*\}/g, '{}');
    const isSentence = /^[A-Z{“]/.test(message) && message.match(/[a-z]{2,}/g)?.length > 2;
    if (isSentence && message.includes(' ') && !/[\\<>=;]|\/usr|--|^\{\}[:/.]/.test(message))
      yield message;
  }
}

/** Every text of the shell and the system, with the file where it is. */
export async function textsOfShell() {
  const found = new Map();
  const system = fileURLToPath(new URL('../system/src/', import.meta.url));
  for (const file of (await readdir(system, { recursive: true })).sort())
    if (file.endsWith('.rs') && !/tests/.test(file))
      for (const message of messagesOf(await readFile(`${system}${file}`, 'utf8')))
        if (!found.has(message)) found.set(message, `system/${file.replaceAll('\\', '/')}`);
  // What the check of the computer says is in a table of its own.
  const table = await readFile(new URL('../system/data/fit.json', import.meta.url), 'utf8');
  const { answers, parts } = JSON.parse(table);
  const said = parts.flatMap(({ name, rules }) => [name, ...rules.map(({ text }) => text)]);
  for (const text of [...Object.values(answers).flat(), ...said])
    if (text && !found.has(text)) found.set(text, 'system/data/fit.json');
  const files = (await readdir(`${root}src`, { recursive: true }))
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.js') && !/^art\/|languages|cities|sample/.test(file))
    .sort();
  const add = (text, file) =>
    textsOf(text).forEach((one) => found.has(one) || found.set(one, file));
  for (const text of textsOf(await readFile(`${root}index.html`, 'utf8'))) add(text, 'index.html');
  for (const file of files)
    for (const text of literals(parse(await readFile(`${root}src/${file}`, 'utf8'), options)))
      add(text, file);
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [id, what] = process.argv.slice(2);
  const texts = await textsOfShell();
  const { words } = await readFile(`${root}languages/${id}.json`, 'utf8').then(JSON.parse, () => ({
    words: {},
  }));
  const bare = (text) => text.replace(/\{\w*\}/g, '{}');
  const known = new Set(Object.keys(words).map(bare));
  const missing = [...texts].filter(([text]) => !known.has(text));
  if (what === 'missing') for (const [text, file] of missing) console.log(`${file}\t${text}`);
  else {
    const gone = Object.keys(words).filter((text) => !texts.has(bare(text)));
    if (gone.length) console.log(`Not found in the shell any more:\n  ${gone.join('\n  ')}`);
    console.log(`${id}: ${texts.size - missing.length} of ${texts.size} texts`);
  }
}
