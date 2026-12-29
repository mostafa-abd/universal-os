import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { onSystem, screenIsLocked, system } from '../core/system.js';
import { avatar, symbol } from '../art/icons.js';
import { appName } from '../data/apps.js';
import { formatBytes } from '../data/home-files.js';
import {
  answerTo,
  boxName,
  draftFromLink,
  forwardOf,
  goodLink,
  printed,
  hueOf,
  initialsOf,
  longTime,
  nameOf,
  newDraft,
  openedDraft,
  roles,
  shortTime,
  sortBoxes,
  splitLinks,
  spotOf,
} from '../data/mail.js';
import { ask } from '../data/mail-ask.js';
import { onAccounts } from '../data/online.js';
import { placeName, placeOfKind } from '../data/places.js';
import { pageOf } from '../data/mail-page.js';
import { addContextMenu } from '../shell/context-menu.js';
import { setBadge } from '../shell/dock.js';
import { item, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, closePopovers, openLayer } from '../shell/overlays.js';
import { newTab, onMiddleClick, tabStates, thisTab, useTabs } from '../shell/tabs.js';
import { focusWindow, guardClose, openWindow, renderWindow, windows } from '../shell/windows.js';
import {
  initInviteCard,
  inviteCard,
  inviteIn,
  loadAccounts as knowAccounts,
} from './invitations.js';
import { initOnlineAccounts } from './online-accounts.js';
import { initMailPeople } from './mail-people.js';
import {
  compose,
  composeTitle,
  composeTools,
  initMailCompose,
  holdLetter,
  holdLetters,
  leaveCompose,
  MOST_BYTES,
  renderCompose,
  restoreLetters,
} from './mail-compose.js';
import { printText } from './print-dialog.js';
import { navGroup, sidebarNav, toolGroup } from './ui.js';

/** Pictures inside of a letter, which are asked for one by one. */
const MOST_PICTURES = 20;

/** So many rows of a list stay with a tab that nobody sees. */
const MOST_ROWS = 200;
/** A letter that is larger than this is read again when its tab comes back. */
const LARGE = 200_000;
const APP = 'mail';

/** What all tabs share. */
const shared = {
  /** null until the bridge answered. */
  accounts: null,
  /** The mailboxes of each account, and why an account does not work. */
  boxes: {},
  problems: {},
  problem: '',
};

/** What one tab shows. */
const fresh = (values) => ({
  /** What the list shows: { account, box, flagged } */
  place: null,
  items: [],
  count: 0,
  more: false,
  loading: false,
  /** The number of the last question. Answers to older ones are not shown any more. */
  asked: 0,
  /** Something came or went while nobody saw this tab. */
  isOld: false,
  /** What the user types into the search field, and what the list was searched for. */
  search: '',
  find: '',
  problem: '',
  ...closed(),
  /** The letter that is being written, see mail-compose.js. */
  writing: null,
  ...values,
});

/** No letter is open. */
const closed = () => ({
  /** The open letter, and its row, which the list does not always have. */
  uid: null,
  row: null,
  /** null until it arrived. */
  letter: null,
  letterProblem: '',
  /** The event that came with it, see invitations.js. */
  invite: null,
  /** How it is shown: { formatted, pictures, inside, made } */
  view: {},
});

const state = fresh();

const draw = () => renderWindow(APP);
const accounts = () => shared.accounts ?? [];
const boxesOf = (account) => shared.boxes[account] ?? [];
const boxOf = ({ account, box }) => boxesOf(account).find(({ name }) => name === box);
const boxFor = (account, role) => boxesOf(account).find((box) => box.role === role);
const roleHere = (tab = state) => (tab.place ? boxOf(tab.place)?.role : null);
const rowOf = (uid, tab = state) =>
  tab.items.find((one) => one.uid === uid) ?? (tab.row?.uid === uid ? tab.row : undefined);
/** Where the open letter is, as the bridge wants to know it. */
const here = (uid = state.uid, { place } = state) => ({
  account: place.account,
  ...spotOf({ ...place, uid }),
});
const allTabs = () => tabStates(APP).map((tab) => tab.state);
const isSame = (one, other) => one?.account === other?.account && one?.box === other?.box;
/** The tabs with this mailbox. */
const tabsAt = (place) => allTabs().filter((tab) => isSame(tab.place, place));

const fail =
  (title) =>
  ({ message }) =>
    notify(APP, title, message);

/* ---------- Loading ---------- */

let starting = null;

async function loadAccounts() {
  shared.accounts = await ask('accounts').catch(
    ({ message }) => ((shared.problem = message), null),
  );
  const ids = accounts().map(({ id }) => id);
  for (const tab of allTabs())
    if (tab.place && !ids.includes(tab.place.account))
      Object.assign(tab, closed(), { place: null });
  countUnread();
  draw();
  restoreLetters();
  await Promise.all(ids.map(loadBoxes));
}

