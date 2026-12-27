/**
 * Finds a day, a time and a repeat in Arabic: "الاتصال بأمي غدًا الساعة 5". What the words mean is
 * the same as in English, see data/reminders.js.
 */

/** The same letters without their many spellings. Every letter keeps its place in the text. */
const plainOf = (text) =>
  text
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660));

const weekdays = [...['الاحد', 'الاثنين', 'الثلاثاء?', 'الاربعاء?', 'الخميس', 'الجمعه', 'السبت']];
const single = ['احد', 'اثنين', 'ثلاثاء?', 'اربعاء?', 'خميس', 'جمعه', 'سبت'];
const hours = [
  ...['الواحده', 'الثانيه', 'الثالثه', 'الرابعه', 'الخامسه', 'السادسه', 'السابعه', 'الثامنه'],
  ...['التاسعه', 'العاشره', 'الحاديه\\s+عشره?', 'الثانيه\\s+عشره?'],
];
const units = [
  [1, 'دقيقه|دقائق', 'دقيقتين'],
  [60, 'ساعه|ساعات', 'ساعتين'],
  [1440, 'يوما?|ايام', 'يومين'],
  [10080, 'اسبوعا?|اسابيع', 'اسبوعين'],
];
const next = '(?:القادمه?|المقبله?|التاليه?)';
/** Parts of the day: from the short sign to the whole word. */
const morning = 'ص|صباحا|في\\s+الصباح|فجرا|عند\\s+الفجر';
const evening = 'م|مساء|في\\s+المساء|عصرا|بعد\\s+الظهر|بعد\\s+العصر';
const half = `(${morning}|${evening}|ليلا|ظهرا)`;

/** The marks above and below letters may be written or not. */
const find = (words) =>
  new RegExp(
    `(?:^|\\s)(?:${words.replace(/[\u0621-\u064a]/g, '(?:$&[\\u064b-\\u0652]*)')})(?=$|[\\s,.:!?،؛؟])`,
  );

function hourOf(hour, part) {
  if (!part || hour > 12) return hour > 0 && hour < 7 && !part ? hour + 12 : hour;
  const word = part.replace(/[\u064b-\u0652]/g, '');
  if (word === 'ليلا') return hour === 12 ? 0 : hour < 5 ? hour : hour + 12;
  if (word === 'ظهرا') return hour > 9 ? hour : hour + 12;
  return (hour % 12) + (new RegExp(`^(?:${evening})$`).test(word) ? 12 : 0);
}

