/** The controls of Drawing: tools, what the tool can do, colors, layers and the questions. */
import { $, $$, esc, on } from '../core/dom.js';
import { fromHue, layersFor, LONGEST, readColor, toHue, whyNoSize } from '../core/drawing.js';
import { t } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { numberText } from '../core/region.js';
import { symbol } from '../art/icons.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import {
  desk,
  fonts,
  isChooser,
  isClosedShape,
  isShape,
  sizeKind,
  tools,
} from './drawing-tools.js';
import { view } from './drawing-view.js';

export const APP = 'drawing';
/** A name that the user gave stays as it is. */
export const layerName = (name) => (/^Layer \d+$/.test(name) ? t(name) : name);
const MOST_OWN = 20;

export const palette = [
  ...['#000000', '#5b5f6b', '#8a1f2b', '#ff3b30', '#ff8a1f', '#ffd60a', '#30b552', '#0a9bd6'],
  ...['#2f5bea', '#8e44d6', '#ffffff', '#b9bdc7', '#a9744f', '#ff9ec2', '#ffc78a', '#fff0a6'],
  ...['#a8e06c', '#8fdcf5', '#7f9cf5', '#cdb0f2'],
];

const button = (action, value, label, icon, { pressed, disabled, keys } = {}) =>
  `<button ${on(action, value)} aria-label="${label}" title="${label}${keys ? ` (${keys})` : ''}" ${pressed == null ? '' : `aria-pressed="${pressed}"`} ${disabled ? 'disabled' : ''}>${symbol(icon, 1.9)}</button>`;

/* ---------- Left: the tools ---------- */

export const toolBox = () =>
  `<nav class="draw-tools" data-key="tools" aria-label="Tools">${Object.entries(tools)
    .map(([id, [name, icon, keys]]) =>
      button('drawing:tool', id, name, icon, { pressed: id === desk.tool, keys }),
    )
    .join('')}</nav>`;

/* ---------- Above: what the tool can do ---------- */

const RANGES = {
  size: { name: 'Size', least: 1, most: 200 },
  text: { name: 'Size', least: 8, most: 300 },
  opacity: { name: 'Opacity', least: 1, most: 100, unit: '%' },
  soft: { name: 'Soft edge', least: 0, most: 100, unit: '%' },
  tolerance: { name: 'Tolerance', least: 0, most: 100, unit: '%' },
};
const rangeOf = (what) => RANGES[what === 'size' && desk.tool === 'text' ? 'text' : what];

/** Small sizes need more room on the slider than large ones. */
const toSlider = (what, value) => {
  const { least, most } = rangeOf(what);
  const share = (value - least) / (most - least);
  return Math.round((what === 'size' ? Math.sqrt(share) : share) * 1000);
};
const fromSlider = (what, value) => {
  const { least, most } = rangeOf(what);
  const share = value / 1000;
  return Math.round(least + (most - least) * (what === 'size' ? share * share : share));
};

const valueOf = (what) => {
  const { tool } = desk;
  if (what === 'tolerance') return desk.tolerance;
  return desk[what][what === 'soft' ? tool : sizeKind(tool)];
};
export function setValue(what, value) {
  const { least, most } = rangeOf(what);
  const next = Math.max(least, Math.min(most, Math.round(value) || least));
  if (what === 'tolerance') desk.tolerance = next;
  else desk[what][what === 'soft' ? desk.tool : sizeKind(desk.tool)] = next;
}

function slider(what) {
  const { name, unit = '', least, most } = rangeOf(what);
  const value = valueOf(what);
  const at = toSlider(what, value);
  return `<label class="draw-slider" data-key="${what}"><span>${name}</span><input type="range" min="0" max="1000" value="${at}" data-draw="${what}" aria-label="${name}" style="--value:${at / 10}%"><input type="number" min="${least}" max="${most}" value="${value}" data-draw-number="${what}" aria-label="${name}">${unit ? `<small>${unit}</small>` : ''}</label>`;
}

