/**
 * What a search for files says: the words that were typed, and the filters. A query is
 * { text, by, where, in, kind, date, size, tag }, and `specOf` turns it into what the computer
 * looks for. Words such as "kind:pdf", "ext:txt", "tag:red" and "-draft" can be typed too. `tag` is
 * the id of one.
 */
import { families } from './file-families.js';
import { allTags } from './tags.js';

export const emptyQuery = {
  text: '',
  /** "all" also looks into the files, "name" does not. */
  by: 'all',
  /** "here" is the folder `in` with all folders inside it, "home" is all of the user's files. */
  where: 'here',
  in: '',
  kind: '',
  date: '',
  size: '',
  tag: '',
};

/** The start of today, or of a day before it. When clocks change, a day has not 24 hours. */
const midnight = (now, before = 0) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - before).getTime();

export const dateFilters = {
  today: ['Today', (now) => [midnight(now)]],
  yesterday: ['Yesterday', (now) => [midnight(now, 1), midnight(now)]],
  week: ['Last 7 Days', (now) => [midnight(now, 7)]],
  month: ['Last 30 Days', (now) => [midnight(now, 30)]],
  year: ['This Year', (now) => [new Date(now.getFullYear(), 0, 1).getTime()]],
  before: ['Before This Year', (now) => [0, new Date(now.getFullYear(), 0, 1).getTime()]],
};
export const sizeFilters = {
  empty: ['Empty', [0, 1]],
  small: ['Up to 1 MB', [0, 1e6]],
  medium: ['1 MB to 100 MB', [1e6, 1e8]],
  large: ['Over 100 MB', [1e8]],
  huge: ['Over 1 GB', [1e9]],
};

/** What people type after "kind:". */
const kindWords = {
  image: 'picture',
  images: 'picture',
  photo: 'picture',
  photos: 'picture',
  picture: 'picture',
  pictures: 'picture',
  movie: 'video',
  movies: 'video',
  film: 'video',
  music: 'audio',
  song: 'audio',
  songs: 'audio',
  doc: 'document',
  docs: 'document',
  spreadsheet: 'sheet',
  presentation: 'slides',
  code: 'text',
  zip: 'archive',
  program: 'app',
};
function kindFrom(word) {
  const plain = word.toLowerCase();
  if (Object.hasOwn(kindWords, plain)) return kindWords[plain];
  return Object.keys(families).find((id) => id === plain || `${id}s` === plain) ?? null;
}

const units = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12 };
/** ">10mb", "<2 GB" or "1mb-5mb" as [from, to]. */
function sizesFrom(word) {
  const one = (text) => {
    const [, number, unit] = /^([\d.]+)\s*([kmgt]?b?)$/i.exec(text) ?? [];
    if (!number) return null;
    const name = unit.toLowerCase();
    return (
      Number(number) * (units[name.length === 1 && name !== 'b' ? `${name}b` : name || 'b'] ?? 1)
    );
  };
  const range = word.split('-');
  if (range.length === 2 && one(range[0]) !== null && one(range[1]) !== null) return range.map(one);
  const size = one(word.replace(/^[<>]=?/, ''));
  if (size === null) return null;
  if (word[0] === '>') return [size];
  return word[0] === '<' ? [0, size] : [size * 0.9, size * 1.1 + 1];
}

/**
 * Splits what was typed: { words, not, kind, ends, tags, sizes, date }. All words have to be there.
 * "lake OR sea" is one entry with both of them.
 */
export function readText(text) {
  const found = { words: [], not: [], ends: [], tags: [] };
  let isEither = false;
  for (const [whole, minus, key, quoted, plain] of text.matchAll(
    /(-?)(?:([a-z]+):)?(?:"([^"]*)"?|(\S+))/gi,
  )) {
    const word = quoted ?? plain;
    const name = key?.toLowerCase();
    if (name === 'kind' && kindFrom(word)) found.kind = kindFrom(word);
    else if (['ext', 'type'].includes(name)) found.ends.push(word.replace(/^\./, '').toLowerCase());
    else if (name === 'tag') found.tags.push(word);
    else if (name === 'size' && sizesFrom(word)) found.sizes = sizesFrom(word);
    else if (['date', 'modified'].includes(name) && Object.hasOwn(dateFilters, word.toLowerCase()))
      found.date = word.toLowerCase();
    else if (['name', 'contains'].includes(name)) {
      found.words.push(word);
      found.only = name === 'name' ? 'name' : 'content';
    } else {
      if (found.words.length && ['OR', 'AND'].includes(whole)) {
        isEither = whole === 'OR';
        continue;
      }
      const rest = minus ? whole.slice(1) : whole;
      const clean = rest.replace(/^"|"$/g, '');
      if (clean && isEither && !minus) found.words.push([found.words.pop(), clean].flat());
      else if (clean) (minus ? found.not : found.words).push(clean);
    }
    isEither = false;
  }
  return found;
}