/** A tab without a mailbox shows the first one that there is. */
function begin() {
  const inbox = accounts()
    .map(({ id }) => [id, boxFor(id, 'inbox')])
    .find(([, box]) => box);
  if (state.place || !inbox) return;
  // A letter that is being written there stays open.
  Object.assign(state, placed({ account: inbox[0], box: inbox[1].name }));
  reload();
}

async function loadBoxes(account) {
  try {
    shared.boxes[account] = sortBoxes(await ask('boxes', { account }));
    delete shared.problems[account];
  } catch ({ message }) {
    shared.problems[account] = message;
  }
  begin();
  countUnread();
  draw();
}

const placed = (place) => ({ place, search: '', find: '', items: [], count: 0, more: false });

async function show(place) {
  leaveCompose();
  Object.assign(state, placed(place), closed());
  await reload();
}

/** Asks for the newest part of the list. Older letters that are shown already stay there. */
async function reload({ keepOlder = false } = {}) {
  const { place, find } = state;
  if (!place) return;
  const mine = thisTab(APP);
  const asked = state.asked + 1;
  Object.assign(state, { asked, loading: true, problem: '', isOld: false });
  draw();
  const isNow = () => mine()?.asked === asked;
  try {
    const { items, count, more, validity } = await ask('list', { ...place, find });
    if (!isNow()) return;
    const tab = mine();
    // With new numbers, the older rows and the open letter would stand for other letters.
    const isSameList = [undefined, validity].includes(tab.place.validity);
    if (!isSameList) Object.assign(tab, closed(), { items: [] });
    tab.place = { ...tab.place, validity };
    const oldest = items.at(-1)?.uid ?? 0;
    const older = keepOlder && more ? tab.items.filter(({ uid }) => uid < oldest) : [];
    // The answer to `more` is about the first part. With older letters the old one still counts.
    Object.assign(tab, { items: [...items, ...older], count });
    if (!older.length) tab.more = more;
  } catch ({ message }) {
    if (!isNow()) return;
    mine().problem = message;
  }
  mine().loading = false;
  draw();
}

/** For the tabs with a mailbox where something changed. Those behind wait until they are seen. */
function reloadAt(place) {
  for (const tab of tabsAt(place)) if (tab !== state) tab.isOld = true;
  if (isSame(state.place, place)) reload({ keepOlder: true });
}

/** Searches on the server. An empty text shows the whole mailbox again. */
function findText() {
  const text = state.search.trim();
  if (text === state.find) return;
  Object.assign(state, { find: text, items: [] }, closed());
  reload();
}

async function loadMore() {
  const { place, find, items } = state;
  if (state.loading || !state.more || !items.length) return;
  const mine = thisTab(APP);
  const asked = state.asked + 1;
  Object.assign(state, { asked, loading: true });
  draw();
  const isNow = () => mine()?.asked === asked;
  try {
    const next = await ask('list', { ...place, find, before: items.at(-1).uid });
    if (!isNow()) return;
    Object.assign(mine(), { items: [...items, ...next.items], more: next.more });
  } catch ({ message }) {
    if (!isNow()) return;
    // Without this, scrolling would ask again and again.
    Object.assign(mine(), { more: false, problem: message });
  }
  mine().loading = false;
  draw();
}

async function open(uid) {
  const mine = thisTab(APP);
  await leaveCompose(mine);
  const tab = mine();
  if (!tab || tab.writing) return;
  const row = rowOf(uid, tab) ?? null;
  Object.assign(tab, closed(), { uid, row });
  draw();
  if (tab === state) $('[data-window="mail"] .body')?.scrollTo(0, 0);
  read(mine);
}

/** Fetches the letter that a tab has open. */
async function read(mine = thisTab(APP)) {
  const { uid, place } = mine();
  /** The tab, as long as it still has this letter open. */
  const now = () => {
    const tab = mine();
    return tab?.uid === uid && isSame(tab.place, place) ? tab : null;
  };
  let letter;
  try {
    letter = await ask('read', here(uid, { place }));
  } catch ({ message }) {
    if (!now()) return;
    now().letterProblem = message;
    return draw();
  }
  const tab = now();
  if (!tab) return;
  if (roleHere(tab) === 'drafts') {
    Object.assign(tab, closed());
    return compose(place.account, openedDraft(letter, spotOf({ ...place, uid })), null, mine);
  }
  tab.letter = letter;
  // After a restart the list may not reach back to it.
  if (!rowOf(uid, tab)) tab.row = { ...rowFrom(letter), uid };
  inviteIn(letter, place.account).then((invite) => {
    if (!invite || now()?.letter !== letter) return;
    now().invite = invite;
    draw();
  });
  if (prefs.mailFormatted && letter.html && tab.view.formatted === undefined)
    tab.view = { formatted: true, pictures: false };
  if (tab === state) makePage();
  draw();
  mark('read', true, uid, tab);
}

