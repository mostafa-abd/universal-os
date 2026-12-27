import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeDictionary } from '../shell/src/core/language.js';
import { folders } from '../shell/src/data/folders.js';
import { isGivenItem, isGivenPlace, nameTag } from '../shell/src/data/given-names.js';

const item = (name, kind = 'folder', more = {}) => ({ id: 1, name, kind, path: name, ...more });

test('a folder with a name of the person stays as it was written, also when it is a word we know', () => {
  assert.equal(isGivenItem(item('Notes')), true);
  assert.equal(isGivenItem(item('Report.pdf', 'pdf')), true);
  assert.match(nameTag('span', item('Notes'), 'Notes'), /^<span dir="auto" translate="no">Notes</);
});

test('names of the system are translated', () => {
  assert.equal(isGivenItem(item('Documents', 'folder', { target: 'documents' })), false);
  assert.equal(isGivenItem(item('Screenshots', 'folder', { path: 'Pictures/Screenshots' })), false);
  assert.equal(isGivenItem(item('Screenshots', 'folder', { path: 'Desktop/Screenshots' })), true);
  assert.equal(isGivenItem(item('Files', 'app')), false);
  assert.equal(nameTag('b', item('Files', 'app'), 'Files'), '<b>Files</b>');
  const way = { target: 'documents', alias: true };
  assert.equal(isGivenItem(item('Documents', 'folder', way)), false);
  assert.equal(isGivenItem(item('Papers', 'folder', way)), true);
  assert.equal(isGivenPlace('documents'), false);
  assert.equal(isGivenPlace('trash'), false);
});

test('a place of the person is one that was made', () => {
  folders['folder-900'] = { name: 'Games', items: [], path: 'Games' };
  assert.equal(isGivenPlace('folder-900'), true);
  delete folders['folder-900'];
});

test('the way to a file only translates the folders of the system', () => {
  const look = makeDictionary('ar', {
    Home: 'المنزل',
    Pictures: 'الصور',
    Screenshots: 'لقطات الشاشة',
    Notes: 'الملاحظات',
  });
  assert.equal(look('Pictures › Screenshots'), 'الصور › لقطات الشاشة');
  assert.equal(look('Home › Notes'), 'المنزل › Notes');
});
