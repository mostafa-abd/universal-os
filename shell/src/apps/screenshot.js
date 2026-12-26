/**
 * Screenshot: takes pictures and recordings of the screen (see shell/capture.js), and draws on
 * the pictures. A picture that was only copied can be changed too, and is copied again then.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { isRightToLeft } from '../core/lines.js';
import { between, colors, drawStep, Steps, textSize } from '../core/marks.js';
import { beforeEnd, prefs } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { thumbnail } from '../art/wallpapers.js';
import { forgetDrawing, keepDrawing, packLayer } from '../data/drawing-files.js';
import { fileUrl, findHome } from '../data/home-files.js';
import { markNow } from '../data/picture-files.js';
import { placeOfKind } from '../data/places.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import {
  closeWindow,
  guardClose,
  isSeen,
  onWindowsChange,
  openWindow,
  renderWindow,
  windows,
} from '../shell/windows.js';
import { askUser } from './editor-dialogs.js';
import { dressMark, lettersTool } from './mark-letters.js';
import { toolGroup } from './ui.js';

const APP = 'screenshot';
/** The name the bridge has for a picture that is only in the clipboard. */
const COPIED = ':copied';
const SAMPLE = ':sample';
const MOST_RECENT = 12;

const tools = [
  ['arrow', 'Arrow', 'arrow'],
  ['box', 'Box', 'box'],
  ['pen', 'Pen', 'pen'],
  ['text', 'Text', 'letters'],
  ['blur', 'Hide a part', 'mosaic'],
  ['crop', 'Cut out a part', 'crop'],
];

/**
 * The picture that is open: { path, name, image, steps, canvas, still, fileMark, kept }. `kept` is the
 * number under which the computer keeps it, see `keepMarks`.
 */
let open = null;
let recent = [];
let tool = 'arrow';
let color = colors[0];
let problem = '';
/** What is being drawn just now. */
let live = null;
let wasHere = false;

const fail = ({ message }) => notify(APP, 'The action failed', message);
const nameOf = (path) =>
  path === COPIED ? 'Copied picture' : path === SAMPLE ? 'Sample picture' : path.split('/').at(-1);

/* ---------- Opening and keeping ---------- */

async function read(path) {
  const image = new Image();
  image.src =
    path === SAMPLE
      ? thumbnail(prefs.wallpaper)
      : `data:image/png;base64,${await call('capture.read', path)}`;
  await image.decode();
  return image;
}

async function show(path) {
  if (open) finishText();
  if (open?.steps.isChanged && !(await mayLeave())) return;
  letGo();
  problem = '';
  openWindow(APP);
  try {
    const fileMark = isFile(path) ? await markNow(path) : null;
    const image = await read(path);
    const canvas = document.createElement('canvas');
    canvas.dataset.extra = 'picture';
    listen(canvas);
    open = { path, name: nameOf(path), image, steps: new Steps(), canvas, still: null, fileMark };
    redraw();
  } catch ({ message }) {
    problem = message;
  }
  renderWindow(APP);
}

/** The whole picture with everything on it, as text for the bridge. */
async function pack() {
  finishText();
  const blob = await new Promise((done) => open.canvas.toBlob(done, 'image/png'));
  const reader = new FileReader();
  await new Promise((done, stop) => {
    Object.assign(reader, { onload: done, onerror: stop });
    reader.readAsDataURL(blob);
  });
  return reader.result.split(',')[1];
}

async function save() {
  finishText();
  const mine = open;
  const { last } = mine.steps;
  try {
    const picture = await pack();
    if (mine.path === SAMPLE) return notify(APP, mine.name, 'The sample cannot be saved.');
    await call('capture.save', mine.path, picture);
    mine.steps.keep(last);
    if (isFile(mine.path)) mine.fileMark = await markNow(mine.path);
    if (!mine.steps.isChanged) forgetMarks(mine);
    renderWindow(APP);
    return !mine.steps.isChanged;
  } catch (error) {
    fail(error);
  }
  return false;
}

async function copy() {
  try {
    if (open.path === SAMPLE) throw new Error('A browser cannot copy it for other apps.');
    await call('capture.copy', await pack());
    notify(APP, 'Copied', 'The picture can now be pasted in any app.');
  } catch (error) {
    fail(error);
  }
}

async function remove() {
  const { path } = open;
  if (path === SAMPLE) return leave();
  try {
    if (path !== COPIED) await call('files.trash', path);
    leave();
  } catch (error) {
    fail(error);
  }
}

