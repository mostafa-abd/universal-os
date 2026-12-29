/** Inviting people to events by Mail, and the answers in both directions. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { doesRepeat } from '../core/repeats.js';
import {
  calendarOf,
  eventWith,
  isHidden,
  isReadOnly,
  keepEvents,
  openCalendars,
  ownEvents,
  withUids,
} from '../data/calendars.js';
import { eventsFrom, readCalendar } from '../data/event-files.js';
import {
  accepted,
  afterAnswer,
  afterCancel,
  answerLetter,
  fromLetter,
  isFrom,
  isGuest,
  isMine,
  letterFor,
  meIn,
  messagesAfter,
  myAnswer,
  stateOf,
  whenText,
} from '../data/invitations.js';
import { nameOf, newDraft, written } from '../data/mail.js';
import { ask } from '../data/mail-ask.js';
import { syncedCalendars } from '../data/synced.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { openWindow, renderWindow } from '../shell/windows.js';
import { idsFrom, takeIn } from './calendar-files.js';

/** The accounts of Mail, which say who we are: [{ id, name, address }] */
let accounts = null;
const own = () => [
  ...new Set([...(accounts ?? []), ...syncedCalendars()].map(({ address }) => address)),
];

export async function loadAccounts({ again = false } = {}) {
  if (!accounts || again) accounts = await ask('accounts').catch(() => null);
  return accounts ?? [];
}

export const isGuestOf = (event) => isGuest(event, own());
export const myAnswerTo = (event) => myAnswer(event, own());
const redraw = () => renderWindow('calendar');
const familyOf = (events, key) => events.filter((event) => (event.of ?? event.id) === key);

/* ---------- Sending ---------- */

/** The letters that wait for the answer whether they are sent. */
let waiting = [];

const listOf = (people) => {
  const names = people.map((one) => one.name || one.address);
  const [first, second] = names;
  if (names.length === 1) return esc(first);
  if (names.length === 2) return `${esc(first)} and ${esc(second)}`;
  return `${esc(first)} and ${names.length - 1} others`;
};

function questionFor({ method, isNew }) {
  if (method === 'CANCEL')
    return ['Notify the invited people about the cancellation?', 'They receive a message.'];
  if (isNew)
    return ['Send the invitation?', 'They receive a message with the event and can answer it.'];
  return [
    'Notify the invited people about the change?',
    'They receive a message with the event as it is now.',
  ];
}

/** Asks after a change whether the people of the event are told. */
export async function tellPeople(before, after) {
  if (![...before, ...after].some(({ people }) => people?.length)) return;
  const list = await loadAccounts();
  const messages = messagesAfter(before, after, own());
  // Some servers tell the people themselves, and nobody wants two letters.
  const isTold = ({ events }) => calendarOf(events[0]).invites;
  if (messages.some(isTold))
    notify(
      'calendar',
      'The invited people will be notified',
      'The server of this calendar sends the messages.',
    );
  askToSend(
    messages.filter((message) => !isTold(message)),
    list,
  );
}

function askToSend(messages, list) {
  if (!messages.length) return;
  waiting = messages;
  if (!list.length)
    return notify(
      'calendar',
      'No one was notified',
      'Invitations are sent with umails. Add your mail account there first.',
      { actions: [['add', 'Open umails']], act: () => openWindow('mail') },
    );
  const main = messages.find(({ method }) => method === 'REQUEST') ?? messages[0];
  const [title, text] = questionFor(main);
  const address = main.events.find(({ organizer }) => organizer)?.organizer.address;
  const options = list.map(
    (one) =>
      `<option value="${esc(one.id)}" ${one.address === address ? 'selected' : ''}>${esc(one.address)}</option>`,
  );
  const sender = `<label ${list.length > 1 && !address ? '' : 'hidden'}>From<span class="select"><select name="account">${options.join('')}</select>${symbol('select', 2.2)}</span></label>`;
  openLayer(
    `<form class="dialog event-dialog glass thick" data-form="event-send" role="dialog" aria-label="${title}"><h2>${title}</h2><p><span dir="auto">${listOf(main.people)}</span></p><p>${text}</p>${sender}<div><button type="button" ${on('layer:close')}>Do Not Send</button><button class="primary">Send</button></div></form>`,
    { dim: true },
  );
  $('.event-dialog .primary').focus();
}

