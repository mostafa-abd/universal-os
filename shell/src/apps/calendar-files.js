/** Events that come out of a file, and that go into one. */
import { registerActions, runAction } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { dateText } from '../core/region.js';
import { apart, freshId, joined } from '../core/series.js';
import { call, system } from '../core/system.js';
import {
  allCalendars,
  calendarOf,
  isReadOnly,
  keepEvents,
  openCalendars,
  ownEvents,
  saveCalendar,
  withUids,
} from '../data/calendars.js';
import { eventsFrom, readCalendar, writeCalendar } from '../data/event-files.js';
import { placeOfKind } from '../data/places.js';
import { createFile, startFolders, replacing } from '../data/text-files.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { openWindow } from '../shell/windows.js';
import { chooseFile, chooseTarget } from './file-dialog.js';

/** What waits for the answer whether it comes into the calendar: { name, color, events } */
let waiting = null;

const dayName = (date) =>
  dateText(new Date(`${date}T12:00`), { day: 'numeric', month: 'short', year: 'numeric' });

/** Events that are in the calendar already come from the same file, or from an older one of it. */
function sameOnes(events) {
  const uids = new Set(events.map(({ uid }) => uid).filter(Boolean));
  return ownEvents().filter((event) => event.uid && uids.has(event.uid) && !isReadOnly(event));
}

/** Asks whether the events of a text come into the calendar, and into which one. */
export function askForEvents(text) {
  const { name, color } = readCalendar(text);
  const events = eventsFrom(text);
  if (!events.length) throw new Error('There are no events in this file that Calendar can keep.');
  waiting = { name, color, events };
  const rows = events.filter(({ was }) => !was);
  const shown = rows.length ? rows : events;
  const list = shown
    .slice(0, 5)
    .map(({ title, date }) => `<li><span dir="auto">${esc(title)}</span> · ${dayName(date)}</li>`);
  const more = shown.length > 5 ? `<li>and ${shown.length - 5} more</li>` : '';
  const what = shown.length > 1 ? `${shown.length} events` : 'this event';
  const isNew = name && !allCalendars().some((one) => one.name === name);
  const options = openCalendars().map(
    (one) =>
      `<option value="${esc(one.id)}" dir="auto" ${one.name === name ? 'selected' : ''}>${esc(one.name)}</option>`,
  );
  if (isNew)
    options.push(
      `<option value="" ${shown.length > 1 ? 'selected' : ''}>New: ${esc(name)}</option>`,
    );
  const known = sameOnes(events).length;
  const note = known
    ? '<p>Some of them are already in Calendar. They will be updated from the file.</p>'
    : '';
  openLayer(
    `<form class="dialog event-dialog event-import glass thick" data-form="calendar-import" role="dialog" aria-label="Add to Calendar"><h2>Add ${what} to Calendar?</h2><ul class="found-events">${list.join('')}${more}</ul>${note}<label>Calendar<span class="select"><select name="calendar">${options.join('')}</select>${symbol('select', 2.2)}</span></label><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Add</button></div></form>`,
    { dim: true },
  );
}

/** Ids for events that come in together. */
export function idsFrom(events) {
  let next = freshId(events) - 1;
  // A second import within the same moment has to count on from the first one.
  return () => {
    do next++;
    while (events.some(({ id }) => id === next));
    return next;
  };
}

/** Puts events into a calendar. Those with a `uid` that is there already take their place. */
export function takeIn(events, calendar) {
  const gone = new Set(sameOnes(events));
  const kept = ownEvents().filter((event) => !gone.has(event));
  const news = joined(
    events.map((event) => ({ ...event, calendar })),
    idsFrom(ownEvents()),
  );
  keepEvents([...kept, ...news]);
  return news;
}

export const importForm = {
  submit(form) {
    if (!waiting) return;
    const { name, color, events } = waiting;
    waiting = null;
    closeLayer();
    const id = form.elements.calendar.value;
    takeIn(events, id || saveCalendar({ name, color: color || '#5b626a' }));
    openWindow('calendar');
  },
};

async function chooseImport() {
  if (!system)
    return notify('calendar', 'Not possible here', 'Files are only available on the computer.');
  const path = await chooseFile(
    'Downloads',
    'Choose a Calendar File',
    /\.(ics|ical|ifb|icalendar)$/i,
  );
  if (path) await askForFile(path);
}

const fail = ({ message }) => notify('calendar', 'The file was not opened', message);
export const askForFile = async (path) => askForEvents(await call('calendar.read', path));

/* ---------- Export ---------- */

async function save(events, name, about = {}) {
  if (!events.length)
    return notify('calendar', 'Nothing to export', 'There are no events in this calendar.');
  const plain = name
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80);
  const target = await chooseTarget(
    system ? placeOfKind('documents') : startFolders()[0].path,
    `${plain || 'Calendar'}.ics`,
    [['.ics', null, '']],
    { isExact: true },
  );
  if (!target) return;
  try {
    const text = writeCalendar(events, about);
    const { path } = await replacing(target, () => createFile(target.folder, target.name, text));
    notify('calendar', 'The calendar file was saved', path, {
      actions: [['show', 'Show in Files']],
      act: () => runAction('files:show-path', path),
    });
  } catch ({ message }) {
    notify('calendar', 'The file was not saved', message);
  }
}

/** The events with the names that they keep in every file. */
function ready() {
  const before = ownEvents();
  const events = withUids(before);
  if (events.some((event, i) => event !== before[i])) keepEvents(events);
  return apart(events);
}

function exportOne(id) {
  const all = ready();
  const event = all.find((one) => String(one.id) === String(id));
  if (event)
    save(
      all.filter((one) => one === event || one.of === event.id),
      event.title,
    );
}

function exportCalendar(id) {
  const about = allCalendars().find((one) => one.id === id);
  if (about)
    save(
      ready().filter((event) => calendarOf(event).id === id),
      about.name,
      about,
    );
}

export function initCalendarFiles() {
  registerActions({
    'calendar:import-ask': () => chooseImport().catch(fail),
    'calendar:export-one': (id) => {
      closeLayer();
      exportOne(id);
    },
    'calendar:export-calendar': exportCalendar,
    'calendar:export-all': () => save(ready(), 'Calendar'),
  });
}
