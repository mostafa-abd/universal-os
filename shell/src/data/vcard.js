/**
 * People as vCards, the files that every other address book reads. Plain data, with no DOM.
 *
 * A person is { id, first, last, middle, before, after, nick, company, job, phones, mails, places,
 * links, birthday, note, photo, groups, extra }. Phones, mails and links are { kind, value },
 * places are { kind, street, city, region, code, country }. `birthday` is "1990-05-17", or
 * "--05-17" without the year. `extra` are lines that Contacts does not show. They are kept and
 * written again, so nothing of another address book is lost here.
 */
const MOST = 20_000;
/** The mark of a favourite, as Google writes it. */
export const STAR = 'starred';

export const emptyPerson = (more = {}) => ({
  id: '',
  first: '',
  last: '',
  middle: '',
  before: '',
  after: '',
  nick: '',
  company: '',
  job: '',
  phones: [],
  mails: [],
  places: [],
  links: [],
  birthday: '',
  note: '',
  photo: '',
  groups: [],
  extra: [],
  ...more,
});

/** What a person is called in the list. */
export const nameOfPerson = (person) =>
  [person.before, person.first, person.middle, person.last, person.after]
    .filter(Boolean)
    .join(' ') ||
  person.company ||
  person.nick ||
  person.mails[0]?.value ||
  person.phones[0]?.value ||
  'No Name';

/** Whether a card says nothing about anybody. One with only a note or an address is not empty. */
export const isBlank = (person) =>
  nameOfPerson(person) === 'No Name' &&
  !['job', 'birthday', 'note', 'photo'].some((key) => person[key]) &&
  !person.places.length &&
  !person.links.length;

/* ---------- Reading ---------- */

/** Long lines are folded. In version 2.1 a line with "=" at its end goes on too. */
function linesOf(text) {
  const lines = [];
  let isQuoted = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (isQuoted) lines[lines.length - 1] = lines.at(-1).slice(0, -1) + line;
    else if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1);
    else lines.push(line);
    isQuoted = /^[^:]*QUOTED-PRINTABLE/i.test(lines.at(-1)) && lines.at(-1).endsWith('=');
  }
  return lines;
}

function unquote(text, charset) {
  const bytes = [];
  for (let at = 0; at < text.length; at++) {
    const code = /^=[0-9a-f]{2}/i.test(text.slice(at, at + 3));
    if (code) {
      bytes.push(Number.parseInt(text.slice(at + 1, at + 3), 16));
      at += 2;
    } else bytes.push(...new TextEncoder().encode(text[at]));
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
}

const plain = (text) =>
  text.replace(/\\([\\;,:nN])/g, (_, sign) => (/n/i.test(sign) ? '\n' : sign)).trim();
const escaped = (text) =>
  String(text)
    .replace(/[\\;,]/g, '\\$&')
    .replace(/\r?\n/g, '\\n');
/** Cuts at the signs that are not escaped. */
const partsOf = (text, sign = ';') =>
  (text.match(sign === ';' ? /(?:\\.|[^\\;])*(?:;|$)/gs : /(?:\\.|[^\\,])*(?:,|$)/gs) ?? [])
    .map((part) => (part.endsWith(sign) ? part.slice(0, -1) : part))
    .slice(0, sign === ';' ? 12 : 50);

/** One line: { group, key, types, params, value }. */
function readLine(line) {
  // A colon can stand in quotes in front of the value.
  const [, head, value] = /^((?:"[^"]*"|[^":])*):(.*)$/s.exec(line) ?? [];
  if (!head) return null;
  const [name, ...rest] = head.match(/(?:"[^"]*"|[^";])+/g) ?? [];
  if (!name) return null;
  const [, group = '', key] = /^(?:([^.]+)\.)?(.+)$/.exec(name);
  const params = {};
  const types = [];
  for (const part of rest) {
    const [word, text] = /^([^=]+)=(.*)$/s.exec(part)?.slice(1) ?? ['TYPE', part];
    const clean = text.replace(/^"|"$/g, '');
    if (word.toUpperCase() === 'TYPE') types.push(...clean.toUpperCase().split(','));
    else params[word.toUpperCase()] = clean;
  }
  const isQuoted =
    /^QUOTED-PRINTABLE$/i.test(params.ENCODING ?? '') || types.includes('QUOTED-PRINTABLE');
  return {
    group: group.toLowerCase(),
    key: key.toUpperCase(),
    types,
    params,
    value: isQuoted ? unquote(value, params.CHARSET) : value,
    isQuoted,
  };
}

