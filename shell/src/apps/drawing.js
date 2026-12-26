/**
 * Drawing: one picture with layers, until it is saved as PNG, JPEG or WebP. The file is only
 * written when the person asks. What is not saved yet is also kept by the computer, so it is there
 * again after a crash. The tools are in drawing-tools.js, and the picture in core/drawing-picture.js.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { whyNoSize } from '../core/drawing.js';
import { isSolid, makeSheet, Picture, settleInk, versionOf } from '../core/drawing-picture.js';
import { t } from '../core/language.js';
import { beforeEnd, beforeLoss, prefs, setPref } from '../core/prefs.js';
import { numberText } from '../core/region.js';
import { call, onSystem, system } from '../core/system.js';
import {
  createPicture,
  forgetDrawing,
  keepDrawing,
  keptDrawings,
  keptLayer,
  openPicture,
  overwritePicture,
  packLayer,
} from '../data/drawing-files.js';
import {
  baseOf,
  fileOf,
  formatOf,
  formats,
  markNow,
  markOf,
  nameOf,
  packed,
} from '../data/picture-files.js';
import { folderName, folderOf, picturesFolder } from '../data/text-files.js';
import { isLockedAt } from '../data/vaults.js';
import { addContextMenu } from '../shell/context-menu.js';
import { useFontPanel } from '../shell/font-panel.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { layerIsOpen, somethingIsOnTop } from '../shell/overlays.js';
import {
  closeWindow,
  getActive,
  guardClose,
  onWindowsChange,
  openWindow,
  renderWindow,
  windows,
} from '../shell/windows.js';
import {
  APP,
  askNew,
  askRoom,
  askScale,
  colorBar,
  dropColor,
  followSize,
  followSlider,
  layerPanel,
  openMixer,
  optionBar,
  paintThumbs,
  palette,
  readSize,
  setValue,
  toolBox,
  useMixed,
  wantsThumbs,
  layerName,
} from './drawing-panels.js';
import {
  begin,
  chooseAll,
  chooseTool,
  desk,
  dressField,
  dropAll,
  dropSheet,
  eraseWhatIsChosen,
  finishAll,
  finishShape,
  handleAt,
  HINTS,
  hover,
  isShape,
  isUnfinished,
  nudge,
  paintAbove,
  putIn,
  rulerPart,
  setListeners,
  settleChosen,
  sizeKind,
  toggleRuler,
  tools,
  turnChosen,
  whatToCopy,
  textLook,
  setTextLook,
} from './drawing-tools.js';
import {
  attach,
  boxStyle,
  detach,
  placeAt,
  refresh,
  setZoom,
  showWhole,
  stepZoom,
  theRoom,
  view,
  wholeZoom,
} from './drawing-view.js';
import { askUser } from './editor-dialogs.js';
import { chooseFile, chooseTarget } from './file-dialog.js';
import { toolGroup } from './ui.js';

const UNTITLED = 'Untitled';
const titleOf = ({ name }) => (name === UNTITLED ? t(UNTITLED) : name);
const NEW = [1280, 800];
const KINDS = ['png', 'jpg', 'webp'].map((end) => [`.${end}`, null, formats[end][0]]);
const GRIDS = [0, 8, 16, 32, 64];

/** The drawing in the window: { number, path, name, picture, saved, … }. Null without a window. */
let doc = null;
/** The last words about what somebody did, until another tool is chosen. */
let said = { text: '', tool: '' };
const hint = () => (said.tool === desk.tool && said.text) || HINTS[desk.tool] || '';
let lastFolder = null;

const blank = (picture, values) => ({
  number: Date.now(),
  path: null,
  name: UNTITLED,
  picture,
  saved: picture.past.mark,
  work: Promise.resolve(),
  ...values,
});
/** What is moved or written just now is a change too. */
const isEdited = () =>
  Boolean(doc) &&
  (doc.picture.past.mark !== doc.saved || Boolean(desk.chosen?.float) || Boolean($('.draw-field')));
const redraw = () => renderWindow(APP);
const root = () => $(`[data-window="${APP}"]`);

function show(next) {
  dropAll();
  if (doc) forget(doc);
  doc = next;
  desk.chosen = null;
  desk.ruler = null;
  view.picture = doc.picture;
  view.live = null;
  dropSheet();
  say('');
  if (windows.has(APP)) {
    openWindow(APP);
    redraw();
    showWhole();
  } else {
    view.isNew = true;
    openWindow(APP);
  }
  thumbsSoon();
}

const fresh = ([width, height] = NEW, isClear = false) =>
  blank(new Picture(width, height, isClear ? null : '#ffffff'));

/* ---------- What is not saved yet ---------- */

const PAUSE = 5000;
const APART = 20_000;
let keepFails = false;
/** Drawings that were saved or closed. One in a locked folder can only be forgotten when that opens. */
const finished = new Set();
let isWaiting = false;

function keepSoon() {
  if (!system || !doc) return;
  const one = doc;
  const since = Date.now() - (one.keptAt ?? 0);
  clearTimeout(one.timer);
  one.timer = setTimeout(() => keep(one), Math.max(PAUSE, (one.rest ?? APART) - since));
}

function keep(one) {
  if (one !== doc) return;
  if (hand || one.isKeeping) return keepSoon();
  if (one.picture.past.mark === one.saved) return forget(one);
  one.keeping = writeKept(one);
  return one.keeping;
}

