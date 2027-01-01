/** A program that came as a file and not from a store: where it is from, and what others say. */
import { esc, on } from '../core/dom.js';
import { call } from '../core/system.js';
import { makerText } from '../data/makers.js';

/** The dialog waits so long for the signature. A large file takes longer, and it comes in then. */
const PATIENCE = 500;
let count = 0;

/** Markup that says who made it. It fills itself when the answer takes a while. */
async function askWho(path) {
  const id = `maker-${++count}`;
  const answer = call('publisher.of', path).then(makerText, () => '');
  const first = await Promise.race([
    answer,
    new Promise((resolve) => setTimeout(resolve, PATIENCE, null)),
  ]);
  if (first !== null) return first;
  answer.then((text) => {
    const place = document.getElementById(id);
    if (place) place.innerHTML = text;
  });
  return `<span id="${id}" role="status">Checking its developer…</span>`;
}

const lookUp = (path) =>
  `<button type="button" class="link" ${on('safety:ask', path)}>Check it online…</button>`;

/** Markup for the dialog that asks before such a program is opened the first time. */
export async function askWhereFrom(path) {
  const [from, who] = await Promise.all([
    call('safety.origin', path).catch(() => null),
    askWho(path),
  ]);
  const origin = from ? `<span>It was downloaded from <b>${esc(from)}</b>.</span>` : '';
  return `${origin} ${who} <span>Only continue if you trust its developer.</span> ${lookUp(path)}`;
}

const originOf = ({ from, day }) =>
  from
    ? `<span>It was downloaded from <b>${esc(from)}</b> on ${esc(day)}.</span>`
    : `<span>Its origin is unknown. It has been here since ${esc(day)}.</span>`;

const warning = (path) =>
  `It can see and change all your files, and it can use the internet. Only continue if you trust its developer. ${lookUp(path)}`;

/** The same for a program for Linux, with the day on which it came. */
export const askAboutProgram = async (path, came) =>
  `${originOf(came)} ${await askWho(path)}</p><p>${warning(path)}`;

/** For a package, which names its maker itself and has no signature. */
export const askAboutPackage = (path, { maker, ...came }) =>
  `${originOf(came)} ${makerText(maker ? { is: 'claims', name: maker } : { is: 'unsigned' })}</p><p>${warning(path)}`;
