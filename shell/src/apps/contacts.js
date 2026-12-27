/** Contacts: the people that the user knows. Mail and Phone find their names here. */
import { inRow } from '../core/language.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { beforeEnd } from '../core/prefs.js';
import { dateText } from '../core/region.js';
import { call, system } from '../core/system.js';
import {
  apart,
  contactBooks,
  contacts as people,
  findContacts,
  isFixedPerson,
  keepContacts,
  letterOf,
  loadContacts,
  movedPerson,
  newContactId,
  onContacts,
} from '../data/contacts.js';
import { hueOf, initialsOf } from '../data/mail.js';
import { ask } from '../data/phone-ask.js';
import {
  STAR,
  emptyPerson,
  isBlank,
  isSamePerson,
  joined,
  mergeInto,
  nameOfPerson,
  readCards,
  writeCards,
} from '../data/vcard.js';
import { avatar, symbol } from '../art/icons.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { layerIsOpen } from '../shell/overlays.js';
import { getActive, guardClose, openWindow, renderWindow, windows } from '../shell/windows.js';
import { replacing } from '../data/text-files.js';
import { placeOfKind } from '../data/places.js';
import { chooseFile, chooseTarget } from './file-dialog.js';
import { navGroup, sidebarNav, toolGroup } from './ui.js';

const state = {
  asked: false,
  loaded: false,
  problem: '',
  group: 'all',
  wanted: '',
  selected: null,
  /** The card that is being changed, or null. */
  draft: null,
  /** Cards that could not be saved while another one was written. */
  refused: [],
};
/** The side of a kept picture, in pixels. */
const PICTURE = 360;

const draw = () => windows.has('contacts') && renderWindow('contacts');
const fail = (title) => (error) => notify('contacts', title, error.message);
const byId = (id) => people().find((person) => person.id === id);
const isStarred = (person) => person.groups.includes(STAR);

/** A group of the sidebar can also be an address book on a server, or this computer. */
const BOOK = 'book ';
const HERE = `${BOOK}here`;
const bookOfGroup = () =>
  state.group.startsWith(BOOK) && state.group !== HERE ? state.group.slice(BOOK.length) : '';
const isIn = (person) => {
  if (state.group === 'all') return true;
  if (state.group === HERE) return !person.book;
  const book = bookOfGroup();
  return book ? person.book === book : person.groups.includes(state.group);
};
const groupName = () => {
  if (state.group === HERE) return 'On This Computer';
  const book = contactBooks().find((one) => one.book === bookOfGroup());
  return book?.name ?? (state.group === STAR ? 'Favorites' : state.group);
};

const shown = () => {
  const list = state.group === 'all' ? people() : people().filter(isIn);
  return findContacts(list, state.wanted);
};
const current = () => byId(state.selected) ?? null;

/** "No Name" is a word of ours, and everything else is a name. */
const ours = (person) => (nameOfPerson(person) === 'No Name' ? 'data-ours' : '');

export const face = (person) => {
  const name = nameOfPerson(person);
  if (!person.photo) {
    const letters = name === 'No Name' ? symbol('person', 1.6) : esc(initialsOf(name));
    return avatar(letters, hueOf(name));
  }
  return `<span class="avatar photo" aria-hidden="true"><img src="${esc(person.photo)}" alt="" decoding="async"></span>`;
};

/* ---------- The lists ---------- */

function sidebar() {
  const count = (group) => people().filter(({ groups }) => groups.includes(group)).length;
  const groups = [...new Set(people().flatMap(({ groups: own }) => own))].filter(
    // Google puts everybody into this one.
    (group) => group !== STAR && group.toLowerCase() !== 'mycontacts',
  );
  const entry = (value, name, icon, number) => ({
    action: 'contacts:group',
    ...{ value, name, count: number, selected: state.group === value },
    icon: symbol(icon),
  });
  const books = contactBooks();
  const own = (book) => people().filter((person) => (person.book ?? '') === book).length;
  const accounts = [...new Set(books.map(({ account }) => account))];
  return sidebarNav(
    navGroup('', [
      entry('all', 'All Contacts', 'people', people().length),
      entry(STAR, 'Favorites', 'star', count(STAR)),
      ...(books.length ? [entry(HERE, 'On This Computer', 'desktop', own(''))] : []),
    ]) +
      accounts
        .map((account) => {
          const list = books.filter((one) => one.account === account);
          return navGroup(
            esc(list[0].address),
            list.map(({ book, name }) => ({
              ...entry(`${BOOK}${book}`, name, 'cloud', own(book)),
              isOwn: true,
            })),
          );
        })
        .join('') +
      (groups.length
        ? navGroup(
            'Groups',
            groups
              .sort((a, b) => a.localeCompare(b))
              .map((one) => ({ ...entry(one, one, 'person', count(one)), isOwn: true })),
          )
        : ''),
  );
}

