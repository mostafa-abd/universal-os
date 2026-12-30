/**
 * Dragging between the shell and the windows of real apps.
 *
 * Inside the shell, files follow the pointer by themselves (see apps/file-drag.js). Other apps only
 * take part in a drag of the system, which the browser begins, and only with a new press. So when
 * files leave the shell, the bridge lets go of the button and takes hold again at once. That press
 * lands on #drag-out, and from there the browser carries the files on, in every way that apps ask
 * for. What comes back over the shell, or from an app, arrives as an ordinary drag of a page.
 */
import { $ } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { allRealWindows, appsAreSeen, isOpen, reachApps, shellIsInFront } from './real-windows.js';
import { runAction } from '../core/actions.js';
import { showWindow, windowsOf } from './windows.js';

/** So long the pointer rests on an icon of the dock before its window comes to the front. */
const REST = 700;
/** The browser has answered long before that, or it never will. */
const LATE = 700;
/** An app that got files shows them first. Then the window they came from is in front again. */
const TAKEN = 500;
/** Both halves of our own press arrive together. Letting go by hand comes earlier than the press. */
const APART = 12;
/** What a drag from an app can have that something can be made of. */
const KINDS = ['Files', 'text/plain', 'text/uri-list'];

/** The files of the shell that are under way: { over, drop, stop, state }. */
let trip = null;
/** Something of a page itself is dragged, such as chosen words in a text. */
let isOurs = false;
let foreign = { over: () => false, drop() {}, leave() {} };

const isShell = (node) =>
  node?.closest('#windows > .window, #dock-zone, #dock, #menu-bar, #layer, #desktop-icons button');

/** The icon of an app in the dock whose window is open, but not in front. */
const dockApp = (node) => {
  const id = node?.closest('#dock [data-action="dock:open"]')?.dataset.value;
  return id && (isOpen(id) || windowsOf(id).length) ? id : null;
};
const show = (id) => {
  const [own] = windowsOf(id);
  if (own) showWindow(own);
  else runAction('dock:open', id);
};

/** An app comes to the front when files rest on its icon. `go(id)` brings it there. */
function dockSpring(go) {
  let timer = 0;
  let last = null;
  const leave = () => {
    clearTimeout(timer);
    last = null;
  };
  return {
    leave,
    over({ clientX, clientY }) {
      const id = dockApp(document.elementFromPoint(clientX, clientY));
      if (id === last) return;
      leave();
      last = id;
      if (id) timer = setTimeout(() => go(id), REST);
    },
  };
}

/* ---------- Out of the shell ---------- */

/** Gets files ready for other apps. `paths` can be dragged out as soon as it is done. */
export function makeWayOut(paths, leave) {
  let isReady = false;
  let isOver = false;
  if (system && allRealWindows().length)
    call('drag.ready', paths).then(
      () => (isReady = true),
      () => {},
    );
  const go = (app) => {
    if (!isReady || isOver || !shellIsInFront()) return;
    isOver = true;
    leave(app);
  };
  const spring = dockSpring((id) => (isOpen(id) ? go(id) : show(id)));
  return {
    /** Hears where the pointer is. The files leave where only windows of apps or the desktop are. */
    look(event) {
      const { clientX: x, clientY: y } = event;
      if (isOver) return;
      spring.over(event);
      const isInside = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
      const isEdge = x < 2 || x > innerWidth - 3;
      if (!isReady || !isInside || !(isEdge || appsAreSeen())) return;
      if (isEdge || !isShell(document.elementFromPoint(x, y))) go('');
    },
    end() {
      isOver = true;
      spring.leave();
    },
  };
}

/**
 * The browser takes over what `ghost` shows. `over(event)` and `drop(event)` hear of the files
 * when they are above the shell again, and `stop()` comes at the end in any case. `app` comes to
 * the front.
 */