/** Moves the slider and the number beside it while one of them changes. */
export function followSlider(field) {
  const what = field.dataset.draw ?? field.dataset.drawNumber;
  const isSlider = field.type === 'range';
  if (!isSlider && !field.value) return;
  setValue(what, isSlider ? fromSlider(what, Number(field.value)) : Number(field.value));
  const row = field.closest('.draw-slider');
  const range = $('[type="range"]', row);
  const at = toSlider(what, valueOf(what));
  if (isSlider) $('[type="number"]', row).value = valueOf(what);
  else range.value = at;
  range.style.setProperty('--value', `${at / 10}%`);
}

const choice = (action, options, chosen) =>
  `<div class="segmented" role="group" data-key="${action}">${options.map(([id, name]) => `<button ${on(action, id)} aria-pressed="${id === chosen}">${name}</button>`).join('')}</div>`;
const toggle = (action, value, label, icon, pressed) =>
  `<button class="draw-toggle" data-key="${action} ${value}" ${on(action, value)} aria-pressed="${pressed}" aria-label="${label}" title="${label}">${symbol(icon, 1.9)}</button>`;
const press = (action, value, label, icon) =>
  `<button class="text-button" data-key="${action} ${value}" ${on(action, value)}>${icon ? symbol(icon, 2) : ''}${label}</button>`;

function optionsOf(tool) {
  if (isChooser(tool)) {
    if (!desk.chosen) return '';
    const [, , wide, high] = desk.chosen.part;
    return (
      `<span class="draw-size-text" data-key="sides"><bdi dir="ltr">${numberText(wide)} × ${numberText(high)}</bdi></span>` +
      press('drawing:crop', '', 'Crop', 'crop') +
      toggle('drawing:turn', 'left', 'Turn left', 'turnLeft', false) +
      toggle('drawing:turn', 'right', 'Turn right', 'turnRight', false) +
      toggle('drawing:turn', 'across', 'Mirror', 'flip', false) +
      press('drawing:erase', '', 'Delete', 'trash')
    );
  }
  if (tool === 'fill') return slider('tolerance') + slider('opacity');
  if (tool === 'pick') return '';
  const parts = [slider('size')];
  if (tool === 'text') {
    const { family, own, bold, italic } = desk.font;
    parts.push(
      choice(
        'drawing:font',
        Object.entries(fonts).map(([id, [name]]) => [id, name]),
        own ? '' : family,
      ),
      `<button class="text-button" data-key="font:open" ${on('font:open', 'drawing')} aria-pressed="${Boolean(own)}">${own ? esc(own) : 'Fonts…'}</button>`,
      toggle('drawing:style', 'bold', 'Bold', 'boldText', bold),
      toggle('drawing:style', 'italic', 'Italic', 'italicText', italic),
    );
    return parts.join('');
  }
  if (tool === 'brush' || tool === 'eraser') parts.push(slider('soft'));
  if (tool !== 'pencil') parts.push(slider('opacity'));
  if (['brush', 'eraser', 'marker'].includes(tool) && desk.hasPen)
    parts.push(
      toggle('drawing:pressure', '', 'Press harder for a wider line', 'pen', desk.usesPressure),
    );
  if (isShape(tool) && isClosedShape(tool))
    parts.push(
      choice(
        'drawing:inside',
        [
          ['line', 'Line'],
          ['full', 'Filled'],
          ['both', 'Both'],
        ],
        desk.inside,
      ),
    );
  return parts.join('');
}

export const optionBar = (hint) =>
  `<div class="draw-options" data-key="options">${optionsOf(desk.tool)}<p data-key="hint">${esc(hint)}</p></div>`;

/* ---------- Below: colors ---------- */

const swatch = (color, more = '') =>
  `<button class="draw-swatch" data-key="${more}${color}" ${on('drawing:color', color)} data-color="${color}" style="--color:${color}" aria-label="Color ${color}" title="${color}" aria-pressed="${desk.colors[0] === color}"></button>`;

