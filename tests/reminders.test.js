import assert from 'node:assert/strict';
import test from 'node:test';
import { prefs } from '../shell/src/core/prefs.js';
import {
  byTime,
  dueNow,
  isLate,
  momentOf,
  nextTell,
  plan,
  readWhen,
  startAfter,
  stepsFrom,
  tick,
  tickStep,
  whenText,
  withBack,
  withIds,
} from '../shell/src/data/reminders.js';

// The country decides how dates and numbers are written.
prefs.region = 'US';

/** Wednesday, half past two in the afternoon. */
const now = new Date(2026, 11, 23, 14, 30);
const at = (day, hours = 0, minutes = 0) => new Date(2026, 11, day, hours, minutes).getTime();
const read = (text) => {
  const found = readWhen(text, now);
  return found && [found.text, found.date, found.time, found.repeat];
};

test('old reminders get a number and keep everything else', () => {
  const old = [
    { text: 'One', done: true },
    { text: 'Two', done: false },
  ];
  assert.deepEqual(withIds(old), [
    { text: 'One', done: true, id: 1 },
    { text: 'Two', done: false, id: 2 },
  ]);
  const ready = withIds(old);
  assert.equal(withIds(ready), ready);
  assert.deepEqual(
    withIds([{ id: 4, text: 'A' }, { text: 'B' }]).map(({ id }) => id),
    [4, 5],
  );
});

test('a day and a time are read from what was typed', () => {
  assert.deepEqual(read('Call Mom tomorrow at 5'), ['Call Mom', '2026-12-24', 1020, 'never']);
  assert.deepEqual(read('tomorrow 8am: gym'), ['gym', '2026-12-24', 480, 'never']);
  assert.deepEqual(read('Pay the rent every month'), [
    'Pay the rent',
    '2026-12-23',
    null,
    'monthly',
  ]);
  assert.deepEqual(read('Water plants every Friday at 9:30'), [
    'Water plants',
    '2026-12-25',
    570,
    'weekly',
  ]);
  assert.deepEqual(read('Turn off the oven in 20 minutes'), [
    'Turn off the oven',
    '2026-12-23',
    890,
    'never',
  ]);
  assert.deepEqual(read('Send it on Monday'), ['Send it', '2026-12-28', null, 'never']);
  assert.deepEqual(read('Movie tonight'), ['Movie', '2026-12-23', 1200, 'never']);
  assert.deepEqual(read('Movie tonight at 9'), ['Movie', '2026-12-23', 1260, 'never']);
  assert.deepEqual(read('Standup every weekday at 10 am'), [
    'Standup',
    '2026-12-24',
    600,
    'weekdays',
  ]);
  // The time is over today, so it is tomorrow.
  assert.deepEqual(read('Lunch at noon'), ['Lunch', '2026-12-24', 720, 'never']);
  assert.deepEqual(read('Dinner today at 8'), ['Dinner', '2026-12-23', 1200, 'never']);
});

test('a day and a time are read from Arabic too', () => {
  const all = {
    'الاتصال بأمي غدًا الساعة 5': ['الاتصال بأمي', '2026-12-24', 1020, 'never'],
    'غداً الساعة ٨ صباحاً: النادي': ['النادي', '2026-12-24', 480, 'never'],
    'دفع الإيجار كل شهر': ['دفع الإيجار', '2026-12-23', null, 'monthly'],
    'سقي الزرع كل يوم جمعة الساعة 9:30': ['سقي الزرع', '2026-12-25', 570, 'weekly'],
    'إطفاء الفرن بعد 20 دقيقة': ['إطفاء الفرن', '2026-12-23', 890, 'never'],
    'إطفاء الفرن بعد نصف ساعة': ['إطفاء الفرن', '2026-12-23', 900, 'never'],
    'زيارة الطبيب بعد أسبوعين': ['زيارة الطبيب', '2027-01-06', null, 'never'],
    'إرسال الملف يوم الاثنين': ['إرسال الملف', '2026-12-28', null, 'never'],
    'اجتماع الأحد القادم الساعة العاشرة والنصف': ['اجتماع', '2026-12-27', 630, 'never'],
    'اجتماع بعد غد الساعة الثامنة إلا ربعًا مساءً': ['اجتماع', '2026-12-25', 1185, 'never'],
    'موعد الساعة الثانية عشرة ظهرًا': ['موعد', '2026-12-24', 720, 'never'],
    'فيلم الليلة الساعة 9': ['فيلم', '2026-12-23', 1260, 'never'],
    'العشاء اليوم الساعة 8': ['العشاء', '2026-12-23', 1200, 'never'],
    'غسل السيارة غدًا صباحًا': ['غسل السيارة', '2026-12-24', 540, 'never'],
    'الدواء يوميًا الساعة 11 ليلًا': ['الدواء', '2026-12-23', 1380, 'daily'],
    'اجتماع كل يوم عمل الساعة 10 ص': ['اجتماع', '2026-12-24', 600, 'weekdays'],
    اليوم: ['اليوم', '2026-12-23', null, 'never'],
  };
  for (const [typed, wanted] of Object.entries(all)) assert.deepEqual(read(typed), wanted, typed);
  assert.deepEqual(read('Call أمي tomorrow'), ['Call أمي', '2026-12-24', null, 'never']);
  for (const typed of ['قراءة الفصل 5', 'صلاة الجمعة', 'شراء حبل 5 م', 'كتاب عن الغداء'])
    assert.equal(readWhen(typed, now), null, typed);
});

