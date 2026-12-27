/**
 * Reminders, with no DOM. A reminder is { id, text, done } and may have
 * { list, note, date: '2026-12-25', time: minutes of the day, repeat, flag, told, later, doneAt }.
 * The old ones only have `text` and `done`.
 */
import { dayKey, timeName } from '../core/events.js';
import { dateText } from '../core/region.js';
import { readArabic } from './when-arabic.js';

const DAY = 86_400_000;
/** A reminder for a whole day is told at nine in the morning. */
const MORNING = 9 * 60;

export const repeats = {
  never: 'Never',
  daily: 'Every Day',
  weekdays: 'On Weekdays',
  weekly: 'Every Week',
  biweekly: 'Every 2 Weeks',
  monthly: 'Every Month',
  yearly: 'Every Year',
};

export const listColors = [
  ...['#0a7aff', '#ff9500', '#ff3b30', '#34c759', '#af52de'],
  ...['#a2845e', '#00a6c4', '#ff2d78', '#5b626a'],
];

/** Gives a number to every reminder that has none. Returns the same list when all have one. */
export function withIds(reminders) {
  let last = Math.max(0, ...reminders.map(({ id }) => id ?? 0));
  return reminders.every(({ id }) => id)
    ? reminders
    : reminders.map((item) => (item.id ? item : { ...item, id: ++last }));
}
export const newId = (list) => Math.max(0, ...list.map(({ id }) => id ?? 0)) + 1;

/** Deleted reminders come back. A newer one can have the number of one of them by now. */
export function withBack(list, gone) {
  const used = new Set(list.map(({ id }) => id));
  const next = newId([...list, ...gone]);
  return [
    ...list,
    ...gone.map((item, at) => (used.has(item.id) ? { ...item, id: next + at } : item)),
  ];
}

const dayOf = (key, more = 0) => {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day + more);
};
export const inDays = (more, now = new Date()) =>
  dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + more));

/** The moment a reminder is for, or null without a date. */
export function momentOf({ date, time }) {
  if (!date) return null;
  const day = dayOf(date);
  return day.setHours(0, time ?? MORNING, 0, 0);
}

/** Late: the time is over, or without a time the whole day. */
export const isLate = (item, now = Date.now()) =>
  !item.done &&
  Boolean(item.date) &&
  (item.time == null ? item.date < dayKey(new Date(now)) : momentOf(item) < now);

/** The next day in a row of repeats after `date`. */
function step(date, repeat, start) {
  if (repeat === 'daily') return dayKey(dayOf(date, 1));
  if (repeat === 'weekly') return dayKey(dayOf(date, 7));
  if (repeat === 'biweekly') return dayKey(dayOf(date, 14));
  if (repeat === 'weekdays') {
    const day = dayOf(date).getDay();
    return dayKey(dayOf(date, day === 5 ? 3 : day === 6 ? 2 : 1));
  }
  // The 31st becomes the last day of a short month, and the 31st again after it.
  const [year, month] = date.split('-').map(Number);
  const [, startMonth, startDay] = start.split('-').map(Number);
  const next =
    repeat === 'yearly' ? new Date(year + 1, startMonth - 1, 1) : new Date(year, month, 1);
  const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  return dayKey(new Date(next.getFullYear(), next.getMonth(), Math.min(startDay, last)));
}

const doesRepeat = ({ date, repeat }) => Boolean(date && repeat && repeat !== 'never');

/** The day that a row began with stays, or "the 31st" is the 28th for ever after a change in February. */
export const startAfter = ({ date, repeat = 'never', start }, next) =>
  (next.date === date && next.repeat === repeat && start) || null;

/** The steps of a reminder, one on each line. A step that was there before keeps its tick. */
export function stepsFrom(text, old = []) {
  const left = [...old];
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = left.findIndex((step) => step.text === line);
      return { text: line, done: at >= 0 && left.splice(at, 1)[0].done };
    });
}
export const tickStep = (reminders, id, at, done) =>
  reminders.map((one) =>
    one.id === id
      ? { ...one, steps: one.steps?.map((step, i) => (i === at ? { ...step, done } : step)) }
      : one,
  );
/** On the next day of a reminder that repeats, its steps begin again. */
const freshSteps = ({ steps }) =>
  steps && { steps: steps.map((step) => ({ ...step, done: false })) };

/**
 * Ticks a reminder off, or takes that back. One that repeats goes on to its next day that is not
 * over, and what was done stays in the list of completed ones.
 */
