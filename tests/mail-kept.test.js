import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lettersAgain, newDraft } from '../shell/src/data/mail.js';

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
