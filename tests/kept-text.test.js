/** The Text Editor: unsaved text that cannot come back is named, and not left out in silence. */
import { answers } from './pretend-home.js';
import { drawn } from './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const rest = () => new Promise((resolve) => setTimeout(resolve, 60));
/** The events of the bridge. */
const events = {};
globalThis.host.on = (event, listener) => (events[event] = listener);
const place = '~/.local/share/universal-os/text-editor/9.json.damaged';
const { editor } = await import('../shell/src/apps/editor.js');
const { setAppRenderer } = await import('../shell/src/shell/windows.js');
setAppRenderer(() => editor.render());
/** The desktop starts, or a folder with a password opens. */
const start = async (begin = () => events.vault({ opened: 'Work' })) => {
  drawn.length = 0;
  begin();
  await rest();
  return drawn.join('');
};

test('a damaged text is told once, with its place, and the others come back', async () => {
  answers['text.kept'] = () => [
    { id: 8, name: 'Letter', text: 'Dear Nour' },
    { damaged: place, why: 'It is damaged' },
  ];
  const page = await start(() => editor.init());
  assert.ok(page.includes('Unsaved text could not be restored') && page.includes(place));
  assert.ok(editor.render().body.includes('Dear Nour'));
  assert.ok(!(await start()).includes('Unsaved text could not be restored'));
});

test('kept texts that cannot be asked for are not taken for none', async () => {
  answers['text.kept'] = () => {
    throw new Error('The system does not answer');
  };
  assert.ok((await start()).includes('The system does not answer'));
});