const rowFrom = ({ from, to, subject, time, flagged }) => ({
  ...{ from, to, subject, time, flagged: Boolean(flagged), read: false },
});

/* ---------- Tabs ---------- */

/** A letter of this list, or a whole mailbox, in a tab of its own. */
function openTab(uid) {
  const { place, items, count, more, search, find } = state;
  const row = rowOf(uid);
  if (row) newTab(APP, { place, items, count, more, search, find, uid, row });
}

/** A tab came to the front. What it needs and does not have is fetched now. */
async function wake() {
  const mine = thisTab(APP);
  if (!shared.accounts) await (starting ??= loadAccounts());
  if (mine() !== state) return;
  if (!state.place) begin();
  else if (state.isOld) reload({ keepOlder: true });
  if (state.uid === null || state.letterProblem) return;
  if (!state.letter) return read();
  makePage();
  draw();
}

/** What a tab does not need while nobody sees it. */
function rest(tab) {
  const { formatted, pictures } = tab.view;
  tab.view = formatted === undefined ? {} : { formatted, pictures };
  if ((tab.letter?.html?.length ?? 0) > LARGE) tab.letter = null;
  if (tab.items.length > MOST_ROWS)
    Object.assign(tab, { items: tab.items.slice(0, MOST_ROWS), more: true });
}

const titleOf = ({ writing, uid, letter, row, place }) => {
  if (writing) return writing.draft.subject.trim() || 'New Message';
  if (uid !== null) return (letter ?? row)?.subject || 'No subject';
  const box = place && boxOf(place);
  return place?.flagged ? 'Flagged' : box ? boxName(box) : 'Mail';
};

const takes = ({ account, box, flagged, uid, validity }) =>
  typeof account === 'string' && typeof box === 'string'
    ? {
        place: {
          ...{ account, box, flagged: flagged === true },
          ...(Number.isInteger(validity) && { validity }),
        },
        isOld: true,
        uid: Number.isInteger(uid) ? uid : null,
      }
    : null;

/* ---------- Changing ---------- */

function countUnread() {
  const unread = accounts().map(({ id }) => boxFor(id, 'inbox')?.unread ?? 0);
  setBadge(
    'mail',
    unread.reduce((sum, count) => sum + count, 0),
  );
}

async function mark(name, value, uid = state.uid, { place } = state) {
  const box = boxOf(place);
  const rows = () =>
    new Set(
      tabsAt(place)
        .map((tab) => rowOf(uid, tab))
        .filter(Boolean),
    );
  if (![...rows()].some((row) => row[name] !== value)) return;
  const set = (now) => {
    for (const row of rows()) row[name] = now;
    if (name === 'read' && box?.role === 'inbox')
      box.unread = Math.max(0, box.unread + (now ? -1 : 1));
    countUnread();
    draw();
  };
  set(value);
  try {
    await ask('mark', { ...here(uid, { place }), mark: name, on: value });
  } catch (error) {
    set(!value);
    fail('The change was not saved')(error);
  }
}

/** Takes a letter out of the list at once, and opens the next one. */
async function takeAway(uid, work) {
  const index = state.items.findIndex((one) => one.uid === uid);
  const row = rowOf(uid);
  if (!row) return;
  const wasOpen = state.uid === uid;
  const place = here(uid);
  const box = row.read ? null : boxOf(state.place);
  const before = box?.unread;
  if (box?.role === 'inbox') box.unread = Math.max(0, before - 1);
  const now = box?.unread;
  countUnread();
  for (const tab of tabsAt(state.place)) {
    if (tab.items.some((one) => one.uid === uid)) tab.count = Math.max(0, tab.count - 1);
    tab.items = tab.items.filter((one) => one.uid !== uid);
    if (tab.uid === uid) Object.assign(tab, closed());
  }
  const next = index < 0 ? null : (state.items[index] ?? state.items[index - 1]);
  draw();
  if (wasOpen && next && roleHere() !== 'drafts') open(next.uid);
  try {
    await work(place);
  } catch (error) {
    // Unless the server has told another number meanwhile.
    if (box && box.unread === now) box.unread = before;
    countUnread();
    fail('The message was not moved')(error);
    reloadAt(place);
  }
}

function moveTo(role, uid = state.uid) {
  if (uid == null) return;
  if (role === 'trash' && roleHere() === 'trash') return askErase(uid);
  takeAway(uid, (place) => ask('move', { ...place, to: role }));
}

const askErase = (uid) =>
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Delete the message"><h2>Delete this message forever?</h2><p>It will also be deleted on the server. This cannot be undone.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('mail:erase', JSON.stringify(here(uid)))}>Delete</button></div></div>`,
    { dim: true },
  );

