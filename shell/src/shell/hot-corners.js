import { runAction } from '../core/actions.js';
import { isSmallScreen } from '../core/dom.js';
import { prefs } from '../core/prefs.js';
import { isAlone } from './alone.js';

/** What a screen corner can do when the pointer rests in it. */
export const cornerActions = {
  none: { name: '–' },
  overview: { name: 'Mission Control', action: 'mission-control' },
  desktop: { name: 'Desktop', action: 'desktop:show' },
  notifications: { name: 'Notification Center', action: 'notification-center' },
  apps: { name: 'Apps', action: 'launcher' },
  note: { name: 'Quick Note', action: 'notes:new' },
  lock: { name: 'Lock Screen', action: 'lock' },
  saver: { name: 'Start Screen Saver', action: 'saver:start' },
};

export const corners = {
  cornerTopLeft: 'Top left',
  cornerTopRight: 'Top right',
  cornerBottomLeft: 'Bottom left',
  cornerBottomRight: 'Bottom right',
};

export function cornerAt(x, y, width, height, size = 4) {
  const side = x < size ? 'Left' : x >= width - size ? 'Right' : '';
  const edge = y < size ? 'Top' : y >= height - size ? 'Bottom' : '';
  return side && edge ? `corner${edge}${side}` : null;
}

export function initHotCorners() {
  let last = null;
  let timer;
  document.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch' || isSmallScreen() || isAlone()) return;
    const corner = cornerAt(event.clientX, event.clientY, innerWidth, innerHeight);
    if (corner === last) return;
    last = corner;
    clearTimeout(timer);
    const action = corner && cornerActions[prefs[corner]]?.action;
    // A short rest, so that passing by a corner does nothing. Dragging never triggers it.
    if (action && !event.buttons) timer = setTimeout(runAction, 120, action, '');
  });
}
