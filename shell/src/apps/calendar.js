import { registerActions, runAction } from '../core/actions.js';
import { dayOfWeek, isSameDay, monthGrid } from '../core/calendar.js';
import { $, esc, on } from '../core/dom.js';
import { alertsBetween, dayKey, layOut, timeName } from '../core/events.js';
import { prefs } from '../core/prefs.js';
import { dateText, firstDay, isWeekend, secondDate, weekNumber } from '../core/region.js';
import { t } from '../core/language.js';
import { doesRepeat } from '../core/repeats.js';
import {
  addAgain,
  addEvent,
  changeAll,
  changeFollowing,
  changeOne,
  changeSingle,
  deleteAll,
  deleteFollowing,
  deleteOne,
  freshId,
  oneOf,
  touched,
} from '../core/series.js';
import { system } from '../core/system.js';
import {
  allCalendars,
  birthdays,
  calendarColors,
  colorOf,
  deleteCalendar,
  eventsIn,
  eventWith,
  isHidden,
  keepEvents,
  isReadOnly,
  localCalendars,
  onNotKept,
  openCalendars,
  ownEvents,
  saveCalendar,
  toggleCalendar,
} from '../data/calendars.js';
import { loadContacts, onContacts } from '../data/contacts.js';
import { eventsFor } from '../data/day-events.js';
import { settled } from '../data/event-files.js';
import { onSynced, startSynced } from '../data/synced.js';
import { symbol } from '../art/icons.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, closePopovers, openLayer } from '../shell/overlays.js';
import { onWindowsChange, openWindow, renderWindow, windows } from '../shell/windows.js';
import { miniMonth } from '../shell/widgets.js';
import { ask } from './archive-dialogs.js';
import { initCalendarFiles } from './calendar-files.js';
import { askEvent, askScope, initEventDialog, submitEvent } from './event-dialog.js';
import {
  answerInvitation,
  initInvitations,
  isGuestOf,
  loadAccounts,
  myAnswerTo,
  tellPeople,
} from './invitations.js';
import { segmented, toolGroup } from './ui.js';

const OPENS_AT = 7.5;
const HOUR_HEIGHT = 48;
const state = { view: 'week', date: new Date() };

const startOfWeek = (date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() - dayOfWeek(date, firstDay()));
const addDays = (date, days) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const px = (minutes) => (minutes / 60) * HOUR_HEIGHT;

/** An event and the day of its row, for the click on it. */
const valueOf = ({ id, on: day }) => (day ? `${id} ${day}` : id);
const titleOf = ({ title, place }) => esc(place ? `${title}, ${place}` : title);

const block = ({ event, column, columns }) =>
  `<button class="event" ${on('calendar:edit', valueOf(event))} title="${titleOf(event)}" style="--color:${colorOf(event)};top:${px(event.start)}px;height:${Math.max(18, px(event.end - event.start) - 3)}px;left:calc(${(100 * column) / columns}% + 1px);width:calc(${100 / columns}% - 4px)"><b dir="auto">${esc(event.title)}</b><small>${timeName(event.start)}</small>${event.place ? `<small dir="auto">${esc(event.place)}</small>` : ''}</button>`;

/** What lasts the whole day stands below the names of the days. */
function wholeDays(days, eventsOf) {
  const lists = days.map((day) => eventsOf(day).filter(({ allDay }) => allDay));
  if (!lists.some((list) => list.length)) return '';
  const button = (event) =>
    `<button ${on('calendar:edit', valueOf(event))} title="${titleOf(event)}" style="--color:${colorOf(event)}" dir="auto">${esc(event.title)}</button>`;
  return `<i></i>${lists.map((list) => `<div class="whole-day">${list.map(button).join('')}</div>`).join('')}`;
}

function dayColumns(days) {
  const now = new Date();
  const eventsOf = eventsFor(days[0], days.at(-1));
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const line = `<hr class="now" style="top:${px(now.getHours() * 60 + now.getMinutes())}px">`;
  return `<div class="week" style="--days:${days.length};--hour:${HOUR_HEIGHT}px"><div class="week-head"><span></span>${days
    .map(
      (d) =>
        `<span class="${isSameDay(d, now) ? 'today' : ''}">${dateText(d, { weekday: 'short' })} <b>${d.getDate()}</b></span>`,
    )
    .join(
      '',
    )}${wholeDays(days, eventsOf)}</div><div class="week-body"><div class="hour-names">${hours.map((h) => `<span>${timeName(h * 60)}</span>`).join('')}</div>${days
    .map(
      (d) =>
        `<div class="day" data-day="${dayKey(d)}">${layOut(
          eventsOf(d).filter(({ allDay }) => !allDay),
        )
          .map(block)
          .join('')}${isSameDay(d, now) ? line : ''}</div>`,
    )
    .join('')}</div></div>`;
}

