/**
 * Office is one app with one window: its page turns into a document, and a document back into the
 * page. The documents belong to four programs with windows of their own, so really one window
 * takes the place of another. The new one is there before the old one goes, and nothing blinks.
 */
import { registerActions } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { appName } from '../data/apps.js';
import { documentName, office, officeApps, onBeforeDocument } from '../data/office.js';
import { item, line } from './menu.js';
import {
  allWindows,
  closeAll,
  frontApp,
  frontWhenDrawn,
  isOpen,
  onRealArrival,
  onRealWindows,
  realWindows,
  showRealWindow,
} from './real-windows.js';
import {
  boxOf,
  closeApp,
  dropWindow,
  firstBox,
  isOut,
  moveWindow,
  openInPlace,
  stepped,
  windows,
} from './windows.js';

const APP = 'office';
/** A program that is not there by then does not come any more. */
const PATIENCE = 20_000;
/** Then the first pictures of the document are drawn, and the compositor can read its rules. */
const CALM = 2000;

/** The frame that the compositor draws around a document. See system/src/office_place.rs. */
const BORDER = 1;
const TITLE_BAR = 32;
/** So long the pointer needs at most to come from a document to the page. */
const HANDOVER = 1000;

/** Where the page was when a document took its place: { x, y, width, height }, or null. */
let lastBox = null;
let forgetting;
/** True while a document is on its way that takes the place of the page. */
let expected = false;

/** The compositor puts every new document at this place, so it may not stay there for long. */
function forgetPlace(after) {
  clearTimeout(forgetting);
  forgetting = setTimeout(() => {
    expected = false;
    call('office.place').catch(() => {});
  }, after);
}

/** A document that opens now gets the place of the page. Without a page it comes near the last. */
async function givePlace() {
  const page = windows.get(APP);
  const isThere = Boolean(page) && !isOut(page);
  if (isThere) lastBox = boxOf(page) ?? lastBox;
  const { x, y, width, height } = stepped(
    lastBox ?? firstBox(APP),
    isThere ? 0 : openDocuments().length,
  );
  const screen = isThere && !boxOf(page) ? [innerWidth, innerHeight] : [];
  forgetPlace(PATIENCE);
  expected = isThere;
  await call('office.place', x, y, width, height, ...screen).catch(() => {});
}

function takePlace({ key }) {
  if (key !== APP) return;
  expected = false;
  forgetPlace(CALM);
  dropWindow(APP);
}

/**
 * The page comes where the document in front is, and that one waits in the dock. A program that
 * has its own button for it says how large it is and where in it the pointer was.
 */
async function goHome(size) {
  const document = realWindows().findLast(({ key }) => key === APP);
  const [width, height, left, top] = Array.isArray(size) ? size : [];
  const box = { ...(lastBox ?? firstBox(APP)) };
  if (width)
    Object.assign(box, { width: width + 2 * BORDER, height: height + TITLE_BAR + 2 * BORDER });
  const isPlaced = left && document && !document.own;
  const stop = isPlaced ? followPointer(left + BORDER, top + TITLE_BAR + BORDER) : () => {};
  await frontWhenDrawn(() => openInPlace(APP, document?.own ? 'full' : box));
  if (document) await call('windows.act', document.id, 'minimize').catch(() => {});
  setTimeout(stop, HANDOVER);
}

/** Nobody can say where a document is, but the pointer is still at the same place of it. */
function followPointer(left, top) {
  const listening = new AbortController();
  const place = ({ clientX, clientY }) => {
    listening.abort();
    const win = windows.get(APP);
    const x = clientX - left;
    const y = Math.max(0, clientY - top);
    // A little is only the hand, which does not hold still.
    if (!win || win.full || Math.hypot(win.x - x, win.y - y) < 40) return;
    moveWindow(APP, x, y);
  };
  addEventListener('pointermove', place, { capture: true, signal: listening.signal });
  return () => listening.abort();
}

/** Every open document, the last used first: { id, program, name, minimized }. */
export const openDocuments = () =>
  allWindows()
    .filter(({ key }) => key === APP)
    .map((win) => ({ ...win, name: documentName(win.title, appName(win.program)) }))
    .toReversed();

/** Quits Office, with its page and all documents. The programs ask before something is lost. */
export function quitApp(id) {
  if (id !== APP || !isOpen(APP)) return closeApp(id);
  closeAll(APP);
  dropWindow(APP);
}

/* ---------- Menus ---------- */

export const newDocumentRows = () =>
  Object.entries(officeApps)
    .map(([id, { make }]) =>
      item(make ? `New ${make}` : 'Open a PDF…', 'office:start', id, {
        disabled: Boolean(office.apps) && !office.apps.includes(id),
      }),
    )
    .join('');

/** What the menu of the icon in the dock has more than that of other apps. */
export function officeDockRows() {
  const open = openDocuments();
  const front = realWindows().at(-1)?.id;
  const rows = open.map(({ id, name }) =>
    item(esc(name), 'office:window', id, { checked: id === front, isOwn: true }),
  );
  return (
    (rows.length ? rows.join('') + line : '') +
    newDocumentRows() +
    line +
    (open.length ? item('Office Home', 'office:home') + line : '')
  );
}

export function initOfficeWindow() {
  registerActions({
    'office:home': goHome,
    'office:window': (id) => showRealWindow(Number(id)),
    'office:quit': () => quitApp(APP),
  });
  if (!system) return;
  onBeforeDocument(givePlace);
  onRealArrival(takePlace);
  // A program that is open already can show the document in a window that it has.
  onRealWindows(() => {
    if (expected && frontApp() === APP) takePlace({ key: APP });
  });
}
