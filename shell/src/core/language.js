/**
 * Shows the shell in another language. The code stays in English: every text that comes onto the
 * page is looked up before it is painted, and what has no translation stays as it is. In English
 * nothing of this runs.
 */
import { languages } from '../data/languages.js';
import { turnStyles } from './mirror.js';
import { onPrefChange, prefs, setPref } from './prefs.js';
import { call, system } from './system.js';

/** A copy of the file, so the first picture after a start is in the right language already. */
const KEPT = 'uos-language';
/** Names of files, letters and all else that people wrote themselves. */
const NOT_OURS =
  '[translate="no"], [dir="auto"]:not([data-ours]), [contenteditable], textarea, code, pre, style';
const ATTRIBUTES = ['aria-label', 'title', 'placeholder'];
const MOST_KEPT = 2000;
/** No text of the system is longer. What is longer is a letter, a note or a file of the person. */
const LONGEST = 2000;

/* ---------- Finding a translation ---------- */

/** Between two sentences. */
const SENTENCE = /(?<=[a-z)”]\.) (?=[A-Z“])/;
/** Where a way through the files begins, and the folders in it that the system makes itself. */
const WITH_FILES = new Set([
  'Home',
  'Desktop',
  'Documents',
  'Downloads',
  'Pictures',
  'Music',
  'Videos',
]);
const OUR_FOLDERS = new Set([
  ...WITH_FILES,
  'Screenshots',
  'Screen Recordings',
  'Voice Recordings',
  'Camera',
  'Phone',
  'Scans',
]);
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HOLE = /\{t?\}/;
/** A size such as "21 GB", or a whole sentence. Nobody gives such a name to a file or an app. */
const IS_OURS = /^[\d.,]+ [A-Za-z]+$|^\S+ \S+ .*[.?]$/;

/**
 * With one word of its own, such as "{} items" or "Open {}", a text fits too much. Before the word
 * there has to be a number or a short form such as "JPG", or a text of ours where `{t}` stands, and
 * after it no sentence that goes on in English. A word in parentheses says enough by itself.
 */
