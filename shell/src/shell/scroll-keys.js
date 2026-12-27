/**
 * Page Up, Page Down, Home and End in the window in front. The engine only scrolls what was clicked
 * last, so nothing would move in a window that has just opened, or after a click on its title.
 */
import { $$ } from '../core/dom.js';
import { layerIsOpen } from './overlays.js';
import { getActive, windows } from './windows.js';

const canScroll = ({ scrollHeight, clientHeight }) =>
  clientHeight > 0 && scrollHeight > clientHeight;

/** Where a key leads to. The next page still shows a little of this one. */
export function placeFor(key, { scrollTop, scrollHeight, clientHeight }) {
  if (key === 'Home') return 0;
  const end = scrollHeight - clientHeight;
  if (key === 'End') return end;
  const page = Math.max(clientHeight * 0.875, 1);
  if (key === 'PageDown') return Math.min(scrollTop + page, end);
  if (key === 'PageUp') return Math.max(scrollTop - page, 0);
  return null;
}

/** The largest place that scrolls in a window: a list can have a narrow one beside it. */
export const largest = (areas) =>
  areas
    .filter(canScroll)
    .sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0];

export function initScrollKeys() {
  let pressed = null;
  addEventListener('pointerdown', ({ target }) => (pressed = target), true);
  // After everybody else who may want the key.
  addEventListener('keydown', (event) => {
    const { key, target } = event;
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
      return;
    if (target !== document.body || layerIsOpen()) return;
    if (document.body.classList.contains('overview')) return;
    const element = windows.get(getActive())?.element;
    if (!element) return;
    const areas = $$('[data-scroll]', element);
    // The engine does it here, and knows better what is meant.
    if (pressed?.isConnected && areas.some((one) => one.contains(pressed) && canScroll(one)))
      return;
    const area = largest(areas);
    const top = area && placeFor(key, area);
    if (top == null) return;
    event.preventDefault();
    const isCalm = document.body.classList.contains('reduce-motion');
    area.scrollTo({ top, behavior: isCalm ? 'auto' : 'smooth' });
  });
}