export const colorBar = () =>
  `<div class="draw-colors"><div class="draw-wells"><button ${on('drawing:mix', 0)} style="--color:${desk.colors[0]}" aria-label="Color of the line" title="Color of the line. Click for another one"></button><button ${on('drawing:mix', 1)} style="--color:${desk.colors[1]}" aria-label="Second color" title="Second color, for the right button and the inside of shapes"></button></div>${button('drawing:swap', '', 'Swap both colors', 'swap', { keys: 'X' })}<div class="draw-palette">${palette.map((color) => swatch(color)).join('')}${prefs.drawingColors.map((color) => swatch(color, 'own')).join('')}<button class="draw-swatch add" data-key="add" ${on('drawing:mix', 0)} aria-label="Custom color" title="Custom color">${symbol('plus', 2.4)}</button></div></div>`;

/* ---------- Right: layers ---------- */

export function layerPanel(room) {
  const { picture } = view;
  const { layers, active } = picture;
  const at = layers.findIndex(({ id }) => id === active);
  const chosen = layers[at];
  const row = ({ id, name, isShown }) =>
    `<li data-key="${id}" ${id === active ? 'aria-current="true"' : ''}><button class="draw-eye" ${on('drawing:layer-show', id)} aria-pressed="${isShown}" aria-label="${isShown ? 'Hide' : 'Show'} ${esc(name)}" title="${isShown ? 'Hide' : 'Show'}">${symbol(isShown ? 'eye' : 'eyeOff', 1.8)}</button><button class="draw-layer" ${on('drawing:layer', id)} title="Double-click to rename"><canvas width="44" height="32" data-thumb="${id}"></canvas><span dir="auto">${esc(layerName(name))}</span></button></li>`;
  const most = layersFor(picture.width, picture.height, room);
  const isFull = layers.length >= most;
  return `<aside class="draw-layers" data-key="layers" aria-label="Layers"><header><b>Layers</b>${button('drawing:layer-add', '', isFull ? `A picture of this size can have ${most} layers` : 'New layer', 'plus', { disabled: isFull })}</header><ul>${layers.map(row).reverse().join('')}</ul><label class="draw-slider"><span>Opacity</span><input type="range" min="0" max="100" value="${Math.round(chosen.opacity * 100)}" data-layer-opacity aria-label="Opacity of the layer" style="--value:${chosen.opacity * 100}%"></label><footer>${button('drawing:layer-move', '1', 'Move up', 'up', { disabled: at === layers.length - 1 })}${button('drawing:layer-move', '-1', 'Move down', 'down', { disabled: !at })}${button('drawing:layer-copy', '', 'Duplicate', 'copy', { disabled: isFull })}${button('drawing:layer-merge', '', 'Merge with the one below', 'merge', { disabled: !at || !chosen.isShown || !layers[at - 1].isShown })}${button('drawing:layer-drop', '', 'Delete layer', 'trash', { disabled: layers.length < 2 })}</footer></aside>`;
}

const painted = new WeakSet();
/** Whether a row came in that has no picture yet. */
export const wantsThumbs = (root) => $$('[data-thumb]', root).some((thumb) => !painted.has(thumb));

/** The small pictures of the layers. Only called when nobody draws. */
export function paintThumbs(root) {
  for (const { id, canvas } of view.picture?.layers ?? []) {
    const thumb = $(`[data-thumb="${id}"]`, root);
    if (!thumb) continue;
    painted.add(thumb);
    const ink = thumb.getContext('2d', { willReadFrequently: true });
    const scale = Math.min(44 / canvas.width, 32 / canvas.height);
    const [wide, high] = [canvas.width * scale, canvas.height * scale];
    ink.clearRect(0, 0, 44, 32);
    ink.fillStyle = '#ffffff';
    ink.fillRect((44 - wide) / 2, (32 - high) / 2, wide, high);
    ink.imageSmoothingQuality = 'medium';
    ink.drawImage(canvas, (44 - wide) / 2, (32 - high) / 2, wide, high);
  }
}

/* ---------- A color of one's own ---------- */

