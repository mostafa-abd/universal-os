/**
 * Tools that look at the screen: copy a color, measure, and copy the text or the QR code in a part
 * of it. The first two work on a still picture, so nothing runs while they are not open.
 */
import { registerActions } from '../core/actions.js';
import { $, on } from '../core/dom.js';
import { call, onSystem, system } from '../core/system.js';
import { readQr } from '../data/qr-read.js';
import { chooseArea } from './capture.js';
import { chosenLayouts } from './input.js';
import { notify } from './notifications.js';
import { closeLayer, closePopovers, openLayer, putAside } from './overlays.js';

const LENS = 11;
const ZOOM = 12;

const tell = (title, text, more) => notify('screenshot', title, text, more);
const fail = ({ message }) => tell('The action failed', message);
const wait = (time) => new Promise((done) => setTimeout(done, time));
const copy = (text) => (system ? call('clipboard.put', text) : navigator.clipboard.writeText(text));

async function pictureOf(area) {
  const image = new Image();
  image.src = `data:image/png;base64,${await call('capture.still', { area })}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
  canvas.getContext('2d', { alpha: false, willReadFrequently: true }).drawImage(image, 0, 0);
  return canvas;
}

/* ---------- Color and size ---------- */

/** The open tool: { kind, still, screen, x, y, from }. Places are in points of the page. */
let tool = null;
/** Set while the picture for a tool is on its way: { isOff } once nobody wants it any more. */
let coming = null;

const hex = (parts) =>
  `#${parts.map((part) => part.toString(16).padStart(2, '0').toUpperCase()).join('')}`;

const scale = () => tool.still.width / innerWidth;

function colorAt(x, y) {
  const by = scale();
  const context = tool.still.getContext('2d');
  return [...context.getImageData(Math.floor(x * by), Math.floor(y * by), 1, 1).data].slice(0, 3);
}

/** The points around the pointer, twelve times as large. */
function drawLens() {
  const { x, y, screen, still } = tool;
  const lens = $('.lens', screen);
  const context = $('canvas', lens).getContext('2d', { alpha: false });
  const by = scale();
  const half = (LENS - 1) / 2;
  context.imageSmoothingEnabled = false;
  context.fillStyle = '#000';
  context.fillRect(0, 0, LENS * ZOOM, LENS * ZOOM);
  const [px, py] = [Math.floor(x * by) - half, Math.floor(y * by) - half];
  context.drawImage(still, px, py, LENS, LENS, 0, 0, LENS * ZOOM, LENS * ZOOM);
  const color = colorAt(x, y);
  context.strokeStyle = color.reduce((sum, part) => sum + part, 0) > 380 ? '#000' : '#fff';
  context.lineWidth = 2;
  context.strokeRect(half * ZOOM, half * ZOOM, ZOOM, ZOOM);
  $('b', lens).textContent = hex(color);
  $('small', lens).textContent = `rgb ${color.join(' ')}`;
  // It moves to the other side at the edges, so that all of it can be seen.
  const left = x + 190 > innerWidth ? x - 176 : x + 22;
  const top = y + 210 > innerHeight ? y - 200 : y + 22;
  lens.style.translate = `${left}px ${top}px`;
}

function drawSize() {
  const { from, x, y, screen } = tool;
  const frame = $('.frame', screen);
  frame.hidden = !from;
  if (!from) return;
  const by = scale();
  const [left, top] = [Math.min(from[0], x), Math.min(from[1], y)];
  const [width, height] = [Math.abs(x - from[0]), Math.abs(y - from[1])];
  Object.assign(frame.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  });
  const text = `${Math.round(width * by)} × ${Math.round(height * by)}`;
  $('b', frame).textContent = text;
  frame.classList.toggle('inside', top + height + 34 > innerHeight);
}

const drawTool = () => (tool.kind === 'color' ? drawLens() : drawSize());

function closeTool() {
  if (coming) coming.isOff = true;
  tool?.screen.remove();
  tool?.comeBack();
  tool = null;
  document.body.classList.remove('picking');
}

async function pick() {
  const color = hex(colorAt(tool.x, tool.y));
  closeTool();
  await copy(color).catch(fail);
  tell('Color copied', color);
}

const HINTS = {
  color: 'Click a color to copy it. The arrow keys move by one point.',
  ruler: 'Drag from one place to another to measure in pixels.',
};

