/**
 * Playlists of Music, with no DOM. A list by hand is { id, name, songs }, with songs as
 * { path, name, artist, seconds, size }: the path says where the file is, and the rest finds it again
 * after it was moved. A smart list has rules instead: { id, name, rules, every, sort, most }.
 *
 * `marks` say what the person did with a song: path → { heart, count, last } and the same facts.
 */
import { byName, sorted } from './tracks.js';
import { fold } from './searches.js';

const DAY = 86_400_000;
const nextId = (lists) => Math.max(0, ...lists.map(({ id }) => id)) + 1;
const nameFor = (name) => name.replace(/\s+/g, ' ').trim().slice(0, 80);

export const entryOf = ({ path, name, artist, seconds, size }) => ({
  path,
  name,
  artist,
  seconds: Math.round(seconds ?? 0),
  size: size ?? 0,
});

/* ---------- Lists by hand ---------- */

export const withList = (lists, name, more = {}) => [
  ...lists,
  { id: nextId(lists), name: nameFor(name), ...(more.rules ? {} : { songs: [] }), ...more },
];
export const change = (lists, id, how) =>
  lists.map((list) => (list.id === Number(id) ? { ...list, ...how(list) } : list));
export const renamed = (lists, id, name) => change(lists, id, () => ({ name: nameFor(name) }));
export const without = (lists, id) => lists.filter((list) => list.id !== Number(id));
export const isSmart = (list) => Array.isArray(list?.rules);

/** The same song can be in a list twice when somebody wants that. `at` is the place, or the end. */
export const withSongs = (lists, id, songs, at = Infinity) =>
  change(lists, id, (list) =>
    isSmart(list) ? {} : { songs: list.songs.toSpliced(at, 0, ...songs.map(entryOf)) },
  );
export const withoutRows = (lists, id, rows) =>
  change(lists, id, (list) =>
    isSmart(list) ? {} : { songs: list.songs.filter((_, at) => !rows.includes(at)) },
  );

/** Moves the rows with these numbers in front of the row `to`, as it was numbered before. */
export function moveRows(list, rows, to) {
  const moved = rows.toSorted((a, b) => a - b).map((at) => list[at]);
  const isMoved = new Set(rows);
  const rest = (from, end) => list.slice(from, end).filter((_, at) => !isMoved.has(at + from));
  return [...rest(0, to), ...moved, ...rest(to)];
}

/* ---------- Songs that moved ---------- */

const fileName = (path) => path.split('/').at(-1);

/**
 * Returns a search for one entry among these songs: by its path, else the same file in another
 * folder, else a file with another name that says the same about itself. Null when none is sure.
 */
export function finder(songs) {
  const paths = new Map(songs.map((song) => [song.path, song]));
  const files = new Map(songs.map((song) => [`${fileName(song.path)}/${song.size}`, song]));
  const titles = Map.groupBy(songs, ({ name, artist }) => `${fold(name)}/${fold(artist)}`);
  return (entry) => {
    const same = paths.get(entry.path) ?? files.get(`${fileName(entry.path)}/${entry.size}`);
    if (same || !entry.seconds) return same ?? null;
    const near = (titles.get(`${fold(entry.name)}/${fold(entry.artist ?? '')}`) ?? []).filter(
      ({ seconds }) => Math.abs(seconds - entry.seconds) <= 2,
    );
    return near.length === 1 ? near[0] : null;
  };
}

/** Only the Music folder is known as a whole. What lies elsewhere may just be on another disk. */
const isMissing = (path, paths, root) => path.startsWith(`${root}/`) && !paths.has(path);

/** Lists whose songs have their new places, or the same `lists` when nothing moved. */
export function followSongs(lists, songs, root = 'Music') {
  if (!songs.length) return lists;
  const paths = new Set(songs.map(({ path }) => path));
  let find = null;
  let isChanged = false;
  const next = lists.map((list) => {
    if (isSmart(list) || !list.songs.some(({ path }) => isMissing(path, paths, root))) return list;
    find ??= finder(songs);
    return {
      ...list,
      songs: list.songs.map((entry) => {
        const found = isMissing(entry.path, paths, root) && find(entry);
        if (!found) return entry;
        isChanged = true;
        return entryOf(found);
      }),
    };
  });
  return isChanged ? next : lists;
}