export async function carryOut({ ghost, over, drop, stop, x, app }) {
  const catcher = $('#drag-out');
  const mine = { over, drop, stop, ghost, app, state: 'waiting', released: 0 };
  mine.spring = dockSpring(show);
  trip = mine;
  catcher.classList.remove('gone');
  catcher.hidden = false;
  setTimeout(() => mine.state === 'waiting' && finish(mine), LATE);
  await call('drag.again', x < innerWidth / 2).catch(() => finish(mine));
}

function finish(mine) {
  if (trip !== mine) return;
  // A press that nobody ends would hold on to everything.
  if (mine.state === 'waiting') call('drag.let').catch(() => {});
  trip = null;
  mine.spring.leave();
  if (mine.back) setTimeout(mine.back, TAKEN);
  $('#drag-out').hidden = true;
  $('#drag-files').value = '';
  mine.stop();
}

function begin(event) {
  const mine = trip;
  if (mine?.state !== 'waiting') return event.preventDefault();
  const { dataTransfer } = event;
  const { files } = $('#drag-files');
  if (!files.length) return (event.preventDefault(), finish(mine));
  // Other apps get a copy. None of them takes a file away from its folder.
  dataTransfer.effectAllowed = 'copy';
  for (const file of files) dataTransfer.items.add(file);
  dataTransfer.setDragImage(mine.ghost, 32, 32);
  mine.state = 'out';
  setTimeout(() => {
    // The browser has its picture of them now, and the apps can come to the front.
    mine.ghost.hidden = true;
    $('#drag-out').classList.add('gone');
    if (mine.app) show(mine.app);
    else mine.back = reachApps();
  });
}

/* ---------- Above the shell ---------- */

const carries = ({ dataTransfer }) => KINDS.some((kind) => dataTransfer?.types.includes(kind));

function hover(event) {
  if (trip) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    trip.spring.over(event);
    return trip.over(event);
  }
  if (isOurs) return;
  const isUsed = carries(event) && foreign.over(event);
  // Something that already takes it, such as a field for text or the window for icons.
  if (event.defaultPrevented || isUsed === null) return;
  // The browser would open a file that is dropped anywhere else, in the place of the shell.
  event.preventDefault();
  event.dataTransfer.dropEffect = isUsed ? 'copy' : 'none';
}

const fromApps = dockSpring(show);

export function initOutsideDrag(hooks) {
  foreign = hooks;
  $('#drag-out').addEventListener('dragstart', begin);
  // On the window, after everything on the page that prevents a drag.
  addEventListener('dragstart', ({ target, defaultPrevented }) => {
    isOurs = !defaultPrevented && target.id !== 'drag-out';
  });
  document.addEventListener('dragend', () => {
    isOurs = false;
    if (trip) finish(trip);
  });
  document.addEventListener('dragover', (event) => {
    if (!trip && !isOurs) fromApps.over(event);
    hover(event);
  });
  document.addEventListener('dragleave', ({ relatedTarget }) => {
    if (relatedTarget || isOurs) return;
    fromApps.leave();
    if (trip) trip.spring.leave();
    else foreign.leave();
  });
  document.addEventListener('drop', (event) => {
    fromApps.leave();
    if (trip) {
      event.preventDefault();
      return trip.drop(event);
    }
    if (isOurs || event.defaultPrevented) return;
    const isUsed = carries(event) && foreign.drop(event);
    if (isUsed !== null) event.preventDefault();
  });
  // Between letting go and the new press.
  for (const type of ['pointerup', 'mouseup', 'click'])
    addEventListener(
      type,
      (event) => {
        if (trip?.state !== 'waiting') return;
        event.stopPropagation();
        if (type === 'pointerup') trip.released = event.timeStamp;
      },
      true,
    );
  addEventListener(
    'pointerdown',
    (event) => {
      if (trip?.state !== 'waiting') return;
      event.stopPropagation();
      if (trip.released && event.timeStamp - trip.released > APART) finish(trip);
    },
    true,
  );
}
