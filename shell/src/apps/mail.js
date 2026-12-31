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
  openingOfAnswer,
  openingOfForward,
  picturesIn,
  roles,
  shortAddress,
  shortTime,
  sortBoxes,
  splitLinks,
  spotOf,
} from '../data/mail.js';
import { ask } from '../data/mail-ask.js';
import { blockRule } from '../data/mail-rules.js';
import { ALL, firstOfAll, freshOfAll, isUnified, nextOfAll, numbered } from '../data/mail-lists.js';
import { searchOf } from '../data/mail-search.js';
import { inThreads, mayHaveThread } from '../data/mail-threads.js';
import { onAccounts } from '../data/online.js';
import { placeName, placeOfKind } from '../data/places.js';
import { pageOf } from '../data/mail-page.js';
import { pageOfDraft, pageWithOriginal } from './mail-sheet.js';
import { addContextMenu, showContextMenu } from '../shell/context-menu.js';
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
import { initMailBoxes } from './mail-boxes.js';
import { initMailHelper, onLetters } from './mail-helper.js';
import { initMailLater, later } from './mail-later.js';
import { initMailPeople } from './mail-people.js';
import { initMailSearch } from './mail-search-panel.js';
import { initMailSettings, settingsPage } from './mail-settings.js';
import {
  compose,
  composeTitle,
  composeTools,
  initMailCompose,
  holdLetter,
  holdLetters,
  leaveCompose,
  MOST_BYTES,
  placeSheet,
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
/** What Gmail sorts new letters into, by the words of its search. */
const categories = {
  primary: 'Primary',
  social: 'Social',
  promotions: 'Promotions',
  updates: 'Updates',
  forums: 'Forums',
};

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
  /** What the list shows: { account, box, flagged, category }, see also mail-lists.js. */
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
  /** Only letters that nobody has read. */
  unread: false,
  /** Where the next part of a list of all accounts begins, for each of them. */
  cursors: null,
  problem: '',
  /** The numbers of the letters that were chosen together. */
  chosen: [],
  /** The settings of Mail are shown instead of a letter. */
  settings: false,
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
  /** The other letters of its conversation, oldest first, or null. */
  thread: null,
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
/** Whether Gmail stands behind an account. Its mailboxes are labels, and a letter can have several. */
const hasLabels = (account) => boxesOf(account).some(({ labels }) => labels);
const rowOf = (uid, tab = state) =>
  tab.items.find((one) => one.uid === uid) ??
  tab.thread?.find((one) => one.uid === uid) ??
  (tab.row?.uid === uid ? tab.row : undefined);
/** The meaning of the mailbox of a letter, or of the list. */
const roleHere = (tab = state, uid = null) => {
  if (!tab.place) return null;
  const real = uid === null ? null : rowOf(uid, tab)?.real;
  if (real) return boxOf(real)?.role ?? null;
  return isUnified(tab.place) ? 'inbox' : boxOf(tab.place)?.role;
};
/** All letters of the list that stand in one row with this one. */
const groupOf = (uid, tab = state) => {
  if (uid == null) return [];
  const group = prefs.mailThreads
    ? inThreads(tab.items).find(({ all }) => all.some((one) => one.uid === uid))
    : null;
  return group ? group.all.map((one) => one.uid) : [uid];
};
/** What the buttons and menus work with: what was chosen, or the open conversation. */
const targets = () => (state.chosen.length ? state.chosen : groupOf(state.uid));

/** Where the open letter is, as the bridge wants to know it. */
const here = (uid = state.uid, tab = state) => {
  // In a list of several mailboxes the number stands for a letter somewhere else.
  const { account, ...spot } = rowOf(uid, tab)?.real ?? { ...tab.place, uid };
  return { account, ...spotOf(spot) };
};
const allTabs = () => tabStates(APP).map((tab) => tab.state);
const isSame = (one, other) => one?.account === other?.account && one?.box === other?.box;
/** The tabs with this mailbox, also those that show it together with others. */
const tabsAt = (place) =>
  allTabs().filter(
    (tab) =>
      isSame(tab.place, place) ||
      (tab.place && isUnified(tab.place) && boxOf(place)?.role === 'inbox'),
  );
const isSpot = (one, other) =>
  isSame(one, other) && one.uid === other.uid && one.validity === other.validity;
/** Every row that stands for one of these letters, in all tabs. */
const rowsAt = (spots) =>
  allTabs().flatMap((tab) =>
    tab.place
      ? [...new Set([...tab.items, ...(tab.thread ?? []), tab.row].filter(Boolean))].filter((row) =>
          spots.some((spot) => isSpot(here(row.uid, tab), spot)),
        )
      : [],
  );
/** The account that a new letter is from. */
const accountHere = () =>
  (state.uid !== null && rowOf(state.uid)?.real?.account) ||
  (state.place && !isUnified(state.place) ? state.place.account : accounts()[0]?.id);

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
    if (tab.place && !isUnified(tab.place) && !ids.includes(tab.place.account))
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
  const all = accounts().length > 1;
  Object.assign(state, placed(all ? { ...ALL } : { account: inbox[0], box: inbox[1].name }));
  reload();
}

async function loadBoxes(account) {
  const wasKnown = Boolean(boxFor(account, 'inbox'));
  try {
    shared.boxes[account] = sortBoxes(await ask('boxes', { account }));
    delete shared.problems[account];
  } catch ({ message }) {
    shared.problems[account] = message;
  }
  const { place } = state;
  begin();
  countUnread();
  draw();
  if (wasKnown || !boxFor(account, 'inbox')) return;
  // The lists of all accounts were made without this one.
  for (const tab of allTabs()) if (isUnified(tab.place)) tab.isOld = true;
  if (place === state.place && isUnified(place)) reload();
}

const placed = (place) => ({
  ...{ place, search: '', find: '', unread: false, items: [], count: 0, more: false },
  ...{ cursors: null, chosen: [], settings: false },
});

/** What the server is asked for, next to the place. */
const wish = ({ place, find, unread }) => {
  const text = [place.category && `category:${place.category}`, find].filter(Boolean).join(' ');
  const search = searchOf(text);
  return { find: text, ...(search && { search }), ...(unread && { unread }) };
};
/** The mailboxes behind a list of all accounts. */
const inboxes = () =>
  accounts().flatMap(({ id }) => {
    const box = boxFor(id, 'inbox');
    return box ? [{ account: id, box: box.name }] : [];
  });

async function show(place) {
  leaveCompose();
  Object.assign(state, placed(place), closed());
  await reload();
}

