import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prefs } from '../shell/src/core/prefs.js';
import { birthdayText } from '../shell/src/apps/contacts.js';
import { lastAddress } from '../shell/src/apps/mail-people.js';
import { addressesFor, apart, findContacts, letterOf, sorted } from '../shell/src/data/contacts.js';
import {
  STAR,
  emptyPerson,
  fold,
  isGroupCard,
  isSameNumber,
  joined,
  mergeInto,
  nameOfPerson,
  readBirthday,
  readCards,
  updateCard,
  writeCard,
  writeCards,
} from '../shell/src/data/vcard.js';

// The country decides how dates and numbers are written.
prefs.region = 'US';

const card = (...lines) => ['BEGIN:VCARD', ...lines, 'END:VCARD', ''].join('\r\n');

test('a card of an iPhone is read with its own labels, address and birthday', () => {
  const [person] = readCards(
    card(
      'VERSION:3.0',
      'N:Lake;Noah;;;',
      'FN:Noah Lake',
      'ORG:Boats & Co;Sales',
      'item1.TEL:+20 100 123 4567',
      'item1.X-ABLabel:Boat',
      'TEL;type=CELL;type=VOICE;type=pref:0100 765 4321',
      'item2.EMAIL;type=INTERNET:noah@example.org',
      'item2.X-ABLabel:_$!<Work>!$_',
      'item3.ADR;type=HOME;type=pref:;;1 Long Street\\nFloor 2;Cairo;;11511;Egypt',
      'BDAY;X-APPLE-OMIT-YEAR=1604:1604-05-17',
      'CATEGORIES:Family,starred',
      'IMPP;X-SERVICE-TYPE=Skype:skype:noah',
      'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ',
      ' SkZJRg==',
    ),
  );
  assert.equal(nameOfPerson(person), 'Noah Lake');
  assert.equal(person.company, 'Boats & Co, Sales');
  assert.deepEqual(person.phones, [
    { kind: 'boat', value: '+20 100 123 4567' },
    { kind: 'mobile', value: '0100 765 4321' },
  ]);
  assert.deepEqual(person.mails, [{ kind: 'work', value: 'noah@example.org' }]);
  assert.equal(person.places[0].street, '1 Long Street\nFloor 2');
  assert.equal(person.places[0].code, '11511');
  assert.equal(person.birthday, '--05-17');
  assert.deepEqual(person.groups, ['Family', STAR]);
  assert.equal(person.photo, 'data:image/jpeg;base64,/9j/4AAQSkZJRg==');
  // What Contacts does not show is kept.
  assert.deepEqual(person.extra, ['IMPP;X-SERVICE-TYPE=Skype:skype:noah']);
});

test('old cards with other letters are read', () => {
  const [person] = readCards(
    card(
      'VERSION:2.1',
      'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=D8=B9=D9=84=D9=8A;=D8=B3=',
      '=D8=A7=D8=B1=D8=A9;;;',
      'TEL;CELL:0100 111 2222',
    ),
  );
  assert.equal(nameOfPerson(person), 'سارة علي');
  assert.equal(person.phones[0].kind, 'mobile');
});

test('a card with only its shown name is a person or a company', () => {
  const [one, two] = readCards(
    card('VERSION:4.0', 'FN:Ada Maria Brook', 'TEL;VALUE=uri;TYPE="voice,home":tel:+49-30-1') +
      card('FN:Repair Shop', 'ORG:Repair Shop'),
  );
  assert.deepEqual(
    [one.first, one.last, one.phones[0]],
    ['Ada Maria', 'Brook', { kind: 'home', value: '+49-30-1' }],
  );
  assert.deepEqual([two.first, two.company, nameOfPerson(two)], ['', 'Repair Shop', 'Repair Shop']);
});

