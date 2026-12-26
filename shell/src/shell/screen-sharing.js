/** Asks before an app films the screen, and shows in the menu bar that one does. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, onSystem, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { notify } from './notifications.js';
import { closeDialog, closeLayer, openLayer } from './overlays.js';

/** Long enough that a click or a key that was meant for something else does not say yes. */
const PAUSE = 700;
const isOpen = () => Boolean($('#layer .share-screen'));
/** Each question gets one answer. */
let waits = false;

function ask(displays) {
  if (!displays.length) {
    waits = false;
    return closeDialog($('#layer .share-screen'));
  }
  const one = displays.length === 1;
  const choices = displays
    .map(
      ({ name, title }) =>
        `<button class="share" ${on('sharing:answer', name)} disabled>${one ? 'Allow' : `Show “${esc(title)}”`}</button>`,
    )
    .join('');
  openLayer(
    `<div class="dialog share-screen glass thick" role="alertdialog" aria-label="An app wants to record your screen"><span class="way-icon">${symbol('desktop')}</span><h2>An app wants to record your screen</h2><p>It will see everything on ${one ? 'it' : 'the display you choose'}, including messages and passwords that you can see. Allow this only if you have just started to share the screen.</p><div class="${one ? '' : 'many'}"><button class="primary" ${on('sharing:answer', '')}>Do Not Allow</button>${choices}</div></div>`,
    { dim: true, above: true },
  );
  waits = true;
  $('.share-screen .primary').focus();
  setTimeout(
    () =>
      document
        .querySelectorAll('.share-screen .share')
        .forEach((button) => button.removeAttribute('disabled')),
    PAUSE,
  );
}

function answer(name) {
  if (!waits) return;
  waits = false;
  call('sharing.answer', name || null).catch(() => {});
}

export function initScreenSharing() {
  if (!system) return;
  onSystem('share', ask);
  onSystem('sharing', (runs) => ($('#menu-sharing').hidden = !runs));
  // Closing the question in any other way, such as with Escape, is a no.
  new MutationObserver((changes) => {
    const gone = changes.some(({ removedNodes }) =>
      [...removedNodes].some((node) => node.matches?.('.share-screen')),
    );
    if (gone && !isOpen()) answer('');
  }).observe($('#layer'), { childList: true });
  registerActions({
    'sharing:answer': (name) => {
      answer(name);
      closeLayer();
    },
    'sharing:stop': () =>
      call('sharing.stop').then(
        () => notify('settings', 'Recording stopped', 'No app can see your screen now.'),
        ({ message }) => notify('settings', 'The recording did not stop', message),
      ),
  });
}
