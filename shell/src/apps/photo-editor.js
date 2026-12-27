/**
 * Changes a picture inside Photos: light, filters, cutting and turning, and marks. The first
 * version stays on the disk, so "Revert to Original" always works.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { isRightToLeft } from '../core/lines.js';
import { colors, textSize } from '../core/marks.js';
import {
  better,
  dragCut,
  draw,
  fitCut,
  isChanged,
  looks,
  mirror,
  noChange,
  Past,
  sidesOf,
  turn,
} from '../core/picture-edit.js';
import { prefs, setPref } from '../core/prefs.js';
import { call } from '../core/system.js';
import { fileUrl } from '../data/home-files.js';
import {
  addPicture,
  baseOf,
  fileOf,
  formatOf,
  markNow,
  markOf,
  nameOf,
  OTHER_VERSION,
  readPicture,
  revertPicture,
  savePicture,
} from '../data/picture-files.js';
import { folderOf } from '../data/text-files.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { somethingIsOnTop } from '../shell/overlays.js';
import { getActive, renderWindow } from '../shell/windows.js';
import { ask } from './archive-dialogs.js';
import { askSignature } from './signature.js';
import { dressMark, lettersTool } from './mark-letters.js';
import { segmented, toolGroup } from './ui.js';

const APP = 'photos';
/** The longest side of the picture that is seen while it is changed. */
const SEEN = 1800;
const tabs = [
  ['light', 'Adjust'],
  ['looks', 'Filters'],
  ['cut', 'Crop'],
  ['marks', 'Markup'],
];
const sliders = [
  ['light', 'Brightness'],
  ['contrast', 'Contrast'],
  ['color', 'Color'],
  ['warmth', 'Warmth'],
];
const ratios = [
  ['', 'Free'],
  ['same', 'Original'],
  ['1', 'Square'],
  ['1.7777', '16 : 9'],
  ['1.5', '3 : 2'],
  ['1.3333', '4 : 3'],
  ['1.25', '5 : 4'],
];
const tools = [
  ['pen', 'Pen', 'pen'],
  ['arrow', 'Arrow', 'arrow'],
  ['line', 'Line', 'slash'],
  ['box', 'Box', 'box'],
  ['oval', 'Oval', 'oval'],
  ['text', 'Text', 'letters'],
  ['blur', 'Hide a part', 'mosaic'],
  ['sign', 'Signature', 'sign'],
];
const widths = [
  ['0.6', 'Thin'],
  ['1', 'Medium'],
  ['1.8', 'Thick'],
];

/** What is open: { path, image, small, past, live, canvas, hasFirst, busy, done }. */
let open = null;
let tab = 'light';
let tool = 'pen';
let color = colors[0];
let width = '1';
let ratio = '';

const show = () => renderWindow(APP);
const now = () => open.live ?? open.past.now;
const fail = ({ message }) => notify(APP, 'The action failed', message);
/** Whether the tab in front is the one with the editor. */
let isHere = () => true;
export const isEditing = () => Boolean(open) && isHere();
/** The picture that has not been saved yet, or null. */
export const unsaved = () => (open && isChanged(open.past.now) ? nameOf(open.path) : null);

/** What was changed and not saved, so that it can go on after a restart, or null. */
export function unsavedEdit() {
  settle();
  return doneSoFar();
}

/** The same in the middle of the work: a text or a line that is not finished yet stays as it is. */
export function doneSoFar() {
  if (!unsaved()) return null;
  const { path, image, past, busy } = open;
  return { path, mark: markOf(image), edit: past.now, isSaving: Boolean(busy) };
}

/** The picture as `draw` wants it, with a smaller copy that is quick. */
const quick = () => ({ picture: open.small, width: open.image.width, height: open.image.height });
const sides = () => sidesOf(open.image, now());
const frame = () => now().cut ?? [0, 0, ...sides()];

/* ---------- Opening and saving ---------- */

