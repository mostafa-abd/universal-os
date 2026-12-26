import { registerActions, onBeforeAction } from '../core/actions.js';
import { $, $$ } from '../core/dom.js';
import { reducedMotion } from '../core/prefs.js';

/** Panels that close when something else is used. Only one is open at a time. */
const menus = ['#menu', '#dock-menu', '#context-menu', '#submenu'];
const popovers = [
  ...menus,
  '#monitor',
  '#control-center',
  '#notification-center',
  '#bar-panel',
  '#stack',
  '#dock-windows',
];

/** `picked` keeps a menu on screen long enough for the chosen row to blink. */
export function closePopovers({ picked = false } = {}) {
  for (const selector of popovers) {
    const panel = $(selector);
    if (panel.hidden || panel.dataset.leaving) continue;
    if (reducedMotion()) {
      panel.hidden = true;
      continue;
    }
    panel.dataset.leaving = 'true';
    const goal = { opacity: 0, transform: panel.dataset.exit ?? 'none' };
    panel
      .animate(
        picked ? [{ opacity: 1 }, { opacity: 1, offset: 0.4 }, goal] : [{ opacity: 1 }, goal],
        {
          duration: picked ? 300 : 170,
          easing: 'ease-out',
        },
      )
      .finished.catch(() => {})
      .then(() => {
        if (!panel.dataset.leaving) return;
        delete panel.dataset.leaving;
        panel.hidden = true;
      });
  }
  $$('#menu-bar [aria-expanded=true]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}

/** Opens a panel, or closes it when it is already open. Returns true when it opened. */
export function togglePopover(selector, trigger) {
  const panel = $(selector);
  const isOpen = !panel.hidden && !panel.dataset.leaving;
  closePopovers();
  if (isOpen) return false;
  delete panel.dataset.leaving;
  panel.getAnimations().forEach((animation) => animation.cancel());
  panel.hidden = false;
  trigger?.setAttribute('aria-expanded', 'true');
  return true;
}

/** A dialog that waits below what came above it: { place, isDim, field }. */
let waiting = null;

/** Puts the open dialog aside with everything that was typed in it. */
function letDialogWait(layer) {
  if (layer.hidden || waiting || !$('#layer > .dialog')) return;
  const place = document.createElement('div');
  waiting = { place, isDim: layer.classList.contains('dim'), field: document.activeElement };
  place.className = 'waiting-dialog';
  place.append(...layer.childNodes);
  place.hidden = true;
}

/**
 * Shows something in front of everything. With `above`, a dialog that is open already comes back
 * after it: that is for what a key opens anywhere, and for what opens by itself.
 */
export function openLayer(html, { dim = false, above = false } = {}) {
  const layer = $('#layer');
  if (above) letDialogWait(layer);
  layer.innerHTML = html;
  // Whoever asked something there still finds it on the page.
  if (waiting) layer.append(waiting.place);
  layer.classList.toggle('dim', dim);
  layer.removeAttribute('data-behind');
  layer.hidden = false;
  // The keyboard works in what opened, not in what lies behind it.
  const dialog = layer.querySelector('.dialog');
  if (!dialog) return;
  dialog.tabIndex = -1;
  dialog.focus({ preventScroll: true });
}

/** The dialog that waited below is the open one again. */
function bringBack(layer) {
  const { place, isDim, field } = waiting;
  waiting = null;
  layer.classList.toggle('dim', isDim);
  layer.replaceChildren(...place.childNodes);
  (layer.contains(field) ? field : $('#layer > .dialog')).focus({ preventScroll: true });
}

/** The layer stops being open at once. What it showed fades out behind the next action. */
export function closeLayer() {
  const layer = $('#layer');
  if (layer.hidden) return;
  if (!reducedMotion() && layer.firstElementChild) {
    const old = layer.cloneNode(true);
    old.id = '';
    old.inert = true;
    old.classList.add('layer-leaving');
    old.querySelector('.waiting-dialog')?.remove();
    old.querySelectorAll('[id]:not(svg *)').forEach((node) => node.removeAttribute('data-action'));
    layer.after(old);
    old
      .animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-out' })
      .finished.catch(() => {})
      .then(() => old.remove());
  }
  if (waiting) return bringBack(layer);
  layer.hidden = true;
  layer.innerHTML = '';
}

/** Also a dialog that waits below, for the lock and the end of the day. */
export function closeLayers() {
  closeLayer();
  closeLayer();
}

/**
 * For a dialog that opens a window and stays open for what comes after it. Other new windows wait
 * behind a dialog, but this one comes in front of it. See real-windows.js.
 */
export const letWindowInFront = () => $('#layer').setAttribute('data-behind', '');

/** Whether somebody fills in a dialog, which nothing that comes by itself may take away. */
export const isFillingIn = () => Boolean($('#layer > form'));

export const layerIsOpen = () => !$('#layer').hidden;
/** Whether a menu or a dialog is on top, which is what Escape closes first. */
export const somethingIsOnTop = () =>
  layerIsOpen() || popovers.some((selector) => !$(selector).hidden && !$(selector).dataset.leaving);

/** Enter answers a question with the blue button, unless another button or a field has the focus. */
export function answerWithEnter(event) {
  if (event.key !== 'Enter' || event.repeat || !event.target.matches?.('.dialog')) return;
  event.preventDefault();
  event.target.querySelector('.primary')?.click();
}

export function initOverlays() {
  onBeforeAction((event, element) => {
    if (element?.closest(menus.join())) {
      element.classList.add('picked');
      closePopovers({ picked: true });
    } else if (
      element?.matches('#bar-panel [data-closes], #bar-panel [data-closes] *') ||
      !event.target.closest('.popover:not(#stack), #menu-bar, .banner')
    )
      closePopovers();
    if (event.target.id === 'layer' || event.target.dataset.backdrop === 'true') closeLayer();
  });
  registerActions({ 'layer:close': closeLayer });
  document.addEventListener('keydown', answerWithEnter);
}
