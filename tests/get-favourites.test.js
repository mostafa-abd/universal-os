/** "Get" for all favourites at once, when two of them are programs for Windows. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawn } from './pretend-page.js';

const { runAction } = await import('../shell/src/core/actions.js');
const { setPref } = await import('../shell/src/core/prefs.js');
const { store } = await import('../shell/src/apps/store.js');
store.init();

const rest = () => new Promise((resolve) => setTimeout(resolve, 60));

test('one question is for all programs that need Windows support', async () => {
  const programs = ['Notepad++', 'Paint.NET'].map((name) => ({
    ...{ id: `winget-${name}.${name}`, name, source: 'windows', about: '', size: '' },
  }));
  Object.assign(answers, {
    'wine.status': () => ({ installed: false, download: 2e8, disk: 1e9 }),
  });
  setPref('favourites', Object.fromEntries(programs.map((app) => [app.id, app])));
  await runAction('store:get-all');
  await rest();
  const questions = drawn.filter((html) => html.includes('windows:program-first'));
  assert.equal(questions.length, 1);
  for (const { id, name } of programs)
    assert.ok(questions[0].includes(id) && questions[0].includes(name), id);
});
