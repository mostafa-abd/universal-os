/**
 * What waits for a time: messages that come back to the inbox, and messages that are sent later. Both
 * happen while this computer is on, or as soon as it is on again.
 */
import { registerActions } from '../core/actions.js';
import { dayKey } from '../core/events.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { dateText, timeText } from '../core/region.js';
import { isPlain, lookStyle } from '../data/font-look.js';
import { markFor } from '../data/mail.js';
import { ask } from '../data/mail-ask.js';
import { laterTimes } from '../data/mail-rules.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { toolGroup } from './ui.js';

let desk = {};
/** The scheduled letter that is shown, by its number. */
let shown = null;
/** Letters that are on their way now, so that no second look sends them again. */
const leaving = new Set();

const whenText = (time) =>
  `${dateText(new Date(time), { weekday: 'long', month: 'long', day: 'numeric' })}, ${timeText(new Date(time))}`;
const scheduled = () => [...prefs.mailScheduled].sort((a, b) => a.time - b.time);
const letterOf = (id) => prefs.mailScheduled.find((one) => one.id === id);
const drop = (id) =>
  setPref(
    'mailScheduled',
    prefs.mailScheduled.filter((one) => one.id !== id),
  );

/* ---------- Asking for a time ---------- */

let answer = null;

/** Asks when, and calls `take` with the time. */
export function askWhen(title, text, take) {
  answer = take;
  const rows = laterTimes().map(
    ({ name, time }) =>
      `<button type="button" ${on('mail:when', time)}><b>${name}</b><small>${whenText(time)}</small></button>`,
  );
  const first = new Date(laterTimes().at(-1).time);
  openLayer(
    `<form class="dialog mail-dialog mail-when glass thick" data-form="mail-when" role="dialog" aria-label="${title}"><h2>${title}</h2><p>${text}</p><section>${rows.join('')}</section><label>Another Time<input type="date" name="day" value="${dayKey(first)}" min="${dayKey(new Date())}" max="9999-12-31" aria-label="Day" required><input type="time" name="time" value="08:00" aria-label="Time" required></label><p class="problem" role="alert"></p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Choose</button></div></form>`,
    { dim: true },
  );
}

function giveTime(time) {
  const take = answer;
  answer = null;
  closeLayer();
  take?.(time);
}

/* ---------- Back to the inbox ---------- */

function snooze(uids) {
  const { here, rowOf, takeAway, offerUndo } = desk;
  const letters = uids.map((uid) => ({ ...here(uid), id: rowOf(uid)?.id })).filter(({ id }) => id);
  if (!letters.length)
    return notify('mail', 'This message cannot be snoozed', 'It has no name that finds it again.');
  askWhen(
    'Snooze Until',
    'The message comes back to the inbox as a new one, while this computer is on.',
    async (time) => {
      const isDone = await takeAway(uids, (place) => ask('move', { ...place, to: 'later' }));
      if (!isDone) return;
      const news = letters.map(({ account, id }) => ({ account, id, time }));
      const isNew = ({ account, id }) =>
        !news.some((one) => one.account === account && one.id === id);
      setPref('mailSnoozed', [...prefs.mailSnoozed.filter(isNew), ...news]);
      for (const account of new Set(news.map((one) => one.account))) desk.loadBoxes(account);
      offerUndo(news.length === 1 ? 'The message was snoozed' : 'The messages were snoozed', () =>
        wake(news),
      );
    },
  );
}

/** Letters whose time has come. Without an answer of the server they are tried again. */
async function wake(list) {
  for (const [account, own] of Map.groupBy(list, (one) => one.account)) {
    try {
      const count = await ask('back', { account, ids: own.map(({ id }) => id) });
      const isOver = (one) => own.some(({ id }) => one.account === account && one.id === id);
      setPref(
        'mailSnoozed',
        prefs.mailSnoozed.filter((one) => !isOver(one)),
      );
      if (count) desk.loadBoxes(account);
      const inbox = desk.boxFor(account, 'inbox');
      if (inbox) desk.reloadAt({ account, box: inbox.name });
    } catch {
      // The next look tries it again.
    }
  }
}

/* ---------- Sent later ---------- */

/** They wait among the settings, which are written as a whole each time. */
const MOST_WAITING = 20_000_000;
/** Whether there is room for one more letter with the pictures in its text. */
export const hasRoom = ({ html = '' }) =>
  prefs.mailScheduled.reduce((sum, { draft }) => sum + (draft.html?.length ?? 0), html.length) <=
  MOST_WAITING;

/** Takes a letter that somebody wrote. `letter` is { account, draft, answered }. */
export function schedule({ account, draft, answered }, time) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { draft: place, ...kept } = structuredClone(draft);
  setPref('mailScheduled', [
    ...prefs.mailScheduled,
    { id, account, draft: { ...kept, draft: place ?? null }, answered: answered ?? null, time },
  ]);
  notify('mail', 'The message is scheduled', `It is sent on ${whenText(time)}.`);
  desk.draw?.();
}

