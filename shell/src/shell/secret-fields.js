/**
 * Fields for a password. Each has an eye that shows what was typed, says when Caps Lock is on, and is
 * written with the keyboard for English letters, because no password of the system has others.
 */
import { symbol } from '../art/icons.js';
import { registerActions } from '../core/actions.js';
import { $, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { inputNumber } from './input.js';

const FIELDS = '.secret-box > input';
/** These are no secrets, but they need English letters too. */
const ENGLISH = `${FIELDS}, [data-english]`;

/** The eyes that stay open when their page is drawn again. */
const open = new Set();
export const eyeIsOpen = (key) => open.has(key);
export const closeEyes = () => open.clear();

const words = (isShown) => (isShown ? 'Hide password' : 'Show password');

/** `input` is the markup of the field. The one with a `key` can be drawn again, see `eyeIsOpen`. */
export function withEye(input, key = '') {
  const isShown = open.has(key);
  return `<span class="secret-box">${input}<button type="button" class="secret-eye" ${on('secret:show', key)} tabindex="-1" aria-pressed="${isShown}" aria-label="${words(isShown)}" title="${words(isShown)}">${symbol(isShown ? 'eyeOff' : 'eye')}</button><small class="secret-note" role="status"></small></span>`;
}

/** For fields that are made from the attributes of their input: only a password gets an eye. */
export const eyeFor = (attributes, input) =>
  attributes.includes('type="password"') ? withEye(input) : input;

/** Shows what is in a field, or hides it again. */
export function showSecret(input, isShown) {
  const eye = $('.secret-eye', input.parentElement);
  const key = eye.dataset.value;
  if (key && isShown) open.add(key);
  else open.delete(key);
  const end = [input.selectionStart, input.selectionEnd];
  // Nothing puts its words right.
  input.spellcheck = false;
  input.type = isShown ? 'text' : 'password';
  if (document.activeElement === input) input.setSelectionRange(...end);
  eye.setAttribute('aria-pressed', isShown);
  eye.setAttribute('aria-label', words(isShown));
  eye.title = words(isShown);
  eye.innerHTML = symbol(isShown ? 'eyeOff' : 'eye');
}

const turnOver = (input) => showSecret(input, input.type === 'password');

function sayCaps(event) {
  const input = event.target;
  if (!input.matches?.(FIELDS) || !event.getModifierState) return;
  const text = event.getModifierState('CapsLock') ? 'Caps Lock is on' : '';
  const note = $('.secret-note', input.parentElement);
  if (note.dataset.says === text) return;
  note.dataset.says = text;
  note.textContent = text;
}

/* ---------- English letters ---------- */

const isWriting = () => document.hasFocus() && Boolean(document.activeElement?.matches(ENGLISH));

/** While another input source is on for a field: { before, now } */
let changed = null;
let watching = 0;
let isAsking = false;

/** Goes back as soon as nobody writes there any more, unless the person has chosen another one. */
function look() {
  if (isAsking || isWriting()) return;
  clearInterval(watching);
  watching = 0;
  const { before, now } = changed ?? {};
  changed = null;
  if (now !== undefined && inputNumber() === now) call('keyboard.switch', before).catch(() => {});
}

async function useEnglish({ target }) {
  if (!system || watching || !target.matches?.(ENGLISH)) return;
  // The field can be gone without a word, so this looks for itself.
  watching = setInterval(look, 300);
  isAsking = true;
  changed = await call('keyboard.english').catch(() => null);
  isAsking = false;
}

export function initSecretFields() {
  registerActions({
    'secret:show': (key, target) => {
      const input = $('input', target.closest('.secret-box'));
      turnOver(input);
      input.focus();
    },
  });
  // The field keeps the keyboard, and the place in it, while the eye is pressed.
  document.addEventListener('pointerdown', (event) => {
    if (event.target.closest?.('.secret-eye')) event.preventDefault();
  });
  document.addEventListener('mousedown', (event) => {
    if (event.target.closest?.('.secret-eye')) event.preventDefault();
  });
  document.addEventListener('keydown', (event) => {
    sayCaps(event);
    // As in Windows: the eye without a mouse.
    if (event.key !== 'F8' || !event.altKey || !event.target.matches?.(FIELDS)) return;
    event.preventDefault();
    turnOver(event.target);
  });
  // It cannot be copied behind its dots, and not without them either: the clipboard has a history.
  for (const kind of ['copy', 'cut'])
    document.addEventListener(
      kind,
      (event) => {
        if (!event.target.matches?.(FIELDS)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  document.addEventListener('keyup', sayCaps);
  document.addEventListener('focusin', useEnglish);
}
