/**
 * What the user chose for the keyboard and the extra buttons of the mouse. On the system it goes to
 * the compositor, which then works that way in every app, and the menu bar shows the input source
 * that is on. In a browser only the shortcuts of the shell and the menu bar can be tried.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $ } from '../core/dom.js';
import { setMacStyle } from '../core/keys.js';
import { limited } from '../core/limited.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { mainKeys, systemKeys } from '../core/shortcuts.js';
import { call, onSystem, screenIsLocked, system } from '../core/system.js';
import { mouseButtons } from '../data/input-actions.js';
import { folders, refOf, refreshFolders } from '../data/folders.js';
import { commonLayouts, labelOf } from '../data/layouts.js';
import { shortcuts } from '../data/shortcuts.js';
import { isAlone } from './alone.js';
import { barItems } from './bar-items.js';
import { addContextMenu } from './context-menu.js';
import { item, line } from './menu.js';
import { notify } from './notifications.js';
import { onKeyFromSystem } from './real-windows.js';

const MOST_LAYOUTS = 4;

/* ---------- What this computer has ---------- */

/** Every layout with its name, the extra buttons of the mouse, and whether the keyboard is an Apple one. */
let facts = {
  known: Object.entries(commonLayouts),
  buttons: system ? [] : Object.keys(mouseButtons),
  apple: false,
};
export const inputFacts = () => facts;

export async function loadInput() {
  if (!system) return facts;
  const found = await call('keyboard.list').catch(() => null);
  if (found?.known.length) facts = found;
  return facts;
}

/* ---------- Input sources ---------- */

let current = null;
export const chosenLayouts = () => prefs.layouts ?? ['us'];
export const currentLayout = () =>
  chosenLayouts().includes(current) ? current : chosenLayouts()[0];
/** Its place among the chosen ones, which is how the bridge calls it. */
export const inputNumber = () => chosenLayouts().indexOf(currentLayout());
export const layoutName = (id) =>
  commonLayouts[id] ?? facts.known.find(([other]) => other === id)?.[1] ?? id;

export function setLayouts(next) {
  if (!next.length) return notify('settings', 'Keyboard', 'One input source is required.');
  if (next.length > MOST_LAYOUTS)
    return notify('settings', 'Keyboard', `Up to ${MOST_LAYOUTS} can be used at the same time.`);
  setPref('layouts', next);
}

export function toggleLayout(id) {
  const now = chosenLayouts();
  setLayouts(now.includes(id) ? now.filter((other) => other !== id) : [...now, id]);
}

/** Puts on the next input source, or the one with this id. */
function switchLayout(id) {
  const all = chosenLayouts();
  const at = id ? all.indexOf(id) : (all.indexOf(currentLayout()) + 1) % all.length;
  if (at < 0) return;
  if (system)
    return call('keyboard.switch', at).catch(({ message }) =>
      notify('settings', 'The input source was not changed', message),
    );
  current = all[at];
  drawInput();
}

/** Listeners hear when another input source is on. */
const listeners = [];
export const onLayout = (listener) => listeners.push(listener);

function drawInput() {
  const button = $('#menu-input');
  const id = currentLayout();
  button.hidden = !prefs.menuInput || chosenLayouts().length < 2;
  button.textContent = labelOf(id);
  const text = `Input source: ${layoutName(id)}`;
  button.title = text;
  button.setAttribute('aria-label', `${text}. Changes to the next one`);
  listeners.forEach((listener) => listener(id));
}

const inputMenu = () =>
  chosenLayouts()
    .map((id) => item(layoutName(id), 'input:use', id, { checked: id === currentLayout() }))
    .join('') +
  line +
  item('Input Sources…', 'settings:open', 'input-sources') +
  line +
  barItems();

/* ---------- The compositor ---------- */

/** What a button or a key does, in the words of the bridge. Opening an app is work of the shell. */
const actFor = (act, place) => (act.startsWith('app:') ? place : act);

/** Keys that a button of the mouse sends. They come first, because they were chosen for this. */
const fromMouse = () =>
  Object.entries(prefs.mouseKeys)
    .map(([on, act], at) => ({ on, do: actFor(act, `mouse-keys-${at}`) }))
    .filter((pair) => pair.do);

/** `keys` can hold a `keyStyle` and a `keyRemap` that are only tried out. */
export const requestFor = (keys = prefs) => ({
  shortcuts: [...fromMouse(), ...systemKeys().filter(({ on }) => !prefs.mouseKeys[on])],
  switch: mainKeys('input-next'),
  layouts: chosenLayouts(),
  buttons: Object.fromEntries(
    Object.entries(prefs.mouseButtons).map(([button, act]) => [
      button,
      actFor(act, `mouse-${button}`),
    ]),
  ),
  style: keys.keyStyle,
  remap: Object.fromEntries(
    Object.entries(keys.keyRemap).map(([code, to]) => [
      code,
      to.startsWith('do:') ? `do:${actFor(to.slice(3), `key-${code}`)}` : to,
    ]),
  ),
  delay: Math.round(prefs.keyDelay),
  rate: Math.round(prefs.keyRate),
  controlMenu: Boolean(prefs.controlMenu),
});

/** The bridge adds English when no other layout has its letters. */
function took(view) {
  if (!view?.layouts.length) return;
  current = view.current;
  if (view.layouts.join() !== chosenLayouts().join()) {
    prefs.layouts = view.layouts;
    setPref('layouts', view.layouts);
    notify(
      'settings',
      'English was added',
      'Shortcuts and passwords need a keyboard with English letters.',
    );
  }
  drawInput();
}