/** Asks for the newest part of the list. Older letters that are shown already stay there. */
async function reload({ keepOlder = false } = {}) {
  const { place } = state;
  if (!place) return;
  if (place.waiting) return draw();
  const mine = thisTab(APP);
  const asked = state.asked + 1;
  Object.assign(state, { asked, loading: true, problem: '', isOld: false });
  draw();
  const isNow = () => mine()?.asked === asked;
  try {
    if (isUnified(place)) {
      const list = keepOlder
        ? await freshOfAll(place, inboxes(), wish(state), state)
        : await firstOfAll(place, inboxes(), wish(state));
      if (!isNow()) return;
      Object.assign(mine(), { ...list, loading: false });
      return draw();
    }
    const { items, count, more, validity } = await ask('list', { ...place, ...wish(state) });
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
  const { place, items, cursors } = state;
  if (state.loading || !state.more || !items.length) return;
  const mine = thisTab(APP);
  const asked = state.asked + 1;
  Object.assign(state, { asked, loading: true });
  draw();
  const isNow = () => mine()?.asked === asked;
  try {
    if (isUnified(place)) {
      const list = await nextOfAll(place, inboxes(), wish(state), cursors);
      if (!isNow()) return;
      Object.assign(mine(), { ...list, items: [...items, ...list.items], loading: false });
      return draw();
    }
    const next = await ask('list', { ...place, ...wish(state), before: items.at(-1).uid });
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
  // The conversation stays while somebody goes from one of its letters to another.
  const thread = tab.thread?.some((one) => one.uid === uid) ? tab.thread : null;
  Object.assign(tab, closed(), { uid, row, thread, chosen: [], settings: false });
  draw();
  if (tab === state) $('[data-window="mail"] .body')?.scrollTo(0, 0);
  read(mine);
}

/** Fetches the letter that a tab has open. */
async function read(mine = thisTab(APP)) {
  const { uid, place } = mine();
  const spot = here(uid, mine());
  /** The tab, as long as it still has this letter open. */
  const now = () => {
    const tab = mine();
    return tab?.uid === uid && isSame(tab.place, place) ? tab : null;
  };
  let letter;
  try {
    letter = await ask('read', spot);
  } catch ({ message }) {
    if (!now()) return;
    now().letterProblem = message;
    return draw();
  }
  let tab = now();
  if (!tab) return;
  if (roleHere(tab, uid) === 'drafts') {
    const page = await pageOfOwn(letter, spot);
    tab = now();
    if (!tab) return;
    Object.assign(tab, closed());
    return compose(spot.account, openedDraft(letter, spotOf(spot), page), null, mine);
  }
  tab.letter = letter;
  // After a restart the list may not reach back to it.
  if (!rowOf(uid, tab)) tab.row = { ...rowFrom(letter), uid };
  if (!tab.thread) readThread(letter, spot, now);
  inviteIn(letter, spot.account).then((invite) => {
    if (!invite || now()?.letter !== letter) return;
    now().invite = invite;
    draw();
  });
  if (prefs.mailFormatted && letter.html && tab.view.formatted === undefined)
    tab.view = { formatted: true, pictures: false };
  if (tab === state) makePage();
  draw();
  // The whole conversation is read together, as its row says it.
  mark('read', true, groupOf(uid, tab), tab);
}

/** The text of a draft with its bold words and pictures, or nothing when it is a plain one. */
async function pageOfOwn(letter, spot) {
  if (!letter.html) return {};
  const pictures = await picturesOf(letter, spot, picturesIn(letter));
  const html = pageOfDraft(letter.html, pictures);
  return html ? { html, inside: Object.keys(pictures) } : {};
}

/** The other letters of the conversation, also those that the user wrote. */
async function readThread(letter, spot, now) {
  const { items, row } = now();
  if (!prefs.mailThreads || !mayHaveThread({ ...letter, thread: row?.thread }, items)) return;
  const about = { account: spot.account, box: spot.box };
  const found = await ask('thread', {
    ...{ ...about, thread: row?.thread, root: letter.references?.[0] || letter.id },
  }).catch(() => []);
  if (now()?.letter !== letter || found.length < 2) return;
  now().thread = found.map(({ box, validity, ...one }) =>
    box === spot.box && one.uid === spot.uid
      ? (rowOf(now().uid, now()) ?? one)
      : numbered({ ...one, real: { account: spot.account, box, validity, uid: one.uid } }),
  );
  draw();
}

const rowFrom = ({ from, to, subject, time, flagged }) => ({
  ...{ from, to, subject, time, flagged: Boolean(flagged), read: false },
});

/* ---------- Tabs ---------- */

/** A letter of this list, or a whole mailbox, in a tab of its own. */
function openTab(uid) {
  const { place, items, count, more, search, find, unread, cursors } = state;
  const row = rowOf(uid);
  if (row) newTab(APP, { place, items, count, more, search, find, unread, cursors, uid, row });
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

const nameOfPlace = (place) => {
  if (!place) return 'umails';
  if (place.waiting) return 'Scheduled';
  if (place.category) return categories[place.category];
  if (isUnified(place)) return place.flagged ? 'All Flagged' : 'All Inboxes';
  const box = boxOf(place);
  return place.flagged ? 'Flagged' : box ? boxName(box) : 'umails';
};

const titleOf = ({ writing, uid, letter, row, place, settings }) => {
  if (writing) return writing.draft.subject.trim() || 'New Message';
  if (settings) return 'umails Settings';
  if (uid !== null) return (letter ?? row)?.subject || 'No subject';
  return nameOfPlace(place);
};

const takes = ({ account, box, flagged, category, uid, validity }) =>
  typeof account === 'string' && typeof box === 'string'
    ? {
        place: {
          ...{ account, box, flagged: flagged === true },
          ...(categories[category] && { category }),
          ...(Number.isInteger(validity) && { validity }),
        },
        isOld: true,
        uid: Number.isInteger(uid) ? uid : null,
      }
    : null;

/* ---------- Changing ---------- */

function countUnread() {
  setBadge(
    'mail',
    accounts().reduce((sum, { id }) => sum + unreadOf(id), 0),
  );
}

/** Letters by their mailboxes, as the bridge wants them: [{ account, box, validity, uid or uids }]. */
function bundles(spots) {
  const all = new Map();
  for (const { uid, ...place } of spots) {
    const key = JSON.stringify(place);
    if (!all.has(key)) all.set(key, { ...place, uids: [] });
    all.get(key).uids.push(uid);
  }
  return [...all.values()].flatMap(({ uids, ...place }) =>
    uids.length === 1
      ? [{ ...place, uid: uids[0] }]
      : Array.from({ length: Math.ceil(uids.length / 500) }, (_, i) => ({
          ...place,
          uids: uids.slice(i * 500, i * 500 + 500),
        })),
  );
}

/** Adds to the number of unread letters of the mailboxes, and gives back what takes it back. */
function countMore(spots, step) {
  const before = new Map();
  for (const spot of spots) {
    const box = boxOf(spot);
    if (box?.role !== 'inbox') continue;
    if (!before.has(box)) before.set(box, box.unread);
    box.unread = Math.max(0, box.unread + step);
  }
  const now = [...before].map(([box, unread]) => [box, unread, box.unread]);
  countUnread();
  return () => {
    // Unless the server has told another number meanwhile.
    for (const [box, unread, after] of now) if (box.unread === after) box.unread = unread;
    countUnread();
  };
}

/** `uids` are letters of a tab: one or several. */
async function mark(name, value, uids = state.uid, tab = state) {
  const spots = [uids]
    .flat()
    .filter((uid) => rowOf(uid, tab) && Boolean(rowOf(uid, tab)[name]) !== value)
    .map((uid) => here(uid, tab));
  if (!spots.length) return;
  const set = (now) => {
    for (const row of rowsAt(spots)) row[name] = now;
    draw();
  };
  set(value);
  const back = name === 'read' ? countMore(spots, value ? -1 : 1) : () => {};
  draw();
  try {
    for (const about of bundles(spots)) await ask('mark', { ...about, mark: name, on: value });
  } catch (error) {
    back();
    set(!value);
    fail('The change was not saved')(error);
  }
}

/** Takes letters out of the list at once, and opens the next one. `work` tells the server. */
async function takeAway(uids, work) {
  const rows = uids.map((uid) => rowOf(uid)).filter(Boolean);
  if (!rows.length) return false;
  const spots = rows.map(({ uid }) => here(uid));
  const isGone = (one, tab) => spots.some((spot) => isSpot(here(one.uid, tab), spot));
  const index = state.items.findIndex(({ uid }) => uids.includes(uid));
  const wasOpen = uids.includes(state.uid);
  const role = roleHere();
  const back = countMore(
    spots.filter((_spot, at) => !rows[at].read),
    -1,
  );
  for (const tab of new Set(spots.flatMap(tabsAt))) {
    const isOpen = tab.uid !== null && isGone({ uid: tab.uid }, tab);
    const left = tab.items.filter((one) => !isGone(one, tab));
    tab.count = Math.max(0, tab.count - (tab.items.length - left.length));
    const thread = tab.thread?.filter((one) => !isGone(one, tab)) ?? null;
    if (isOpen) Object.assign(tab, closed());
    Object.assign(tab, { items: left, thread: isOpen ? null : thread, chosen: [] });
  }
  const next = index < 0 ? null : (state.items[index] ?? state.items[index - 1]);
  draw();
  if (wasOpen && next && role !== 'drafts') open(next.uid);
  try {
    for (const about of bundles(spots)) await work(about);
    return true;
  } catch (error) {
    back();
    fail('The message was not moved')(error);
    new Set(spots.map(({ account, box }) => JSON.stringify({ account, box }))).forEach((place) =>
      reloadAt(JSON.parse(place)),
    );
    return false;
  }
}

const wordFor = (count) => (count === 1 ? 'The message was moved' : `${count} messages were moved`);

/** `target` is a meaning, such as trash, or { into }, the name of a mailbox. */
async function moveTo(target, uids = state.uid) {
  const list = [uids].flat().filter((uid) => uid != null && rowOf(uid));
  if (!list.length) return;
  const into = target.into === undefined ? { to: target } : target;
  if (target === 'trash' && list.every((uid) => roleHere(state, uid) === 'trash'))
    return askErase(list);
  const about = list.map((uid) => ({ id: rowOf(uid).id, spot: here(uid) }));
  const isDone = await takeAway(list, (place) => ask('move', { ...place, ...into }));
  if (!isDone) return;
  // The first letter that goes there makes the mailbox.
  for (const account of new Set(about.map(({ spot }) => spot.account)))
    if (into.to && !boxFor(account, into.to)) loadBoxes(account);
  // Without a name nobody finds a letter again.
  if (about.every(({ id }) => id))
    offerUndo(wordFor(about.length), () => bringLetters(about, into));
}

/** Puts letters back into the mailboxes where they were. */
async function bringLetters(about, into) {
  const places = Map.groupBy(about, ({ spot }) => JSON.stringify([spot.account, spot.box]));
  for (const [place, list] of places) {
    const [account, box] = JSON.parse(place);
    const from = into.into ?? into.to;
    await ask('back', { account, ids: list.map(({ id }) => id), from, into: box }).then(
      () => reloadAt({ account, box }),
      fail('The message was not moved'),
    );
  }
}

/* ---------- Undo ---------- */

/**
 * The last thing that can be taken back: { text, run, last }. It is offered for a moment, and `last`
 * runs when something else takes its place.
 */
let undo = null;
let undoEnds = 0;

function offerUndo(text, run, { time = 8000, last } = {}) {
  clearTimeout(undoEnds);
  // A letter that waits to be sent leaves now, because nobody can take it back any more.
  undo?.last?.();
  undo = { text, run, last };
  const mine = undo;
  undoEnds = setTimeout(() => undo === mine && endUndo(), time);
  undoEnds.unref?.();
  draw();
}

function endUndo() {
  clearTimeout(undoEnds);
  undo = null;
  draw();
}

function takeBack() {
  const { run } = undo ?? {};
  endUndo();
  run?.();
}

const askErase = (uids) => {
  const about = uids.length === 1 ? here(uids[0]) : uids.map((uid) => here(uid));
  const title =
    uids.length === 1 ? 'Delete this message forever?' : `Delete ${uids.length} messages forever?`;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Delete the message"><h2>${title}</h2><p>It will also be deleted on the server. This cannot be undone.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('mail:erase', JSON.stringify(about))}>Delete</button></div></div>`,
    { dim: true },
  );
};

/** The question can stay open for a while, and then the list may show another mailbox or new numbers. */
async function erase(about) {
  const spots = [about].flat();
  const shown = spots.map((spot) => state.items.find(({ uid }) => isSpot(here(uid), spot))?.uid);
  if (shown.every((uid) => uid !== undefined)) return takeAway(shown, (now) => ask('erase', now));
  for (const place of bundles(spots))
    await ask('erase', place)
      .catch(fail('The message was not deleted'))
      .then(() => reloadAt(place));
}

/** Writes to the people of the open letter. */
/** The draft with the letter as it looks, and not only its words. */
async function withOriginal(draft, letter, spot, isAnswer) {
  if (!letter.html) return draft;
  const pictures = await picturesOf(letter, spot, picturesIn(letter).slice(0, MOST_PICTURES));
  const opening = (isAnswer ? openingOfAnswer : openingOfForward)(letter);
  const html = pageWithOriginal(opening, letter.html, pictures, { isAnswer });
  if (!html) return draft;
  // Those that stand in the text do not come along as files once more.
  const inside = letter.files.filter(({ id }) => pictures[id]).map(({ part }) => part);
  return { ...draft, html, files: draft.files.filter(({ part }) => !inside.includes(part)) };
}

async function answer(all) {
  const { letter } = state;
  if (!letter) return;
  const place = here();
  const { account, ...spot } = place;
  const mine = thisTab(APP);
  const draft = await withOriginal(answerTo(letter, account, all), letter, place, true);
  compose(account, draft, spotOf(spot), mine);
}

async function forward() {
  const { letter } = state;
  if (!letter) return;
  const place = here();
  const mine = thisTab(APP);
  const draft = await withOriginal(forwardOf(letter, spotOf(place)), letter, place, false);
  compose(place.account, draft, null, mine);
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
  const account = accountHere();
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

/** Pictures of a letter as data addresses by their ids. */
async function picturesOf(letter, spot, wanted, goesOn = () => true) {
  const pictures = {};
  for (const { id, part } of letter.files.filter(({ id }) => id && wanted.includes(id))) {
    if (!goesOn()) break;
    const data = await ask('picture', { ...spot, part }).catch(() => null);
    if (data) pictures[id] = data;
  }
  return pictures;
}

/** Pictures that came with the letter. They are fetched from the server of the user. */
async function loadInside(letter) {
  const wanted = state.view.made.wanted.slice(0, MOST_PICTURES);
  if (!letter.files.some(({ id }) => id && wanted.includes(id))) return;
  const inside = await picturesOf(letter, here(), wanted, () => state.letter === letter);
  if (state.letter !== letter) return;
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
  if (unread != null && inbox) onLetters(account, inbox.name);
  if (unread != null && inbox)
    for (const tab of tabsAt({ account, box: inbox.name })) tab.isOld = !tab.find;
  if (state.isOld && windows.has(APP)) reload({ keepOlder: true });
  else draw();
}

function tell(news) {
  // Nobody has to read on a locked screen who wrote.
  const locked = screenIsLocked() || document.body.classList.contains('locked');
  if (locked || news.length > 3)
    return notify('mail', 'umails', `${news.length} new message${news.length > 1 ? 's' : ''}`);
  for (const { from, subject } of [...news].reverse())
    notify('mail', nameOf(from), subject || t('No subject'), { theirs: ['title', 'text'] });
}

/* ---------- Drawing ---------- */

const placeValue = (place) => JSON.stringify(place);
const isShown = (account, box, flagged = false, category = undefined) =>
  !state.settings &&
  state.place?.account === account &&
  state.place.box === box &&
  !state.place.waiting &&
  Boolean(state.place.flagged) === flagged &&
  state.place.category === category;

/** The one account that is shown, or undefined for the lists of all of them. */
const shownAccount = () =>
  accounts().length === 1
    ? accounts()[0]
    : accounts().find(({ id }) => id === state.place?.account);
const unreadOf = (id) => boxFor(id, 'inbox')?.unread ?? 0;

/** Says at the top of the sidebar whose letters these are, and opens the way to the others. */
function accountSwitch() {
  const one = shownAccount();
  const [name, host] = one ? one.address.split(/(?=@[^@]*$)/) : [t('All Accounts'), ''];
  const about = one ? host : `${accounts().length} accounts`;
  const face = one
    ? avatar(esc(initialsOf(one.address.split('@')[0])), hueOf(one.address))
    : `<span class="avatar" aria-hidden="true">${symbol('inbox', 2)}</span>`;
  return `<button class="mail-account" ${on('mail:accounts')} aria-haspopup="menu" title="${one ? esc(one.address) : 'Switch account'}">${face}<span><b translate="no" dir="auto">${esc(name)}</b><small ${one ? 'translate="no" dir="ltr"' : ''}>${esc(about ?? '')}</small></span>${symbol('chevron', 2.4)}</button>`;
}

/** The accounts as rows of a menu, with the number of letters that nobody has read. */
function accountItems() {
  const shown = shownAccount()?.id;
  const count = (unread) => (unread ? ` <small>${unread}</small>` : '');
  const all = accounts().reduce((sum, { id }) => sum + unreadOf(id), 0);
  return (
    (accounts().length > 1
      ? item(`${t('All Accounts')}${count(all)}`, 'mail:account', ALL.account, {
          checked: !shown,
        }) + line
      : '') +
    accounts()
      .map(({ id, address }) =>
        item(`${esc(address)}${count(unreadOf(id))}`, 'mail:account', id, {
          ...{ checked: id === shown, isOwn: true },
        }),
      )
      .join('')
  );
}

/** Goes to the inbox of an account. One that did not connect yet says there why. */
const showAccount = (id) =>
  show(
    id === ALL.account ? { ...ALL } : { account: id, box: boxFor(id, 'inbox')?.name ?? 'INBOX' },
  );

/** The lists that belong to no single account. */
function commonGroup(title = '') {
  const entry = (name, icon, place, more) => ({
    ...{ action: 'mail:box', value: placeValue(place), name, icon: symbol(icon), ...more },
  });
  const unread = accounts().reduce((sum, { id }) => sum + unreadOf(id), 0);
  const waiting = later.scheduled().length;
  const entries = [
    ...(accounts().length > 1
      ? [
          entry('All Inboxes', 'inbox', ALL, {
            count: unread || undefined,
            selected: isShown(ALL.account, ALL.box),
          }),
          entry(
            'All Flagged',
            'flag',
            { ...ALL, flagged: true },
            { selected: isShown(ALL.account, ALL.box, true) },
          ),
        ]
      : []),
    ...(waiting
      ? [
          entry(
            'Scheduled',
            'clock',
            { ...ALL, waiting: true },
            { count: waiting, selected: Boolean(state.place?.waiting) && !state.settings },
          ),
        ]
      : []),
  ];
  return entries.length ? navGroup(title, entries) : '';
}

function accountGroup({ id, address }) {
  const entries = boxesOf(id).flatMap((box) => {
    const entry = (name, icon, count, flagged, category) => ({
      action: 'mail:box',
      value: placeValue({ account: id, box: box.name, flagged, category }),
      name,
      icon: symbol(icon),
      count: count || undefined,
      selected: isShown(id, box.name, flagged, category),
    });
    const icon = roles[box.role] ?? (box.labels ? 'tag' : 'folder');
    const own = { ...entry(boxName(box), icon, box.unread, false), isOwn: !box.role };
    // Gmail has a mailbox with all flagged messages, and not only those of the inbox.
    if (box.role === 'starred') return [{ ...own, name: 'Flagged' }];
    if (box.role !== 'inbox') return [own];
    if (!box.labels) return [own, entry('Flagged', 'flag', 0, true)];
    return [
      own,
      ...Object.keys(categories).map((key) => entry(categories[key], 'chevron', 0, false, key)),
    ];
  });
  if (boxesOf(id).length)
    entries.push({
      ...{ action: 'mail:folder-new', value: id, name: 'New Mailbox…', icon: symbol('plus') },
    });
  const problem = shared.problems[id]
    ? `<button class="mail-warning" ${on('accounts:sign-in', id)} title="${esc(shared.problems[id])}">${symbol('info')}<span>Does not connect</span></button>`
    : '';
  const title = shownAccount() ? 'Mailboxes' : esc(address);
  return navGroup(title, entries) + problem;
}

/** All mailboxes, or those of the account that is shown. Its own come first then. */
function sidebar() {
  const one = shownAccount();
  const groups = !one
    ? commonGroup() + accounts().map(accountGroup).join('')
    : accounts().length === 1
      ? commonGroup() + accountGroup(one)
      : accountGroup(one) + commonGroup('All Accounts');
  return accountSwitch() + sidebarNav(groups);
}

/** In Sent and Drafts it matters who gets a letter. */
const personOf = (one) =>
  ['sent', 'drafts'].includes(roleHere(state, one.uid)) && one.to?.length
    ? `${t('To:')} ${one.to.map(nameOf).join(', ')}`
    : nameOf(one.from);

const chips = ({ labels = [] }) =>
  labels.map((name) => `<mark translate="no" dir="auto">${esc(name)}</mark>`).join('');

/** In a list of all accounts, each letter says to which one it came. */
const accountChip = ({ real }) => {
  if (!real || shownAccount()) return '';
  const all = accounts().map(({ address }) => address);
  const { address } = accounts().find(({ id }) => id === real.account) ?? {};
  return address
    ? `<mark class="account" style="--hue:${hueOf(address)}" translate="no" title="${esc(address)}">${esc(shortAddress(address, all))}</mark>`
    : '';
};

/** `one` can stand for a whole conversation, whose letters are in `all`. */
const row = ({ all = [], ...one }) => {
  const uids = all.length ? all.map(({ uid }) => uid) : [one.uid];
  const isChosen = uids.every((uid) => state.chosen.includes(uid));
  const isOpen = !state.settings && uids.includes(state.uid);
  const marks = `${one.files ? symbol('attach', 2) : ''}${one.answered ? symbol('reply', 2) : ''}${one.flagged ? symbol('flag', 2) : ''}`;
  return `<button class="mail-row ${isChosen ? 'chosen' : ''} ${one.read ? '' : 'is-new'}" data-key="${one.uid}" ${on('mail:open', one.uid)} ${isOpen ? 'aria-current="page"' : ''}><i class="${one.read ? '' : 'unread'}" ${on('mail:pick', one.uid)} title="Select">${symbol('check', 3)}</i><span><b dir="auto">${esc(personOf(one))}${uids.length > 1 ? ` <s>${uids.length}</s>` : ''}</b><time>${shortTime(one.time)}</time><em dir="auto">${esc(one.subject || t('No subject'))}</em>${marks ? `<u>${marks}</u>` : ''}<small dir="auto">${accountChip(one)}${chips(one)}${esc(one.preview ?? '')}</small></span></button>`;
};

/** While letters are chosen, the buttons above the list are for all of them. */
function chosenBar() {
  const { chosen } = state;
  const rows = chosen.map((uid) => rowOf(uid)).filter(Boolean);
  const isNew = rows.some(({ read }) => !read);
  const role = roleHere();
  return `<header class="bar mail-chosen"><div class="title"><b>${chosen.length === 1 ? '1 selected' : `${chosen.length} selected`}</b></div><span class="grow"></span>${toolGroup(
    [
      ['archive', 'trash', 'junk'].includes(role)
        ? { action: 'mail:move', value: 'inbox', label: 'Move to Inbox', icon: 'inbox' }
        : { action: 'mail:move', value: 'archive', label: 'Archive', icon: 'archive' },
      {
        ...{ action: 'mail:move', value: 'trash', icon: 'trash' },
        label: role === 'trash' ? 'Delete forever' : 'Move to Trash',
      },
      {
        ...{ action: 'mail:read-all', value: isNew ? 'on' : 'off', icon: isNew ? 'eye' : 'eyeOff' },
        label: isNew ? 'Mark as Read' : 'Mark as Unread',
      },
      { action: 'mail:more-for', label: 'More', icon: 'more' },
      { action: 'mail:choose-none', label: 'Cancel the selection', icon: 'close' },
    ],
  )}</header>`;
}

function middle() {
  const { place, items, count, search, find, unread, loading, more } = state;
  if (place?.waiting) return later.middle();
  const problem = state.problem || (!place && Object.values(shared.problems)[0]);
  const box = place && boxOf(place);
  const name = nameOfPlace(place);
  const isPart = Boolean(find || place?.flagged || place?.category || unread);
  const number = isPart ? items.length : count;
  const about =
    loading && !items.length
      ? 'Loading…'
      : `${number}${more && isPart ? '+' : ''} message${number === 1 ? '' : 's'}`;
  const end = problem
    ? `<div class="mail-note problem" data-key="end"><p>${esc(problem)}</p><button class="text-button" ${on('mail:reload')}>Try Again</button></div>`
    : more
      ? `<button class="mail-more" data-key="end" ${on('mail:more')}>${loading ? 'Loading…' : 'Load More'}</button>`
      : !items.length && !loading
        ? `<p class="empty" data-key="end">${find || unread ? 'Nothing found' : 'No messages'}</p>`
        : '';
  const canEmpty = ['trash', 'junk'].includes(box?.role) && items.length && !isPart;
  const empty = canEmpty
    ? `<div class="mail-note" data-key="empty"><p>${box.role === 'junk' ? 'Junk that you do not need can be deleted at once.' : 'Deleted messages stay here until you empty the Trash.'}</p><button class="text-button" ${on('mail:empty-ask')}>${box.role === 'junk' ? 'Empty Junk…' : 'Empty Trash…'}</button></div>`
    : '';
  const rows = (prefs.mailThreads ? inThreads(items) : items).map(row).join('');
  const bar = state.chosen.length
    ? chosenBar()
    : `<header class="bar"><div class="title"><b ${box && !box.role && !place.flagged ? 'translate="no"' : ''}>${esc(name)}</b><small>${about}</small></div><span class="grow"></span>${toolGroup(
        [
          {
            ...{ action: 'mail:only-unread', icon: 'eyeOff', pressed: unread },
            label: 'Only unread messages',
          },
          { action: 'mail:compose', label: 'New message', icon: 'compose' },
        ],
      )}</header>`;
  return `${bar}<form class="search-field" data-form="mail-find">${symbol('search', 2)}<input type="search" id="mail-find" value="${esc(search)}" placeholder="Search" aria-label="Search in this mailbox" autocomplete="off" maxlength="200"><button type="button" ${on('mail:search-panel')} aria-label="Search options" title="Search options">${symbol('sort', 2)}</button></form><div class="column-list" data-scroll="middle">${empty}${rows}${end}</div>${undoBar()}`;
}

const undoBar = () =>
  undo
    ? `<div class="mail-undo" role="status"><span>${esc(undo.text)}</span><button ${on('mail:undo')}>Undo</button></div>`
    : '';

const textWithLinks = (text) =>
  splitLinks(text)
    .map((piece) =>
      piece.link
        ? `<button class="link" ${on('mail:link', piece.link)}>${esc(piece.text)}</button>`
        : esc(piece.text),
    )
    .join('');

/** Letters of lists say themselves how to get no more of them. */
const listNote = ({ unsubscribe }) =>
  unsubscribe
    ? `<div class="mail-note"><p>This message was sent to a mailing list.</p><button class="text-button" ${on('mail:unsubscribe')}>Unsubscribe…</button></div>`
    : '';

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

/** Another letter of the conversation. */
const folded = (one) =>
  `<button data-key="${one.uid}" ${on('mail:open', one.uid)}>${avatar(esc(initialsOf(nameOf(one.from))), hueOf(one.from.address || nameOf(one.from)))}<span><b dir="auto">${esc(nameOf(one.from))}</b><small dir="auto">${esc(one.preview ?? '')}</small></span><time>${shortTime(one.time)}</time></button>`;

/** What stands under the names and the subject. */
function letterText(letter, view) {
  // Pictures that the formatted letter shows are no files for the reader.
  const files = letter.files.filter(({ id }) => !(id && view.made?.wanted.includes(id)));
  return `${state.invite ? inviteCard(state.invite) : ''}${listNote(letter)}${notes(letter, view)}${files.length ? `<div class="mail-files">${files.map(fileButton).join('')}</div>` : ''}${view.formatted ? '<div class="letter-frame"></div>' : `<p dir="auto">${textWithLinks(letter.text)}</p>`}`;
}

/** `view` is empty for the picture of a tab, which shows the text. */
function letterBody(view = state.view.made ? state.view : {}) {
  const { letter, letterProblem, uid } = state;
  if (letterProblem)
    return `<div class="mail-note problem"><p>${esc(letterProblem)}</p><button class="text-button" ${on('mail:open', uid)}>Try Again</button></div>`;
  // Its row in the list already says most of what stands above the text.
  const known = letter ?? (uid == null ? null : rowOf(uid));
  if (!known)
    return `<p class="empty">${state.chosen.length ? `${state.chosen.length} messages selected` : uid == null ? 'No message selected' : 'Loading…'}</p>`;
  const { from, to, cc, subject, time } = known;
  const people = (label, list) =>
    list?.length
      ? `<small dir="auto" title="${esc(list.map(({ address }) => address).join(', '))}">${t(`${label}:`)} ${esc(list.map(nameOf).join(', '))}</small>`
      : '';
  const name = nameOf(from);
  const address = from.name && from.address ? `<small>${esc(from.address)}</small>` : '';
  const others = state.thread ?? [];
  const at = others.findIndex((one) => one.uid === uid);
  const older = others.slice(0, Math.max(0, at)).map(folded).join('');
  const newer = others
    .slice(at + 1)
    .map(folded)
    .join('');
  const labels = chips(rowOf(uid) ?? {});
  const text = letter ? letterText(letter, view) : '<p class="empty">Loading…</p>';
  return `${older ? `<div class="mail-thread">${older}</div>` : ''}<article class="letter ${view.formatted ? 'formatted' : ''}"><header data-from="${esc(JSON.stringify(from))}">${avatar(esc(initialsOf(name)), hueOf(from.address || name))}<div><b dir="auto">${esc(name)} ${address}</b><span dir="auto">${esc(subject || t('No subject'))} ${labels}</span>${people('To', to)}${people('Cc', cc)}</div><time title="${esc(longTime(time))}">${shortTime(time)}</time></header>${text}</article>${newer ? `<div class="mail-thread">${newer}</div>` : ''}`;
}

function letterTools() {
  const { letter, uid } = state;
  const one = rowOf(uid);
  if (!letter || !one) return '';
  const role = roleHere(state, uid);
  const back = ['archive', 'junk', 'trash', 'later'].includes(role);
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
      { action: 'mail:snooze', label: 'Snooze…', icon: 'clock' },
      { action: 'mail:more-for', label: 'More', icon: 'more' },
    ]) +
    toolGroup([
      { action: 'mail:reply', label: 'Reply', icon: 'reply' },
      { action: 'mail:reply-all', label: 'Reply all', icon: 'replyAll' },
      { action: 'mail:forward', label: 'Forward Message', icon: 'passOn' },
    ])
  );
}

