/** The dialog of one event, and the question which days of a row are meant. */
import { registerActions } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { alertsOf, fromClock, movedEnd, repeats, toClock } from '../core/events.js';
import { ownZone } from '../core/event-zones.js';
import { t } from '../core/language.js';
import { dateText, firstDay } from '../core/region.js';
import { addDays, doesRepeat, numberOfDay, weekdayOfKey } from '../core/repeats.js';
import { call } from '../core/system.js';
import { calendarOf, openCalendars } from '../data/calendars.js';
import { addressList } from '../data/mail.js';
import { cityOf } from '../data/zones.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';

const MOST_ALERTS = 5;
const timed = [
  [0, 'When it starts'],
  [5, '5 minutes before'],
  [10, '10 minutes before'],
  [15, '15 minutes before'],
  [30, '30 minutes before'],
  [60, '1 hour before'],
  [120, '2 hours before'],
  [1440, '1 day before'],
  [2880, '2 days before'],
  [10080, '1 week before'],
];
/** Whole days are told at nine o'clock. */
const daily = [
  [-540, 'On this day at 9'],
  [900, '1 day before at 9'],
  [2340, '2 days before at 9'],
  [9540, '1 week before at 9'],
];
const units = { daily: 'days', weekly: 'weeks', monthly: 'months', yearly: 'years' };

/** What the dialog is about: { event, isGuest, isPart, mine, alerts, people, save, remove } */
let open = null;
/** The same for each dialog. Another one can lie above it. */
const abouts = new WeakMap();
const goOnWith = (form) => (open = abouts.get(form) ?? open);

const option = (value, label, chosen) =>
  `<option value="${esc(value)}" ${String(value) === String(chosen) ? 'selected' : ''}>${label}</option>`;
const select = (name, options, chosen, more = '') =>
  `<span class="select"><select name="${name}" ${more}>${options.map(([value, label]) => option(value, label, chosen)).join('')}</select>${symbol('select', 2.2)}</span>`;

/** Such as "3 hours before", for what another calendar has chosen. */
function alertName(before) {
  const [size, when] = [Math.abs(before), before < 0 ? 'after' : 'before'];
  const [count, unit] =
    size % 1440 === 0
      ? [size / 1440, 'days']
      : size % 60 === 0
        ? [size / 60, 'hours']
        : [size, 'minutes'];
  return `${count} ${unit} ${when}`;
}

function alertRows() {
  const form = $('.event-form');
  // While a dialog is made, the page can still have the one of another event.
  const isDay = abouts.get(form) === open ? form.elements.allDay.checked : open.event.allDay;
  const list = isDay ? daily : timed;
  const rows = open.alerts.map((before, i) => {
    const known = list.some(([value]) => value === before);
    const options = [['', 'None'], ...list, ...(known ? [] : [[before, alertName(before)]])];
    return select('alert', options, before, `data-at="${i}" aria-label="Reminder"`);
  });
  const add =
    open.alerts.length < MOST_ALERTS
      ? `<button type="button" class="link" ${on('calendar:add-alert')}>Add Reminder</button>`
      : '';
  return rows.join('') + add;
}

const answerNames = { yes: 'Coming', maybe: 'Maybe', no: 'Not coming' };
const peopleRows = (isGuest) =>
  open.people
    .map(
      ({ name, address, answer }, i) =>
        `<li><span dir="auto" title="${esc(address)}">${esc(name || address)}</span><small data-answer="${answer}">${answerNames[answer] ?? 'No answer yet'}</small>${isGuest ? '' : `<button type="button" ${on('calendar:drop-person', i)} aria-label="Remove ${esc(name || address)}">${symbol('close', 2.4)}</button>`}</li>`,
    )
    .join('');