function guard(text, isKnown) {
  const own = text.replaceAll(/\{t?\}/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  if (own.length > 1 || / \(\p{L}+\)$/u.test(text)) return {};
  const first = text.startsWith('{') ? /^\d|^[^a-zA-Z]*$|^[A-Z\d]{2,5}$/ : /^(?![a-z]+ )/;
  const isOurs = text.startsWith('{t}');
  // "8, 4 and 2 move. 5 clicks" is not a list.
  return {
    fits: (found) =>
      (first.test(found[0]) || (isOurs && isKnown(found[0]))) &&
      !found.some((part) => part.includes('. ')),
  };
}

/**
 * "{}" in a text is a hole, such as a number or a name, and "{t}" one that is translated too. In the
 * translation they are {1}, {2} and so on, when the order is another one. A text that counts can
 * have one translation for each kind of number, named as in Intl.PluralRules.
 */
export function makeDictionary(id, words) {
  const whole = new Map();
  const byFirst = new Map();
  const others = [];
  for (const [text, translation] of Object.entries(words)) {
    if (!HOLE.test(text)) {
      whole.set(text, translation);
      continue;
    }
    // The hole at the end can be a button, and then the sentence stands alone in front of it.
    if (
      /^[^{}]+[.?!:] \{\}$/.test(text) &&
      /^[^{}]+ \{1?\}$/.test(translation) &&
      !words[text.slice(0, -3)]
    )
      whole.set(text.slice(0, -3), translation.replace(/ \{1?\}$/, ''));
    const pattern = {
      shape: new RegExp(`^${text.split(HOLE).map(escaped).join('(.+?)')}$`, 's'),
      turns: [...text.matchAll(/\{(t?)\}/g)].map(([, turn]) => Boolean(turn)),
      translation,
      weight: text.length,
      isRow: text.includes(' · '),
      ...guard(text, (part) => Boolean(look(part))),
    };
    const first = text.match(/^([^\s{]+) /)?.[1];
    if (!first) others.push(pattern);
    else if (byFirst.has(first)) byFirst.get(first).push(pattern);
    else byFirst.set(first, [pattern]);
  }
  // The one with the most words of its own fits best.
  const byWeight = (one, other) => other.weight - one.weight;
  for (const list of [others, ...byFirst.values()]) list.sort(byWeight);
  const plural = new Intl.PluralRules(id);

  function fill({ translation, turns }, found) {
    const parts = found.map((part, at) =>
      turns[at] || IS_OURS.test(part) ? (look(part) ?? part) : part,
    );
    let text = translation;
    if (typeof text === 'object') {
      const number = Number(parts.find((part) => /^[\d.,]+$/.test(part))?.replaceAll(',', ''));
      text = text[plural.select(number || 0)] ?? text.other;
    }
    let next = 0;
    return text.replace(/\{(\d?)\}/g, (_, at) => parts[at ? at - 1 : next++] ?? '');
  }

  const kept = new Map();
  /** In as few parts as possible, and only when each of them is known. */
  function bySentence(text) {
    const all = text.split(SENTENCE);
    for (let at = all.length - 1; at > 0; at -= 1) {
      const first = all.slice(0, at).join(' ');
      // Without its full stop, which could belong to a name.
      const bare = look(first.slice(0, -1));
      const begin = whole.get(first) ?? (bare && `${bare}.`);
      const rest = begin && look(all.slice(at).join(' '));
      if (rest) return `${begin} ${rest}`;
    }
    return null;
  }
  function search(text) {
    if (whole.has(text)) return whole.get(text);
    // A whole text with a full stop behind it, before a pattern takes its end for a name.
    const bare = /[^.]\.$/.test(text) && whole.get(text.slice(0, -1));
    if (typeof bare === 'string') return `${bare}.`;
    let swallowed;
    for (const list of [byFirst.get(text.split(' ', 1)[0]) ?? [], others])
      for (const pattern of list) {
        const found = text.match(pattern.shape);
        if (!found || !(pattern.fits?.(found.slice(1)) ?? true)) continue;
        // "Connected over Wi-Fi · Battery 82%": the name of a network does not go on until the end.
        if (!pattern.isRow && found.slice(1).some((part) => part.includes(' · '))) {
          swallowed ??= [pattern, found.slice(1)];
          continue;
        }
        // "This is a page. Its data is here": what we know as two sentences is not one with a long name.
        const isOpen = (part, at) => SENTENCE.test(part) && !(pattern.turns[at] && look(part));
        const said = found.slice(1).some(isOpen) && bySentence(text);
        if (said) return said;
        return fill(pattern, found.slice(1));
      }
    if (text.endsWith('…')) {
      const found = look(text.slice(0, -1));
      return found && `${found}…`;
    }
    // Reasons come without a full stop, and a page that shows one as a sentence adds it. More than one
    // sentence is only translated as a whole: half of a text in another language helps nobody.
    if (/[^.]\.$/.test(text) && !text.includes(' · ')) {
      const found = look(text.slice(0, -1));
      return found ? `${found}.` : bySentence(text);
    }
    // "Videos › Screen Recordings": the way to a folder. What the person has named stays.
    if (text.includes(' › ') && !text.includes(' · ')) {
      const steps = text.split(' › ');
      const first = look(steps[0]);
      // Below a folder of the person only the folders of the system have a translation.
      const isOurs = (step) => !WITH_FILES.has(steps[0]) || OUR_FOLDERS.has(step);
      const next = steps.slice(1).map((step) => (isOurs(step) && look(step)) || step);
      return first && [first, ...next].join(' › ');
    }
    if (!text.includes(' · ')) return null;
    const parts = text.split(' · ');
    const news = parts.map((part) => look(part) ?? part);
    const isKnown = (part, at) => part !== parts[at] || !/[A-Za-z]/.test(part);
    if (news.every(isKnown)) return news.join(' · ');
    // Or it is a sentence after all, with a name that has such a point.
    if (swallowed && !parts.slice(1).some((_, at) => isKnown(news[at + 1], at + 1)))
      return fill(...swallowed);
    return news.some((part, at) => part !== parts[at]) ? news.join(' · ') : null;
  }
  /** The translation, or null. */
  function look(text) {
    if (text.length > LONGEST || !/[A-Za-z]/.test(text)) return null;
    if (kept.has(text)) return kept.get(text);
    if (kept.size > MOST_KEPT) kept.clear();
    const found = search(text);
    kept.set(text, found);
    return found;
  }
  return look;
}

/* ---------- The page ---------- */

let look = null;
let dir = 'ltr';
/** Everything begins at the right side. */
export const isTurned = () => dir === 'rtl';
/** Where an arrow key leads in a row: 1 to the next one, -1 to the one before, else 0. */
export const along = (key) =>
  key === 'ArrowLeft' || key === 'ArrowRight'
    ? (key === 'ArrowRight') === isTurned()
      ? -1
      : 1
    : 0;

/** For what is not on the page, such as drawings and lists that are searched. */
export const t = (text) => look?.(text) ?? text;

/**
 * "{} Info" with a name in it. On the page the dictionary leaves such a short text alone, because it
 * cannot know whether a person wrote all of it. A number in the place of the name says that we did.
 */
export const around = (text, name) =>
  look ? t(text.replace('{}', '0')).replace('0', () => name) : text.replace('{}', () => name);

/** "One, two, and three", as the language of the system writes it. */
export const joined = (names) =>
  new Intl.ListFormat(look ? prefs.language : 'en').format(names.map(String));

/** The same for words of ours. The dictionary only knows whole texts, so each is turned by itself. */
export const listed = (words) => joined(words.map(t));

/** Words of ours that only stand next to each other: "Mon, Wed". */
export const inRow = (words) => words.map(t).join(isTurned() ? '، ' : ', ');

/** What stood there in English, and what stands there now. */
const texts = new WeakMap();
const attributes = new WeakMap();

/**
 * A name that begins with a number, such as "7-Zip", would read "Zip-7" among Arabic words. The sign
 * before it cannot be seen, and says that the number belongs to the letters behind it.
 */
const NUMBER_FIRST = /(?<![\p{L}\p{N}\p{M}_.,:/\\\u200e-])(?=\d[\d.]*-?[A-Za-z]{2})/gu;
/** "E:", "Notepad++" and "C#" would read ":E", "++Notepad" and "#C" at the end of the same words. */
const SIGN_LAST =
  /(?<![\p{L}\p{N}\p{M}_])(?:[A-Z]:|[A-Za-z][\w.-]*(?:\+{1,2}|#))(?![\p{L}\p{N}\p{M}\\/\u200e+#])/gu;
/** "Virtual Disk · 256 GB": each part stands alone, or the number would go to the Latin name. */
const BETWEEN = /(?<!\u200f) · /g;
/** The same in "Virtual Disk, 256 GB", once the unit is an Arabic word. */
const THEN_NUMBER = /(?<=[A-Za-z)][,،]) (?=\d[\d.,]* \p{Script=Arabic})/gu;
export const steady = (text) =>
  text
    .replace(NUMBER_FIRST, '\u200e')
    .replace(SIGN_LAST, '$&\u200e')
    .replace(BETWEEN, '\u200f · \u200f')
    .replace(THEN_NUMBER, '\u200f ');

function turnText(node) {
  if (texts.get(node)?.now === node.data) return;
  // The finished page carries its own script, millions of letters that nobody reads.
  if (node.parentElement?.matches('script, style')) return;
  const source = node.data;
  const text = source.trim();
  const found = (text && look(text.replace(/\s+/g, ' '))) || text;
  const turned = isTurned() ? steady(found) : found;
  if (turned === text || node.parentElement?.closest(NOT_OURS)) return;
  const now = source.replace(text, () => turned);
  texts.set(node, { source, now });
  node.data = now;
}

function turnAttribute(element, name) {
  const source = element.getAttribute(name);
  if (!source || attributes.get(element)?.[name]?.now === source) return;
  const now = look(source);
  if (!now || element.closest('[translate="no"]')) return;
  attributes.set(element, { ...attributes.get(element), [name]: { source, now } });
  element.setAttribute(name, now);
}

function each(root, onText, onElement) {
  if (root.nodeType === Node.TEXT_NODE) return onText(root);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = root; node; node = walker.nextNode())
    if (node.nodeType === Node.TEXT_NODE) onText(node);
    else onElement(node);
}

const turnAll = (root) =>
  each(root, turnText, (element) => ATTRIBUTES.forEach((name) => turnAttribute(element, name)));

function onChanges(records) {
  for (const { type, target, addedNodes, attributeName } of records)
    if (type === 'childList') addedNodes.forEach(turnAll);
    else if (type === 'attributes') turnAttribute(target, attributeName);
    else turnText(target);
  // These are our own.
  observer.takeRecords();
}
const observer = globalThis.MutationObserver && new MutationObserver(onChanges);

/** Before something new is measured: its words have another length in another language. */
export function turnNow() {
  if (look) onChanges(observer.takeRecords());
}

function turnBack() {
  observer.disconnect();
  each(
    document.documentElement,
    (node) => {
      const text = texts.get(node);
      if (text?.now === node.data) node.data = text.source;
    },
    (element) => {
      for (const [name, { source, now }] of Object.entries(attributes.get(element) ?? {}))
        if (element.getAttribute(name) === now) element.setAttribute(name, source);
    },
  );
}

function use(id, words) {
  if (look) turnBack();
  look = words && makeDictionary(id, words);
  const root = document.documentElement;
  const next = (words && languages[id].dir) || 'ltr';
  if (next !== dir) turnStyles();
  dir = root.dir = next;
  root.lang = words ? id : 'en';
  if (!look) return;
  turnAll(root);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ATTRIBUTES,
  });
}

