/** Texts that are put together from a name and words of ours, in the Arabic interface. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import './pretend-page.js';

const kept = new Map();
globalThis.localStorage = {
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => kept.set(key, String(value)),
  removeItem: (key) => kept.delete(key),
};
const file = JSON.parse(await readFile('shell/languages/ar.json', 'utf8'));
const asked = [];
answers['region.language'] = (id) => {
  asked.push(id);
  return id === 'en' ? null : file;
};
Object.assign(globalThis.document, {
  createTreeWalker: () => ({ nextNode: () => null }),
  styleSheets: [],
});
globalThis.Node ??= { TEXT_NODE: 3, ELEMENT_NODE: 1 };

const { runAction } = await import('../shell/src/core/actions.js');
const { initLanguage } = await import('../shell/src/core/language.js');
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { answerLetter, letterFor } = await import('../shell/src/data/invitations.js');
await new Promise((resolve, reject) => {
  initLanguage(resolve, reject);
  setPref('language', 'ar');
});

test('the system is told the language at every start, also English', () => {
  // The page before the desktop, which asks for the password, has its language from there.
  assert.deepEqual(asked, ['en', 'ar']);
});

const noor = { name: 'Noor', address: 'noor@example.org', answer: '' };
const event = {
  ...{ id: 1, uid: 'one', title: 'lunch with Sam', date: '2026-01-05', start: 600, end: 660 },
  ...{ repeat: 'weekly', zone: 'Africa/Cairo', people: [noor], sequence: 0 },
  organizer: { name: 'Sam', address: 'sam@example.com' },
};

test('a letter about an event is not half in English', () => {
  const { subject, text } = letterFor({ method: 'REQUEST', events: [event], isNew: true });
  assert.equal(subject, 'دعوة: lunch with Sam');
  assert.match(text, /^أنت مدعو إلى هذا الحدث\./);
  assert.match(text, /هذا الحدث متكرر\./);
  for (const answer of ['yes', 'maybe', 'no']) {
    const letter = answerLetter([event], noor, answer);
    assert.match(letter.subject, /^[^a-z]+: lunch with Sam$/i);
    assert.doesNotMatch(letter.text, /coming|repeats/);
    assert.match(letter.text, /Noor/);
  }
});

test('the title of the information about a file is in Arabic', async () => {
  const { info } = await import('../shell/src/apps/info.js');
  const { findByPath } = await import('../shell/src/data/folders.js');
  const { findHome } = await import('../shell/src/data/home-files.js');
  await findHome();
  info.init();
  runAction('info:show', await findByPath('Documents/Plan.odt'));
  assert.equal(info.render().title, 'معلومات Plan.odt');
});

test('a new automation has an Arabic name', async () => {
  const { automations } = await import('../shell/src/apps/automations.js');
  automations.init();
  await runAction('automations:new');
  assert.equal(prefs.automations.at(-1).name, 'أتمتة جديدة');
});

test('a name that a person gave is not translated in a menu', async () => {
  const { playlistMenu } = await import('../shell/src/apps/music.js');
  const { files } = await import('../shell/src/apps/files.js');
  setPref('playlists', [{ id: 1, name: 'Music', songs: [] }]);
  setPref('recentFolders', ['~/Documents/Pictures']);
  assert.match(playlistMenu(['a.mp3']), /<span translate="no">Music</);
  const rows = JSON.stringify(files.menus()).replaceAll('\\"', '"');
  assert.match(rows, /<span translate="no">Pictures</);
  // Our own words in the same menu are.
  assert.match(playlistMenu(['a.mp3']), /<span>New Playlist…</);
});

test('so are phones, mailboxes and desktops that somebody named', async () => {
  const own = (html, name) => html.includes(`<span translate="no">${name}<`);
  const { app } = await import('../shell/src/apps/phone-state.js');
  const { sendRows } = await import('../shell/src/apps/phone-share.js');
  const link = { id: 'p', name: 'Home', kind: 'phone', linked: true, near: true };
  app.data = {
    ...{ asks: [], moves: [] },
    devices: [{ ...link, bluetooth: false, off: [], can: ['files'], battery: null, talk: {} }],
  };
  assert.ok(own(sendRows(['a.txt']), 'Home'));
  const { phone } = await import('../shell/src/apps/phone.js');
  Object.assign(app, { page: 'device', device: 'p' });
  const { sidebar: devices, heading, body } = phone.render();
  for (const part of [devices, heading, body]) assert.match(part, /<(b|h2) dir="auto">Home</);

  const { nameSpace, spaces } = await import('../shell/src/shell/spaces.js');
  const { deskItems } = await import('../shell/src/shell/snap.js');
  assert.ok(!own(deskItems('files'), 'Desktop 1'), 'this one is ours');
  nameSpace(spaces[0].id, 'Work');
  assert.ok(own(deskItems('files'), 'Work'));

  const { mail } = await import('../shell/src/apps/mail.js');
  const box = { unread: 0, delimiter: '/' };
  Object.assign(answers, {
    'mail.accounts': () => [{ id: 'a@example.org', address: 'a@example.org', name: 'A' }],
    'mail.boxes': () => [
      { ...box, name: 'INBOX', role: 'inbox', title: 'INBOX' },
      { ...box, name: 'Family', role: null, title: 'Family' },
    ],
    'mail.list': () => ({ items: [], count: 0, more: false }),
  });
  globalThis.window ??= globalThis;
  // Mail looks for new letters now and then, which must not keep the test waiting.
  const { setInterval, setTimeout } = globalThis;
  globalThis.setInterval = () => 0;
  globalThis.setTimeout = (...about) => setTimeout(...about).unref();
  mail.init();
  await runAction('mail:box', JSON.stringify({ account: 'a@example.org', box: 'Family' }));
  await runAction('mail:refresh');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const { Mailbox } = mail.menus().afterView;
  assert.ok(own(Mailbox, 'Family') && !own(Mailbox, 'Inbox'));
  const { sidebar } = mail.render();
  assert.match(sidebar, /<span dir="auto">Family</);
  assert.match(sidebar, /<span>Inbox</);
  Object.assign(globalThis, { setInterval, setTimeout });
});

test('the icon of Calendar shows each day in Arabic', async () => {
  const { appArt } = await import('../shell/src/art/app-art.js');
  const { appIcon } = await import('../shell/src/art/icons.js');
  const { arabicDays } = await import('../shell/src/art/arabic-days.js');
  const { t } = await import('../shell/src/core/language.js');
  const { Date } = globalThis;
  const colors = { ink: '#000', shade: '#000', side: '#000', face: ['#fff', '#eee'] };
  for (let day = 20; day < 27; day++) {
    globalThis.Date = class extends Date {
      constructor(...about) {
        super(...(about.length ? about : [2026, 11, day, 12]));
      }
    };
    const name = t(new globalThis.Date().toLocaleString('en', { weekday: 'short' }));
    assert.ok(appArt.calendar(colors).includes(arabicDays[name][1]), name);
  }
  // The picture is kept for the day, but not over another language.
  const arabic = appIcon('calendar');
  setPref('language', 'en');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.notEqual(appIcon('calendar'), arabic);
  globalThis.Date = Date;
});