function middle() {
  const list = shown();
  let letter = '';
  const rows = list.map((person) => {
    const next = letterOf(person);
    const title = next === letter ? '' : `<h4 data-key="letter ${esc(next)}">${esc(next)}</h4>`;
    letter = next;
    const about = person.company && nameOfPerson(person) !== person.company ? person.company : '';
    return `${title}<button class="contact-row" data-key="${esc(person.id)}" ${on('contacts:pick', person.id)} ${person.id === state.selected ? 'aria-current="page"' : ''}>${face(person)}<span><b dir="auto" ${ours(person)}>${esc(nameOfPerson(person))}</b>${about ? `<small dir="auto">${esc(about)}</small>` : ''}</span></button>`;
  });
  const none = state.wanted ? 'No one was found' : 'No contacts yet';
  return `<header class="bar"><div class="title"><b>${state.group === 'all' ? 'Contacts' : esc(groupName())}</b><small>${list.length} ${list.length === 1 ? 'person' : 'people'}</small></div><span class="grow"></span>${toolGroup([{ action: 'contacts:new', label: 'New contact', icon: 'plus' }])}</header><div class="search-field">${symbol('search', 2)}<input type="search" id="contacts-find" value="${esc(state.wanted)}" placeholder="Search" aria-label="Search contacts" autocomplete="off" spellcheck="false"></div><div class="column-list" data-scroll="contacts-${esc(state.group)}">${rows.join('') || `<p class="empty" data-key="none">${none}</p>`}</div>`;
}

/* ---------- A card ---------- */

const kindName = (kind) => (kind ? kind[0].toUpperCase() + kind.slice(1) : 'Other');
const placeText = ({ street, code, city, region, country }) =>
  [street, [code, city].filter(Boolean).join(' '), region, country].filter(Boolean).join('\n');

export function birthdayText(birthday, now = new Date()) {
  const [, year, month, day] = /^(\d{4}|--?)-?(\d\d)-(\d\d)$/.exec(birthday) ?? [];
  if (!month) return birthday;
  const hasYear = /^\d{4}$/.test(year);
  const text = dateText(new Date(hasYear ? year : 2000, month - 1, day), {
    ...{ month: 'long', day: 'numeric' },
    ...(hasYear && { year: 'numeric' }),
  });
  if (!hasYear) return text;
  const today = (now.getMonth() + 1) * 100 + now.getDate();
  const isLater = today < Number(month) * 100 + Number(day);
  const age = now.getFullYear() - year - (isLater ? 1 : 0);
  return `${text}${age >= 0 && age < 130 ? ` · ${age} ${age === 1 ? 'year' : 'years'} old` : ''}`;
}

const round = (action, value, icon, label) =>
  `<button ${on(action, value)} ${value ? '' : 'disabled'}><i>${symbol(icon, 1.9)}</i>${label}</button>`;
/** `ours` is for a text that is not what the person wrote, such as an age. */
const detail = (label, text, action, value, title, ours = '') =>
  `<div class="contact-line"><small>${esc(label)}</small>${action ? `<button dir="auto" ${on(action, value)} title="${title}">${esc(text)}</button>` : `<span dir="auto" ${ours}>${esc(text)}</span>`}<button class="contact-copy" ${on('contacts:copy', text)} aria-label="Copy" title="Copy">${symbol('copy', 1.9)}</button></div>`;