function monthView() {
  const now = new Date();
  const weeks = monthGrid(state.date.getFullYear(), state.date.getMonth(), firstDay());
  const names = weeks[0].map(({ date }) => `<b>${dateText(date, { weekday: 'short' })}</b>`);
  const eventsOf = eventsFor(weeks[0][0].date, weeks.at(-1)[6].date);
  // The number stands at the first day of its row, and is the one of the week's Thursday or so.
  const week = (at) =>
    prefs.weekNumbers && at % 7 === 0
      ? `<em title="Week of the year">${weekNumber(weeks[at / 7][3].date)}</em>`
      : '';
  const other = (date) => {
    const text = secondDate(date, { day: 'numeric', month: 'short' });
    return text ? `<small>${esc(text)}</small>` : '';
  };
  return `<div class="month">${names.join('')}${weeks
    .flat()
    .map(
      ({ day, date, inMonth }, at) =>
        `<div data-day="${dayKey(date)}" class="${inMonth ? '' : 'outside'} ${isWeekend(date) ? 'weekend' : ''} ${isSameDay(date, now) ? 'today' : ''}">${week(at)}<span>${day}</span>${other(date)}${eventsOf(
          date,
        )
          .map(
            (e) =>
              `<button ${on('calendar:edit', valueOf(e))} title="${titleOf(e)}" style="--color:${colorOf(e)}" dir="auto">${esc(e.title)}</button>`,
          )
          .join('')}</div>`,
    )
    .join('')}</div>`;
}

const yearView = () =>
  `<div class="year">${Array.from({ length: 12 }, (_, month) => {
    const date = new Date(state.date.getFullYear(), month, 1);
    return `<button ${on('calendar:month', month)}><h3>${dateText(date, { month: 'long' })}</h3>${miniMonth(new Date(), date)}</button>`;
  }).join('')}</div>`;

const calendarRow = ({ id, name, color }) =>
  `<button class="calendar-key" role="checkbox" aria-checked="${!isHidden(id)}" ${on('calendar:toggle', id)} style="--color:${esc(color)}"><span ${id === birthdays.id ? '' : 'dir="auto"'}>${esc(name)}</span></button>`;

/** The calendars of each account under its address. */
function accountCalendars() {
  const list = allCalendars().filter(({ account }) => account);
  const accounts = [...new Set(list.map(({ account }) => account))];
  return accounts
    .map((account) => {
      const own = list.filter((one) => one.account === account);
      return `<h3 dir="auto">${esc(own[0].address)}</h3>${own.map(calendarRow).join('')}`;
    })
    .join('');
}

function render() {
  const { view, date } = state;
  const week = Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(date), i));
  const views = {
    day: () => dayColumns([date]),
    week: () => dayColumns(week),
    month: monthView,
    year: yearView,
  };
  const month = dateText(date, { month: 'long' });
  return {
    className: 'calendar',
    page: `${view} ${date.toDateString()}`,
    // Days, weeks and months lie in a row, so they slide.
    row: view,
    place: date.getTime(),
    sidebar: `<nav data-scroll="sidebar"><h3>Calendars</h3>${[...localCalendars(), birthdays].map(calendarRow).join('')}<button class="calendar-add" ${on('calendar:new-calendar')}>${symbol('plus', 2)}<span>Add Calendar…</span></button>${accountCalendars()}</nav><div class="sidebar-foot">${miniMonth(new Date(), date)}</div>`,
    heading: `<div class="big-title">${view === 'year' ? `<b>${date.getFullYear()}</b>` : `<b>${month}</b> ${date.getFullYear()}`}</div>`,
    tools:
      toolGroup([{ action: 'calendar:new', label: 'New event', icon: 'plus' }]) +
      segmented(
        'calendar:view',
        [
          ['day', 'Day'],
          ['week', 'Week'],
          ['month', 'Month'],
          ['year', 'Year'],
        ],
        view,
      ) +
      toolGroup([{ action: 'calendar:step', value: -1, label: 'Previous', icon: 'back' }]) +
      `<button class="text-button" ${on('calendar:step', 0)}>Today</button>` +
      toolGroup([{ action: 'calendar:step', value: 1, label: 'Next', icon: 'forward' }]),
    body: views[view](),
  };
}

