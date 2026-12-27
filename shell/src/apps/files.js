import { registerActions, runAction } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { exactKeysOf, keysOf, signOf } from '../core/keys.js';
import { along } from '../core/language.js';
import { patch } from '../core/patch.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { keysFor } from '../core/shortcuts.js';
import { system } from '../core/system.js';
import { plainName } from '../data/apps.js';
import { goBack, nextRedo, nextUndo, remember } from '../data/file-undo.js';
import {
  createFolder,
  diskOf,
  emptyTrash,
  eraseItem,
  findItem,
  findByPath,
  finishBatch,
  folders,
  forgetBelow,
  giveTag,
  holderOf,
  isProtected,
  isTaken,
  isEntry,
  LAUNCHER,
  listApplications,
  makeAlias,
  newBatch,
  onFoldersChange,
  parentOf,
  pathOf,
  placeAt,
  placeOf,
  putBack,
  refOf,
  refreshFolders,
  renameItem,
  reverse,
  titleOf,
  trashItem,
} from '../data/folders.js';
import { formatBytes } from '../data/home-files.js';
import { isGivenPlace, nameTag } from '../data/given-names.js';
import { forgetHistory, forgetOpened, loadHistory, noteOpened } from '../data/file-history.js';
import { fold } from '../data/searches.js';
import { click, invert, keepOnly, nothing, only } from '../data/selection.js';
import { nameOfEntry, placeOfEntry, rememberFolder } from '../data/sidebar-places.js';
import { paperKind } from '../data/printing.js';
import { systemApps } from '../data/system-apps.js';
import { isAppHidden } from '../data/hidden.js';
import { forgetThumbs } from '../data/thumbs.js';
import { CLOSED } from '../data/vaults.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item as menuItem, line, submenu } from '../shell/menu.js';
import { dropTabs, newTab, tabStates, useTabs } from '../shell/tabs.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, layerIsOpen, openLayer } from '../shell/overlays.js';
import {
  activeApp,
  getActive,
  newWindow,
  onWindowsChange,
  openWindow,
  renderWindow,
  showWindow,
  windows,
  windowsOf,
} from '../shell/windows.js';
import { isArchive } from '../data/archives.js';
import { archiveItems, initArchiveMenu, packRow } from './archive-menu.js';
import { automationItems } from './automations.js';
import { pastItem } from './past.js';
import { aliasItems, announceFiles, followFile, initAliases, openStandIn } from './file-alias.js';
import { initArrange, viewButtons, viewItems } from './file-arrange.js';
import { dragBox } from './file-box.js';
import { diskMenu, initDisks, isImage } from './file-disks.js';
import { carry, initCopies } from './file-copy.js';
import { initFileDrag } from './file-drag.js';
import { drawBody, drawFooter, drawPath } from './file-layout.js';
import { afterDrawing, initPlaces, readRecents } from './file-places.js';
import {
  enterSearch,
  initSearch,
  searchBar,
  searchField,
  searchStatus,
  showTagPlaces,
  sweepSearches,
} from './file-search.js';
import { lookFor } from './file-looks.js';
import { initGoTo } from './file-path.js';
import { drawSidebar, initSidebar, isInSidebar } from './file-sidebar.js';
import {
  canUnfold,
  drawnPane,
  initViews,
  nearest,
  neighbour,
  orderOf,
  placesOf,
} from './file-views.js';
import { initFacts, refreshFacts } from './file-facts.js';
import { iconRow, initIcons } from './file-icons.js';
import {
  fromOthers,
  initMore,
  moreRows,
  pasteAsFile,
  shareFiles,
  terminalRow,
} from './file-more.js';
import { initFileDialog } from './file-dialog.js';
import { gatherRow, initNewFiles, newFileMenu } from './file-new.js';
import { initQuick, quickMenu } from './file-quick.js';
import { initFileRows, openRows } from './file-rows.js';
import {
  askEnd,
  askNames,
  askOther,
  explainFixed,
  initRename,
  nameApp,
  renameAll,
} from './file-rename.js';
import { initTags, tagMenu, tagRows } from './file-tags.js';
import { initStart, START, startRefs } from './file-start.js';
import { openFile, openWithMenu } from './open-with.js';
import { initOutsideFiles } from './outside-files.js';
import { enterNetwork, initServers } from './servers.js';
import { letterRow, shareMenu } from './share.js';
import { playlistMenu } from './music.js';
import { markOf, smallPicture, tagDots } from './previews.js';
import {
  closeQuickLook,
  onQuickLookMove,
  openQuickLook,
  quickLookIsOpen,
  quickLookKey,
} from './quick-look.js';
import { initSlowClick } from './slow-click.js';
import { toolGroup } from './ui.js';
import { hideFolderItem, initHiding } from './hiding.js';
import { initVaults, openAround, openFolder, placeRow, vaultItems } from './vault.js';

const APP = 'files';
/** So many items are opened at once. */
const MOST = 10;

/** What new windows and tabs begin with. A disk with the chosen folder can be gone. */
function startPlace() {
  const { filesStart: chosen } = prefs;
  return ['start', 'recents'].includes(chosen) ? chosen : (placeOfEntry(chosen) ?? START);
}

const fresh = () => ({
  current: startPlace(),
  back: [],
  forward: [],
  chosen: nothing,
  renaming: null,
  /** The desktop can show the same file as the window. Only one of them has the field for its name. */
  renamesOnDesktop: false,
  /** Folders whose content the list shows below them. */
  open: new Set(),
  /** The other pane: the same five values. `side` is 1 while the right one is in front. */
  other: null,
  side: 0,
});
/** What each window shows, by its id. `front` is the one that was used last, and `state` its own. */
const states = new Map([[APP, fresh()]]);
let front = APP;
let state = states.get(APP);
/** The windows that are there, to see which of them were closed. */
let opened = [];
let onChange = () => {};
let lastPick = { ref: null, time: 0 };
/** The keys that were held during the last click. */
let held = {};
/** The items that Paste puts into another folder: { refs, cut }. */
let clipboard = null;
/** Shown at the bottom of the window while a long change runs. */
let working = '';
/** Items that wait for the answer whether they may be deleted for good. */
let doomed = [];

/** Draws or reads another window than the one in front. */
function inWindow(id, work) {
  const before = state;
  state = states.get(id) ?? state;
  try {
    return work();
  } finally {
    state = before;
  }
}
const frontNode = () => windows.get(front)?.element;

const lead = () => state.chosen.lead;
/** What a menu or a key acts on: everything that is chosen, or an item that is not among it. */
const targets = (ref) => (state.chosen.refs.includes(ref) ? state.chosen.refs : ref ? [ref] : []);
/** The name of an item, or how many there are. */
const nameOf = (refs) =>
  refs.length > 1 ? `${refs.length} items` : (findItem(refs[0])?.name ?? 'Files');

/** The desktop shows the same files and redraws when they change. */
export const onFilesChange = (listener) => (onChange = listener);
/** Puts icons on the desktop where they were dropped. */
let placeOnDesktop = () => {};
export const setPlacing = (place) => (placeOnDesktop = place);
/** Puts an app into a folder. */
export let addApp = () => {};

/** The field for the new name. */
const nameField = () => $(`[data-ref="${state.renaming}"] .rename`);

/** What the views need to know of a pane. */
const paneOf = ({ current, chosen, open: unfolded }, more) => ({
  place: stay(current),
  look: lookFor(stay(current)),
  chosen,
  open: unfolded,
  ...more,
});
/** The look of the open folder. */
const here = () => lookFor(stay(state.current));

/** These places are made by the system, so nothing can be added to them. */
const closedPlaces = ['trash', 'applications'];
const isClosed = (place) =>
  !folders[place] ||
  folders[place].virtual ||
  closedPlaces.includes(place) ||
  Boolean(diskOf(place)?.readOnly);
/** A disk can be gone from one moment to the next, and what was shown of it with it. */
const stay = (place) => (folders[place] ? place : 'home');

/* ---------- Drawing ---------- */

/** Where somebody types in a new name, as long as the files are drawn. */
let caret = null;

/** A new file before the one that gets a name moves all by one place, and the field is a new one. */
function keepTyping() {
  const field = caret && nameField();
  if (field && field !== document.activeElement) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(...caret);
  }
  caret = null;
}

