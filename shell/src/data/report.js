/**
 * Reports of problems. The computer writes what it knows, without names and places, see
 * system/src/report.rs. Nothing goes anywhere before the person has seen it and chose a way.
 */

/** Where problems are collected. Everybody can read there. */
export const ISSUES = 'https://github.com/mostafa-abd/universal-os/issues/new';
/** Where a report can be sent as a letter. While it is empty, that way is not offered. */
export const REPORT_MAIL = '';
/** GitHub refuses addresses that are much longer. */
const LONGEST = 7000;
const DAY = 86400;

/** What is said when a program stopped by itself. */
const stopped = {
  computer: 'The computer stopped without being shut down',
  desktop: 'The desktop stopped unexpectedly',
  lock: 'The screen lock stopped unexpectedly',
  overlay: 'The notifications on the screen stopped unexpectedly',
  mail: 'Mail stopped unexpectedly',
  phone: 'Phone stopped unexpectedly',
  player: 'The player stopped unexpectedly',
};
export const titleOfStop = (program) =>
  stopped[program] ?? 'A part of the system stopped unexpectedly';

/** The title of the report: what stopped, or the first line that the person wrote. */
export function titleOf(program, words) {
  if (program) return stopped[program] ?? `${program} stopped unexpectedly`;
  const [line] = words.trim().split('\n');
  if (!line) return 'A problem';
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}

/** The whole report: what the person wrote, and what the computer adds. */
export const textOf = (words, details) =>
  [words.trim(), details.trim()].filter(Boolean).join('\n\n');

/**
 * The address of the page on GitHub with everything filled in: { address, fits }. A report that is
 * too long for an address has to be pasted there.
 */
export function pageFor(title, text) {
  const fill = (parts) => `${ISSUES}?${new URLSearchParams(parts)}`;
  const address = fill({ title, body: text });
  return address.length <= LONGEST
    ? { address, fits: true }
    : { address: fill({ title }), fits: false };
}

export const letterFor = (to, title, text) =>
  `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`;

/**
 * What to tell about now, or null: the newest stop that nobody was told about. `told` has the time
 * of the last one for each program. A program that stops again and again is named once a day.
 */
export const stopToTell = (stops, told = {}) =>
  stops.find(({ program, time }) => time > (told[program] ?? -DAY) + DAY) ?? null;
