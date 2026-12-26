/**
 * Everything that the page keeps has two homes. localStorage is quick, but it lies in the profile of
 * a browser, and a power cut, a broken profile or an older browser can take it away. So on Universal
 * OS the bridge writes the same data as plain files (system/src/saved.rs) and hands them over before
 * the page starts. Here is what decides between the two, with no DOM.
 *
 * A file is { format, number, data, unread }. The number grows with each change, so the higher one is
 * the newer one. In localStorage all parts are in one object, and its key `saved` has their numbers.
 */

/** What lies in which file. All other keys are settings. */
const CONTENT = {
  notes: ['notes', 'noteFolders', 'noteLinks', 'stickies'],
  reminders: ['reminders', 'reminderLists'],
  calendar: ['events', 'calendars', 'hiddenCalendars'],
  music: ['playlists', 'songMarks'],
  automations: ['automations'],
  apps: ['installed', 'liveApps', 'connected', 'favourites', 'playRegistered'],
};
const PARTS = ['settings', ...Object.keys(CONTENT)];
const parts = new Map(
  Object.entries(CONTENT).flatMap(([part, keys]) => keys.map((key) => [key, part])),
);
export const partOf = (key) => parts.get(key) ?? 'settings';

/**
 * The form of the data. It gets a new number only when something that is there already changes its
 * meaning, never for a new key. `steps[1]` then turns the data of one part from form 1 into form 2:
 * (data, part) => data. A step stays here for ever, because nobody knows from which version a
 * computer comes, and tests/saved.test.js holds what each version has written.
 */
export const FORMAT = 1;
const steps = {};

const kindOf = (value) =>
  Array.isArray(value) ? 'list' : value && typeof value === 'object' ? 'object' : 'plain';

/** Whether this version can work with a value. Numbers can be text, because menus save them so. */
const fits = (value, usual) =>
  usual === undefined || usual === null || kindOf(value) === kindOf(usual);

/**
 * Data of any version in the form of this one. What this version cannot read, because a newer one
 * wrote it before somebody went back, is not thrown away: it stays in `unread` until that version is
 * there again.
 */
export function carry(file, defaults, part, to = FORMAT, by = steps) {
  let data = { ...file.data };
  for (let at = file.format ?? 1; at < to; at += 1) data = by[at]?.(data, part) ?? data;
  const unread = {};
  for (const [key, value] of Object.entries(file.unread ?? {}))
    (fits(value, defaults[key]) ? data : unread)[key] = value;
  for (const [key, value] of Object.entries(data)) {
    if (fits(value, defaults[key])) continue;
    unread[key] ??= value;
    delete data[key];
  }
  return { data, unread };
}

const isEmpty = (data) =>
  Object.values(data).every((value) =>
    kindOf(value) === 'plain' ? !value : !Object.keys(value).length,
  );

const splitUp = (all) => {
  const own = Object.fromEntries(PARTS.map((part) => [part, {}]));
  for (const [key, value] of Object.entries(all))
    if (key !== 'saved') own[partOf(key)][key] = value;
  return own;
};

/**
 * Chooses for each part between localStorage (`local`, or null) and the files. `late` are the parts
 * whose file has to be written, `aside` are those of localStorage that lost although they are
 * different, and `isBehind` says that localStorage has to be written.
 */
export function decide(local, files, defaults, to = FORMAT, by = steps) {
  const own = splitUp(local ?? {});
  const marks = local?.saved ?? {};
  const result = { data: {}, numbers: {}, unread: {}, late: [], aside: [], isBehind: false };
  for (const part of PARTS) {
    const mine = { format: marks.format, data: own[part], unread: marks.unread?.[part] };
    const file = files?.[part];
    const number = marks.numbers?.[part];
    // Without a number, a version that knew no files has written it, or the profile is a new one.
    const isNewer =
      number === undefined
        ? !isEmpty(mine.data) || (part === 'settings' && Object.keys(mine.data).length > 0)
        : number >= (file?.number ?? 0);
    const isSame = file && JSON.stringify(file.data) === JSON.stringify(mine.data);
    const chosen = file && (isSame || !isNewer) ? file : mine;
    const { data, unread } = carry(chosen, defaults, part, to, by);
    Object.assign(result.data, data);
    Object.assign(result.unread, { [part]: unread });
    result.numbers[part] = Math.max(number ?? 0, file?.number ?? 0);
    const isThere = Object.keys(mine.data).length > 0;
    if (chosen === file ? (file.format ?? 1) !== to : isThere) result.late.push(part);
    if (file && !isSame && chosen === file) result.isBehind = true;
    if (chosen === file && !isSame && part !== 'settings' && !isEmpty(mine.data))
      result.aside.push(part);
  }
  return result;
}

export const asFile = (format, number, data, unread) =>
  JSON.stringify({
    format,
    number,
    data,
    ...(Object.keys(unread ?? {}).length ? { unread } : {}),
  });

/** The keys of one part of all preferences. */
export const takePart = (all, part) => splitUp(all)[part];

/**
 * Sends changed parts to the bridge: the first change at once, and then at most one every `pause`
 * milliseconds, because a note changes with every letter. What failed is tried again.
 */
export function makeWriter(send, { onResult = () => {}, pause = 1500, retry = 30000 } = {}) {
  const due = new Set();
  /** What was sent and has no answer yet. Who waits for `flush` waits for that too. */
  const sent = new Set();
  let timer = null;
  let last = 0;
  const plan = (time) => {
    clearTimeout(timer);
    timer = setTimeout(flush, time);
  };
  async function give(now) {
    const done = await Promise.all(
      now.map((part) =>
        send(part).then(
          () => true,
          () => {
            due.add(part);
            return false;
          },
        ),
      ),
    );
    if (now.length) onResult(done.every(Boolean));
    if (done.includes(false) && !timer) plan(retry);
  }
  async function flush() {
    clearTimeout(timer);
    timer = null;
    last = Date.now();
    const now = [...due];
    due.clear();
    const before = [...sent];
    const mine = give(now);
    sent.add(mine);
    await Promise.all([...before, mine]);
    sent.delete(mine);
  }
  return {
    soon(part) {
      due.add(part);
      const wait = Math.max(0, last + pause - Date.now());
      if (!timer || wait < pause) plan(wait);
    },
    flush,
  };
}
