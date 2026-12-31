/**
 * An app that runs, but has no window any more: it hangs, or its line to the screen was cut while
 * the computer had no memory left. Each click only reaches the old program, and nothing appears. Then
 * a message offers to quit it and to open it again.
 */
import { runAction } from '../core/actions.js';
import { call } from '../core/system.js';
import { appName } from '../data/apps.js';
import { endApp, endsMore } from '../data/real-apps.js';
import { groupsOf, ranBefore } from '../data/rest.js';
import { notify } from './notifications.js';
import { isOpen, onRealOpening, onRealWindows } from './real-windows.js';

/** An app that runs already has a window long before, also on a slow computer. */
const PATIENCE = 12000;
/** Apps that were opened and have no window yet, each with its timer. */
const waiting = new Map();

function stopWaiting(key) {
  clearTimeout(waiting.get(key));
  waiting.delete(key);
}

async function openAgain(key) {
  if (!isOpen(key)) {
    try {
      await endApp(key);
    } catch ({ message }) {
      return notify(key, `${appName(key)} did not quit`, message);
    }
  }
  runAction('dock:open', key);
}

async function look(key, waited) {
  waiting.delete(key);
  const all = await call('processes.list').catch(() => null);
  if (!all || isOpen(key) || !ranBefore(all, groupsOf(key), waited)) return;
  const text = 'Quit it and open it again. Work in it that was not saved may be lost.';
  notify(key, `${appName(key)} runs without a window`, `${text} ${endsMore(key)}`.trim(), {
    actions: [['again', 'Quit and Open Again']],
    act: (what) => what === 'again' && openAgain(key),
  });
}

/** Windows programs say it by themselves, and Android runs before its first app is opened. */
const canTell = (key) => groupsOf(key).some((group) => /^(flatpak:|browser$)/.test(group));

export function initNoWindow(patience = PATIENCE) {
  onRealOpening((key) => {
    if (!canTell(key)) return;
    stopWaiting(key);
    waiting.set(key, setTimeout(look, patience, key, patience));
  });
  onRealWindows(() => [...waiting.keys()].filter(isOpen).forEach(stopWaiting));
}
