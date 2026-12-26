/**
 * The text messages of a linked phone, as Messages shows them: the conversations, writing and
 * answering. The phone keeps them. Here they are only in memory, but what was typed and not sent is
 * kept with the settings. See system/src/phone/talk.rs.
 */
import { registerActions } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { beforeEnd, prefs, setPref } from '../core/prefs.js';
import { avatar, symbol } from '../art/icons.js';
import { isAppLocked } from '../data/app-locks.js';
import { withContacts } from '../data/contacts.js';
import { ask } from '../data/phone-ask.js';
import {
  arrived,
  clock,
  dayLine,
  findPeople,
  hueOf,
  initialsOf,
  isApple,
  linkFor,
  namesOf,
  numberIn,
  samePeople,
  shortTime,
} from '../data/phone.js';
import { draftFor, draftsAgain, together, withDraft } from '../data/text-drafts.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, openLayer } from '../shell/overlays.js';
import { frontApp } from '../shell/real-windows.js';
import { getActive, isSeen, onWindowsChange, openWindow, renderWindow } from '../shell/windows.js';
import { app, button, emptyPage, phones } from './phone-state.js';

const APP = 'messages';
/** After this time without a sign of the phone, a message says that it is not confirmed. */
const PATIENCE = 30_000;

const state = {
  /** The phone that was chosen, when there are several. */
  chosen: '',
  /** The link whose messages these are. Another one starts with nothing. */
  device: '',
  threads: null,
  thread: null,
  messages: [],
  near: true,
  /** A new conversation: what is typed as its receiver, and who was chosen. */
  fresh: null,
  /** What is typed to somebody, until it is sent. See data/text-drafts.js. */
  drafts: [],
  sending: false,
  /** Sent, and not among the messages of the phone yet: { id, to, text, date, known, late }. */
  waiting: [],
  people: [],
  /** What a search found in the texts: { words, list }. */
  found: { words: '', list: [] },
};

/** Tells Messages that a conversation is on the page now, and not a service. */
let shown = () => {};
/** Tells Messages that the phone said something, such as how many texts are new. */
let heard = () => {};

const draw = () => renderWindow(APP);
const fail =
  (title) =>
  ({ message }) =>
    notify(APP, title, message);

/* ---------- The phone ---------- */

/** Messages go over Wi-Fi with Android, because older ones are there too, and else over Bluetooth. */
const linkOf = (phone) => phone && linkFor(phone, 'messages');
const idsOf = ({ wifi, blue }) => [wifi?.id, blue?.id];

export const textPhones = () =>
  phones().filter(({ kind, blue }) => blue || ['phone', 'tablet'].includes(kind));

export function textPhone() {
  const all = textPhones();
  return all.find((phone) => idsOf(phone).includes(state.chosen)) ?? all.find(linkOf) ?? all[0];
}

function linkId() {
  const phone = textPhone();
  return phone && (linkOf(phone) ?? phone.wifi ?? phone.blue)?.id;
}

const isOff = (phone) => Boolean((phone.wifi ?? phone.blue).off?.includes('messages'));

/* ---------- Loading ---------- */

const empty = () => ({ threads: null, thread: null, messages: [], found: { words: '', list: [] } });

export async function loadTexts() {
  const device = linkId();
  if (!device) return draw();
  if (state.device !== device) Object.assign(state, { device, waiting: [], ...empty() });
  const phone = textPhone();
  const [threads, people] = await Promise.all([
    ask('threads', { device }).catch(() => []),
    loadPeople(phone),
  ]);
  if (state.device !== device) return;
  Object.assign(state, { threads, people });
  tellUnsure();
  draw();
}

/** Contacts can come from either link, and the people of this computer are there too. */
export async function loadPeople({ wifi, blue } = {}) {
  const lists = await Promise.all(
    [wifi, blue].filter(Boolean).map(({ id }) => ask('people', { device: id }).catch(() => [])),
  );
  return withContacts(lists.sort((a, b) => b.length - a.length)[0] ?? []);
}