export function followMarks(marks, songs, root = 'Music') {
  if (!songs.length) return marks;
  const paths = new Set(songs.map(({ path }) => path));
  const lost = Object.entries(marks).filter(([path]) => isMissing(path, paths, root));
  if (!lost.length) return marks;
  const find = finder(songs);
  const next = { ...marks };
  let isChanged = false;
  for (const [path, mark] of lost) {
    const found = find({ path, ...mark });
    if (!found) continue;
    const other = next[found.path] ?? {};
    delete next[path];
    next[found.path] = {
      ...mark,
      heart: Boolean(mark.heart || other.heart),
      count: (mark.count ?? 0) + (other.count ?? 0),
      last: Math.max(mark.last ?? 0, other.last ?? 0),
      size: found.size,
    };
    isChanged = true;
  }
  return isChanged ? next : marks;
}

/** Paths after a file or a folder with files got another name or place, where that is known. */
export const pathAfter = (path, from, to) => {
  if (path === from) return to;
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
};
export function movedSongs(lists, from, to) {
  const isIn = ({ path }) => pathAfter(path, from, to) !== path;
  if (!lists.some((list) => list.songs?.some(isIn))) return lists;
  const next = (song) => ({ ...song, path: pathAfter(song.path, from, to) });
  return lists.map((list) =>
    list.songs?.some(isIn) ? { ...list, songs: list.songs.map(next) } : list,
  );
}
export const movedMarks = (marks, from, to) =>
  Object.keys(marks).some((path) => pathAfter(path, from, to) !== path)
    ? Object.fromEntries(
        Object.entries(marks).map(([path, about]) => [pathAfter(path, from, to), about]),
      )
    : marks;

/* ---------- Marks ---------- */

const mark = (marks, song, how) => {
  const { path, ...facts } = entryOf(song);
  const next = { ...marks[path], ...facts, ...how(marks[path] ?? {}) };
  const all = { ...marks };
  // A song without a heart that was never played needs no room.
  if (next.heart || next.count) all[path] = next;
  else delete all[path];
  return all;
};
export const withHeart = (marks, songs, heart) =>
  songs.reduce((all, song) => mark(all, song, () => ({ heart })), marks);
export const withPlay = (marks, song, now = Date.now()) =>
  mark(marks, song, ({ count = 0 }) => ({ count: count + 1, last: now }));

/** Whether so much of a song was heard that it counts: half of it, or four minutes. */
export const isHeard = (reached, seconds) =>
  seconds > 0 && reached >= Math.min(seconds / 2, 240) && reached > 5;

/* ---------- Smart lists ---------- */

/** What a rule can ask about: its name, the ways to compare, and what is typed. */
export const fields = {
  artist: { name: 'Artist', kind: 'text' },
  genre: { name: 'Genre', kind: 'text' },
  album: { name: 'Album', kind: 'text' },
  name: { name: 'Name', kind: 'text' },
  year: { name: 'Year', kind: 'year' },
  added: { name: 'Added', kind: 'days' },
  count: { name: 'Times played', kind: 'count' },
  last: { name: 'Last played', kind: 'days' },
  heart: { name: 'Favorite', kind: 'yes' },
  length: { name: 'Length', kind: 'minutes' },
};
export const ways = {
  text: { has: 'contains', is: 'is', not: 'does not contain' },
  year: { is: 'is', from: 'is or is after', until: 'is or is before' },
  days: { within: 'in the last days', before: 'not in the last days' },
  count: { least: 'at least', most: 'at most', never: 'never' },
  yes: { yes: 'yes', no: 'no' },
  minutes: { over: 'more minutes than', under: 'fewer minutes than' },
};
export const wantsValue = ({ field, how }) =>
  fields[field].kind !== 'yes' && !(field === 'count' && how === 'never');

export const orders = {
  name: 'Name',
  artist: 'Artist',
  added: 'Added last',
  count: 'Played most',
  last: 'Played last',
  year: 'Newest year',
};

const texts = {
  artist: ({ artist, by }) => [artist, by],
  genre: ({ genres }) => genres,
  album: ({ album }) => [album],
  name: ({ name }) => [name],
};

