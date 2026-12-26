/**
 * What the search finds in the apps that keep things of the user: events, reminders, notes and
 * contacts. Every row is { app, title, detail, action, value }.
 */
import { isOver } from '../core/events.js';
import { plainLines } from '../core/note-text.js';
import { prefs } from '../core/prefs.js';
import { dateText } from '../core/region.js';
import { summaryOf, titleOf } from './notes.js';
import { fold } from './searches.js';

const list = (key) => (Array.isArray(prefs[key]) ? prefs[key] : []);
const dayName = (date) =>
  dateText(new Date(`${date}T12:00`), {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
const today = (now) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');

/** Coming events first, the next one at the top, then the ones that are over. */
function events(now) {
  const start = today(now);
  const all = list('events').filter(({ title, date }) => title && date);
  const over = new Set(all.filter((one) => isOver(one, start)));
  return [
    ...all.filter((one) => !over.has(one)).sort((a, b) => a.date.localeCompare(b.date)),
    ...[...over].sort((a, b) => b.date.localeCompare(a.date)),
  ].map(({ id, title, date, place = '', notes = '' }) => ({
    app: 'calendar',
    title,
    detail: `Event · ${dayName(date)}`,
    action: 'calendar:edit',
    value: String(id),
    words: `${title}\n${place}\n${notes}`,
  }));
}

const notes = () =>
  list('notes')
    .filter((note) => !note.deleted)
    .map((note) => ({
      app: 'notes',
      title: titleOf(note).slice(0, 120),
      detail: note.locked ? 'Locked note' : `Note · ${summaryOf(note).slice(0, 80)}`,
      action: 'notes:open',
      value: String(note.id),
      // Only the first line of a locked note can be read by everybody.
      words: note.locked ? titleOf(note) : plainLines(note).join('\n'),
    }));

const reminders = () =>
  list('reminders').map(({ text = '', done }) => ({
    app: 'reminders',
    title: text,
    detail: done ? 'Reminder · Completed' : 'Reminder',
    action: 'reminders:list',
    value: done ? 'done' : 'all',
    words: text,
  }));

/** Things that have all the words, those with the words in their title first. */
export function findOwn(words, now = new Date(), most = 4) {
  const wanted = words.map(fold).filter(Boolean);
  if (!wanted.length) return [];
  const has = (text) => {
    const folded = fold(text);
    return wanted.every((word) => folded.includes(word));
  };
  const found = [...events(now), ...reminders(), ...notes()].filter((one) => has(one.words));
  return [
    ...found.filter((one) => has(one.title)),
    ...found.filter((one) => !has(one.title)),
  ].slice(0, most);
}