/** The first day of a week stands first, as in the calendar itself. */
function weekdays(chosen) {
  const days = Array.from({ length: 7 }, (_, i) => (firstDay() + i) % 7);
  // January 4, 2026 is a Sunday.
  const name = (day, length) => dateText(new Date(2026, 0, 4 + day), { weekday: length });
  return days
    .map(
      (day) =>
        `<label title="${name(day, 'long')}"><input type="checkbox" name="day" value="${day}" ${chosen.includes(day) ? 'checked' : ''}><span>${name(day, 'short')}</span></label>`,
    )
    .join('');
}

/** Which of the simple choices a row is. */
function repeatChoice(event) {
  if (event.rule) return 'rule';
  const isWhole = !event.days?.length;
  if ((event.every ?? 1) === 1 && isWhole) return event.repeat;
  return event.repeat === 'weekly' && event.every === 2 && isWhole ? 'biweekly' : 'custom';
}

const row = (label, content, more = '') =>
  `<div class="event-row" ${more}><span>${label}</span><span>${content}</span></div>`;

function draw(event, { isNew, isGuest, isPart, isFixed }) {
  const isLocked = isGuest || isFixed;
  const isRow = doesRepeat(event);
  const choice = repeatChoice(event);
  const choices = [
    ['never', repeats.never],
    ['daily', repeats.daily],
    ['weekly', repeats.weekly],
    ['biweekly', 'Every 2 Weeks'],
    ['monthly', repeats.monthly],
    ['yearly', repeats.yearly],
    ['custom', 'Custom…'],
    ...(event.rule ? [['rule', 'As originally planned']] : []),
  ];
  const last = event.last ?? event.date;
  const until = event.until ?? addDays(event.date, 90);
  const ends = event.until ? 'date' : event.count ? 'count' : 'never';
  const place = event.zone && event.zone !== ownZone() && !event.allDay ? event.zone : '';
  const names = openCalendars().map(({ id, name }) => [id, esc(name)]);
  const when = `<label class="event-row"><span>All Day</span><input type="checkbox" role="switch" name="allDay" ${event.allDay ? 'checked' : ''}></label>${row('Starts', `<input type="date" name="date" aria-label="First day" value="${event.date}" required><input type="time" name="start" aria-label="Starts" value="${toClock(event.start % 1440)}">`)}${row('Ends', `<input type="date" name="last" aria-label="Last day" value="${last}" required><input type="time" name="end" aria-label="Ends" value="${toClock(event.end % 1440)}">`)}${place ? `<p class="event-note">These are times of ${esc(cityOf(place))}.</p>` : ''}`;
  const repeat = isPart
    ? ''
    : `${row('Repeat', select('repeat', choices, choice, 'aria-label="Repeat"'))}<div class="event-custom">${row('Every', `<input type="number" name="every" aria-label="Every" min="1" max="99" value="${event.every ?? 1}">${select('unit', Object.entries(units), isRow ? event.repeat : 'weekly', 'aria-label="Unit"')}`)}<div class="event-days" role="group" aria-label="On these days">${weekdays(event.days?.length ? event.days : [weekdayOfKey(event.date)])}</div></div><div class="event-end">${row(
        'End Repeat',
        select(
          'ends',
          [
            ['never', 'Never'],
            ['date', 'On a Day'],
            ['count', 'After a Number of Times'],
          ],
          ends,
          'aria-label="End Repeat"',
        ),
      )}${row('Last Day', `<input type="date" name="until" aria-label="Last Day" value="${until}">`, 'data-for="date"')}${row('Times', `<input type="number" name="count" aria-label="Times" min="1" max="999" value="${event.count ?? 10}">`, 'data-for="count"')}</div>`;
  const { organizer } = event;
  const people = isLocked
    ? organizer?.address &&
      `<p class="event-note">Invited by <span dir="auto">${esc(organizer.name || organizer.address)}</span></p>`
    : `<input name="invite" value="" placeholder="Invite people by name or address" aria-label="Invite people" autocomplete="off" spellcheck="false" maxlength="2000">`;
  const go = event.link && goodPage(event.link);
  const buttons = isFixed
    ? `<button type="button" class="primary" ${on('layer:close')}>Close</button>`
    : isNew
      ? `<button type="button" ${on('layer:close')}>Cancel</button>`
      : `<button type="button" ${on('calendar:delete')}>Delete…</button><button type="button" ${on('layer:close')}>Cancel</button>`;
  const dialog = openLayer(
    `<form class="dialog event-form glass thick" data-form="event" role="dialog" aria-label="Event" ${isLocked ? 'data-guest' : ''}><section data-scroll="event"><fieldset ${isLocked ? 'disabled' : ''}><input class="event-title" name="title" dir="auto" value="${esc(event.title)}" placeholder="New Event" aria-label="Title" maxlength="200" autocomplete="off"><input name="place" dir="auto" value="${esc(event.place ?? '')}" placeholder="Place" aria-label="Place" maxlength="500" autocomplete="off">${when}${repeat}</fieldset>${isGuest ? answerRow() : ''}${isFixed ? row('Calendar', `<span dir="auto">${esc(calendarOf(event).name)}</span>`) : `<div class="event-row"><span>Reminder</span><span class="event-alerts">${alertRows()}</span></div>${row('Calendar', select('calendar', names, calendarOf(event).id, `aria-label="Calendar" ${isPart ? 'disabled' : ''}`))}`}<fieldset ${isLocked ? 'disabled' : ''}>${people || ''}<ul class="event-people">${peopleRows(isLocked)}</ul><input name="link" value="${esc(event.link ?? '')}" placeholder="Link" aria-label="Link" maxlength="2000" autocomplete="off" spellcheck="false"><textarea name="notes" rows="3" dir="auto" placeholder="Notes" aria-label="Notes" maxlength="20000">\n${esc(event.notes ?? '')}</textarea></fieldset>${go ? `<button type="button" class="link" ${on('calendar:link', go)}>Open the Link</button>` : ''}${isNew ? '' : `${open.people.length && !isLocked && !calendarOf(event).invites ? `<button type="button" class="link" ${on('calendar:send-again', event.id)}>${event.organizer ? 'Send Again…' : 'Send the Invitation…'}</button>` : ''}<button type="button" class="link" ${on('calendar:export-one', event.id)}>Export…</button>`}</section><p class="problem" role="alert"></p><div>${buttons}${isFixed ? '' : `<button class="primary">${isNew ? 'Add' : 'Save'}</button>`}</div></form>`,
    { dim: true, many: true },
  );
  abouts.set(dialog, open);
  fit();
  if (isNew) $('.event-form [name="title"]').focus();
}