/** Back to the start, where the last pictures are. */
function leave() {
  letGo();
  look();
  renderWindow(APP);
}

/* ---------- What is not saved when the computer turns off ---------- */

const isFile = (path) => ![COPIED, SAMPLE].includes(path);

/**
 * The picture with what is on it waits in Drawing, as every other drawing that was not saved. The
 * file may have older marks of ours already, and a copied picture is in no file at all, so the marks
 * alone would not be enough.
 */
async function keepMarks() {
  if (!system || !open) return;
  finishText();
  const mine = open;
  if (!mine.steps.isChanged || mine.path === SAMPLE) return;
  mine.kept ??= Date.now();
  const { path, name, canvas, fileMark, kept } = mine;
  const { width, height } = canvas;
  const file = `${kept}-1.png`;
  const about = {
    path: isFile(path) ? path : null,
    ...{ fileMark, width, height, paper: null, name: isFile(path) ? name : t(name) },
    layers: [{ file, name: 'Layer 1', isShown: true, opacity: 1, isActive: true }],
  };
  await keepDrawing(kept, about, { [file]: await packLayer(canvas) });
}

/** The computer stayed on after all, and the marks were saved here or are not wanted. */
function forgetMarks(mine) {
  if (!mine?.kept) return;
  forgetDrawing(mine.kept).catch(() => {});
  mine.kept = null;
}

function letGo() {
  forgetMarks(open);
  open = live = null;
}

async function mayLeave() {
  const choice = await askUser(
    `Save your drawing on “${open.name}”?`,
    'Your changes will be lost if you do not save them.',
    [
      ['drop', 'Do Not Save'],
      ['', 'Cancel'],
      ['save', 'Save'],
    ],
    APP,
  );
  return choice === 'save' ? save() : choice === 'drop';
}

function holdWindow() {
  if (open) finishText();
  if (!open?.steps.isChanged) return false;
  mayLeave().then((may) => {
    if (!may) return;
    letGo();
    closeWindow(APP);
  });
  return true;
}

async function look() {
  const folder = placeOfKind('screenshots');
  try {
    if (!system) throw new Error('There are no files');
    const [list] = await Promise.all([call('files.list', folder), findHome()]);
    recent = list
      .filter(({ name }) => /\.png$/i.test(name))
      .toSorted((a, b) => (b.modified ?? 0) - (a.modified ?? 0))
      .slice(0, MOST_RECENT)
      .map(({ name }) => `${folder}/${name}`);
  } catch {
    // The folder comes with the first picture.
    recent = system ? [] : [SAMPLE];
  }
  if (!open) renderWindow(APP);
}

/* ---------- Drawing ---------- */

/** One point of the page in dots of the picture. */
const unitOf = ({ image }) => (image.width > 2600 ? 2 : Math.max(1, devicePixelRatio));

/** Draws everything again. While something is drawn, what is below it comes from `still`. */
function redraw() {
  const { image, steps, canvas } = open;
  const size = [image.width, image.height];
  const [x, y, width, height] = steps.cut(...size);
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  const ink = canvas.getContext('2d');
  ink.setTransform(1, 0, 0, 1, 0, 0);
  if (live && open.still) ink.drawImage(open.still, 0, 0);
  else {
    // A part to hide takes what is in the canvas, so that one has the size of the whole picture.
    const whole = Object.assign(document.createElement('canvas'), {
      width: size[0],
      height: size[1],
    });
    const all = whole.getContext('2d');
    all.drawImage(image, 0, 0);
    for (const step of steps.done) drawStep(all, step, [0, 0, ...size]);
    ink.clearRect(0, 0, width, height);
    ink.drawImage(whole, -x, -y);
  }
  if (!live) return;
  if (live.tool === 'crop')
    return drawCut(ink, between(live.points[0], live.points.at(-1), [x, y, width, height]), x, y);
  if (live.tool === 'blur') {
    const [left, top, wide, high] = between(live.points[0], live.points.at(-1), [
      x,
      y,
      width,
      height,
    ]);
    return drawStep(
      ink,
      {
        ...live,
        points: [
          [left - x, top - y],
          [left - x + wide, top - y + high],
        ],
      },
      [0, 0, width, height],
    );
  }
  ink.translate(-x, -y);
  drawStep(ink, live, [x, y, width, height]);
}

/** What is left out gets dark. */
function drawCut(ink, [left, top, wide, high], x, y) {
  const { width, height } = ink.canvas;
  ink.beginPath();
  ink.rect(0, 0, width, height);
  ink.rect(left - x, top - y, wide, high);
  ink.fillStyle = '#0009';
  ink.fill('evenodd');
  ink.strokeStyle = '#fff';
  ink.lineWidth = unitOf(open);
  ink.strokeRect(left - x, top - y, wide, high);
}

