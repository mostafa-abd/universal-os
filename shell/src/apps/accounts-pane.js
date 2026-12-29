/** System Settings › Internet Accounts: every account once, and what it is used for. */
import { listed } from '../core/language.js';
import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { timeText } from '../core/region.js';
import { ask, onAccounts, onOnline, providerName, uses } from '../data/online.js';
import { knownAccount } from '../shell/account.js';
import { renderWindow, windows } from '../shell/windows.js';
import {
  button,
  group,
  heading,
  intro,
  LOOKING,
  problem,
  row,
  switchRow,
} from './settings-rows.js';

let accounts = null;
let trouble = '';
/** The accounts that talk to their servers now. */
const busy = new Set();
let isOpen = false;

const draw = () => windows.has('settings') && renderWindow('settings');

async function load() {
  try {
    accounts = await ask('accounts');
    trouble = '';
  } catch ({ message }) {
    trouble = message;
    accounts ??= [];
  }
  draw();
}

const words = {
  mail: 'Letters',
  calendar: 'Events, in both directions',
  contacts: 'People, in both directions',
};

const noteWords = {
  mail: 'For iPhone, iPad and Mac, in both directions',
  cloud: 'For the app Notes of Nextcloud, in both directions',
};

/** What "Update Now" is about. Mail has a button of its own. */
function fetched({ uses: on_ }) {
  if (!on_.includes('notes')) return 'Calendars and contacts';
  const isMore = on_.includes('calendar') || on_.includes('contacts');
  return isMore ? 'Calendars, contacts and notes' : 'Notes';
}

function stateOf({ id, last, waiting }) {
  if (busy.has(id)) return 'Contacting the server…';
  const parts = [
    last && `Up to date at ${timeText(new Date(last * 1000))}.`,
    waiting && (waiting === 1 ? '1 change is waiting.' : `${waiting} changes are waiting.`),
  ];
  return parts.filter(Boolean).join(' ') || 'Not checked yet.';
}

function accountPart(account) {
  const { id, kind, address, can } = account;
  const syncs = ['calendar', 'contacts', 'notes'].some((what) => account.uses.includes(what));
  const missing = Object.keys(uses).filter((what) => !can.includes(what));
  const switches = can.map((what) =>
    switchRow(
      uses[what],
      account.uses.includes(what),
      on('accounts:use', `${what} ${id}`),
      words[what],
    ),
  );
  const noteSwitches = (account.ways ?? []).map((way) =>
    switchRow('Notes', account.notes === way, on('accounts:notes', `${way} ${id}`), noteWords[way]),
  );
  const note =
    ['google', 'microsoft'].includes(kind) && missing.length
      ? `<p class="setting-note">${listed(missing.map((what) => uses[what]))} of ${providerName(kind)} cannot be used with this account.</p>`
      : '';
  return `${heading(`<span dir="auto">${esc(address || id)}</span>`)}${problem(account.problem)}${group(
    ...switches,
    ...noteSwitches,
    ...(syncs
      ? [
          row(
            fetched(account),
            button('accounts:sync', id, 'Update Now', busy.has(id)),
            stateOf(account),
          ),
        ]
      : []),
    row(
      providerName(kind),
      `<span class="setting-buttons">${button('accounts:sign-in', id, 'Sign In Again…')}${button('accounts:remove-ask', id, 'Remove…')}</span>`,
      account.server ? `<span dir="ltr">${esc(account.server)}</span>` : '',
    ),
  )}${note}`;
}

export function accountsPane() {
  const head = intro('accounts', 'Add an account once, for umails, Calendar, Contacts and Notes.');
  const guest = knownAccount()?.guest
    ? '<p class="setting-note">You are a guest: accounts are deleted from this computer when you sign out.</p>'
    : '';
  if (!accounts) return head + group(LOOKING);
  return `${head}${problem(trouble)}${guest}${accounts.map(accountPart).join('')}${group(
    row(
      accounts.length ? 'Add Another Account' : 'No accounts yet',
      button('accounts:add', '', 'Add Account…'),
      'iCloud, Google, Yahoo, Fastmail, Nextcloud and others',
    ),
  )}<p class="setting-note">Passwords stay on this computer, in files that only you can read. Calendars and contacts that you made here stay here until you move them, and notes until you turn them on here. New items are fetched every 15 minutes, less often when the internet connection is charged by use, and not while the display sleeps.</p>`;
}

export function openAccountsPane() {
  isOpen = true;
  load();
}

export function initAccountsPane() {
  const reload = () => isOpen && load();
  onAccounts(reload);
  onOnline((news) => {
    if (news.busy === undefined) return;
    if (news.busy) busy.add(news.account);
    else busy.delete(news.account);
    // The program keeps what came of it right after it says so.
    if (isOpen) setTimeout(load, news.busy ? 0 : 100);
  });
  registerActions({
    'accounts:sync': (account) => {
      busy.add(account);
      draw();
      ask('sync', { account }).catch(({ message }) => {
        busy.delete(account);
        trouble = message;
        draw();
      });
    },
  });
}
