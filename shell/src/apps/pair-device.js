/** The codes of a Bluetooth device that is connected for the first time, such as a keyboard. */
import { symbol } from '../art/icons.js';
import { $, esc, on } from '../core/dom.js';
import { call, onSystem } from '../core/system.js';
import { closeLayer, isFillingIn, openLayer } from '../shell/overlays.js';

let address = '';
let dialog = null;

const reply = (words) => {
  dialog = null;
  call('bluetooth.answer', address, words).catch(() => {});
};

/** Every digit has a place of its own. Those that were typed on the device are darker. */
const digits = (code, typed = code.length) =>
  `<p class="pair-code" dir="ltr" role="img" aria-label="${esc([...code].join(' '))}">${[...code]
    .map((digit, at) => `<b ${at < typed ? 'class="typed"' : ''}>${esc(digit)}</b>`)
    .join('')}</p>`;

const parts = {
  type: ({ type, typed }) => [
    'Type this code on the keyboard that you are connecting, and then press Enter.',
    digits(type, typed),
    '',
  ],
  same: ({ same }) => ['Does the device show the same code?', digits(same), 'Connect'],
  allow: () => ['Only allow this if it is your device.', '', 'Connect'],
  ask: ({ ask }) => [
    'Enter the code of the device. It is in its manual, and often it is 0000 or 1234.',
    `<input name="code" aria-label="Code" autocomplete="off" spellcheck="false" required ${ask === 'number' ? 'inputmode="numeric" pattern="[0-9]{1,6}" maxlength="6"' : 'maxlength="16"'} dir="ltr">`,
    'Connect',
  ],
};

export function pairingDialog(about, name) {
  const [text, content, done] = parts[Object.keys(parts).find((part) => part in about)](about);
  return `<form class="dialog password-dialog pair-dialog glass thick" data-form="pairing" role="dialog" aria-label="Connect a device"><span class="way-icon">${symbol('bluetooth')}</span><h2 dir="auto" data-ours>Connect “${esc(name)}”?</h2><p>${text}</p>${content}<div><button type="button" ${on('layer:close')}>Cancel</button>${done ? `<button class="primary">${done}</button>` : ''}</div></form>`;
}

/** Whoever closes the dialog in any way does not want to connect the device. */
const watcher = globalThis.MutationObserver
  ? new MutationObserver(() => dialog && !dialog.isConnected && reply(null))
  : null;

function show(about, nameOf) {
  if (about.end) {
    if (dialog?.isConnected) {
      dialog = null;
      closeLayer();
    }
    return;
  }
  ({ address } = about);
  // Each key that is pressed on the keyboard tells the same code again.
  if ('type' in about && dialog?.isConnected && $('.pair-code', dialog)) {
    $('.pair-code', dialog).outerHTML = digits(about.type, about.typed);
    return;
  }
  // A device can ask by itself, while somebody writes in another dialog.
  const above = !dialog?.isConnected && isFillingIn();
  dialog = null;
  openLayer(pairingDialog(about, nameOf(address)), { dim: true, above });
  dialog = $('#layer .pair-dialog');
  ($('input', dialog) ?? $('.primary', dialog))?.focus();
}

function submit(form) {
  // One that was already closed says nothing more.
  if (form !== dialog) return;
  const words = $('input', form)?.value.trim() ?? '';
  if ($('input', form) && !words) return;
  reply(words);
  closeLayer();
}

/** `nameOf` gives the name of a device by its address. */
export function initPairing(nameOf) {
  onSystem('pairing', (about) => show(about, nameOf));
  watcher?.observe($('#layer'), { childList: true });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'pairing') submit(target);
  });
}
