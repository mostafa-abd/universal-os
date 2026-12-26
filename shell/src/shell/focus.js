/**
 * Focus: which mode is on now, and what turns it on. It is chosen by hand, by times, or by what
 * happens on the screen. The rules are in data/focus-modes.js, and what a mode does with a message
 * is in notice-rules.js.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { onSystem } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { focusNow, lengths, modesOf } from '../data/focus-modes.js';
import { isWindowsProgram } from '../data/store-ids.js';
import { showContextMenu } from './context-menu.js';
import { item, line } from './menu.js';
import { fullWindowOf, onRealWindows } from './real-windows.js';
import { currentSpace, isDesktop } from './spaces.js';
import { onWindowsChange } from './windows.js';

const happens = { sharing: false, full: false, game: false };
/** What turned a mode on that the user turned off again. It counts again after it is over. */
const refused = new Set();
let now = null;
let timer;
/** Messages that were kept away while the mode was on. */
let kept = 0;
let onEnd = () => {};
const listeners = [];

/** { mode, why, until }, or null. */
export const activeFocus = () => now;
export const onFocus = (listener) => listeners.push(listener);
export const countKept = () => now && (kept += 1);
/** Hears the name of a mode that ended, and how many messages it kept away. */
export const onFocusEnd = (listener) => (onEnd = listener);

const clock = (time) =>
  new Date(time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

const reasons = {
  sharing: 'While the screen is shared',
  full: 'While an app fills the screen',
  game: 'While you play',
};

/** What it says below its name: "Until 5:00 PM". */
export const focusText = () =>
  !now ? 'Off' : (reasons[now.why] ?? (now.until ? `Until ${clock(now.until)}` : 'On'));

function drawIcon() {
  const place = $('#menu-focus');
  place.hidden = !now;
  if (!now || place.dataset.look === now.mode.look + now.mode.name) return;
  place.dataset.look = now.mode.look + now.mode.name;
  place.innerHTML = symbol(now.mode.look, 2);
  place.setAttribute('aria-label', `${now.mode.name} is on`);
  place.title = now.mode.name;
}

function update() {
  const before = now;
  for (const what of refused) if (!happens[what]) refused.delete(what);
  const wanted = Object.entries(happens).filter(([what]) => !refused.has(what));
  now = focusNow(prefs, Object.fromEntries(wanted));
  // The switch of a mode whose time is over goes back by itself.
  if (prefs.focus && prefs.focusUntil && prefs.focusUntil <= Date.now()) setPref('focus', false);
  clearTimeout(timer);
  const isTimed = now?.until || modesOf(prefs.focusModes).some(({ timed }) => timed);
  // At the next full minute. Without times there is nothing to look at.
  if (isTimed) timer = setTimeout(update, 60_050 - (Date.now() % 60_000));
  drawIcon();
  if (before?.mode.id === now?.mode.id && before?.until === now?.until && before?.why === now?.why)
    return;
  if (before && before.mode.id !== now?.mode.id) {
    if (kept && !now) onEnd(before.mode.name, kept);
    kept = 0;
  }
  listeners.forEach((listener) => listener());
}

export function startFocus(id, until = 0) {
  prefs.focusMode = id;
  prefs.focusUntil = until;
  setPref('focus', true);
}

export function stopFocus() {
  prefs.focus = false;
  // Also a time below the mode that was chosen waits for its next one.
  prefs.focusSkipped = focusNow(prefs, {})?.until ?? prefs.focusSkipped;
  for (const what of Object.keys(happens)) if (happens[what]) refused.add(what);
  setPref('focus', false);
}

const menu = () =>
  modesOf(prefs.focusModes)
    .map(({ id, name, look, isOwn }) =>
      item(esc(name), 'focus:toggle', id, {
        icon: look,
        checked: now?.mode.id === id,
        isOwn: isOwn && name !== 'My Focus',
      }),
    )
    .join('') +
  line +
  lengths()
    .map(([name, until]) =>
      item(name, 'focus:for', String(until), { checked: Boolean(now) && now.until === until }),
    )
    .join('') +
  line +
  item('Focus Settings…', 'settings:open', 'focus');

function look() {
  const app = fullWindowOf(currentSpace());
  const next = !isDesktop(currentSpace());
  const isGame = Boolean(app && (isWindowsProgram(app.key) || /^steam/i.test(app.key ?? '')));
  if (happens.full === next && happens.game === isGame) return;
  Object.assign(happens, { full: next, game: isGame });
  update();
}

/** The tile of Control Center. */
export const focusTile = () =>
  `<button class="glass tile wide" ${on('focus:menu')} aria-haspopup="menu" aria-pressed="${Boolean(now)}"><i>${symbol(now?.mode.look ?? 'moon', 2.2)}</i><span>${now ? esc(now.mode.name) : 'Focus'}<small>${focusText()}</small></span></button>`;

export function initFocus() {
  registerActions({
    'focus:toggle': (id) => (now?.mode.id === id ? stopFocus() : startFocus(id)),
    // For the mode that is on, or the one that was used last.
    'focus:for': (until) => startFocus(now?.mode.id ?? prefs.focusMode, Number(until)),
    'focus:off': stopFocus,
    'focus:menu': (_, element) => {
      const { left, bottom } = element.getBoundingClientRect();
      showContextMenu(left, bottom + 6, menu());
    },
  });
  onSystem('sharing', (runs) => {
    happens.sharing = Boolean(runs);
    update();
  });
  onWindowsChange(look);
  onRealWindows(look);
  onPrefChange((key) => key.startsWith('focus') && update());
  update();
}