export function tick(reminders, id, done, now = Date.now()) {
  const item = reminders.find((one) => one.id === id);
  if (!item) return reminders;
  if (!done || !doesRepeat(item))
    return reminders.map((one) =>
      one === item ? { ...one, done, doneAt: done ? now : null, later: null } : one,
    );
  const start = item.start ?? item.date;
  const today = dayKey(new Date(now));
  let date = step(item.date, item.repeat, start);
  while (date < today) date = step(date, item.repeat, start);
  return [
    ...reminders.map((one) =>
      one === item ? { ...one, date, start, told: null, later: null, ...freshSteps(one) } : one,
    ),
    {
      ...item,
      repeat: 'never',
      start: null,
      id: newId(reminders),
      done: true,
      doneAt: now,
      later: null,
    },
  ];
}

/** Sorted by their time. Those without a date come last, in the order they were made. */
export const byTime = (list) =>
  [...list].sort((a, b) => (momentOf(a) ?? Infinity) - (momentOf(b) ?? Infinity) || a.id - b.id);

/* ---------- What to tell, and when ---------- */

/** What was told is noted as its day and time: in another time zone the moment is another one. */
const toldFor = ({ date, time }) => `${date} ${time ?? 'day'}`;

const tellAt = (item) => {
  if (item.done || !item.date) return null;
  if (item.later) return item.later;
  const at = momentOf(item);
  // Older lists have the moment.
  return item.told === toldFor(item) || item.told === at ? null : at;
};

/**
 * The day, time and repetition that somebody chose for a reminder. It is told again only when one
 * of them is another one than before, and not because its text was changed.
 */
export function plan({ date = null, time = null, repeat = 'never', start }, wish) {
  const isSame = date === wish.date && time === wish.time && repeat === wish.repeat;
  return isSame
    ? {}
    : { ...wish, start: startAfter({ date, repeat, start }, wish), told: null, later: null };
}

export function nextTell(reminders) {
  return reminders.reduce((first, item) => {
    const at = tellAt(item);
    return at && (!first || at < first) ? at : first;
  }, null);
}

/** Those that are to be told now: { reminders, tell }. In the list they are marked as told. */
export function dueNow(reminders, now = Date.now()) {
  const tell = [];
  const next = reminders.map((item) => {
    const at = tellAt(item);
    if (!at || at > now) return item;
    tell.push(item);
    return { ...item, told: toldFor(item), later: null };
  });
  return { reminders: tell.length ? next : reminders, tell };
}

/* ---------- Words ---------- */