async function openThread(id, { before } = {}) {
  const { device } = state;
  if (state.thread !== id) Object.assign(state, { thread: id, messages: [], fresh: null });
  const answer = await ask('thread', { device, thread: id, ...(before && { before }) }).catch(
    () => null,
  );
  if (!answer || state.device !== device || state.thread !== id) return draw();
  Object.assign(state, answer);
  forgetArrived();
  see();
  draw();
  if (!before) toEnd();
}

/** The newest message is at the bottom. */
function toEnd() {
  const body = $(`.window.${APP} [data-part="body"]`);
  if (body && $('.bubbles', body)) body.scrollTop = body.scrollHeight;
}

const threadHere = () => state.threads?.find(({ id }) => id === state.thread);

/** A conversation counts as read once somebody has it in front of them. */
function see() {
  const here = threadHere();
  if (!here || here.read || !isSeen(APP) || getActive() !== APP) return;
  if (frontApp() || isAppLocked(APP)) return;
  here.read = true;
  ask('see', { device: state.device, thread: here.id }).catch(() => {});
}

/** The phone came, went or was unlinked. */
export function heardPhone() {
  heard();
  if (linkId() !== state.device) {
    if (!linkId()) Object.assign(state, { device: '', people: [], ...empty() });
    else return loadTexts();
  }
  draw();
}

export async function heardMessages({ device, threads }) {
  if (device !== state.device || !state.threads) return;
  state.threads = await ask('threads', { device }).catch(() => state.threads);
  const to = state.fresh?.person && [state.fresh.person.number];
  // The first message to somebody makes a conversation on the phone.
  const made = to && state.waiting.some((one) => samePeople(one.to, to)) && threadWith(to);
  if (made) return openThread(made.id);
  if (state.thread && threads.map(String).includes(String(state.thread)))
    return openThread(state.thread);
  draw();
}

const numbersOf = (people) => people.map(({ number }) => number);
const threadWith = (numbers) =>
  state.threads?.find(({ people }) => samePeople(numbersOf(people), numbers));

/* ---------- What is typed and not sent ---------- */

/** So long after the last letter it is written down. */
const PAUSE = 1000;
let timer = null;

/** Answers in dialogs, as [{ to, name, text, isGoing }]. */
const inDialogs = () =>
  $$('.text-reply').map((form) => ({
    to: answers.get(form)?.to,
    text: $('textarea', form)?.value.trim(),
    isGoing: $('.primary', form).disabled,
  }));
const elsewhere = [inDialogs];
/** `look` answers with a list like that, of what is typed to somebody in another place. */
export const alsoTyped = (look) => elsewhere.push(look);

function keepDrafts() {
  clearTimeout(timer);
  let list = state.drafts;
  // An answer without the app is in its place until it is sent, and goes to its conversation.
  for (const { to, name = '', text, isGoing } of elsewhere.flatMap((look) => look())) {
    if (!to?.length || !text) continue;
    const old = draftFor(list, to);
    list = withDraft(list, to, {
      name: old?.name || name,
      ...(isGoing
        ? { sending: together(old?.sending, text) }
        : { text: together(old?.text, text) }),
    });
  }
  const next = structuredClone(list);
  if (JSON.stringify(next) !== JSON.stringify(prefs.textDrafts)) setPref('textDrafts', next);
}

export function draftsSoon() {
  clearTimeout(timer);
  timer = setTimeout(keepDrafts, PAUSE);
}

function draft(to, change) {
  state.drafts = withDraft(state.drafts, to, change);
  draftsSoon();
}

/** The field itself says who gets its text, as the list is away while the phone changes its link. */
const receiversOf = ({ dataset }) => JSON.parse(dataset.textTo ?? '[]');

/** The text stays when another receiver is chosen. */
function moveDraft(from, to, name = '') {
  const { text } = draftFor(state.drafts, from) ?? {};
  if (!text) return;
  draft(from, { text: '' });
  draft(to, { name, text: together(draftFor(state.drafts, to)?.text, text) });
}

/** A new message to somebody without a conversation, which no list shows. */
const lonely = () =>
  state.threads &&
  !draftFor(state.drafts, []) &&
  state.drafts.findLast(({ to, text }) => text && to.length === 1 && !threadWith(to));