/**
 * Starts the editor. At its end `done` hears the path of what was saved, or null. `before` are the
 * changes that were made before a restart.
 */
export async function edit(path, done, before) {
  try {
    const [image, hasFirst] = await Promise.all([
      readPicture(path),
      call('pictures.changed', path),
    ]);
    const scale = Math.min(1, SEEN / Math.max(image.width, image.height));
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(image.width * scale));
    small.height = Math.max(1, Math.round(image.height * scale));
    small.getContext('2d').drawImage(image, 0, 0, small.width, small.height);
    const canvas = document.createElement('canvas');
    canvas.dataset.extra = 'picture';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', nameOf(path));
    open = { path, image, small, canvas, past: new Past(), live: null, hasFirst, done };
    if (before) open.past.add({ ...noChange, ...before });
    tab = 'light';
    ratio = '';
    listen(canvas);
    // The frame follows the picture when the window gets another size.
    open.watcher = new ResizeObserver(placeFrame);
    open.watcher.observe(canvas);
  } catch (error) {
    done(null);
    fail(error);
  }
  show();
}

/** Its file got another name or place, and is saved there. */
export function follow(path) {
  if (!open) return;
  open.path = path;
  keepSoon();
}

/** A text that is still being typed goes onto the picture. */
export const settle = () => isEditing() && finishText();

export function close(path = null) {
  if (!open) return;
  const { done, image, watcher, timer } = open;
  clearTimeout(timer);
  image.close?.();
  watcher.disconnect();
  open = null;
  done?.(path);
}

/** The whole picture in its full size. */
function whole() {
  const canvas = document.createElement('canvas');
  draw(canvas, open.image, open.past.now);
  return canvas;
}

/** Writes over the file. Answers with "newer" or "gone" when the opened version is not there. */
const write = (path) =>
  savePicture(path, whole(), markOf(open.image)).then(
    () => 'saved',
    async (error) => {
      if (error.message === OTHER_VERSION) return 'newer';
      if (await markNow(path)) throw error;
      return 'gone';
    },
  );

async function save() {
  finishText();
  if (open.busy) return;
  if (!isChanged(open.past.now)) return close();
  open.busy = true;
  show();
  const { path } = open;
  try {
    let saved = path;
    const how = formatOf(path) ? await write(path) : '';
    if (how === 'gone') {
      // Somebody deleted or moved the file. What was made here is not lost with it.
      saved = await addPicture(folderOf(path), baseOf(path), await fileOf(whole(), formatOf(path)));
      notify(
        APP,
        'Saved as a new picture',
        `The file was moved or deleted since you opened it. ${nameOf(saved)} was saved in its folder.`,
      );
    } else if (how !== 'saved') {
      // The browser cannot write this format, or another app saved a newer version. The changed
      // picture goes beside the old one.
      const format = formatOf(path) ?? 'png';
      saved = await addPicture(path, `${baseOf(path)} edited`, await fileOf(whole(), format));
      const reason =
        how === 'newer' ? 'Another app has changed the picture since you opened it. ' : '';
      notify(
        APP,
        'Saved as a new picture',
        `${reason}${nameOf(saved)} was saved beside the original.`,
      );
    }
    close(saved);
  } catch (error) {
    open.busy = false;
    fail(error);
  }
  show();
}

async function cancel() {
  finishText();
  const now = open;
  if ((await mayLeave()) && open === now) close();
  show();
}

/** Asks before changes are lost. */
export async function mayLeave() {
  if (!unsaved()) return true;
  return (
    (await ask(
      'Leave without saving?',
      `The changes to ${nameOf(open.path)} will be lost.`,
      [
        ['drop', 'Do Not Save'],
        ['', 'Keep Editing'],
      ],
      '',
      APP,
    )) === 'drop'
  );
}