/** The computer turns off. What is still being moved or written is a part of the picture then. */
async function keepNow() {
  const one = doc;
  if (!system || !one) return;
  finishAll();
  // A large picture may just be on its way, without the last lines.
  await one.keeping;
  await keep(one);
}

/** Writes the layers that changed. A large picture takes longer, and then has longer pauses. */
async function writeKept(one) {
  one.isKeeping = true;
  one.isKept = true;
  finished.delete(one.number);
  const started = performance.now();
  const { mark } = one.picture.past;
  try {
    const { width, height, paper, active, layers } = one.picture;
    const files = {};
    const list = [];
    for (const { id, name, isShown, opacity, canvas } of layers) {
      const file = `${versionOf(canvas)}.png`;
      if (!one.there?.includes(file)) files[file] = await packLayer(canvas);
      // Somebody drew in the meantime, so this is not one moment any more.
      if (`${versionOf(canvas)}.png` !== file) return;
      list.push({ file, name, isShown, opacity, isActive: id === active });
    }
    const about = {
      path: one.path,
      fileMark: one.fileMark,
      name: one.name,
      width,
      height,
      paper,
      layers: list,
    };
    await keepDrawing(one.number, about, files);
    one.there = list.map(({ file }) => file);
    one.keptMark = mark;
    one.fails = false;
    keepFails = false;
  } catch ({ message }) {
    one.fails = true;
    if (!keepFails)
      notify(APP, 'Save your drawing soon', `It is not saved in case of a crash. ${message}`);
    keepFails = true;
  } finally {
    one.isKeeping = false;
    one.keptAt = Date.now();
    one.rest = Math.max(APART, (performance.now() - started) * 10);
    // It was saved or closed in the meantime.
    if (one !== doc || one.picture.past.mark === one.saved) forget(one);
    else if (!keepFails && one.keptMark !== one.picture.past.mark) keepSoon();
  }
}

/** A drawing whose folder was locked meanwhile is not kept anywhere, nor on a full disk. */
function lostDrawing() {
  if (!isEdited() || doc.keptMark === doc.picture.past.mark) return '';
  return doc.fails || isLockedAt(doc.path)
    ? `The changes to “${titleOf(doc)}” are not saved, and will be lost.`
    : '';
}

function forget(one) {
  clearTimeout(one.timer);
  if (!one.isKept || one.isKeeping) return;
  Object.assign(one, { isKept: false, there: null, keptMark: null });
  finished.add(one.number);
  forgetDrawing(one.number).catch(() => {});
}

/** Brings back what was not saved when the desktop stopped, or when its folder was locked. */
async function restore() {
  const kept = await keptDrawings().catch(() => []);
  const isOver = ({ number }) => finished.has(number);
  kept.filter(isOver).forEach(({ number }) => forgetDrawing(number).catch(() => {}));
  const left = kept.filter((one) => !isOver(one) && one.number !== doc?.number);
  const [list] = left.slice(-1);
  // There is one drawing at a time, so the others wait until the window closes.
  isWaiting = left.length > (doc ? 0 : 1);
  if (!list || doc) return;
  try {
    const { width, height, paper, path, fileMark, name, layers } = list;
    if (whyNoSize(width, height)) return;
    const pictures = await Promise.all(layers.map(({ file }) => keptLayer(list.number, file)));
    const picture = new Picture(width, height, typeof paper === 'string' ? paper : null);
    picture.layers = layers.map((layer, at) => {
      const { isShown = true, opacity = 1 } = layer;
      const made = picture.newLayer(String(layer.name).slice(0, 40), { isShown, opacity });
      made.ink.drawImage(pictures[at], 0, 0);
      settleInk(made.ink);
      pictures[at].close();
      return made;
    });
    picture.active = (
      picture.layers[layers.findIndex(({ isActive }) => isActive)] ??
      picture.layer ??
      picture.layers.at(-1)
    ).id;
    show(
      blank(picture, {
        number: list.number,
        path,
        fileMark,
        name: String(name),
        saved: -1,
        isKept: true,
      }),
    );
    keepSoon();
    notify(
      APP,
      'Your unsaved drawing has been restored',
      'Save it, or close it if you do not need it.',
    );
  } catch ({ message }) {
    notify(APP, 'Your unsaved drawing could not be opened', message);
  }
}

/* ---------- Changes ---------- */

let thumbTimer;
function thumbsSoon() {
  clearTimeout(thumbTimer);
  if (prefs.drawingLayers)
    thumbTimer = setTimeout(() => !hand && windows.has(APP) && paintThumbs(root()), 250);
}

function changed() {
  redraw();
  thumbsSoon();
  keepSoon();
}

/** Something that belongs to the whole picture. Its size may be another one afterwards. */
function change(work, { fits = false } = {}) {
  if (!doc) return;
  finishAll();
  const { width, height } = doc.picture;
  work(doc.picture);
  dropSheet();
  const isOther = doc.picture.width !== width || doc.picture.height !== height;
  changed();
  if (isOther || fits) showWhole();
  else refresh();
}

function travel(isBack) {
  if (!doc || hand) return;
  // What is not finished goes first.
  if (isBack && dropAll()) return redraw();
  finishAll();
  const { width, height } = doc.picture;
  if (!doc.picture.go(isBack)) return;
  desk.chosen = null;
  dropSheet();
  changed();
  if (doc.picture.width !== width || doc.picture.height !== height) showWhole();
  else refresh();
}