/* ---------- One event ---------- */

function newEvent(date = dayKey(state.date), start = null) {
  const next = Math.min(22, new Date().getHours() + 1) * 60;
  const from = start ?? next;
  const calendar = openCalendars().find(({ id }) => !isHidden(id)) ?? openCalendars()[0];
  const event = { title: '', date, start: from, end: from + 60, repeat: 'never' };
  askEvent(
    { ...event, calendar: calendar.id },
    {
      save(fields, leave) {
        leave();
        finish(addEvent(ownEvents(), { ...fields, id: freshId(ownEvents()) }));
      },
    },
  );
}

/** Keeps the new list, shows the day of the change, and asks whether to tell invited people. */
function finish(events, day = null) {
  const before = ownEvents();
  keepEvents(events);
  if (day) state.date = new Date(`${day}T12:00`);
  else {
    const old = new Set(before);
    const news = events.find((event) => !old.has(event));
    if (news && !doesRepeat(news)) state.date = new Date(`${news.date}T12:00`);
  }
  renderWindow('calendar');
  tellPeople(before, events);
}

async function edit(value) {
  const [id, day] = value.split(' ');
  const found = eventWith(id);
  if (!found) return notify('calendar', 'This is a sample', 'You can change your own events.');
  // Only the accounts of Mail know whether an event with people is one of ours.
  if (found.organizer) await loadAccounts();
  const isRow = doesRepeat(found);
  const at = isRow ? (day ?? found.date) : null;
  const event = isRow ? oneOf(found, at) : settled(found);
  const isFirst = at === found.date;
  if (isReadOnly(found)) return askEvent(event, { isFixed: true });
  // Meanwhile the account can have deleted it. Nothing that somebody wrote is lost then.
  const keep = (change, next, { day = null, scope } = {}) => {
    if (eventWith(found.id)) return finish(change(), day);
    if (isGuestOf(found))
      return notify('calendar', found.title, 'It no longer exists', { theirs: ['title'] });
    finish(addAgain(ownEvents(), next, scope));
    const text = 'It was deleted in the meantime. Your version was saved as a new event.';
    notify('calendar', next.title, text, { theirs: ['title'] });
  };
  askEvent(event, {
    isGuest: isGuestOf(found),
    mine: myAnswerTo(found),
    save(all, leave) {
      const fields = touched(event, { zone: event.zone, ...all });
      const single = () => changeSingle(ownEvents(), found.id, fields);
      if (!isRow || isGuestOf(found)) leave();
      if (!isRow) return keep(single, { ...event, ...all });
      // A guest has only an own calendar and own reminders, and those are for the whole row.
      if (isGuestOf(found)) return keep(single, { ...event, ...all }, { day: at });
      const next = { ...oneOf(eventWith(id) ?? found, at), ...fields };
      const changes = { one: changeOne, following: changeFollowing, all: changeAll };
      askScope(
        'Change which events?',
        'This event repeats.',
        (scope) => {
          leave();
          const change = () => changes[scope](ownEvents(), found.id, at, next);
          keep(change, next, { day: next.date, scope });
        },
        { isFirst },
      );
    },
    remove(leave) {
      if (!isRow) return askDelete(found, leave);
      const ways = { one: deleteOne, following: deleteFollowing, all: deleteAll };
      askScope(
        'Delete which events?',
        'This event repeats.',
        (scope) => {
          leave();
          if (eventWith(found.id)) finish(ways[scope](ownEvents(), found.id, at), at);
        },
        { isFirst },
      );
    },
  });
}

/** The dialog of the event waits below, so Cancel goes back to what was typed in it. */
async function askDelete(event, leave) {
  const answer = await ask(
    `Delete “${event.title}”?`,
    'It will be removed from the calendar.',
    [
      ['no', 'Cancel'],
      ['yes', 'Delete'],
    ],
    '',
    'calendar',
    { above: true },
  );
  if (answer !== 'yes') return;
  leave();
  finish(deleteAll(ownEvents(), event.id), event.date);
}

/* ---------- Calendars ---------- */

