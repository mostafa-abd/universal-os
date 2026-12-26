/** Files: the change to Columns while a folder is chosen. */
import './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './pretend-page.js';

const { runAction } = await import('../shell/src/core/actions.js');
const { files } = await import('../shell/src/apps/files.js');
const { folders, refOf, refreshFolders } = await import('../shell/src/data/folders.js');
files.init();
const rest = () => new Promise((resolve) => setTimeout(resolve, 60));

test('columns show what is in the folder that was chosen', async () => {
  await refreshFolders('home', 'documents');
  await runAction('files:view', 'icons');
  await runAction('files:go', 'documents');
  await rest();
  const work = folders.documents.items.find(({ name }) => name === 'Work');
  await runAction('files:pick', refOf('documents', work));
  await rest();
  assert.equal(files.render('files').title, 'Documents');
  await runAction('files:view', 'columns');
  await rest();
  assert.equal(files.render('files').title, 'Work');
});
