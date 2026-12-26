/** What was just put into Templates is in the menu that is opened next. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { node } from './pretend-page.js';

const { newFileMenu } = await import('../shell/src/apps/file-new.js');

test('a new template comes into the menu that is open', async () => {
  answers['files.templates'] = () => [{ name: 'Letter.docx', kind: 'file' }];
  let html;
  const row = node({ dataset: { value: 'text=desktop' } });
  const holder = node({
    content: node({ querySelector: () => row }),
    set innerHTML(next) {
      html = next;
    },
  });
  globalThis.document.querySelectorAll = (selector) => (selector === 'template' ? [holder] : []);
  globalThis.document.querySelector = () => null;
  newFileMenu('desktop');
  await new Promise((done) => setTimeout(done, 20));
  assert.match(html, /template=desktop=Letter\.docx/);
});
