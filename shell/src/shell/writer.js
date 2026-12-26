/**
 * Puts words into what the user works in: a text field of the shell, or the window of a real app.
 * A panel takes the keyboard away, so it notes the place first and writes when it has closed.
 */
import { call, system } from '../core/system.js';
import { textOf } from '../data/clipboard.js';
import { frontApp, realWindows } from './real-windows.js';

const EDITABLE =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="button"], [type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"])';

let place = null;

/** Notes where the words will go. Returns false when nothing takes any. */
export function notePlace() {
  const field = document.activeElement?.closest(EDITABLE);
  // A dialog comes back when the panel closes, also one that lies above an app.
  const isAsked = Boolean(field?.closest('#layer:not([data-behind]) > .dialog'));
  const window = !isAsked && frontApp() ? realWindows().at(-1)?.id : null;
  if (window) return Boolean((place = { window }));
  if (!field || (!isAsked && field.closest('#layer'))) return Boolean((place = null));
  const isText = 'selectionStart' in field;
  const selection = getSelection();
  place = {
    field,
    ...(isText
      ? { from: field.selectionStart, to: field.selectionEnd }
      : { range: selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null }),
  };
  return true;
}

export const hasPlace = () => Boolean(place?.window || place?.field?.isConnected);

function goBack() {
  const { field, from, to, range } = place;
  field.focus({ preventScroll: true });
  // Some kinds of fields, such as numbers, do not tell where the cursor is.
  if (Number.isInteger(from)) field.setSelectionRange(from, to);
  else if (range) {
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }
}

/** The app gets its keyboard back a moment after the panel has closed. */
const wait = () => new Promise((done) => setTimeout(done, 300));

export async function writeText(text) {
  if (!hasPlace()) return false;
  if (place.window) {
    await wait();
    await call('clipboard.write', text, place.window);
  } else {
    goBack();
    document.execCommand('insertText', false, text);
  }
  return true;
}

/** Puts a thing of the clipboard history there. Without a place it is only copied. */
export async function pasteCopy(id, plain = false) {
  const canPaste = hasPlace();
  if (!system) {
    if (canPaste) return writeText(textOf(id));
    await navigator.clipboard?.writeText(textOf(id)).catch(() => {});
    return false;
  }
  if (canPaste && place.window) await wait();
  await call('clipboard.paste', id, (canPaste && place.window) || 0, plain);
  if (canPaste && place.field) {
    goBack();
    await call('paste');
  }
  return canPaste;
}

/** Pastes the letters alone, without fonts, colours and links. */
export async function pastePlain() {
  if (!notePlace()) return false;
  if (place.window) await call('clipboard.plain', place.window);
  else {
    const text = system
      ? await call('clipboard.plain', 0)
      : await navigator.clipboard.readText().catch(() => '');
    if (text) await writeText(text);
  }
  return true;
}
