/** What usual keys do with windows and apps: put all away, the next window, an app of the Dock. */
import { registerActions, runAction } from '../core/actions.js';
import { $$, on } from '../core/dom.js';
import { call } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { closePopovers, openLayer } from './overlays.js';
import { frontApp, minimizeRealWindows, realWindows, showRealWindow } from './real-windows.js';
import {
  activeApp,
  hideOwnWindows,
  isOut,
  minimizeOwnWindows,
  windows,
  windowsOf,
} from './windows.js';

/** What was put away together: { shell, real }. */
let away = { shell: [], real: [] };

function minimizeAll() {
  // The apps first: when the last window of the shell is gone, those behind it would come forward.
  const real = minimizeRealWindows();
  const shell = minimizeOwnWindows();
  if (shell.length || real.length) away = { shell, real };
}

/** A press on the desktop. Everything goes at once, and comes back from the icons of the Dock. */
function clearDesktop() {
  const real = minimizeRealWindows({ atOnce: true });
  const shell = hideOwnWindows();
  if (shell.length || real.length) away = { shell, real };
}

function bringBack() {
  const { shell, real } = away;
  away = { shell: [], real: [] };
  shell.filter((id) => windows.has(id)).forEach((id) => runAction('window:show', id));
  real.forEach((id) => call('windows.act', id, 'show').catch(() => {}));
}

/** The one of the same app that was not used for the longest time comes to the front. */
function nextOwn() {
  const front = frontApp();
  if (!front) {
    const last = windowsOf(activeApp()).filter((id) => !isOut(windows.get(id)));
    return last.length > 1 && runAction('window:show', last.at(-1));
  }
  const own = realWindows().filter(({ key }) => key === front);
  if (own.length > 1) showRealWindow(own[0].id);
}

const openNumber = (number) => $$('#dock [data-action="dock:open"]')[Number(number) - 1]?.click();

/** Ctrl Alt Delete in Windows, and the dialog of the power button on a Mac. */
function leaveMenu() {
  closePopovers();
  const press = (action, name, icon) =>
    `<button ${on('leave:do', action)}><i>${symbol(icon, 2)}</i>${name}</button>`;
  const choices = [
    ['lock', 'Lock', 'lock'],
    ['power:sleep', 'Sleep', 'moon'],
    ['power:ask-restart', 'Restart', 'restart'],
    ['power:ask-off', 'Shut Down', 'power'],
    ['force-quit', 'Force Quit', 'close'],
    ['window:open activity', 'Activity', 'chip'],
  ];
  openLayer(
    `<div class="dialog leave-dialog glass thick" role="alertdialog" aria-label="Lock, sleep or shut down"><section>${choices.map((one) => press(...one)).join('')}</section><div><button ${on('layer:close')}>Cancel</button></div></div>`,
    { dim: true },
  );
}

export function initWindowKeys() {
  registerActions({
    'windows:minimize-all': minimizeAll,
    'windows:clear': clearDesktop,
    'windows:restore-all': bringBack,
    'windows:next-own': nextOwn,
    'dock:number': openNumber,
    'leave:open': leaveMenu,
    'leave:do'(pair) {
      const [action, value = ''] = pair.split(' ');
      runAction('layer:close');
      runAction(action, value);
    },
  });
}