/** What was on its way when the desktop stopped. */
let unsure = [];
function tellUnsure() {
  for (const { to, name } of unsure.splice(0))
    notify(
      APP,
      `Your message to ${name || to.join(', ')} may not have been sent`,
      'It is in the text field again. Check the conversation before you send it again.',
    );
}

/* ---------- What Messages asks for ---------- */

export const isTextOpen = () => Boolean(state.thread || state.fresh);
export const leaveTexts = () => Object.assign(state, { thread: null, fresh: null, messages: [] });

function show(change) {
  shown();
  change();
  draw();
}

/** A new message. `person` is { name, number }, and `text` can come from another app. */
export function newText({ person = null, text = '', device = '' } = {}) {
  if (device) state.chosen = device;
  if (!person && !text) {
    const one = lonely();
    if (one) person = { name: one.name, number: one.to[0] };
  }
  const to = person ? [person.number] : [];
  const old = draftFor(state.drafts, to)?.text;
  if (text && text !== old) draft(to, { name: person?.name ?? '', text: together(old, text) });
  show(() => Object.assign(state, { fresh: { typed: '', person }, thread: null, messages: [] }));
  openWindow(APP);
  if (state.device !== linkId() || !state.threads) loadTexts();
  $(person ? '.window.messages .talk textarea' : '#text-receiver')?.focus();
}

/** Somebody clicked the message of the system about a text. `text` says what it was about. */
export async function openNotice({ device, action, text }) {
  if (action === 'reply' && !isAppLocked(APP) && (text.notice || text.people?.length))
    return askReply(device, text);
  state.chosen = device;
  shown();
  openWindow(APP);
  await loadTexts();
  // The other link of the same phone has other numbers for its conversations.
  const thread =
    state.device === device && text.thread
      ? state.threads?.find(({ id }) => id === text.thread)
      : text.people && threadWith(numbersOf(text.people));
  if (thread) return openThread(thread.id);
  draw();
}

/* ---------- The list ---------- */

const face = (people) => {
  const name = namesOf(people);
  const letters = people.length > 1 ? '' : initialsOf(name);
  return letters
    ? avatar(esc(letters), hueOf(name))
    : `<span class="avatar" style="--hue:220">${symbol(people.length > 1 ? 'people' : 'person', 1.8)}</span>`;
};

const lastWords = ({ text, files, out }) =>
  `${out ? `${t('You:')} ` : ''}${text || (files ? t('Picture or file') : '')}`;

const threadRow = (one) =>
  `<button class="thread-row" data-key="text ${esc(one.id)}" ${on('texts:open', one.id)} ${one.id === state.thread ? 'aria-current="page"' : ''}><i class="${one.read || one.out ? '' : 'unread'}"></i>${face(one.people)}<span><b dir="auto">${esc(namesOf(one.people))}</b><time>${shortTime(one.date)}</time><small dir="auto">${esc(lastWords(one))}</small></span></button>`;

let asking = 0;
/** Looks through the texts that this computer has. Names are found without this. */
function lookInTexts(words) {
  if (state.found.words === words) return;
  state.found = { words, list: [] };
  clearTimeout(asking);
  if (words.length < 2 || !state.device) return;
  asking = setTimeout(async () => {
    const list = await ask('find', { device: state.device, text: words }).catch(() => []);
    if (state.found.words !== words) return;
    state.found = { words, list };
    draw();
  }, 200);
}

/** The rows of the conversations. With `wanted` those with these words, in a name or in a text. */
export function textRows(wanted = '') {
  const words = wanted.trim();
  lookInTexts(words);
  const threads = state.threads ?? [];
  if (!words) return threads.map(threadRow);
  const hits = new Map(state.found.list.map((hit) => [hit.thread, hit]));
  const isNamed = ({ people }) =>
    findPeople(
      people.map(({ name, number }) => ({ name: name ?? '', numbers: [number] })),
      words,
      1,
    ).length > 0;
  return threads
    .filter((one) => hits.has(one.id) || isNamed(one))
    .map((one) => threadRow({ ...one, ...hits.get(one.id) }));
}

/* ---------- A conversation ---------- */

const again = (message) =>
  `<button class="link" ${on('texts:again', message.text)}>Send Again</button>`;