test('what is written is read again as it was', () => {
  const person = emptyPerson({
    ...{
      id: 'abc-1',
      first: 'سارة',
      last: 'O;Neil, Jr\\',
      nick: 'S',
      company: 'A, B',
      job: 'Boss',
    },
    phones: [
      { kind: 'mobile', value: '+20 1' },
      { kind: 'boat', value: '12' },
      { kind: 'other', value: '13' },
    ],
    mails: [{ kind: 'work', value: 's@example.org' }],
    places: [
      { kind: 'home', street: 'One\nTwo', city: 'X;Y', region: '', code: '1', country: 'Egypt' },
    ],
    links: [{ kind: 'website', value: 'https://example.org/a,b' }],
    ...{ birthday: '--02-29', note: `Long ${'ناس '.repeat(60)}\nand more`.trim() },
    ...{ groups: ['Family', STAR], photo: 'data:image/png;base64,AAAA' },
    extra: ['item4.X-SOMETHING:1', 'item4.X-ABLabel:Thing'],
  });
  const text = writeCards([person, emptyPerson({ id: 'b', company: 'Shop' })]);
  const [again, shop] = readCards(text);
  assert.deepEqual(again, person);
  assert.equal(shop.company, 'Shop');
  for (const line of text.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  // The labels do not meet those that were there.
  assert.match(writeCard(person), /item5\.TEL:12/);
});

test('a long line is folded between letters', () => {
  const line = `NOTE:${'😀'.repeat(40)}`;
  assert.equal(fold(line).replaceAll('\r\n ', ''), line);
  assert.equal(fold('N:A'), 'N:A');
});

test('birthdays of every kind are understood, and nonsense is not', () => {
  assert.equal(readBirthday('19900517'), '1990-05-17');
  assert.equal(readBirthday('1990-05-17T00:00:00Z'), '1990-05-17');
  assert.equal(readBirthday('--0517'), '--05-17');
  assert.equal(readBirthday('1990-15-17'), '');
  const now = new Date(2026, 4, 16);
  assert.equal(birthdayText('1990-05-17', now), 'May 17, 1990 · 35 years old');
  assert.equal(birthdayText('1990-05-16', now), 'May 16, 1990 · 36 years old');
  assert.equal(birthdayText('--05-17', now), 'May 17');
});

test('the same person comes in once, with everything of both', () => {
  assert.ok(isSameNumber('0100 123 4567', '+20 100 123 4567'));
  assert.ok(!isSameNumber('112', '113'));
  const ada = emptyPerson({
    ...{ id: '1', first: 'Ada', last: 'Brook', note: 'One' },
    phones: [{ kind: 'mobile', value: '0100 123 4567' }],
  });
  const more = emptyPerson({
    ...{ first: 'ada', last: 'Brook', company: 'Lab', note: 'Two' },
    phones: [
      { kind: 'home', value: '+201001234567' },
      { kind: 'work', value: '555 1234' },
    ],
  });
  const other = emptyPerson({
    ...{ first: 'Ada', last: 'Brook' },
    phones: [{ kind: 'mobile', value: '0111 999 8888' }],
  });
  const { people, added, changed } = mergeInto([ada], [more, other, more]);
  assert.deepEqual([people.length, added, changed], [2, 1, 1]);
  assert.equal(people[0].first, 'Ada');
  assert.equal(people[0].company, 'Lab');
  assert.equal(people[0].note, 'One\nTwo');
  assert.equal(people[0].phones.length, 2);
  assert.deepEqual(joined(people[0], more), people[0]);
});

test('people are found by any word, by a number, and stand under their letter', () => {
  const list = sorted([
    emptyPerson({ company: '112 Help' }),
    emptyPerson({ first: 'Zoë', last: 'Lake', mails: [{ kind: 'home', value: 'z@example.org' }] }),
    emptyPerson({
      first: 'Émile',
      phones: [{ kind: 'mobile', value: '+20 (100) 123-4567' }],
      mails: [{ kind: 'home', value: 'emile@example.org' }],
    }),
  ]);
  assert.deepEqual(list.map(letterOf), ['#', 'E', 'Z']);
  const names = (words) => findContacts(list, words).map(nameOfPerson);
  assert.deepEqual(names('zoe'), ['Zoë Lake']);
  assert.deepEqual(names('lake zo'), ['Zoë Lake']);
  assert.deepEqual(names('100123'), ['Émile']);
  assert.deepEqual(names('nobody'), []);
  assert.deepEqual(addressesFor(list, 'lak'), [{ name: 'Zoë Lake', address: 'z@example.org' }]);
  assert.deepEqual(addressesFor(list, 'emi').length, 1);
  assert.deepEqual(addressesFor(list, ' '), []);
});

test('the address that is typed is the last one', () => {
  assert.deepEqual(lastAddress('"Lake, Noah" <n@example.org>, ad'), [
    '"Lake, Noah" <n@example.org>,',
    'ad',
  ]);
  assert.deepEqual(lastAddress('ad'), ['', 'ad']);
});

test('a card of a server keeps what was not changed, line by line', () => {
  const text = card(
    'VERSION:3.0',
    'PRODID:-//Apple Inc.//iCloud Web Address Book//EN',
    'N:Lake;Noah;;;',
    'FN:Noah Lake',
    'ORG:Boats;Sales',
    'TEL;type=CELL;type=VOICE;type=pref:+49 30 1',
    'TEL;type=HOME;type=FAX:+49 30 2',
    'item1.EMAIL;type=INTERNET:n@example.org',
    'item1.X-ABLabel:Boat',
    'item2.URL;type=pref:https://example.org',
    'item2.X-ABLabel:_$!<HomePage>!$_',
    'PHOTO;VALUE=uri:https://example.org/p.jpg',
    'X-SOCIALPROFILE;type=chat:x',
    'UID:u1',
    'REV:2020-01-01T00:00:00Z',
  );
  const [person] = readCards(text);
  const lines = (next) => updateCard(text, next).split('\r\n');
  const same = text.split('\r\n').filter((line) => !/^(PRODID|REV)/.test(line));
  assert.deepEqual(lines(person), same);

  const [first, second] = person.phones;
  const next = lines({
    ...{ ...person, first: 'Noa', note: 'Hi', mails: [] },
    phones: [first, { ...second, value: '+49 30 3' }],
  });
  assert.ok(next.includes('N:Lake;Noa;;;') && next.includes('FN:Noa Lake'));
  assert.ok(next.includes('TEL;type=CELL;type=VOICE;type=pref:+49 30 1'));
  assert.ok(next.includes('TEL;TYPE=HOME:+49 30 3') && next.includes('NOTE:Hi'));
  assert.ok(next.includes('ORG:Boats;Sales') && next.includes('X-SOCIALPROFILE;type=chat:x'));
  assert.ok(!next.some((line) => /EMAIL|Boat$|\+49 30 2/.test(line)));
  assert.equal(next.filter((line) => /^(N|FN|UID|VERSION|BEGIN|END)\b/.test(line)).length, 6);
  const [again] = readCards(next.join('\r\n'));
  assert.deepEqual(
    [again.first, again.phones.length, again.note, again.id],
    ['Noa', 2, 'Hi', 'u1'],
  );
  assert.ok(
    !lines({ ...person, photo: 'data:image/png;base64,AA==' })
      .join()
      .includes('uri'),
  );
});

test('groups of an address book are not people', () => {
  assert.ok(isGroupCard(card('VERSION:3.0', 'N:Family', 'X-ADDRESSBOOKSERVER-KIND:group')));
  assert.ok(!isGroupCard(card('VERSION:4.0', 'KIND:individual', 'FN:A')));
});

test('merged cards come apart, and who was added since then stays', () => {
  const [ada, twin, ben] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const merged = [{ id: 'a', phones: ['1'] }, ben];
  const later = { id: 'd' };
  const busy = { id: 'c', company: 'New' };
  assert.deepEqual(apart([merged[0], busy, later], [ada, twin, ben], merged), [
    busy,
    later,
    ada,
    twin,
  ]);
  const online = { id: 'e', book: 'home' };
  const [, back] = apart([ada], [ada, online], [ada]);
  assert.equal(back.book, 'home');
  assert.notEqual(back.id, 'e');
});

test('every card that can be saved is there again, and as it was', () => {
  const place = { kind: 'home', street: '5 Nile St', city: 'Cairo', region: '', code: '' };
  for (const about of [
    { note: 'The key is with the porter' },
    { places: [{ ...place, country: '' }] },
    { links: [{ kind: 'website', value: 'example.org' }] },
    { birthday: '1990-02-03' },
    { phones: [{ kind: 'mobile', value: '+20 100 123 4567' }] },
    { mails: [{ kind: 'home', value: 'noah@example.org' }] },
    { nick: 'Abu Ali' },
  ]) {
    const person = emptyPerson({ id: 'x', ...about });
    assert.deepEqual(readCards(writeCards([person])), [person]);
  }
  assert.deepEqual(readCards(writeCards([emptyPerson({ id: 'x' })])), []);
});
