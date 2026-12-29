/**
 * One list of the inboxes of all accounts. Every server has pages and numbers of its own, so each letter
 * keeps where it really is in `real`, and gets a number that means it and no other one.
 */
import { ask } from './mail-ask.js';

/** The place of such a list, in the way of the other places. */
export const ALL = { account: '*', box: '*' };
export const isUnified = (place) => place?.account === ALL.account;

const numbers = new Map();
/** Far from what servers use, so nobody takes one for the other. */
const FIRST = 1e12;

/** A row with a number of ours. `real` is { account, box, validity, uid }. */
export function numbered(row) {
  const { account, box, validity, uid } = row.real;
  const key = JSON.stringify([account, box, validity, uid]);
  if (!numbers.has(key)) numbers.set(key, FIRST + numbers.size);
  return { ...row, uid: numbers.get(key) };
}

const byTime = (one, other) => (other.time ?? 0) - (one.time ?? 0);

/** The next page of each source: { [account]: { items, more, validity, count } or { error } }. */
async function askPages(place, sources, wish, cursors) {
  const waits = sources.filter(({ account }) => !cursors || cursors.of[account]?.more);
  const pages = {};
  await Promise.all(
    waits.map(async ({ account, box }) => {
      const { before, validity } = cursors?.of[account] ?? {};
      const about = { account, box, flagged: Boolean(place.flagged), ...wish };
      try {
        const page = await ask('list', { ...about, ...(before && { before, validity }) });
        const rowOf = (one) =>
          numbered({ ...one, real: { account, box, validity: page.validity, uid: one.uid } });
        pages[account] = { ...page, items: page.items.map(rowOf) };
      } catch (error) {
        pages[account] = { error };
      }
    }),
  );
  const broken = Object.values(pages).filter(({ error }) => error);
  if (waits.length && broken.length === waits.length) throw broken[0].error;
  return pages;
}

/** Where the next page of an account begins. `items` are the rows of it that are known. */
function cursorOf(items, { more, validity }) {
  const last = items.at(-1);
  return { more: more && Boolean(last), validity, before: last?.real.uid, oldest: last?.time ?? 0 };
}

/**
 * What can be shown now. A letter that is older than the last one of an account with more pages waits:
 * there may still be letters between them.
 */
function shown(rows, of) {
  const ends = Object.values(of).filter(({ more }) => more);
  const horizon = Math.max(-Infinity, ...ends.map(({ oldest }) => oldest));
  const sorted = [...rows].sort(byTime);
  const items = sorted.filter(({ time }) => (time ?? 0) >= horizon);
  const held = sorted.filter(({ time }) => (time ?? 0) < horizon);
  return { items, cursors: { of, held }, more: ends.length > 0 };
}

const countOf = (pages) => Object.values(pages).reduce((sum, { count = 0 }) => sum + count, 0);

/** The beginning of the list. */
export async function firstOfAll(place, sources, wish) {
  const pages = await askPages(place, sources, wish, null);
  const good = Object.entries(pages).filter(([, { error }]) => !error);
  const of = Object.fromEntries(good.map(([id, page]) => [id, cursorOf(page.items, page)]));
  const list = shown(
    good.flatMap(([, { items }]) => items),
    of,
  );
  return { ...list, count: countOf(pages) };
}

/** What comes after `cursors`. An account that does not answer is asked again with the next page. */
export async function nextOfAll(place, sources, wish, cursors) {
  const pages = await askPages(place, sources, wish, cursors);
  const good = Object.entries(pages).filter(([, { error }]) => !error);
  const of = {
    ...cursors.of,
    ...Object.fromEntries(good.map(([id, page]) => [id, cursorOf(page.items, page)])),
  };
  return shown([...cursors.held, ...good.flatMap(([, { items }]) => items)], of);
}

/** The beginning once more, with the older letters that a list has already. */
export async function freshOfAll(place, sources, wish, { items, cursors }) {
  const list = await firstOfAll(place, sources, wish);
  if (!cursors) return list;
  const news = [...list.items, ...list.cursors.held];
  const isOlder = ({ real }) => {
    const now = list.cursors.of[real.account];
    // Without an answer of its server nothing is known about them, and they stay.
    if (!now) return Boolean(cursors.of[real.account]);
    return now.more && now.validity === real.validity && real.uid < now.before;
  };
  const older = [...items, ...cursors.held].filter(isOlder);
  if (!older.length) return list;
  const of = { ...cursors.of };
  for (const [id, now] of Object.entries(list.cursors.of))
    if (!older.some(({ real }) => real.account === id)) of[id] = now;
  return { ...shown([...news, ...older], of), count: list.count };
}