/** The question can stay open for a while, and then the list may show another mailbox or new numbers. */
function erase(place) {
  const isShown = isSame(state.place, place) && state.place.validity === place.validity;
  if (isShown && rowOf(place.uid)) return takeAway(place.uid, (now) => ask('erase', now));
  ask('erase', place)
    .catch(fail('The message was not deleted'))
    .then(() => reloadAt(place));
}

/** Writes to the people of the open letter. */
function answer(all) {
  const { letter, place } = state;
  if (!letter) return;
  compose(place.account, answerTo(letter, place.account, all), spotOf(here()));
}

/** A link of another program. Without an account, the window asks for one first. */
export async function composeTo(link) {
  openWindow('mail');
  if (!shared.accounts) await (starting ??= loadAccounts());
  write(draftFromLink(link));
}

/** A new letter with files of the computer: [{ path, name, size }]. */
async function composeWith(files) {
  if (files.reduce((sum, { size }) => sum + size, 0) > MOST_BYTES)
    return notify('mail', 'The files are too large', 'All files together can be up to 25 MB.');
  openWindow('mail');
  if (!shared.accounts) await (starting ??= loadAccounts());
  write(newDraft({ files }));
}

function write(draft = newDraft()) {
  const account = state.place?.account ?? accounts()[0]?.id;
  if (account) compose(account, draft);
}

async function saveFile(part) {
  const file = state.letter?.files.find((one) => one.part === part);
  if (!file || file.busy) return;
  file.busy = true;
  draw();
  try {
    const { name, place } = await ask('save', { ...here(), part });
    notify('mail', `Saved in ${placeName(place)}`, name, {
      actions: [['show', 'Show in Files']],
      act: () => runAction('files:show-path', `${place}/${name}`),
    });
  } catch (error) {
    fail('The file was not saved')(error);
  }
  file.busy = false;
  draw();
}

/* ---------- The look of the sender ---------- */

function format(on, pictures = false) {
  const { inside } = state.view;
  state.view = { formatted: on, pictures, ...(inside && { inside }) };
  makePage();
  draw();
}

/** The page of a letter that is shown as its sender made it. */
function makePage() {
  const { letter, view } = state;
  if (!letter || !view.formatted || view.made) return;
  view.made = pageOf(letter.html, { ...view, inside: view.inside ?? {} });
  if (!view.inside) loadInside(letter);
}

/** Pictures that came with the letter. They are fetched from the server of the user. */
async function loadInside(letter) {
  const wanted = state.view.made.wanted.slice(0, MOST_PICTURES);
  const files = letter.files.filter(({ id }) => id && wanted.includes(id));
  if (!files.length) return;
  const place = here();
  const inside = {};
  for (const { id, part } of files) {
    const data = await ask('picture', { ...place, part }).catch(() => null);
    if (state.letter !== letter) return;
    if (data) inside[id] = data;
  }
  Object.assign(state.view, { inside, made: null });
  makePage();
  draw();
}

/**
 * Puts the frame into its place. The frame is made here and not in the markup, so it stays when
 * the window is drawn again.
 */
function placeFrame() {
  const holder = $('.letter-frame');
  const { made } = state.view;
  if (!holder || !made || holder.firstElementChild?.made === made) return;
  const frame = document.createElement('iframe');
  // Without any permission: no scripts, no forms, no windows, no way to the page around it.
  frame.setAttribute('sandbox', '');
  frame.dataset.extra = 'letter';
  frame.title = 'Message';
  frame.made = made;
  frame.srcdoc = made.page;
  holder.replaceChildren(frame);
}

/** A click in the frame takes the keys away from the shell, so they are brought back. */
function onBlur() {
  const frame = document.activeElement;
  if (!frame?.closest?.('.letter-frame')) return;
  setTimeout(() => {
    frame.blur();
    window.focus();
    closePopovers();
    focusWindow('mail');
  });
}

/** What a link in a letter shows can lie, so the real address is shown first. */
function askLink(address) {
  const link = goodLink(address);
  if (!link) return;
  if (link.startsWith('mailto:')) return write(draftFromLink(link));
  openLayer(
    `<div class="dialog mail-link glass thick" role="alertdialog" aria-label="Open the link"><h2>Open this page in ${appName('browser')}?</h2><p><b>${esc(new URL(link).host)}</b><span>${esc(link.slice(0, 2000))}</span></p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('mail:go', link)}>Open</button></div></div>`,
    { dim: true },
  );
}

/* ---------- News ---------- */

function onNews({ account, unread, news, problem }) {
  if (problem !== undefined) {
    if (problem) shared.problems[account] = problem;
    else delete shared.problems[account];
  }
  if (news?.length) tell(news);
  // The mailboxes are missing when the internet was not there at the start.
  if (problem === null && shared.accounts && !shared.boxes[account]) return loadBoxes(account);
  const inbox = boxFor(account, 'inbox');
  if (unread != null && inbox) inbox.unread = unread;
  countUnread();
  if (unread != null && inbox)
    for (const tab of tabsAt({ account, box: inbox.name })) tab.isOld = !tab.find;
  if (state.isOld && windows.has(APP)) reload({ keepOlder: true });
  else draw();
}

