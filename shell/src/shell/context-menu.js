import { $ } from '../core/dom.js';
import { isTurned, turnNow } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { system } from '../core/system.js';
import { isAlone } from './alone.js';
import { closePopovers, togglePopover } from './overlays.js';

const providers = [];
const depthOf = (element) => (element ? 1 + depthOf(element.parentElement) : 0);

/** Adds a menu for elements that match `selector`. `items` returns markup, or null for none. */
export const addContextMenu = (selector, items) => providers.push({ selector, items });

export function showContextMenu(x, y, html) {
  closePopovers();
  togglePopover('#context-menu');
  const menu = $('#context-menu');
  menu.innerHTML = html;
  turnNow();
  const right = isTurned() ? x - menu.offsetWidth > 6 : x + menu.offsetWidth > innerWidth - 6;
  const below = y + menu.offsetHeight > innerHeight - 6;
  menu.style.left = `${right ? Math.max(6, x - menu.offsetWidth) : x}px`;
  // Below the menu bar, also when it was the bar that was pressed.
  menu.style.top = `${Math.max(30, below ? y - menu.offsetHeight : y)}px`;
}

export function initContextMenus() {
  // On the computer the compositor does this, for every app.
  if (!system)
    document.addEventListener(
      'click',
      (event) => {
        if (!event.ctrlKey || !prefs.controlMenu) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const { clientX, clientY } = event;
        const press = { clientX, clientY, bubbles: true, cancelable: true };
        event.target.dispatchEvent(new MouseEvent('contextmenu', press));
      },
      true,
    );
  document.addEventListener('contextmenu', (event) => {
    if (
      event.defaultPrevented ||
      event.target.closest('input, textarea, [contenteditable], #banners')
    )
      return;
    event.preventDefault();
    if (isAlone()) return;
    // A finger that rests is a press like any other, if somebody wants it so.
    if (event.pointerType === 'touch' && !prefs.touchMenu) return;
    // The innermost element counts: a file on the desktop comes before the desktop.
    const found = providers
      .map(({ selector, items }) => ({ element: event.target.closest(selector), items }))
      .filter(({ element }) => element)
      .sort((a, b) => depthOf(b.element) - depthOf(a.element));
    for (const { element, items } of found) {
      const html = items(element);
      if (html) return showContextMenu(event.clientX, event.clientY, html);
    }
    closePopovers();
  });
}