/** `inDays` gives the day so many days from now, and `atMinutes` the day and time after minutes. */
export function readArabic(typed, now, { inDays, atMinutes }) {
  let text = typed;
  const found = {};
  const take = (words, use) => {
    const match = plainOf(text).match(find(words));
    if (!match || use(match) === false) return false;
    text = `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`;
    return true;
  };
  const minutes = now.getHours() * 60 + now.getMinutes();
  const daysTo = (day) => (day - now.getDay() + 7) % 7;

  weekdays.some((name, day) =>
    take(`كل\\s+(?:يوم\\s+)?(?:${name}|${single[day]})`, () => {
      Object.assign(found, { repeat: 'weekly', date: inDays(daysTo(day)) });
    }),
  ) ||
    take('كل\\s+يوم\\s+عمل|(?:في\\s+)?ايام\\s+العمل', () => void (found.repeat = 'weekdays')) ||
    take('كل\\s+يوم|يوميا', () => void (found.repeat = 'daily')) ||
    take('كل\\s+اسبوع|اسبوعيا', () => void (found.repeat = 'weekly')) ||
    take('كل\\s+شهر|شهريا', () => void (found.repeat = 'monthly')) ||
    take('كل\\s+(?:سنه|عام)|سنويا', () => void (found.repeat = 'yearly'));

  const later = (many) => {
    if (many >= 1440) found.date = inDays(many / 1440);
    else Object.assign(found, atMinutes(many));
  };
  take('بعد\\s+ربع\\s+ساعه', () => later(15)) ||
    take('بعد\\s+نصف\\s+ساعه', () => later(30)) ||
    units.some(
      ([size, words, two]) =>
        take(`بعد\\s+${two}`, () => later(2 * size)) ||
        take(`بعد\\s+(?:(\\d{1,3})\\s+)?(?:${words})(?:\\s+واحده?)?`, ([, count]) =>
          later((Number(count) || 1) * size),
        ),
    );

  let isNight = false;
  if (!found.date)
    take('الليله|هذه\\s+الليله|هذا\\s+المساء', () => {
      isNight = true;
      Object.assign(found, { date: inDays(0), time: 20 * 60 });
    }) ||
      take('بعد\\s+غدا?', () => void (found.date = inDays(2))) ||
      take('(?:يوم\\s+)?غدا?', () => void (found.date = inDays(1))) ||
      take('اليوم', () => void (found.date = inDays(0))) ||
      take(`(?:في\\s+)?الاسبوع\\s+${next}`, () => {
        found.date = inDays((8 - now.getDay()) % 7 || 7);
      }) ||
      // The prayer of Friday is a name, and so are the chapters with the name of a day.
      weekdays.some((name, day) =>
        take(
          `(?<!(?:صلاه|خطبه|سوره)\\s*)(?:في\\s+)?(?:يوم\\s+)?${name}(?:\\s+${next})?`,
          () => void (found.date = inDays(daysTo(day) || 7)),
        ),
      );

  if (found.time == null || isNight) {
    const set = (hour, minute, part) => {
      if (hour > 23 || minute > 59 || (part && (hour < 1 || hour > 12))) return false;
      let time = hourOf(hour, part) * 60 + minute;
      const isOver = found.date === inDays(0) && time <= minutes;
      if (!part && hour < 12 && time < 12 * 60 && (isNight || isOver)) time += 12 * 60;
      found.time = (time + 1440) % 1440;
      return true;
    };
    const begin = '(?:في\\s+)?(?:تمام\\s+)?الساعه\\s+';
    const parts = { والنصف: 30, ونصف: 30, والربع: 15, وربع: 15, والثلث: 20, وثلث: 20 };
    const extra = `(?:\\s+(${Object.keys(parts).join('|')}|الا\\s+(?:ال)?ربعا?|الا\\s+(?:ال)?ثلثا?))?`;
    const after = (word = '') =>
      parts[word.replace(/[\u064b-\u0652]/g, '')] ??
      (/ربع/.test(word) ? -15 : /ثلث/.test(word) ? -20 : 0);
    // A quarter to eight in the evening is counted from eight in the evening.
    const withExtra = (hour, word, part) =>
      set(hour, 0, part) && void (found.time = (found.time + after(word) + 1440) % 1440);
    take(`${begin}(\\d{1,2})[:.](\\d{2})(?:\\s*${half})?`, ([, hour, minute, part]) =>
      set(Number(hour), Number(minute), part),
    ) ||
      take(`${begin}(\\d{1,2})${extra}(?:\\s*${half})?`, ([, hour, word, part]) =>
        withExtra(Number(hour), word, part),
      ) ||
      // The longer names come first, because "the second" is also the beginning of "the twelfth".
      hours
        .map((name, at) => [name, at + 1])
        .reverse()
        .some(([name, hour]) =>
          take(`${begin}${name}${extra}(?:\\s+${half})?`, ([, word, part]) =>
            withExtra(hour, word, part),
          ),
        ) ||
      take(`(\\d{1,2}):(\\d{2})(?:\\s*${half})?`, ([, hour, minute, part]) =>
        set(Number(hour), Number(minute), part),
      ) ||
      // "5 م" can be five metres, so only whole words are taken here.
      take(
        '(\\d{1,2})\\s+(صباحا|في\\s+الصباح|مساء|في\\s+المساء|ليلا|ظهرا|عصرا|فجرا)',
        ([, hour, part]) => set(Number(hour), 0, part),
      ) ||
      (found.date &&
        [
          ['صباحا|في\\s+الصباح|الصباح', 9],
          ['ظهرا|عند\\s+الظهر|وقت\\s+الظهر', 12],
          ['عصرا|بعد\\s+الظهر|بعد\\s+العصر|في\\s+العصر', 15],
          ['مساء|في\\s+المساء|المساء', 18],
          ['ليلا|في\\s+الليل', 20],
        ].some(([words, hour]) => take(words, () => void (found.time = hour * 60))));
  }
  return { text, found };
}