function tell(news) {
  // Nobody has to read on a locked screen who wrote.
  const locked = screenIsLocked() || document.body.classList.contains('locked');
  if (locked || news.length > 3)
    return notify('mail', 'Mail', `${news.length} new message${news.length > 1 ? 's' : ''}`);
  for (const { from, subject } of [...news].reverse())
    notify('mail', nameOf(from), subject || t('No subject'), { theirs: ['title', 'text'] });
}

/* ---------- Drawing ---------- */

const placeValue = (place) => JSON.stringify(place);
const isShown = (account, box, flagged = false) =>
  state.place?.account === account &&
  state.place.box === box &&
  Boolean(state.place.flagged) === flagged;

function accountGroup({ id, address }) {
  const entries = boxesOf(id).flatMap((box) => {
    const entry = (name, icon, count, flagged) => ({
      action: 'mail:box',
      value: placeValue({ account: id, box: box.name, flagged }),
      name,
      icon: symbol(icon),
      count: count || undefined,
      selected: isShown(id, box.name, flagged),
    });
    const own = {
      ...entry(boxName(box), roles[box.role] ?? 'documents', box.unread, false),
      isOwn: !box.role,
    };
    return box.role === 'inbox' ? [own, entry('Flagged', 'flag', 0, true)] : [own];
  });
  const problem = shared.problems[id]
    ? `<button class="mail-warning" ${on('accounts:sign-in', id)} title="${esc(shared.problems[id])}">${symbol('info')}<span>Does not connect</span></button>`
    : '';
  const title = accounts().length > 1 ? esc(address) : 'Mailboxes';
  return navGroup(title, entries) + problem;
}

/** In Sent and Drafts it matters who gets a letter. */
const personOf = (one) =>
  ['sent', 'drafts'].includes(roleHere()) && one.to?.length
    ? `${t('To:')} ${one.to.map(nameOf).join(', ')}`
    : nameOf(one.from);

const row = (one) =>
  `<button class="mail-row" data-key="${one.uid}" ${on('mail:open', one.uid)} ${one.uid === state.uid ? 'aria-current="page"' : ''}><i class="${one.read ? '' : 'unread'}"></i><span><b dir="auto">${esc(personOf(one))}</b><time>${shortTime(one.time)}</time><em dir="auto">${esc(one.subject || t('No subject'))}</em>${one.flagged || one.files ? `<u>${one.files ? symbol('attach', 2) : ''}${one.flagged ? symbol('flag', 2) : ''}</u>` : ''}<small dir="auto">${esc(one.preview ?? '')}</small></span></button>`;

function middle() {
  const { place, items, count, search, find, loading, more } = state;
  const problem = state.problem || (!place && Object.values(shared.problems)[0]);
  const box = place && boxOf(place);
  const name = place?.flagged ? 'Flagged' : box ? boxName(box) : 'Mail';
  const number = find || place?.flagged ? items.length : count;
  const about =
    loading && !items.length
      ? 'Loading…'
      : `${number}${more && (find || place?.flagged) ? '+' : ''} message${number === 1 ? '' : 's'}`;
  const end = problem
    ? `<div class="mail-note problem" data-key="end"><p>${esc(problem)}</p><button class="text-button" ${on('mail:reload')}>Try Again</button></div>`
    : more
      ? `<button class="mail-more" data-key="end" ${on('mail:more')}>${loading ? 'Loading…' : 'Load More'}</button>`
      : !items.length && !loading
        ? `<p class="empty" data-key="end">${find ? 'Nothing found' : 'No messages'}</p>`
        : '';
  return `<header class="bar"><div class="title"><b ${box && !box.role && !place.flagged ? 'translate="no"' : ''}>${esc(name)}</b><small>${about}</small></div><span class="grow"></span>${toolGroup([{ action: 'mail:compose', label: 'New message', icon: 'compose' }])}</header><form class="search-field" data-form="mail-find">${symbol('search', 2)}<input type="search" id="mail-find" value="${esc(search)}" placeholder="Search" aria-label="Search in this mailbox" autocomplete="off" maxlength="200"></form><div class="column-list" data-scroll="middle">${items.map(row).join('')}${end}</div>`;
}

const textWithLinks = (text) =>
  splitLinks(text)
    .map((piece) =>
      piece.link
        ? `<button class="link" ${on('mail:link', piece.link)}>${esc(piece.text)}</button>`
        : esc(piece.text),
    )
    .join('');