function stateOf(message, isLast) {
  if (message.failed)
    return `<small class="failed">Not sent${message.text ? ` · ${again(message)}` : ''}</small>`;
  if (message.late) return '<small>The phone has not confirmed this yet</small>';
  if (message.waits) return '<small>Sending…</small>';
  return isLast ? `<time>${clock(message.date)}</time>` : '';
}

function bubble(message, i, all) {
  const before = all[i - 1];
  const isNewDay = !before || dayLine(before.date) !== dayLine(message.date);
  const next = all[i + 1];
  const isLast = !next || next.out !== message.out || next.date - message.date > 300_000;
  const isGroup = (threadHere()?.people.length ?? 1) > 1;
  const files = message.files
    .map((file) =>
      file.picture
        ? `<button class="bubble-picture" ${on('texts:attached', `${file.part} ${file.name}`)} title="Save"><img src="${esc(file.picture)}" alt="Picture"></button>`
        : `<button class="bubble-file" ${on('texts:attached', `${file.part} ${file.name}`)} title="Save">${symbol('attach')}${esc(file.kind || 'File')}</button>`,
    )
    .join('');
  const who =
    isGroup && !message.out && (isNewDay || before.from !== message.from || before.out)
      ? `<small class="who">${esc(message.from ?? '')}</small>`
      : '';
  const text = message.text ? `<p dir="auto">${esc(message.text)}</p>` : '';
  return `${isNewDay ? `<h4 data-key="day-${esc(message.id)}">${dayLine(message.date)}</h4>` : ''}<div class="bubble ${message.out ? 'out' : ''} ${isLast ? 'last' : ''}" data-key="${esc(message.id)}">${who}${files}${text}${stateOf(message, isLast)}</div>`;
}

const writeLine = (key, to, disabled, placeholder) =>
  `<form class="write-line" data-form="text" data-key="write ${esc(key)}"><textarea rows="1" name="text" data-text-draft="${esc(key)}" data-text-to="${esc(JSON.stringify(to))}" placeholder="${placeholder}" aria-label="${placeholder}" maxlength="5000" dir="auto" ${disabled ? 'disabled' : ''}>${esc(draftFor(state.drafts, to)?.text ?? '')}</textarea><button aria-label="Send" title="Send" ${disabled || state.sending ? 'disabled' : ''}>${symbol('up', 2.4)}</button></form>`;

function receivers() {
  const { typed, person } = state.fresh;
  if (person)
    return `<div class="receiver" data-key="receiver"><span>To:</span><button class="chip" ${on('texts:no-receiver')} title="Choose another person">${esc(person.name || person.number)}${symbol('close', 2.4)}</button></div>`;
  const found = typed.trim() ? findPeople(state.people, typed, 8) : [];
  const number = numberIn(typed);
  const rows = found.flatMap(({ name, numbers }) =>
    numbers.map(
      (one) =>
        `<button ${on('texts:receiver', JSON.stringify({ name, number: one }))}>${avatar(esc(initialsOf(name)), hueOf(name))}<span><b dir="auto">${esc(name)}</b><small>${esc(one)}</small></span></button>`,
    ),
  );
  if (number && !rows.length)
    rows.push(
      `<button ${on('texts:receiver', JSON.stringify({ name: '', number }))}><span><b>${esc(number)}</b><small>Write to this number</small></span></button>`,
    );
  return `<div class="receiver" data-key="receiver"><span>To:</span><input id="text-receiver" value="${esc(typed)}" placeholder="Name or number" aria-label="Name or number" autocomplete="off" spellcheck="false" maxlength="80"></div><div class="receiver-list" data-key="found">${rows.join('')}</div>`;
}

const waitingFor = (numbers) =>
  state.waiting
    .filter(({ to }) => samePeople(to, numbers))
    .map((one) => ({ ...one, out: true, waits: true, files: [] }));

const appleWords =
  'Turn on “Show Notifications” for this computer in the Bluetooth settings of the iPhone, under the “i” next to its name. Messages are shown here from then on. Older ones, groups and pictures stay on the iPhone, because it does not share them with other systems.';