/**
 * One file. The desktop and every view of the Files app use the same button. With a `start`, that
 * and the name are one cell, and `extra` are the other ones.
 */
export function fileButton(place, item, extra = '', start = '') {
  const ref = refOf(place, item);
  const pane = drawnPane();
  const { refs } = (pane ?? state).chosen;
  const isRenaming = state.renaming === ref && !pane?.isBehind && state.renamesOnDesktop === !pane;
  // What was typed so far stays when something else draws the files again.
  const field = isRenaming ? nameField() : null;
  if (field && field === document.activeElement) caret = [field.selectionStart, field.selectionEnd];
  const name = isRenaming
    ? `<input class="rename" value="${esc(field?.value ?? titleOf(item))}" aria-label="New name" autocomplete="off" spellcheck="false">`
    : nameTag('span', item, titleOf(item), tagDots(item));
  // A field inside a button cannot take a space, so a file that is being renamed is a plain box.
  const tag = isRenaming ? 'div' : 'button';
  const first = `${start}${smallPicture(item)}${name}`;
  return `<${tag} class="file ${refs.includes(ref) ? 'selected' : ''} ${item.hidden ? 'is-hidden' : ''}" data-ref="${ref}" ${on('files:pick', ref)}>${start ? `<span class="name-cell">${first}</span>` : first}${extra}</${tag}>`;
}

function statusText() {
  if (working) return working;
  if (folders[state.current].error === CLOSED) return 'Locked';
  const { items, hidden = [], status } = folders[state.current];
  if (status) return status();
  const total =
    here().view === 'list' && state.open.size
      ? orderOf(paneOf(state)).length
      : items.length + (prefs.filesHidden ? hidden.length : 0);
  const chosen = state.chosen.refs.filter((ref) => isShown(placeOf(ref))).map(findItem);
  if (chosen.length) {
    // The size of a folder is not known without a walk through all of it.
    const isKnown = chosen.every((item) => item?.bytes !== undefined);
    const size = isKnown
      ? `, ${formatBytes(chosen.reduce((sum, { bytes }) => sum + bytes, 0))}`
      : '';
    return `${chosen.length} of ${Math.max(total, chosen.length)} selected${size}`;
  }
  if (searchStatus(state.current)) return searchStatus(state.current);
  const fixed = diskOf(state.current)?.readOnly ? ', read only' : '';
  return `${total} item${total === 1 ? '' : 's'}${fixed}`;
}

/** What the path bar names: the chosen file, and the folder that it is in. */
function endOfPath() {
  const ref = state.chosen.refs.length === 1 && lead();
  if (!ref || !isShown(placeOf(ref))) return [state.current, null];
  return [placeOf(ref), placeOf(ref) === 'trash' ? null : findItem(ref)];
}

function showStatus() {
  for (const id of windowsOf(APP))
    inWindow(id, () => {
      const { element } = windows.get(id);
      const node = $('.status', element);
      if (node) node.textContent = statusText();
      const path = $('.path-bar', element);
      if (path) patch(path, drawPath(...endOfPath()));
    });
}

/** The files of the pane in front, and of the other one, from left to right. */
function drawPanes() {
  const front = paneOf(state, { top: searchBar(state.current) });
  const chosen = state.chosen.refs.map(findItem).filter(Boolean);
  if (!state.other) return drawBody([front], 0, chosen);
  const other = paneOf(state.other, { isBehind: true });
  return drawBody(state.side ? [other, front] : [front, other], state.side, chosen);
}

/** In a folder that was opened with its password, one click locks it again. */
function lockTool() {
  const around = openAround(state.current);
  if (!around) return '';
  const label = `Lock “${esc(around.name)}” now`;
  return toolGroup([{ action: 'vault:close', value: esc(around.path), label, icon: 'unlock' }]);
}

const render = (id) => inWindow(id, () => drawWindow(id));

function drawWindow(id) {
  state.current = stay(state.current);
  if (state.other) state.other.current = stay(state.other.current);
  const { current } = state;
  const { name, items } = folders[current];
  const look = here();
  const inTrash = current === 'trash';
  const search = searchField(current, id === front);
  return {
    className: `files ${state.other || prefs.filesPreview ? 'split' : ''}`,
    title: esc(name),
    isGiven: isGivenPlace(current),
    page: state.other ? 'two' : `${current} ${look.view}`,
    leading: toolGroup([
      {
        action: 'files:back',
        label: 'Back',
        icon: 'back',
        way: 'back',
        disabled: !state.back.length,
      },
      {
        action: 'files:forward',
        label: 'Forward',
        icon: 'forward',
        way: 'forward',
        disabled: !state.forward.length,
      },
    ]),
    tools:
      (folders[current].draw ? '' : viewButtons(look)) +
      (inTrash
        ? `<button class="text-button" ${on('files:empty-ask')} ${items.length ? '' : 'disabled'}>Empty Trash</button>`
        : folders[current].virtual
          ? ''
          : toolGroup([
              {
                action: 'files:new',
                label: 'New Folder',
                icon: 'newFolder',
                disabled: isClosed(current),
              },
            ])) +
      lockTool() +
      search,
    sidebar: prefs.filesSidebar ? drawSidebar(current) : '',
    body: drawPanes(),
    footer: drawFooter({
      place: current,
      end: endOfPath(),
      text: statusText(),
      look,
    }),
    ready(element) {
      afterDrawing(element, current);
      keepTyping();
    },
  };
}

/* ---------- Moving around ---------- */

/** Reads the folder in front again, and with it the folders that the columns show. */
function refreshShown(...more) {
  const shown = [...more, ...placesOf(paneOf(state))];
  if (state.other) shown.push(...placesOf(paneOf(state.other)));
  if (state.current === START) shown.push('recents');
  for (let place = state.current; place; place = parentOf(place)) shown.push(place);
  return refreshFolders(...shown);
}

const draw = () => renderWindow(front);
const drawAll = () => windowsOf(APP).forEach(renderWindow);

/** What happens when a place opens, besides reading it. */
function entered(id) {
  enterSearch(id);
  if (id === 'network') enterNetwork();
  if (['recents', START].includes(id)) loadHistory(true).then(readRecents).then(drawAll);
  rememberFolder(id);
}

function goTo(id) {
  if (!folders[id]) return;
  const isOpen = windowsOf(APP).length > 0;
  if (isOpen) openWindow(APP);
  if (id !== state.current) {
    if (isOpen) state.back.push(state.current);
    state.forward = [];
    state.current = id;
    state.chosen = nothing;
    entered(id);
  }
  if (!isOpen) openWindow(APP);
  draw();
  refreshShown();
}

/* ---------- Several windows ---------- */

/** Every window has its own tabs, and each tab its own place. */
function useWindow(id) {
  useTabs(id, {
    state: states.get(id),
    fresh,
    title: ({ current }) => folders[current]?.name ?? 'Files',
    isGiven: ({ current }) => isGivenPlace(current),
    ready: () => refreshShown(),
  });
}

/** Opens another window, with this folder in it. */
function openInWindow(place) {
  newWindow(APP, (id) => {
    if (!states.has(id)) {
      states.set(id, fresh());
      useWindow(id);
    }
    if (folders[place]) states.get(id).current = place;
  });
  entered(state.current);
  refreshShown();
}

/** The keys, the menus and the sidebar work in the window in front. A closed one is forgotten. */
function followWindows(active) {
  const now = windowsOf(APP);
  const next = now.includes(active) ? active : now.includes(front) ? front : (now[0] ?? APP);
  if (next !== front) {
    if (state.renaming) endRename(true);
    front = next;
    state = states.get(front);
  }
  for (const id of opened.filter((one) => !now.includes(one))) {
    if (id === APP) Object.assign(states.get(id), fresh());
    else (states.delete(id), dropTabs(id));
  }
  const isNew = now.some((id) => !opened.includes(id));
  opened = now;
  if (isNew && state.current === START) entered(START);
}

/** While no window is open, the next one follows the settings and the disks. */
function startAgain() {
  if (!windowsOf(APP).length) states.get(APP).current = startPlace();
}