function say(text) {
  said = { text, tool: desk.tool };
  const node = $('.draw-options [data-key="hint"]');
  if (node) node.textContent = hint();
}

/* ---------- Files ---------- */

function inTurn(work) {
  const one = doc;
  const turn = one.work.catch(() => {}).then(() => work(one));
  one.work = turn;
  return turn;
}

/** Asks about a drawing that is not saved. Returns true when it can go. */
async function mayLeave() {
  const one = doc;
  // A file that is just being written is a moment away from being saved.
  await one?.work.catch(() => {});
  if (!isEdited()) return true;
  openWindow(APP);
  const choice = await askUser(
    doc.path ? `Save the changes to “${doc.name}”?` : 'Save this drawing?',
    doc.path
      ? 'Your changes will be lost if you do not save them.'
      : 'You can save it as a picture, or delete it.',
    [
      ['drop', doc.path ? 'Do Not Save' : 'Delete'],
      ['', 'Cancel'],
      ['save', 'Save'],
    ],
    APP,
  );
  if (doc !== one) return !doc;
  if (choice === 'save') return save();
  if (choice !== 'drop') return false;
  dropAll();
  doc.saved = doc.picture.past.mark;
  return true;
}

let isOpening = false;
function showPicture(path, image) {
  const { width, height } = image;
  const problem = whyNoSize(width, height);
  if (problem) throw new Error(`It is too large for Drawing. ${problem}`);
  const picture = new Picture(width, height, null);
  picture.layer.ink.drawImage(image, 0, 0);
  settleInk(picture.layer.ink);
  image.close?.();
  if (formatOf(path) === 'jpg' || isSolid(picture.layer)) picture.paper = '#ffffff';
  show(blank(picture, { path, fileMark: markOf(image), name: nameOf(path) }));
}

/** A picture that is open already is read again: another program may have changed its file. */
async function renew(one) {
  openWindow(APP);
  // What is just being written is ours.
  await one.work.catch(() => {});
  if (doc !== one || isEdited()) return;
  const image = await openPicture(one.path);
  if (doc === one && !isEdited() && markOf(image) !== one.fileMark) showPicture(one.path, image);
  else image.close?.();
}

async function open(path) {
  if (isOpening) return;
  isOpening = true;
  try {
    if (doc?.path === path && windows.has(APP)) return await renew(doc);
    if (!(await mayLeave())) return;
    showPicture(path, await openPicture(path));
  } catch ({ message }) {
    notify(APP, `“${nameOf(path)}” was not opened`, message);
  } finally {
    isOpening = false;
  }
}

async function openAsk() {
  const path = await chooseFile(
    lastFolder ?? picturesFolder().path,
    'Open a Picture',
    ({ is }) => is === 'picture',
  );
  if (!path) return;
  lastFolder = folderOf(path);
  open(path);
}

async function create(size, isClear) {
  if (await mayLeave()) show(fresh(size, isClear));
}

function saved(one, mark, path, fileMark) {
  Object.assign(one, { saved: mark, path, fileMark, name: nameOf(path) });
  lastFolder = folderOf(path);
  if (one.picture.past.mark === mark) forget(one);
  redraw();
  return true;
}

const MIXED =
  'Layers are merged into one picture in the file. They stay here until you close the window.';
let hasToldLayers = false;

async function store(one, asksWhere) {
  finishAll();
  const { picture } = one;
  const { mark } = picture.past;
  const isKnown = one.path && formatOf(one.path);
  if (isKnown && !asksWhere) {
    try {
      const fileMark = await overwritePicture(one.path, picture.flat().canvas, one.fileMark);
      return saved(one, mark, one.path, fileMark);
    } catch ({ message }) {
      const choice = await askUser(
        `“${one.name}” was not saved`,
        message,
        [
          ['', 'Cancel'],
          ['as', 'Save As…'],
        ],
        APP,
      );
      if (!choice) return false;
    }
  }
  const folder = one.path ? folderOf(one.path) : (lastFolder ?? picturesFolder().path);
  const target = await chooseTarget(
    folder,
    `${baseOf(titleOf(one))}.${formatOf(one.name) ?? 'png'}`,
    KINDS,
    {
      isExact: true,
    },
  );
  if (!target) return false;
  try {
    // When its file is gone, it is made anew under this name.
    const isSame = target.path === one.path && target.replaces;
    // Whoever chooses the same name wants to replace the file, whatever is in it now.
    const fileMark = isSame && (await overwritePicture(one.path, picture.flat().canvas));
    const path = isSame ? one.path : await createPicture(target, picture.flat().canvas);
    if (picture.layers.length > 1 && !hasToldLayers)
      notify(APP, `“${nameOf(path)}” has been saved`, MIXED);
    hasToldLayers ||= picture.layers.length > 1;
    return saved(one, mark, path, fileMark || (await markNow(path)));
  } catch ({ message }) {
    notify(APP, `“${target.name}” was not saved`, message);
    return false;
  }
}

const save = (asksWhere = false) =>
  doc ? inTurn((one) => store(one, asksWhere)) : Promise.resolve(false);

function holdWindow() {
  if (!isEdited()) return false;
  mayLeave().then((may) => may && closeWindow(APP));
  return true;
}

/* ---------- The clipboard ---------- */

/** The last copy, for a paste in the prototype, where a page may not read the clipboard. */
let ownCopy = null;