const answerRow = () =>
  `<div class="event-row"><span>Your answer</span><span class="segmented event-answer">${Object.entries(
    { yes: 'Accept', maybe: 'Maybe', no: 'Decline' },
  )
    .map(
      ([id, name]) =>
        `<button type="button" ${on('calendar:answer', id)} aria-pressed="${open.mine === id}">${name}</button>`,
    )
    .join('')}</span></div>`;

function goodPage(text) {
  try {
    const { protocol, href } = new URL(/^[\w+-]+:/.test(text) ? text : `https://${text}`);
    return ['http:', 'https:'].includes(protocol) ? href : '';
  } catch {
    return '';
  }
}

/** Shows only the fields that count. */
function fit() {
  const { elements, dataset } = $('.event-form');
  dataset.allDay = elements.allDay.checked;
  const { repeat, ends, unit } = elements;
  if (!repeat) return;
  dataset.repeat = repeat.value;
  dataset.unit = unit.value;
  dataset.ends = ends.value;
}

const redrawAlerts = () => ($('.event-alerts').innerHTML = alertRows());
const redrawPeople = () => ($('.event-people').innerHTML = peopleRows(false));

/**
 * Opens the dialog. `save(next, leave)` gets all fields and closes the dialog with `leave()`. `remove(leave)`
 * is called when the event is to go. A guest can only answer (`mine` is the answer until now) and choose the own reminders. An event that
 * `isFixed` can only be looked at.
 */