/** A search closes: the window shows the folder from which it began. */
function leaveSearch(base) {
  const place = stay(base);
  while (state.back.length && [state.back.at(-1), state.current].includes(place)) state.back.pop();
  Object.assign(state, { current: place, chosen: nothing });
  draw();
  refreshShown();
}

/** Who goes back or up finds the folder chosen in which they were. */
function chooseFolder(target) {
  const item = folders[state.current].items.find((one) => one.target === target);
  state.chosen = item ? only(`${state.current}/${item.id}`) : nothing;
}

function step(from, to) {
  while (from.length && !folders[from.at(-1)]) from.pop();
  if (!from.length) return draw();
  const old = state.current;
  to.push(old);
  state.current = from.pop();
  chooseFolder(old);
  entered(state.current);
  draw();
  refreshShown();
}

/* ---------- Two panes ---------- */

const PANE = ['current', 'back', 'forward', 'chosen', 'open'];

/** The keys, the menus and the sidebar work in the pane that was clicked last. */
function usePane(side) {
  if (!state.other || state.side === side || state.renaming) return;
  const mine = Object.fromEntries(PANE.map((key) => [key, state[key]]));
  Object.assign(state, state.other, { other: mine, side });
  draw();
}

function splitPanes(place) {
  if (state.other && !place) Object.assign(state, { other: null, side: 0 });
  else {
    const { current, open: unfolded } = state;
    const other = { ...fresh(), current: place || current, open: new Set(unfolded) };
    state.other = Object.fromEntries(PANE.map((key) => [key, other[key]]));
  }
  draw();
  refreshShown();
}

/** Goes to the folder that holds this one. */
function goUp() {
  const old = state.current;
  const parent = parentOf(old) ?? (old === 'home' ? null : 'home');
  if (!parent) return;
  goTo(parent);
  chooseFolder(old);
  draw();
}

function openItem(ref) {
  const item = findItem(ref);
  if (!item) return;
  if (placeOf(ref) === 'trash') return notify('files', item.name, 'Restore this item to open it.');
  if (openStandIn(ref)) return;
  if (item.lock === 'locked') return runAction('vault:open', item.path);
  if (item.kind === 'folder') return goTo(item.target);
  if (item.kind === 'app') return runAction('dock:open', item.target);
  if (item.path && isImage(item.name)) return runAction('disks:image', item.path);
  if (item.path) return openFile(ref);
  noteOpened('', item);
  if (item.kind === 'installer') return runAction('installer:open', item.target);
  if (item.kind === 'picture') return runAction('photos:show', item.target);
  if (item.label === 'TXT') return runAction('editor:open', `${placeOf(ref)}/${item.name}`);
  openQuickLook(ref);
}

/** Opens a file or folder that is known by its path, also when its folder was never opened. */
async function openPath(path) {
  const ref = await findByPath(path);
  if (ref) return openItem(ref);
  if (placeAt(path)) return goTo(placeAt(path));
  notify('files', path.slice(path.lastIndexOf('/') + 1), 'It no longer exists.');
}

/** Shows an item in its folder. */
function reveal(ref) {
  goTo(placeOf(ref));
  // A hidden file would not be there to see.
  if (findItem(ref)?.hidden && !prefs.filesHidden) runAction('files:toggle', 'filesHidden');
  select([ref]);
  $(`[data-ref="${ref}"]`, frontNode())?.scrollIntoView({ block: 'nearest' });
}

async function showPath(path) {
  const ref = await findByPath(path);
  if (ref) reveal(ref);
  else notify('files', path.slice(path.lastIndexOf('/') + 1), 'It no longer exists.');
}

/** Opens everything that is chosen. Folders come in tabs, so that all of them are there. */
function open(ref) {
  const refs = targets(ref);
  if (refs.length < 2) return openItem(ref);
  if (refs.length > MOST)
    return notify('files', nameOf(refs), `You can open up to ${MOST} at a time.`);
  for (const one of refs) {
    const item = findItem(one);
    if (item?.kind === 'folder' && placeOf(one) !== 'trash')
      newTab('files', { current: item.target });
    else openItem(one);
  }
}

/* ---------- Selection ---------- */

function choose(chosen) {
  const { refs } = (state.chosen = chosen);
  const isLive = ['columns', 'gallery'].includes(here().view) || prefs.filesPreview;
  if (isLive && refs.length && isShown(placeOf(refs[0])) && frontNode()) draw();
  const names = new Set(refs);
  const others = `.file-pane:not(.front), [data-of="${APP}"]:not([data-window="${front}"])`;
  $$('[data-ref]')
    .filter((node) => !node.closest(others))
    .forEach((node) => node.classList.toggle('selected', names.has(node.dataset.ref)));
  showStatus();
}

/** Chooses exactly these items. */
export const select = (refs) =>
  choose(refs.length ? { refs, lead: refs.at(-1), anchor: refs[0] } : nothing);

/** Everything that can be chosen together with an item, in the order in which it is shown. */
function orderAround(place) {
  if (activeApp() !== APP || !isShown(place))
    return folders[place].items.map((item) => refOf(place, item));
  if (state.current === START) return startRefs();
  return orderOf({ ...paneOf(state), ...(here().view === 'columns' && { place }) });
}

/** One click selects and two open. A finger opens with one tap. */
function pick(ref) {
  if (state.renaming === ref) return;
  if (held.add || held.range) {
    lastPick = { ref: null, time: 0 };
    return choose(click(state.chosen, ref, held, orderAround(placeOf(ref))));
  }
  const now = performance.now();
  const again = lastPick.ref === ref && now - lastPick.time < 450;
  lastPick = { ref: again ? null : ref, time: now };
  if (again || matchMedia('(pointer: coarse)').matches) return openItem(ref);
  const item = findItem(ref);
  const inWindow = document.activeElement?.closest('[data-of="files"]');
  if (inWindow && here().view === 'columns' && !folders[state.current].virtual) {
    const place = item.kind === 'folder' ? item.target : placeOf(ref);
    if (place !== state.current) goTo(place);
  }
  choose(only(ref));
}

/** A folder that was chosen before the columns came shows what is in it, as after a click. */
function openChosen() {
  const ref = state.chosen.refs.length === 1 ? lead() : null;
  const item = ref && placeOf(ref) === state.current ? findItem(ref) : null;
  if (item?.kind !== 'folder' || item.lock === 'locked' || folders[state.current].virtual) return;
  // One that was given another view would take the columns away again.
  if (!folders[item.target] || lookFor(item.target).view !== 'columns') return;
  goTo(item.target);
  choose(only(ref));
}

/** Where the files are that the keys choose: the pane in front, or the desktop. */
const areaInFront = () =>
  activeApp() === APP
    ? ($('.file-pane.front', frontNode()) ?? $('.body', frontNode()))
    : $('#desktop');

/** Chooses the first or the last file. The arrows begin with it when nothing is chosen yet. */
function pickEnd(isLast) {
  const node = document.activeElement;
  if (node !== document.body && !node.closest('[data-of="files"] .body, #desktop')) return false;
  const area = areaInFront();
  // In columns, the last one shows the folder that is open.
  const column = $$('.column', area).findLast((one) => $('[data-ref]', one));
  const nodes = $$('[data-ref]', column ?? area).filter((one) => one.offsetParent);
  const goal = nodes.at(isLast ? -1 : 0);
  if (!goal) return false;
  const { ref } = goal.dataset;
  choose(only(ref));
  $(`[data-ref="${ref}"]`, area)?.scrollIntoView({ block: isLast ? 'nearest' : 'end' });
  return true;
}

function stepSelection(key, range) {
  const place = placeOf(lead());
  const inFiles = activeApp() === APP;
  const area = areaInFront();
  // In columns the arrows stay in one of them.
  const own = !inFiles || here().view === 'columns' ? `[data-ref^="${place}/"]` : '[data-ref]';
  const nodes = $$(own, area).filter((node) => node.offsetParent);
  const node = nodes.find((one) => one.dataset.ref === lead());
  if (!node) return;
  if (inFiles && here().view === 'list' && !range && foldWithKey(key)) return;
  const next = inFiles ? neighbour(nodes, node, key) : nearest(nodes, node, key);
  if (!next) return;
  const { ref } = next.dataset;
  choose(click(state.chosen, ref, { range }, orderAround(placeOf(ref))));
  const shown = $(`[data-ref="${ref}"]`, area);
  shown?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  // The ring of the keyboard goes along, so that there are never two marks.
  if (document.activeElement?.dataset.ref) shown?.focus({ preventScroll: true });
}

