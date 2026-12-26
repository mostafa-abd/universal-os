import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const code = (await readFile(new URL('../system/src/host.js', import.meta.url), 'utf8'))
  .replace('PAGE', '"file:///shell"')
  .replace('SAVED', '{}');

/** A page of the shell with its host. `sent` is what the bridge hears. */
function page() {
  const sent = [];
  const context = vm.createContext({ location: { href: 'file:///shell/index.html' }, Date });
  Object.assign(context, { uosSend: (text) => sent.push(JSON.parse(text)) });
  context.window = context.top = context;
  vm.runInContext(code, context);
  return { sent, call: context.host.call, receive: context.uosReceive };
}

test('an answer to the page from before is not taken for one of the new page', async () => {
  const old = page();
  old.call('files.transfer', {});
  await wait(20);
  const next = page();
  let answer = null;
  const asked = next.call('files.list', '').then((value) => (answer = value));
  next.receive('answer', old.sent[0][0], { made: [] });
  await wait(1);
  assert.equal(answer, null);
  next.receive('answer', next.sent[0][0], ['Plan.txt']);
  await asked;
  assert.deepEqual(answer, ['Plan.txt']);
});