test('words that only look like a day stay as they are', () => {
  assert.equal(readWhen('Buy sun cream', now), null);
  assert.equal(readWhen('Read chapter 5', now), null);
  assert.equal(readWhen('The cat sat down', now), null);
  assert.equal(readWhen('Meet at 77 Main Street', now), null);
  assert.equal(read('Today')[0], 'Today');
});

test('a reminder that repeats goes on, and what was done is kept', () => {
  const list = [
    { id: 1, text: 'Bins', done: false, date: '2026-12-08', repeat: 'weekly', told: 5 },
  ];
  const next = tick(list, 1, true, now.getTime());
  assert.equal(next[0].date, '2026-12-29');
  assert.equal(next[0].done, false);
  assert.equal(next[0].told, null);
  assert.deepEqual(
    [next[1].id, next[1].done, next[1].date, next[1].repeat],
    [2, true, '2026-12-08', 'never'],
  );
  // The 31st is the 28th in February, and the 31st again in March.
  let month = [{ id: 1, text: 'Pay', done: false, date: '2027-01-31', repeat: 'monthly' }];
  month = tick(month, 1, true, new Date(2027, 0, 31, 10).getTime());
  assert.equal(month[0].date, '2027-02-28');
  month = tick(month, 1, true, new Date(2027, 1, 28, 10).getTime());
  assert.equal(month[0].date, '2027-03-31');
  // Who writes a note in February does not change the day, and who chooses another day does.
  const february = { date: '2027-02-28', repeat: 'monthly', start: '2027-01-31' };
  const start = startAfter(february, { date: '2027-02-28', repeat: 'monthly' });
  assert.equal(tick([{ id: 1, ...february, start }], 1, true, now)[0].date, '2027-03-31');
  assert.equal(startAfter(february, { date: '2027-02-27', repeat: 'monthly' }), null);
  assert.equal(startAfter(february, { date: '2027-02-28', repeat: 'yearly' }), null);
  const days = tick(
    [{ id: 1, text: 'Work', done: false, date: '2026-12-25', repeat: 'weekdays' }],
    1,
    true,
    now.getTime(),
  );
  assert.equal(days[0].date, '2026-12-28');
});

test('without a repeat it is ticked off, and that can be taken back', () => {
  const list = [{ id: 1, text: 'Once', done: false }];
  const ticked = tick(list, 1, true, 77);
  assert.deepEqual([ticked[0].done, ticked[0].doneAt], [true, 77]);
  assert.equal(tick(ticked, 1, false)[0].done, false);
  assert.equal(tick(list, 9, true), list);
});

test('each reminder is told once, whole days in the morning', () => {
  const list = [
    { id: 1, text: 'A', done: false, date: '2026-12-23', time: 14 * 60 },
    { id: 2, text: 'B', done: false, date: '2026-12-24', time: null },
    { id: 3, text: 'C', done: false },
    { id: 4, text: 'D', done: true, date: '2026-12-20', time: 60 },
  ];
  assert.equal(nextTell(list), at(23, 14));
  const { reminders, tell } = dueNow(list, now.getTime());
  assert.deepEqual(
    tell.map(({ id }) => id),
    [1],
  );
  assert.equal(nextTell(reminders), at(24, 9));
  assert.deepEqual(dueNow(reminders, now.getTime()).tell, []);
  // In an hour again.
  const later = reminders.map((item) => (item.id === 1 ? { ...item, later: at(23, 15) } : item));
  assert.equal(nextTell(later), at(23, 15));
  assert.equal(dueNow(later, at(23, 15)).tell.length, 1);
});

