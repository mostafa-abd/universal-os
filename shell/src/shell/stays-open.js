/**
 * An app that was told to quit and is still there: it asks something in its window, or it hangs. An
 * app that hangs reads the wish only when it goes on, so nothing would happen for a long time.
 */
import { runAction } from '../core/actions.js';
import { appName } from '../data/apps.js';
import { notify } from './notifications.js';
import { isOpen, onRealClosing, showRealWindow } from './real-windows.js';

/** Closing many tabs takes some seconds on a slow computer. */
const PATIENCE = 8000;
/** Apps that were told to quit, each with its timer. */
const waiting = new Map();

function tell(key, isThere) {
  waiting.delete(key);
  const id = isThere();
  if (!id) return;
  notify(
    key,
    `${appName(key)} is still open`,
    'It waits for an answer in its window, or it does not respond.',
    {
      actions: [
        ['show', 'Show'],
        ['force', 'Force Quit'],
      ],
      act: (what) => {
        if (what === 'show') showRealWindow(id);
        // It may be gone by now, and the question would be about nothing.
        else if (what === 'force' && isOpen(key)) runAction('force-quit:ask', key);
      },
    },
  );
}

export function initStaysOpen(patience = PATIENCE) {
  onRealClosing((key, isThere) => {
    clearTimeout(waiting.get(key));
    waiting.set(key, setTimeout(tell, patience, key, isThere));
  });
}