/** Shows what is in a folder below its row, or hides it again. */
function unfold(place, isOpen = !state.open.has(place)) {
  state.open = new Set(state.open);
  if (isOpen) state.open.add(place);
  else state.open.delete(place);
  draw();
  if (isOpen) refreshFolders(place);
}

/** In the list, the arrow to where a text goes on opens a folder in its place. The other closes it. */
function foldWithKey(key) {
  const way = along(key);
  if (!way) return false;
  const item = findItem(lead());
  if (canUnfold(item) && state.open.has(item.target) !== way > 0) unfold(item.target, way > 0);
  else if (way < 0 && placeOf(lead()) !== state.current) {
    const above = orderOf(paneOf(state)).find((ref) => findItem(ref)?.target === placeOf(lead()));
    if (above) choose(only(above));
  }
  return true;
}

/** Letters that are typed one after the other lead to the first file that begins with them. */
let typed = { text: '', time: 0 };
function pickByLetters(letter) {
  const now = performance.now();
  typed = { text: now - typed.time < 900 ? typed.text + letter : letter, time: now };
  const start = fold(typed.text);
  const place = activeApp() === APP ? state.current : 'desktop';
  const ref = orderAround(place).find((one) => fold(findItem(one)?.name ?? '').startsWith(start));
  if (!ref) return;
  choose(only(ref));
  $(`[data-ref="${ref}"]`, areaInFront())?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Whether the window shows this folder. Columns also show the folders around the open one. */
function isShown(place) {
  if (place === state.current) return true;
  if (state.current === START) return place === 'recents';
  const { view } = here();
  if (view === 'list') return state.open.has(place);
  if (view !== 'columns') return false;
  let above = parentOf(state.current);
  while (above && above !== place) above = parentOf(above);
  return Boolean(above);
}

/** Keys and menus only act on what can be seen in front, never on files that went elsewhere. */
function leadInFront() {
  if (!lead() || !findItem(lead())) return null;
  const place = placeOf(lead());
  const inFront = activeApp();
  const isSeen = inFront ? inFront === APP && isShown(place) : place === 'desktop';
  return isSeen ? lead() : null;
}

/** The folder that the keys act on: the open one, the desktop, or null. */
function placeInFront() {
  if (layerIsOpen()) return null;
  const inFront = activeApp();
  if (!inFront) return 'desktop';
  if (inFront !== APP) return null;
  return leadInFront() ? placeOf(lead()) : state.current;
}

/** Where New Folder, New File and Paste work: the open folder, or the desktop without a window. */
const workPlace = () => (activeApp() ? state.current : 'desktop');

function selectAll() {
  const place = placeInFront();
  if (place) select(orderAround(place));
  return Boolean(place);
}

function invertSelection() {
  const place = placeInFront();
  if (place) choose(invert(state.chosen, orderAround(place)));
}

/* ---------- Changes ---------- */

/** Something may be gone or new. `mine` is the window in which these items are chosen now. */
function changed(chosen, mine = state) {
  mine.chosen = chosen;
  for (const one of states.values()) one.chosen = keepOnly(one.chosen, findItem);
  drawAll();
  onChange();
}

/** Items that cannot be changed: folders of the system, the Trash, and disks for reading. */
const isFixed = (ref, item = findItem(ref)) =>
  !item ||
  isProtected(item) ||
  placeOf(ref) === 'trash' ||
  Boolean(diskOf(holderOf(ref))?.readOnly);

/** What is in the dock stays there when it gets another name or folder. */
function follow(steps) {
  for (const { kind, from, to } of steps) {
    if (kind !== 'moved') continue;
    const at = to.lastIndexOf('/');
    const place = placeAt(to.slice(0, Math.max(at, 0)));
    const { items = [], hidden = [] } = folders[place] ?? {};
    const item = [...items, ...hidden].find(({ name }) => name === to.slice(at + 1));
    if (item) followFile(from, refOf(place, item));
  }
}

/** Reads what a batch changed. `undo` is what the menu calls it. */
async function finish(batch, undo) {
  const made = await finishBatch(batch);
  follow(batch.steps);
  const count = batch.steps.length;
  if (undo) remember(batch.title ?? (count > 1 ? `${undo} of ${count} Items` : undo), batch.steps);
  return made;
}

/** Does a change and selects the result. When it fails, the reason is shown. */
async function change(work, title, undo = '') {
  const mine = state;
  const batch = newBatch();
  let ref = null;
  try {
    ref = (await work(batch)) ?? null;
  } catch (error) {
    notify('files', title, error.message);
  }
  ref = (await finish(batch, undo)).at(-1) ?? ref;
  changed(only(ref), mine);
  return ref;
}

/**
 * Does the same with several items, one after the other, and selects what is new. What does not
 * work is told at the end and does not stop the others. `name` says what happens meanwhile, and
 * `undo` is the name of the change in the menu.
 */
async function changeAll(refs, work, name = '', undo = '') {
  const mine = state;
  const batch = newBatch();
  const title = nameOf(refs);
  const problems = [];
  let done = 0;
  for (const ref of refs) {
    if (name) {
      working = `${name}${refs.length > 1 ? ` ${++done} of ${refs.length}` : ''}…`;
      showStatus();
    }
    const item = findItem(ref);
    try {
      if (item) await work(ref, batch);
    } catch ({ message }) {
      problems.push(refs.length > 1 ? `“${item.name}”: ${message}` : message);
    }
  }
  working = '';
  const made = await finish(batch, undo);
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
  if (problems.length) notify('files', title, problems[0] + more);
  changed(made.length ? { refs: made, lead: made.at(-1), anchor: made[0] } : nothing, mine);
  return made;
}

/** Takes the last change back, or does it again. */
async function takeBack(again) {
  const batch = newBatch();
  const done = await goBack(again, (step) => reverse(step, batch));
  if (!done) return;
  const made = await finishBatch(batch);
  follow(done.steps);
  refreshFacts();
  if (done.problem) notify('files', `${again ? 'Redo' : 'Undo'} ${done.name}`, done.problem);
  changed(made.length ? { refs: made, lead: made.at(-1), anchor: made[0] } : state.chosen);
}

const undoNames = { move: 'Move', copy: 'Copy', duplicate: 'Duplicate' };
/** Moves or copies items into a folder, or makes aliases of them there. */
async function put(refs, place, kind) {
  if (kind === 'alias')
    return changeAll(refs, (ref, batch) => makeAlias(ref, place, batch), '', 'Alias');
  const batch = newBatch();
  const title = nameOf(refs);
  const mine = state;
  const { chosen } = mine;
  let done = null;
  try {
    done = await carry(kind, refs, place, batch);
  } catch ({ message }) {
    notify('files', title, message);
  }
  const made = await finish(batch, undoNames[kind]);
  const [first, ...others] = done?.problems ?? [];
  if (first) {
    const more = others.length ? ` (and ${others.length} more)` : '';
    notify('files', title, `“${first.name}”: ${first.text}${more}`);
  }
  // Whoever went on to something else in the meantime keeps what is chosen now.
  if (made.length && mine.chosen.lead === chosen.lead && !state.renaming)
    changed({ refs: made, lead: made.at(-1), anchor: made[0] }, mine);
  else if (!state.renaming) changed(state.chosen);
  return made;
}

/** What a search has found gets its copy in its own folder. */
async function duplicate(refs) {
  const byFolder = {};
  for (const ref of refs) (byFolder[holderOf(ref)] ??= []).push(ref);
  for (const [place, some] of Object.entries(byFolder))
    if (folders[place]) await put(some, place, 'duplicate');
}

/**
 * What was dragged to a folder. On the desktop it lies where it was dropped, and a window that got
 * it comes to the front.
 */
async function drop(refs, place, kind, point, id) {
  if (place === 'trash') return throwAway(refs);
  if (id && id !== getActive()) showWindow(id);
  const made = await put(refs, place, kind);
  if (point && place === 'desktop' && made.length) placeOnDesktop(made, point);
}

/** Keeps items for Paste. Other apps can take them too. */
function carryAlong(refs, cut) {
  clipboard = { refs, cut };
  shareFiles(refs);
}

/** What was copied last goes into the folder: files from here, or something from another app. */
async function paste(target) {
  const place = target || workPlace();
  if (!canPaste(place)) return;
  const others = await fromOthers();
  if (others?.refs.length) return put(others.refs, place, 'copy');
  if (others)
    return others.kind === 'files'
      ? notify('files', 'Paste', 'The copied files are outside your folders.')
      : change((batch) => pasteAsFile(place, batch), 'Paste', 'Paste');
  if (!clipboard?.refs.some(findItem))
    return notify('files', 'Paste', 'There are no copied files to paste.');
  const { refs, cut } = clipboard;
  if (cut) clipboard = null;
  return put(refs, place, cut ? 'move' : 'copy');
}

async function throwAway(refs) {
  const left = [];
  const throwOne = async (ref, batch) => {
    if ((await trashItem(ref, batch)) === false) left.push(ref);
  };
  await changeAll(refs, throwOne, '', 'Move to Trash');
  // What is in the Trash now is not selected there.
  changed(nothing);
  if (left.length) askErase(left, 'This disk has no Trash.');
}

function erase() {
  closeLayer();
  return changeAll(doomed.splice(0), eraseItem);
}

/** The first click gives all items the tag, and the next one takes it away again. */
async function tagAll(refs, tag) {
  const have = (ref) => Boolean(findItem(ref)?.tags?.includes(tag));
  const all = refs.every(have);
  const mine = state;
  const { chosen } = mine;
  await changeAll(
    refs.filter((ref) => have(ref) === all),
    (ref, batch) => giveTag(ref, tag, !all, batch),
    '',
    'Tags',
  );
  changed(chosen, mine);
  // What has lost the tag is not in its place any more.
  if (mine.current.startsWith('tag-')) enterSearch(mine.current);
  if (windows.has('info')) renderWindow('info');
}
/** The refs and the tag in the value of a button. A tag can have a "=" itself. */
const readTag = (value) => {
  const at = value.indexOf('=');
  return [value.slice(0, at), value.slice(at + 1)];
};

/** The tags have other names, or there are others. Deleted ones are off all files now. */
async function tagsChanged() {
  showTagPlaces();
  drawAll();
  for (const app of ['info', 'settings']) if (windows.has(app)) renderWindow(app);
  await refreshFolders(...Object.keys(folders).filter((id) => folders[id].loaded));
  if (!state.renaming) changed(state.chosen);
}

/** On the real system something from another app can wait, which only the computer knows. */
const canPaste = (place) => !isClosed(place) && Boolean(system || clipboard?.refs.some(findItem));
export const canPasteOnDesktop = () => canPaste('desktop');

/** Whether an item takes another name. An app only gets it on this computer. */
const canRename = (ref, item = findItem(ref)) => item?.kind === 'app' || !isFixed(ref, item);

/** A folder of the system says why it keeps its name. Many items get their names in a dialog. */
function rename(ref) {
  const refs = targets(ref);
  const item = findItem(ref);
  if (!item) return;
  if (refs.length > 1) return renameMany(refs);
  if (item.kind === 'folder' && isProtected(item))
    return explainFixed(ref, (one) => runAction('files:alias', one));
  startRename(ref);
}

async function renameMany(refs) {
  if (refs.some((ref) => isFixed(ref))) return;
  const steps = await askNames(refs);
  if (!steps) return;
  const mine = state;
  const { chosen } = mine;
  await change((batch) => renameAll(steps, batch), nameOf(refs), 'Rename');
  changed(chosen, mine);
}

function startRename(ref) {
  const item = findItem(ref);
  if (!canRename(ref, item)) return;
  state.renaming = ref;
  state.renamesOnDesktop = activeApp() !== APP;
  changed(only(ref));
  if (!nameField()) {
    state.renamesOnDesktop = !state.renamesOnDesktop;
    changed(only(ref));
  }
  const input = nameField();
  if (!input) return void (state.renaming = null);
  input.focus();
  const title = titleOf(item);
  const dot = item.kind === 'folder' ? -1 : title.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 && item.kind !== 'app' && !isEntry(item) ? dot : title.length);
}