export function askEvent(event, { isGuest = false, isFixed = false, mine = '', save, remove }) {
  const isPart = event.of != null;
  open = { event, save, remove, isGuest, isPart, mine };
  open.alerts = [...alertsOf(event)];
  open.people = [...(event.people ?? [])];
  draw(event, { isNew: event.id == null, isGuest, isPart, isFixed });
}

/* ---------- Reading ---------- */

function readRepeat(form) {
  const { repeat, every, unit, ends, until, count } = form.elements;
  // Without a value a field takes away what was there.
  const next = { every: undefined, days: undefined, until: undefined, count: undefined };
  if (repeat.value === 'rule') next.repeat = open.event.repeat;
  else if (repeat.value === 'biweekly') Object.assign(next, { repeat: 'weekly', every: 2 });
  else if (repeat.value === 'custom') {
    const times = Math.min(99, Math.max(1, Number(every.value) || 1));
    next.repeat = unit.value;
    if (times > 1) next.every = times;
    if (unit.value === 'weekly') {
      const days = $$('[name="day"]:checked', form).map(({ value }) => Number(value));
      const own = weekdayOfKey(form.elements.date.value);
      if (days.length && !(days.length === 1 && days[0] === own)) next.days = days.sort();
    }
  } else next.repeat = repeat.value;
  if (repeat.value !== 'rule') next.rule = undefined;
  if (next.repeat === 'never') return next;
  if (ends.value === 'date' && until.value) next.until = until.value;
  if (ends.value === 'count') next.count = Math.min(999, Math.max(1, Number(count.value) || 1));
  return next;
}

/** All fields as an event, or a text that says what is wrong. */
function read(form) {
  const text = (name) => form.elements[name].value.trim();
  const { date, last, start, end, allDay, calendar } = form.elements;
  const isDay = allDay.checked;
  if (!date.value || !last.value || (!isDay && (!start.value || !end.value)))
    return 'Enter the day and the time.';
  const [from, to] = isDay ? [0, 0] : [fromClock(start.value), fromClock(end.value)];
  const days = numberOfDay(last.value) - numberOfDay(date.value);
  if (days < 0) return 'It ends before it starts.';
  const next = {
    ...{ title: text('title') || t('New Event'), place: text('place'), notes: text('notes') },
    ...{ link: text('link'), date: date.value, start: from, end: to, last: undefined },
    ...{ allDay: isDay || undefined, calendar: calendar.value, color: undefined },
  };
  if (isDay) next.zone = undefined;
  if (days) next.last = last.value;
  // Until midnight, or over it: both were always meant when the end is earlier than the start.
  if (!isDay && !days && to <= from) {
    if (to === 0) next.end = 1440;
    else next.last = addDays(date.value, 1);
  }
  if (!isDay && days === 1 && to === 0) Object.assign(next, { end: 1440, last: undefined });
  if (!open.isPart) Object.assign(next, readRepeat(form));
  if (next.until && next.until < next.date) return 'The last day is before the first one.';
  const invited = addressList(text('invite'));
  if (invited == null) return 'One of the addresses is not complete.';
  const known = new Set(open.people.map(({ address }) => address.toLowerCase()));
  next.people = [
    ...open.people,
    ...invited
      .filter(({ address }) => !known.has(address.toLowerCase()))
      .map((one) => ({ ...one, answer: '' })),
  ];
  return next;
}

/** Nobody chose reminders when they are still the usual ones. */
function readAlerts(next) {
  const list = [...new Set(open.alerts)].sort((a, b) => b - a);
  const usual = alertsOf({ allDay: next.allDay });
  return list.join() === usual.join() && !open.event.alerts ? undefined : list;
}

