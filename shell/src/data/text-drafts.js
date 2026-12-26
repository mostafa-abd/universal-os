/**
 * Text messages that were typed and not sent yet, one for each receiver, the newest last:
 * { to, name, text, sending }. `to` are the numbers, and nobody when no receiver was chosen.
 * `sending` is what the phone was given and has not answered to. With no DOM and no bridge.
 */
import { samePeople } from './phone.js';

const MOST = 200;

export const draftFor = (drafts, to) => drafts.find((one) => samePeople(one.to, to));
/** Parts that were typed one after the other. */
export const together = (...texts) => texts.filter(Boolean).join('\n');

/** The list with a change to the draft for these people. An empty one goes. */
export function withDraft(drafts, to, change) {
  const old = draftFor(drafts, to);
  const next = { to, name: '', text: '', sending: '', ...old, ...change };
  const others = drafts.filter((one) => one !== old);
  return next.text || next.sending ? [...others, next].slice(-MOST) : others;
}

/** Nobody heard the answer to what was on its way when the desktop stopped, so it is typed again. */
export const draftsAgain = (drafts) =>
  drafts.map((one) => ({ ...one, text: together(one.sending, one.text), sending: '' }));
