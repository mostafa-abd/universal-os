import { registerActions } from '../core/actions.js';
import { $ } from '../core/dom.js';
import { reducedMotion } from '../core/prefs.js';
import { dateText, timeText } from '../core/region.js';
import { call, installed, onSystem, system } from '../core/system.js';
import { avatar } from '../art/icons.js';
import { dressLock } from './lock-picture.js';
import { notify } from './notifications.js';
import { closeForLock, closePopovers } from './overlays.js';

let timer;
const isLocked = () => document.body.classList.contains('locked');

const listeners = [];
/** Runs with true when the screen is locked or covered, and with false when it is open again. */
export const onScreenLock = (listener) => listeners.push(listener);
const announce = (locked) => listeners.forEach((listener) => listener(locked));

/** Without a password this is only a cover, and it says so. */
const cover = (picture, name, text) =>
  `<button data-action="unlock" data-value="">${avatar(picture, 140)}<b>${name}</b><small>${text}</small></button>`;
const openCover = () =>
  system
    ? cover('U', 'This computer has no password', 'Anyone can open it. Click or press Enter.')
    : cover('DU', 'Demo User', 'Click or press Enter to unlock');

function drawTime() {
  const now = new Date();
  $('#lock time').textContent = timeText(now).replace(/\s?[AP]M/, '');
  const time = $('#lock time');
  time.dataset.text = time.textContent;
  $('#lock .date').textContent = dateText(now, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).replace(',', '');
}

function closeAll() {
  closePopovers();
  closeForLock();
}

/**
 * With a password, a program of the system covers all displays and asks for it (system/ in the
 * repository, universal-os-lock). The page only asks for that and never sees the password.
 */
const lockSystem = () =>
  call('session.lock').catch(({ message }) =>
    notify('settings', 'The screen could not be locked', message),
  );

export function lock() {
  if (installed) return lockSystem();
  if (isLocked()) return;
  closeAll();
  document.body.classList.add('locked');
  $('#lock').hidden = false;
  dressLock($('#lock'));
  $('#lock').innerHTML = `<p class="date"></p><time></time>${openCover()}`;
  drawTime();
  $('#lock button').focus();
  announce(true);
  // Nobody has to give a password here, but locked folders and apps ask for theirs again.
  if (system) call('vault.covered').catch(() => {});
  clearInterval(timer);
  timer = setInterval(drawTime, 5000);
}

function unlock() {
  const screen = $('#lock');
  clearInterval(timer);
  document.body.classList.remove('locked');
  announce(false);
  if (reducedMotion()) return (screen.hidden = true);
  screen
    .animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(1.04)' }], {
      duration: 320,
      easing: 'ease-out',
    })
    .finished.catch(() => {})
    .then(() => (screen.hidden = !isLocked()));
}

/**
 * A display that changed behind the lock, and changed back, leaves the page with the size it had
 * between. Some monitors do that each time they sleep.
 */
function fitDisplay() {
  const isOff = (size, side) => Math.abs(size - side) > 2;
  if (isOff(innerWidth, screen.width) || isOff(innerHeight, screen.height))
    call('windows.fit').catch(() => {});
}

export function initLockScreen() {
  registerActions({ lock, unlock });
  onSystem('locked', (locked) => {
    // Also when the system locks by itself. Nobody can see how the menus close.
    if (locked) closeAll();
    else for (const time of [600, 2500]) setTimeout(fitDisplay, time);
    announce(locked);
  });
}