function placeOn(canvas, { clientX, clientY }) {
  const box = canvas.getBoundingClientRect();
  const [x, y] = open.steps.cut(open.image.width, open.image.height);
  return [
    x + ((clientX - box.left) / box.width) * canvas.width,
    y + ((clientY - box.top) / box.height) * canvas.height,
  ];
}

function listen(canvas) {
  let frame = 0;
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button) return;
    if (finishText()) return;
    const point = placeOn(canvas, event);
    if (tool === 'text') return startText(event, point);
    canvas.setPointerCapture(event.pointerId);
    open.still = Object.assign(document.createElement('canvas'), {
      width: canvas.width,
      height: canvas.height,
    });
    open.still.getContext('2d').drawImage(canvas, 0, 0);
    live = { tool, color, unit: unitOf(open), points: [point] };
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!live) return;
    const point = placeOn(canvas, event);
    if (tool === 'pen') live.points.push(point);
    else live.points[1] = point;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => live && redraw());
  });
  const end = () => {
    if (!live) return;
    cancelAnimationFrame(frame);
    const step = live;
    live = open.still = null;
    const [first, last] = [step.points[0], step.points.at(-1)];
    const size = Math.hypot(last[0] - first[0], last[1] - first[1]) / step.unit;
    if (step.tool === 'crop') {
      const cut = open.steps.cut(open.image.width, open.image.height);
      step.area = between(first, last, cut);
      if (step.area[2] >= 16 && step.area[3] >= 16) open.steps.add(step);
    } else if (step.tool === 'pen' || size > 5) open.steps.add(step);
    redraw();
    renderWindow(APP);
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
}

/* ---------- Text ---------- */

/** Text is written in a real field, so every keyboard and language works. */
function startText({ clientX, clientY }, point) {
  const holder = $(`[data-window="${APP}"] .mark-stage`);
  const box = holder.getBoundingClientRect();
  const { canvas } = open;
  const scale = canvas.getBoundingClientRect().width / canvas.width;
  const field = Object.assign(document.createElement('textarea'), {
    className: 'mark-text',
    rows: 1,
    dir: 'auto',
    spellcheck: false,
  });
  field.dataset.extra = 'text';
  field.setAttribute('aria-label', 'Text on the picture');
  const size = textSize(unitOf(open)) * scale;
  Object.assign(field.style, {
    left: `${clientX - box.left}px`,
    top: `${clientY - box.top - size * 0.6}px`,
    color,
  });
  dressMark(field, size);
  field.place = [point[0], point[1] - (size * 0.6) / scale];
  field.addEventListener('input', () => {
    field.style.height = '0';
    field.style.height = `${field.scrollHeight}px`;
    // Arabic begins at the click too, and goes on to the left of it.
    const shift = isRightToLeft(field.value) ? field.offsetWidth : 0;
    field.style.left = `${clientX - box.left - shift}px`;
  });
  field.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') field.remove();
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      finishText();
    }
  });
  holder.append(field);
  setTimeout(() => field.focus());
}

/** Puts the text of the field onto the picture. True when there was a field. */
function finishText() {
  const field = $(`[data-window="${APP}"] .mark-text`);
  if (!field) return false;
  const text = field.value.trim();
  const { place } = field;
  field.remove();
  if (!text) return true;
  open.steps.add({
    tool: 'text',
    color,
    unit: unitOf(open),
    points: [place],
    text,
    isTurned: isRightToLeft(text),
    font: getComputedStyle(document.body).fontFamily,
    look: prefs.markLook,
  });
  redraw();
  renderWindow(APP);
  return true;
}

/* ---------- The window ---------- */

const ways = [
  ['capture:picture', 'Whole Screen', 'desktop', '⇧⌘3', 'All displays at the same time'],
  ['capture:area', 'Area or Window', 'area', '⇧⌘4', 'The space bar switches between them'],
  ['capture:tools', 'Tools and Recording', 'play', '⇧⌘5', 'With a timer and more options'],
];