let mixing = null;

const mixed = () => fromHue(mixing.hue, mixing.strong, mixing.light);

function showMixed(from = '') {
  const dialog = $('.draw-mixer');
  const color = mixed();
  const pad = $('.draw-pad', dialog);
  pad.style.setProperty('--hue', fromHue(mixing.hue, 1, 1));
  Object.assign($('i', pad).style, {
    left: `${mixing.strong * 100}%`,
    top: `${(1 - mixing.light) * 100}%`,
    background: color,
  });
  $('.draw-mixed', dialog).style.setProperty('--color', color);
  if (from !== 'hue') $('[name="hue"]', dialog).value = mixing.hue;
  if (from !== 'text') $('[name="color"]', dialog).value = color;
}

export function openMixer(which) {
  const [hue, strong, light] = toHue(desk.colors[which]);
  mixing = { which, hue, strong, light };
  openLayer(
    `<form class="dialog draw-mixer glass thick" data-form="drawing-color" role="dialog" aria-label="Custom color"><h2>${which ? 'Second Color' : 'Color'}</h2><div class="draw-pad" dir="ltr" tabindex="0" role="application" aria-label="Lighter, darker, more saturated. Use the arrow keys"><i></i></div><input type="range" name="hue" class="draw-hue" min="0" max="359" aria-label="Hue" dir="ltr"><label><span class="draw-mixed"></span><input name="color" maxlength="7" autocomplete="off" spellcheck="false" aria-label="Color as a number, such as #ff8800" dir="ltr"></label><label class="box"><input type="checkbox" name="keep"> Save it in the palette</label><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Use Color</button></div></form>`,
    { dim: true },
  );
  showMixed();
  const pad = $('.draw-pad');
  const take = ({ clientX, clientY }) => {
    const { left, top, width, height } = pad.getBoundingClientRect();
    mixing.strong = Math.max(0, Math.min(1, (clientX - left) / width));
    mixing.light = 1 - Math.max(0, Math.min(1, (clientY - top) / height));
    showMixed();
  };
  pad.addEventListener('pointerdown', (event) => {
    pad.setPointerCapture(event.pointerId);
    take(event);
  });
  pad.addEventListener('pointermove', (event) => event.buttons && take(event));
  pad.addEventListener('keydown', (event) => {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    const [x, y] = way[event.key] ?? [];
    if (x === undefined) return;
    event.preventDefault();
    mixing.strong = Math.max(0, Math.min(1, mixing.strong + x * 0.02));
    mixing.light = Math.max(0, Math.min(1, mixing.light + y * 0.02));
    showMixed();
  });
  $('.draw-mixer').addEventListener('input', ({ target }) => {
    if (target.name === 'hue') mixing.hue = Number(target.value);
    else if (target.name === 'color') {
      const color = readColor(target.value);
      if (!color) return;
      const [hue, strong, light] = toHue(color);
      Object.assign(mixing, { hue, strong, light });
    } else return;
    showMixed(target.name === 'hue' ? 'hue' : 'text');
  });
}

export function useMixed(form) {
  const color = mixed();
  desk.colors[mixing.which] = color;
  if (form.elements.keep.checked) keepColor(color);
  closeLayer();
}

export function keepColor(color) {
  if (palette.includes(color) || prefs.drawingColors.includes(color)) return;
  setPref('drawingColors', [...prefs.drawingColors, color].slice(-MOST_OWN));
}
export const dropColor = (color) =>
  setPref(
    'drawingColors',
    prefs.drawingColors.filter((one) => one !== color),
  );

/* ---------- Sizes ---------- */

const sideField = (name, label, value) =>
  `<label>${label}<input type="number" name="${name}" value="${value}" min="1" max="${LONGEST}" required></label>`;
const ends = (label) =>
  `<p class="problem" role="alert"></p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">${label}</button></div>`;
