/** Phone: the notifications of the apps on a phone. Its text messages are in texts.js. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { symbol } from '../art/icons.js';
import { isAppLocked } from '../data/app-locks.js';
import { ask } from '../data/phone-ask.js';
import { isApple, shortTime } from '../data/phone.js';
import { app, button, current, draw, emptyPage, fail } from './phone-state.js';

/** `drafts` is what is typed under each notification of a phone, until it is sent. */
const state = { drafts: {}, notices: null, device: '' };

export async function loadNotices() {
  const device = current()?.wifi?.id;
  if (state.device !== device) Object.assign(state, { device, notices: null });
  const notices = device ? await ask('notices', { device }).catch(() => []) : [];
  // Another phone was chosen meanwhile, and an answer to one of these would go to that one.
  if (state.device !== device) return;
  state.notices = notices;
  draw();
}

export function heardNotices({ device }) {
  if (app.tab === 'notices' && current()?.wifi?.id === device) loadNotices();
}

const draftKey = (id) => `notice ${state.device} ${id}`;

function notice(one) {
  const key = draftKey(one.id);
  const actions = one.actions.map((action, i) =>
    button('phone:press', JSON.stringify([one.id, i]), action),
  );
  const answer = one.reply
    ? `<form class="write-line" data-form="phone-reply" data-notice="${esc(one.id)}"><textarea rows="1" name="text" data-draft="${esc(key)}" placeholder="Answer" aria-label="Answer to ${esc(one.title)}" maxlength="5000" dir="auto">${esc(state.drafts[key] ?? '')}</textarea><button aria-label="Send" title="Send">${symbol('up', 2.4)}</button></form>`
    : '';
  const close = one.clear
    ? `<button class="notice-close" ${on('phone:dismiss', one.id)} aria-label="Remove, also on the phone" title="Remove, also on the phone">${symbol('close', 2.2)}</button>`
    : '';
  return `<article class="group phone-notice" data-key="${esc(one.id)}"><header>${esc(one.app)}<time>${shortTime(one.time)}</time>${close}</header><b dir="auto">${esc(one.title)}</b><p dir="auto">${esc(one.text)}</p>${actions.length ? `<div class="setting-buttons">${actions.join('')}</div>` : ''}${answer}</article>`;
}

export function noticesPage(phone) {
  if (!phone.wifi)
    return isApple(phone)
      ? emptyPage(
          'ring',
          'Not from an iPhone',
          'An iPhone only sends notifications of its apps to devices of a special type, and that is not supported here yet. New messages and calls are shown here.',
        )
      : emptyPage(
          'ring',
          'Notifications need the app',
          'Install KDE Connect on the phone to also show the notifications of its apps here.',
          button('phone:guide', 'android', 'Set Up…', { primary: true }),
        );
  if (isApple(phone))
    return emptyPage(
      'ring',
      'Not from an iPhone',
      'The app KDE Connect does not receive notifications of other apps on an iPhone, so it cannot send any here. New messages and calls are shown, over Bluetooth.',
    );
  if (phone.wifi.off?.includes('notifications'))
    return emptyPage(
      'ring',
      'Notifications are turned off',
      'You turned them off for this device.',
      button('phone:rules', '', 'Permissions…'),
    );
  // What the app for messages on the phone reports is about texts, and those can be locked.
  const isOther = state.device && state.device !== phone.wifi.id;
  const mine = isOther ? null : state.notices;
  const list = mine?.filter(({ texts }) => !texts || !isAppLocked('messages'));
  if (!list) return '<p class="empty">Loading…</p>';
  if (!list.length)
    return emptyPage(
      'ring',
      'No notifications',
      phone.near
        ? 'If the phone has notifications, allow KDE Connect to read them: open it on the phone, choose this computer, and tap “Notification sync”.'
        : 'This phone is not connected now.',
    );
  return `<div class="phone-page notices">${list.map(notice).join('')}</div>`;
}

const noticeCall = (title, name, about) =>
  ask(name, { device: state.device, ...about }).then(loadNotices, fail(title));

/* ---------- Start ---------- */

export function initPhoneTalk() {
  registerActions({
    'phone:dismiss': (id) => noticeCall('It was not removed', 'dismiss', { notice: id }),
    'phone:press'(value) {
      const [id, i] = JSON.parse(value);
      const action = state.notices.find((one) => one.id === id)?.actions[i];
      noticeCall('The action failed', 'press', { notice: id, action });
    },
  });
  document.addEventListener('input', ({ target }) => {
    if (target.dataset.draft) state.drafts[target.dataset.draft] = target.value;
  });
  // Return sends, and with Shift it starts a new line.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    if (!event.target.matches?.('.window.phone textarea')) return;
    event.preventDefault();
    event.target.form.requestSubmit();
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form !== 'phone-reply') return;
    const text = $('textarea', target).value.trim();
    const { notice } = target.dataset;
    if (!text) return;
    const key = draftKey(notice);
    delete state.drafts[key];
    $('textarea', target).value = '';
    ask('reply', { device: state.device, notice, text }).then(loadNotices, (error) => {
      fail('The answer was not sent')(error);
      // Nobody wants to type it twice.
      state.drafts[key] = [text, state.drafts[key]].filter(Boolean).join('\n');
      const now = $(`textarea[data-draft="${CSS.escape(key)}"]`);
      if (now) now.value = state.drafts[key];
      draw();
    });
  });
}