const phoneKinds = [
  ['mobile', ['CELL', 'IPHONE', 'MOBILE']],
  ['work', ['WORK']],
  ['home', ['HOME']],
  ['main', ['MAIN']],
];
const kindOf = (types, kinds) =>
  kinds.find(([, words]) => words.some((word) => types.includes(word)))?.[0] ?? 'other';
const homeKinds = phoneKinds.slice(1, 3);

/** "19900517", "1990-05-17T00:00:00Z" and "--0517". Apple writes 1604 when there is no year. */
export function readBirthday(value) {
  const [, year, month, day] = /^(\d{4}|--)-?(\d\d)-?(\d\d)/.exec(value.trim()) ?? [];
  if (!month || Number(month) > 12 || !Number(month) || Number(day) > 31 || !Number(day)) return '';
  return year === '--' || year === '1604' ? `--${month}-${day}` : `${year}-${month}-${day}`;
}

function readPhoto({ value, types, params }) {
  if (/^data:image\/[a-z+.-]+;base64,/i.test(value)) return value;
  if (/^[a-z]+:/i.test(value) || !/^(B|BASE64)$/i.test(params.ENCODING ?? '')) {
    if (!types.includes('BASE64')) return '';
  }
  const kind = ['PNG', 'GIF', 'WEBP'].find((one) => types.includes(one)) ?? 'JPEG';
  const data = value.replace(/\s/g, '');
  return /^[A-Za-z0-9+/=]+$/.test(data) ? `data:image/${kind.toLowerCase()};base64,${data}` : '';
}

function personOf(lines) {
  const person = emptyPerson();
  /** Names for a group of lines, such as "item1.X-ABLabel:Boat". */
  const labels = new Map();
  const labelled = [];
  let shown = '';
  const add = (list, group, entry) => {
    list.push(entry);
    if (group) labelled.push([group, entry]);
  };
  for (const line of lines) {
    const read = readLine(line);
    if (!read) continue;
    const { group, key, types, value } = read;
    if (key === 'N') {
      const names = partsOf(value).map(plain);
      [person.last, person.first, person.middle, person.before, person.after] = Array.from(
        { length: 5 },
        (_, at) => names[at] ?? '',
      );
    } else if (key === 'FN') shown = plain(value);
    else if (key === 'NICKNAME') person.nick = plain(value);
    else if (key === 'ORG') person.company = partsOf(value).map(plain).filter(Boolean).join(', ');
    else if (key === 'TITLE') person.job = plain(value);
    else if (key === 'TEL') {
      const number = plain(value).replace(/^tel:/i, '');
      if (number) add(person.phones, group, { kind: kindOf(types, phoneKinds), value: number });
    } else if (key === 'EMAIL') {
      const address = plain(value).replace(/^mailto:/i, '');
      if (address) add(person.mails, group, { kind: kindOf(types, homeKinds), value: address });
    } else if (key === 'ADR') {
      const [box, more, street, city, region, code, country] = partsOf(value).map(plain);
      const all = [street, more, box].filter(Boolean).join('\n');
      const place = { street: all, city, region, code, country };
      const full = Object.fromEntries(
        Object.entries(place).map(([name, part]) => [name, part ?? '']),
      );
      if (Object.values(full).some(Boolean))
        add(person.places, group, { kind: kindOf(types, homeKinds), ...full });
    } else if (key === 'URL') {
      if (plain(value)) add(person.links, group, { kind: 'website', value: plain(value) });
    } else if (key === 'BDAY') {
      person.birthday = readBirthday(value);
      if (!person.birthday && value.trim()) person.extra.push(line);
    } else if (key === 'NOTE') person.note = [person.note, plain(value)].filter(Boolean).join('\n');
    else if (key === 'CATEGORIES')
      person.groups.push(...partsOf(value, ',').map(plain).filter(Boolean));
    else if (key === 'UID') person.id = plain(value);
    else if (key === 'X-ABLABEL' && group)
      labels.set(group, plain(value).replace(/^_\$!<(.*)>!\$_$/, '$1'));
    else if (key === 'PHOTO') {
      const photo = readPhoto(read);
      if (photo) person.photo = photo;
      else person.extra.push(line);
    } else if (!['VERSION', 'PRODID', 'REV', 'BEGIN', 'END'].includes(key))
      person.extra.push(read.isQuoted ? `${key}:${escaped(value)}` : line);
  }
  for (const [group, entry] of labelled)
    if (labels.has(group)) entry.kind = labels.get(group).toLowerCase().slice(0, 40);
  // Labels of lines that are shown are written anew. The others belong to lines in `extra`.
  for (const [group, label] of labels)
    if (!labelled.some(([one]) => one === group))
      person.extra.push(`${group}.X-ABLabel:${escaped(label)}`);
  // Every card has to say a name. For who has none it is the company, a number or an address.
  if (!person.first && !person.last && shown && shown !== nameOfPerson(person)) {
    const at = shown.lastIndexOf(' ');
    [person.first, person.last] = at < 0 ? [shown, ''] : [shown.slice(0, at), shown.slice(at + 1)];
  }
  person.groups = [...new Set(person.groups)];
  return person;
}