/** Why there are no conversations, as [title, text, button]. */
export function whyNoTexts() {
  const phone = textPhone();
  if (!phone)
    return [
      'Your text messages on this computer',
      'Link your phone, and read and answer its text messages on this computer.',
      button('messages:phone', '', 'Link a Phone…', { primary: true }),
    ];
  if (isOff(phone))
    return [
      'Messages are turned off',
      'You turned them off for this device.',
      button('phone:rules', '', 'Permissions…'),
    ];
  if (state.threads?.length) return null;
  if (!state.threads) return ['Loading…', '', ''];
  const text = isApple(phone)
    ? appleWords
    : linkOf(phone)
      ? 'Allow KDE Connect on the phone to read and send messages: open it there, choose this computer, and accept its requests.'
      : 'This phone is not connected now.';
  return ['No messages here yet', text, ''];
}

export function textBody() {
  const phone = textPhone();
  const link = linkOf(phone);
  if (!phone || isOff(phone)) return emptyPage('bubble', ...whyNoTexts());
  if (state.fresh) {
    const { person } = state.fresh;
    const sent = person ? waitingFor([person.number]) : [];
    const hint = link ? 'Message' : 'Not connected';
    return `<div class="talk">${receivers()}<div class="bubbles" data-key="bubbles">${sent.map(bubble).join('')}</div>${writeLine('new', person ? [person.number] : [], !person || !link, hint)}</div>`;
  }
  const here = threadHere();
  if (!here) return '<p class="empty">Loading…</p>';
  const messages = [...state.messages, ...waitingFor(numbersOf(here.people))];
  const isGroup = here.people.length > 1;
  const blocked = !link || (isGroup && link.bluetooth);
  const hint = blocked ? (link ? 'Groups can only be read here' : 'Not connected') : 'Message';
  const older =
    !link?.bluetooth && state.messages.length > 9
      ? `<button class="link older" data-key="older" ${on('texts:older')}>Show older messages</button>`
      : '';
  return `<div class="talk"><div class="bubbles" data-key="bubbles">${older}${messages.map(bubble).join('')}</div>${writeLine(here.id, numbersOf(here.people), blocked, hint)}</div>`;
}

export const textTitle = () => (state.fresh ? 'New Message' : namesOf(threadHere()?.people ?? []));
/** Who can be called from this conversation: one number, or nothing. */
export const textNumber = () => {
  const { people = [] } = threadHere() ?? {};
  return people.length === 1 ? people[0].number : '';
};

/* ---------- Sending ---------- */

function forgetArrived() {
  state.waiting = state.waiting.filter((one) => {
    const here = threadHere();
    return !here || !samePeople(numbersOf(here.people), one.to) || !arrived(one, state.messages);
  });
}

/** Gives a text to the phone. It counts as sent when the phone has it among its own messages. */
async function send(to, text) {
  const one = {
    id: `sent-${Date.now()}`,
    ...{ to, text, date: Date.now(), known: state.messages.map(({ id }) => id) },
  };
  await ask('text', { device: state.device, to, text });
  state.waiting.push(one);
  setTimeout(() => {
    one.late = true;
    if (state.waiting.includes(one)) draw();
  }, PATIENCE);
}

async function sendDraft(form) {
  const field = $('textarea', form);
  const text = field.value.trim();
  const people = state.fresh ? [state.fresh.person] : threadHere()?.people;
  if (!text || !people?.[0] || state.sending) return;
  const to = numbersOf(people);
  state.sending = true;
  // The phone takes a moment, and the next message can be typed meanwhile. This one is kept until
  // the phone has it.
  draft(to, { name: namesOf(people), text: '', sending: text });
  keepDrafts();
  field.value = '';
  draw();
  const isSent = await send(to, text).then(
    () => true,
    (error) => {
      fail('The message was not sent')(error);
      const all = together(text, draftFor(state.drafts, to)?.text);
      draft(to, { text: all });
      const now = $('textarea[data-text-draft]');
      if (now && samePeople(receiversOf(now), to)) now.value = all;
    },
  );
  draft(to, { sending: '' });
  keepDrafts();
  state.sending = false;
  draw();
  if (!isSent) return;
  toEnd();
  // Over Bluetooth the message is there at once, and with Android a moment later.
  heardMessages({ device: state.device, threads: [state.thread] });
}