async function copy() {
  if (!doc) return;
  const { canvas } = whatToCopy();
  ownCopy = canvas;
  try {
    const file = await fileOf(canvas, 'png');
    if (system) await call('capture.copy', await packed(file));
    else await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
    say(desk.chosen ? 'Copied' : 'The whole picture has been copied');
  } catch ({ message }) {
    if (system) notify(APP, 'Copy', message);
  }
}

async function paste(file) {
  if (!doc) return;
  let source;
  try {
    source = file ? await createImageBitmap(file) : ownCopy;
  } catch {
    return notify(APP, 'Paste', 'This picture cannot be read.');
  }
  if (!source) return;
  const { width, height } = source;
  if (whyNoSize(width, height)) return notify(APP, 'Paste', whyNoSize(width, height));
  const { picture } = doc;
  // Into an empty new drawing a picture comes with its own size.
  if (!doc.path && picture.past.mark === 0 && !desk.chosen) {
    if (width > picture.width || height > picture.height)
      picture.setRoom(Math.max(width, picture.width), Math.max(height, picture.height), 0, 0);
    dropSheet();
    redraw();
    showWhole();
  }
  const sheet = makeSheet(width, height);
  sheet.ink.drawImage(source, 0, 0);
  settleInk(sheet.ink);
  if (source !== ownCopy) source.close?.();
  putIn(sheet);
  redraw();
}

/* ---------- The window ---------- */

function render() {
  if (!doc) {
    doc = fresh();
    view.picture = doc.picture;
    view.isNew = true;
    say('');
  }
  const { picture } = doc;
  const { width, height, past } = picture;
  const edited = isEdited();
  const about = [doc.path && folderName(folderOf(doc.path)), edited && 'Edited'];
  return {
    className: 'drawing',
    title: 'Drawing',
    heading: `<div class="title"><b dir="auto">${esc(titleOf(doc))}</b><small>${esc(about.filter(Boolean).join(' — '))}</small></div>`,
    page: 'drawing',
    tools:
      toolGroup([
        {
          action: 'drawing:go',
          value: 'undo',
          label: 'Undo',
          icon: 'undo',
          disabled: !past.canUndo,
        },
        {
          action: 'drawing:go',
          value: 'redo',
          label: 'Redo',
          icon: 'redo',
          disabled: !past.canRedo,
        },
      ]) +
      toolGroup([
        { action: 'drawing:new', label: 'New', icon: 'compose' },
        { action: 'drawing:open-ask', label: 'Open', icon: 'documents' },
        { action: 'drawing:save', label: 'Save', icon: 'downloads' },
      ]) +
      toolGroup([
        {
          action: 'drawing:layers',
          label: 'Layers',
          icon: 'layers',
          pressed: prefs.drawingLayers,
        },
      ]),
    body: `<div class="draw" data-key="draw">${toolBox()}<section data-key="middle">${optionBar(hint())}<div class="draw-stage" data-key="stage" dir="ltr" data-tool="${desk.tool}"><div class="draw-room" data-key="room"><div class="draw-size" style="${boxStyle()}"></div></div></div>${colorBar()}</section>${prefs.drawingLayers ? layerPanel(picture.room) : ''}</div>`,
    footer: `<div class="status draw-status"><bdi dir="ltr">${numberText(width)} × ${numberText(height)}</bdi><button ${on('drawing:grid-next')} aria-pressed="${Boolean(prefs.drawingGrid)}">${prefs.drawingGrid ? `Grid ${prefs.drawingGrid}` : 'Grid'}</button><button ${on('drawing:ruler')} aria-pressed="${Boolean(desk.ruler)}">Ruler</button><span class="grow"></span><button ${on('drawing:zoom', '-1')} aria-label="Zoom out" title="Zoom out">−</button><button ${on('drawing:zoom', 'whole')} data-zoom title="Show the whole picture">${zoomText()}</button><button ${on('drawing:zoom', '1')} aria-label="Zoom in" title="Zoom in">+</button></div>`,
    ready(element) {
      element.toggleAttribute('data-edited', edited);
      attach(element);
      listenTo(element);
      if (wantsThumbs(element)) thumbsSoon();
    },
  };
}
const zoomText = () => `${numberText(Math.round(view.zoom * 100))}%`;

