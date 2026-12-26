/** Tells about reminders at their time, also when the app is closed. */
import { t } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { onSystem } from '../core/system.js';
import { dueNow, isLate, nextTell, tick, whenText, withIds } from '../data/reminders.js';
import { setBadge } from './dock.js';
import { notify } from './notifications.js';
import { openWindow } from './windows.js';

/** Timers of the browser stand still while the computer sleeps, so the time is looked at. */
const LOOK = 30_000;
const LATER = 60 * 60_000;
/** So many are told one by one. When there are more, such as after a holiday, it is one message. */
const MOST = 3;
let timer = null;
let showIt = () => {};
/** The app says how one reminder is shown. */
export const onShowReminder = (show) => (showIt = show);

/** Saves the reminders and waits for the next one. */
export function saveReminders(list) {
  setPref('reminders', list);
  wait();
}

function wait() {
  clearTimeout(timer);
  const next = nextTell(prefs.reminders);
  timer = next ? setTimeout(look, Math.min(LOOK, Math.max(0, next - Date.now()))) : null;
  setBadge('reminders', prefs.reminders.filter((item) => isLate(item)).length);
}

function look() {
  const { reminders, tell } = dueNow(prefs.reminders);
  if (tell.length) saveReminders(reminders);
  else wait();
  if (tell.length > MOST)
    return notify(
      'reminders',
      `${tell.length} reminders`,
      tell.map(({ text }) => text).join(', '),
      {
        theirs: ['text'],
        act: () => openWindow('reminders'),
      },
    );
  tell.forEach(announce);
}

function announce({ id, text, note, ...rest }) {
  notify('reminders', text, note || t(whenText(rest)), {
    theirs: ['title', 'text'],
    actions: [
      ['done', 'Complete'],
      ['later', 'In 1 Hour'],
    ],
    act(how) {
      if (how === 'done') return saveReminders(tick(prefs.reminders, id, true));
      if (how === 'later')
        return saveReminders(
          prefs.reminders.map((item) =>
            item.id === id ? { ...item, later: Date.now() + LATER } : item,
          ),
        );
      showIt(id);
    },
  });
}

export function startReminders() {
  const list = withIds(prefs.reminders);
  if (list !== prefs.reminders) setPref('reminders', list);
  // The computer locks when it goes to sleep, so this comes soon after it is awake again.
  onSystem('locked', () => timer && look());
  look();
}