/* ---------- Choosing one ---------- */

/** The system turns the frames of real apps around too. For English it has no file. */
const read = (id) =>
  system
    ? call('region.language', id)
    : id === 'en'
      ? null
      : fetch(`languages/${id}.json`).then((answer) => answer.json());

function kept() {
  try {
    return JSON.parse(localStorage.getItem(KEPT));
  } catch {
    return null;
  }
}

function keep(copy) {
  try {
    if (copy) localStorage.setItem(KEPT, copy);
    else localStorage.removeItem(KEPT);
  } catch {
    // Without a copy the first moment after a start is in English.
  }
}

/** Says whether something has changed. */
async function load() {
  const id = prefs.language;
  const file = await read(id);
  // Somebody was faster, and chose another one.
  if (prefs.language !== id) return false;
  const now = file && JSON.stringify({ id, words: file.words });
  if (now === localStorage.getItem(KEPT)) return false;
  keep(now);
  use(id, file?.words);
  return true;
}

/** What waits for the words of the language, and how much has to end before. */
const waiting = [];
let holds = 0;
/** After this time it is better said in English than not at all. */
const LONGEST_HOLD = 10_000;

/**
 * Runs something that is translated once and never again, such as a message. At the first start the
 * chosen language is known a moment after the page, and its words come after that.
 */