const keep = (letter) => {
  const others = prefs.mailScheduled.filter(({ id }) => id !== letter.id);
  setPref('mailScheduled', [...others, letter]);
};

async function sendNow(id) {
  const letter = letterOf(id);
  if (!letter || leaving.has(id)) return;
  leaving.add(id);
  const { account, draft, answered } = letter;
  // After a power cut in this moment nobody knows whether it left, and then a person decides.
  keep({ ...letter, isLeaving: true });
  try {
    await ask('send', { account, answered: markFor(answered, account), ...draft });
    drop(id);
    if (shown === id) shown = null;
    const box = desk.boxFor(account, 'sent');
    if (box) desk.reloadAt({ account, box: box.name });
  } catch ({ message }) {
    // Without the internet it waits a little longer. Everything else needs a person.
    if (/connect|internet|network|reach|respond/i.test(message) && !/last moment/.test(message))
      keep({ ...letter, time: Date.now() + 5 * 60_000 });
    else giveBack(letter, message);
  }
  leaving.delete(id);
  desk.draw();
}

/** A letter that could not leave is written again. */
function giveBack({ id, account, draft, answered }, reason) {
  drop(id);
  notify('mail', 'A scheduled message was not sent', reason);
  desk.compose(account, draft, answered);
}

function look() {
  const now = Date.now();
  const known = new Set(desk.accounts().map(({ id }) => id));
  if (!known.size) return;
  const due = prefs.mailSnoozed.filter(({ time, account }) => time <= now && known.has(account));
  if (due.length) wake(due);
  for (const letter of prefs.mailScheduled) {
    if (leaving.has(letter.id) || !known.has(letter.account)) continue;
    if (letter.isLeaving)
      giveBack(letter, 'It may already have been sent. Look in Sent before you send it again.');
    else if (letter.time <= now) sendNow(letter.id);
  }
}

/* ---------- The list of what is sent later ---------- */

const row = ({ id, draft, time }) =>
  `<button class="mail-row" data-key="${id}" ${on('mail:waiting-open', id)} ${id === shown ? 'aria-current="page"' : ''}><i></i><span><b dir="auto">${esc(draft.to || draft.cc || draft.bcc)}</b><em dir="auto">${esc(draft.subject) || 'No subject'}</em><small>${whenText(time)}</small></span></button>`;

function middle() {
  const list = scheduled();
  return `<header class="bar"><div class="title"><b>Scheduled</b><small>${list.length} message${list.length === 1 ? '' : 's'}</small></div><span class="grow"></span>${toolGroup([{ action: 'mail:compose', label: 'New message', icon: 'compose' }])}</header><div class="column-list" data-scroll="middle">${list.map(row).join('') || '<p class="empty" data-key="end">No messages</p>'}</div>`;
}

function page() {
  const letter = letterOf(shown);
  if (!letter) return { heading: '', tools: '', body: '<p class="empty">No message selected</p>' };
  const { id, draft, time, account } = letter;
  const files = draft.files.map(
    ({ name }) => `<span class="mail-file">${symbol('attach')}<span>${esc(name)}</span></span>`,
  );
  const style = isPlain(draft.look) ? '' : esc(lookStyle(draft.look));
  return {
    heading: '',
    tools: '',
    body: `<article class="letter"><div class="mail-note"><p>This message is sent on ${whenText(time)}, or as soon as this computer is on after that.</p><button class="text-button" ${on('mail:waiting-stop', id)}>Edit…</button><button class="text-button" ${on('mail:waiting-send', id)}>Send Now</button></div><header><div><b dir="auto">${esc(draft.to)}</b><span dir="auto">${esc(draft.subject) || 'No subject'}</span><small>${esc(account)}</small></div></header>${files.length ? `<div class="mail-files">${files.join('')}</div>` : ''}<p dir="auto" style="${style}">${esc(draft.text)}</p></article>`,
  };
}

/** What Mail needs of it, see mail.js. */
export const later = { scheduled, middle, page };

export function initMailLater(lent) {
  desk = lent;
  registerActions({
    'mail:snooze': (value) => snooze(desk.uidsOf(value)),
    'mail:when': (time) => giveTime(Number(time)),
    'mail:waiting-open': (id) => {
      shown = id;
      desk.draw();
    },
    // It is written again in the window, and somebody sends it or chooses another time.
    'mail:waiting-stop': (id) => {
      const letter = letterOf(id);
      if (!letter || leaving.has(id)) return;
      drop(id);
      desk.compose(letter.account, letter.draft, letter.answered);
    },
    'mail:waiting-send': sendNow,
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form !== 'mail-when') return;
    const { day, time } = target.elements;
    const chosen = new Date(`${day.value}T${time.value}`).getTime();
    if (chosen > Date.now()) giveTime(chosen);
    else $('.mail-when .problem').textContent = 'This time has already passed.';
  });
  setInterval(look, 30_000);
  setTimeout(look, 5_000).unref?.();
}
