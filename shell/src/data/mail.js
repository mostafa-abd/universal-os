/** What Mail works out by itself: names, times, answers and the links in a text. */
import { isPlain, readLook } from './font-look.js';
import { t } from '../core/language.js';
import { dateText, shortDate, timeText } from '../core/region.js';

/** Mailboxes that every account can have, in the order of the sidebar, with their symbols. */
export const roles = {
  inbox: 'inbox',
  starred: 'flag',
  important: 'warn',
  later: 'clock',
  drafts: 'pen',
  sent: 'send',
  archive: 'archive',
  junk: 'close',
  trash: 'trash',
};
const roleNames = {
  junk: 'Junk',
  trash: 'Trash',
  archive: 'Archive',
  inbox: 'Inbox',
  later: 'Snoozed',
};
export const boxName = ({ role, title }) =>
  roleNames[role] ?? (role ? role[0].toUpperCase() + role.slice(1) : title);

/** The well-known mailboxes first, and then the others by their names. */
export function sortBoxes(boxes) {
  const order = Object.keys(roles);
  const place = ({ role }) => (order.includes(role) ? order.indexOf(role) : order.length);
  return [...boxes].sort((a, b) => place(a) - place(b) || a.title.localeCompare(b.title));
}

/**
 * What people have to know about a provider before they add an account. Without `servers` Mail
 * cannot work with it yet, and only the website is left.
 */
export const providers = {
  google: {
    name: 'Google',
    servers: true,
    text: 'Google does not accept your usual password here. Turn on 2-Step Verification, create an app password, and enter that one.',
    limits:
      'Only umails works this way. Google only allows registered apps to access its calendars and contacts, and Universal OS is not registered yet.',
    page: 'https://myaccount.google.com/apppasswords',
  },
  apple: {
    name: 'iCloud',
    servers: true,
    text: 'Apple does not accept your usual password here. Create an app-specific password in your Apple Account, and enter that one.',
    page: 'https://account.apple.com/account/manage',
  },
  yahoo: {
    name: 'Yahoo',
    servers: true,
    text: 'Yahoo does not accept your usual password here. Create an app password in the security settings of your account, and enter that one.',
    page: 'https://login.yahoo.com/account/security',
  },
  aol: {
    name: 'AOL',
    servers: true,
    text: 'AOL does not accept your usual password here. Create an app password in the security settings of your account, and enter that one.',
    page: 'https://login.aol.com/account/security',
  },
  fastmail: {
    name: 'Fastmail',
    servers: true,
    text: 'Fastmail does not accept your usual password here. Create an app password in its settings, and enter that one.',
    page: 'https://app.fastmail.com/settings/security',
  },
  microsoft: {
    name: 'Microsoft',
    text: 'Microsoft only allows registered apps to access its mail, and Universal OS is not registered yet. Until then, your mail opens on its website.',
    limits:
      'Only umails works. Calendars and contacts from Microsoft cannot be used here, because Microsoft does not offer them through the open standards that other providers use.',
    page: 'https://outlook.live.com/mail/',
  },
  proton: {
    name: 'Proton Mail',
    text: 'Proton encrypts mail in a way that only its own apps can read. Your mail opens on its website.',
    page: 'https://mail.proton.me/',
  },
  tuta: {
    name: 'Tuta',
    text: 'Tuta encrypts mail in a way that only its own apps can read. Your mail opens on its website.',
    page: 'https://app.tuta.com/',
  },
  oauth: {
    name: 'This provider',
    text: 'This provider only allows registered apps to access its mail, and Universal OS is not registered yet. Use its website until then.',
  },
};

export const nameOf = (person) => person?.name || person?.address || 'Unknown Sender';

export function initialsOf(name) {
  const words = name.split(/[\s.@_-]+/).filter((word) => /^[\p{L}\p{N}]/u.test(word));
  const first = (word) => [...word][0].toUpperCase();
  return words.length > 1
    ? first(words[0]) + first(words[1])
    : words.length
      ? first(words[0])
      : '?';
}

/** The same person always gets the same color. */
export const hueOf = (text) =>
  [...text.toLowerCase()].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)) % 360, 7);

/** What tells an account from the others: "sam" of sam@example.com, or all of it when two are called so. */
export function shortAddress(address, all) {
  const name = (one) => one.split('@')[0];
  return all.some((one) => one !== address && name(one) === name(address))
    ? address
    : name(address);
}

