/**
 * Adding, changing and removing the accounts that Mail, Calendar and Contacts use. A password goes to
 * the program behind the shell at once, and never comes back.
 */
import { listed } from '../core/language.js';
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { call } from '../core/system.js';
import { saveCalendar } from '../data/calendars.js';
import {
  contactBooks,
  contacts,
  keepContacts,
  loadContacts,
  movedPerson,
  readAgain,
} from '../data/contacts.js';
import { providers } from '../data/mail.js';
import {
  ask,
  choices,
  isUnsent,
  onOnline,
  plainPassword,
  providerName,
  serverFrom,
  tellAccounts,
  uses,
} from '../data/online.js';
import { loadSynced, syncedCalendars, syncedEvents } from '../data/synced.js';
import { knownAccount } from '../shell/account.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';
import { eyeFor } from '../shell/secret-fields.js';

/** Who the dialog is about: { id, name, address, kind } */
let person = {};
/** Which providers let this system in on their websites: { google, microsoft } */
let known = {};

/** `instead` is the dialog of which this is the next step. */
const dialog = (form, label, content, buttons, instead) =>
  openLayer(
    `<form class="dialog mail-dialog glass thick" data-form="${form}" role="dialog" aria-label="${label}">${content}<p class="problem" role="alert"></p><div><button type="button" ${on('layer:close')}>Cancel</button>${buttons}</div></form>`,
    { dim: true, instead },
  );

const field = (label, name, value, more = '') =>
  `<label>${label}${eyeFor(more, `<input name="${name}" value="${esc(value)}" autocomplete="off" spellcheck="false" ${more}>`)}</label>`;

const guestNote = () =>
  knownAccount()?.guest
    ? '<p>You are a guest: the account will be deleted from this computer when you sign out.</p>'
    : '';

/* ---------- Which account ---------- */

function askKind() {
  person = {};
  openLayer(
    `<div class="dialog mail-dialog glass thick" role="dialog" aria-label="Add an account"><h2>Add an account</h2><p>umails, Calendar and Contacts can use it.</p>${guestNote()}<div class="account-kinds">${choices.map(([id, name, mail = name]) => `<button type="button" ${on('accounts:kind', id)}>${mail}</button>`).join('')}</div><div><button type="button" ${on('layer:close')}>Cancel</button></div></div>`,
    { dim: true },
  );
}

const examples = {
  ...{ google: 'name@gmail.com', apple: 'name@icloud.com', microsoft: 'name@outlook.com' },
  ...{ yahoo: 'name@yahoo.com', fastmail: 'name@fastmail.com' },
};

function askPerson() {
  const { kind = 'other', name = '', address = '' } = person;
  const title = kind === 'other' ? 'Add an account' : providerName(kind);
  dialog(
    'mail-person',
    title,
    `<h2>${title}</h2><p>The servers are found by the part after the @. Nothing else is sent for that.</p>${field('Your name', 'name', name, 'required maxlength="100"')}${field('Address', 'address', address, `type="email" required maxlength="254" placeholder="${examples[kind] ?? 'name@example.com'}"`)}${kind === 'other' ? `<button type="button" class="link" ${on('accounts:kind', 'server')}>Only a server for calendars and contacts…</button>` : ''}`,
    '<button class="primary">Continue</button>',
  );
  $('.mail-dialog input').focus();
}

/** What cannot be done here is said before anybody has typed a name. */
async function askElsewhere(kind) {
  known = await ask('known');
  if (known[kind]) askPerson();
  else askPassword({ kind });
}

/** Nextcloud and other servers that have no mail. */
function askServer() {
  const isCloud = person.kind === 'nextcloud';
  const title = isCloud ? 'Nextcloud' : 'Calendars and contacts';
  const text = isCloud
    ? 'Create an app password in Nextcloud, in the settings under Security, and enter that one.'
    : 'For servers that support CalDAV and CardDAV.';
  dialog(
    'account-server',
    title,
    `<h2>${title}</h2><p>${text}</p>${field('Server', 'server', person.server ?? '', `required maxlength="1000" placeholder="${isCloud ? 'cloud.example.com' : 'dav.example.com'}"`)}${field('User name', 'user', person.user ?? '', 'required maxlength="254"')}${field(isCloud ? 'App password' : 'Password', 'password', '', 'type="password" required maxlength="1000"')}${field('Your address, to invite people', 'address', person.address ?? '', 'type="email" maxlength="254" placeholder="name@example.com"')}`,
    '<button class="primary">Sign In</button>',
  );
  $(`.mail-dialog [name="${person.id ? 'password' : 'server'}"]`).focus();
}