/**
 * The tag that somebody means: its name, or the beginning of only one name. One that this computer
 * does not know can still be at a file from another desktop.
 */
export function tagFrom(word) {
  const wanted = fold(word);
  const all = allTags();
  const begins = all.filter(({ name }) => fold(name).startsWith(wanted));
  const found =
    all.find(({ name }) => fold(name) === wanted) ?? (begins.length === 1 ? begins[0] : null);
  return found?.id ?? `=${word}`;
}

/** What the computer gets. Everything in it is plain data that it checks again. */
export function specOf(query, { hidden = false, skip = [], now = new Date() } = {}) {
  const typed = readText(query.text);
  const date = typed.date ?? query.date;
  const [since, until] = date ? dateFilters[date][1](now) : [];
  const [from, to] = typed.sizes ?? (query.size ? sizeFilters[query.size][1] : []);
  return {
    in: query.where === 'here' ? query.in : null,
    words: typed.words,
    not: typed.not,
    ends: typed.ends,
    by: typed.only ?? query.by,
    kind: typed.kind ?? query.kind ?? '',
    tags: [...new Set([...typed.tags.map(tagFrom), query.tag].filter(Boolean))],
    since: since ?? null,
    until: until ?? null,
    from: from ?? null,
    to: to ?? null,
    hidden,
    skip: query.where === 'here' ? [] : skip,
  };
}

/** Whether there is anything to look for. */
export const isBlank = (query) => {
  const { words, not, ends, kind, tags, since, until, from, to } = specOf(query);
  return (
    ![words.length, not.length, ends.length, kind, tags.length].some(Boolean) &&
    [since, until, from, to].every((one) => one === null)
  );
};

/**
 * Letters as a search compares them: without case, accents and Arabic vowel signs, and with the
 * letters that people write in more than one way as one. system/src/search/fold.rs does the same.
 */
export const fold = (text) =>
  text
    .normalize('NFKD')
    .replace(/[\p{M}\u0640]/gu, '')
    .toLowerCase()
    .replace(/[\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064a')
    .replace(/\u0629/g, '\u0647');

/** How well a name fits: 0 is best. What was only found inside a file comes last. */
export function rankOf(name, wanted) {
  if (!wanted.length) return 0;
  const folded = fold(name);
  const words = wanted.map(
    (one) => [one].flat().find((word) => folded.includes(fold(word))) ?? '\n',
  );
  const first = fold(words[0]);
  const base = folded.replace(/\.[^.]*$/, '');
  if (base === fold(words.join(' '))) return 0;
  if (!words.every((word) => folded.includes(fold(word)))) return 4;
  if (folded.startsWith(first)) return 1;
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${first.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')}`,
    'u',
  ).test(folded)
    ? 2
    : 3;
}

/** Whether a sample fits. `about` is { family, text } of it. */
export function fits(item, spec, { family, text = '' }) {
  const name = fold(item.name);
  const inside = spec.by === 'name' ? '' : fold(text);
  const has = (one) =>
    [one].flat().some((word) => {
      const wanted = fold(word);
      return (spec.by !== 'content' && name.includes(wanted)) || inside.includes(wanted);
    });
  const time = Number(item.modified ?? item.created);
  return (
    spec.words.every(has) &&
    !spec.not.some(has) &&
    (!spec.ends.length || spec.ends.some((end) => item.name.toLowerCase().endsWith(`.${end}`))) &&
    (!spec.kind || family === spec.kind) &&
    spec.tags.every((id) => item.tags?.includes(id)) &&
    (spec.since === null || time >= spec.since) &&
    (spec.until === null || time < spec.until) &&
    (spec.from === null || (item.bytes ?? -1) >= spec.from) &&
    (spec.to === null || (item.bytes !== undefined && item.bytes < spec.to))
  );
}