const send = limited(
  () =>
    call('keyboard.set', requestFor()).then(took, ({ message }) =>
      notify('settings', 'The keyboard was not changed', message),
    ),
  400,
);

/* ---------- Trying out keys ---------- */

/** What is tried now: { keyStyle, keyRemap }, until the user keeps it or it goes back by itself. */
let trial = null;
const trialListeners = [];
/** Listeners get the seconds that are left, or null when the trial is over. */
export const onTrial = (listener) => trialListeners.push(listener);
export const chosenKeys = () => trial ?? prefs;
const useStyle = () => setMacStyle(Boolean(system) && chosenKeys().keyStyle !== 'windows');

/** Uses other keys. Unless they are the standard ones, they go back after some seconds. */
export async function tryKeys(change) {
  const next = { keyStyle: prefs.keyStyle, keyRemap: prefs.keyRemap, ...change };
  const isStandard = next.keyStyle === 'windows' && !Object.keys(next.keyRemap).length;
  if (!system || isStandard) return keepKeys(next);
  try {
    const { left } = await call('keyboard.try', requestFor(next));
    trial = next;
    useStyle();
    trialListeners.forEach((listener) => listener(left));
  } catch ({ message }) {
    notify('settings', 'The keys were not changed', message);
  }
}

function keepKeys({ keyStyle, keyRemap }) {
  prefs.keyStyle = keyStyle;
  setPref('keyRemap', keyRemap);
}

function endTrial(kept) {
  if (!trial) return;
  const tried = trial;
  trial = null;
  if (kept) keepKeys(tried);
  useStyle();
  trialListeners.forEach((listener) => listener(null));
}

/** The news that the trial is over can come before the answer to "keep". */
let answering = false;
export async function answerTrial(keep) {
  answering = true;
  const done = await call(keep ? 'keyboard.keep' : 'keyboard.back').then(
    () => true,
    () => false,
  );
  answering = false;
  endTrial(keep && done);
}

/* ---------- Doing what keys ask for ---------- */

/** Opens a file or folder like a double click in Files. Folders are only known once they are listed. */
export async function openPath(path) {
  const [, disk, rest] = path.match(/^(?:\/disk:(\d+)\/?)?(.*)$/);
  let place = disk ? `disk-${disk}` : 'home';
  const names = rest.split('/').filter(Boolean);
  if (!names.length) return runAction('files:go', place);
  const last = names.pop();
  const find = async (name) => {
    await refreshFolders(place);
    const item = folders[place]?.items.find((one) => one.name === name);
    if (!item) throw new Error('It no longer exists.');
    return item;
  };
  for (const name of names) place = (await find(name)).target;
  const item = await find(last);
  runAction('files:open', refOf(place, item));
}

const openers = {
  automation: (id) => runAction('automations:run', id),
  app: (id) => runAction('launch', id),
  file: openPath,
  web: (page) => (system ? call('web.open', page) : window.open(page, '_blank', 'noopener')),
};

async function runOwn(id) {
  const { name, kind, target } = prefs.ownShortcuts.find((one) => one.id === id) ?? {};
  if (!kind) return;
  try {
    await openers[kind](target);
  } catch ({ message }) {
    notify('settings', name, message);
  }
}

/** Keys and buttons that open an app, and own shortcuts. The rest has a handler of its own. */
function onKey(name) {
  if (screenIsLocked() || document.body.classList.contains('locked') || isAlone()) return;
  if (name.startsWith('own-')) return runOwn(name);
  const [, kind, place] = name.match(/^(mouse|key)-(.+)$/) ?? [];
  const [, at] = place?.match(/^keys-(\d+)$/) ?? [];
  const act = at
    ? Object.values(prefs.mouseKeys)[at]
    : kind === 'mouse'
      ? prefs.mouseButtons[place]
      : prefs.keyRemap[place]?.slice(3);
  if (act?.startsWith('app:')) runAction('launch', act.slice(4));
}

const OURS =
  /^(shortcuts|ownShortcuts|layouts|mouseButtons|mouseKeys|keyDelay|keyRate|keyStyle|keyRemap|controlMenu)$/;

export function initInput() {
  registerActions({
    'input:next': () => switchLayout(),
    'input:use': switchLayout,
    'input:own': runOwn,
  });
  addContextMenu('#menu-input', inputMenu);
  onPrefChange((key) => {
    if (key === 'keyStyle' || key === 'keyRemap') useStyle();
    if (key === 'layouts' || key === 'menuInput') drawInput();
    if (system && OURS.test(key)) send();
  });
  useStyle();
  drawInput();
  if (!system) return;

  // A part of the shell that starts later can take over any of these.
  for (const { id, above, run } of shortcuts)
    if (above && run) onKeyFromSystem(id, () => runAction(...run));
  onSystem('key', onKey);
  onSystem('keyboard', (view) => {
    if (view.left == null && !answering) endTrial(false);
    current = view.current;
    drawInput();
  });
}

/** Sends everything for the first time, when it is known which keyboards were chosen while installing. */
export function startInput(installedLayouts) {
  if (installedLayouts) prefs.layouts ??= installedLayouts;
  if (chosenLayouts().some((id) => !commonLayouts[id])) loadInput().then(drawInput);
  send();
}