function askCalendar(id = '') {
  const list = localCalendars();
  const known = list.find((one) => one.id === id);
  const color = known?.color ?? calendarColors[list.length % calendarColors.length];
  const colors = calendarColors.includes(color) ? calendarColors : [color, ...calendarColors];
  openLayer(
    `<form class="dialog event-dialog list-dialog glass thick" data-form="calendar" data-id="${esc(id)}" role="dialog" aria-label="Calendar"><h2>${known ? 'Change the Calendar' : 'New Calendar'}</h2><input name="name" value="${esc(known?.name ?? '')}" placeholder="Name" aria-label="Name" dir="auto" maxlength="80" autocomplete="off" required><div class="list-colors" role="radiogroup" aria-label="Color">${colors.map((one) => `<input type="radio" name="color" value="${esc(one)}" style="--color:${esc(one)}" aria-label="${esc(one)}" ${one === color ? 'checked' : ''}>`).join('')}</div><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">${known ? 'Save' : 'Create'}</button></div></form>`,
    { dim: true, many: true },
  );
  $('.list-dialog [name=name]').focus();
}

export const calendarForm = {
  submit(form) {
    const name = form.elements.name.value.trim();
    if (!name) return;
    closeLayer();
    saveCalendar({ id: form.dataset.id || undefined, name, color: form.elements.color.value });
    renderWindow('calendar');
  },
};

async function askDeleteCalendar(id) {
  const { name } = localCalendars().find((one) => one.id === id) ?? {};
  if (!name || localCalendars().length < 2) return;
  const count = eventsIn(id).length;
  const answer = await ask(
    `Delete the calendar “${name}”?`,
    count
      ? `Its ${count} event${count > 1 ? 's' : ''} will also be deleted. This cannot be undone.`
      : 'There are no events in it.',
    [
      ['no', 'Cancel'],
      ['yes', 'Delete'],
    ],
    '',
    'calendar',
  );
  if (answer !== 'yes') return;
  deleteCalendar(id);
  renderWindow('calendar');
}

function calendarMenu({ dataset }) {
  const id = dataset.value;
  if (id === birthdays.id) return '';
  // The name and the color of the others come from their servers.
  if (allCalendars().find((one) => one.id === id)?.account)
    return (
      item('Export…', 'calendar:export-calendar', id, { icon: 'share' }) +
      line +
      item('Internet Accounts…', 'settings:open', 'accounts')
    );
  return (
    item('Name and Color…', 'calendar:change-calendar', id, { icon: 'pencil' }) +
    item('Export…', 'calendar:export-calendar', id, { icon: 'share' }) +
    line +
    item('Delete…', 'calendar:delete-calendar', id, {
      icon: 'trash',
      disabled: localCalendars().length < 2,
    })
  );
}

/* ---------- Reminders ---------- */

/** After a long sleep of the computer nobody wants to hear about the whole week. */
const LONGEST = 12 * 3_600_000;
let toldUntil = Math.floor(Date.now() / 60_000) * 60_000 - 60_000;

