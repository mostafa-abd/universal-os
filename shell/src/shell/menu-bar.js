import { registerActions, runAction } from '../core/actions.js';
import { $, $$, isSmallScreen, on } from '../core/dom.js';
import { isTurned, turnNow } from '../core/language.js';
import { isDark, prefs, setPref } from '../core/prefs.js';
import { dateText, secondDate, timeText } from '../core/region.js';
import { status, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { appName, iconFor } from '../data/apps.js';
import { cityOf } from '../data/zones.js';
import { barItems } from './bar-items.js';
import { addContextMenu } from './context-menu.js';
import { item, line } from './menu.js';
import { forgetRecent, menusOf } from './menus.js';
import { closePopovers, somethingIsOnTop, togglePopover } from './overlays.js';
import { leaveBar } from './real-full.js';
import { frontApp, pictureBehind } from './real-windows.js';
import { barIsAway, drawRoom } from './room.js';
import { currentSpace, isDesktop } from './spaces.js';
import { initSubmenu, leaveSubmenu, openSubmenu, submenuIsOpen } from './submenu.js';
import { getActive } from './windows.js';

/** The app whose menus are shown: a real one, or one of the shell. */
const inFront = () => frontApp() ?? getActive();

/** In milliseconds: a pointer that only passes opens nothing, and a short way out closes nothing. */
const REST = 130;
const AWAY = 380;
let opening;
let closing;
/** Whether the open menu waits for a click. One that opened by itself closes by itself. */
let stays = false;

/** While one of these is open, the bar that it came from stays. */
const FROM_BAR =
  '#menu, #submenu, #bar-panel, #control-center, #notification-center, #context-menu';

const menuIsOpen = () => !$('#menu').hidden && !$('#menu').dataset.leaving;
const isTitleOf = (button) => menuIsOpen() && button.getAttribute('aria-expanded') === 'true';

/** A press on a title. It keeps a menu that opened by itself, and closes one that was kept. */
function openMenu(name, button) {
  clearTimeout(opening);
  clearTimeout(closing);
  const isKept = stays;
  stays = true;
  if (isTitleOf(button) && !isKept) return;
  showMenu(name, button);
}

function showMenu(name, button) {
  // From one title to the next nothing fades, only the content of the menu changes.
  if (!isTitleOf(button)) $('#menu').hidden = true;
  if (!togglePopover('#menu', button)) return;
  const menu = $('#menu');
  menu.innerHTML = menusOf(inFront())[name];
  turnNow();
  const { left, right } = button.getBoundingClientRect();
  const start = isTurned() ? right - menu.offsetWidth : left;
  menu.style.left = `${Math.max(6, Math.min(start, innerWidth - menu.offsetWidth - 6))}px`;
}

/** The pointer came to a title, without a press. */
function restOn(button) {
  clearTimeout(opening);
  if (isTitleOf(button)) return;
  if (menuIsOpen()) return showMenu(button.dataset.value, button);
  const mayOpen = () =>
    prefs.menuHover && !somethingIsOnTop() && !document.body.matches('.locked, .overview');
  if (!mayOpen()) return;
  opening = setTimeout(async () => {
    // Apps are drawn above the page, so the menu needs their picture first.
    await pictureBehind();
    if (!button.matches(':hover') || !mayOpen()) return;
    stays = false;
    showMenu(button.dataset.value, button);
  }, REST);
}

/**
 * Where the pointer came onto the page, until it moves there. An app that was closed or put away had
 * its buttons in the place of the first menu, and nobody asked for that one.
 */
let entered = null;
const isStill = ({ clientX, clientY }) =>
  entered?.clientX === clientX && entered.clientY === clientY;

function restOnTitle(target) {
  const button = target.closest?.('#menu-bar [data-action="menu"]');
  if (button) restOn(button);
}

/** The pointer is somewhere on the page, or nowhere. */
function follow(target) {
  if (target?.closest('#menu, #submenu, #menu-bar [data-action="menu"]'))
    return clearTimeout(closing);
  clearTimeout(opening);
  if (stays || !menuIsOpen()) return;
  clearTimeout(closing);
  closing = setTimeout(() => !stays && menuIsOpen() && closePopovers(), AWAY);
}

/** The titles right of the app's name. Each app has its own. */
function drawTitles() {
  const names = Object.keys(menusOf(inFront())).slice(2);
  const place = $('#app-menus');
  if (place.dataset.names === names.join()) return;
  place.dataset.names = names.join();
  place.innerHTML = names
    .map((name) => `<button ${on('menu', name)} aria-haspopup="menu">${name}</button>`)
    .join('');
}

/** A shortcut lights the title of the menu it belongs to for a moment. */
export function flashTitle(name) {
  const title = $(`#menu-bar [data-action="menu"][data-value="${name}"]`);
  title?.animate([{ background: '#ffffff3d' }, { background: '#ffffff3d' }], 130);
}

function edit(command) {
  // An app can do it in its own way, such as an undo that knows more than the field.
  const wanted = new CustomEvent('edit', { detail: command, bubbles: true, cancelable: true });
  if (document.activeElement?.dispatchEvent(wanted) === false) return;
  if (command !== 'paste') return document.execCommand(command);
  // The app around the shell can paste by itself. A browser asks for permission first.
  if (globalThis.host?.paste) return globalThis.host.paste();
  navigator.clipboard
    ?.readText()
    .then((text) => document.execCommand('insertText', false, text))
    .catch(() => {});
}

const EVERY_DAY = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
let tick;

export function updateClock() {
  const now = new Date();
  const seconds = prefs.clockSeconds;
  const time = timeText(now, { seconds });
  const names = {
    ...(prefs.clockWeekday && { weekday: 'short' }),
    ...(prefs.clockDate && { month: 'short', day: 'numeric' }),
  };
  const date = Object.keys(names).length ? dateText(now, names).replace(',', '') : '';
  const others = prefs.clocks.map((zone) => `${cityOf(zone)} ${timeText(now, { zone })}`);
  const words = [...(prefs.clocksInBar ? others : []), date, time].filter(Boolean);
  const clock = $('#clock');
  clock.textContent = isSmallScreen() ? time : words.join('\u2002');
  clock.title = [dateText(now, EVERY_DAY), secondDate(now), ...others].filter(Boolean).join('\n');
  clearTimeout(tick);
  // Only with seconds it is worth it to wake up that often.
  if (seconds) tick = setTimeout(updateClock, 1000 - now.getMilliseconds());
}

/** Shows the real battery and network. Without a battery or an adapter there is no icon. */
function drawStatus() {
  const { battery, network } = status() ?? {};
  const bar = $('#menu-battery');
  bar.hidden = !prefs.menuBattery || battery?.charge == null;
  if (!bar.hidden) {
    const { charge, state } = battery;
    const charging = state === 'Charging';
    const level = $('.level', bar);
    level.setAttribute('width', (17.5 * charge) / 100);
    level.style.fill = !charging && charge <= 20 ? '#ff453a' : '';
    $('.bolt', bar).style.display = charging ? 'inline' : '';
    const label = `Battery ${charge}%${charging ? ', charging' : ''}`;
    bar.setAttribute('aria-label', label);
    bar.title = label;
  }
  const radio = $('#menu-wifi');
  radio.hidden = !prefs.menuWifi || !network?.adapter;
  radio.style.opacity = network?.name ? '' : 0.45;
  const wifi = !network?.wifi
    ? 'Wi-Fi is off'
    : network.name
      ? `Wi-Fi, connected to ${network.name}`
      : 'Wi-Fi, not connected';
  radio.setAttribute('aria-label', wifi);
  radio.title = wifi;
}

function drawSound() {
  const sign = $('#menu-sound');
  sign.hidden = !prefs.menuSound || Boolean(system && !status()?.sound);
  if (sign.hidden) return;
  sign.firstElementChild ?? (sign.innerHTML = symbol('volume', 2.2));
  sign.style.opacity = prefs.volume ? '' : 0.45;
  sign.title = prefs.volume ? `Volume ${prefs.volume}%` : 'Sound is off';
  sign.setAttribute('aria-label', sign.title);
}

export function renderMenuBar() {
  drawRoom();
  $('#app-menu').textContent = appName(inFront() ?? 'files');
  drawTitles();
  $('#menu-wifi').hidden = !prefs.menuWifi;
  $('#menu-battery').hidden = !prefs.menuBattery;
  drawSound();
  if (system) drawStatus();
}

/** A live activity: a small progress pill in the menu bar while something runs. */
export function showActivity(id, progress) {
  const pill = $('#activity');
  if (progress == null) {
    pill.hidden = true;
    return;
  }
  if (pill.dataset.value !== id || pill.hidden) {
    pill.dataset.value = id;
    pill.innerHTML = `${iconFor(id)}<span>Installing</span><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.500"/><circle class="value" cx="10" cy="10" r="7.500" pathLength="100"/></svg>`;
    pill.setAttribute('aria-label', `Installing ${appName(id)}`);
    pill.hidden = false;
  }
  $('.value', pill).style.strokeDasharray = `${progress} 100`;
}

export function initMenuBar() {
  addContextMenu(
    '#clock',
    () =>
      item('Date &amp; Time Settings…', 'settings:open', 'time') +
      item('Language &amp; Region…', 'settings:open', 'language') +
      line +
      barItems(),
  );
  addContextMenu('#menu-bar', barItems);
  const bar = $('#menu-bar');
  // Keep the text field focused, so the Edit menu can act on it.
  for (const element of [bar, $('#menu'), $('#submenu')])
    element.addEventListener('mousedown', (e) => e.preventDefault());
  document.addEventListener('pointerover', (event) => {
    const { target, pointerType, buttons } = event;
    // A finger does not rest on anything, and a drag has another goal.
    if (pointerType === 'touch' || buttons) return;
    follow(target);
    if (!isStill(event)) restOnTitle(target);
  });
  document.documentElement.addEventListener('pointerleave', () => follow(null));
  document.documentElement.addEventListener('pointerenter', ({ clientX, clientY }) => {
    entered = { clientX, clientY };
  });
  document.addEventListener('pointermove', (event) => {
    if (!entered || isStill(event)) return;
    entered = null;
    if (event.pointerType !== 'touch' && !event.buttons) restOnTitle(event.target);
  });
  // In full screen, or when it hides, the bar waits above the edge until the pointer touches it.
  const reveal = ({ type, clientY }) => {
    const { classList } = document.body;
    const isFull = !isDesktop(currentSpace());
    if (!isFull && !barIsAway()) return classList.remove('menu-peek');
    // A finger cannot reach the last line of the screen.
    if (clientY <= (type === 'pointerdown' ? 6 : 1)) classList.add('menu-peek');
    else if (clientY > (isFull ? 80 : 40) && !$$(FROM_BAR).some((panel) => !panel.hidden))
      leaveBar();
  };
  document.addEventListener('pointermove', reveal);
  document.addEventListener('pointerdown', reveal);
  document.addEventListener('keydown', (event) => {
    const side = { ArrowLeft: -1, ArrowRight: 1 }[event.key] * (isTurned() ? -1 : 1);
    if ($('#menu').hidden || event.ctrlKey || event.altKey || event.metaKey) return;
    const inside = submenuIsOpen() && document.activeElement?.closest('#submenu');
    const buttons = $$(`${inside ? '#submenu' : '#menu'} > button:enabled`);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement);
      buttons.at((index + step + (index < 0 && step < 0 ? 1 : 0)) % buttons.length)?.focus();
    }
    if (side < 0 && inside) return leaveSubmenu();
    if (side > 0 && document.activeElement?.matches('[data-sub]'))
      return openSubmenu(document.activeElement, { focus: true });
    if (side) {
      const all = $$('#menu-bar [data-action="menu"]').filter((b) => b.offsetParent);
      const now = all.findIndex((b) => b.getAttribute('aria-expanded') === 'true');
      const target = all.at((now + side) % all.length);
      runAction('menu', target.dataset.value, target);
    }
  });
  initSubmenu();
  registerActions({
    menu: openMenu,
    edit,
    'menu:none': () => {},
    'bar:toggle-hide': () => setPref('barHide', !prefs.barHide),
    'menu:forget': forgetRecent,
    'theme:toggle': () => setPref('theme', isDark() ? 'light' : 'dark'),
  });
}
