/**
 * Messages of the shell and of real apps. Both are shown as banners in the same look, and both
 * stay in Notification Center. Real apps tell theirs to the bridge, see system/src/notices.rs.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { isFresh } from '../core/fresh.js';
import { onceTranslated, t, turnNow } from '../core/language.js';
import { patch } from '../core/patch.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, onSystem, screenIsLocked, system } from '../core/system.js';
import { veiled } from '../data/app-locks.js';
import { appName, iconFor } from '../data/apps.js';
import { findApp } from '../data/catalog.js';
import { fromService, heardService } from '../data/chats.js';
import { loadContacts, onContacts } from '../data/contacts.js';
import { systemApps } from '../data/system-apps.js';
import { idOfWindow } from '../data/window-owner.js';
import { imageIcon, symbol } from '../art/icons.js';
import { hideCard, newCard, showCard } from './cards.js';
import { chime } from './chimes.js';
import { flash } from './flash.js';
import { activeFocus, countKept, onFocusEnd } from './focus.js';
import { drawNotice } from './notice-paper.js';
import { initMonthCard, monthCard, showThisMonth } from './month-card.js';
import { ago, byApp, secondsOf, wayOf } from './notice-rules.js';
import { togglePopover } from './overlays.js';
import { readNotice } from './reader.js';
import { remindersWidget, weatherWidget } from './widgets.js';

const MOST = 30;
/** Several messages at once make one sound. */
const PAUSE = 1500;
let lastSound = 0;

/**
 * The newest first: { id, app, key, appName, isKnown, title, text, time, since, actions, act },
 * and `sender`, the number that a real app knows its message by.
 */
const history = [
  complete({
    app: 'settings',
    // Older than the language of the page.
    isEarly: true,
    title: 'Welcome',
    text: system
      ? 'This is an early test version. Features that are not available yet are marked.'
      : 'This is an early prototype of the Universal OS shell.',
  }),
];

function complete(notice) {
  const isKnown = Boolean(systemApps[notice.app] ?? findApp(notice.app));
  return {
    id: newCard(),
    key: notice.app,
    appName: isKnown ? appName(notice.app) : '',
    isKnown,
    actions: [],
    since: Date.now(),
    ...notice,
  };
}

/**
 * Shows a banner and keeps the message in Notification Center. `actions` are pairs of a name and
 * a label for buttons, and `act` hears which one was used, or "default" for a click elsewhere.
 * `theirs` names what a person wrote, which is never translated: ['title', 'text'].
 */
export const notify = (app, title, text, { actions = [], act, theirs = [] } = {}) =>
  onceTranslated(() =>
    receive(
      complete({
        app,
        title: theirs.includes('title') ? title : t(title),
        text: theirs.includes('text') ? text : text && t(text),
        actions: actions.map(([id, label]) => [id, t(label)]),
        act,
      }),
    ),
  );

const centerIsOpen = () => !$('#notification-center').hidden;
const isLocked = () => screenIsLocked() || document.body.classList.contains('locked');

function receive(notice) {
  const old = history.findIndex(({ sender }) => sender && sender === notice.sender);
  if (old >= 0) {
    // An app changed what it said before.
    notice.id = history[old].id;
    history.splice(old, 1);
  }
  const focus = activeFocus()?.mode;
  const way = wayOf(notice, { prefs, isLocked: isLocked(), focus });
  if (way === 'drop') return forget(notice, true);
  if (way === 'keep' && old < 0) countKept();
  history.unshift(notice);
  history.splice(MOST).forEach((gone) => forget(gone, true));
  if (isLocked()) countForLock();
  if (centerIsOpen()) return render();
  if (way === 'banner') show(notice, old >= 0);
}

