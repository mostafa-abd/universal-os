/** Does with new messages what the person has set up: filters, blocked senders and automatic answers. */
import { prefs, setPref } from '../core/prefs.js';
import { t } from '../core/language.js';
import { ask } from '../data/mail-ask.js';
import { doneBy, getsAnswer, toldNow } from '../data/mail-rules.js';

let desk = {};
/** One look at a time for each account, and one more when something came meanwhile. */
const busy = new Map();
/** So many pages are looked through after the computer was off for long. */
const MOST_PAGES = 10;

const isNeeded = (account) => prefs.mailRules.length > 0 || Boolean(prefs.mailAway[account]?.on);

/** The letters that came since the last look, oldest first. */
async function unseen(account, box) {
  const seen = prefs.mailSeen[account];
  let found = [];
  let before;
  for (let page = 0; page < MOST_PAGES; page += 1) {
    const about = {
      account,
      box,
      ...(before && { before: before.uid, validity: before.validity }),
    };
    const { items, more, validity } = await ask('list', about);
    const newest = found[0]?.uid ?? items[0]?.uid ?? 0;
    // The first time, or with new numbers, nothing is known. What is there already stays as it is.
    if (!seen || seen.validity !== validity) return { news: [], last: { validity, uid: newest } };
    const news = items.filter(({ uid }) => uid > seen.uid);
    found = [...found, ...news.map((one) => ({ ...one, validity }))];
    if (!more || news.length < items.length)
      return { news: found.reverse(), last: { validity, uid: Math.max(newest, seen.uid) } };
    before = { uid: items.at(-1).uid, validity };
  }
  return { news: found.reverse(), last: { validity: seen.validity, uid: found.at(-1).uid } };
}

async function apply(account, box, letter) {
  const done = doneBy(prefs.mailRules, letter, account);
  if (!done) return false;
  const place = { account, box, uid: letter.uid, validity: letter.validity };
  if (done.read && !letter.read) await ask('mark', { ...place, mark: 'read', on: true });
  if (done.flag) await ask('mark', { ...place, mark: 'flagged', on: true });
  for (const label of done.label ?? []) await ask('label', { ...place, label, on: true });
  // The last one, because the letter has another number after it.
  if (done.move) await ask('move', { ...place, ...done.move });
  return done;
}

async function answer(account, letter) {
  const away = prefs.mailAway[account];
  const { address } = desk.accounts().find(({ id }) => id === account) ?? {};
  if (!address || !getsAnswer(away, letter, [address])) return;
  // First it is written down who got one. An answer too few does less harm than one too many.
  setPref('mailAway', {
    ...prefs.mailAway,
    [account]: { ...away, told: toldNow(away.told, letter.from.address) },
  });
  await ask('send', {
    ...{ account, automatic: true, to: letter.from.address, cc: '', bcc: '', files: [] },
    subject: away.subject?.trim() || `${t('Automatic reply:')} ${letter.subject}`,
    text: away.text,
    answers: letter.id,
    references: [...(letter.references ?? []), letter.id].filter(Boolean),
  });
}

async function look(account, box) {
  const { news, last } = await unseen(account, box);
  let hasMoved = false;
  for (const letter of news) {
    const done = await apply(account, box, letter);
    hasMoved ||= Boolean(done);
    // Nobody answers what was thrown away.
    if (!['junk', 'trash'].includes(done?.move?.to)) await answer(account, letter);
    // After each one, so that a crash does not begin again with the first.
    setPref('mailSeen', {
      ...prefs.mailSeen,
      [account]: { validity: letter.validity, uid: letter.uid },
    });
  }
  setPref('mailSeen', { ...prefs.mailSeen, [account]: last });
  if (hasMoved) {
    desk.loadBoxes(account);
    desk.reloadAt({ account, box });
  }
}

/** Called when a mailbox may have new letters. */
export async function onLetters(account, box) {
  if (!isNeeded(account)) return;
  if (busy.has(account)) return busy.set(account, true);
  busy.set(account, false);
  // What went wrong is tried again with the next message of the server.
  await look(account, box).catch(() => {});
  const again = busy.get(account);
  busy.delete(account);
  if (again) onLetters(account, box);
}

/** From now on, and not for what came before: for a filter or an answer that was just made. */
export async function startHere(account) {
  const box = desk.boxFor(account, 'inbox')?.name;
  if (!box) return;
  const { items, validity } = await ask('list', { account, box });
  if (prefs.mailSeen[account]?.validity === validity && isNeeded(account)) return;
  setPref('mailSeen', { ...prefs.mailSeen, [account]: { validity, uid: items[0]?.uid ?? 0 } });
}

/** Uses the filters for the letters that a list shows. Returns how many a filter was about. */
export async function applyToShown() {
  const { state, here } = desk;
  let count = 0;
  for (const letter of [...state.items]) {
    const { account, box, validity, uid } = here(letter.uid);
    const done = await apply(account, box, { ...letter, uid, validity });
    if (done) count += 1;
  }
  return count;
}

export function initMailHelper(lent) {
  desk = lent;
}