function card(person) {
  const name = nameOfPerson(person);
  const about = [person.job, person.company !== name && person.company].filter(Boolean).join(' · ');
  const lines = [
    ...person.phones.map(({ kind, value }) =>
      detail(kindName(kind), value, 'contacts:call', `tel:${value}`, 'Call with your phone'),
    ),
    ...person.mails.map(({ kind, value }) =>
      detail(kindName(kind), value, 'contacts:mail', value, 'Write a mail'),
    ),
    ...person.places.map((place) =>
      detail(
        kindName(place.kind),
        placeText(place),
        'contacts:map',
        placeText(place),
        'Show on a map',
      ),
    ),
    ...person.links.map(({ kind, value }) =>
      detail(kindName(kind), value, 'contacts:link', value, 'Open the page'),
    ),
    person.birthday
      ? detail('Birthday', birthdayText(person.birthday), '', '', '', 'data-ours')
      : '',
    person.nick ? detail('Nickname', person.nick) : '',
    person.note ? detail('Note', person.note) : '',
  ];
  const groups = person.groups.filter((group) => group !== STAR);
  if (groups.length) lines.push(detail('Groups', groups.join(', ')));
  const [phone, mail] = [person.phones[0]?.value ?? '', person.mails[0]?.value ?? ''];
  return `<article class="contact-card" data-key="${esc(person.id)}"><header>${face(person)}<h2 dir="auto" ${ours(person)}>${esc(name)}</h2>${about ? `<p dir="auto">${esc(about)}</p>` : ''}<div class="contact-ways">${round('contacts:call', phone && `sms:${phone}`, 'bubble', 'Message')}${round('contacts:call', phone && `tel:${phone}`, 'call', 'Call')}${round('contacts:mail', mail, 'inbox', 'Mail')}${round('contacts:map', person.places[0] ? placeText(person.places[0]) : '', 'place', 'Map')}</div></header><section>${lines.join('') || '<p class="quiet-note">No numbers or addresses yet.</p>'}</section></article>`;
}

/* ---------- Changing a card ---------- */

const kinds = {
  phones: ['mobile', 'home', 'work', 'main', 'other'],
  mails: ['home', 'work', 'other'],
  places: ['home', 'work', 'other'],
  links: ['website', 'other'],
};

const field = (path, label, value, more = '') =>
  `<label><span>${label}</span><input data-contact="${path}" value="${esc(value)}" dir="auto" autocomplete="off" spellcheck="false" maxlength="300" ${more}></label>`;

function many(key, title, rowOf) {
  const rows = state.draft[key].map((entry, at) => {
    const own = kinds[key].includes(entry.kind) ? kinds[key] : [entry.kind, ...kinds[key]];
    return `<div class="contact-edit" data-key="${key} ${at}"><button type="button" class="less" ${on('contacts:less', `${key} ${at}`)} aria-label="Remove" title="Remove">${symbol('minus', 2.6)}</button><select data-contact="${key}.${at}.kind" aria-label="Kind">${own.map((kind) => `<option value="${esc(kind)}" ${kind === entry.kind ? 'selected' : ''}>${esc(kindName(kind))}</option>`).join('')}</select><div>${rowOf(entry, `${key}.${at}`)}</div></div>`;
  });
  return `<fieldset data-key="${key}">${rows.join('')}<button type="button" class="more" data-key="more" ${on('contacts:more', key)}><i>${symbol('plus', 2.6)}</i>${title}</button></fieldset>`;
}

const input = (path, value, label, more = '') =>
  `<input data-contact="${path}" value="${esc(value)}" placeholder="${label}" aria-label="${label}" dir="auto" autocomplete="off" spellcheck="false" maxlength="500" ${more}>`;