const menus = () => {
  const isOpen = windows.has(APP) && Boolean(doc);
  const row = (label, action, value = '', keys = '', more = {}) =>
    item(label, action, value, { keys, disabled: !isOpen, ...more });
  const hasChosen = isOpen && Boolean(desk.chosen);
  const past = doc?.picture.past;
  return {
    edits: isOpen
      ? [
          ...(past.canUndo || hasChosen || isUnfinished() ? ['undo'] : []),
          ...(past.canRedo ? ['redo'] : []),
          ...(hasChosen ? ['cut', 'delete'] : []),
          ...['copy', 'paste', 'selectAll'],
        ]
      : [],
    File:
      item('New…', 'drawing:new', '', { keys: '⌘N', icon: 'compose' }) +
      item('Open…', 'drawing:open-ask', '', { keys: '⌘O' }) +
      line +
      row('Save', 'drawing:save', '', '⌘S') +
      row('Save As…', 'drawing:save-as', '', '⇧⌘S'),
    View:
      row('Zoom In', 'drawing:zoom', '1', '⌘+') +
      row('Zoom Out', 'drawing:zoom', '-1', '⌘-') +
      row('Actual Size', 'drawing:zoom', 'full', '⌘0') +
      row('Whole Picture', 'drawing:zoom', 'whole', '⌘9') +
      line +
      GRIDS.map((size) =>
        item(size ? `Grid of ${size}` : 'No Grid', 'drawing:grid', size, {
          checked: prefs.drawingGrid === size,
        }),
      ).join('') +
      line +
      row('Ruler', 'drawing:ruler', '', '⌘R', { checked: Boolean(desk.ruler) }) +
      item('Layers', 'drawing:layers', '', { keys: '⌘L', checked: prefs.drawingLayers }),
    beforeView: {
      Image:
        row('Resize Picture…', 'drawing:scale', '', '⌥⌘I') +
        row('Resize Canvas…', 'drawing:room', '', '⌥⌘C') +
        row('Crop to Selection', 'drawing:crop', '', '⌘K', { disabled: !hasChosen }) +
        line +
        row('Turn Left', 'drawing:turn', 'left', '', { icon: 'turnLeft' }) +
        row('Turn Right', 'drawing:turn', 'right', '', { icon: 'turnRight' }) +
        row('Mirror Left and Right', 'drawing:turn', 'across', '', { icon: 'flip' }) +
        row('Mirror Top and Bottom', 'drawing:turn', 'upright') +
        line +
        row('Transparent Background', 'drawing:paper', '', '', {
          checked: isOpen && !doc.picture.paper,
        }),
    },
  };
};

/* ---------- Pen, mouse and fingers ---------- */

/** What is going on with a button or a finger down: { id, move, end, cancel }. */
let hand = null;
const fingers = new Map();
let pinch = null;

const ring = Object.assign(document.createElement('i'), { className: 'draw-ring' });
ring.dataset.extra = 'ring';

/** A circle as large as the brush. Very small and very large ones would not help. */
function placeRing(event) {
  const size = (desk.size[sizeKind(desk.tool)] ?? 0) * view.zoom;
  const isWanted =
    ['pencil', 'brush', 'marker', 'eraser'].includes(desk.tool) &&
    size > 5 &&
    event?.pointerType !== 'touch' &&
    !rulerPart(placeAt(event));
  ring.hidden = !isWanted;
  if (!isWanted) return;
  const box = theRoom().getBoundingClientRect();
  ring.style.width = ring.style.height = `${size}px`;
  ring.style.transform = `translate(${event.clientX - box.left - size / 2}px, ${event.clientY - box.top - size / 2}px)`;
}

const cursors = {
  ...{ nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' },
  ...{ n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', move: 'move' },
};
function setCursor(event) {
  const part = rulerPart(placeAt(event));
  const wanted = part ? (part === 'turn' ? 'grab' : 'move') : cursors[handleAt(event)];
  theRoom().style.cursor = wanted ?? '';
}

const isScrollBar = (event) => {
  const room = theRoom();
  const box = room.getBoundingClientRect();
  return (
    event.clientX - box.left >= room.clientWidth || event.clientY - box.top >= room.clientHeight
  );
};

/** With the middle button or the space bar the picture is moved around. */
function startMoving(event) {
  const room = theRoom();
  const [x, y] = [room.scrollLeft + event.clientX, room.scrollTop + event.clientY];
  return {
    move(one) {
      room.scrollLeft = x - one.clientX;
      room.scrollTop = y - one.clientY;
    },
    end() {},
    cancel() {},
  };
}

function letGo(way) {
  const mine = hand;
  hand = null;
  mine?.[way]();
}

/** Two fingers move the picture and make it larger. */
function startPinch() {
  letGo('cancel');
  const [one, other] = [...fingers.values()];
  pinch = { far: Math.hypot(one.x - other.x, one.y - other.y), zoom: view.zoom };
  pinch.middle = { clientX: (one.x + other.x) / 2, clientY: (one.y + other.y) / 2 };
}
function movePinch() {
  const [one, other] = [...fingers.values()];
  const middle = { clientX: (one.x + other.x) / 2, clientY: (one.y + other.y) / 2 };
  const room = theRoom();
  room.scrollLeft -= middle.clientX - pinch.middle.clientX;
  room.scrollTop -= middle.clientY - pinch.middle.clientY;
  pinch.middle = middle;
  setZoom((pinch.zoom * Math.hypot(one.x - other.x, one.y - other.y)) / pinch.far, middle);
}

let spaceIsDown = false;

function onDown(event) {
  if (!doc || isScrollBar(event)) return;
  if (event.pointerType === 'touch') {
    // A hand that rests on the display is no pen.
    if (hand?.isPen) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (fingers.size === 2) return startPinch();
    if (fingers.size > 2) return;
  }
  if (hand) return;
  const isPen = event.pointerType === 'pen';
  if (isPen && !desk.hasPen) {
    desk.hasPen = true;
    redraw();
  }
  // The focus goes from a number to the picture, so keys mean tools again.
  document.activeElement?.closest?.('.draw')?.contains(document.activeElement) &&
    !document.activeElement.matches('.draw-field') &&
    document.activeElement.blur();
  if (!document.activeElement?.matches('.draw-field')) event.preventDefault();
  const moves = event.button === 1 || spaceIsDown;
  if (!moves && ![0, 2, 5].includes(event.button)) return;
  const made = moves ? startMoving(event) : begin(event);
  if (!made) return;
  hand = { ...made, id: event.pointerId, isPen };
  theRoom().setPointerCapture(event.pointerId);
}

function onMove(event) {
  if (!doc || !theRoom()) return;
  if (fingers.has(event.pointerId))
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pinch) return movePinch();
  placeRing(event);
  if (hand?.id === event.pointerId) return hand.move(event);
  if (hand || event.buttons) return;
  setCursor(event);
  hover(event);
}

function onUp(event) {
  fingers.delete(event.pointerId);
  if (pinch) {
    if (!fingers.size) pinch = null;
    return;
  }
  if (hand?.id !== event.pointerId) return;
  letGo(event.type === 'pointerup' ? 'end' : 'cancel');
}

const listened = new WeakSet();
function listenTo(element) {
  const stage = $('.draw-stage', element);
  const room = $('.draw-room', element);
  if (!room || listened.has(room)) return;
  listened.add(room);
  stage.append(ring);
  ring.hidden = true;
  room.addEventListener('pointerdown', onDown);
  room.addEventListener('pointermove', onMove);
  room.addEventListener('pointerup', onUp);
  room.addEventListener('pointercancel', onUp);
  room.addEventListener('pointerleave', () => (ring.hidden = true));
  room.addEventListener('dblclick', () => isUnfinished() && finishShape());
  room.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom(view.zoom * Math.exp(-event.deltaY / 400), event);
    },
    { passive: false },
  );
  // The text field stays where it was put.
  room.addEventListener('scroll', () => $('.draw-field') && finishAll());
}