async function show(notice, isChange = false) {
  if (prefs.noticeSound && !notice.quiet && !isChange && !isFresh(lastSound, PAUSE)) {
    lastSound = Date.now();
    chime();
  }
  if (prefs.flashSound && !notice.quiet && !isChange) flash();
  // What a locked app says is not read aloud either.
  if (!isChange) readNotice(veiled(notice));
  const drawing = await drawNotice(veiled(notice));
  // It can be over before it is drawn.
  if (!history.includes(notice)) return;
  await showCard(notice.id, prefs.noticePlace, drawing, {
    seconds: secondsOf(notice, prefs),
    close: true,
    label: `${veiled(notice).title}. ${veiled(notice).text}`,
    hear: ({ event, name, why }) => {
      if (event === 'click') use(notice, name);
      else if (notice.passing) remove(notice.id, true);
      // Sent away by hand: seen, and not needed any more.
      else if (why === 'closed') remove(notice.id);
    },
  });
}

/** The user clicked a message or one of its buttons. */
function use(notice, name) {
  if (notice.act) notice.act(name);
  else {
    const isOffered = notice.actions.some(([action]) => action === name);
    if (notice.sender && isOffered)
      notice.told = call('notices.act', notice.sender, name).catch(() => {});
    if (name !== 'default' || !notice.isKnown) return remove(notice.id);
    if (notice.within) runAction('messages:open-service', notice.app);
    else runAction('dock:open', notice.app);
  }
  remove(notice.id);
}

/** The app hears what was chosen before it hears that the message is gone. */
async function forget({ id, sender, told }, isOver = false) {
  hideCard(id);
  await told;
  if (sender) call('notices.forget', sender, isOver).catch(() => {});
}

function remove(id, isOver) {
  const index = history.findIndex((item) => item.id === Number(id));
  if (index >= 0) forget(...history.splice(index, 1), isOver);
  if (centerIsOpen()) render();
}

/* ---------- Messages of real apps ---------- */

/** Finds the app behind a message, by the names it gives itself. */
function appOf({ desktop, app }) {
  // The program behind Phone, which tells about the text messages. See system/src/phone/desk.rs.
  if (desktop === 'universal-os-messages') return 'messages';
  for (const name of [desktop, app].filter(Boolean)) {
    const id = idOfWindow({ app: name });
    if (systemApps[id] || findApp(id)) return id;
  }
  const label = app.toLowerCase();
  return prefs.installed.find((id) => findApp(id)?.name.toLowerCase() === label) ?? null;
}

function hearApp(news) {
  const isOwn = news.app === 'Universal OS' && !news.id;
  let app = isOwn ? 'settings' : appOf(news);
  const chat = app === 'browser' ? fromService(news.text) : null;
  if (chat) {
    news = { ...news, text: chat.text, within: 'messages' };
    app = chat.app;
    heardService(app, news);
  }
  const key = app ?? (news.desktop || news.app || 'other');
  const name = app ? appName(app) : news.app || news.desktop || 'An app';
  if (!isOwn && prefs.noticeSeen[key] !== name) {
    // The newest ones, so the list in Settings does not grow for ever.
    const seen = [...Object.entries(prefs.noticeSeen).filter(([id]) => id !== key), [key, name]];
    setPref('noticeSeen', Object.fromEntries(seen.slice(-60)));
  }
  const { id: sender, ...rest } = news;
  receive(complete({ ...rest, sender, app, key, appName: name, actions: news.actions ?? [] }));
}

/** The lock of the screen says how many messages wait, if the user wants that. */
let waiting = 0;
function countForLock(count = waiting + 1) {
  waiting = count;
  if (system && prefs.noticeLocked) call('notices.count', waiting).catch(() => {});
}

/* ---------- Notification Center ---------- */

function icon({ app, isKnown, picture }) {
  if (isKnown) return iconFor(app);
  return picture ? imageIcon(esc(picture), true) : iconFor(null);
}