/** 9:30 AM, Yesterday, Dec 3 or 12/03/2025. A letter without a date shows none. */
export function shortTime(time, now = new Date()) {
  if (time == null) return '';
  const date = new Date(time);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  // A clock that is wrong can send letters from the future.
  if (date >= midnight && date - midnight < 86_400_000) return timeText(date);
  if (date >= yesterday && date < midnight) return 'Yesterday';
  if (date.getFullYear() === now.getFullYear())
    return dateText(date, { month: 'short', day: 'numeric' });
  return shortDate(date);
}

export const longTime = (time) =>
  time == null
    ? 'No date'
    : `${dateText(new Date(time), { dateStyle: 'long' })} at ${timeText(new Date(time))}`;

/* ---------- Writing ---------- */

/** One address as it stands in a field of a new letter. */
export const written = ({ name, address }) =>
  !name
    ? address
    : /^[\p{L}\p{N} '_-]+$/u.test(name)
      ? `${name} <${address}>`
      : `"${name.replace(/["\\]/g, '')}" <${address}>`;

const listOf = (people) =>
  people
    .filter(({ address }) => address)
    .map(written)
    .join(', ');

/**
 * The people in a field: "Mona <mona@example.com>, omar@example.com" as [{ name, address }]. Null when
 * one of them has no whole address.
 */
export function addressList(text) {
  const parts = text.match(/(?:"[^"]*"|[^",;])+/g) ?? [];
  const people = [];
  for (const part of parts.map((one) => one.trim()).filter(Boolean)) {
    const [, name = '', address] = /^(?:(.*?)\s*<([^<>]*)>|.*)$/s.exec(part);
    const own = (address ?? part).trim();
    if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(own)) return null;
    people.push({ name: name.replace(/["\\]/g, '').trim(), address: own });
  }
  return people;
}

const withMark = (mark, subject) =>
  new RegExp(`^${mark}:`, 'i').test(subject) ? subject : `${mark}: ${subject}`;

const quoted = (text) =>
  text
    .split('\n')
    .map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`))
    .join('\n');

const empty = { to: '', cc: '', bcc: '', subject: '', text: '', files: [], references: [] };

export const newDraft = (more = {}) => ({ ...empty, ...more });

/** What stands above the letter that is answered. */
export const openingOfAnswer = (letter) =>
  `\n\n${t(`On ${t(longTime(letter.time))}, ${nameOf(letter.from)} wrote:`)}\n`;

/** An answer to one person, or with `all` to everybody but the user. */
export function answerTo(letter, own, all = false) {
  const same = (address) => address.toLowerCase() === own.toLowerCase();
  // Who answers an own letter writes to the same people once more.
  const mine = same(letter.from.address ?? '');
  const back = letter.replyTo?.length ? letter.replyTo : [letter.from];
  const to = mine ? letter.to : back;
  const seen = new Set([own.toLowerCase(), ...to.map(({ address }) => address.toLowerCase())]);
  const others = [...(mine ? [] : letter.to), ...letter.cc].filter(({ address }) => {
    const key = address.toLowerCase();
    return key && !seen.has(key) && seen.add(key);
  });
  return newDraft({
    to: listOf(to),
    cc: all ? listOf(others) : '',
    subject: withMark('Re', letter.subject),
    text: openingOfAnswer(letter) + quoted(letter.text),
    answers: letter.id,
    references: [...(letter.references ?? []), letter.id].filter(Boolean),
  });
}

/** This becomes a part of the letter, so it is in the language of the person at once. */
const head = (letter) =>
  [
    `${t('From:')} ${written(letter.from)}`,
    `${t('Subject:')} ${letter.subject}`,
    `${t('Date:')} ${t(longTime(letter.time))}`,
    `${t('To:')} ${listOf(letter.to)}`,
  ].join('\n');

/** What stands above a letter that is passed on. */
export const openingOfForward = (letter) =>
  `\n\n${t('Begin forwarded message:')}\n\n${head(letter)}\n\n`;

/** The files of the letter go along. `place` says where the letter is: { box, uid }. */
export const forwardOf = (letter, place) =>
  newDraft({
    subject: withMark('Fwd', letter.subject),
    text: openingOfForward(letter) + letter.text,
    files: letter.files.map(({ part, name, size }) => ({ ...place, part, name, size })),
  });

/** A letter as it stands on paper. */
export const printed = (letter) =>
  `${letter.subject}\n\n${t('From:')} ${written(letter.from)}\n${t('Date:')} ${t(longTime(letter.time))}\n${t('To:')} ${listOf(letter.to)}\n\n\n${letter.text}`;

/** The ids of the pictures that stand in the text of a letter. */
export const picturesIn = ({ html = '', files }) =>
  files.map(({ id }) => id).filter((id) => id && html.includes(`cid:${id}`));

/**
 * Goes on with a letter from Drafts, which is replaced by the next one. `html` is its text with bold
 * words and pictures, and `inside` are the ids of the files that stand in it.
 */
export const openedDraft = (letter, place, { html, inside = [] } = {}) =>
  newDraft({
    to: listOf(letter.to),
    cc: listOf(letter.cc),
    bcc: listOf(letter.bcc ?? []),
    subject: letter.subject,
    text: letter.text,
    answers: letter.references?.at(-1),
    references: letter.references ?? [],
    look: isPlain(letter.look) ? undefined : readLook(letter.look),
    ...(html && { html }),
    files: letter.files
      .filter(({ id }) => !inside.includes(id))
      .map(({ part, name, size }) => ({ ...place, part, name, size })),
    draft: place,
  });

/**
 * Letters that were being written when the desktop stopped, as they come back. The account of one can
 * be gone, and with it its draft and the files that only this account had.
 */
export function lettersAgain(kept, accounts) {
  if (!accounts.length) return [];
  return kept.map(({ account, draft, answered = null, wasSent = false }) => {
    if (accounts.includes(account)) return { account, draft, answered, wasSent };
    const files = draft.files.filter(({ uid }) => !uid);
    return {
      ...{ account: accounts[0], answered: null, wasSent, isMoved: true },
      ...{ draft: { ...draft, draft: null, files }, lost: draft.files.length - files.length },
    };
  });
}

/**
 * The letter that gets the mark of an answered one when `account` sends the answer: { box, uid }.
 * Another account has another letter with this number.
 */
export const markFor = (answered, account) =>
  answered && (answered.account ?? account) === account ? spotOf(answered) : null;

/**
 * Where a letter is: { box, uid, validity }. The validity comes with a list. Without it the number of
 * a letter could mean another one, after the server gave new numbers to all.
 */
export const spotOf = ({ box, uid, validity }) => ({
  ...{ box, uid },
  ...(validity !== undefined && { validity }),
});

const contents = ({ to, cc, bcc, subject, text, html, files, look }) =>
  JSON.stringify([to, cc, bcc, subject, text, html, files, look]);
export const isChanged = (draft, saved) => contents(draft) !== contents(saved);

/**
 * The files of a letter after it was saved. The server got `sent`, and has them as `now`. One that was
 * taken out in the meantime does not come back, and a new one stays.
 */
export function filesAfterSave(files, sent, now) {
  const isKept =
    now.length === sent.length
      ? (_file, at) => files.includes(sent[at])
      : ({ name }) => files.some((file) => sent.includes(file) && file.name === name);
  return [...now.filter(isKept), ...files.filter((file) => !sent.includes(file))];
}

/** A link of the kind mailto:sam@example.com?subject=Hello */
export function draftFromLink(link) {
  const url = new URL(link);
  const get = (name) => url.searchParams.get(name) ?? '';
  const people = [decodeURIComponent(url.pathname), get('to')].filter(Boolean).join(', ');
  return newDraft({ to: people, cc: get('cc'), subject: get('subject'), text: get('body') });
}

/* ---------- Links ---------- */

/** The address behind a link as the browser understands it, or null when Mail does not open it. */
export function goodLink(text) {
  try {
    const url = new URL(text);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** Cuts a text into pieces, of which some have a `link`. */
export function splitLinks(text) {
  const pieces = [];
  let end = 0;
  for (const match of text.matchAll(/\b(?:https?:\/\/|mailto:)[^\s<>"]+/gi)) {
    // The full stop after a link belongs to the sentence, and so does a bracket around it.
    let found = match[0].replace(/[.,;:!?'*]+$/, '');
    if (found.endsWith(')') && !found.includes('(')) found = found.slice(0, -1);
    const link = goodLink(found);
    if (!link) continue;
    if (match.index > end) pieces.push({ text: text.slice(end, match.index) });
    pieces.push({ text: found, link });
    end = match.index + found.length;
  }
  if (end < text.length) pieces.push({ text: text.slice(end) });
  return pieces;
}