/* ---------- Keys ---------- */

/** Habits from Windows and Linux. The menus show the keys with ⌘. */
const controlKeys = {
  KeyZ: ['drawing:go', 'undo', 'redo'],
  KeyY: ['drawing:go', 'redo'],
  KeyN: ['drawing:new', ''],
  KeyO: ['drawing:open-ask', ''],
  KeyA: ['drawing:all', ''],
  KeyC: ['drawing:copy', ''],
  KeyX: ['drawing:cut', ''],
  Equal: ['drawing:zoom', '1'],
  Minus: ['drawing:zoom', '-1'],
  Digit0: ['drawing:zoom', 'full'],
};
const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const byLetter = Object.fromEntries(
  Object.entries(tools).map(([id, [, , letter]]) => [`Key${letter}`, id]),
);

function onKey(event) {
  if (getActive() !== APP || !doc || !windows.has(APP) || somethingIsOnTop() || layerIsOpen())
    return;
  if (event.defaultPrevented || document.body.matches('.locked, .overview')) return;
  const { code, key, ctrlKey, metaKey, altKey, shiftKey, target } = event;
  if (target.closest?.('textarea, input:not([type="range"]), select')) return;
  const run = (work) => (event.preventDefault(), work());
  if (ctrlKey && !metaKey && !altKey) {
    if (code === 'KeyS') return run(() => event.repeat || save(shiftKey));
    const [action, value, shifted] = controlKeys[code] ?? [];
    if (action) run(() => runAction(action, shiftKey && shifted ? shifted : value));
    return;
  }
  if (ctrlKey || metaKey || altKey) return;
  if (code === 'Space' && !target.closest?.('button'))
    return run(() => ((spaceIsDown = true), (theRoom().style.cursor = 'grab')));
  if (arrows[key] && !target.closest?.('input')) {
    const [x, y] = arrows[key].map((way) => way * (shiftKey ? 10 : 1));
    if (nudge(x, y)) event.preventDefault();
    return;
  }
  if (key === 'Escape') return void ((dropAll() || desk.chosen) && run(redraw));
  if (key === 'Enter' && !target.closest?.('button'))
    return run(() => (isUnfinished() ? finishShape() : settleChosen()));
  if (key === 'Delete' || key === 'Backspace') return run(eraseWhatIsChosen);
  if (code === 'BracketLeft' || code === 'BracketRight') {
    const size = desk.size[sizeKind(desk.tool)];
    if (!size) return;
    const step = Math.max(1, Math.round(size * 0.15)) * (code === 'BracketLeft' ? -1 : 1);
    return run(() => (setValue('size', size + step), rememberDesk(), redraw()));
  }
  if (code === 'KeyX' && !event.repeat) return run(() => runAction('drawing:swap'));
  if (byLetter[code] && !shiftKey) run(() => runAction('drawing:tool', byLetter[code]));
}

/* ---------- Settings that stay ---------- */

const KEPT = ['tool', 'colors', 'size', 'opacity', 'soft', 'tolerance', 'inside', 'font'];
let deskTimer;
function rememberDesk() {
  clearTimeout(deskTimer);
  deskTimer = setTimeout(() => {
    const all = Object.fromEntries(KEPT.map((name) => [name, desk[name]]));
    setPref('drawingDesk', structuredClone({ ...all, usesPressure: desk.usesPressure }));
  }, 600);
}
function recallDesk() {
  const old = prefs.drawingDesk;
  if (!old) return;
  const numbers = (mine, theirs) =>
    Object.fromEntries(
      Object.entries(mine).map(([id, value]) => [
        id,
        typeof theirs?.[id] === typeof value ? theirs[id] : value,
      ]),
    );
  for (const name of ['size', 'opacity', 'soft', 'font'])
    desk[name] = numbers(desk[name], old[name]);
  if (tools[old.tool]) desk.tool = old.tool;
  if (old.colors?.length === 2) desk.colors = [...old.colors];
  Object.assign(desk, numbers({ tolerance: 15, usesPressure: true }, old));
  if (['line', 'full', 'both'].includes(old.inside)) desk.inside = old.inside;
}