function notes({ html }, { formatted, pictures, made }) {
  if (!html) return '';
  const show = formatted ? 'Show as Text' : 'Show Formatted';
  const load =
    formatted && made.remote && !pictures
      ? `<button class="text-button" ${on('mail:pictures')} title="The sender can then see that you read this message, and from where.">Load Pictures</button>`
      : '';
  const text =
    load !== ''
      ? 'Pictures from the internet are not loaded, because they inform the sender that you have read this message.'
      : formatted
        ? 'The message is shown as the sender designed it.'
        : 'Only the text of this message is shown.';
  return `<div class="mail-note"><p>${text}</p>${load}<button class="text-button" ${on('mail:format')}>${show}</button></div>`;
}

const fileButton = ({ part, name, size, busy }) =>
  `<button class="mail-file" ${on('mail:save', part)} ${busy ? 'disabled' : ''} title="Save in ${esc(placeName(placeOfKind('mail')))}">${symbol('attach')}<span>${esc(name)}</span><small>${busy ? 'Saving…' : formatBytes(size)}</small>${symbol('downloads', 2)}</button>`;

/** `view` is empty for the picture of a tab, which shows the text. */
function letterBody(view = state.view.made ? state.view : {}) {
  const { letter, letterProblem, uid } = state;
  if (letterProblem)
    return `<div class="mail-note problem"><p>${esc(letterProblem)}</p><button class="text-button" ${on('mail:open', uid)}>Try Again</button></div>`;
  if (!letter) return `<p class="empty">${uid == null ? 'No message selected' : 'Loading…'}</p>`;
  const { from, to, cc, subject, time, text } = letter;
  const people = (label, list) =>
    list.length
      ? `<small dir="auto" title="${esc(list.map(({ address }) => address).join(', '))}">${t(`${label}:`)} ${esc(list.map(nameOf).join(', '))}</small>`
      : '';
  // Pictures that the formatted letter shows are no files for the reader.
  const files = letter.files.filter(({ id }) => !(id && view.made?.wanted.includes(id)));
  const name = nameOf(from);
  const address = from.name && from.address ? `<small>${esc(from.address)}</small>` : '';
  return `<article class="letter ${view.formatted ? 'formatted' : ''}"><header data-from="${esc(JSON.stringify(from))}">${avatar(esc(initialsOf(name)), hueOf(from.address || name))}<div><b dir="auto">${esc(name)} ${address}</b><span dir="auto">${esc(subject || t('No subject'))}</span>${people('To', to)}${people('Cc', cc)}</div><time title="${esc(longTime(time))}">${shortTime(time)}</time></header>${state.invite ? inviteCard(state.invite) : ''}${notes(letter, view)}${files.length ? `<div class="mail-files">${files.map(fileButton).join('')}</div>` : ''}${view.formatted ? '<div class="letter-frame"></div>' : `<p dir="auto">${textWithLinks(text)}</p>`}</article>`;
}

function letterTools() {
  const { letter, uid } = state;
  const one = rowOf(uid);
  if (!letter || !one) return '';
  const role = roleHere();
  const back = ['archive', 'junk', 'trash'].includes(role);
  return (
    toolGroup([
      back
        ? { action: 'mail:move', value: 'inbox', label: 'Move to Inbox', icon: 'inbox' }
        : { action: 'mail:move', value: 'archive', label: 'Archive', icon: 'archive' },
      {
        action: 'mail:move',
        value: 'trash',
        label: role === 'trash' ? 'Delete forever' : 'Move to Trash',
        icon: 'trash',
      },
      {
        action: 'mail:flag',
        label: 'Flag',
        icon: 'flag',
        pressed: Boolean(one.flagged),
      },
    ]) +
    toolGroup([
      { action: 'mail:reply', label: 'Reply', icon: 'reply' },
      { action: 'mail:reply-all', label: 'Reply all', icon: 'replyAll' },
      { action: 'mail:forward', label: 'Forward Message', icon: 'passOn' },
    ])
  );
}

const welcome = () =>
  `<div class="mail-welcome">${symbol('inbox', 1.4)}<h2>${shared.problem ? 'Mail did not start' : 'Add your mail account'}</h2><p>${shared.problem ? esc(shared.problem) : 'Mail works with every provider that offers IMAP. Calendar and Contacts can use the same account. Your password stays on this computer.'}</p><button class="text-button" ${shared.problem ? on('mail:start') : on('accounts:add')}>${shared.problem ? 'Try Again' : 'Add Account…'}</button></div>`;

function render() {
  starting ??= loadAccounts();
  queueMicrotask(placeFrame);
  const className = 'mail three-columns';
  if (!shared.accounts || !accounts().length) {
    const waits = !shared.accounts && !shared.problem;
    return {
      className,
      sidebar: sidebarNav(''),
      middle: '',
      heading: '',
      body: waits ? '<p class="empty">Loading…</p>' : welcome(),
    };
  }
  const { writing } = state;
  return {
    className,
    page: writing ? `compose-${writing.id}` : 'letters',
    sidebar: sidebarNav(accounts().map(accountGroup).join('')),
    middle: middle(),
    heading: writing ? `<div class="title"><b>${composeTitle(writing)}</b></div>` : '',
    tools: writing ? composeTools(writing) : letterTools(),
    body: writing ? renderCompose(writing) : letterBody(),
    still: writing ? undefined : () => letterBody({}),
  };
}

