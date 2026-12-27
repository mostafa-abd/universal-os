/** Reading a folder with very many pictures: as seldom as possible. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const waiting = [];
let focus = null;
globalThis.addEventListener = (event, listener) => event === 'focus' && (focus = listener);
const answers = {
  'files.collect': () => new Promise((resolve) => waiting.push(resolve)),
  'files.home': () => ({ path: '/home/mona' }),
};
globalThis.host = {
  system: true,
  on() {},
  call: async (name, ...args) => answers[name]?.(...args) ?? null,
};
const { library } = await import('../shell/src/data/library.js');
const rest = () => new Promise((resolve) => setTimeout(resolve, 5));

test('a folder is not read twice at the same time, and not while nobody looks at it', async () => {
  let isOpen = true;
  const pictures = library('Pictures', 'picture', () => {});
  pictures.follow(() => isOpen);
  pictures.need();
  await rest();
  // Somebody goes back and forth between two windows while 50,000 pictures are read.
  for (let at = 0; at < 5; at++) focus();
  await rest();
  assert.equal(waiting.length, 1);
  waiting[0]([{ path: 'Pictures/Old.png' }]);
  await rest();
  // Once more after that, because something can have changed meanwhile.
  assert.equal(waiting.length, 2);
  const last = pictures.refresh();
  waiting[1]([]);
  await rest();
  waiting[2]([{ path: 'Pictures/New.png' }]);
  await last;
  assert.equal(pictures.state.items[0].path, 'Pictures/New.png');
  // The window is closed. Whoever opens it again reads them then.
  isOpen = false;
  focus();
  await rest();
  assert.equal(waiting.length, 3);
});