/** A choice for the tools: draws the controls again and remembers it. */
const choose = (work) => (value) => {
  work(value);
  rememberDesk();
  dressField();
  if (windows.has(APP)) redraw();
};

function layerChange(work) {
  return (value) => change((picture) => work(picture, value));
}

const actions = {
  'drawing:open': open,
  'drawing:open-ask': openAsk,
  'drawing:new': () => {
    openWindow(APP);
    askNew([screen.width, screen.height].map((side) => Math.round(side * devicePixelRatio)));
  },
  'drawing:save': () => save(),
  'drawing:save-as': () => save(true),
  'drawing:go': (way) => travel(way === 'undo'),
  'drawing:tool': choose(chooseTool),
  'drawing:color': choose((color) => (desk.colors[0] = color)),
  'drawing:swap': choose(() => desk.colors.reverse()),
  'drawing:mix': (which) => openMixer(Number(which)),
  'drawing:color-drop': (color) => {
    dropColor(color);
    redraw();
  },
  'drawing:color-second': choose((color) => (desk.colors[1] = color)),
  'drawing:inside': choose((way) => (desk.inside = way)),
  'drawing:font': choose((family) => Object.assign(desk.font, { family, own: '', weight: 0 })),
  'drawing:style': choose((style) => {
    desk.font[style] = !desk.font[style];
    // Bold and not bold are two thicknesses of every font.
    if (style === 'bold') desk.font.weight = 0;
  }),
  'drawing:pressure': choose(() => (desk.usesPressure = !desk.usesPressure)),
  'drawing:zoom': (way) => {
    if (!doc) return;
    if (way === 'full') setZoom(1);
    else if (way === 'whole') setZoom(wholeZoom());
    else stepZoom(Number(way));
  },
  'drawing:grid': (size) => {
    setPref('drawingGrid', Number(size));
    view.grid = prefs.drawingGrid;
    refresh();
    redraw();
  },
  'drawing:grid-next': () => {
    const next = GRIDS[(GRIDS.indexOf(prefs.drawingGrid) + 1) % GRIDS.length];
    runAction('drawing:grid', next);
    if (next && next * view.zoom < 5) say('Zoom in to see this grid');
  },
  'drawing:ruler': () => {
    if (!doc) return;
    toggleRuler();
    redraw();
    if (desk.ruler) say('Draw along its upper edge. Drag it to move it, and its button to turn it');
  },
  'drawing:layers': () => {
    setPref('drawingLayers', !prefs.drawingLayers);
    redraw();
    thumbsSoon();
  },
  'drawing:layer': (id) => {
    if (!doc || doc.picture.active === Number(id)) return;
    finishAll();
    doc.picture.active = Number(id);
    redraw();
    thumbsSoon();
  },
  'drawing:layer-show': layerChange((picture, id) => {
    const layer = picture.layers.find((one) => one.id === Number(id));
    picture.changeLayer(layer.id, { isShown: !layer.isShown });
  }),
  'drawing:layer-add': layerChange((picture) => picture.canAdd && picture.addLayer()),
  'drawing:layer-copy': layerChange(
    (picture) => picture.canAdd && picture.copyLayer(t(`Copy of ${layerName(picture.layer.name)}`)),
  ),
  'drawing:layer-drop': layerChange((picture) => picture.removeLayer()),
  'drawing:layer-merge': layerChange((picture) => picture.mergeDown()),
  'drawing:layer-move': layerChange((picture, step) =>
    picture.moveLayer(picture.layers.indexOf(picture.layer) + Number(step)),
  ),
  'drawing:turn': (how) => {
    if (!doc) return;
    if (turnChosen(how)) return redraw();
    change((picture) => picture.turn(how), { fits: how === 'left' || how === 'right' });
  },
  'drawing:crop': () => {
    if (!doc || !desk.chosen) return;
    const { part } = desk.chosen;
    change((picture) => {
      const [left, top] = [Math.max(0, part[0]), Math.max(0, part[1])];
      const right = Math.min(picture.width, part[0] + part[2]);
      const bottom = Math.min(picture.height, part[1] + part[3]);
      if (right > left && bottom > top) picture.setRoom(right - left, bottom - top, -left, -top);
    });
  },
  'drawing:erase': eraseWhatIsChosen,
  'drawing:all': () => doc && chooseAll(),
  'drawing:copy': copy,
  'drawing:cut': async () => {
    if (!desk.chosen) return;
    await copy();
    eraseWhatIsChosen();
  },
  'drawing:scale': () => {
    if (!doc) return;
    finishAll();
    askScale();
  },
  'drawing:room': () => {
    if (!doc) return;
    finishAll();
    askRoom();
  },
  'drawing:paper': () => change((picture) => picture.setPaper(picture.paper ? null : '#ffffff')),
};

const isTyping = (target) => target?.matches?.('input, textarea, select, [contenteditable]');
const isMine = (event) => doc && getActive() === APP && !layerIsOpen() && !isTyping(event.target);

