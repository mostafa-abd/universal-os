import { call, system } from '../core/system.js';
import { askSamples } from './mail-samples.js';

/** Most letters name nobody for a copy, and then a list can be missing. */
const whole = (letter) => ({
  ...letter,
  ...{ to: letter.to ?? [], cc: letter.cc ?? [], bcc: letter.bcc ?? [] },
  replyTo: letter.replyTo ?? [],
});

/** Asks the program behind the shell, which talks to the mail servers. See system/src/mail. */
export async function ask(name, about = {}) {
  const answer = await (system ? call(`mail.${name}`, about) : askSamples(name, about));
  return name === 'read' ? whole(answer) : answer;
}