/** Writes the organizer and the number of the change into the events, once they were sent. */
function markSent(key, organizer, isNew) {
  keepEvents(
    ownEvents().map((event) =>
      (event.of ?? event.id) === key
        ? {
            ...event,
            organizer,
            sequence: isNew ? (event.sequence ?? 0) : (event.sequence ?? 0) + 1,
          }
        : event,
    ),
  );
}

async function send(message, account) {
  const { method, key, people, isNew } = message;
  const organizer = { name: account.name, address: account.address };
  if (method === 'REQUEST') keepEvents(withUids(ownEvents()));
  const now = method === 'REQUEST' ? familyOf(ownEvents(), key) : message.events;
  if (!now.length) return;
  const next = isNew ? 0 : 1;
  const events = now.map((event) => ({
    ...event,
    organizer: event.organizer ?? organizer,
    sequence: (event.sequence ?? 0) + next,
  }));
  const guests = people.filter(({ address }) => !isMine([account.address], address));
  if (!guests.length) return;
  const { subject, text, invite } = letterFor({ method, events, isNew });
  const draft = newDraft({ to: guests.map(written).join(', '), subject, text });
  await ask('send', { account: account.id, ...draft, invite });
  if (method === 'REQUEST') markSent(key, events[0].organizer, isNew);
}

export const sendForm = {
  async submit(form) {
    const account = accounts?.find(({ id }) => id === form.elements.account.value);
    const messages = waiting.splice(0);
    closeLayer();
    if (!account) return;
    try {
      for (const message of messages) await send(message, account);
      notify('calendar', 'The message was sent', messages.at(-1).events[0].title);
    } catch ({ message }) {
      notify('calendar', 'No one was notified', message);
    }
    redraw();
  },
};

async function sendAgain(id) {
  const event = eventWith(id);
  closeLayer();
  if (!event?.people?.length) return;
  const key = event.of ?? event.id;
  const events = familyOf(ownEvents(), key);
  const isNew = !events.some(({ organizer }) => organizer);
  askToSend(
    [{ method: 'REQUEST', key, events, people: event.people, isNew }],
    await loadAccounts(),
  );
}

/* ---------- Answering ---------- */

const changeable = () => ownEvents().filter((event) => !isReadOnly(event));
const known = (uid) => changeable().filter((event) => uid && event.uid === uid);
const openCalendar = () =>
  (openCalendars().find(({ id }) => !isHidden(id)) ?? openCalendars()[0]).id;

/** Keeps an invitation with our answer, and tells the organizer. */
async function reply(events, answer, account) {
  const [event] = events;
  const had = known(event.uid);
  const me = meIn(event, own()) ?? { name: account.name, address: account.address };
  const others = ownEvents().filter((one) => !had.includes(one));
  const calendar = had[0]?.calendar ?? openCalendar();
  const next =
    answer === 'no'
      ? afterCancel(events, had)
      : accepted(events, had, { me, answer, calendar, nextId: idsFrom(ownEvents()) });
  keepEvents([...others, ...next]);
  redraw();
  // A server tells the organizer, but only about events that it knows.
  if (calendarOf({ calendar }).invites && (had.length || next.length)) return;
  const { subject, text, invite } = answerLetter(events, me, answer);
  const to = written(event.organizer);
  await ask('send', { account: account.id, ...newDraft({ to, subject, text }), invite });
}

/** The buttons in the dialog of an event to which somebody else invited. */
export async function answerInvitation(event, answer) {
  const list = await loadAccounts();
  const me = meIn(event, own());
  const account = list.find(({ address }) => isMine([address], me?.address)) ?? list[0];
  const family = familyOf(ownEvents(), event.of ?? event.id);
  if (!account || !family.length) return;
  // The whole row is answered, as it was invited to.
  await reply(family, answer, account).catch(({ message }) =>
    notify('calendar', 'The answer was not sent', message),
  );
}

/* ---------- In Mail ---------- */

/** What an open letter has for the calendar, or null: { method, events, account, sender } */
export async function inviteIn(letter, account) {
  if (!letter.calendar) return null;
  const { method, events } = readCalendar(letter.calendar);
  if (!events.length) return null;
  await loadAccounts();
  const sender = letter.from.address;
  const about = { method: method || 'PUBLISH', events, text: letter.calendar, account, sender };
  if (method === 'REPLY') {
    const next = afterAnswer(ownEvents(), events, sender);
    if (next) {
      keepEvents(next);
      redraw();
    }
  }
  return about;
}