const dayName = (date, now) => {
  const away = Math.round((dayOf(date) - dayOf(dayKey(now))) / DAY);
  if (away === 0) return 'Today';
  if (away === 1) return 'Tomorrow';
  if (away === -1) return 'Yesterday';
  if (away > 1 && away < 7) return dateText(dayOf(date), { weekday: 'long' });
  return dateText(dayOf(date), {
    ...{ weekday: 'short', month: 'short', day: 'numeric' },
    ...(dayOf(date).getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
};

/** "Tomorrow, 5 PM · Every Week" */
export function whenText({ date, time, repeat }, now = new Date()) {
  if (!date) return '';
  const when = `${dayName(date, now)}${time == null ? '' : `, ${timeName(time)}`}`;
  return repeat && repeat !== 'never' ? `${when} · ${repeats[repeat]}` : when;
}

const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekday = `(${weekdays.join('|')}|sun|mon|tues?|wed|thu(?:rs)?|fri|sat)`;
const numberOfDay = (name) => weekdays.findIndex((day) => day.startsWith(name.slice(0, 3)));
const clock = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?';
const find = (words) => new RegExp(`(?:^|\\s)${words}(?=$|[\\s,.:!?])`, 'i');

function minutesOf(hour, minute = '0', half = '') {
  const [hours, minutes] = [Number(hour), Number(minute)];
  if (hours > 23 || minutes > 59 || (half && (hours < 1 || hours > 12))) return null;
  if (half) return ((hours % 12) + (/^p/i.test(half) ? 12 : 0)) * 60 + minutes;
  // "at 5" is the afternoon. Nobody means five in the morning without saying so.
  return (hours > 0 && hours < 7 ? hours + 12 : hours) * 60 + minutes;
}

const nextDay = (name, now) => inDays((numberOfDay(name) - now.getDay() + 7) % 7 || 7, now);

function readEnglish(typed, now) {
  let text = typed;
  const found = {};
  let isNight = false;
  const take = (words, use) => {
    const match = text.match(find(words));
    if (!match || use(match) === false) return false;
    text = `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`;
    return true;
  };

  take(`every\\s+${weekday}`, ([, day]) => {
    const name = day.toLowerCase();
    Object.assign(found, {
      repeat: 'weekly',
      date: numberOfDay(name) === now.getDay() ? inDays(0, now) : nextDay(name, now),
    });
  }) ||
    take('(?:every\\s+(day|weekday|week|month|year)|(daily|weekly|monthly|yearly))', (match) => {
      const word = (match[1] ?? match[2]).toLowerCase();
      const names = {
        day: 'daily',
        weekday: 'weekdays',
        week: 'weekly',
        month: 'monthly',
        year: 'yearly',
      };
      found.repeat = names[word] ?? word;
    });
  take('in\\s+(\\d{1,3}|an?|one)\\s+(minute|min|hour|day|week)s?', ([, count, unit]) => {
    const many = Number(count) || 1;
    if (/^(day|week)/i.test(unit)) found.date = inDays(many * (/^w/i.test(unit) ? 7 : 1), now);
    else {
      const at = new Date(now.getTime() + many * (/^h/i.test(unit) ? 60 : 1) * 60_000);
      Object.assign(found, { date: dayKey(at), time: at.getHours() * 60 + at.getMinutes() });
    }
  });
  if (!found.date)
    take('tonight', () => {
      isNight = true;
      Object.assign(found, { date: inDays(0, now), time: 20 * 60 });
    }) ||
      take('today', () => void (found.date = inDays(0, now))) ||
      take('(?:tomorrow|tmrw)', () => void (found.date = inDays(1, now))) ||
      take('next\\s+week', () => void (found.date = inDays((8 - now.getDay()) % 7 || 7, now))) ||
      take(`(?:on\\s+|next\\s+)?${weekday}`, ([whole, day]) => {
        // "sat" and "wed" are words too, so the short names need "on" before them.
        if (!weekdays.includes(day.toLowerCase()) && !/on\s|next\s/i.test(whole)) return false;
        found.date = nextDay(day.toLowerCase(), now);
      });
  if (found.time == null || isNight) {
    const minutes = now.getHours() * 60 + now.getMinutes();
    const use = ([, hour, minute, half]) => {
      let time = minutesOf(hour, minute, half);
      if (time == null) return false;
      // Without "am", an hour that is over today is the one in the evening.
      const isOver = found.date === inDays(0, now) && time <= minutes;
      if (!half && hour.length < 3 && time < 12 * 60 && (isNight || isOver)) time += 12 * 60;
      found.time = time;
    };
    take(`at\\s+${clock}`, use) ||
      take('(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)', use) ||
      take('(\\d{1,2}):(\\d{2})', use) ||
      take('at\\s+noon|noon', () => void (found.time = 12 * 60)) ||
      take('(?:in\\s+the\\s+|this\\s+)?(morning|afternoon|evening)', ([, part]) => {
        if (!found.date) return false;
        found.time = { morning: 9, afternoon: 15, evening: 18 }[part.toLowerCase()] * 60;
      });
  }
  return { text, found };
}

/**
 * Finds a day, a time and a repeat in what was typed: "Call Mom tomorrow at 5". Returns
 * { text, date, time, repeat } with what is left as the text, or null when nothing is in it.
 */
export function readWhen(typed, now = new Date()) {
  const atMinutes = (many) => {
    const at = new Date(now.getTime() + many * 60_000);
    return { date: dayKey(at), time: at.getHours() * 60 + at.getMinutes() };
  };
  // An English sentence can have an Arabic name in it.
  const arabic = /[\u0621-\u064a]/.test(typed)
    ? readArabic(typed, now, { inDays: (more) => inDays(more, now), atMinutes })
    : null;
  const read = arabic && Object.keys(arabic.found).length ? arabic : readEnglish(typed, now);
  const { found } = read;
  if (found.date == null && found.time == null && !found.repeat) return null;
  if (!found.date) {
    // A time that is over today means tomorrow.
    const minutes = now.getHours() * 60 + now.getMinutes();
    found.date = inDays(found.time != null && found.time <= minutes ? 1 : 0, now);
  }
  if (found.repeat === 'weekdays' && [0, 6].includes(dayOf(found.date).getDay()))
    found.date = nextDay('monday', now);
  const text = read.text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.!?،؛؟])/g, '$1')
    .replace(/^[\s,.:،؛]+|[\s,:،؛]+$/g, '');
  return {
    text: text || typed.trim(),
    date: found.date,
    time: found.time ?? null,
    repeat: found.repeat ?? 'never',
  };
}