const welcome = () =>
  `<div class="mail-welcome">${symbol('inbox', 1.4)}<h2>${shared.problem ? 'umails did not start' : 'Add your mail account'}</h2><p>${shared.problem ? esc(shared.problem) : 'umails works with Gmail, Yahoo, iCloud and every other provider that offers IMAP. Calendar and Contacts can use the same account. Your password stays on this computer.'}</p><button class="text-button" ${shared.problem ? on('mail:start') : on('accounts:add')}>${shared.problem ? 'Try Again' : 'Add Account…'}</button></div>`;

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
  if (state.settings && !writing)
    return { className, page: 'settings', sidebar: sidebar(), middle: middle(), ...settingsPage() };
  if (state.place?.waiting && !writing)
    return { className, page: 'waiting', sidebar: sidebar(), middle: middle(), ...later.page() };
  return {
    className,
    page: writing ? `compose-${writing.id}` : 'letters',
    sidebar: sidebar(),
    middle: middle(),
    heading: writing ? `<div class="title"><b>${composeTitle(writing)}</b></div>` : '',
    tools: writing ? composeTools(writing) : letterTools(),
    body: writing ? renderCompose(writing) : letterBody(),
    still: writing ? undefined : () => letterBody({}),
    ready: (element) => writing && placeSheet(element, writing),
  };
}