export function onceTranslated(run) {
  if (holds) waiting.push(run);
  else run();
}

/** Lets such things wait for the end of `work`, which finds out the language or reads its words. */
export async function holdUntil(work) {
  holds += 1;
  let timer;
  await Promise.race([
    Promise.resolve(work).catch(() => {}),
    new Promise((resolve) => (timer = setTimeout(resolve, LONGEST_HOLD))),
  ]);
  clearTimeout(timer);
  holds -= 1;
  if (!holds) for (const run of waiting.splice(0)) run();
}

/** Runs before anything is drawn. `redraw` is called later, when the language has changed. */
export function initLanguage(redraw, onProblem) {
  const follow = () =>
    load().then(
      (isNew) => isNew && redraw(),
      (error) => {
        // English again would only ask the same once more, without an end.
        if (look || prefs.language === 'en') return;
        setPref('language', 'en');
        onProblem(error);
      },
    );
  const { id, words } = kept() ?? {};
  if (id && id === prefs.language) use(id, words);
  // An update of the system can bring a better file, and the start of the computer learns the language.
  if (system || id || prefs.language !== 'en') {
    const work = follow();
    if (!look && prefs.language !== 'en') holdUntil(work);
  }
  onPrefChange((key) => key === 'language' && holdUntil(follow()));
}