/** All people of a file, of the versions 2.1, 3.0 and 4.0. */
export function readCards(text) {
  const people = [];
  let lines = null;
  let depth = 0;
  for (const line of linesOf(text)) {
    if (/^BEGIN:VCARD\s*$/i.test(line)) {
      // A card inside of a card, such as an assistant, is left out.
      if (lines) depth++;
      else lines = [];
    } else if (/^END:VCARD\s*$/i.test(line)) {
      if (depth) depth--;
      else if (lines) {
        const person = personOf(lines);
        lines = null;
        if (!isBlank(person) && people.length < MOST) people.push(person);
      }
    } else if (lines && !depth && line.trim()) lines.push(line);
  }
  return people;
}

/* ---------- Writing ---------- */

/** A line has at most 75 bytes. A letter is never cut in two. */
export function fold(line) {
  const encoder = new TextEncoder();
  if (line.length < 26 || encoder.encode(line).length <= 75) return line;
  const parts = [];
  let [part, size] = ['', 0];
  for (const letter of line) {
    const bytes = letter < '\u0080' ? 1 : encoder.encode(letter).length;
    if (size + bytes > 74) {
      parts.push(part);
      [part, size] = ['', 0];
    }
    part += letter;
    size += bytes;
  }
  return [...parts, part].join('\r\n ');
}

const typeWords = { mobile: 'CELL', work: 'WORK', home: 'HOME', main: 'MAIN' };