/* ---------- Menus ---------- */

const tabRow = (action, value) => item('Open in New Tab', action, value);

/** The mailboxes of a person's own, for the menus. */
const ownBoxes = (account) => boxesOf(account).filter(({ role }) => !role);

/** Moving into a mailbox of one's own, and with Gmail also labels. */
function placeItems(uid) {
  const { account, box } = here(uid);
  const move = ownBoxes(account)
    .filter(({ name }) => name !== box)
    .map(({ name, title }) =>
      item(esc(title), 'mail:move-into', placeValue({ into: name, uid }), { isOwn: true }),
    );
  const has = rowOf(uid).labels ?? [];
  const labels = ownBoxes(account).map(({ name, title }) => {
    const checked = has.includes(title.replaceAll(' / ', '/'));
    return item(
      esc(title),
      'mail:label',
      placeValue({ label: name, title: title.replaceAll(' / ', '/'), on: !checked, uid }),
      { isOwn: true, checked },
    );
  });
  const add = item('New Mailbox…', 'mail:folder-new', account, { icon: 'plus' });
  return (
    submenu('Move to', move.join('') + (move.length ? line : '') + add, { icon: 'folder' }) +
    (hasLabels(account) ? submenu('Labels', labels.join('') + add, { icon: 'tag' }) : '')
  );
}