const form = (kind, title, content, label) =>
  openLayer(
    `<form class="dialog draw-dialog glass thick" data-form="drawing-size" data-kind="${kind}" role="dialog" aria-label="${title}" novalidate><h2>${title}</h2>${content}${ends(label)}</form>`,
    { dim: true },
  );

const sizes = [
  [1280, 800, 'Screen'],
  [1920, 1080, 'Large screen'],
  [1080, 1080, 'Square'],
  [1240, 1754, 'Sheet of paper'],
  [1754, 1240, 'Sheet, wide'],
];

export function askNew(screen) {
  const all = [...sizes, [...screen, 'This display']];
  const options = all.map(
    ([wide, high, name]) => `<option value="${wide} ${high}">${name}</option>`,
  );
  form(
    'new',
    'New Drawing',
    `<label>Size<select name="preset">${options.join('')}<option value="">Custom size</option></select></label><section>${sideField('width', 'Width', sizes[0][0])}${sideField('height', 'Height', sizes[0][1])}</section><label class="box"><input type="checkbox" name="clear"> Transparent background, for PNG and WebP</label>`,
    'Create',
  );
}

export function askScale() {
  const { width, height } = view.picture;
  form(
    'scale',
    'Resize Picture',
    `<section>${sideField('width', 'Width', width)}${sideField('height', 'Height', height)}<label>Percent<input type="number" name="percent" value="100" min="1" max="1000"></label></section><label class="box"><input type="checkbox" name="ratio" checked> Keep the proportions</label><label class="box"><input type="checkbox" name="sharp"> Keep hard edges, for small drawings made of dots</label>`,
    'Resize',
  );
}

const PLACES = [
  'Top left',
  'Top',
  'Top right',
  'Left',
  'Middle',
  'Right',
  'Bottom left',
  'Bottom',
  'Bottom right',
];
export function askRoom() {
  const { width, height } = view.picture;
  const radio = (name, i) =>
    `<input type="radio" name="place" value="${i}" ${i === 0 ? 'checked' : ''} aria-label="${name}" title="${name}">`;
  form(
    'room',
    'Resize Canvas',
    `<p>Adds space around the picture, or cuts it off. The picture itself keeps its size.</p><section>${sideField('width', 'Width', width)}${sideField('height', 'Height', height)}</section><fieldset dir="ltr"><legend>Position of the picture</legend><span class="draw-places">${PLACES.map(radio).join('')}</span></fieldset>`,
    'Resize',
  );
}

/** Fields that belong together change together. */
export function followSize({ target }) {
  const box = target.closest?.('.draw-dialog');
  if (!box) return;
  const { width, height, percent, ratio, preset } = box.elements;
  // The size of a new drawing is also asked for while there is no other one.
  if (!view.picture && percent) return closeLayer();
  const { width: wide, height: high } = view.picture ?? {};
  if (target === preset && preset.value) [width.value, height.value] = preset.value.split(' ');
  else if (preset && (target === width || target === height)) preset.value = '';
  if (percent && target === percent) {
    width.value = Math.max(1, Math.round((wide * percent.value) / 100));
    height.value = Math.max(1, Math.round((high * percent.value) / 100));
  } else if (ratio?.checked && target === width)
    height.value = Math.max(1, Math.round((width.value * high) / wide));
  else if (ratio?.checked && [height, ratio].includes(target))
    width.value = Math.max(1, Math.round((height.value * wide) / high));
  if (percent && target !== percent) percent.value = Math.round((width.value / wide) * 100);
  $('.problem', box).textContent = '';
}

/** What the person wants: { kind, width, height, … }, or null when the size is not possible. */
export function readSize(box) {
  const { width, height, clear, sharp, place } = box.elements;
  const [wide, high] = [Number(width.value), Number(height.value)];
  const problem = whyNoSize(wide, high);
  $('.problem', box).textContent = problem;
  if (problem) return null;
  closeLayer();
  return {
    kind: box.dataset.kind,
    width: wide,
    height: high,
    isClear: clear?.checked ?? false,
    isSharp: sharp?.checked ?? false,
    place: Number(place?.value ?? 0),
  };
}