function editor() {
  const { draft } = state;
  const isKnown = byId(draft.id);
  const open = contactBooks().filter(({ readOnly }) => !readOnly);
  const where = open.length
    ? `<fieldset data-key="where"><label><span>Keep in</span><select data-contact="book" aria-label="Keep in">${[{ book: '', name: 'This Computer' }, ...open].map(({ book, name, address }) => `<option value="${esc(book)}" ${book === (draft.book ?? '') ? 'selected' : ''}>${esc(address ? `${name} (${address})` : name)}</option>`).join('')}</select></label></fieldset>`
    : '';
  const [year, month, day] = draft.birthday.startsWith('--')
    ? ['', ...draft.birthday.slice(2).split('-')]
    : draft.birthday.split('-');
  const birthday = month
    ? `<input type="date" data-contact="birthday" value="${year || '1904'}-${month}-${day}" aria-label="Birthday" max="9999-12-31">${year ? '' : '<small>The year is not known.</small>'}`
    : '<input type="date" data-contact="birthday" value="" aria-label="Birthday" max="9999-12-31">';
  return `<form class="contact-form" data-form="contact" data-key="edit ${esc(draft.id)}" novalidate><header data-key="top"><button type="button" class="contact-photo" ${on('contacts:photo')} aria-label="Choose a picture" title="Choose a picture">${face(draft)}<i>${symbol('camera', 1.9)}</i></button>${draft.photo ? `<button type="button" class="link-button" ${on('contacts:no-photo')}>Remove Picture</button>` : ''}</header>${where}<fieldset data-key="names">${field('first', 'First name', draft.first)}${field('last', 'Last name', draft.last)}${field('company', 'Company', draft.company)}${field('job', 'Job', draft.job)}${field('nick', 'Nickname', draft.nick)}</fieldset>${many('phones', 'Add Phone', (entry, path) => input(`${path}.value`, entry.value, 'Number', 'inputmode="tel"'))}${many('mails', 'Add Mail', (entry, path) => input(`${path}.value`, entry.value, 'Mail address', 'inputmode="email"'))}${many(
    'places',
    'Add Address',
    (entry, path) =>
      `<textarea spellcheck="false" data-contact="${path}.street" placeholder="Street" aria-label="Street" rows="2" dir="auto">${esc(entry.street)}</textarea>${input(`${path}.code`, entry.code, 'Post code')}${input(`${path}.city`, entry.city, 'City')}${input(`${path}.region`, entry.region, 'Region')}${input(`${path}.country`, entry.country, 'Country')}`,
  )}${many('links', 'Add Website', (entry, path) => input(`${path}.value`, entry.value, 'Website', 'inputmode="url"'))}<fieldset data-key="rest"><label><span>Birthday</span>${birthday}</label>${field(
    'groups',
    'Groups',
    draft.groups.filter((group) => group !== STAR).join(', '),
    'placeholder="Family, Work"',
  )}<label class="wide"><span>Note</span><textarea data-contact="note" rows="3" dir="auto">${esc(draft.note)}</textarea></label></fieldset>${isKnown ? `<button type="button" class="text-button danger" data-key="delete" ${on('contacts:delete')}>Delete Contact</button>` : ''}</form>`;
}

function change(path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const place = keys.reduce((object, key) => object?.[key], state.draft);
  if (!place) return;
  if (path === 'groups') {
    const names = value.split(',').map((name) => name.trim());
    state.draft.groups = [
      ...state.draft.groups.filter((group) => group === STAR),
      ...new Set(names.filter(Boolean)),
    ];
  } else if (path === 'birthday')
    state.draft.birthday = value.startsWith('1904-') ? `--${value.slice(5)}` : value;
  else place[last] = value;
}

/** A press can still come from a form that was saved or cancelled a moment ago. */
function more(key) {
  if (!state.draft) return;
  const entry =
    key === 'places' ? { street: '', city: '', region: '', code: '', country: '' } : { value: '' };
  const used = state.draft[key].map(({ kind }) => kind);
  const kind = kinds[key].find((one) => !used.includes(one)) ?? 'other';
  state.draft[key].push({ kind, ...entry });
  draw();
  $(`.contact-form [data-contact^="${key}.${state.draft[key].length - 1}."]:not(select)`)?.focus();
}

function edit(person) {
  state.draft = structuredClone(person);
  draw();
  $('.contact-form [data-contact="first"]')?.focus();
}

function startNew(about = {}) {
  openWindow('contacts');
  const isGroup = state.group !== 'all' && !state.group.startsWith(BOOK);
  const book = bookOfGroup();
  state.selected = null;
  state.draft = emptyPerson({
    id: newContactId(),
    groups: isGroup ? [state.group] : [],
    ...(book && !isFixedPerson({ book }) && { book }),
    phones: [{ kind: 'mobile', value: '' }],
    mails: [{ kind: 'home', value: '' }],
    ...about,
  });
  draw();
  $('.contact-form [data-contact="first"]')?.focus();
}