function messageItems(one, keys = true) {
  const role = one ? roleHere(state, one.uid) : roleHere();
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
    (one ? placeItems(uid) : '') +
    item('Snooze…', 'mail:snooze', uid, options({ icon: 'clock' })) +
    item(
      role === 'trash' ? 'Delete Forever…' : 'Move to Trash',
      'mail:move-one',
      `trash ${uid}`,
      options({ icon: 'trash', keys: '⌘⌫' }),
    ) +
    line +
    item('Messages from This Sender', 'mail:from', uid, options({ icon: 'search' })) +
    item('Create a Filter…', 'mail:rule-from', uid, options({ icon: 'sort' })) +
    item('Block Sender…', 'mail:block-ask', uid, options({ icon: 'close' })) +
    line +
    item('Show the Original', 'mail:source', uid, options({ icon: 'info' }))
  );
}

function menus() {
  const writes = Boolean(state.writing);
  const none = !accounts().length;
  const disabled = !state.letter;
  const account = accountHere();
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
      ) +
      line +
      item('umails Settings…', 'mail:settings', '', { icon: 'gear', disabled: none }),
    File:
      item('New Message', 'mail:compose', '', { keys: '⌘N', icon: 'compose', disabled: none }) +
      item('New Tab', 'tabs:new', APP, { keys: '⌘T' }) +
      item('Save as Draft', 'mail:save-draft', '', { keys: '⌘S', disabled: !writes }) +
      item('Attach File…', 'mail:attach', '', { keys: '⇧⌘A', icon: 'attach', disabled: !writes }) +
      line +
      item('Print…', 'mail:print', '', { keys: '⌘P', icon: 'printer', disabled }),
    Edit:
      item('Undo', 'mail:undo', '', { icon: 'undo', disabled: !undo }) +
      line +
      item('Select All Messages', 'mail:choose-all', '', {
        disabled: none || !state.items.length,
      }) +
      item('Cancel the Selection', 'mail:choose-none', '', { disabled: !state.chosen.length }) +
      line +
      item('Find…', 'mail:find', '', { keys: '⌥⌘F', icon: 'search', disabled: none }) +
      item('Search Options…', 'mail:search-panel', '', { icon: 'sort', disabled: none }),
    ...(writes && {
      beforeView: { Format: item('Fonts…', 'font:open', APP, { icon: 'letters' }) },
    }),
    View:
      item('Show Conversations', 'mail:threads', '', { checked: prefs.mailThreads }) +
      item('Only Unread Messages', 'mail:only-unread', '', { checked: state.unread }) +
      item('Show Messages Formatted', 'mail:always', '', { checked: prefs.mailFormatted }),
    afterView: {
      Mailbox:
        submenu('Switch account', accountItems(), { icon: 'inbox', disabled: none }) +
        line +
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
        item('Get New Mail', 'mail:refresh', '', { keys: '⇧⌘N', icon: 'reload', disabled: none }) +
        item('Mark All as Read', 'mail:all-read', '', {
          icon: 'eye',
          disabled: none || !state.place || state.place.waiting,
        }) +
        line +
        item('New Mailbox…', 'mail:folder-new', account ?? '', { icon: 'plus', disabled: none }),
      Message:
        item('Send', 'mail:send', '', { keys: '⇧⌘D', icon: 'send', disabled: !writes }) +
        item('Send Later…', 'mail:send-later', '', { icon: 'clock', disabled: !writes }) +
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
/** A menu for one row is for its whole conversation, or for all that was chosen together with it. */
const uidsOf = (value) => {
  if (!value) return targets();
  const uid = Number(value);
  return state.chosen.includes(uid) ? state.chosen : groupOf(uid);
};

/* ---------- Choosing several ---------- */

/** The keys that were held with the last click. */
let held = { add: false, range: false };
let lastPicked = null;

/** The mark goes from every letter of a conversation, but only the newest one gets it. */
function flag(uid) {
  if (uid == null) return;
  const uids = state.chosen.includes(uid) ? state.chosen : groupOf(uid);
  const isOn = uids.some((one) => rowOf(one)?.flagged);
  mark('flagged', !isOn, isOn || state.chosen.length ? uids : uid);
}

function pick(uid, { range = false } = {}) {
  const mine = groupOf(uid);
  const from =
    range && lastPicked !== null ? state.items.findIndex((one) => one.uid === lastPicked) : -1;
  const to = state.items.findIndex((one) => one.uid === uid);
  if (from >= 0) {
    const between = state.items.slice(Math.min(from, to), Math.max(from, to) + 1);
    state.chosen = [...new Set([...state.chosen, ...between.flatMap((one) => groupOf(one.uid))])];
  } else if (state.chosen.includes(uid))
    state.chosen = state.chosen.filter((one) => !mine.includes(one));
  else {
    // The open letter belongs to it, as in every other list.
    const open = !state.chosen.length && held.add && rowOf(state.uid) ? groupOf(state.uid) : [];
    state.chosen = [...new Set([...state.chosen, ...open, ...mine])];
  }
  lastPicked = uid;
  draw();
}

/* ---------- More ways to work with letters ---------- */

async function label({ label: name, title, on: isOn, uid }) {
  const uids = uidsOf(uid);
  const spots = uids.map((one) => here(one));
  const set = (now) => {
    for (const one of rowsAt(spots)) {
      const others = (one.labels ?? []).filter((own) => own !== title);
      one.labels = now ? [...others, title] : others;
    }
    draw();
  };
  set(isOn);
  try {
    for (const about of bundles(spots)) await ask('label', { ...about, label: name, on: isOn });
  } catch (error) {
    set(!isOn);
    fail('The change was not saved')(error);
  }
}

/** Every letter of the mailbox, also those that are not in the list yet. */
async function readAll() {
  const places = isUnified(state.place) ? inboxes() : [state.place];
  for (const { account, box } of places) {
    try {
      await ask('mark', { account, box, all: true, mark: 'read', on: true });
      if (boxOf({ account, box })) boxOf({ account, box }).unread = 0;
    } catch (error) {
      fail('The change was not saved')(error);
    }
  }
  countUnread();
  reload({ keepOlder: true });
}

function askEmpty() {
  const { account, box } = state.place;
  const name = boxName(boxOf(state.place));
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Empty the mailbox"><h2>${name === 'Junk' ? 'Delete all junk forever?' : 'Empty the Trash?'}</h2><p>All messages in it will also be deleted on the server. This cannot be undone.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('mail:empty', JSON.stringify({ account, box }))}>Delete</button></div></div>`,
    { dim: true },
  );
}

