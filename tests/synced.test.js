import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prefs, setPref } from '../shell/src/core/prefs.js';
import { changeFollowing, changeOne, deleteAll } from '../shell/src/core/series.js';
import {
  allCalendars,
  eventsIn,
  keepEvents,
  openCalendars,
  ownEvents,
} from '../shell/src/data/calendars.js';
import {
  contactBooks,
  contacts,
  isFixedPerson,
  keepContacts,
  loadContacts,
  movedPerson,
} from '../shell/src/data/contacts.js';
import { ask, inTurn, plainPassword, serverFrom } from '../shell/src/data/online.js';
import { differences, eventsOf, loadSynced, numberFor } from '../shell/src/data/synced.js';

const file = (...lines) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const row = file(
  ...['BEGIN:VEVENT', 'UID:r', 'DTSTART;VALUE=DATE:20270104', 'RRULE:FREQ=WEEKLY', 'SUMMARY:Row'],
  ...['END:VEVENT', 'BEGIN:VEVENT', 'UID:r', 'RECURRENCE-ID;VALUE=DATE:20270111'],
  ...['DTSTART;VALUE=DATE:20270112', 'SUMMARY:Moved', 'END:VEVENT'],
);

test('a file of a server is one row with its changed days, and has the same ids every time', () => {
  const events = eventsOf(row, 'online-b', 'b /r.ics');
  assert.equal(events.length, 2);
  assert.equal(events[1].of, events[0].id);
  assert.deepEqual([events[0].calendar, events[0].alerts], ['online-b', []]);
  assert.ok(Number.isSafeInteger(events[0].id) && numberFor('a') !== numberFor('b'));
  assert.deepEqual(eventsOf(row, 'online-b', 'b /r.ics'), events);
});

test('only what changed is written, and each file once', () => {
  const homes = new Map();
  const load = (uid) => {
    const list = eventsOf(row.replaceAll('UID:r', `UID:${uid}`), 'online-b', `b /${uid}.ics`);
    for (const { id } of list) homes.set(id, `b /${uid}.ics`);
    return list;
  };
  const before = [...load('r'), ...load('s')];
  const [first] = before;
  const diff = (after) => differences(before, after, (id) => homes.get(id));
  assert.deepEqual(diff(before.map((event) => ({ ...event }))), []);

  const one = diff(changeOne(before, first.id, '2027-01-18', { title: 'Later' }));
  assert.deepEqual([one.length, one[0].home, one[0].events.length], [1, 'b /r.ics', 3]);

  // The rest of a row becomes a file of its own, with the changed day in it.
  const next = { ...first, date: '2027-01-11', title: 'New' };
  const two = diff(changeFollowing(before, first.id, '2027-01-11', next));
  assert.deepEqual(
    two.map(({ home, events }) => [home, events.length]),
    [
      ['b /r.ics', 1],
      [null, 2],
    ],
  );

  assert.deepEqual(diff(deleteAll(before, first.id)), [
    { home: 'b /r.ics', calendar: 'online-b', events: null },
  ]);
  const moved = diff(
    before.map((event) =>
      event.id === first.id || event.of === first.id ? { ...event, calendar: 'online-c' } : event,
    ),
  );
  assert.deepEqual(
    moved.map(({ home, calendar, events }) => [home, calendar, events?.length]),
    [
      ['b /r.ics', 'online-b', undefined],
      [null, 'online-c', 2],
    ],
  );
});

const settle = async () => {
  await inTurn(() => {});
  await loadSynced();
};

