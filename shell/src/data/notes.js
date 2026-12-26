/**
 * The notes: { id, text, format, folder, pinned, made, changed, deleted }. Older ones have only an
 * id and a text, and stay as they are until somebody writes in them. A locked one has `locked`, and
 * its text is only the first line. See note-lock.js.
 */
import { picturesIn, plainLines } from '../core/note-text.js';
import { dateText, momentText, timeText } from '../core/region.js';

const DAY = 24 * 60 * 60_000;
/** So many days a deleted note can come back. */
export const KEPT_DAYS = 30;

export const wordsOf = (note) =>
  plainLines(note)
    .map((line) => line.replace(/^ *(?:[•☐☑] |\d+\. )/, '').trim())
    .filter(Boolean);
export const titleOf = (note) => wordsOf(note)[0] ?? 'New Note';
export const summaryOf = (note) =>
  note.locked
    ? 'Locked'
    : (wordsOf(note)[1] ?? (picturesIn(note).length ? 'Picture' : 'No additional text'));
/** A locked note without a title can still have a text. */
export const isEmpty = (note) => !note.locked && !note.text.trim();

/** The next free number of a list. */
export const newId = (list) => Math.max(0, ...list.map(({ id }) => id)) + 1;

/** Those that belong to `place`: "all", "deleted", or the number of a folder, 0 for none. */
export function notesIn(notes, place, folders) {
  if (place === 'deleted') return notes.filter((note) => note.deleted);
  const alive = notes.filter((note) => !note.deleted);
  if (place === 'all') return alive;
  const known = new Set(folders.map(({ id }) => id));
  return alive.filter((note) => (known.has(note.folder) ? note.folder : 0) === place);
}

/** `held` is the note that somebody writes in. It stays when the words are not in it any more. */
export function findNotes(notes, wanted, held = null) {
  const words = wanted.toLowerCase().split(/\s+/).filter(Boolean);
  return notes.filter((note) => {
    if (note.id === held) return true;
    const text = plainLines(note).join('\n').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The newest first. Notes without a date come last, in the order that they have. */
export const byDate = (notes) =>
  [...notes].sort((a, b) => (b.deleted ?? b.changed ?? 0) - (a.deleted ?? a.changed ?? 0));

const dayOf = (time) => new Date(time).setHours(0, 0, 0, 0);
const daysAgo = (time, now) => Math.round((dayOf(now) - dayOf(time)) / DAY);

function groupOf(note, now) {
  if (note.pinned && !note.deleted) return 'Pinned';
  const time = note.deleted ?? note.changed;
  if (!time) return 'Earlier';
  const days = daysAgo(time, now);
  if (days < 1) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'Previous 7 Days';
  if (days < 30) return 'Previous 30 Days';
  return dateText(new Date(time), { month: 'long', year: 'numeric' });
}

/** [[title, notes]], the pinned ones first. */
export function grouped(notes, now = Date.now()) {
  const groups = new Map([['Pinned', []]]);
  for (const note of byDate(notes)) {
    const name = groupOf(note, now);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(note);
  }
  return [...groups].filter(([, list]) => list.length);
}

/** "4:15 PM", "Yesterday", "Monday" or "12/3/26", as short as it can be. */
export function shortDate(time, now = Date.now()) {
  if (!time) return '';
  const days = daysAgo(time, now);
  const as = (how) => dateText(new Date(time), how);
  if (days < 1) return timeText(new Date(time));
  if (days === 1) return 'Yesterday';
  if (days < 7) return as({ weekday: 'long' });
  return as({ month: 'numeric', day: 'numeric', year: '2-digit' });
}

export const longDate = (time) => (time ? momentText(new Date(time), 'long') : '');

/** Notes that were deleted long ago: { notes, gone }. */
export function withoutOld(notes, now = Date.now()) {
  const isGone = ({ deleted }) => deleted && now - deleted > KEPT_DAYS * DAY;
  const gone = notes.filter(isGone);
  return { notes: gone.length ? notes.filter((note) => !isGone(note)) : notes, gone };
}

const allPictures = (note) => (note.locked ? (note.locked.pictures ?? []) : picturesIn(note));

/** Pictures that no other note shows. */
export function freePictures(gone, notes) {
  const used = new Set(notes.flatMap(allPictures));
  return [...new Set(gone.flatMap(allPictures))].filter((name) => !used.has(name));
}