/* ---------- The password ---------- */

const server = (id, title, { host = '', port = '', starttls = false, user = '' } = {}) =>
  `<h3>${title}</h3>${field('Server', `${id}-host`, host, 'maxlength="253"')}${field('Port', `${id}-port`, port, 'type="number" min="1" max="65535"')}<label>Encryption<select name="${id}-security"><option value="tls">From the start (TLS)</option><option value="starttls" ${starttls ? 'selected' : ''}>After the greeting (STARTTLS)</option></select></label>${field('User name', `${id}-user`, user, 'maxlength="254"')}`;

const link = (page, label) =>
  page ? `<button type="button" class="link" ${on('mail:go', page)}>${label}</button>` : '';

/** Everybody who gets the password, so that nobody has to trust what was found. */
const goesTo = ({ imap, smtp, calendar, contacts: people }) => [
  ...new Set(
    [imap?.host, smtp?.host, ...[calendar, people].map((one) => one && serverFrom(one))]
      .filter(Boolean)
      .map((one) => (one.startsWith('https:') ? new URL(one).host : one)),
  ),
];

/** `found` is what the program behind the shell knows: { kind, imap, smtp, calendar, contacts } */
function askPassword(found, instead) {
  const provider = providers[found.kind];
  if (known[found.kind]) return askWebsite(found.kind, instead);
  if (!found.imap && !found.calendar && !found.contacts) {
    const { name, text, page } = provider ?? providers.oauth;
    dialog(
      'mail-website',
      name,
      `<h2>${name} does not work here yet</h2><p>${text}</p>`,
      page
        ? `<button type="button" class="primary" ${on('mail:go', page)}>Open Website</button>`
        : '',
      instead,
    );
    return;
  }
  person.kind = provider ? found.kind : person.id ? person.kind : 'other';
  const guess = found.kind === 'guess';
  const note = provider
    ? `<p>${provider.text}</p>${provider.limits ? `<p>${provider.limits}</p>` : ''}${link(provider.page, 'Create an app password')}`
    : `<p>${guess ? 'The mail servers were not found. These are suggestions, so compare them with the information from your provider.' : esc(person.address)}</p>`;
  const places = `<h3>Calendars and contacts</h3>${field('Calendars (CalDAV)', 'calendar', found.calendar ?? '', 'maxlength="1000"')}${field('Contacts (CardDAV)', 'contacts', found.contacts ?? '', 'maxlength="1000"')}`;
  const hosts = goesTo(found);
  dialog(
    'mail-password',
    'Password of the account',
    `<h2>${provider ? provider.name : 'Sign in'}</h2>${note}${field(provider ? 'App password' : 'Password', 'password', '', 'type="password" required maxlength="1000"')}<p>It is sent only to <span dir="ltr">${esc(hosts.join(', '))}</span>.</p><details ${guess ? 'open' : ''}><summary>Servers</summary><p>Leave a server empty if you do not need it.</p>${server('imap', 'Incoming mail (IMAP)', found.imap)}${server('smtp', 'Outgoing mail (SMTP)', found.smtp)}${found.kind === 'google' ? '' : places}</details>`,
    '<button class="primary">Sign In</button>',
    instead,
  );
  $('.mail-dialog [name="password"]').focus();
}

/* ---------- The website ---------- */

function askWebsite(kind, instead) {
  const name = providerName(kind);
  person.kind = kind;
  dialog(
    'account-website',
    name,
    `<h2>${name}</h2><p>You sign in on the website of ${name}, in your browser. Your password is not entered here.</p>${kind === 'microsoft' ? `<p>${providers.microsoft.limits}</p>` : ''}`,
    '<button class="primary">Open Website</button>',
    instead,
  );
  $('.mail-dialog .primary').focus();
}