const cleaned = (draft) => {
  const filled = ({ value }) => value.trim();
  const trimmed = Object.fromEntries(
    Object.entries(draft).map(([key, value]) => [
      key,
      typeof value === 'string' && key !== 'note' ? value.trim() : value,
    ]),
  );
  const neat = (list) => list.filter(filled).map((one) => ({ ...one, value: one.value.trim() }));
  return {
    ...trimmed,
    phones: neat(draft.phones),
    mails: neat(draft.mails),
    links: neat(draft.links),
    places: draft.places.filter((place) => placeText(place).trim()),
  };
};

function save() {
  if (!state.draft) return;
  const { book: from = '' } = byId(state.draft.id) ?? state.draft;
  const filled = cleaned(state.draft);
  const { book: to = '' } = filled;
  const person = from === to ? filled : movedPerson(filled, to);
  if (isBlank(person)) return $('.contact-form [data-contact="first"]')?.focus();
  const { draft } = state;
  Object.assign(state, { draft: null, selected: person.id });
  const kept = keepContacts([...people().filter(({ id }) => id !== draft.id), person]);
  kept
    .catch((error) => {
      // What was typed is not lost. Another card can be written by now, and that one comes first.
      state.refused.push(draft);
      fail('The contact was not saved')(error);
    })
    .then(() => {
      if (state.draft || !state.refused.length) return;
      nextRefused();
      draw();
    });
  draw();
  return kept;
}

/** The next card that could not be saved is there again, or none. */
function nextRefused() {
  state.draft = state.refused.shift() ?? null;
}

/** Before the end: the card that is written, and once more each one that could not be saved. */
async function saveAllCards() {
  for (let left = state.refused.length + (state.draft ? 1 : 0); left > 0; left -= 1) {
    if (!state.draft) nextRefused();
    const { draft } = state;
    if (!draft) return;
    await save()?.catch(() => {});
    // An empty card is not worth keeping.
    if (state.draft === draft) state.draft = null;
  }
}

function remove(id = state.draft?.id ?? state.selected) {
  const person = byId(id);
  if (!person || isFixedPerson(person)) return;
  const list = shown();
  const at = list.indexOf(person);
  state.draft = null;
  state.selected = (list[at + 1] ?? list[at - 1])?.id ?? null;
  keepContacts(people().filter((one) => one !== person)).then(
    () =>
      notify('contacts', `“${nameOfPerson(person)}” was deleted`, 'You can still undo this.', {
        actions: [['undo', 'Undo']],
        act(name) {
          if (name !== 'undo') return runAction('dock:open', 'contacts');
          const back = person.book ? movedPerson(person, person.book) : person;
          state.selected = back.id;
          keepContacts([...people(), back]).catch(fail('It could not be restored'));
        },
      }),
    fail('The contact was not deleted'),
  );
}

function star(id = state.selected) {
  const person = byId(id);
  if (!person || isFixedPerson(person)) return;
  const groups = isStarred(person)
    ? person.groups.filter((group) => group !== STAR)
    : [...person.groups, STAR];
  keepContacts(people().map((one) => (one === person ? { ...person, groups } : one))).catch(
    fail('The change was not saved'),
  );
}

/** A square from the middle of a picture, small enough to send to others. */
async function photoFrom(path) {
  const data = await call('files.picture', path);
  const picture = new Image();
  picture.src = `data:;base64,${data}`;
  await picture.decode();
  const side = Math.min(picture.naturalWidth, picture.naturalHeight);
  const canvas = Object.assign(document.createElement('canvas'), {
    width: PICTURE,
    height: PICTURE,
  });
  const from = [(picture.naturalWidth - side) / 2, (picture.naturalHeight - side) / 2, side, side];
  canvas.getContext('2d').drawImage(picture, ...from, 0, 0, PICTURE, PICTURE);
  return canvas.toDataURL('image/jpeg', 0.85);
}

