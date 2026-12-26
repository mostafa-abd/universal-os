import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lettersAgain, markFor, newDraft } from '../shell/src/data/mail.js';

const place = { box: 'Drafts', uid: 7 };
const files = [
  { ...place, part: '2', name: 'there.pdf', size: 1 },
  { path: 'Documents/here.pdf', name: 'here.pdf', size: 1 },
];
const draft = newDraft({ subject: 'Plan', text: 'Long text', files, draft: place });
const kept = [{ account: 'a@example.org', draft, answered: { box: 'INBOX', uid: 3 } }];

test('a letter that no server has comes back after a restart', () => {
  assert.deepEqual(lettersAgain(kept, ['b@example.org', 'a@example.org']), [
    { ...kept[0], wasSent: false },
  ]);
  const [sent] = lettersAgain([{ ...kept[0], wasSent: true }], ['a@example.org']);
  assert.ok(sent.wasSent, 'nobody sends it twice without a word');
});

test('it waits without an account, and goes to another one when its own is gone', () => {
  assert.deepEqual(lettersAgain(kept, []), []);
  const [letter] = lettersAgain(kept, ['b@example.org']);
  assert.deepEqual([letter.account, letter.answered], ['b@example.org', null]);
  assert.deepEqual([letter.draft.text, letter.draft.draft], ['Long text', null]);
  assert.deepEqual(
    letter.draft.files.map(({ name }) => name),
    ['here.pdf'],
  );
});

test('only the account that got a letter gives it the mark of an answered one', () => {
  const answered = { account: 'a@example.org', box: 'INBOX', uid: 3 };
  assert.deepEqual(markFor(answered, 'a@example.org'), { box: 'INBOX', uid: 3 });
  assert.equal(markFor(answered, 'b@example.org'), null, 'its letter 3 is another one');
  assert.equal(markFor(null, 'a@example.org'), null);
});
