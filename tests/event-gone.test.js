/** An event that its account deleted while somebody was changing it. */
import './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { found, node } from './pretend-page.js';

const { runAction } = await import('../shell/src/core/actions.js');
const { prefs, setPref } = await import('../shell/src/core/prefs.js');
const { calendar } = await import('../shell/src/apps/calendar.js');
const { submitEvent } = await import('../shell/src/apps/event-dialog.js');
calendar.init();

const field = (value) => ({ value, checked: false });
found['.event-form'] = node({ elements: { allDay: field('') } });
const form = (title, repeat = 'never') => ({
  ...node(),
  elements: Object.fromEntries(
    Object.entries({
      ...{ title, place: '', notes: 'Bring the plan', link: '', invite: '' },
      ...{ date: '2026-12-23', last: '2026-12-23', start: '10:00', end: '11:00' },
      ...{ allDay: '', calendar: 'Home', repeat, every: '1', unit: 'weekly' },
      ...{ ends: 'never', until: '', count: '' },
    }).map(([name, value]) => [name, field(value)]),
  ),
});
const event = { id: 5, uid: 'a@b', title: 'Old', date: '2026-12-23', start: 540, end: 600 };

test('what was written about an event that was deleted meanwhile is kept', async () => {
  setPref('events', [{ ...event, repeat: 'never', calendar: 'Home' }]);
  await runAction('calendar:edit', '5');
  setPref('events', []);
  submitEvent(form('New title'));
  const [kept, ...more] = prefs.events;
  assert.deepEqual([kept?.title, kept?.notes, kept?.start], ['New title', 'Bring the plan', 600]);
  assert.ok(!more.length && kept.id !== 5 && kept.uid !== 'a@b');
});

test('so is one day of a row, and only this day', async () => {
  setPref('events', [{ ...event, repeat: 'weekly', calendar: 'Home' }]);
  await runAction('calendar:edit', '5 2026-12-23');
  submitEvent(form('New title', 'weekly'));
  setPref('events', []);
  await runAction('calendar:scope', 'one');
  assert.deepEqual(
    prefs.events.map(({ title, repeat }) => [title, repeat]),
    [['New title', 'never']],
  );
});

test('the event waits below the question which days are meant', async () => {
  const overlays = await import('../shell/src/shell/overlays.js');
  const page = [];
  const dialog = () => ({ ...node(), className: 'dialog', getAttribute: () => page.length });
  // As much of a layer as these two dialogs need.
  const layer = node({ classList: { contains: () => true, toggle() {}, add() {} } });
  Object.defineProperty(layer, 'innerHTML', {
    set(html) {
      page.splice(0, page.length, ...(html ? [Object.assign(dialog(), { html })] : []));
      layer.childNodes = [...page];
    },
  });
  layer.hidden = true;
  layer.replaceChildren = (...list) => {
    page.splice(0, page.length, ...list.filter(({ html }) => html));
  };
  found['#layer'] = layer;
  Object.defineProperty(found, '#layer > .dialog', { get: () => page[0] ?? null });
  Object.defineProperty(found, '#layer > form', {
    get: () => (page[0]?.html.startsWith('<form') ? page[0] : null),
  });
  const { createElement } = globalThis.document;
  globalThis.document.createElement = () => {
    const place = node();
    place.append = (...list) => (place.childNodes = list);
    place.contains = (one) => place.childNodes.includes(one);
    place.querySelector = () => place.childNodes[0];
    return place;
  };
  setPref('events', [{ ...event, repeat: 'weekly', calendar: 'Home' }]);
  await runAction('calendar:edit', '5 2026-12-23');
  const [asked] = page;
  Object.assign(asked, form('New title', 'weekly'), { html: asked.html });
  submitEvent(asked);
  assert.match(page[0].html, /Change which events/);
  // Escape, Cancel, or a window that opens.
  overlays.closeLayer();
  assert.equal(page[0], asked, 'with everything that was typed');
  submitEvent(asked);
  await runAction('calendar:scope', 'one');
  assert.ok(!overlays.layerIsOpen());
  assert.ok(prefs.events.some(({ title }) => title === 'New title'));
  globalThis.document.createElement = createElement;
});