async function choosePhoto() {
  const { draft } = state;
  if (!draft) return;
  if (!system)
    return notify('contacts', 'Not in this demo', 'Pictures are chosen from your files.');
  const pictures = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
  const path = await chooseFile('Pictures', 'Choose a Picture', pictures, 'Choose');
  if (!path) return;
  try {
    draft.photo = await photoFrom(path);
    draw();
  } catch {
    notify('contacts', 'This picture cannot be used', 'Choose another one.');
  }
}

/* ---------- In and out ---------- */

const countText = (count) => (count === 1 ? '1 contact' : `${count} contacts`);

async function takeIn(more, nothing) {
  if (!more.length) return notify('contacts', 'Nothing was added', nothing);
  await loadContacts();
  // A file comes to this computer. What is on a server is not changed by it.
  const away = people().filter(({ book }) => book);
  const here = people().filter(({ book }) => !book);
  const { people: next, added, changed } = mergeInto(here, more);
  await keepContacts([...away, ...next]);
  openWindow('contacts');
  draw();
  const parts = [
    added && `Added: ${countText(added)}`,
    changed && `Updated: ${countText(changed)}`,
  ].filter(Boolean);
  notify(
    'contacts',
    'The contacts have been imported',
    `${inRow(parts) || 'All of them were already here'}.`,
  );
}

/** Also for a file that was opened in Files or came with a letter. */
export async function importFile(path) {
  const found = readCards(await call('contacts.read', path));
  await takeIn(found, 'There are no contacts in this file.');
}

async function chooseImport() {
  if (!system)
    return notify('contacts', 'Not in this demo', 'Contacts come from a file with vCards.');
  const path = await chooseFile('Downloads', 'Choose a File with Contacts', /\.(vcf|vcard)$/i);
  if (path) importFile(path).catch(fail('The contacts could not be imported'));
}

async function exportCards(list, name) {
  if (!list.length) return;
  if (!system)
    return notify('contacts', 'Not in this demo', 'The contacts are saved here as a file.');
  const safe = name.replace(/[/\0]/g, '-').replace(/^\.+/, '').slice(0, 80) || 'Contacts';
  const kinds = [['.vcf', null, 'Contacts']];
  const target = await chooseTarget(placeOfKind('documents'), `${safe}.vcf`, kinds, {
    isExact: true,
  });
  if (!target) return;
  const write = () =>
    call('contacts.export', target.folder, target.name.slice(0, -4), writeCards(list));
  replacing(target, write).then(
    (path) =>
      notify('contacts', `${countText(list.length)} saved`, path, {
        actions: [['show', 'Show in Files']],
        act: () => runAction('files:show-path', path),
      }),
    fail('The file could not be created'),
  );
}

async function fromPhone() {
  try {
    // A phone can be linked in two ways, and both give the same people.
    const { devices = [] } = (await ask('look')) ?? {};
    const lists = await Promise.all(
      devices.map(({ id }) => ask('people', { device: id }).catch(() => [])),
    );
    const list = lists.sort((a, b) => b.length - a.length)[0] ?? [];
    const more = list.map(({ name, numbers }) => {
      const at = name.lastIndexOf(' ');
      return emptyPerson({
        first: at < 0 ? name : name.slice(0, at),
        last: at < 0 ? '' : name.slice(at + 1),
        phones: numbers.map((value) => ({ kind: 'mobile', value })),
      });
    });
    await takeIn(more, 'First link your phone in Phone, and allow it to share its contacts.');
  } catch (error) {
    fail('The contacts could not be copied')(error);
  }
}

/** Puts cards of the same person together, but only those that are kept in the same place. */
function joinSame() {
  const next = [];
  for (const person of people()) {
    const at = isFixedPerson(person)
      ? -1
      : next.findIndex((one) => one.book === person.book && isSamePerson(one, person));
    if (at < 0) next.push(person);
    else next[at] = joined(next[at], person);
  }
  const less = people().length - next.length;
  if (!less) return notify('contacts', 'No duplicates', 'There are no duplicates.');
  const before = people();
  keepContacts(next).then(
    () =>
      notify('contacts', `${countText(less)} merged with another contact`, 'No data was lost.', {
        actions: [['undo', 'Undo']],
        act: (name) =>
          name === 'undo' &&
          keepContacts(apart(people(), before, next)).catch(fail('It could not be restored')),
      }),
    fail('Nothing was changed'),
  );
}

