import { registerActions, onBeforeAction } from '../core/actions.js';
import { $, $$ } from '../core/dom.js';
import { beforeLoss, reducedMotion } from '../core/prefs.js';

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

/** Dialogs that wait below what came above them, the last one on top: { place, isDim, field }. */
const waiting = [];
/** Forms that were sent, or in which a button was pressed. What opens next belongs to them. */
const answered = new WeakSet();
/** Forms in which somebody typed something. */
const written = new WeakSet();

/** So long after a press what opens still belongs to it. A form that was sent has more time. */
const ANSWER_TIME = 3000;

const placeOf = (dialog) => waiting.findIndex(({ place }) => place.contains(dialog));
const kindOf = (dialog) => `${dialog?.className} ${dialog?.getAttribute('aria-label')}`;

/** Puts the open dialog aside with everything that was typed in it. */
function letDialogWait(layer) {
  if (layer.hidden || !$('#layer > .dialog')) return;
  const place = document.createElement('div');
  const field = document.activeElement;
  place.className = 'waiting-dialog';
  place.append(
    ...[...layer.childNodes].filter((node) => !waiting.some((one) => one.place === node)),
  );
  place.hidden = true;
  waiting.push({ place, isDim: layer.classList.contains('dim'), field });
}

/** Whoever asked something in a dialog that waits still finds it on the page. */
const showWaiting = (layer) => waiting.forEach(({ place }) => layer.append(place));

/** The next step of a dialog takes its place, also while it waits below something else. */
function putInstead(layer, html, isDim, at) {
  const place = document.createElement('div');
  place.className = 'waiting-dialog';
  place.hidden = true;
  place.innerHTML = html;
  waiting[at].place.remove();
  // Whoever put it aside brings back what lies in its place now.
  Object.assign(waiting[at], { place, isDim, field: null });
  showWaiting(layer);
  return place.querySelector('.dialog');
}

/**
 * Shows something in front of everything, and returns its dialog. With `above`, a dialog that is
 * open already comes back after it: that is for what a key opens anywhere, and for what opens by
 * itself. A form that somebody fills in waits in any case, unless what opens is its answer.
 * `instead` is the dialog of which this is the next step. With `many` a second dialog of the same
 * kind does not take the place of one in which somebody wrote. That needs an app that knows of each
 * of them what it is about.
 */
export function openLayer(html, { dim = false, above = false, instead = null, many } = {}) {
  const layer = $('#layer');
  const at = instead ? placeOf(instead) : -1;
  if (at >= 0) return putInstead(layer, html, dim, at);
  if (above || (!instead && isFillingIn() && !answered.has($('#layer > form'))))
    letDialogWait(layer);
  layer.innerHTML = html;
  const dialog = $('#layer > .dialog');
  // The same question a second time, such as from a key that was pressed twice.
  const before = waiting.at(-1)?.place.querySelector('.dialog');
  const isAgain = dialog && before && kindOf(before) === kindOf(dialog);
  if (isAgain && !(many && written.has(before))) waiting.pop();
  showWaiting(layer);
  layer.classList.toggle('dim', dim);
  layer.removeAttribute('data-behind');
  layer.hidden = false;
  // The keyboard works in what opened, not in what lies behind it.
  if (!dialog) return null;
  dialog.tabIndex = -1;
  dialog.focus({ preventScroll: true });
  return dialog;
}

/** The dialog that waited below is the open one again. */
function bringBack(layer) {
  const { place, isDim, field } = waiting.pop();
  layer.classList.toggle('dim', isDim);
  layer.replaceChildren(...place.childNodes, ...waiting.map((one) => one.place));
  // Its answer was not the end of it, so it is filled in again.
  answered.delete($('#layer > form'));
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
    old.querySelectorAll('.waiting-dialog').forEach((place) => place.remove());
    old.querySelectorAll('[id]:not(svg *)').forEach((node) => node.removeAttribute('data-action'));
    layer.after(old);
    old
      .animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-out' })
      .finished.catch(() => {})
      .then(() => old.remove());
  }
  if (waiting.length) return bringBack(layer);
  layer.hidden = true;
  layer.innerHTML = '';
}

/**
 * Closes this dialog and no other one: also while it waits below something, and not at all when
 * it is gone already. For a dialog that ends by itself, or after an answer that took a while.
 */
export function closeDialog(dialog) {
  if (!dialog?.isConnected) return;
  const at = placeOf(dialog);
  if (at < 0) return closeLayer();
  const [{ place }] = waiting.splice(at, 1);
  place.remove();
}

const staying = (dialog) => written.has(dialog) && !dialog.matches('.password-dialog');

/** What was entered in a dialog, unless its app keeps it at the end and says so with `data-kept`. */
function lostInDialogs() {
  const all = [$('#layer > form'), ...waiting.map(({ place }) => place.querySelector('.dialog'))];
  return all.some((dialog) => staying(dialog) && dialog.dataset.kept === undefined)
    ? 'Something you entered is still open and not saved. It will be lost.'
    : '';
}

/**
 * What somebody wrote is still there after the lock, or when the computer slept or did not turn off,
 * but no password and no question.
 */
export function closeForLock() {
  for (const { place } of [...waiting]) {
    const dialog = place.querySelector('.dialog');
    if (!staying(dialog)) closeDialog(dialog);
  }
  for (let left = waiting.length; left >= 0 && layerIsOpen(); left--)
    if (!staying($('#layer > form'))) closeLayer();
}

/** For what opens a window: panels and questions go, but not a form that somebody fills in. */
export function closeForWindow() {
  if (!isFillingIn()) closeLayer();
}

/**
 * For what needs the whole screen for a while, such as Mission Control. Answers with a function
 * that shows the form again that somebody was filling in.
 */
export function putAside() {
  const layer = $('#layer');
  closeForWindow();
  if (!isFillingIn()) return () => {};
  letDialogWait(layer);
  showWaiting(layer);
  layer.hidden = true;
  const mine = waiting.at(-1);
  return () => {
    if (!layer.hidden || !mine || waiting.at(-1) !== mine) return;
    layer.hidden = false;
    bringBack(layer);
  };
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
    const form = element?.closest('#layer > form');
    if (form) {
      answered.add(form);
      setTimeout(() => answered.delete(form), ANSWER_TIME);
    }
    if (element?.closest(menus.join())) {
      element.classList.add('picked');
      closePopovers({ picked: true });
    } else if (
      element?.matches('#bar-panel [data-closes], #bar-panel [data-closes] *') ||
      !event.target.closest('.popover:not(#stack), #menu-bar, .banner')
    )
      closePopovers();
    // A click beside a form does not throw away what was written in it. Cancel and Escape do.
    const isBeside = event.target.id === 'layer' || event.target.dataset.backdrop === 'true';
    if (isBeside && !written.has($('#layer > form'))) closeLayer();
  });
  registerActions({ 'layer:close': closeLayer });
  beforeLoss(lostInDialogs);
  // Before the form does its work, and again as soon as somebody goes on writing in it.
  document.addEventListener('submit', ({ target }) => answered.add(target), true);
  const onInput = ({ target }) => {
    const form = target.closest?.('#layer > form');
    if (!form) return;
    answered.delete(form);
    written.add(form);
  };
  document.addEventListener('input', onInput, true);
  document.addEventListener('keydown', answerWithEnter);
}
