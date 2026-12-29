/** What Mail does by itself with new letters: filters, blocked senders and automatic answers. */

/** Where a filter looks, and how it is said. */
export const ruleFields = {
  from: 'From',
  to: 'To or Cc',
  subject: 'Subject',
  text: 'Beginning of the text',
};
export const ruleWays = {
  has: 'contains',
  hasNot: 'does not contain',
  is: 'is exactly',
};

const people = (list) => (list ?? []).flatMap(({ name, address }) => [address, name]);
const contents = {
  from: ({ from }) => people([from]),
  to: ({ to, cc }) => people([...(to ?? []), ...(cc ?? [])]),
  subject: ({ subject }) => [subject],
  text: ({ preview }) => [preview],
};
const same = (text) => (text ?? '').normalize('NFKC').toLowerCase().trim();

function fits({ field, way, value }, letter) {
  const wanted = same(value);
  const found = contents[field]?.(letter).map(same) ?? [];
  if (!wanted) return false;
  if (way === 'is') return found.includes(wanted);
  const has = found.some((text) => text.includes(wanted));
  return way === 'hasNot' ? !has : has;
}

/** Whether a filter is about this letter. `rule` is { account, any, parts, then }. */
export function ruleFits(rule, letter, account) {
  if (rule.off || (rule.account && rule.account !== account)) return false;
  const parts = rule.parts.filter(({ value }) => value.trim());
  if (!parts.length) return false;
  const test = (part) => fits(part, letter);
  return rule.any ? parts.some(test) : parts.every(test);
}

/** What is done with a letter: { read, flag, label, move }. The first filter that moves it wins. */
export function doneBy(rules, letter, account) {
  const done = {};
  for (const rule of rules.filter((one) => ruleFits(one, letter, account))) {
    const { read, flag, label, move } = rule.then;
    if (read) done.read = true;
    if (flag) done.flag = true;
    if (label) done.label = [...new Set([...(done.label ?? []), label])];
    if (move && !done.move) done.move = move;
  }
  return Object.keys(done).length ? done : null;
}

/** A filter that puts all letters of one address into Junk. */
export const blockRule = (address) => ({
  id: `block:${same(address)}`,
  parts: [{ field: 'from', way: 'is', value: address }],
  then: { move: { to: 'junk' } },
});

/* ---------- Automatic answers ---------- */

const DAY = 86_400_000;
/** Nobody gets the same answer again within this time. */
const PAUSE = 4 * DAY;

/** Whether somebody gets the automatic answer. `away` is { on, since, until, told }. */
export function getsAnswer(away, letter, own, now = Date.now()) {
  if (!away?.on || !away.text?.trim()) return false;
  if (away.since && now < away.since) return false;
  if (away.until && now >= away.until) return false;
  // Letters that came before are answered by nobody any more.
  if (!letter.time || letter.time < Math.max(away.begun ?? 0, away.since ?? 0)) return false;
  const address = same(letter.from?.address);
  if (!address || letter.automatic) return false;
  if (own.map(same).includes(address)) return false;
  if (/^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?)([+@._-]|$)/.test(address))
    return false;
  // Only somebody who wrote to this address, and not to a list with it.
  const direct = people([...(letter.to ?? []), ...(letter.cc ?? [])]).map(same);
  if (!own.some((one) => direct.includes(same(one)))) return false;
  return now - (away.told?.[address] ?? -Infinity) >= PAUSE;
}

/** Who got the answer. What is too old to matter goes. */
export const toldNow = (told, address, now = Date.now()) => ({
  ...Object.fromEntries(Object.entries(told ?? {}).filter(([, time]) => now - time < PAUSE)),
  [same(address)]: now,
});

/* ---------- Signatures ---------- */

const MARK = '\n\n-- \n';
const block = (signature) => (signature?.trim() ? `${MARK}${signature.trim()}` : '');

/** The text of a new letter with the signature: before the letter that is answered, or at the end. */
export function signed(text, signature, old = '') {
  const [before, after] = [block(old), block(signature)];
  if (before && text.includes(before)) return text.replace(before, () => after);
  // An answer begins with two empty lines, and the text of the other person comes after them.
  if (text.startsWith('\n\n')) return `${after}${text}`;
  return `${text}${after}`;
}

/* ---------- Times ---------- */

/** The times that are offered for "later": [{ id, name, time }]. */
export function laterTimes(now = new Date()) {
  const at = (days, hour) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();
  // Saturday, and the first day of work after it.
  const toWeekend = (6 - now.getDay() + 7) % 7 || 7;
  return [
    now.getHours() < 17 && { id: 'today', name: 'This Evening', time: at(0, 18) },
    { id: 'tomorrow', name: 'Tomorrow Morning', time: at(1, 8) },
    toWeekend > 1 && { id: 'weekend', name: 'Saturday Morning', time: at(toWeekend, 8) },
    { id: 'week', name: 'In One Week', time: at(7, 8) },
  ].filter(Boolean);
}
