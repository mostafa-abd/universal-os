/** The places of the icons on the desktop, when its folder cannot be read for a moment. */
import { answers, root } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './pretend-page.js';

const { prefs } = await import('../shell/src/core/prefs.js');
const { folders, refreshFolders } = await import('../shell/src/data/folders.js');
const { renderDesktopIcons } = await import('../shell/src/shell/desktop.js');

test('icons keep their places when the folder could not be read once', async () => {
  root.items.Desktop.items = { 'a.txt': { bytes: 1 }, 'b.txt': { bytes: 1 } };
  prefs.desktopPlaces = {
    screens: { '1200x800': { 'file:a.txt': [400, 300], 'file:b.txt': [600, 500] } },
    last: '1200x800',
  };
  await refreshFolders('desktop');
  renderDesktopIcons();
  const kept = structuredClone(prefs.desktopPlaces.screens['1200x800']);
  assert.ok(kept['file:a.txt'] && kept['file:b.txt']);
  const list = answers['files.list'];
  answers['files.list'] = () => {
    throw new Error('It takes too long');
  };
  await refreshFolders('desktop');
  assert.ok(folders.desktop.error);
  renderDesktopIcons();
  answers['files.list'] = list;
  await refreshFolders('desktop');
  renderDesktopIcons();
  assert.deepEqual(prefs.desktopPlaces.screens['1200x800'], kept);
});