export function fits(song, about = {}, { field, how, value }, now = Date.now()) {
  const number = Number(value) || 0;
  const inDays = (time) => time > now - number * DAY === (how === 'within');
  switch (fields[field]?.kind) {
    case 'text': {
      const wanted = fold(String(value ?? '')).trim();
      if (!wanted) return true;
      const all = texts[field](song).filter(Boolean).map(fold);
      if (how === 'is') return all.includes(wanted);
      return all.some((text) => text.includes(wanted)) === (how !== 'not');
    }
    case 'year':
      if (!song.year) return false;
      if (how === 'is') return song.year === number;
      return how === 'from' ? song.year >= number : song.year <= number;
    case 'days':
      return inDays(field === 'added' ? song.added : (about.last ?? 0));
    case 'count': {
      const count = about.count ?? 0;
      if (how === 'never') return !count;
      return how === 'least' ? count >= number : count <= number;
    }
    case 'yes':
      return Boolean(about.heart) === (how !== 'no');
    case 'minutes':
      if (!song.seconds) return false;
      return how === 'over' ? song.seconds > number * 60 : song.seconds < number * 60;
    default:
      return true;
  }
}

/** The songs of a smart list as they are now. */
export function smartSongs({ rules, every = true, sort = 'name', most = 0 }, songs, marks, now) {
  const check = every ? 'every' : 'some';
  const found = rules.length
    ? songs.filter((song) => rules[check]((rule) => fits(song, marks[song.path], rule, now)))
    : [];
  const of = (key) => (song) => marks[song.path]?.[key] ?? 0;
  const by = { count: of('count'), last: of('last'), year: ({ year }) => year }[sort];
  const list = by
    ? found.toSorted((a, b) => by(b) - by(a) || byName(a.name, b.name))
    : sorted(found, sort);
  return most > 0 ? list.slice(0, most) : list;
}

/** Rules that came from a form or an old file, without what makes no sense. */
export function goodRules(rules) {
  return rules
    .filter(({ field }) => Object.hasOwn(fields, field))
    .map(({ field, how, value }) => {
      const known = ways[fields[field].kind];
      return {
        field,
        how: Object.hasOwn(known, how) ? how : Object.keys(known)[0],
        value: fields[field].kind === 'text' ? String(value ?? '').trim() : Number(value) || 0,
      };
    })
    .filter((rule) => !wantsValue(rule) || rule.value !== '');
}

/* ---------- Files with lists ---------- */

/** { name, songs: [{ route, name, artist, seconds }], left } from the text of an .m3u or .m3u8 file. */
export function readList(text) {
  const result = { name: '', songs: [], left: 0 };
  let about = {};
  for (const row of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = row.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const [, seconds, title] = line.match(/^#EXTINF:\s*(-?[\d.]+)[^,]*,(.*)$/) ?? [];
      if (title !== undefined) {
        const [, artist, name] = title.match(/^(.+?)\s+[-–]\s+(.+)$/) ?? [];
        about = {
          name: (name ?? title).trim(),
          artist: artist?.trim() ?? '',
          seconds: Math.max(0, Math.round(Number(seconds)) || 0),
        };
      }
      const [, called] = line.match(/^#PLAYLIST:(.*)$/) ?? [];
      if (called) result.name = nameFor(called);
      continue;
    }
    // Radio stations and other addresses are no songs of this computer.
    if (/^(?!file:)[a-z][a-z0-9+.-]+:\/\//i.test(line)) result.left += 1;
    else result.songs.push({ route: line, name: '', artist: '', seconds: 0, ...about });
    about = {};
  }
  return result;
}

const oneLine = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ');

/** The text of an .m3u8 file. Other players on other computers read it too. */
export const writeList = (name, songs) =>
  [
    '#EXTM3U',
    `#PLAYLIST:${oneLine(name)}`,
    ...songs.flatMap(({ route, name: title, artist, seconds }) => [
      `#EXTINF:${Math.round(seconds) || -1},${oneLine(artist ? `${artist} - ${title}` : title)}`,
      // A name that begins with # would be a comment.
      route.startsWith('#') ? `./${route}` : route,
    ]),
    '',
  ].join('\n');