/* ---------- Menus ---------- */

const tabRow = (action, value) => item('Open in New Tab', action, value);

function messageItems(one, keys = true) {
  const role = roleHere();
  const options = (more) => ({ ...more, disabled: !one, ...(keys ? {} : { keys: '' }) });
  const uid = one?.uid ?? '';
  const move = (label, to, icon, shortcut) =>
    role === to
      ? ''
      : item(label, 'mail:move-one', `${to} ${uid}`, options({ icon, keys: shortcut }));
  return (
    item(
      one?.flagged ? 'Unflag' : 'Flag',
      'mail:flag',
      uid,
      options({ keys: '⇧⌘L', icon: 'flag' }),
    ) +
    item(
      one?.read ? 'Mark as Unread' : 'Mark as Read',
      'mail:unread',
      uid,
      options({ keys: '⇧⌘U', icon: 'inbox' }),
    ) +
    line +
    move('Archive', 'archive', 'archive', '⌃⌘A') +
    move('Move to Junk', 'junk', 'close', '⇧⌘J') +
    (role === 'inbox' ? '' : move('Move to Inbox', 'inbox', 'inbox', '')) +
    item(
      role === 'trash' ? 'Delete Forever…' : 'Move to Trash',
      'mail:move-one',
      `trash ${uid}`,
      options({ icon: 'trash', keys: '⌘⌫' }),
    )
  );
}

function menus() {
  const writes = Boolean(state.writing);
  const none = !accounts().length;
  const disabled = !state.letter;
  const account = state.place?.account ?? accounts()[0]?.id;
  const boxes = boxesOf(account).slice(0, 9);
  return {
    app:
      item('Add Account…', 'accounts:add', '', { icon: 'plus' }) +
      submenu(
        'Remove Account',
        accounts()
          .map(({ id }) => item(`${esc(id)}…`, 'accounts:remove-ask', id))
          .join(''),
        { disabled: none },
      ),
    File:
      item('New Message', 'mail:compose', '', { keys: '⌘N', icon: 'compose', disabled: none }) +
      item('New Tab', 'tabs:new', APP, { keys: '⌘T' }) +
      item('Save as Draft', 'mail:save-draft', '', { keys: '⌘S', disabled: !writes }) +
      item('Attach File…', 'mail:attach', '', { keys: '⇧⌘A', icon: 'attach', disabled: !writes }) +
      line +
      item('Print…', 'mail:print', '', { keys: '⌘P', icon: 'printer', disabled }),
    Edit: item('Find…', 'mail:find', '', { keys: '⌥⌘F', icon: 'search', disabled: none }),
    ...(writes && {
      beforeView: { Format: item('Fonts…', 'font:open', APP, { icon: 'letters' }) },
    }),
    View: item('Show Messages Formatted', 'mail:always', '', { checked: prefs.mailFormatted }),
    afterView: {
      Mailbox:
        boxes
          .map((box, i) =>
            item(
              esc(boxName(box)),
              'mail:box',
              placeValue({ account, box: box.name, flagged: false }),
              {
                keys: `⌘${i + 1}`,
                checked: isShown(account, box.name),
                isOwn: !box.role,
              },
            ),
          )
          .join('') +
        line +
        item('Get New Mail', 'mail:refresh', '', { keys: '⇧⌘N', icon: 'reload', disabled: none }),
      Message:
        item('Send', 'mail:send', '', { keys: '⇧⌘D', icon: 'send', disabled: !writes }) +
        line +
        item('Reply', 'mail:reply', '', { keys: '⌘R', icon: 'reply', disabled }) +
        item('Reply All', 'mail:reply-all', '', { keys: '⇧⌘R', icon: 'replyAll', disabled }) +
        item('Forward Message', 'mail:forward', '', { keys: '⇧⌘F', icon: 'passOn', disabled }) +
        line +
        messageItems(writes ? undefined : rowOf(state.uid)),
    },
  };
}

/* ---------- Start ---------- */

const uidOf = (value) => (value ? Number(value) : state.uid);