function startView() {
  const pictures = recent.map((path) => {
    const address = path === SAMPLE ? thumbnail(prefs.wallpaper) : fileUrl(path);
    return `<button ${on('screenshot:open', path)} title="${esc(nameOf(path))}"><img src="${esc(address)}" alt="${esc(nameOf(path))}" loading="lazy" decoding="async"></button>`;
  });
  return {
    className: 'screenshot',
    page: 'start',
    body: `<div class="shot-ways">${ways.map(([action, name, icon, , about]) => `<button ${on(action)}>${symbol(icon, 1.7)}<b>${name}</b><small>${about}</small></button>`).join('')}</div>${problem ? `<p class="setting-problem" role="alert">${esc(problem)}</p>` : ''}${pictures.length ? `<h3>${system ? 'Last pictures' : 'Try the tools'}</h3><div class="shot-list">${pictures.join('')}</div>` : '<p class="empty">Your screenshots will appear here</p>'}`,
  };
}

function markView() {
  const { name, steps, path } = open;
  return {
    className: 'screenshot',
    page: 'marks',
    leading: toolGroup([
      { action: 'screenshot:back', label: 'All pictures', icon: 'back', way: 'back' },
    ]),
    heading: `<div class="title"><b dir="auto">${esc(name)}</b>${steps.isChanged ? '<small>Changed</small>' : ''}</div>`,
    tools:
      toolGroup([
        { action: 'screenshot:undo', label: 'Undo', icon: 'undo', disabled: !steps.done.length },
        { action: 'screenshot:redo', label: 'Redo', icon: 'redo', disabled: !steps.undone.length },
      ]) +
      toolGroup([
        { action: 'screenshot:copy', label: 'Copy', icon: 'copy' },
        { action: 'screenshot:delete', label: 'Move to Trash', icon: 'trash' },
      ]) +
      `<button class="text-button save" ${on('screenshot:save')} ${steps.isChanged ? '' : 'disabled'}>${path === COPIED ? 'Copy Again' : 'Save'}</button>`,
    body: '<div class="mark-stage"></div>',
    footer: `<div class="mark-tools">${toolGroup(tools.map(([id, label, icon]) => ({ action: 'screenshot:tool', value: id, label, icon, pressed: id === tool })))}<div class="mark-colors" role="group" aria-label="Color">${colors.map((one) => `<button ${on('screenshot:color', one)} style="--dot:${one}" aria-label="${one}" aria-pressed="${one === color}"></button>`).join('')}</div>${tool === 'text' ? toolGroup([lettersTool(APP)]) : ''}</div>`,
    ready: (element) => {
      const stage = $('.mark-stage', element);
      if (stage && open?.canvas.parentElement !== stage) stage.replaceChildren(open.canvas);
      if (stage) stage.dataset.tool = tool;
    },
  };
}

const menus = () => ({
  edits: ['undo', 'redo', 'copy'],
  File: open
    ? item('Save', 'screenshot:save', '', { keys: '⌘S', disabled: !open.steps.isChanged }) +
      item('Copy Picture', 'screenshot:copy', '', { keys: '⇧⌘C' }) +
      line +
      item('Move to Trash', 'screenshot:delete')
    : ways.map(([action, name, , keys]) => item(name, action, '', { keys })).join(''),
});

export const screenshot = {
  render: () => (open ? markView() : startView()),
  menus,
  init() {
    guardClose(APP, holdWindow);
    beforeEnd(keepMarks);
    onWindowsChange(() => {
      const isHere = windows.has(APP);
      if (isHere && !wasHere) look();
      if (!isHere) letGo();
      wasHere = isHere;
    });
    // The keys of the Edit menu belong to the picture while it is in front.
    document.addEventListener('edit', (event) => {
      if (!open || !isSeen(APP) || !['undo', 'redo', 'copy'].includes(event.detail)) return;
      if (event.target.closest?.('[data-window]')?.dataset.window !== APP) return;
      if (event.target.matches('textarea')) return;
      event.preventDefault();
      runAction(`screenshot:${event.detail}`);
    });
    registerActions({
      'screenshot:open': show,
      'screenshot:back': async () => {
        finishText();
        if (!open.steps.isChanged || (await mayLeave())) leave();
      },
      'screenshot:tool': (id) => {
        finishText();
        tool = id;
        renderWindow(APP);
      },
      'screenshot:color': (value) => {
        color = value;
        const field = $(`[data-window="${APP}"] .mark-text`);
        if (field) field.style.color = value;
        renderWindow(APP);
      },
      'screenshot:undo': () => step('undo'),
      'screenshot:redo': () => step('redo'),
      'screenshot:copy': copy,
      'screenshot:save': save,
      'screenshot:delete': remove,
    });
  },
};

function step(way) {
  finishText();
  open.steps[way]();
  redraw();
  renderWindow(APP);
}
