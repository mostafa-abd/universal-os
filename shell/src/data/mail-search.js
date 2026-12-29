/**
 * What people type to find a letter: words, and parts such as from:mona, has:attachment or
 * after:2026/12/01. Gmail understands all of it by itself, and every other server gets the parts.
 */

const NAMES = { from: 'from', to: 'to', cc: 'to', subject: 'subject' };

/** "2026/12/1" as 2026-12-01, or null. */
function dayOf(text) {
  const [, year, month, day] = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text) ?? [];
  if (!year) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  const fits = date.getUTCMonth() === month - 1 && date.getUTCDate() === Number(day);
  return fits ? date.toISOString().slice(0, 10) : null;
}

const daysAgo = (days, now) => {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12);
  return day.toISOString().slice(0, 10);
};

/** older_than:2m is about 60 days. */
function spanOf(text) {
  const [, count, unit] = /^(\d{1,4})([dmy])$/.exec(text) ?? [];
  return count ? count * { d: 1, m: 30, y: 365 }[unit] : null;
}

function sizeOf(text) {
  const [, count, unit = ''] = /^(\d{1,9})([km]?)b?$/i.exec(text) ?? [];
  return count ? count * { '': 1, k: 1024, m: 1024 * 1024 }[unit.toLowerCase()] : null;
}

/** One part, or false when it is only a word with a colon in it. */
function take(search, name, value, now) {
  const add = (key, text) => (search[key] = [...(search[key] ?? []), text]);
  if (NAMES[name]) return add(NAMES[name], value);
  const set = (key, found) => found != null && ((search[key] = found), true);
  const word = value.toLowerCase();
  switch (name) {
    case 'has':
      return ['attachment', 'file'].includes(word) && set('files', true);
    case 'is':
      if (word === 'unread') return set('unread', true);
      return ['starred', 'flagged'].includes(word) && set('flagged', true);
    case 'after':
    case 'since':
      return set('since', dayOf(value));
    case 'before':
      return set('before', dayOf(value));
    case 'newer_than': {
      const days = spanOf(word);
      return days != null && set('since', daysAgo(days, now));
    }
    case 'older_than': {
      const days = spanOf(word);
      return days != null && set('before', daysAgo(days, now));
    }
    case 'larger':
      return set('larger', sizeOf(value));
    default:
      return false;
  }
}

/** The parts of a search, or null when there are only words, which the server finds anywhere. */
export function searchOf(text, now = new Date()) {
  const search = {};
  const words = [];
  for (const [whole, name, quoted, plain] of text.matchAll(
    /(?:([a-z_]+):)?(?:"([^"]*)"|([^\s"]+))/gi,
  )) {
    const value = (quoted ?? plain).trim();
    if (!value) continue;
    if (!name || !take(search, name.toLowerCase(), value, now)) words.push(name ? whole : value);
  }
  if (!Object.keys(search).length) return null;
  return { ...search, ...(words.length && { text: words }) };
}

const written = (value) => (/[\s"]/.test(value) ? `"${value.replaceAll('"', '')}"` : value);

/** The other way round, from the fields of the panel with the options. */
export function searchText({ from, to, subject, text, since, before, files, unread, flagged }) {
  const day = (value) => value.replaceAll('-', '/');
  return [
    from?.trim() && `from:${written(from.trim())}`,
    to?.trim() && `to:${written(to.trim())}`,
    subject?.trim() && `subject:${written(subject.trim())}`,
    since && `after:${day(since)}`,
    before && `before:${day(before)}`,
    files && 'has:attachment',
    unread && 'is:unread',
    flagged && 'is:starred',
    text?.trim(),
  ]
    .filter(Boolean)
    .join(' ');
}