function endRename(save) {
  const ref = state.renaming;
  if (!ref) return;
  const value = nameField()?.value ?? '';
  const item = findItem(ref);
  state.renaming = null;
  changed(only(ref));
  if (!save || !item || !value.trim() || value.trim() === titleOf(item)) return;
  if (item.kind === 'app') return nameApp(item.target, value);
  // The end of the name says what a launcher is, and nobody sees it.
  return giveName(ref, titleOf(item) === item.name ? value : `${value.trim()}${LAUNCHER}`);
}

/** Tab goes on with the next item, as people know it from Windows. */
async function renameNext(way) {
  const ref = state.renaming;
  const order = orderAround(placeOf(ref));
  const next = order[order.indexOf(ref) + way];
  await endRename(true);
  if (next && canRename(next)) startRename(next);
}

async function giveName(ref, name) {
  const mine = state;
  const item = findItem(ref);
  const wanted = await askEnd(item, name.trim());
  if (!wanted || wanted === item.name) return;
  if (wanted.startsWith('.') && !item.name.startsWith('.'))
    return notify('files', item.name, 'A name cannot begin with a dot.');
  if (isTaken(ref, wanted)) return askOther(titleOf({ ...item, name: wanted }));
  await change((batch) => renameItem(ref, wanted, batch), item.name, 'Rename');
  changed(only(ref), mine);
}

const askEmpty = () =>
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Empty Trash"><h2>Delete the items in the Trash forever?</h2><p>This cannot be undone.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('files:empty')}>Empty Trash</button></div></div>`,
    { dim: true },
  );

/** Nothing is deleted for good without this question. `why` says why it is not in the Trash. */
function askErase(refs, why = '') {
  doomed = refs;
  const what = refs.length > 1 ? nameOf(refs) : `“${esc(nameOf(refs))}”`;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Delete forever"><h2>Delete ${what} forever?</h2><p>${why} This cannot be undone.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('files:erase')}>Delete</button></div></div>`,
    { dim: true },
  );
}

async function newFolderIn(place) {
  const mine = state;
  const ref = await change((batch) => createFolder(place, batch), 'New Folder', 'New Folder');
  if (ref && mine === state) startRename(ref);
}

/* ---------- Menus and keys ---------- */