async function revert() {
  const { path } = open;
  const answer = await ask(
    'Revert to the original?',
    'All changes that were ever saved to this picture will be undone.',
    [
      ['', 'Cancel'],
      ['go', 'Revert'],
    ],
    '',
    APP,
  );
  if (answer !== 'go' || open?.path !== path) return;
  try {
    await revertPicture(path);
    close(path);
  } catch (error) {
    fail(error);
  }
  show();
}

/* ---------- Drawing ---------- */

/** Draws the picture as it is now, and the frame around the part that stays. */
function redraw() {
  if (!open) return;
  const seen = Math.min(1, SEEN / Math.max(...sides()));
  draw(open.canvas, quick(), now(), { scale: seen, isCut: tab !== 'cut' });
  placeFrame();
}

function placeFrame() {
  const node = open && $(`[data-window="${APP}"] .edit-frame`);
  if (!node) return;
  const box = open.canvas.getBoundingClientRect();
  const stage = node.parentElement.getBoundingClientRect();
  const [left, top, wide, high] = frame();
  const scale = box.width / sides()[0];
  Object.assign(node.style, {
    left: `${box.left - stage.left + left * scale}px`,
    top: `${box.top - stage.top + top * scale}px`,
    width: `${wide * scale}px`,
    height: `${high * scale}px`,
  });
}

/** Small copies of the picture, one for each filter. */
function drawLooks(element) {
  const canvases = $$('canvas[data-look]', element);
  if (!canvases.length) return;
  const { small } = open;
  const scale = 128 / Math.min(small.width, small.height);
  const tiny = document.createElement('canvas');
  Object.assign(tiny, { width: small.width * scale, height: small.height * scale });
  tiny.getContext('2d').drawImage(small, 0, 0, tiny.width, tiny.height);
  const { turns, flip } = now();
  for (const canvas of canvases) {
    const look = { ...noChange, turns, flip, look: canvas.dataset.look };
    const [wide, high] = sidesOf(tiny, look);
    draw(canvas, tiny, { ...look, cut: fitCut([0, 0, wide, high], 1) });
  }
}

/** Runs a moment after a step, or a step back. */
let keep = () => {};
const PAUSE = 2000;
function keepSoon() {
  clearTimeout(open.timer);
  open.timer = setTimeout(keep, PAUSE);
}

/** Another state, with one step back to the one before. */
function change(next) {
  open.live = null;
  open.past.add(next);
  keepSoon();
  redraw();
  show();
}

/* ---------- Cutting out ---------- */

/** The wanted ratio, standing for a picture that stands. */
function ratioNow() {
  if (!ratio) return 0;
  const [wide, high] = sides();
  if (ratio === 'same') return wide / high;
  return high > wide ? 1 / Number(ratio) : Number(ratio);
}

function chooseRatio(value) {
  ratio = value;
  const wanted = ratioNow();
  change({ ...now(), cut: wanted ? fitCut([0, 0, ...sides()], wanted) : now().cut });
}

function dragFrame(event) {
  const node = event.target.closest('.edit-frame');
  if (!node || event.button || !isEditing()) return;
  event.preventDefault();
  const handle = event.target.dataset.handle ?? 'move';
  const start = [event.clientX, event.clientY];
  const from = frame();
  const scale = sides()[0] / open.canvas.getBoundingClientRect().width;
  node.setPointerCapture(event.pointerId);
  const move = ({ clientX, clientY }) => {
    const way = [(clientX - start[0]) * scale, (clientY - start[1]) * scale];
    open.live = { ...open.past.now, cut: dragCut(from, handle, way, sides(), ratioNow()) };
    placeFrame();
  };
  const end = () => {
    node.removeEventListener('pointermove', move);
    if (open?.live) change(open.live);
  };
  node.addEventListener('pointermove', move);
  node.addEventListener('pointerup', end, { once: true });
  node.addEventListener('pointercancel', end, { once: true });
}

/* ---------- Marks ---------- */

/** Dots of the picture for one point of the page. */
const unitNow = () => frame()[2] / open.canvas.getBoundingClientRect().width;