test('events go to the calendar of an account and come back from it', async () => {
  await loadSynced();
  const [calendar] = allCalendars().filter(({ account }) => account);
  assert.equal(openCalendars().length, allCalendars().length - 1);
  const count = eventsIn(calendar.id).length;
  const event = { id: 5, title: 'Mine', date: '2027-02-01', start: 60, end: 120, repeat: 'never' };
  keepEvents([...ownEvents(), { ...event, calendar: 'Home' }]);
  assert.equal(prefs.events.length, 1);

  // It moves to the server, and keeps its number while it is open.
  keepEvents(ownEvents().map((one) => (one.id === 5 ? { ...one, calendar: calendar.id } : one)));
  assert.equal(prefs.events.length, 0);
  keepEvents(ownEvents().map((one) => (one.id === 5 ? { ...one, title: 'Twice' } : one)));
  await settle();
  const books = await ask('books', { what: 'calendar' });
  const files = books[0].items.filter(({ text }) => /Mine|Twice/.test(text));
  assert.deepEqual([files.length, /SUMMARY:Twice/.test(files[0].text)], [1, true]);
  const back = ownEvents().find(({ id }) => id === 5);
  assert.deepEqual([back.title, back.calendar, back.start], ['Twice', calendar.id, 60]);

  // And home again.
  keepEvents(ownEvents().map((one) => (one.id === 5 ? { ...one, calendar: 'Home' } : one)));
  await settle();
  assert.deepEqual([prefs.events.length, eventsIn(calendar.id).length], [1, count]);
  keepEvents(ownEvents().filter(({ id }) => id !== 5));
});

test('people move between this computer and an address book', async () => {
  await loadContacts();
  const [{ book }] = contactBooks();
  const [ada] = contacts().filter(({ first }) => first === 'Ada');
  assert.ok(!ada.book && contacts().some((person) => person.book === book));
  assert.ok(!isFixedPerson(ada));
  const moved = movedPerson(ada, book);
  await keepContacts([...contacts().filter((one) => one !== ada), moved]);
  await inTurn(() => {});
  const [there] = contacts().filter(({ first }) => first === 'Ada');
  assert.deepEqual([there.id, there.book, there.mails], [moved.id, book, ada.mails]);
  assert.ok(there.place && !prefs.contacts.includes('Ada'));

  await keepContacts(contacts().map((one) => (one === there ? { ...one, job: 'Pilot' } : one)));
  await inTurn(() => {});
  const [{ items }] = await ask('books', { what: 'contacts' });
  const cards = items.filter(({ text }) => text.includes('Ada'));
  assert.ok(cards.length === 1 && cards[0].text.includes('TITLE:Pilot'));

  await keepContacts([
    ...contacts().filter(({ first }) => first !== 'Ada'),
    movedPerson(
      contacts().find(({ first }) => first === 'Ada'),
      '',
    ),
  ]);
  await inTurn(() => {});
  assert.ok(prefs.contacts.includes('Ada'));
  assert.equal(contacts().filter(({ first }) => first === 'Ada').length, 1);
});

test('servers are only reached over an encrypted connection', () => {
  assert.equal(serverFrom(' cloud.example.org/nc '), 'https://cloud.example.org/nc');
  assert.equal(serverFrom('caldavs://dav.example.org:8443'), 'https://dav.example.org:8443/');
  assert.equal(serverFrom(''), '');
  for (const text of ['http://example.org', 'https://a:b@example.org', 'a b'])
    assert.equal(serverFrom(text), null, text);
  assert.equal(plainPassword('abcd efgh ijkl mnop'), 'abcdefghijklmnop');
  assert.equal(plainPassword('my own word'), 'my own word');
});

test('what a server did not take is an event of its own here', async () => {
  await loadSynced();
  const [calendar] = allCalendars().filter(({ account }) => account);
  const [there] = eventsIn(calendar.id);
  setPref('events', []);
  // The account is gone, and the calendar is not read again yet.
  await ask('remove', { account: calendar.account });
  keepEvents(ownEvents().map((one) => (one === there ? { ...one, title: 'Mine' } : one)));
  await inTurn(() => {});
  const [mine] = prefs.events;
  assert.deepEqual([mine.title, mine.calendar], ['Mine', 'Home']);
  assert.notEqual(mine.id, there.id, 'or who deletes one deletes the other one too');
});