function fileMenu(ref) {
  const item = findItem(ref);
  if (!item) return null;
  if (!state.chosen.refs.includes(ref)) choose(only(ref));
  const refs = targets(ref);
  const one = refs.length === 1;
  if (placeOf(ref) === 'trash')
    return (
      menuItem('Put Back', 'files:put-back', ref) +
      line +
      menuItem('Get Info', 'files:info', ref, { icon: 'info' }) +
      menuItem('Quick Look', 'files:look', ref, { keys: 'Space', icon: 'eye' }) +
      line +
      menuItem('Delete Forever…', 'files:erase-ask', ref, { icon: 'trash' }) +
      menuItem('Empty Trash…', 'files:empty-ask')
    );
  const fixed = refs.some((each) => isFixed(each));
  return (
    menuItem('Open', 'files:open', ref) +
    (one && item.kind === 'folder' && item.target
      ? openRows(item.target) +
        (state.other ? '' : menuItem('Open in Second Pane', 'files:split', item.target))
      : '') +
    (one && folders[placeOf(ref)].virtual
      ? menuItem('Show in Its Folder', 'files:show-path', pathOf(ref))
      : '') +
    (one ? openWithMenu(ref) : '') +
    line +
    renameRow(ref, refs) +
    iconRow(ref, refs) +
    menuItem('Get Info', 'files:info', ref, { icon: 'info' }) +
    vaultItems(refs) +
    (one && item.kind === 'folder' && !item.alias ? hideFolderItem(item) : '') +
    menuItem('Quick Look', 'files:look', ref, { keys: 'Space', icon: 'eye' }) +
    (one && item.path && paperKind(item)
      ? menuItem('Print…', 'print:file', ref, { keys: '⌘P', icon: 'printer' })
      : '') +
    (one && item.path && isImage(item.path)
      ? (isArchive(item.name) ? menuItem('Open as Archive', 'archives:open', item.path) : '') +
        menuItem('Write to a USB Stick…', 'disk:write-file', item.path)
      : '') +
    pastItem(item, one) +
    line +
    menuItem('Cut', 'files:cut', ref, { keys: '⌘X', disabled: fixed }) +
    menuItem('Copy', 'files:copy', ref, { keys: '⌘C', disabled: item.kind === 'app' }) +
    (one && item.kind === 'folder'
      ? menuItem('Paste into Folder', 'files:paste', item.target, {
          disabled: !canPaste(item.target),
        })
      : '') +
    menuItem('Duplicate', 'files:duplicate', ref, { keys: '⌘D', disabled: fixed }) +
    moreRows(ref, refs, fixed) +
    line +
    gatherRow(ref, refs, fixed || folders[placeOf(ref)].virtual) +
    archiveItems(refs) +
    automationItems(refs) +
    quickMenu(ref, refs, { fixed, closed: isClosed(holderOf(ref)) }) +
    shareMenu(refs.map(findItem)) +
    (one && item.path && item.kind === 'picture'
      ? menuItem('Edit Picture', 'photos:edit-file', item.path) +
        menuItem('Draw on Picture', 'drawing:open', item.path) +
        menuItem('Set as Wallpaper', 'photos:wallpaper', item.path)
      : '') +
    (refs.every((each) => findItem(each)?.kind === 'audio') ? playlistMenu(refs.map(pathOf)) : '') +
    // What is in a folder with a password is not for the network.
    (one && item.path && item.kind === 'folder' && !item.lock
      ? menuItem('Share in the Network…', 'share:folder', item.path)
      : '') +
    (one && item.kind === 'folder' && item.target ? terminalRow(item.target) : '') +
    aliasItems(ref, refs, { isFixed: isClosed(holderOf(ref)) }) +
    (one && item.kind === 'folder' && !item.alias && item.target
      ? menuItem(
          isInSidebar(item.target) ? 'Remove from Sidebar' : 'Add to Sidebar',
          'files:favourite',
          item.target,
        )
      : '') +
    line +
    menuItem('Move to Trash', 'files:trash', ref, {
      keys: '⌘⌫',
      icon: 'trash',
      disabled: fixed,
    }) +
    (item.kind === 'app' ? '' : line + tagRows(ref, refs))
  );
}

/** The key that people know from their other computer. Both of them work. */
const renameKeys = () => (prefs.keyStyle === 'windows' ? 'F2' : '↩');

/** Folders of the system have this row too, and it says why they keep their name. */
function renameRow(ref, refs, keys = renameKeys()) {
  const one = refs.length === 1;
  const isShut = placeOf(refs[0]) === 'trash' || diskOf(holderOf(refs[0]))?.readOnly;
  const can = one ? !isShut : !refs.some((each) => isFixed(each));
  const label = one ? 'Rename' : `Rename ${refs.length} Items…`;
  return menuItem(label, 'files:rename', ref, { keys, icon: 'pen', disabled: !can });
}

const placeMenu = () =>
  menuItem('New Folder', 'files:new', '', { disabled: isClosed(state.current) }) +
  newFileMenu('', isClosed(state.current)) +
  menuItem('Paste', 'files:paste', '', { keys: '⌘V', disabled: !canPaste(state.current) }) +
  terminalRow(state.current) +
  placeRow(state.current) +
  line +
  viewItems({ isSplit: Boolean(state.other) });

const goItems = () =>
  menuItem('Back', 'files:back', '', { keys: '⌘[', disabled: !state.back.length }) +
  menuItem('Forward', 'files:forward', '', { keys: '⌘]', disabled: !state.forward.length }) +
  menuItem('Enclosing Folder', 'files:up', '', {
    keys: '⌘↑',
    disabled: ['home', START].includes(state.current),
  }) +
  line +
  [
    [START, ''],
    ['recents', '⇧⌘F'],
    ['documents', '⇧⌘O'],
    ['desktop', '⇧⌘D'],
    ['downloads', '⌥⌘L'],
    ['home', '⇧⌘H'],
    ['pictures', ''],
    ['music', ''],
    ['videos', ''],
    ['applications', '⇧⌘A'],
    ['network', '⇧⌘K'],
    ['trash', ''],
  ]
    .filter(([id]) => folders[id])
    .map(([id, keys]) => menuItem(folders[id].name, 'files:go', id, { icon: markOf(id), keys }))
    .join('') +
  line +
  submenu('Recent Folders', recentFolderItems(), { disabled: !prefs.recentFolders.length }) +
  menuItem('Go to Folder…', 'files:go-to', '', { keys: '⇧⌘G' }) +
  menuItem('Connect to Server…', 'servers:connect', '', { keys: '⌘K' }) +
  line +
  (terminalRow(state.current) ||
    menuItem('Terminal', 'window:open', 'terminal', { icon: 'terminal' }));

/** The menu bar while Files is in front. Its rows act on what is selected. */
/** What the menu Services offers for the chosen files. */
function fileServices(refs) {
  const [item] = refs.map(findItem);
  const isFolder = refs.length === 1 && item.kind === 'folder' && item.target;
  const letter = letterRow(refs.map(findItem), 'New Mail with the Files');
  return letter + packRow(refs) + terminalRow(isFolder ? item.target : placeOf(refs[0]));
}

function menus() {
  const ref = leadInFront();
  const item = findItem(ref);
  const none = !item;
  const many = targets(ref).length > 1;
  const fixed = none || targets(ref).some((one) => isFixed(one));
  const closed = isClosed(workPlace());
  return {
    services: none ? '' : fileServices(targets(ref)),
    app: menuItem('Empty Trash…', 'files:empty-ask', '', {
      keys: '⇧⌘⌫',
      icon: 'trash',
      disabled: !folders.trash.items.length,
    }),
    File:
      menuItem('New Files Window', 'files:window', '', { keys: '⌘N' }) +
      menuItem('New Folder', 'files:new', '', { keys: '⇧⌘N', disabled: closed }) +
      newFileMenu('', closed) +
      menuItem('New Tab', 'tabs:new', front, { keys: '⌘T' }) +
      menuItem('Open', 'files:open', ref ?? '', { keys: '⌘↓', disabled: none }) +
      line +
      menuItem('Get Info', 'files:info', ref ?? '', {
        keys: '⌘I',
        icon: 'info',
        disabled: none,
      }) +
      (none
        ? menuItem('Rename', 'files:rename', '', { icon: 'pen', disabled: true })
        : renameRow(ref, targets(ref), '') + iconRow(ref, targets(ref))) +
      menuItem('Duplicate', 'files:duplicate', ref ?? '', {
        keys: '⌘D',
        disabled: fixed,
      }) +
      (none ? '' : archiveItems(targets(ref)) + pastItem(item, !many) + vaultItems(targets(ref))) +
      placeRow(state.current) +
      menuItem('Quick Look', 'files:look', ref ?? '', {
        keys: '⌘Y',
        icon: 'eye',
        disabled: none,
      }) +
      menuItem('Print…', 'print:file', ref ?? '', {
        keys: '⌘P',
        icon: 'printer',
        disabled: none || many || !item.path || !paperKind(item),
      }) +
      menuItem('Make Alias', 'files:alias', ref ?? '', { keys: '⌃⌘A', disabled: fixed }) +
      menuItem('Show Original', 'files:original', ref ?? '', {
        keys: '⌘R',
        disabled: none || many || !(item.original || item.kind === 'launcher'),
      }) +
      tagMenu(
        ref ?? '',
        none ? [] : targets(ref),
        none || item.kind === 'app' || placeOf(ref) === 'trash',
      ) +
      line +
      menuItem('Move to Trash', 'files:trash', ref ?? '', {
        keys: '⌘⌫',
        icon: 'trash',
        disabled: fixed,
      }) +
      menuItem('Delete Forever…', 'files:erase-ask', ref ?? '', {
        keys: '⌥⌘⌫',
        disabled: none || (fixed && placeOf(ref) !== 'trash'),
      }),
    // While nobody types, ⌘Z belongs to the files.
    undo: menuItem(`Undo ${nextUndo() ?? ''}`.trim(), 'files:undo', '', {
      keys: '⌘Z',
      disabled: !nextUndo(),
    }),
    redo: menuItem(`Redo ${nextRedo() ?? ''}`.trim(), 'files:redo', '', {
      keys: '⇧⌘Z',
      disabled: !nextRedo(),
    }),
    edits: ['selectAll'],
    selection:
      menuItem('Select None', 'files:select-none', '', {
        keys: '⌥⌘A',
        disabled: !state.chosen.refs.length,
      }) + menuItem('Invert Selection', 'files:invert', '', { keys: '⇧⌘I' }),
    // The rows above these belong to text. The same keys work for a selected file, see onKey.
    Edit:
      menuItem('Cut Item', 'files:cut', ref ?? '', { disabled: fixed }) +
      menuItem('Copy Item', 'files:copy', ref ?? '', {
        disabled: none || item.kind === 'app' || placeOf(ref) === 'trash',
      }) +
      menuItem('Paste Item', 'files:paste', '', { disabled: !canPaste(workPlace()) }) +
      menuItem('Copy Path of Item', 'files:copy-path', ref ?? '', {
        keys: '⌥⌘C',
        disabled: none || item.kind === 'app' || placeOf(ref) === 'trash',
      }) +
      line +
      menuItem('Find…', 'files:find', '', { keys: '⌘F' }),
    View: viewItems({ isSplit: Boolean(state.other) }),
    afterView: { Go: goItems() },
  };
}