function showWaiting(instead) {
  openLayer(
    `<div class="dialog mail-dialog glass thick" data-waiting role="dialog" aria-label="Sign in"><h2>Sign in in your browser</h2><p>This continues automatically when you have finished there.</p><p class="problem" role="alert"></p><div><button type="button" ${on('accounts:leave')}>Cancel</button></div></div>`,
    { dim: true, instead },
  );
}

async function visit(form) {
  const { kind: provider, address, name } = person;
  const done = await work(form, 'Opening…', async () => {
    await ask('visit', { provider, address, name });
    return true;
  });
  // Who pressed Cancel meanwhile does not want to sign in.
  if (done && !form.isConnected) return ask('leave').catch(() => {});
  if (done) showWaiting(form);
}

function signedIn({ problem, ...result }) {
  const waiting = $('.mail-dialog[data-waiting]');
  if (problem) {
    if (waiting) $('.problem', waiting).textContent = problem;
    else notify('settings', 'The account was not added', problem);
    return;
  }
  closeDialog(waiting);
  finished(result);
}

/* ---------- Sending ---------- */

/** Does the work of a dialog and shows in it why that failed. */
async function work(form, busy, job) {
  const button = $('.primary', form);
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busy;
  try {
    return await job();
  } catch ({ message }) {
    if (!form.isConnected) notify('settings', 'The account was not added', message);
    else $('.problem', form).textContent = message;
    return null;
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

async function submitPerson(form) {
  const { name, address } = Object.fromEntries(new FormData(form));
  Object.assign(person, { name: name.trim(), address: address.trim() });
  const found = await work(form, 'Searching…', async () => {
    known = await ask('known');
    return ask('find', { address: person.address });
  });
  if (found && form.isConnected) askPassword(found, form);
}

/** Says what does not work of an account that was added. */
function finished({ id, works, problems }) {
  const address = person.address || id;
  tellAccounts(works.includes('mail') ? address : null);
  const names = works.map((what) => uses[what]);
  const missing = Object.entries(problems).map(([what, reason]) => `${uses[what]}: ${reason}.`);
  notify('settings', 'The account is ready', [`It has ${listed(names)}.`, ...missing].join(' '));
}

async function add(form, account) {
  const result = await work(form, 'Signing in…', () => ask('add', account));
  if (!result) return;
  closeDialog(form);
  finished(result);
}

const wrongServer = (form) =>
  void ($('.problem', form).textContent = 'The address of the server is not correct.');

function submitPassword(form) {
  const values = Object.fromEntries(new FormData(form));
  const read = (id) => ({
    host: values[`${id}-host`].trim().toLowerCase(),
    port: Number(values[`${id}-port`]),
    starttls: values[`${id}-security`] === 'starttls',
    user: values[`${id}-user`].trim(),
  });
  const [calendar, people] = [values.calendar ?? '', values.contacts ?? ''].map(serverFrom);
  if (calendar == null || people == null) return wrongServer(form);
  const [imap, smtp] = [read('imap'), read('smtp')];
  const hasMail = imap.host || smtp.host;
  return add(form, {
    ...person,
    user: person.user || imap.user || person.address,
    password: plainPassword(values.password),
    ...(hasMail && { imap, smtp }),
    ...(calendar && { calendar }),
    ...(people && { contacts: people }),
  });
}

function submitServer(form) {
  const { server: text, user, password, address } = Object.fromEntries(new FormData(form));
  const place = serverFrom(text);
  if (!place) return wrongServer(form);
  Object.assign(person, { server: place, user: user.trim(), address: address.trim() });
  return add(form, {
    ...{ id: person.id, kind: person.kind, name: person.name ?? '', address: person.address },
    ...{ user: person.user, password: password.trim(), calendar: place, contacts: place },
  });
}

/* ---------- Again ---------- */

/** Mail knows its accounts by their addresses. */
export async function accountWith(id) {
  const list = await ask('accounts');
  return (
    list.find((one) => one.id === id) ??
    list.find(({ address, can }) => address === id && can.includes('mail'))
  );
}

async function signInAgain(id) {
  const account = await accountWith(id);
  if (!account) return;
  const { name, address, user, kind, places = {} } = account;
  person = { id: account.id, name, address, user, kind };
  if (account.website) {
    known = await ask('known');
    return askWebsite(kind);
  }
  if (!account.imap) {
    person.server = places.calendar ?? places.contacts;
    return askServer();
  }
  askPassword({
    kind: providers[kind] ? kind : '',
    ...{ imap: account.imap, smtp: account.smtp, ...places },
  });
}

/* ---------- Switches and removing ---------- */

async function use(id, what) {
  const account = await accountWith(id);
  const isOn = account.uses.includes(what);
  const change = (sure = false) => ask('use', { account: id, what, on: !isOn, sure });
  try {
    await change();
  } catch (error) {
    if (!isUnsent(error)) {
      notify('settings', 'The setting was not changed', error.message);
      return tellAccounts();
    }
    return askUnsent(async () => {
      await change(true);
      tellAccounts();
    });
  }
  tellAccounts(what === 'mail' && !isOn ? account.address : null);
}

/** Where the notes go, in words that nobody has to know a protocol for. */
const noteWays = {
  mail: (address) =>
    `Your notes are copied to the folder “Notes” of ${address}. An iPhone, iPad or Mac shows them there when Notes is switched on for this mail account.`,
  cloud: (address) =>
    `Your notes are copied to the app Notes of ${address}. The app “Nextcloud Notes” shows them on phones.`,
};

/** Notes go through one account at most, so the switch of another one goes off. */
async function askNotes(id, way) {
  const account = await accountWith(id);
  if (account.notes === way) return useNotes('', '');
  const address = `<span dir="ltr">${esc((way === 'cloud' && account.server) || account.address || id)}</span>`;
  openLayer(
    `<div class="dialog mail-dialog glass thick" role="dialog" aria-label="Notes on other devices"><h2>Notes on your other devices?</h2><p>${noteWays[way](address)}</p><p>Changes are synchronized in both directions. Locked notes, pictures and folders stay only on this computer.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('accounts:use-notes', `${way} ${id}`)}>Turn On</button></div></div>`,
    { dim: true },
  );
}

async function useNotes(id, way) {
  const change = (sure = false) => ask('use-notes', { account: id, way, sure });
  try {
    await change();
  } catch (error) {
    if (isUnsent(error))
      return askUnsent(async () => {
        await change(true);
        tellAccounts();
      });
    notify('settings', 'The setting was not changed', error.message);
  }
  tellAccounts();
}

let lose = () => {};
function askUnsent(go) {
  lose = go;
  openLayer(
    `<div class="dialog mail-dialog glass thick" role="alertdialog" aria-label="Changes were not sent"><h2>Some changes were not sent yet</h2><p>They are only on this computer, because the server did not accept them. If you continue, they will be lost.</p><div><button ${on('layer:close')}>Cancel</button><button class="danger" ${on('accounts:lose')}>Continue Without Them</button></div></div>`,
    { dim: true },
  );
}

async function askRemove(id) {
  const account = await accountWith(id);
  if (!account) return;
  const parts = ['calendar', 'contacts'].filter((what) => account.uses.includes(what));
  const mail = account.can.includes('mail') ? ' The mail stays on the server.' : '';
  const names = { calendar: 'calendars', contacts: 'contacts' };
  const what = listed(parts.map((part) => names[part]));
  const text = `Its password and settings will be deleted here.${mail}`;
  const buttons = parts.length
    ? `<button ${on('accounts:remove', account.id)}>Delete</button><button class="primary" ${on('accounts:remove-keep', account.id)}>Keep a Copy</button>`
    : `<button class="primary" ${on('accounts:remove', account.id)}>Remove</button>`;
  openLayer(
    `<div class="dialog mail-dialog glass thick" role="alertdialog" aria-label="Remove the account"><h2>Remove “${esc(account.address || account.id)}” from this computer?</h2><p>${text}</p>${parts.length ? `<p>Its ${what} stay on the server. Do you want to keep a copy of them on this computer?</p>` : ''}<div><button ${on('layer:close')}>Cancel</button>${buttons}</div></div>`,
    { dim: true },
  );
}

/** What an account has in Calendar and Contacts, ready to stay here. */
async function copyOf({ id, uses: on_ }) {
  await Promise.all([on_.includes('calendar') && loadSynced(), loadContacts()]);
  const calendars = syncedCalendars().filter(({ account }) => account === id);
  const ids = new Set(calendars.map((one) => one.id));
  const books = contactBooks().filter(({ account }) => account === id);
  return {
    calendars,
    events: syncedEvents().filter((event) => ids.has(event.calendar)),
    people: contacts().filter((one) => books.some(({ book }) => book === one.book)),
  };
}

async function keepCopy({ calendars, events, people }) {
  const names = new Map(
    calendars.map(({ id, name, color }) => [
      id,
      saveCalendar({ id: `calendar-${id}-${Date.now()}`, name, color }),
    ]),
  );
  setPref('events', [
    ...prefs.events,
    ...events.map((event) => ({ ...event, calendar: names.get(event.calendar) })),
  ]);
  if (!people.length) return;
  // The books of the account are gone, and nothing must be deleted on its server.
  await readAgain();
  await keepContacts([...contacts(), ...people.map((one) => movedPerson(one, ''))]);
}

async function remove(id, keeps) {
  closeLayer();
  const account = await accountWith(id);
  const go = async (sure) => {
    const copy = keeps ? await copyOf(account) : null;
    await ask('remove', { account: id, sure });
    if (copy) await keepCopy(copy);
    tellAccounts();
  };
  const fail = ({ message }) => notify('settings', 'The account was not removed', message);
  await go(false).catch((error) =>
    // With a copy nothing is lost.
    isUnsent(error) ? (keeps ? go(true).catch(fail) : askUnsent(() => go(true))) : fail(error),
  );
}

/* ---------- News ---------- */

const apps = { calendar: 'calendar', contacts: 'contacts', notes: 'notes' };

function onNews({ signed, conflict, title, deleted }) {
  if (signed) signedIn(signed);
  if (!conflict) return;
  if (deleted)
    notify(
      apps[conflict],
      `“${title}” was not deleted`,
      'This item was changed by another person in the meantime.',
    );
  else
    notify(
      apps[conflict],
      `“${title}” was changed in two places`,
      'Both versions were kept. Delete the one that you do not need.',
    );
}

export function initOnlineAccounts() {
  const fail = ({ message }) => notify('settings', 'The action failed', message);
  onOnline(onNews);
  registerActions({
    'accounts:add': askKind,
    'accounts:kind': (kind) => {
      if (kind === 'server') person = { kind: 'other' };
      else person = { kind };
      if (kind === 'server' || kind === 'nextcloud') askServer();
      else if (providers[kind] && !providers[kind].servers) askElsewhere(kind).catch(fail);
      else askPerson();
    },
    'accounts:sign-in': (id) => signInAgain(id).catch(fail),
    'accounts:leave': () => {
      closeLayer();
      ask('leave').catch(() => {});
    },
    'accounts:use': (value) => {
      const [what, ...id] = value.split(' ');
      use(id.join(' '), what).catch(fail);
    },
    'accounts:notes': (value) => {
      const [way, ...id] = value.split(' ');
      askNotes(id.join(' '), way).catch(fail);
    },
    'accounts:use-notes': (value) => {
      closeLayer();
      const [way, ...id] = value.split(' ');
      useNotes(id.join(' '), way);
    },
    'accounts:lose': () => {
      closeLayer();
      lose().catch(fail);
    },
    'accounts:remove-ask': (id) => askRemove(id).catch(fail),
    'accounts:remove': (id) => remove(id, false),
    'accounts:remove-keep': (id) => remove(id, true),
    /** Opens a page in the real browser. Only http and https arrive there. */
    'mail:go': (page) => {
      closeLayer();
      call('web.open', page, false).catch(({ message }) =>
        notify('settings', 'The page did not open', message),
      );
    },
  });
  const forms = {
    'mail-person': submitPerson,
    'mail-password': submitPassword,
    'account-server': submitServer,
    'account-website': visit,
  };
  document.addEventListener('submit', ({ target }) => forms[target.dataset.form]?.(target));
  // Who changes a server sees at once where the password goes.
  document.addEventListener('change', ({ target }) => {
    const form = target.closest('[data-form="mail-password"]');
    const shown = form && $('p [dir="ltr"]', form);
    if (!shown || !target.closest('details')) return;
    const value = (name) => $(`[name="${name}"]`, form)?.value.trim() ?? '';
    const [imap, smtp] = ['imap-host', 'smtp-host'].map((name) => ({ host: value(name) }));
    const all = goesTo({ imap, smtp, calendar: value('calendar'), contacts: value('contacts') });
    shown.textContent = all.join(', ');
  });
}