function listen() {
  document.addEventListener('input', (event) => {
    const { target } = event;
    followSize(event);
    if (target.matches?.('.draw-options [data-draw], .draw-options [data-draw-number]')) {
      followSlider(target);
      dressField();
      rememberDesk();
    } else if (target.matches?.('[data-layer-opacity]') && doc) {
      target.style.setProperty('--value', `${target.value}%`);
      // It is shown at once, and becomes a step when the slider is let go.
      const { layer } = doc.picture;
      doc.opacityBefore ??= layer.opacity;
      layer.opacity = target.value / 100;
      refresh();
    }
  });
  document.addEventListener('change', ({ target }) => {
    if (target.matches?.('[data-draw-number]')) redraw();
    if (!target.matches?.('[data-layer-opacity]') || !doc) return;
    const { layer } = doc.picture;
    const { opacity } = layer;
    layer.opacity = doc.opacityBefore ?? opacity;
    doc.opacityBefore = undefined;
    change((picture) => picture.changeLayer(layer.id, { opacity }));
  });
  document.addEventListener('dblclick', ({ target }) => {
    const row = target.closest?.('.draw-layer');
    if (row && doc) renameLayer(Number(row.dataset.value));
  });
  // The right button draws with the second color.
  document.addEventListener(
    'contextmenu',
    (event) => {
      if (!event.target.closest?.('.draw-room')) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  addContextMenu(
    '.draw-swatch[data-color]',
    ({ dataset: { color } }) =>
      item('Use for Lines', 'drawing:color', color) +
      item('Use as Second Color', 'drawing:color-second', color) +
      (palette.includes(color)
        ? ''
        : line + item('Remove from the Palette', 'drawing:color-drop', color, { icon: 'trash' })),
  );
  document.addEventListener('edit', (event) => {
    if (!isMine(event)) return;
    const { detail } = event;
    const run = {
      undo: () => travel(true),
      redo: () => travel(false),
      cut: () => runAction('drawing:cut'),
      copy,
      delete: eraseWhatIsChosen,
      selectAll: chooseAll,
    }[detail];
    if (run) {
      event.preventDefault();
      run();
    } else if (detail === 'paste' && !system && ownCopy) {
      event.preventDefault();
      paste(null);
    }
  });
  document.addEventListener('paste', (event) => {
    if (!isMine(event)) return;
    const file = [...(event.clipboardData?.files ?? [])].find(({ type }) => /^image\//.test(type));
    if (!file && !(ownCopy && !system)) return;
    event.preventDefault();
    paste(file);
  });
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', ({ code }) => {
    if (code !== 'Space' || !spaceIsDown) return;
    spaceIsDown = false;
    if (theRoom()) theRoom().style.cursor = '';
  });
}

function renameLayer(id) {
  const layer = doc.picture.layers.find((one) => one.id === id);
  const label = $(`.draw-layer[data-value="${id}"] span`);
  if (!layer || !label) return;
  const field = Object.assign(document.createElement('input'), {
    ...{ value: layerName(layer.name), maxLength: 40, className: 'draw-rename', dir: 'auto' },
  });
  field.setAttribute('aria-label', 'Name of the layer');
  field.dataset.extra = 'name';
  let isDone = false;
  const done = (keeps) => {
    if (isDone) return;
    isDone = true;
    const name = field.value.trim();
    field.remove();
    if (keeps && name && name !== layerName(layer.name))
      change((picture) => picture.changeLayer(id, { name }));
  };
  field.addEventListener('blur', () => done(true));
  field.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') done(true);
    if (event.key === 'Escape') done(false);
  });
  label.closest('li').append(field);
  field.select();
}

function onWindows() {
  if (windows.has(APP) || !doc) return;
  // A closed window has nothing unsaved, and the memory is for others.
  const old = doc;
  desk.chosen = null;
  desk.ruler = null;
  doc = null;
  forget(old);
  detach();
  dropSheet();
  ownCopy = null;
  if (isWaiting) restore();
}

export const drawing = {
  render,
  menus,
  submit(form) {
    if (form.matches('.draw-mixer')) {
      useMixed(form);
      rememberDesk();
      dressField();
      return redraw();
    }
    const wish = readSize(form);
    if (!wish) return;
    const { kind, width, height, isClear, isSharp, place } = wish;
    if (kind === 'new') return create([width, height], isClear);
    change((picture) => {
      const isSame = width === picture.width && height === picture.height;
      if (isSame) return;
      if (kind === 'scale') return picture.scaleTo(width, height, isSharp);
      const left = Math.round(((width - picture.width) * (place % 3)) / 2);
      const top = Math.round(((height - picture.height) * Math.floor(place / 3)) / 2);
      picture.setRoom(width, height, left, top);
    });
  },
  init() {
    recallDesk();
    useFontPanel(APP, {
      title: 'For the next text on the picture',
      ...{ least: 8, most: 48, size: 24, takes: ['spacing'] },
      read: textLook,
      write: choose(setTextLook),
    });
    setListeners({ changed, say, draw: () => windows.has(APP) && redraw() });
    Object.assign(view, {
      grid: prefs.drawingGrid,
      paintAbove,
      whenZoomed() {
        const node = $('.draw-status [data-zoom]');
        if (node) node.textContent = zoomText();
        if (!isShape(desk.tool)) ring.hidden = true;
      },
    });
    registerActions(actions);
    guardClose(APP, holdWindow);
    onWindowsChange(onWindows);
    listen();
    beforeEnd(keepNow);
    beforeLoss(lostDrawing);
    restore();
    onSystem('vault', ({ opened }) => {
      if (!opened) return;
      restore();
      if (doc?.path?.startsWith(`${opened}/`) && isEdited()) keepSoon();
    });
  },
};