/* ---------- The window ---------- */

function nothing() {
  if (state.problem) return `<p class="empty">${esc(state.problem)}</p>`;
  if (!state.loaded) return '<p class="empty">Opening…</p>';
  if (people().length) return '<p class="empty">No one is selected</p>';
  const way = (action, label, isMain) =>
    `<button class="text-button ${isMain ? 'primary' : ''}" ${on(action)}>${label}</button>`;
  return `<div class="clock-empty">${symbol('people', 1.4)}<h2>No Contacts Yet</h2><p>Add people here, or import them from your phone, Google, Apple or Outlook.</p>${way('contacts:new', 'New Contact', true)}${way('contacts:from-phone', 'Copy from a Linked Phone')}${way('contacts:import', 'Import a File…')}</div>`;
}

function render() {
  const person = current();
  const { draft } = state;
  const star = person && isStarred(person);
  return {
    className: 'contacts three-columns',
    title: 'Contacts',
    heading: '',
    sidebar: sidebar(),
    middle: middle(),
    page: draft ? `edit ${draft.id}` : (state.selected ?? ''),
    tools: draft
      ? `<button class="text-button" ${on('contacts:cancel')}>Cancel</button><button class="text-button primary" ${on('contacts:save')}>Done</button>`
      : person && !isFixedPerson(person)
        ? toolGroup([
            {
              action: 'contacts:star',
              label: star ? 'Removed from favorites' : 'Make a favorite',
              icon: 'star',
              pressed: star,
            },
            { action: 'contacts:edit', label: 'Edit', icon: 'pen' },
          ])
        : '',
    body: draft ? editor() : person ? card(person) : nothing(),
  };
}

const menus = () => {
  const person = current();
  const isOpen = person && !isFixedPerson(person);
  return {
    File:
      item('New Contact', 'contacts:new', '', { keys: '⌘N', icon: 'plus' }) +
      line +
      item('Import…', 'contacts:import') +
      item('Copy from a Linked Phone', 'contacts:from-phone') +
      item('Export This Contact…', 'contacts:export', 'one', { disabled: !person }) +
      item('Export All…', 'contacts:export', 'all', { disabled: !people().length }),
    Card:
      item('Edit', 'contacts:edit', '', { keys: '⌘E', icon: 'pen', disabled: !isOpen }) +
      item(person && isStarred(person) ? 'Not a Favorite' : 'Favorite', 'contacts:star', '', {
        icon: 'star',
        disabled: !isOpen,
      }) +
      line +
      item('Join Duplicates', 'contacts:join', '', { disabled: people().length < 2 }) +
      line +
      item('Delete Contact', 'contacts:delete', '', {
        keys: '⌘⌫',
        icon: 'trash',
        disabled: !isOpen,
      }),
  };
};

function load() {
  state.asked = true;
  loadContacts().then(
    () => {
      state.loaded = true;
      state.selected ??= people()[0]?.id ?? null;
      draw();
    },
    ({ message }) => {
      Object.assign(state, { problem: message, asked: false });
      draw();
    },
  );
}