async function showSource(uid) {
  try {
    const text = await ask('source', here(uid));
    openLayer(
      `<div class="dialog mail-source glass thick" role="dialog" aria-label="Original message"><h2>Original Message</h2><pre dir="ltr" translate="no" tabindex="0">${esc(text)}</pre><div><button ${on('mail:copy-source')}>Copy</button><button class="primary" ${on('layer:close')}>Done</button></div></div>`,
      { dim: true },
    );
  } catch (error) {
    fail('The message was not opened')(error);
  }
}

function askBlock(uid) {
  const { address } = rowOf(uid)?.from ?? {};
  if (!address) return;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Block the sender"><h2>Block this sender?</h2><p><b dir="ltr">${esc(address)}</b> New messages from this address go to Junk. You can change this in umails Settings.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('mail:block', String(uid))}>Block</button></div></div>`,
    { dim: true },
  );
}

function block(uid) {
  closeLayer();
  const rule = blockRule(rowOf(uid).from.address);
  setPref('mailRules', [...prefs.mailRules.filter(({ id }) => id !== rule.id), rule]);
  if (!['junk', 'trash'].includes(roleHere(state, uid))) moveTo('junk', groupOf(uid));
  else draw();
}

/** By a letter to the list when there is a way for that, and on its website otherwise. */
function unsubscribe() {
  const { mail: address, page } = state.letter?.unsubscribe ?? {};
  if (!address) return page && askLink(page);
  const draft = draftFromLink(address);
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Unsubscribe"><h2>Unsubscribe from this list?</h2><p>A message with this wish is sent to the list. Do this only for lists that you know: others learn from it that your address is in use.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('mail:unsubscribe-send', JSON.stringify({ account: here().account, draft: { ...draft, subject: draft.subject || 'unsubscribe', text: draft.text || 'unsubscribe' } }))}>Unsubscribe</button></div></div>`,
    { dim: true },
  );
}