function placeOn({ clientX, clientY }) {
  const box = open.canvas.getBoundingClientRect();
  const [left, top] = frame();
  const unit = unitNow();
  return [left + (clientX - box.left) * unit, top + (clientY - box.top) * unit];
}

const withMark = (mark) => ({ ...open.past.now, marks: [...open.past.now.marks, mark] });

function listen(canvas) {
  let waiting = 0;
  let mark = null;
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button || tab !== 'marks' || open.busy) return;
    if (finishText()) return;
    const point = placeOn(event);
    if (tool === 'text') return startText(event, point);
    if (tool === 'sign' && !prefs.signature) return sign();
    canvas.setPointerCapture(event.pointerId);
    mark = { tool, color, unit: unitNow() * Number(width), points: [point] };
    if (tool === 'sign') mark = { ...mark, lines: prefs.signature.lines };
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!mark) return;
    const point = placeOn(event);
    if (tool === 'pen') mark = { ...mark, points: [...mark.points, point] };
    else if (tool === 'sign') {
      const wide = Math.max(1, point[0] - mark.points[0][0]);
      const high = wide / prefs.signature.ratio;
      mark = {
        ...mark,
        points: [mark.points[0], [mark.points[0][0] + wide, mark.points[0][1] + high]],
      };
    } else mark = { ...mark, points: [mark.points[0], point] };
    open.live = withMark(mark);
    cancelAnimationFrame(waiting);
    waiting = requestAnimationFrame(redraw);
  });
  const end = () => {
    if (!mark) return;
    cancelAnimationFrame(waiting);
    let made = mark;
    mark = null;
    const [first, last] = [made.points[0], made.points.at(-1)];
    const length = Math.hypot(last[0] - first[0], last[1] - first[1]) / unitNow();
    if (made.tool === 'sign' && length < 20) {
      // A click puts it there in a usual size.
      const wide = frame()[2] * 0.3;
      const high = wide / prefs.signature.ratio;
      made = {
        ...made,
        points: [
          [first[0] - wide / 2, first[1] - high / 2],
          [first[0] + wide / 2, first[1] + high / 2],
        ],
      };
    } else if (made.tool !== 'pen' && length < 5) {
      open.live = null;
      return redraw();
    }
    change(withMark(made));
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
}

/** Text is written in a real field, so every keyboard and language works. */
function startText({ clientX, clientY }, [x, y]) {
  const stage = $(`[data-window="${APP}"] .edit-stage`);
  const box = stage.getBoundingClientRect();
  const size = textSize(1) * Number(width);
  const field = Object.assign(document.createElement('textarea'), {
    ...{ className: 'mark-text', rows: 1, dir: 'auto', spellcheck: false },
  });
  field.dataset.extra = 'text';
  field.setAttribute('aria-label', 'Text on the picture');
  Object.assign(field.style, {
    left: `${clientX - box.left}px`,
    top: `${clientY - box.top - size * 0.6}px`,
    color,
  });
  dressMark(field, size);
  field.place = [x, y - size * 0.6 * unitNow()];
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
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    finishText();
  });
  stage.append(field);
  setTimeout(() => field.focus());
}

/** Puts the text of the field onto the picture. True when there was a field. */
function finishText() {
  const field = open && $(`[data-window="${APP}"] .mark-text`);
  if (!field) return false;
  const text = field.value.trim();
  const { place } = field;
  field.remove();
  if (!text) return true;
  change(
    withMark({
      ...{ tool: 'text', color, unit: unitNow() * Number(width), text },
      ...{ isTurned: isRightToLeft(text), points: [place] },
      font: getComputedStyle(document.body).fontFamily,
      look: prefs.markLook,
    }),
  );
  return true;
}

async function sign() {
  const made = await askSignature();
  if (!made) return;
  setPref('signature', made);
  tool = 'sign';
  show();
}

/* ---------- The window ---------- */