/** Folders that were open last, for the menu Go. */
const recentFolderItems = () =>
  prefs.recentFolders
    .map((entry) =>
      menuItem(esc(nameOfEntry(entry)), 'files:go-entry', entry, { icon: 'folder', isOwn: true }),
    )
    .join('') +
  line +
  menuItem('Clear Menu', 'files:forget-folders');

const isText = (node) => Boolean(node?.closest?.('input, textarea, [contenteditable]'));

const clipboardKeys = { A: 'select-all', C: 'copy', X: 'cut', V: 'paste' };

/** ⌘A, ⌘C, ⌘X and ⌘V, or with Ctrl, act on files when no text field has the focus. */
function clipboardKey(event) {
  const keys = keysOf(event);
  const key = Object.keys(clipboardKeys).find((one) =>
    keysFor(clipboardKeys[one]).some((its) => [its, its.replace('⌘', '⌃')].includes(keys)),
  );
  const inFiles = activeApp() === APP;
  if (!key || layerIsOpen() || (getActive() && !inFiles)) return false;
  if (isText(event.target)) return false;
  if (key === 'A') return selectAll();
  const place = inFiles ? state.current : 'desktop';
  if (key === 'V') return canPaste(place) && (paste(place), true);
  const refs = targets(leadInFront());
  const items = refs.map(findItem);
  if (!refs.length || items.some((item) => !item || item.kind === 'app')) return false;
  if (placeOf(refs[0]) === 'trash') return false;
  if (key === 'X' && refs.some((ref) => isFixed(ref))) return false;
  carryAlong(refs, key === 'X');
  return true;
}

/** Keys that Explorer has, besides those that the menus show. */
const explorerKeys = { '⌥↩': 'files:info', '⌃⇧C': 'files:copy-path', '⇧⌦': 'files:erase-ask' };