export const mail = {
  render,
  menus,
  init() {
    initMailPeople();
    initInviteCard(() => state.invite, draw);
    initOnlineAccounts();
    useTabs(APP, {
      state,
      fresh: () => {
        const { place, items, count, more, find } = state;
        // The list of a search is not the one of the mailbox.
        return fresh(find ? { place, isOld: true } : { place, items, count, more });
      },
      title: titleOf,
      ready: wake,
      rests: rest,
      holds: holdLetter,
      fills: ({ writing }) => Boolean(writing),
      keeps: ({ place, uid }) => place && { ...place, uid },
      takes,
    });
    guardClose(APP, holdLetters);
    onAccounts(async (added) => {
      knowAccounts({ again: true });
      // Mail was not needed yet, and asks when it is.
      if (!shared.accounts && !starting) return;
      if (added) delete shared.boxes[added];
      for (const tab of allTabs()) {
        if (added && tab.place?.account === added) tab.place = null;
        Object.assign(tab, { ...closed(), items: [], count: 0, more: false, problem: '' });
        tab.isOld = true;
      }
      shared.problem = '';
      await loadAccounts();
      const inbox = added && boxFor(added, 'inbox');
      if (inbox && state.place?.account !== added) show({ account: added, box: inbox.name });
      else if (state.isOld) reload();
    });
    initMailCompose(state, accounts, (account, role) => {
      const box = boxFor(account, role);
      // The first draft or the first sent letter makes its mailbox.
      if (!box) return loadBoxes(account);
      reloadAt({ account, box: box.name });
    });
    registerActions({
      'mail:print': () =>
        state.letter && printText('mail', state.letter.subject || 'Letter', printed(state.letter)),
      'mail:start': () => {
        shared.problem = '';
        starting = loadAccounts();
      },
      'mail:open': (uid) => open(Number(uid)),
      'mail:open-tab': (uid) => openTab(Number(uid)),
      'mail:box-tab': (value) => newTab(APP, { ...placed(JSON.parse(value)), isOld: true }),
      'mail:box': (value) => show(JSON.parse(value)),
      'mail:reload': () => (state.place ? reload() : loadAccounts()),
      'mail:refresh': () => {
        accounts().forEach(({ id }) => loadBoxes(id));
        reload({ keepOlder: true });
      },
      'mail:more': loadMore,
      'mail:find': () => $('#mail-find')?.focus(),
      'mail:compose': () => write(),
      'mail:with-files': (list) => composeWith(JSON.parse(list)),
      'mail:write-to': (address) => composeTo(`mailto:${encodeURIComponent(address)}`),
      'mail:write-text': (text) => composeTo(`mailto:?body=${encodeURIComponent(text)}`),
      'mail:reply': () => answer(false),
      'mail:reply-all': () => answer(true),
      'mail:forward': () => {
        if (state.letter) compose(state.place.account, forwardOf(state.letter, spotOf(here())));
      },
      'mail:move': (role) => moveTo(role),
      'mail:move-one': (value) => {
        const [role, uid] = value.split(' ');
        moveTo(role, uidOf(uid));
      },
      'mail:erase': (value) => {
        closeLayer();
        erase(JSON.parse(value));
      },
      'mail:flag': (value) => mark('flagged', !rowOf(uidOf(value))?.flagged, uidOf(value)),
      'mail:unread': (value) => mark('read', !rowOf(uidOf(value))?.read, uidOf(value)),
      'mail:save': saveFile,
      'mail:format': () => format(!state.view.formatted),
      'mail:pictures': () => format(true, true),
      'mail:always': () => setPref('mailFormatted', !prefs.mailFormatted),
      // Here the address itself is there to read, unless some of its letters only look alike.
      'mail:link': (link, { textContent }) =>
        /^http/.test(link) && [textContent, `${textContent}/`].includes(link)
          ? runAction('mail:go', link)
          : askLink(link),
    });
    addContextMenu('.mail-row', ({ dataset }) => {
      const one = rowOf(Number(dataset.value));
      return one && tabRow('mail:open-tab', one.uid) + line + messageItems(one, false);
    });
    addContextMenu('.mail .sidebar [data-action="mail:box"]', ({ dataset }) =>
      tabRow('mail:box-tab', dataset.value),
    );
    onMiddleClick('.mail-row', ({ dataset }) => runAction('mail:open-tab', dataset.value));
    onMiddleClick('.mail .sidebar [data-action="mail:box"]', ({ dataset }) =>
      runAction('mail:box-tab', dataset.value),
    );
    // The number in the dock is there before Mail was opened.
    if (system) starting = loadAccounts();
    onSystem('mail', onNews);
    onSystem('link', (number) => {
      if ($('.letter-frame')) askLink(state.view.made?.links[number]);
    });
    window.addEventListener('blur', onBlur);
    document.addEventListener(
      'scroll',
      ({ target }) => {
        if (!target.matches?.('.mail .column-list')) return;
        if (target.scrollHeight - target.scrollTop - target.clientHeight < 300) loadMore();
      },
      true,
    );
    document.addEventListener('submit', ({ target }) => {
      if (target.dataset.form === 'mail-find') findText();
    });
    document.addEventListener('input', ({ target }) => {
      if (target.id !== 'mail-find') return;
      state.search = target.value;
      if (!target.value) findText();
    });
  },
};
