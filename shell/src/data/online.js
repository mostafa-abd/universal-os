/**
 * The accounts at providers, clouds and own servers: one account for Mail, Calendar and Contacts. The
 * program behind the shell keeps them and talks to the servers. See system/src/online.
 */
import { call, onSystem, system } from '../core/system.js';
import { askSamples, onSampleNews } from './online-samples.js';

export const ask = (name, about = {}) =>
  system ? call(`online.${name}`, about) : askSamples(name, about);

/** News: { changed, account }, { busy, account, problem }, { conflict, title, deleted } or { signed }. */
export const onOnline = (listener) =>
  system ? onSystem('online', listener) : onSampleNews(listener);

const listeners = [];
/** Hears that there is another list of accounts. `added` is the address of one that is new, or null. */
export const onAccounts = (listener) => listeners.push(listener);
export const tellAccounts = (added = null) => listeners.forEach((listener) => listener(added));

/** What waits because it cannot be sent now would be lost. The program says this one word for it. */
export const isUnsent = ({ message }) => message === 'unsent';

/* ---------- Providers ---------- */

/** What can be chosen when an account is added. The other ones are found by the address. */
export const choices = [
  ['apple', 'iCloud'],
  // With the names that people know their addresses by.
  ['google', 'Google', 'Gmail'],
  ['microsoft', 'Microsoft', 'Outlook, Hotmail'],
  ['yahoo', 'Yahoo'],
  ['fastmail', 'Fastmail'],
  ['nextcloud', 'Nextcloud'],
  ['other', 'Another Account'],
];

const names = { aol: 'AOL', proton: 'Proton Mail', tuta: 'Tuta', other: 'Account' };
export const providerName = (kind) =>
  choices.find(([id]) => id === kind && id !== 'other')?.[1] ?? names[kind] ?? 'Account';

export const uses = { mail: 'Mail', calendar: 'Calendars', contacts: 'Contacts' };

/** "dav.example.org/cloud" as an address. Without encryption nothing is sent. */
export function serverFrom(text) {
  const plain = text.trim().replace(/^caldavs?:|^carddavs?:/i, 'https:');
  if (!plain) return '';
  if (/^http:/i.test(plain)) return null;
  const whole = /^https:\/\//i.test(plain) ? plain : `https://${plain}`;
  if (!URL.canParse(whole)) return null;
  const { host, pathname, username } = new URL(whole);
  return username ? null : `https://${host}${pathname}`;
}

/** Google shows its app passwords in groups of four letters, and people copy the spaces too. */
export const plainPassword = (password) =>
  /^(?:[a-z]{4} ){3}[a-z]{4}$/.test(password) ? password.replaceAll(' ', '') : password;

/* ---------- One after the other ---------- */

let last = Promise.resolve();
/** Changes are written in the order in which they were made. */
export function inTurn(job) {
  const mine = last.then(job);
  last = mine.catch(() => {});
  return mine;
}