export const contacts = {
  render() {
    if (!state.asked && !state.problem) load();
    return render();
  },
  menus,
  init() {
    /** What was typed is kept, as everywhere else. A card without a word is no contact. */
    const leaveDraft = () => {
      if (state.draft) save();
      state.draft = null;
    };
    registerActions({
      'contacts:open': (path) => importFile(path).catch(fail('The contacts could not be imported')),
      'contacts:show': (id) => {
        openWindow('contacts');
        leaveDraft();
        Object.assign(state, { selected: id, group: 'all', wanted: '' });
        draw();
      },
      'contacts:pick': (id) => {
        leaveDraft();
        state.selected = id;
        draw();
      },
      'contacts:group': (group) => {
        leaveDraft();
        state.group = group;
        if (!shown().includes(current())) state.selected = shown()[0]?.id ?? null;
        draw();
      },
      'contacts:new': () => {
        leaveDraft();
        startNew();
      },
      /** From Mail and Phone: { first, last, mails, phones } as JSON. */
      'contacts:add': (about) =>
        loadContacts().then(() => {
          leaveDraft();
          startNew(JSON.parse(about));
        }, fail('The contact was not saved')),
      'contacts:edit': () => current() && !isFixedPerson(current()) && edit(current()),
      'contacts:cancel': () => {
        nextRefused();
        state.selected ??= shown()[0]?.id ?? null;
        draw();
      },
      'contacts:save': save,
      'contacts:star': (id) => star(id || undefined),
      'contacts:delete': (id) => remove(id || undefined),
      'contacts:more': more,
      'contacts:less': (value) => {
        const [key, at] = value.split(' ');
        if (!state.draft) return;
        state.draft[key].splice(Number(at), 1);
        draw();
      },
      'contacts:photo': choosePhoto,
      'contacts:no-photo': () => {
        if (!state.draft) return;
        state.draft.photo = '';
        draw();
      },
      /** "tel:" or "sms:" and a number. Phone says it when no phone is linked. */
      'contacts:call': (link) =>
        Promise.resolve(runAction('phone:number', link)).catch(fail('No phone can do this')),
      'contacts:mail': (address) => runAction('mail:write-to', address),
      'contacts:map': (text) => runAction('maps:go', text.replaceAll('\n', ', ')),
      'contacts:link': (text) => {
        const page = /^https?:/i.test(text) ? text : `https://${text}`;
        if (!URL.canParse(page)) return;
        if (system) call('web.open', page).catch(fail('The page was not opened'));
        else window.open(page, '_blank', 'noopener');
      },
      'contacts:copy': (text) =>
        navigator.clipboard.writeText(text).catch(fail('It was not copied')),
      'contacts:import': chooseImport,
      'contacts:from-phone': fromPhone,
      'contacts:export': (what) => {
        if (what === 'all') return exportCards(people(), 'Contacts');
        // The contact of an open menu can be gone, and another one is not what was meant.
        const person = what === 'one' ? current() : byId(what);
        return person && exportCards([person], nameOfPerson(person));
      },
      'contacts:join': joinSame,
    });
    onContacts(draw);
    beforeEnd(saveAllCards);
    guardClose('contacts', () => {
      leaveDraft();
      return false;
    });
    addContextMenu('.contact-row', ({ dataset }) => {
      const person = byId(dataset.value);
      if (!person) return '';
      runAction('contacts:pick', person.id);
      const mail = person.mails[0]?.value;
      const phone = person.phones[0]?.value;
      const disabled = isFixedPerson(person);
      return (
        item('Edit', 'contacts:edit', '', { icon: 'pen', disabled }) +
        item(isStarred(person) ? 'Not a Favorite' : 'Favorite', 'contacts:star', person.id, {
          icon: 'star',
          disabled,
        }) +
        line +
        item('Write a Mail', 'contacts:mail', mail ?? '', { icon: 'inbox', disabled: !mail }) +
        item('Call', 'contacts:call', `tel:${phone}`, { icon: 'call', disabled: !phone }) +
        item('Export…', 'contacts:export', person.id, { icon: 'share' }) +
        line +
        item('Delete', 'contacts:delete', person.id, { icon: 'trash', disabled })
      );
    });
    document.addEventListener('input', ({ target }) => {
      if (target.id === 'contacts-find') {
        state.wanted = target.value;
        if (!state.draft && !shown().includes(current())) state.selected = shown()[0]?.id ?? null;
        draw();
      } else if (target.dataset.contact && state.draft)
        change(target.dataset.contact, target.value);
    });
    document.addEventListener('submit', (event) => {
      if (event.target.dataset.form !== 'contact') return;
      event.preventDefault();
      save();
    });
    document.addEventListener('keydown', (event) => {
      if (getActive() !== 'contacts' || layerIsOpen() || event.defaultPrevented) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === 'Escape' && state.draft) return runAction('contacts:cancel');
      if (event.key === 'Enter' && event.target.matches('.contact-form input')) return save();
      const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
      if (!step || state.draft || event.target.closest('.contact-card, .sidebar')) return;
      const list = shown();
      const next = list[Math.max(0, list.indexOf(current()) + step)];
      if (!next) return;
      event.preventDefault();
      state.selected = next.id;
      draw();
      $('.contacts .column-list [aria-current]')?.scrollIntoView({ block: 'nearest' });
    });
  },
};