function onKey(event) {
  if (state.renaming) {
    if (event.key === 'Enter') endRename(true);
    else if (event.key === 'Tab') renameNext(event.shiftKey ? -1 : 1);
    else if (event.key === 'Escape') endRename(false);
    else return;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (quickLookIsOpen()) {
    // The menu of its Share button closes first.
    if (event.key === 'Escape' && !$('#context-menu').hidden) return;
    if (quickLookKey(event)) event.preventDefault();
    return;
  }
  if (clipboardKey(event)) return (event.preventDefault(), event.stopPropagation());
  // Whoever knows Windows takes something back with Ctrl+Z, and does it again with Ctrl+Y.
  if (keysOf(event) === '⌃Y' && prefs.keyStyle === 'windows' && placeInFront()) {
    if (isText(event.target)) return;
    event.preventDefault();
    return takeBack(true);
  }
  if (layerIsOpen() || isText(event.target)) return;
  const ref = leadInFront();
  const known = ref && explorerKeys[exactKeysOf(event)];
  if (known) {
    runAction(known, ref);
    event.stopPropagation();
    return event.preventDefault();
  }
  if (windowsKey(event)) return (event.preventDefault(), event.stopPropagation());
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  const isCovered = ['overview', 'locked'].some((one) => document.body.classList.contains(one));
  const inFront = !isCovered && (!activeApp() || activeApp() === APP);
  if (inFront && event.key.length === 1 && event.key !== ' ' && !event.repeat)
    return pickByLetters(event.key);
  const isEnd = ['Home', 'End'].includes(event.key);
  if (inFront && (isEnd || (!ref && event.key.startsWith('Arrow')))) {
    if (pickEnd(event.key === 'End')) event.preventDefault();
    return;
  }
  if (!ref) return;
  if (event.key === ' ') openQuickLook(ref, state.chosen.refs);
  else if (['Enter', 'F2'].includes(event.key)) rename(ref);
  else if (event.key === 'Delete')
    runAction(placeOf(ref) === 'trash' ? 'files:erase-ask' : 'files:trash', ref);
  else if (event.key.startsWith('Arrow')) stepSelection(event.key, event.shiftKey);
  else return;
  event.preventDefault();
}

/** What the keys of Windows do in its Explorer, where the menus show the keys of a Mac. */
const windowsKeys = {
  '⌃L': () => runAction('files:go-to'),
  '⌃H': () => runAction('files:toggle', 'filesHidden'),
  '⌃E': () => runAction('files:find'),
  F3: () => runAction('files:find'),
  F5: () => refreshShown(),
  F6: () => state.other && usePane(1 - state.side),
  '⌫': () => step(state.back, state.forward),
  '⌥←': () => step(state.back, state.forward),
  '⌥→': () => step(state.forward, state.back),
  '⌥↑': goUp,
};
function windowsKey(event) {
  if (activeApp() !== APP) return false;
  const sign = signOf(event);
  const { ctrlKey, altKey, shiftKey, metaKey } = event;
  if (shiftKey || metaKey) return false;
  const run = windowsKeys[`${ctrlKey ? '⌃' : ''}${altKey ? '⌥' : ''}${sign}`];
  run?.();
  return Boolean(run);
}

/** What the tabs of all windows show. */
const allTabs = () => [...states.keys()].flatMap((id) => tabStates(id).map((tab) => tab.state));

const STARTED = new Date();

/** The places that a tab still needs: what it shows, and where Back and Forward lead. */
const shownIn = ({ current, back, forward, other }) => [
  current,
  ...back,
  ...forward,
  ...(other ? shownIn(other) : []),
];

/** Every app of this computer, by name. */
const allApps = () =>
  [
    ...Object.keys(systemApps).filter((id) => id !== 'apps' && !systemApps[id].hidden),
    ...prefs.installed,
  ]
    .filter((id) => !isAppHidden(id))
    .map((id) => ({
      id,
      kind: 'app',
      target: id,
      name: plainName(id),
      size: '--',
      created: STARTED,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

export const files = {
  render,
  menus,
  init() {
    listApplications(allApps);
    useWindow(APP);
    onWindowsChange(followWindows);
    registerActions({
      'files:go': goTo,
      'files:back': () => step(state.back, state.forward),
      'files:forward': () => step(state.forward, state.back),
      'files:up': goUp,
      'files:pick': pick,
      'files:open': open,
      'files:open-one': openItem,
      'files:open-path': openPath,
      'files:show-path': showPath,
      'files:cut': (ref) => carryAlong(targets(ref), true),
      'files:copy': (ref) => carryAlong(targets(ref), false),
      'files:paste': paste,
      'files:open-tab': (place) => (newTab('files', { current: place }), entered(place)),
      'files:split': splitPanes,
      'files:unfold': (place) => unfold(place),
      'files:go-entry': (entry) => goTo(placeOfEntry(entry)),
      'files:forget-folders': () => setPref('recentFolders', []),
      'files:forget': () =>
        forgetHistory()
          .then(() => refreshFolders('recents'))
          .then(drawAll),
      'files:window': openInWindow,
      'files:look': (ref) =>
        quickLookIsOpen() ? closeQuickLook() : openQuickLook(ref, state.chosen.refs),
      'files:new': (place) => newFolderIn(place || workPlace()),
      'files:select-none': () => select([]),
      'files:invert': invertSelection,
      'files:rename': rename,
      'files:undo': () => takeBack(false),
      'files:redo': () => takeBack(true),
      'files:duplicate': (ref) => duplicate(targets(ref)),
      'files:info': (ref) => runAction('info:show', targets(ref).join(' ')),
      'files:trash': (ref) => throwAway(targets(ref)),
      'files:erase': erase,
      'files:erase-ask': (ref) => {
        const refs = targets(ref).filter((one) => placeOf(one) === 'trash' || !isFixed(one));
        if (refs.length) askErase(refs);
      },
      'files:put-back': (ref) =>
        changeAll(targets(ref), putBack, '', 'Put Back').then(() => changed(nothing)),
      'files:tag': (value) => {
        const [ref, tag] = readTag(value);
        tagAll(targets(ref), tag);
      },
      /** Exactly these files, whatever is chosen. */
      'files:tag-only': (value) => {
        const [refs, tag] = readTag(value);
        tagAll(refs.split(' '), tag);
      },
      'files:empty-ask': askEmpty,
      'files:empty': () => (closeLayer(), change(() => emptyTrash(), 'Trash')),
    });
    onFoldersChange(() => {
      // A new drawing would put the old name back while a new one is typed.
      if (!state.renaming) changed(state.chosen);
    });
    // Other apps change files too, so the lists are read again when the shell gets the focus.
    const readAgain = () => refreshShown('home', 'desktop', 'downloads', 'trash');
    readAgain();
    addEventListener('focus', readAgain);
    onQuickLookMove((ref) =>
      choose(state.chosen.refs.includes(ref) ? { ...state.chosen, lead: ref } : only(ref)),
    );
    initViews({ button: fileButton, find: findItem });
    initStart({ button: fileButton });
    onPrefChange((key) => key === 'filesStart' && startAgain());
    initArrange({
      current: () => state.current,
      redraw: drawAll,
      openChosen,
      toggled(key) {
        if (key === 'filesHidden') refreshShown().then(drawAll);
        drawAll();
      },
    });
    initGoTo({ current: () => state.current, reveal });
    initSearch({
      current: () => state.current,
      window: frontNode,
      go: goTo,
      leave: leaveSearch,
      redraw: drawAll,
    });
    initSidebar({ redraw: drawAll });
    initTags({ targets, give: tagAll, changed: tagsChanged });
    initPlaces({ redraw: drawAll });
    // A new search first brings the window to the front, and only then a tab shows it.
    onWindowsChange(() => queueMicrotask(() => sweepSearches(allTabs().flatMap(shownIn))));
    initServers({ changed: drawAll });
    /** Shows nothing of a disk or of a folder any more. `to` is where the window goes. */
    const leave = (path, to = 'home') => {
      const isIn = (one) => `${one}/`.startsWith(`${path}/`);
      const isBelow = (one) => Boolean(one?.startsWith(`${path}/`));
      const isOnIt = (place) =>
        isIn(folders[place]?.path) || isIn(folders[folders[place]?.base]?.path);
      // A file can also have been chosen in Recents or in a search.
      const isChosen = (ref) => isOnIt(placeOf(ref)) || isBelow(findItem(ref)?.path);
      if (state.chosen.refs.some(isChosen) && quickLookIsOpen()) closeQuickLook();
      // A film in the preview of a column would keep the disk busy.
      const letGo = (pane) => {
        if (isOnIt(pane.current)) Object.assign(pane, { current: to, chosen: nothing });
        else if (pane.chosen.refs.some(isChosen)) pane.chosen = nothing;
        if (pane.other) letGo(pane.other);
      };
      allTabs().forEach(letGo);
      runAction('info:leave', path);
      runAction('photos:leave', path);
      runAction('music:leave', path);
    };
    initDisks({ changed: () => (startAgain(), changed(state.chosen)), leave });
    initHiding(openFolder);
    initVaults({
      changed: () => state.renaming || changed(state.chosen),
      leave(path) {
        leave(path, placeAt(path) ?? 'home');
        forgetBelow(path);
        forgetThumbs(path);
        forgetOpened(path);
        changed(state.chosen);
      },
    });
    initArchiveMenu({ targets, select });
    initRename();
    initFileDialog();
    initCopies();
    initMore({ targets, put, place: () => state.current });
    initFileRows({ canRename, giveName });
    initQuick({ targets, change, changeAll });
    initNewFiles({ change, targets, select, startRename, place: workPlace });
    const { takePicture } = initIcons({
      targets,
      changeAll,
      after: (refs) => () => select(refs.filter(findItem)),
    });
    initFacts({
      redraw: () => renderWindow('info'),
      async change(work, title, undo) {
        const { chosen } = state;
        await change(work, title, undo);
        changed(chosen);
      },
    });
    initSlowClick({ isAlone: (ref) => targets(ref).length === 1 && leadInFront() === ref, rename });
    const enter = (place, node) => {
      const id = node.closest(`[data-of="${APP}"]`)?.dataset.window;
      if (id && id !== getActive()) showWindow(id);
      const { side } = node.closest('.file-pane')?.dataset ?? {};
      if (side) usePane(Number(side));
      goTo(place);
    };
    initOutsideFiles({ put, change, enter, place: (refs, point) => placeOnDesktop(refs, point) });
    initFileDrag({
      current: (id) => (states.get(id) ?? state).current,
      together: targets,
      drop,
      keep: announceFiles,
      enter,
      dress: takePicture,
    });
    ({ addApp } = initAliases({
      targets,
      change,
      changeAll,
      reveal,
      place: (refs, point) => placeOnDesktop(refs, point),
    }));
    addContextMenu('[data-ref]', (element) => fileMenu(element.dataset.ref));
    addContextMenu('.files .sidebar [data-action="disks:open"]', ({ dataset }) =>
      diskMenu(dataset.value),
    );
    addContextMenu(
      ':is(#desktop-icons, .path-bar, .start-place) [data-action="files:go"]',
      ({ dataset: { disk, value: place } }) =>
        disk || (diskOf(place) && !parentOf(place))
          ? diskMenu(disk ?? diskOf(place).id)
          : menuItem('Open', 'files:go', place) +
            openRows(place) +
            line +
            menuItem('Copy Path', 'files:copy-path', place),
    );
    addContextMenu('#desktop-icons [data-disk]', ({ dataset }) => diskMenu(dataset.disk));
    addContextMenu('[data-of="files"] .body', placeMenu);
    // Before the shell's own keys, so that Escape first closes what is on top.
    document.addEventListener('keydown', onKey, true);
    document.addEventListener(
      'click',
      ({ ctrlKey, metaKey, altKey, shiftKey }) =>
        (held = { add: ctrlKey || metaKey || altKey, range: shiftKey }),
      true,
    );
    // The menu bar asks the app in front before it selects text.
    document.addEventListener('edit', (event) => {
      if (event.detail === 'selectAll' && !isText(event.target) && selectAll())
        event.preventDefault();
    });
    document.addEventListener('pointerdown', (event) => {
      const { target, ctrlKey, metaKey, altKey, shiftKey } = event;
      if (state.renaming && !target.closest('.rename')) endRename(true);
      const side = target.closest('.file-pane')?.dataset.side;
      if (side) usePane(Number(side));
      const body = target.closest('.file-pane') ?? target.closest('[data-of="files"] .body');
      if (!body || target.closest('[data-ref], .list-head, .filter-bar, .file-preview')) return;
      const before = ctrlKey || metaKey || altKey || shiftKey ? state.chosen.refs : [];
      if (!before.length) select([]);
      // In columns and in the gallery there is no room for a box. A finger scrolls the list.
      const hasRoom = ['icons', 'list'].includes(here().view);
      const onBar = event.offsetX > target.clientWidth && target === body;
      if (event.button !== 0 || event.pointerType === 'touch' || !hasRoom || onBar) return;
      dragBox(event, body, { choose: (refs) => select([...new Set([...before, ...refs])]) });
    });
  },
};
