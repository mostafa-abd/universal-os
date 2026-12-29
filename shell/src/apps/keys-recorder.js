/** Listens to the keyboard while the user presses the keys for a shortcut, a button or a key. */
import { esc, on } from '../core/dom.js';
import { exactKeysOf } from '../core/keys.js';
import { ordered, partsOf } from '../core/shortcuts.js';
import { call, system } from '../core/system.js';
import { wordOf } from '../data/keys.js';
import { chosenKeys } from '../shell/input.js';
import { renderWindow } from '../shell/windows.js';

/** Then the compositor uses its shortcuts again by itself. */
const PATIENCE = 20_000;

/** { id, wants, done, note, held, timer } while it listens. */
let now = null;
export const recordingOf = (id) => (now?.id === id ? now : null);

/** What stands on the keys of a usual keyboard. */
const WORDS = { '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift', '⌘': 'Win' };
const faceOf = (key) =>
  (chosenKeys().keyStyle === 'windows' && WORDS[key]) ||
  (/[a-z][A-Z]|^Print$/.test(key) ? wordOf(key) : key);

/** Draws ⇧⌘N as three keys. */
export const keycaps = (keys) =>
  `<span class="keycaps">${partsOf(keys)
    .map((key) => `<kbd>${esc(faceOf(key))}</kbd>`)
    .join('')}</span>`;

const draw = () => ['settings', 'automations'].forEach(renderWindow);

/** Which of ⌃⌥⇧⌘ a key is, by its place. */
function signOfHeld(code) {
  const name = code.replace(/(Left|Right)$/, '');
  const style = chosenKeys().keyStyle;
  const signs = {
    windows: { Control: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' },
    mac: { Control: '⌃', Alt: '⌘', Shift: '⇧', Meta: '⌥' },
    apple: { Control: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' },
  };
  return signs[style][name];
}

export function stopRecording() {
  if (!now) return;
  clearTimeout(now.timer);
  now = null;
  if (system) call('keyboard.listen', '').catch(() => {});
  draw();
}

/**
 * `done` gets the keys, or '' when they are turned off, and returns a reason when it does not take
 * them. `wants` is 'keys', or 'code' for a single key by its place.
 */
export async function record(id, done, wants = 'keys') {
  const isSame = now?.id === id;
  stopRecording();
  if (isSame) return;
  now = { id, wants, done, note: '', held: new Set(), most: '' };
  now.timer = setTimeout(stopRecording, PATIENCE);
  draw();
  if (system) await call('keyboard.listen', 'keys').catch(() => {});
}

function finish(keys) {
  const note = now.done(keys) ?? '';
  if (!now) return;
  if (!note) return stopRecording();
  Object.assign(now, { note, most: '' });
  draw();
}

function onKey(event) {
  if (!now) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const { type, code, repeat } = event;
  if (repeat) return;
  const sign = signOfHeld(code);
  if (type === 'keyup') {
    now.held.delete(code);
    // Only ⌥⇧, pressed and let go.
    if (now.wants === 'keys' && sign && now.most) finish(now.most);
    return;
  }
  if (now.wants === 'code')
    return code === 'Escape' && now.id !== 'pick' ? stopRecording() : finish(code);
  if (sign) {
    now.held.add(code);
    now.most = ordered([...now.held].map(signOfHeld));
    return draw();
  }
  now.most = '';
  const keys = exactKeysOf(event);
  if (keys === '⎋') return stopRecording();
  if (keys === '⌫') return finish('');
  if (keys) finish(keys);
}

/** The button that shows keys and listens for others. `label` is what stands there without keys. */
export function keysButton(id, action, value, keys, label = 'Off') {
  const recording = recordingOf(id);
  const text = recording
    ? recording.most
      ? keycaps(recording.most)
      : 'Press the keys'
    : keys
      ? keycaps(keys)
      : label;
  return `<button class="keys-button" ${on(action, value)} aria-pressed="${Boolean(recording)}">${text}</button>`;
}

/** What helps while it listens, or the reason why keys were not taken. */
export function recorderNote(id, canTurnOff = true) {
  const recording = recordingOf(id);
  if (!recording) return '';
  if (recording.note) return `<span role="alert">${esc(recording.note)}</span>`;
  return canTurnOff ? 'Esc cancels. ⌫ removes it.' : 'Esc cancels.';
}

export function initRecorder() {
  addEventListener('keydown', onKey, true);
  addEventListener('keyup', onKey, true);
  addEventListener('blur', stopRecording);
  document.addEventListener(
    'pointerdown',
    ({ target }) => now && !target.closest('.keys-button, .keys-pick') && stopRecording(),
    true,
  );
}