/** Shows the letters that a search finds, as if it had been typed. */
function findNow(text) {
  Object.assign(state, { search: text, settings: false });
  leaveCompose();
  draw();
  findText();
}

export const mail = {
  render,
  menus,
  init() {
    initMailPeople();
    const desk = {
      ...{ state, accounts, boxesOf, boxFor, rowOf, here, draw, open, reloadAt, loadBoxes },
      ...{ takeAway, targets, offerUndo, endUndo, findNow, compose, uidOf, uidsOf },
      placeNow: () => state.place,
      refresh: () => reload({ keepOlder: true }),
      show,
    };
    initMailBoxes(desk);
    initMailHelper(desk);
    initMailLater(desk);
    initMailSearch(desk);
    initMailSettings(desk);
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
      // The number of a letter from another mailbox means nothing after a restart.
      keeps: (tab) =>
        tab.place && { ...tab.place, uid: rowOf(tab.uid, tab)?.real ? null : tab.uid },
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
    initMailCompose(
      state,
      accounts,
      (account, role) => {
        const box = boxFor(account, role);
        // The first draft or the first sent letter makes its mailbox.
        if (!box) return loadBoxes(account);
        reloadAt({ account, box: box.name });
      },
      { offer: offerUndo, end: endUndo },
    );
    registerActions({
      'mail:print': () =>
        state.letter && printText('mail', state.letter.subject || 'Letter', printed(state.letter)),
      'mail:start': () => {
        shared.problem = '';
        starting = loadAccounts();
      },
      'mail:open': (uid) => {
        if (held.add || held.range) return pick(Number(uid), held);
        state.chosen = [];
        lastPicked = Number(uid);
        open(Number(uid));
      },
      'mail:pick': (uid) => pick(Number(uid), held),
      'mail:choose-all': () => {
        state.chosen = state.items.map(({ uid }) => uid);
        draw();
      },
      'mail:choose-none': () => {
        state.chosen = [];
        draw();
      },
      'mail:more-for': (_value, element) => {
        const { left, bottom } = element.getBoundingClientRect();
        const one = rowOf(targets()[0]);
        if (one) showContextMenu(left, bottom + 6, messageItems(one, false));
      },
      'mail:undo': takeBack,
      'mail:read-all': (value) => mark('read', value === 'on', targets()),
      'mail:all-read': readAll,
      'mail:only-unread': () => {
        Object.assign(state, { unread: !state.unread, items: [], cursors: null }, closed());
        reload();
      },
      'mail:threads': () => {
        setPref('mailThreads', !prefs.mailThreads);
        draw();
      },
      'mail:move-into': (value) => {
        const { into, uid } = JSON.parse(value);
        moveTo({ into }, uidsOf(uid));
      },
      'mail:label': (value) => label(JSON.parse(value)),
      'mail:empty-ask': askEmpty,
      'mail:empty': async (value) => {
        closeLayer();
        const place = JSON.parse(value);
        await ask('empty', place).catch(fail('The mailbox was not emptied'));
        reloadAt(place);
      },
      'mail:source': (value) => showSource(uidOf(value)),
      'mail:copy-source': (_value, element) =>
        navigator.clipboard.writeText(element.closest('.dialog').querySelector('pre').textContent),
      'mail:from': (value) => findNow(`from:${rowOf(uidOf(value))?.from.address ?? ''}`),
      'mail:block-ask': (value) => askBlock(uidOf(value)),
      'mail:block': (value) => block(Number(value)),
      'mail:unsubscribe': unsubscribe,
      'mail:unsubscribe-send': async (value) => {
        closeLayer();
        const { account, draft } = JSON.parse(value);
        await ask('send', { account, ...draft }).then(
          () => notify(APP, 'Unsubscribed', 'The list was asked to send you no more messages.'),
          fail('The message was not sent'),
        );
      },
      'mail:open-tab': (uid) => openTab(Number(uid)),
      'mail:box-tab': (value) => newTab(APP, { ...placed(JSON.parse(value)), isOld: true }),
      'mail:box': (value) => show(JSON.parse(value)),
      'mail:account': showAccount,
      'mail:accounts': (_value, element) => {
        const { left, bottom } = element.getBoundingClientRect();
        const more =
          item('Add Account…', 'accounts:add', '', { icon: 'plus' }) +
          item('umails Settings…', 'mail:settings', '', { icon: 'gear' });
        showContextMenu(left, bottom + 4, accountItems() + line + more);
      },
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
      'mail:forward': forward,
      'mail:move': (role) => moveTo(role, targets()),
      'mail:move-one': (value) => {
        const [role, uid] = value.split(' ');
        moveTo(role, uidsOf(uid));
      },
      'mail:erase': (value) => {
        closeLayer();
        erase(JSON.parse(value));
      },
      'mail:flag': (value) => flag(uidOf(value)),
      'mail:unread': (value) => {
        const uids = uidsOf(value);
        mark(
          'read',
          uids.some((uid) => !rowOf(uid)?.read),
          uids,
        );
      },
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
    addContextMenu('.mail .sidebar [data-action="mail:box"]', ({ dataset }) => {
      const { account, box } = JSON.parse(dataset.value);
      const own = boxOf({ account, box });
      return (
        tabRow('mail:box-tab', dataset.value) +
        (own && !own.role
          ? line +
            item('Rename…', 'mail:folder-rename', dataset.value) +
            item('Delete Mailbox…', 'mail:folder-remove-ask', dataset.value, { icon: 'trash' })
          : '')
      );
    });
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
    document.addEventListener(
      'click',
      ({ ctrlKey, metaKey, shiftKey }) => (held = { add: ctrlKey || metaKey, range: shiftKey }),
      true,
    );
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