test('steps keep their tick, and begin again when a reminder repeats', () => {
  const steps = stepsFrom('Milk\n\n  Bread \nMilk', [{ text: 'Milk', done: true }]);
  assert.equal(stepsFrom('Step\n'.repeat(80)).length, 80, 'no step is left out without a word');
  assert.deepEqual(steps, [
    { text: 'Milk', done: true },
    { text: 'Bread', done: false },
    { text: 'Milk', done: false },
  ]);
  const list = [{ id: 1, text: 'Shop', done: false, date: '2026-12-23', repeat: 'daily', steps }];
  const ticked = tickStep(list, 1, 1, true);
  assert.deepEqual(
    ticked[0].steps.map(({ done }) => done),
    [true, true, false],
  );
  const [next, old] = tick(ticked, 1, true, now.getTime());
  assert.equal(
    next.steps.some(({ done }) => done),
    false,
  );
  assert.equal(old.steps[1].done, true);
});

test('late, the order and the words for a day', () => {
  const item = (date, time) => ({ id: 1, done: false, date, time });
  assert.equal(isLate(item('2026-12-23', 840), now.getTime()), true);
  assert.equal(isLate(item('2026-12-23', null), now.getTime()), false);
  assert.equal(isLate(item('2026-12-22', null), now.getTime()), true);
  assert.equal(momentOf(item('2026-12-23', 90)), at(23, 1, 30));
  assert.equal(whenText(item('2026-12-24', 1020), now), 'Tomorrow, 5 PM');
  assert.equal(whenText({ date: '2026-12-26', repeat: 'weekly' }, now), 'Saturday · Every Week');
  assert.equal(whenText({ date: '2027-03-01' }, now), 'Mon, Mar 1, 2027');
  const sorted = byTime([{ id: 1 }, { id: 2, date: '2026-12-25' }, { id: 3, date: '2026-12-24' }]);
  assert.deepEqual(
    sorted.map(({ id }) => id),
    [3, 2, 1],
  );
});

test('a reminder that was told is not told again in another time zone', () => {
  const here = process.env.TZ;
  try {
    process.env.TZ = 'Africa/Cairo';
    const items = [
      { id: 1, text: 'A', date: '2026-12-25', time: 600, done: false },
      { id: 2, text: 'B', date: '2026-12-25', done: false },
    ];
    const now = new Date(2026, 11, 25, 10, 1).getTime();
    const { reminders, tell } = dueNow(items, now);
    assert.equal(tell.length, 2);
    for (const zone of ['America/New_York', 'Asia/Tokyo', 'Africa/Cairo']) {
      process.env.TZ = zone;
      assert.equal(dueNow(reminders, now + 86_400_000).tell.length, 0, zone);
      assert.equal(nextTell(reminders), null, zone);
    }
    // At another time it is told again, and a list from before has the moment.
    const [later] = reminders.map((item) => ({ ...item, time: 660 }));
    assert.equal(dueNow([later], now + 86_400_000).tell.length, 1);
    const old = { ...items[0], told: new Date(2026, 11, 25, 10).getTime() };
    assert.equal(dueNow([old], now).tell.length, 0);
  } finally {
    if (here === undefined) delete process.env.TZ;
    else process.env.TZ = here;
  }
});

test('deleted reminders come back, also when a newer one has their number', () => {
  const [a, b, c] = [1, 2, 3].map((id) => ({ id, text: `old ${id}` }));
  assert.deepEqual(withBack([a], [b, c]), [a, b, c]);
  const back = withBack([a, { id: 2, text: 'new' }], [b, c]);
  assert.deepEqual(
    back.map(({ text }) => text),
    ['old 1', 'new', 'old 2', 'old 3'],
  );
  assert.equal(new Set(back.map(({ id }) => id)).size, 4);
});

test('another text does not tell an old reminder again, and another time does', () => {
  const item = { id: 1, text: 'Call Mom', date: '2026-12-23', time: 840 };
  const told = dueNow([item], now.getTime()).reminders[0];
  const later = { ...told, later: now.getTime() + 60_000 };
  const same = { date: '2026-12-23', time: 840, repeat: 'never' };
  assert.equal(dueNow([{ ...told, ...plan(told, same) }], now.getTime()).tell.length, 0);
  assert.equal(nextTell([{ ...later, ...plan(later, same) }]), later.later, 'it still waits');
  const moved = { ...told, ...plan(told, { ...same, time: 850 }) };
  assert.equal(dueNow([moved], now.getTime()).tell.length, 1);
});