function sendAgain(text) {
  const { people } = threadHere() ?? {};
  if (people) send(numbersOf(people), text).then(draw, fail('The message was not sent'));
}

/* ---------- An answer without the app ---------- */

/** Whom the answer in each dialog goes to: { to, about }, with what the phone is told about it. */
const answers = new WeakMap();

function askReply(device, { title, text, people, notice }) {
  const name = title || namesOf(people ?? []);
  const to = numbersOf(people ?? []);
  const dialog = openLayer(
    `<form class="dialog text-reply glass thick" data-form="text-reply" ${to.length ? 'data-kept' : ''} role="dialog" aria-label="Reply"><h2 dir="auto">${esc(name)}</h2><blockquote dir="auto">${esc(text || t('Picture or file'))}</blockquote><textarea name="text" rows="3" placeholder="Reply" aria-label="Reply" maxlength="5000" dir="auto"></textarea><p class="problem" role="alert"></p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Send</button></div></form>`,
    { dim: true, many: true },
  );
  answers.set(dialog, { to, about: { device, ...(notice ? { notice } : { to }) } });
  $('.text-reply textarea').focus();
}

async function sendReply(form) {
  const text = $('textarea', form).value.trim();
  const go = $('.primary', form);
  if (!text || go.disabled) return;
  go.disabled = true;
  const { about } = answers.get(form);
  try {
    await ask(about.notice ? 'reply' : 'text', { ...about, text });
    closeDialog(form);
    // The end can have been near while it was typed.
    keepDrafts();
  } catch ({ message }) {
    go.disabled = false;
    if (form.isConnected) $('.problem', form).textContent = message;
    else notify(APP, 'The message was not sent', message);
  }
}

/* ---------- Start ---------- */

export function initTexts({ onShow, onPhone }) {
  shown = onShow;
  heard = onPhone;
  unsure = prefs.textDrafts.filter(({ sending }) => sending);
  state.drafts = draftsAgain(prefs.textDrafts);
  beforeEnd(keepDrafts);
  addEventListener('pagehide', keepDrafts);
  registerActions({
    'texts:open': (id) => {
      shown();
      openThread(id);
    },
    'texts:older': () => openThread(state.thread, { before: state.messages[0]?.date }),
    'texts:new': () => newText(),
    'texts:receiver'(value) {
      state.fresh.person = JSON.parse(value);
      moveDraft([], [state.fresh.person.number], state.fresh.person.name);
      draw();
      $('.window.messages .talk textarea')?.focus();
    },
    'texts:no-receiver'() {
      moveDraft([state.fresh.person.number], []);
      state.fresh.person = null;
      draw();
      $('#text-receiver')?.focus();
    },
    'texts:again': sendAgain,
    'texts:attached'(value) {
      const [part, ...name] = value.split(' ');
      const about = { device: state.device, part: Number(part), name: name.join(' ') };
      ask('attached', about).catch(fail('The file was not delivered'));
    },
    'texts:phone'(id) {
      state.chosen = id;
      leaveTexts();
      loadTexts();
    },
    // From the keypad of Phone, for the phone that it shows.
    'phone:write-to': (value) => newText({ person: JSON.parse(value), device: app.device }),
  });
  // What came while another window was in front is read when this one is used again.
  onWindowsChange((id) => id === APP && see());
  document.addEventListener('input', ({ target }) => {
    const { textDraft } = target.dataset;
    if (textDraft) {
      const { name } =
        textDraft === 'new' ? (state.fresh?.person ?? {}) : { name: threadHere() && textTitle() };
      draft(receiversOf(target), { ...(name && { name }), text: target.value });
    }
    if (target.id === 'text-receiver' && state.fresh) {
      state.fresh.typed = target.value;
      draw();
    }
  });
  // Return sends, and with Shift it starts a new line.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    if (!event.target.matches?.('.window.messages textarea, .text-reply textarea')) return;
    event.preventDefault();
    event.target.form.requestSubmit();
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'text') sendDraft(target);
    if (target.dataset.form === 'text-reply') sendReply(target);
  });
}
