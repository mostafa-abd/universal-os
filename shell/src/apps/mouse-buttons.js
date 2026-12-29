/** Mouse & Touchpad › Buttons: what each extra button of the mouse does. */
import { registerActions } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { exactKeysOf } from '../core/keys.js';
import { split, whyNot } from '../core/shortcuts.js';
import { call, onSystem, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { actionGroups, actionName, inOrder, mouseButtonName } from '../data/input-actions.js';
import { inputFacts, loadInput } from '../shell/input.js';
import { notify } from '../shell/notifications.js';
import { renderWindow } from '../shell/windows.js';
import { keycaps, keysButton, record, recorderNote, recordingOf } from './keys-recorder.js';
import { button, group, heading, row } from './settings-rows.js';
import { appChoices } from './shortcuts-pane.js';

const draw = () => renderWindow('settings');
const PATIENCE = 20_000;

/* ---------- Choosing an action ---------- */

const option = (id, name, now) =>
  `<option value="${esc(id)}" ${id === now ? 'selected' : ''}>${esc(name)}</option>`;

/** The kind of an action in the menu: "app:files" is "app", and "copy" is itself. */
export const kindOf = (act) => act.match(/^(app|press):/)?.[1] ?? act;

/**
 * A menu of everything that a button or a key can do. `attribute` says what it is for, `first`
 * holds the choices of its own as [[id, name]], and so does `keys`.
 */
export const actionMenu = (attribute, name, first, now, keys = []) =>
  `<label class="select"><select ${attribute} aria-label="${esc(name)}">${first.map(([id, label]) => option(id, label, now)).join('')}${[
    ...(keys.length ? [{ name: 'Another key', list: keys }] : []),
    ...actionGroups,
  ]
    .map(
      (part) =>
        `<optgroup label="${part.name}">${part.list.map(([id, label]) => option(id, label, now)).join('')}</optgroup>`,
    )
    .join(
      '',
    )}<optgroup label="Other">${option('app', 'Open an app', now)}${option('press', 'Press keys', now)}</optgroup></select>${symbol('select', 2.2)}</label>`;

export const appMenu = (attribute, now) =>
  `<label class="select"><select ${attribute} aria-label="App">${appChoices()
    .map(([id, name]) => option(id, name, now))
    .join('')}</select>${symbol('select', 2.2)}</label>`;

/** A reason why keys cannot be pressed for the user, or ''. */
export const problemWithKeys = (keys) =>
  split(keys).key ? '' : 'Press one more key, such as a letter.';

/* ---------- Buttons ---------- */

/** While it looks for a button: a timer. Then the button that was found. */
let looking = null;
let found = null;
/** Whether the last search found nothing. */
let isSilent = false;
/** Buttons whose keys were not pressed yet. */
const waiting = new Set();

/** A button that sends keys is called like them: "keys ⌃⌥K". */
const keysOf = (id) => id.match(/^keys (.+)$/)?.[1];

function setButton(id, act) {
  waiting.delete(id);
  if (keysOf(id)) return setPref('mouseKeys', { ...prefs.mouseKeys, [keysOf(id)]: act });
  const next = { ...prefs.mouseButtons, [id]: act };
  if (!act) delete next[id];
  setPref('mouseButtons', next);
}

/** Keys that press keys that press others would never end. The bridge leaves them out too. */
const goesRound = (id, keys) =>
  Boolean(keysOf(id)) &&
  (keys === keysOf(id) || prefs.mouseKeys[keys]?.startsWith('press:') === true);

const recorderId = (id) => `mouse ${id}`;
const recordFor = (id) =>
  record(recorderId(id), (keys) => {
    if (keys && problemWithKeys(keys)) return problemWithKeys(keys);
    if (keys && goesRound(id, keys))
      return 'A button of the mouse already sends these keys. Choose others.';
    if (keys) setButton(id, `press:${keys}`);
    else setButton(id, '');
  });

/** Shows the place for the keys at once, also when the button had other work or none. */
function askKeys(id) {
  const act = keysOf(id) ? prefs.mouseKeys[keysOf(id)] : prefs.mouseButtons[id];
  if (!act?.startsWith('press:')) waiting.add(id);
  return recordFor(id);
}

/** What most people want of a button. The menu beside it has the rest. */
const usual = ['copy', 'paste', 'undo', 'back', 'forward', 'show-desktop'];

/** Whoever has just found a button chooses its work at once. */
const askRow = (id) =>
  `<div class="mouse-ask"><span>What should this button do?</span><div>${usual
    .map((act) => button('mouse:give', `${act} ${id}`, actionName(act)))
    .join('')}${button('mouse:keys', id, 'Press Keys, Such as Ctrl + C…')}</div></div>`;

/** The keys that a button presses, to see and to change. */
const pressed = (id, act) =>
  keysButton(recorderId(id), 'mouse:keys', id, act.slice(6), 'Choose Keys');

const UNFINISHED =
  'No keys were chosen yet, so nothing has changed. Click “Choose Keys”, then press them on the keyboard.';
/** What helps while the keys are chosen, or `usually`. */
const noteFor = (id, usually = '') =>
  waiting.has(id) && !recordingOf(recorderId(id))
    ? UNFINISHED
    : recorderNote(recorderId(id)) || usually;

function keysRow(id) {
  const keys = keysOf(id);
  const act = waiting.has(id) ? 'press:' : (prefs.mouseKeys[keys] ?? '');
  const kind = kindOf(act);
  const problem = whyNot(keys, { above: true });
  const more =
    kind === 'app'
      ? appMenu(`data-mouse-app="${esc(id)}"`, act.slice(4))
      : kind === 'press'
        ? pressed(id, act)
        : '';
  const menu = `${more}${actionMenu(`data-mouse-button="${esc(id)}"`, `Button that sends ${keys}`, [['', 'Standard']], kind)}`;
  return `<div class="mouse-button" ${found === id ? 'data-found' : ''}>${row(
    `<span class="sends">Button that sends keys ${keycaps(keys)}</span>`,
    `<span class="shortcut-keys">${problem ? button('settings:open', 'keys', 'Open Keys') : menu}${button('mouse:forget', id, 'Remove')}</span>`,
    problem
      ? 'This button types like a keyboard. Under Keys you can give this key another meaning, which then applies to the keyboard too.'
      : noteFor(id, 'The same keys on the keyboard do this too'),
  )}${found === id && !act && !problem ? askRow(id) : ''}</div>`;
}

function buttonRow(id) {
  const act = waiting.has(id) ? 'press:' : (prefs.mouseButtons[id] ?? '');
  const kind = kindOf(act);
  const more =
    kind === 'app'
      ? appMenu(`data-mouse-app="${id}"`, act.slice(4))
      : kind === 'press'
        ? pressed(id, act)
        : '';
  const name = mouseButtonName(id);
  const menu = actionMenu(`data-mouse-button="${id}"`, name, [['', 'Standard']], kind);
  return `<div class="mouse-button" ${found === id ? 'data-found' : ''}>${row(
    name,
    `<span class="shortcut-keys">${more}${menu}</span>`,
    noteFor(id),
  )}${found === id && !act ? askRow(id) : ''}</div>`;
}

const HOW =
  'Any button except the left and the right one. Some wheels can also be pushed to the side.';
/** What helps when a button was pressed and the computer did not hear of it. */
const SILENT =
  'No button arrived. Some buttons only work inside the mouse, such as the one for the speed of the pointer. In a virtual computer, often only the left button, the right button and the wheel arrive.';

export function mouseButtonsPart() {
  const list = inOrder([
    ...inputFacts().buttons,
    ...Object.keys(prefs.mouseButtons),
    ...prefs.foundButtons,
    ...waiting,
  ]);
  const sending = Object.keys(prefs.mouseKeys).map((keys) => `keys ${keys}`);
  const isChanged =
    Object.keys(prefs.mouseButtons).length + prefs.foundButtons.length + sending.length > 0;
  return (
    heading('Buttons') +
    group(
      ...list.map(buttonRow),
      ...sending.map(keysRow),
      row(
        looking ? 'Press a button on your mouse…' : 'Another button',
        `<span class="setting-buttons">${isChanged ? button('mouse:restore', '', 'Restore Defaults') : ''}${button('mouse:find', '', looking ? 'Cancel' : 'Add a Button')}</span>`,
        looking
          ? HOW
          : isSilent
            ? SILENT
            : 'Click “Add a Button”, press the button on the mouse, and choose what it does. Repeat this for each button.',
      ),
    ) +
    `<p class="setting-note">The left and the right button are not changed. ${system ? 'The choice applies to every mouse and to every app.' : 'Other buttons work on Universal OS, not in a browser.'}</p>`
  );
}

function stopLooking() {
  if (!looking) return;
  clearTimeout(looking);
  looking = null;
  if (system) call('keyboard.listen', '').catch(() => {});
  draw();
}

function giveUp() {
  isSilent = true;
  stopLooking();
}

function look() {
  if (looking) return stopLooking();
  found = null;
  isSilent = false;
  looking = setTimeout(giveUp, PATIENCE);
  if (system)
    call('keyboard.listen', 'button').catch(({ message }) => {
      stopLooking();
      notify('settings', 'The mouse does not respond', message);
    });
  draw();
}

function onFound(id) {
  if (!looking || !mouseButtonName(id)) return;
  clearTimeout(looking);
  looking = null;
  found = id;
  if (!prefs.foundButtons.includes(id)) setPref('foundButtons', [...prefs.foundButtons, id]);
  showFound();
}

function showFound() {
  draw();
  document.querySelector('.mouse-button[data-found]')?.scrollIntoView({ block: 'nearest' });
}

/** Some mice send keys of a keyboard for their extra buttons. */
function onKey(event) {
  if (!looking || event.repeat) return;
  const keys = exactKeysOf(event);
  if (!keys) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (keys === '⎋') return stopLooking();
  // Ctrl alone is only the beginning.
  if (!split(keys).key) return;
  found = `keys ${keys}`;
  stopLooking();
  setPref('mouseKeys', { ...prefs.mouseKeys, [keys]: prefs.mouseKeys[keys] ?? '' });
  showFound();
}

export function openMouseButtons() {
  isSilent = false;
  return loadInput().then(draw);
}

export function initMouseButtons() {
  registerActions({
    'mouse:keys': askKeys,
    'mouse:find': look,
    'mouse:give': (value) => {
      const [act, ...id] = value.split(' ');
      setButton(id.join(' '), act);
    },
    'mouse:forget': (id) => {
      waiting.delete(id);
      const rest = Object.entries(prefs.mouseKeys).filter(([keys]) => keys !== keysOf(id));
      setPref('mouseKeys', Object.fromEntries(rest));
    },
    'mouse:restore': () => {
      waiting.clear();
      found = null;
      setPref('foundButtons', []);
      setPref('mouseButtons', {});
      setPref('mouseKeys', {});
    },
  });
  addEventListener('keydown', onKey, true);
  onSystem('button', onFound);
  // The browser only knows these by their numbers.
  if (!system)
    document.addEventListener('pointerdown', (event) => {
      const id = { 1: 'middle', 3: 'side', 4: 'extra' }[event.button];
      if (!looking || !id) return;
      event.preventDefault();
      onFound(id);
    });
  document.addEventListener('change', ({ target }) => {
    const { mouseButton, mouseApp } = target.dataset;
    if (mouseApp) return setButton(mouseApp, `app:${target.value}`);
    if (!mouseButton) return;
    if (target.value === 'app') return setButton(mouseButton, 'app:files');
    if (target.value !== 'press') return setButton(mouseButton, target.value);
    askKeys(mouseButton);
  });
}
