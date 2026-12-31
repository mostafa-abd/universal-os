/**
 * The resource saver. The page tells the computer which windows can be seen, and wakes an app a
 * moment before it is needed. Who sleeps and when is decided in system/src/rest/.
 */
import { runAction } from '../core/actions.js';
import { $ } from '../core/dom.js';
import { onPrefChange, prefs } from '../core/prefs.js';
import { call, onSystem, system } from '../core/system.js';
import { appName } from '../data/apps.js';
import { awakeServices } from '../data/chats.js';
import {
  fullNews,
  groupOf,
  groupsOf,
  isAsleep,
  levelOf,
  sampleRest,
  tellWindows,
  tightNews,
} from '../data/rest.js';
import { renderDock } from './dock.js';
import { notify } from './notifications.js';
import { quitApp } from './office-window.js';
import { allRealWindows, canBeSeen, frontApp, isOpen, onRealWindows } from './real-windows.js';

/** The groups of processes that sleep now. */
let sleeping = [];
let told = '';
let set = '';
const listeners = [];

export const onRest = (listener) => listeners.push(listener);
export const sleepingGroups = () => sleeping;

/** Whether an app of the dock sleeps. */
export function isResting(id) {
  if (!sleeping.length) return false;
  const open = allRealWindows().map((win) => groupOf(win.program ?? win.key));
  return isAsleep(id, sleeping, open);
}

function change(groups) {
  sleeping = groups;
  renderDock();
  listeners.forEach((listener) => listener());
}

/** Called when the pointer or a key comes near an app. It is awake before the click. */
export function wakeApp(id) {
  for (const group of groupsOf(id))
    if (sleeping.includes(group)) call('rest.wake', group).catch(() => {});
}

/** What sleeps, how long, and what that has saved. */
export async function restState() {
  if (system) return call('rest.state');
  const level = levelOf(prefs.appRest);
  const nothing = { sleeping: [], awake: [], memory: 0, seconds: 0 };
  return { ...sampleRest, ...(level === 'off' ? nothing : {}), level };
}

/** Only changes are sent, so the computer has nothing to do while nothing happens. */
function tell() {
  const all = allRealWindows();
  const front = frontApp() && all.findLast((win) => canBeSeen(win))?.id;
  const list = tellWindows(all, canBeSeen, front);
  const text = JSON.stringify(list);
  if (text === told) return;
  told = text;
  call('rest.windows', list).catch(() => (told = ''));
}

/** An app took all the memory, and the computer closed it. */
function tellFull(group) {
  const { id, title, text } = fullNews(group);
  notify(id ?? 'activity', title, text, {
    actions: id ? [['again', 'Open Again']] : [],
    act: (what) => runAction('dock:open', what === 'again' ? id : 'activity'),
  });
}

/** Memory runs out. There is still time to save something and to quit an app. */
function tellTight({ app, memory }) {
  const { id, title, text } = tightNews(app, memory);
  const canQuit = id && isOpen(id);
  notify('activity', title, text, {
    actions: [...(canQuit ? [['quit', `Quit ${appName(id)}`]] : []), ['look', 'Open Activity']],
    act: (what) => (what === 'quit' ? quitApp(id) : runAction('dock:open', 'activity')),
  });
}

function choose() {
  const wish = {
    level: levelOf(prefs.appRest),
    // A service of Messages that stays awake is one program with the browser.
    never: [...new Set([...prefs.appRestNever, ...awakeServices()].flatMap(groupsOf))],
  };
  const text = JSON.stringify(wish);
  if (text === set) return;
  set = text;
  call('rest.set', wish).catch(() => (set = ''));
}

export function initRest() {
  if (!system) {
    const show = () =>
      change(levelOf(prefs.appRest) === 'off' ? [] : sampleRest.sleeping.map(({ app }) => app));
    onPrefChange((key) => key === 'appRest' && show());
    return show();
  }
  onSystem('rest', ({ sleeping }) => change(sleeping));
  onSystem('full', tellFull);
  onSystem('tight', tellTight);
  onRealWindows(tell);
  onPrefChange(choose);
  choose();
  tell();
  call('rest.state')
    .then(({ sleeping }) => sleeping.length && change(sleeping.map(({ app }) => app)))
    .catch(() => {});
  document.addEventListener('pointerover', ({ target }) => {
    if (!sleeping.length) return;
    const icon = target.closest?.('#dock [data-action="dock:open"]');
    if (icon) return wakeApp(icon.dataset.value);
    const card = target.closest?.('[data-real]');
    const win = card && allRealWindows().find(({ id }) => id === Number(card.dataset.real));
    if (win) wakeApp(win.program ?? win.key);
  });
  // The keys reach the dock too.
  $('#dock').addEventListener('focusin', ({ target }) => {
    if (target.dataset.action === 'dock:open') wakeApp(target.dataset.value);
  });
}
