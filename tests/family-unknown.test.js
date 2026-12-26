/** Settings > Screen Time: limits that cannot be read are not shown as "no limits". */
import { answers, calls } from './pretend-home.js';
import './pretend-page.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.location = { search: '?installed=yes' };
const { runAction } = await import('../shell/src/core/actions.js');
const { familyPane, initFamilyPane, openFamilyPane } =
  await import('../shell/src/apps/family-pane.js');
initFamilyPane();
const rest = () => new Promise((resolve) => setTimeout(resolve, 10));

const rules = {
  ...{ day: null, free: null, weekend: [], rest: null, apps: {}, store: true },
  ...{ mode: 'off', sites: [], safe: false },
};
const lina = {
  ...{ user: 'lina', name: 'Lina', uid: 1001, guest: false, rules, unknown: true },
  ...{ days: {}, left: 0, today: '2026-12-27', on: false, apps: [] },
};

test('the parent sees that the limits are unknown, and can choose them again', async () => {
  answers['family.list'] = () => [structuredClone(lina)];
  answers['family.set'] = () => null;
  await openFamilyPane();
  assert.ok(familyPane().includes('the limits cannot be read'));
  runAction('family:open', 'lina');
  assert.ok(familyPane().includes('The limits of this account cannot be read'));
  runAction('family:again');
  await rest();
  const [, user, sent] = calls.find(([name]) => name === 'family.set');
  assert.deepEqual([user, sent.store, sent.day], ['lina', true, null]);
});

test('a list that does not come is told', async () => {
  answers['family.list'] = () => {
    throw new Error('The keeper does not answer');
  };
  await openFamilyPane();
  assert.ok(familyPane().includes('The keeper does not answer'));
});