const slider = ([id, name]) => {
  const value = Math.round(now()[id] * 100);
  return `<label>${name}<input type="range" min="-100" max="100" value="${value}" style="--value:${(value + 100) / 2}%" data-edit="${id}"><small>${value > 0 ? '+' : ''}${value}</small></label>`;
};

const footers = {
  light: () =>
    `<button class="text-button" ${on('photos:auto')} title="Adjusts the light automatically">${symbol('sun', 2)} Auto</button><div class="edit-sliders">${sliders.map(slider).join('')}</div>`,
  looks: () =>
    `<div class="edit-looks">${Object.entries(looks)
      .map(
        ([id, [name]]) =>
          `<button ${on('photos:look', id)} aria-pressed="${id === now().look}"><canvas data-look="${id}" width="128" height="128"></canvas><span>${name}</span></button>`,
      )
      .join('')}</div>`,
  cut: () =>
    `${toolGroup([
      { action: 'photos:turn', value: 'left', label: 'Rotate Left', icon: 'turnLeft' },
      { action: 'photos:turn', value: 'right', label: 'Rotate Right', icon: 'turnRight' },
      { action: 'photos:mirror', label: 'Flip', icon: 'flip' },
    ])}<label class="edit-angle">Straighten<input type="range" min="-450" max="450" value="${Math.round(now().angle * 10)}" style="--value:${(now().angle + 45) / 0.9}%" data-edit="angle"><small>${now().angle.toFixed(1)}°</small></label><label class="select"><select data-edit="ratio" aria-label="Shape">${ratios.map(([id, name]) => `<option value="${id}" ${id === ratio ? 'selected' : ''}>${name}</option>`).join('')}</select>${symbol('select', 2.2)}</label>`,
  marks: () =>
    `${toolGroup(tools.map(([id, label, icon]) => ({ action: 'photos:tool', value: id, label, icon, pressed: id === tool })))}<div class="mark-colors" role="group" aria-label="Color">${colors.map((one) => `<button ${on('photos:color', one)} style="--dot:${one}" aria-label="${one}" aria-pressed="${one === color}"></button>`).join('')}</div>${tool === 'sign' ? `<button class="text-button" ${on('photos:sign')}>${prefs.signature ? 'New Signature…' : 'Write a Signature…'}</button>` : segmented('photos:width', widths, width)}${tool === 'text' ? toolGroup([lettersTool(APP)]) : ''}`,
};

const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function editorView() {
  const { past, busy, hasFirst } = open;
  return {
    className: 'photos editing',
    page: 'edit',
    leading: `<button class="text-button" ${on('photos:cancel')} ${busy ? 'disabled' : ''}>Cancel</button>${toolGroup(
      [
        { action: 'photos:undo', label: 'Undo', icon: 'undo', disabled: !past.canUndo },
        { action: 'photos:redo', label: 'Redo', icon: 'redo', disabled: !past.canRedo },
      ],
    )}`,
    heading: `<span class="grow"></span>${segmented('photos:tab', tabs, tab)}`,
    tools: `${hasFirst ? `<button class="text-button" ${on('photos:revert')} title="Back to the original version">Revert</button>` : ''}<button class="text-button save" ${on('photos:save')} ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Done'}</button>`,
    body: `<div class="edit-stage" data-tab="${tab}">${tab === 'cut' ? `<div class="edit-frame" data-key="frame"><i></i>${handles.map((id) => `<b data-handle="${id}"></b>`).join('')}</div>` : ''}</div>`,
    footer: `<div class="edit-tools" data-key="${tab}">${footers[tab]()}</div>`,
    still: () => `<div class="photo-view"><img src="${esc(fileUrl(open.path))}" alt=""></div>`,
    ready(element) {
      const stage = $('.edit-stage', element);
      if (!stage) return;
      stage.dataset.tool = tool;
      if (open.canvas.parentElement !== stage) stage.prepend(open.canvas);
      drawLooks(element);
      redraw();
    },
  };
}