export function aboutTime({ day, start, allDay }, now) {
  const [year, month, date] = day.split('-').map(Number);
  const days = Math.round(
    (new Date(year, month - 1, date) - new Date(dayKey(now) + 'T00:00')) / 864e5,
  );
  const name = dateText(new Date(year, month - 1, date), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  if (allDay)
    return days === 0 ? 'All day today.' : days === 1 ? 'All day tomorrow.' : `All day on ${name}.`;
  const minutes = Math.round((new Date(year, month - 1, date, 0, start) - now) / 60_000);
  const time = timeName(start);
  if (minutes < 0) return `Started at ${time}.`;
  if (minutes === 0) return 'Starts now.';
  if (minutes === 1) return `Starts in 1 minute, at ${time}.`;
  if (minutes < 60) return `Starts in ${minutes} minutes, at ${time}.`;
  if (minutes === 60) return `Starts in 1 hour, at ${time}.`;
  if (days === 0) return `Starts today at ${time}.`;
  if (days === 1) return `Starts tomorrow at ${time}.`;
  return `Starts on ${name} at ${time}.`;
}

/** Tells about the events whose reminders came since the last time. */
export function announceEvents(now = new Date()) {
  const minute = Math.floor(now.getTime() / 60_000) * 60_000;
  // The clock of a computer can be set back.
  if (minute < toldUntil) toldUntil = minute;
  if (minute === toldUntil) return;
  const from = Math.max(toldUntil, minute - LONGEST);
  toldUntil = minute;
  const told = new Set();
  for (const { event } of system ? alertsBetween(ownEvents(), from, minute) : []) {
    // Two reminders that were both missed are told once.
    const key = valueOf(event);
    if (told.has(key)) continue;
    told.add(key);
    const place = event.place ? ` ${event.place}` : '';
    const text = `${t(aboutTime(event, new Date(minute)))}${place}`;
    notify('calendar', event.title, text, { theirs: ['title', 'text'] });
  }
}

function onDoubleClick(event) {
  const day = event.target.closest('.calendar [data-day]');
  if (!day || event.target.closest('button')) return;
  if (day.closest('.month')) return newEvent(day.dataset.day);
  const minutes = ((event.clientY - day.getBoundingClientRect().top) / HOUR_HEIGHT) * 60;
  newEvent(day.dataset.day, Math.max(0, Math.min(1380, Math.floor(minutes / 30) * 30)));
}

let shown = null;
/** The day opens in the morning, not at midnight. */
function scrollToMorning() {
  const element = windows.get('calendar')?.element ?? null;
  if (element === shown) return;
  shown = element;
  if (element) loadContacts().catch(() => {});
  // The window is on the page before its size is known.
  requestAnimationFrame(() => {
    const body = element && $('[data-part="body"]', element);
    if (body && $('.week', body)) body.scrollTop = OPENS_AT * HOUR_HEIGHT;
  });
}

function step(direction) {
  const amount = Number(direction);
  const { date, view } = state;
  if (!amount) state.date = new Date();
  else if (view === 'day') state.date = addDays(date, amount);
  else if (view === 'week') state.date = addDays(date, amount * 7);
  else
    state.date = new Date(
      date.getFullYear() + (view === 'year' ? amount : 0),
      date.getMonth() + (view === 'month' ? amount : 0),
      1,
    );
  renderWindow('calendar');
}

const menus = () => ({
  File:
    item('New Event…', 'calendar:new', '', { keys: '⌘N', icon: 'plus' }) +
    item('New Calendar…', 'calendar:new-calendar') +
    line +
    item('Import…', 'calendar:import-ask') +
    item('Export All…', 'calendar:export-all'),
  View:
    ['day', 'week', 'month', 'year']
      .map((view, i) =>
        item(`by ${view[0].toUpperCase()}${view.slice(1)}`, 'calendar:view', view, {
          keys: `⌘${i + 1}`,
          checked: state.view === view,
        }),
      )
      .join('') +
    line +
    item('Next', 'calendar:step', '1', { keys: '⌘→' }) +
    item('Previous', 'calendar:step', '-1', { keys: '⌘←' }) +
    item('Go to Today', 'calendar:step', '0', { keys: '⌘T' }),
});

export const calendar = {
  render,
  menus,
  submit: submitEvent,
  init() {
    initEventDialog(answerInvitation);
    initCalendarFiles();
    initInvitations();
    addContextMenu('.calendar-key', calendarMenu);
    document.addEventListener('dblclick', onDoubleClick);
    onWindowsChange(scrollToMorning);
    const redraw = () => windows.has('calendar') && renderWindow('calendar');
    onContacts(redraw);
    onSynced(redraw);
    onNotKept((title, calendar, { message }) => {
      redraw();
      if (title) notify('calendar', `“${title}” is in “${calendar}” now`, message);
      else notify('calendar', 'The change was not saved', message);
    });
    startSynced();
    registerActions({
      'calendar:new': () => {
        openWindow('calendar');
        newEvent();
      },
      'calendar:edit': (value) =>
        value.startsWith('person ') ? runAction('contacts:show', value.slice(7)) : edit(value),
      'calendar:toggle': (id) => {
        toggleCalendar(id);
        renderWindow('calendar');
      },
      'calendar:new-calendar': () => {
        openWindow('calendar');
        askCalendar();
      },
      'calendar:change-calendar': askCalendar,
      'calendar:delete-calendar': askDeleteCalendar,
      'calendar:step': step,
      /** One day, from the month that the clock shows. */
      'calendar:go': (day) => {
        closePopovers();
        state.date = new Date(`${day}T12:00`);
        if (state.view === 'year') state.view = 'day';
        openWindow('calendar');
        renderWindow('calendar');
      },
      'calendar:view': (view) => {
        state.view = view;
        renderWindow('calendar');
      },
      'calendar:month': (month) => {
        state.date = new Date(state.date.getFullYear(), Number(month), 1);
        state.view = 'month';
        renderWindow('calendar');
      },
    });
  },
};