/** Version 3.0, which Google, Apple, Microsoft and phones all read. */
export function writeCard(person) {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', 'PRODID:-//Universal OS//Contacts//EN'];
  const taken = person.extra.map((line) => Number(/^item(\d+)\./i.exec(line)?.[1] ?? 0));
  let item = Math.max(0, ...taken);
  /** Kinds that every program knows are a type. Others are a name for a group of lines. */
  const put = (key, kind, value) => {
    const type = typeWords[kind];
    if (type && !(key !== 'TEL' && (kind === 'mobile' || kind === 'main')))
      return lines.push(`${key};TYPE=${type}:${value}`);
    if (!kind || kind === 'other' || (key === 'URL' && kind === 'website'))
      return lines.push(`${key}:${value}`);
    item += 1;
    lines.push(`item${item}.${key}:${value}`, `item${item}.X-ABLabel:${escaped(kind)}`);
  };
  const name = [person.last, person.first, person.middle, person.before, person.after];
  lines.push(`N:${name.map(escaped).join(';')}`, `FN:${escaped(nameOfPerson(person))}`);
  const simple = { NICKNAME: person.nick, ORG: person.company, TITLE: person.job };
  for (const [key, value] of Object.entries(simple))
    if (value) lines.push(`${key}:${escaped(value)}`);
  for (const { kind, value } of person.phones) put('TEL', kind, escaped(value));
  for (const { kind, value } of person.mails) put('EMAIL', kind, escaped(value));
  for (const { kind, street, city, region, code, country } of person.places)
    put('ADR', kind, ['', '', street, city, region, code, country].map(escaped).join(';'));
  for (const { kind, value } of person.links) put('URL', kind, escaped(value));
  if (person.birthday)
    // Version 3.0 knows no birthday without a year, and this is how Apple writes one.
    lines.push(
      person.birthday.startsWith('--')
        ? `BDAY;X-APPLE-OMIT-YEAR=1604:1604-${person.birthday.slice(2)}`
        : `BDAY:${person.birthday}`,
    );
  if (person.note) lines.push(`NOTE:${escaped(person.note)}`);
  if (person.groups.length) lines.push(`CATEGORIES:${person.groups.map(escaped).join(',')}`);
  const [, kind, data] = /^data:image\/([a-z]+);base64,(.+)$/i.exec(person.photo) ?? [];
  if (data) lines.push(`PHOTO;ENCODING=b;TYPE=${kind.toUpperCase()}:${data}`);
  if (person.id) lines.push(`UID:${escaped(person.id)}`);
  lines.push(...person.extra, 'END:VCARD');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

export const writeCards = (people) => people.map(writeCard).join('');

/** The entries of a person that stand on a line of their own. */
const ENTRIES = ['phones', 'mails', 'places', 'links'];
/** Which part of a person a line is about. */
const FIELDS = {
  ...{ N: 'name', FN: 'name', NICKNAME: 'nick', ORG: 'company', TITLE: 'job', BDAY: 'birthday' },
  ...{ NOTE: 'note', CATEGORIES: 'groups', PHOTO: 'photo' },
};
const NAMES = ['first', 'last', 'middle', 'before', 'after'];
const isSame = (one, two) => JSON.stringify(one) === JSON.stringify(two);

/**
 * The card of a server after a change here. Every line about something that was not changed stays as
 * it is, with all that this program does not know about it.
 */
export function updateCard(text, person) {
  const lines = linesOf(text).filter((line) => line.trim());
  const inside = lines.slice(1, -1);
  const old = personOf(inside);
  const groupOf = (line) => /^([^.:;]+)\./.exec(line)?.[1].toLowerCase() ?? '';
  const isLabel = (line) => /^[^.:;]+\.X-ABLabel[:;]/i.test(line);
  const left = Object.fromEntries(ENTRIES.map((key) => [key, [...person[key]]]));
  const stays = {
    name:
      NAMES.every((key) => old[key] === person[key]) && nameOfPerson(old) === nameOfPerson(person),
    groups: isSame(old.groups, person.groups),
  };
  for (const key of ['nick', 'company', 'job', 'birthday', 'note', 'photo'])
    stays[key] = old[key] === person[key];
  const gone = new Set();
  const kept = inside.filter((line) => {
    const key = readLine(line)?.key;
    if (isLabel(line)) return true;
    if (key === 'PRODID' || key === 'REV') return false;
    if (FIELDS[key]) return stays[FIELDS[key]];
    const label =
      groupOf(line) && inside.filter((one) => isLabel(one) && groupOf(one) === groupOf(line));
    const single = personOf([line, ...(label || [])]);
    const kind = ENTRIES.find((one) => single[one].length);
    if (!kind) return true;
    const at = left[kind].findIndex((entry) => isSame(entry, single[kind][0]));
    if (at >= 0) left[kind].splice(at, 1);
    else if (groupOf(line)) gone.add(groupOf(line));
    return at >= 0;
  });
  const own = kept.filter((line) => !(isLabel(line) && gone.has(groupOf(line))));
  const fresh = emptyPerson({ ...left, extra: own });
  for (const key of ['nick', 'company', 'job', 'birthday', 'note', 'photo', 'groups'])
    if (!stays[key]) fresh[key] = person[key];
  if (!stays.name) for (const key of NAMES) fresh[key] = person[key];
  // The lines that were kept are the "extra" ones of a new card, so their numbers are not used twice.
  const news = linesOf(writeCard(fresh)).filter(Boolean).slice(3);
  const names = stays.name ? [] : [news[0], `FN:${escaped(nameOfPerson(person))}`];
  const more = news.slice(2, news.length - own.length - 1);
  const version = own.find((line) => /^VERSION:/i.test(line)) ?? 'VERSION:3.0';
  // Version 4.0 writes pictures as an address.
  const fitting = more.map((line) =>
    /4\.0/.test(version) && line.startsWith('PHOTO;') ? `PHOTO:${person.photo}` : line,
  );
  const rest = own.filter((line) => line !== version);
  const all = [lines[0], version, ...names, ...rest, ...fitting, lines.at(-1)];
  return `${all.map(fold).join('\r\n')}\r\n`;
}

/** Address books on servers keep their groups as cards too. They are not people. */
export const isGroupCard = (text) => /^(X-ADDRESSBOOKSERVER-)?KIND:group\s*$/im.test(text);

/* ---------- The same person twice ---------- */

const digits = (number) => number.replace(/[^\d+]/g, '');
/** 0100 123 4567 and +20 100 123 4567 are the same number. */
export const isSameNumber = (one, two) => {
  const [a, b] = [digits(one), digits(two)];
  if (a.length < 7 || b.length < 7) return a !== '' && a === b;
  return a.slice(-9) === b.slice(-9);
};
const isSameMail = (one, two) => one.toLowerCase() === two.toLowerCase();
const meets = (one, two, same) => one.some((a) => two.some((b) => same(a.value, b.value)));
const nameKey = (person) => nameOfPerson(person).toLowerCase().replace(/\s+/g, ' ');

export function isSamePerson(one, two) {
  if (one.id && one.id === two.id) return true;
  if (nameKey(one) !== nameKey(two)) return false;
  const reach = ({ phones, mails }) => phones.length + mails.length;
  return (
    !reach(one) ||
    !reach(two) ||
    meets(one.phones, two.phones, isSameNumber) ||
    meets(one.mails, two.mails, isSameMail)
  );
}

/** Everything of both. What the first one says counts when both say something. */
export function joined(one, two) {
  const result = { ...one };
  for (const [key, value] of Object.entries(two))
    if (typeof value === 'string' && !result[key]) result[key] = value;
  const more = (key, same) => [
    ...one[key],
    ...two[key].filter((b) => !one[key].some((a) => same(a, b))),
  ];
  result.phones = more('phones', (a, b) => isSameNumber(a.value, b.value));
  result.mails = more('mails', (a, b) => isSameMail(a.value, b.value));
  result.links = more('links', (a, b) => a.value === b.value);
  result.places = more('places', (a, b) => a.street === b.street && a.city === b.city);
  result.groups = [...new Set([...one.groups, ...two.groups])];
  result.extra = [...new Set([...one.extra, ...two.extra])];
  if (one.note && two.note && !one.note.includes(two.note))
    result.note = `${one.note}\n${two.note}`;
  return result;
}

/** Puts people into the list. Returns { people, added, changed }. */
export function mergeInto(list, more) {
  const people = [...list];
  // Looking through everybody for everybody takes too long with thousands of people.
  const byKey = new Map();
  const keysOf = (person) => [person.id && `id ${person.id}`, nameKey(person)].filter(Boolean);
  const note = (person, at) =>
    keysOf(person).forEach((key) => byKey.set(key, [...(byKey.get(key) ?? []), at]));
  people.forEach(note);
  let [added, changed] = [0, 0];
  for (const person of more) {
    const at = keysOf(person)
      .flatMap((key) => byKey.get(key) ?? [])
      .find((index) => isSamePerson(people[index], person));
    if (at === undefined) {
      note(person, people.push(person) - 1);
      added++;
      continue;
    }
    const next = joined(people[at], person);
    if (JSON.stringify(next) !== JSON.stringify(people[at])) changed++;
    people[at] = next;
  }
  return { people, added, changed };
}