const answers = { yes: 'Accept', maybe: 'Maybe', no: 'Decline' };
const words = { yes: 'is coming', maybe: 'may be coming', no: 'is not coming' };

/** The card above the text of a letter. */
export function inviteCard({ method, events, sender, busy }) {
  const event = events.find(({ was }) => !was) ?? events[0];
  const had = known(event.uid);
  const state = stateOf(events, had);
  const isOwn = isMine(own(), event.organizer?.address);
  const more = `${doesRepeat(event) ? '<small>This event repeats.</small>' : ''}${event.place ? `<small dir="auto">${esc(event.place)}</small>` : ''}`;
  const about = `<b dir="auto">${esc(event.title)}</b><small>${esc(whenText(event))}</small>${more}`;
  const card = (note, buttons = '') =>
    `<div class="mail-invite">${symbol('calendar', 1.6)}<div>${about}${note ? `<p>${note}</p>` : ''}</div>${buttons}</div>`;
  const button = (action, value, label, more = '') =>
    `<button class="text-button" ${on(action, value)} ${busy ? 'disabled' : ''} ${more}>${label}</button>`;

  const cardOfEvents = () => {
    const { welcome, left } = fromLetter(events, changeable(), sender);
    const note = left ? 'Events that are already in your calendar remain unchanged.' : '';
    return card(note, welcome.length ? button('mail:invite-add', '', 'Add to Calendar') : '');
  };

  if (method === 'REPLY') {
    const one = event.people?.[0];
    if (!one) return card('');
    if (!isFrom(sender, one)) return card('This answer was sent by another person.');
    const name = `<span dir="auto">${esc(nameOf(one))}</span>`;
    return card(
      words[one.answer] ? `${name} ${words[one.answer]}.` : `${name} has not decided yet.`,
    );
  }
  if (method === 'CANCEL') {
    if (!had.length) return card('This event was canceled. It is not in your calendar.');
    if (state === 'stranger' || !isFrom(sender, event.organizer))
      return card('A person other than the organizer wants to cancel this event.');
    return card(
      'This event was canceled.',
      button('mail:invite-remove', '', 'Remove from Calendar'),
    );
  }
  if (method !== 'REQUEST' || !event.organizer?.address) return cardOfEvents();
  if (isOwn) return card('You sent the invitation to this event.');
  if (state === 'stranger')
    return card('An event of another person has the same number. This one cannot be answered.');
  if (state === 'old') return card('There is a newer version of this event in your calendar.');
  const mine = had.length && state === 'same' ? myAnswerTo(had[0]) : '';
  const note = state === 'changed' ? 'This event has changed since your answer.' : '';
  const buttons = Object.entries(answers).map(([id, label]) =>
    button('mail:invite-answer', id, label, `aria-pressed="${mine === id}"`),
  );
  return card(note, `<div class="invite-answers">${buttons.join('')}</div>`);
}

/** The buttons of the card. `current()` is what inviteIn gave, and `draw` shows it again. */
export function initInviteCard(current, draw) {
  const work = async (job) => {
    const invite = current();
    if (!invite || invite.busy) return;
    invite.busy = true;
    draw();
    try {
      await job(invite);
    } catch ({ message }) {
      notify('mail', 'The answer was not sent', message);
    }
    invite.busy = false;
    draw();
    redraw();
  };
  registerActions({
    'mail:invite-answer': (answer) =>
      work(async ({ events, account }) => {
        const list = await loadAccounts();
        const from = list.find(({ id }) => id === account);
        if (from) await reply(events, answer, from);
      }),
    'mail:invite-add': () =>
      work(({ text, sender }) => {
        const { welcome } = fromLetter(eventsFrom(text), changeable(), sender);
        if (welcome.length) takeIn(welcome, openCalendar());
      }),
    'mail:invite-remove': () =>
      work(({ events }) => {
        const had = known(events[0].uid);
        const others = ownEvents().filter((event) => !had.includes(event));
        keepEvents([...others, ...afterCancel(events, had)]);
      }),
  });
}

export function initInvitations() {
  registerActions({ 'calendar:send-again': sendAgain });
}
