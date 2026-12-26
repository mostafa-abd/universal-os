/**
 * Invitations (iTIP, RFC 5546), with no DOM. An event with people is sent to them as a letter with the
 * event inside, and their answers come back in the same way.
 */
import { timeName } from '../core/events.js';
import { around, t } from '../core/language.js';
import { ownZone } from '../core/event-zones.js';
import { dateText } from '../core/region.js';
import { doesRepeat } from '../core/repeats.js';
import { apart, joined, without } from '../core/series.js';
import { settled, writeCalendar } from './event-files.js';
import { cityOf } from './zones.js';

const same = (one, other) => (one ?? '').toLowerCase() === (other ?? '').toLowerCase();
export const isMine = (own, address) => own.some((mine) => same(mine, address));

/** Whether somebody else invited to this event. Without an organizer it is ours. */
export const isGuest = (event, own) =>
  Boolean(event.organizer?.address) && !isMine(own, event.organizer.address);

/** What everybody chooses for themselves. */
const OWN = ['alerts', 'color', 'calendar', 'extra'];

/** What an event looks like to its guests. Our reminders and colors are not their business. */
function shownToGuests(event) {
  const shown = Object.entries(
    without(event, [...OWN, 'sequence', 'uid', 'organizer', 'id', 'of']),
  );
  return JSON.stringify(
    shown
      .map(([key, value]) => [key, key === 'people' ? value.map(({ address }) => address) : value])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** Events that belong together, by the id of their row. */
function families(events) {
  const all = new Map();
  for (const event of events) {
    const key = event.of ?? event.id;
    all.set(key, [...(all.get(key) ?? []), event]);
  }
  return all;
}

const peopleOf = (events) => {
  const all = new Map();
  for (const { people = [] } of events)
    for (const person of people) all.set(person.address.toLowerCase(), person);
  return all;
};
const contentOf = (events = []) => events.map(shownToGuests).sort().join('\n');

/**
 * What the guests have to hear after a change: [{ method, key, events, people, isNew }]. The events of
 * a REQUEST are the ones of now, and those of a CANCEL how they were.
 */
export function messagesAfter(before, after, own) {
  const [old, now] = [families(before), families(after)];
  const messages = [];
  const ours = (events) => events.every((event) => !isGuest(event, own));
  for (const [key, events] of now) {
    const was = old.get(key) ?? [];
    if (!ours(events)) continue;
    const [people, earlier] = [peopleOf(events), peopleOf(was)];
    const left = [...earlier].filter(([address]) => !people.has(address)).map(([, one]) => one);
    // Nobody was told yet when the event has no organizer.
    if (left.length && was.some(({ organizer }) => organizer))
      messages.push({ method: 'CANCEL', key, events: was, people: left });
    if (people.size && contentOf(events) !== contentOf(was))
      messages.push({
        ...{ method: 'REQUEST', key, events, people: [...people.values()] },
        isNew: !was.some(({ organizer }) => organizer),
      });
  }
  for (const [key, events] of old)
    if (!now.has(key) && ours(events) && events.some(({ organizer }) => organizer)) {
      const people = [...peopleOf(events).values()];
      if (people.length) messages.push({ method: 'CANCEL', key, events, people });
    }
  return messages;
}

/* ---------- Letters ---------- */

const dayName = (date) =>
  dateText(new Date(`${date}T12:00`), {
    ...{ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
  });

/** When an event is, in words. */
export function whenText(event) {
  const { date, last = date, start, end, allDay, zone = ownZone() } = event;
  const place = allDay ? '' : ` (${cityOf(zone)})`;
  const day =
    last === date
      ? `${dayName(date)}${allDay ? '' : `, ${timeName(start)} – ${timeName(end)}`}`
      : allDay
        ? `${dayName(date)} – ${dayName(last)}`
        : `${dayName(date)}, ${timeName(start)} – ${dayName(last)}, ${timeName(end)}`;
  return `${day}${place}`;
}

const mainOf = (events) => events.find((event) => event.of == null && !event.was) ?? events[0];

function letterText(event, first) {
  return [
    first,
    '',
    event.title,
    `${whenText(event)}${doesRepeat(event) ? `\n${t('This event repeats.')}` : ''}`,
    ...(event.place ? [event.place] : []),
    ...(event.link ? [event.link] : []),
    ...(event.notes ? ['', event.notes] : []),
  ].join('\n');
}

const forOthers = (event, more = []) => ({ ...without(event, OWN), noAlerts: true, extra: more });

/** A letter to the guests: { subject, text, invite }. `events` have an organizer and a uid each. */
export function letterFor({ method, events, isNew }) {
  const event = mainOf(events);
  const [subject, first] =
    method === 'CANCEL'
      ? ['Canceled: {}', 'This event will not take place.']
      : isNew
        ? ['Invitation: {}', 'You are invited to this event.']
        : ['Changed: {}', 'This event has changed.'];
  const state = method === 'CANCEL' ? ['STATUS:CANCELLED'] : ['STATUS:CONFIRMED'];
  const all = apart(events).map((one) => forOthers(one, state));
  const text = writeCalendar(all, { method });
  return {
    subject: around(subject, event.title),
    text: letterText(event, t(first)),
    invite: { method, text },
  };
}

const answerWords = {
  yes: ['Accepted: {}', '{} is coming.'],
  maybe: ['Maybe: {}', '{} may be coming.'],
  no: ['Declined: {}', '{} is not coming.'],
};

/** The answer to an invitation, which goes to its organizer alone. */
export function answerLetter(events, me, answer) {
  const event = mainOf(events);
  const [mark, words] = answerWords[answer];
  const small = events.map((one) => ({
    ...without(forOthers(one), ['notes', 'link']),
    people: [{ ...me, answer }],
  }));
  return {
    subject: around(mark, event.title),
    text: letterText({ ...event, notes: '', link: '' }, around(words, me.name || me.address)),
    invite: { method: 'REPLY', text: writeCalendar(small, { method: 'REPLY' }) },
  };
}

/* ---------- What arrives ---------- */

/** Which of the people of an event we are. */
export const meIn = (event, own) =>
  event.people?.find(({ address }) => isMine(own, address)) ?? null;

/** Our own answer in an event of somebody else. */
export const myAnswer = (event, own) => meIn(event, own)?.answer ?? '';

/** Whether a letter of `sender` may speak for this organizer. A server often writes for its people. */
export const isFrom = (sender, person) => same(sender, person?.address);

/**
 * How what arrived fits to the calendar: `known` are our events with the same uid.
 * new, changed, same, old, or stranger when somebody else than the organizer sent it.
 */
export function stateOf(events, known) {
  if (!known.length) return 'new';
  const [event, mine] = [mainOf(events), mainOf(known)];
  if (mine.organizer && !same(mine.organizer.address, event.organizer?.address)) return 'stranger';
  if (!mine.organizer) return 'stranger';
  const [now, was] = [event.sequence ?? 0, mine.sequence ?? 0];
  if (now < was) return 'old';
  const isSame = (one) => known.some((other) => whenOf(other) === whenOf(one));
  return now === was && events.every(isSame) ? 'same' : 'changed';
}

/**
 * What of the events in a letter of `sender` may come into the calendar, and what is `left` out.
 * An event of ours with the same uid is only replaced by its own organizer, with a newer version.
 */
export function fromLetter(events, ours, sender) {
  const families = Object.values(
    Object.groupBy(events, ({ uid }, at) => (uid ? `uid ${uid}` : `at ${at}`)),
  );
  const isWelcome = (family) => {
    const [{ uid }] = family;
    const state = stateOf(family, uid ? ours.filter((event) => event.uid === uid) : []);
    if (state === 'new') return true;
    return state === 'changed' && isFrom(sender, mainOf(family).organizer);
  };
  const welcome = families.filter(isWelcome).flat();
  return { welcome, left: events.length - welcome.length };
}
const whenOf = ({ date, start, end, last = date, title, place = '', was = '', repeat }) =>
  JSON.stringify([date, start, end, last, title, place, was, repeat]);

/** An invitation in our own calendar. Its reminders are ours, and not those of who invited. */
const asOurs = (event, me, answer) => {
  const people = event.people ?? [];
  const isIn = people.some(({ address }) => same(address, me.address));
  return {
    ...without(settled(event), ['alerts', 'extra']),
    people: isIn
      ? people.map((one) => (same(one.address, me.address) ? { ...one, answer } : one))
      : [...people, { ...me, answer }],
  };
};

/**
 * The events of an invitation as they are kept, together with what we had chosen for them before.
 * `known` are those with the same uid. An invitation to one day of a row changes only that day.
 */
export function accepted(events, known, { me, answer, calendar, nextId }) {
  const news = events.map((event) => ({ ...asOurs(event, me, answer), calendar }));
  const row = known.find(({ was }) => !was);
  const own = (event) => {
    const before = known.find(({ was }) => (was ?? null) === (event.was ?? null)) ?? row;
    const kept = Object.entries(before ?? {}).filter(([key]) => OWN.includes(key));
    return { ...event, ...Object.fromEntries(kept) };
  };
  if (news.some(({ was }) => !was) || !row) return joined(news.map(own), nextId);
  const days = new Set(news.map(({ was }) => was));
  return [
    { ...row, except: [...new Set([...(row.except ?? []), ...days])] },
    ...known.filter((event) => event !== row && !days.has(event.was)),
    ...news.map((event) => ({ ...own(event), id: nextId(), of: row.id })),
  ];
}

/** What is left of our events after the organizer canceled some or all of them. */
export function afterCancel(events, known) {
  if (events.some(({ was }) => !was)) return [];
  const days = events.map(({ was }) => was);
  return known
    .filter(({ was }) => !days.includes(was))
    .map((event) =>
      event.was ? event : { ...event, except: [...new Set([...(event.except ?? []), ...days])] },
    );
}

/** Our events after somebody answered, or null when nothing in them changes. */
export function afterAnswer(events, reply, sender) {
  let hasChanged = false;
  const next = events.map((event) => {
    const news = reply.find(
      ({ uid, was }) => uid === event.uid && (was ?? null) === (event.was ?? null),
    );
    if (!news || !event.people) return event;
    const people = event.people.map((person) => {
      const one = news.people?.find(({ address }) => same(address, person.address));
      // Everybody answers only for themselves.
      if (!one || !isFrom(sender, person) || one.answer === person.answer) return person;
      hasChanged = true;
      return { ...person, answer: one.answer };
    });
    return { ...event, people };
  });
  return hasChanged ? next : null;
}