async function openTool(kind) {
  if (tool || coming) return closeTool();
  if (!system)
    return tell(
      'Only available on Universal OS',
      'A browser does not allow a page to see the screen.',
    );
  closePopovers();
  const mine = (coming = { isOff: false });
  const comeBack = putAside();
  let still = null;
  try {
    // Menus and Control Center must not be on the picture.
    await wait(260);
    still = await pictureOf(null);
  } finally {
    coming = null;
    if (!still || mine.isOff) comeBack();
  }
  if (mine.isOff) return;
  const screen = document.createElement('section');
  screen.id = 'screen-tool';
  screen.dataset.kind = kind;
  screen.tabIndex = -1;
  screen.setAttribute('aria-label', kind === 'color' ? 'Color picker' : 'Ruler');
  screen.innerHTML =
    (kind === 'color'
      ? `<div class="lens"><canvas width="${LENS * ZOOM}" height="${LENS * ZOOM}"></canvas><b></b><small></small></div>`
      : '<div class="frame" hidden><b></b></div>') +
    `<p class="hint">${HINTS[kind]} <kbd>Esc</kbd> ends this.</p>`;
  still.className = 'still';
  screen.prepend(still);
  tool = { kind, still, screen, comeBack, x: innerWidth / 2, y: innerHeight / 2, from: null };
  document.body.append(screen);
  document.body.classList.add('picking');
  screen.focus();
  drawTool();
}

const MOVES = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function onKey(event) {
  if (!tool) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') return closeTool();
  if (event.key === 'Enter' && tool.kind === 'color') return pick();
  const move = MOVES[event.key];
  if (!move) return;
  const step = (event.shiftKey ? 10 : 1) / scale();
  tool.x = Math.min(innerWidth - 1, Math.max(0, tool.x + move[0] * step));
  tool.y = Math.min(innerHeight - 1, Math.max(0, tool.y + move[1] * step));
  drawTool();
}

function onPointer(event) {
  if (!tool || !tool.screen.contains(event.target)) return;
  event.preventDefault();
  Object.assign(tool, { x: event.clientX, y: event.clientY });
  if (event.type === 'pointerdown') {
    if (event.button) return closeTool();
    if (tool.kind === 'color') return pick();
    tool.from = [event.clientX, event.clientY];
    tool.isDrawing = true;
    tool.screen.setPointerCapture(event.pointerId);
  }
  if (event.type === 'pointerup') tool.isDrawing = false;
  if (tool.kind === 'color' || tool.isDrawing) drawTool();
}

/* ---------- Text and QR codes ---------- */

/** The picture of what was chosen the last time, for after the program has come. */
let waiting = null;

const short = (text) => (text.length > 90 ? `${text.slice(0, 88).trimEnd()}…` : text);

async function foundCode(text) {
  await copy(text);
  const isPage = /^https?:\/\/\S+$/i.test(text);
  tell(isPage ? 'Link from a QR code' : 'QR code copied', short(text), {
    actions: isPage ? [['open', 'Open']] : [],
    act: (name) => name === 'open' && call('web.open', text).catch(fail),
  });
}

/** A little text on a screen is easier to read when it is larger, see screen_text.rs. */
async function enlarged(still) {
  const by = Math.min(3, Math.max(1, Math.sqrt(8e6 / (still.width * still.height))));
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [still.width, still.height].map((side) => Math.round(side * by));
  const paper = canvas.getContext('2d', { alpha: false });
  paper.imageSmoothingQuality = 'high';
  paper.drawImage(still, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png').split(',')[1];
}

/** `from` is an area of the screen as it is now, or a picture of it from before. */
async function readWords(from) {
  const text = await call('capture.words', {
    ...from,
    arabic: chosenLayouts().some((id) => /^(ara|ar|eg|iq|sy|ma|dz)\b/.test(id)),
  });
  if (!text) return tell('No text found', 'Choose a part with letters that are easy to read.');
  await copy(text);
  tell('Text copied', short(text.replace(/\s+/g, ' ')));
}

async function copyText() {
  if (!system)
    return tell(
      'Only available on Universal OS',
      'A browser does not allow a page to see the screen.',
    );
  closePopovers();
  const chosen = await chooseArea();
  if (!chosen) return;
  if (!chosen.area) return tell('Choose a part', 'Draw a box around the text or the QR code.');
  const canvas = await pictureOf(chosen.area);
  const code = readQr(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
  if (code) return foundCode(code);
  if (await call('capture.words.state')) return readWords({ area: chosen.area });
  waiting = canvas;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Read text"><h2>Download the text recognition?</h2><p>The free program Tesseract reads English and Arabic, only on this computer. It is a download of about 15 MB and uses as much space on the disk. This is only required once.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('screen-text:get')}>Get</button></div></div>`,
    { dim: true },
  );
}

async function getReader() {
  closeLayer();
  tell(
    'Downloading the text recognition',
    'You can continue working. The text will be copied afterwards.',
  );
  await call('capture.words.get');
  // Something else can be in that part of the screen by now.
  const still = waiting;
  waiting = null;
  if (still) await readWords({ picture: await enlarged(still) });
}

export function initScreenTools() {
  registerActions({
    'capture:color': () => openTool('color').catch(fail),
    'capture:ruler': () => openTool('ruler').catch(fail),
    'capture:text': () => copyText().catch(fail),
    'screen-text:get': () => getReader().catch(fail),
  });
  addEventListener('keydown', onKey, true);
  for (const type of ['pointermove', 'pointerdown', 'pointerup'])
    addEventListener(type, onPointer, true);
  onSystem('locked', (locked) => locked && closeTool());
}