function card(notice) {
  const { id, actions, since, isEarly, ...words } = veiled(notice);
  const [title, text] = [words.title, words.text].map((part) => (isEarly ? t(part) : part));
  const name = title || notice.appName;
  const buttons = actions
    .filter(([action]) => action !== 'default')
    .slice(0, 3)
    .map(
      ([action, label]) =>
        `<button ${on('notification:use', JSON.stringify([id, action]))} dir="auto">${esc(label)}</button>`,
    )
    .join('');
  return `<article class="notification glass thick" data-key="${id}" data-notification="${id}"><button class="open" ${on('notification:use', JSON.stringify([id, 'default']))} aria-label="${esc(`Open ${name}`)}"></button>${icon(notice)}<div><small>${ago(since)}</small><b dir="auto">${esc(name)}</b><p dir="auto">${esc(text ?? '')}</p>${buttons ? `<div class="actions">${buttons}</div>` : ''}</div><button class="dismiss" ${on('notification:dismiss', id)} aria-label="Dismiss">${symbol('close', 2.4)}</button></article>`;
}

/** The apps whose messages are all shown. */
const opened = new Set();

/** Several messages of an app are one pile, until it is opened. */
function group([key, list]) {
  if (list.length === 1) return card(list[0]);
  const app = list[0].appName || key;
  const name = `<b dir="auto" data-ours>${esc(app)}</b>`;
  const clear = `<button class="clear" ${on('notification:clear-app', key)} aria-label="${esc(`Clear all of ${app}`)}">${symbol('close', 2.4)}</button>`;
  if (opened.has(key))
    return `<section class="notice-group" data-key="${esc(`app ${key}`)}"><h3>${name}<button ${on('notification:group', key)} aria-expanded="true">Show Less</button>${clear}</h3>${list.map(card).join('')}</section>`;
  const more = list.length === 2 ? '1 more message' : `${list.length - 1} more messages`;
  return `<section class="notice-group pile" data-key="${esc(`app ${key}`)}">${card(list[0])}<button class="more" ${on('notification:group', key)} aria-expanded="false" aria-label="${esc(`${app}: ${more}`)}"></button><small>${more}</small>${clear}</section>`;
}

function clearApp(key) {
  for (const notice of history.filter((item) => item.key === key)) {
    history.splice(history.indexOf(notice), 1);
    forget(notice);
  }
  opened.delete(key);
  render();
}

function render() {
  const widgets = `${prefs.centerWeather ? weatherWidget(true) : ''}${prefs.centerReminders ? remindersWidget() : ''}`;
  const html = `${prefs.centerMonth ? monthCard() : ''}${
    history.length
      ? `<header data-key="head"><h2>Notification Center</h2><button ${on('notification:clear')} aria-label="Clear all">${symbol('close', 2.4)}</button></header>${byApp(history).map(group).join('')}`
      : '<header data-key="head"><h2>No Notifications</h2></header>'
  }${widgets && `<div class="widgets" data-key="widgets">${widgets}</div>`}`;
  patch($('#notification-center'), html);
  turnNow();
}

export function initNotifications() {
  initMonthCard(render);
  onContacts(() => centerIsOpen() && render());
  onFocusEnd((name, count) =>
    notify(
      'settings',
      `${name} is off`,
      count === 1
        ? 'One message is waiting in Notification Center.'
        : `${count} messages are waiting in Notification Center.`,
    ),
  );
  onSystem('notice', hearApp);
  onSystem('notice-closed', (sender) => {
    const notice = history.find((item) => item.sender === sender);
    if (notice) remove(notice.id);
  });
  onSystem('locked', (locked) => {
    if (locked) history.forEach(({ id }) => hideCard(id));
    countForLock(0);
  });
  registerActions({
    'notification-center': (_, element) => {
      history.forEach(({ id }) => hideCard(id));
      if (!togglePopover('#notification-center', element)) return;
      showThisMonth();
      opened.clear();
      render();
      $('#notification-center').scrollTop = 0;
      loadContacts().catch(() => {});
    },
    'notification:use': (value) => {
      const [id, name] = JSON.parse(value);
      const notice = history.find((item) => item.id === id);
      if (notice) use(notice, name);
    },
    'notification:dismiss': (id) => remove(id),
    'notification:group': (key) => {
      if (!opened.delete(key)) opened.add(key);
      render();
    },
    'notification:clear-app': clearApp,
    'notification:clear': () => {
      history.splice(0).forEach((notice) => forget(notice));
      render();
    },
  });
}