export function submitEvent(form) {
  goOnWith(form);
  if (!open?.save) return;
  const { save, isGuest, event } = open;
  let next;
  if (isGuest) next = { calendar: form.elements.calendar.value, allDay: event.allDay };
  else next = read(form);
  if (typeof next === 'string') return void ($('.problem', form).textContent = next);
  next.alerts = readAlerts(next);
  if (isGuest) delete next.allDay;
  save(next, () => closeDialog(form));
}

/* ---------- Which days ---------- */

const scopes = { one: 'Only This Event', following: 'This and All Following', all: 'All Events' };
let choose = () => {};

/**
 * Asks which events of a row are meant. `use` gets one, following or all. The dialog of the event
 * waits below, so who does not want to choose, or locks the screen, still has all that was typed.
 */
export function askScope(title, text, use, { isFirst = false } = {}) {
  choose = use;
  const list = Object.entries(scopes).filter(([id]) => !(isFirst && id === 'following'));
  openLayer(
    `<div class="dialog event-scope glass thick" role="alertdialog" aria-label="${title}"><h2>${title}</h2><p>${text}</p><div>${list.map(([id, name]) => `<button ${on('calendar:scope', id)}>${name}</button>`).join('')}<button ${on('layer:close')}>Cancel</button></div></div>`,
    { dim: true, above: true },
  );
}

export function initEventDialog(answer) {
  registerActions({
    'calendar:add-alert': () => {
      goOnWith($('.event-form'));
      const list = $('.event-form').elements.allDay.checked ? daily : timed;
      const free = list.find(([value]) => value && !open.alerts.includes(value));
      open.alerts.push(open.alerts.length || !free ? (free?.[0] ?? 0) : list[0][0]);
      redrawAlerts();
    },
    'calendar:drop-person': (at) => {
      goOnWith($('.event-form'));
      open.people.splice(Number(at), 1);
      redrawPeople();
    },
    'calendar:link': (link) =>
      call('web.open', link, false).catch(({ message }) =>
        notify('calendar', 'The page did not open', message),
      ),
    'calendar:delete': () => {
      const form = $('.event-form');
      goOnWith(form)?.remove?.(() => closeDialog(form));
    },
    'calendar:scope': (scope) => {
      closeLayer();
      choose(scope);
    },
    'calendar:answer': (id) => {
      const { event } = goOnWith($('.event-form'));
      closeLayer();
      answer(event, id);
    },
  });
  document.addEventListener('change', ({ target }) => {
    const form = target.closest?.('.event-form');
    if (!form || !goOnWith(form)) return;
    const { elements } = form;
    if (target.name === 'alert') {
      const at = Number(target.dataset.at);
      if (target.value === '') open.alerts.splice(at, 1);
      else open.alerts[at] = Number(target.value);
      return redrawAlerts();
    }
    if (target.name === 'allDay') {
      // "10 minutes before" says nothing about a whole day.
      open.alerts = target.checked === Boolean(open.event.allDay) ? [...alertsOf(open.event)] : [];
      if (!target.checked && !open.alerts.length) open.alerts = [...alertsOf({})];
      if (!target.checked && elements.start.value === elements.end.value)
        [elements.start.value, elements.end.value] = ['09:00', '10:00'];
      elements.start.dataset.was = elements.start.value;
      redrawAlerts();
    }
    // The end keeps its distance from the start. A year that is half typed is a year long ago.
    if (['date', 'start'].includes(target.name) && target.value && elements.date.value > '1900') {
      const { date, start, last, end } = elements;
      const was = (field) => field.dataset.was ?? field.defaultValue;
      if (date.value && start.value && last.value && end.value && was(date) && was(start)) {
        const before = { date: was(date), start: was(start) };
        const now = { date: date.value, start: start.value };
        const next = movedEnd({ last: last.value, end: end.value }, before, now);
        [last.value, end.value] = [next.last, next.end];
      }
      target.dataset.was = target.value;
    }
    fit();
  });
}