function setSlider(input) {
  const id = input.dataset.edit;
  const value = id === 'angle' ? Number(input.value) / 10 : Number(input.value) / 100;
  // In the middle it is easy to come back to nothing.
  const kept = Math.abs(value) < (id === 'angle' ? 0.4 : 0.03) ? 0 : value;
  open.live = { ...open.past.now, [id]: kept };
  redraw();
  show();
}

/**
 * `here()` says whether the tab in front is the one that the editor was started in. `changed` runs
 * when somebody has made changes, so that they can be kept: the desktop can also stop suddenly.
 */
export function initEditor(here, changed) {
  isHere = here;
  keep = changed;
  const mine = (action) => (value) => isEditing() && !open.busy && action(value);
  const actions = {
    'photos:tab'(id) {
      finishText();
      tab = id;
      show();
    },
    'photos:auto'() {
      const canvas = document.createElement('canvas');
      const plain = { ...now(), light: 0, contrast: 0, color: 0, marks: [] };
      draw(canvas, quick(), plain, { scale: 200 / Math.max(...sides()) });
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      change({ ...now(), ...better(data) });
    },
    'photos:look': (look) => change({ ...now(), look }),
    'photos:turn': (side) => change(turn(open.image, now(), side !== 'left')),
    'photos:mirror': () => change(mirror(open.image, now())),
    'photos:tool'(id) {
      finishText();
      tool = id;
      if (id === 'sign' && !prefs.signature) sign();
      show();
    },
    'photos:color'(value) {
      color = value;
      const field = $(`[data-window="${APP}"] .mark-text`);
      if (field) field.style.color = value;
      show();
    },
    'photos:width'(value) {
      width = value;
      show();
    },
    'photos:sign': sign,
    'photos:undo'() {
      finishText();
      open.past.go(-1);
      keepSoon();
      show();
    },
    'photos:redo'() {
      open.past.go(1);
      keepSoon();
      show();
    },
    'photos:save': save,
    'photos:cancel': cancel,
    'photos:revert': revert,
  };
  registerActions(Object.fromEntries(Object.entries(actions).map(([id, run]) => [id, mine(run)])));
  document.addEventListener('input', ({ target }) => {
    if (isEditing() && target.matches?.('.editing input[data-edit]')) setSlider(target);
  });
  document.addEventListener('change', ({ target }) => {
    if (!isEditing() || !target.matches?.('.editing [data-edit]')) return;
    if (target.dataset.edit === 'ratio') chooseRatio(target.value);
    else if (open.live) change(open.live);
  });
  document.addEventListener('dblclick', ({ target }) => {
    if (!isEditing() || !target.matches?.('.editing input[data-edit]')) return;
    change({ ...now(), [target.dataset.edit]: 0 });
  });
  document.addEventListener('pointerdown', dragFrame);
  document.addEventListener('edit', (event) => {
    if (!isEditing() || getActive() !== APP || !['undo', 'redo'].includes(event.detail)) return;
    if (event.target.matches?.('textarea')) return;
    event.preventDefault();
    runAction(`photos:${event.detail}`);
  });
  document.addEventListener('keydown', (event) => {
    if (!isEditing() || getActive() !== APP || event.ctrlKey || event.altKey || event.metaKey)
      return;
    if (event.defaultPrevented || somethingIsOnTop()) return;
    if (event.target.closest?.('textarea, select')) return;
    if (event.key === 'Escape') runAction('photos:cancel');
    else if (event.key === 'Enter' && !event.target.closest?.('button')) runAction('photos:save');
    else return;
    event.preventDefault();
  });
}

/** Turns a picture and saves it at once, without the editor. */
export async function turnPicture(path, isRight) {
  if (!formatOf(path)) throw new Error('This type of picture cannot be saved again.');
  const image = await readPicture(path);
  const canvas = document.createElement('canvas');
  draw(canvas, image, turn(image, noChange, isRight));
  image.close?.();
  await savePicture(path, canvas, markOf(image));
}
