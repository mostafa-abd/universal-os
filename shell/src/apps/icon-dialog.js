/** Makes an icon for a folder, a file, a disk or an app: from a color and a sign, or a picture. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { patch } from '../core/patch.js';
import { call } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { SQUIRCLE } from '../art/light.js';
import { offered } from '../art/look-symbols.js';
import { thumbnail } from '../art/wallpapers.js';
import { folders, parentOf, placeAt, refreshFolders, wayTo } from '../data/folders.js';
import { fileUrl } from '../data/home-files.js';
import { pictureInIcns } from '../data/icon-library.js';
import { firstEmoji, keepPicture, symbolPath, writeLook } from '../data/looks.js';
import { bytesOf } from '../data/picture-files.js';
import { cancel, give, show } from './file-ask.js';

const colors = {
  Red: '#ff5147',
  Orange: '#ff9a0a',
  Yellow: '#f7c600',
  Green: '#33c759',
  Mint: '#14b8a6',
  Blue: '#0a84ff',
  Indigo: '#5e5ce6',
  Purple: '#af52de',
  Pink: '#ff4f8b',
  Brown: '#a2845e',
  Gray: '#8e939c',
  Black: '#33363d',
};

const emojis = [
  ...[
    '😀',
    '😍',
    '😎',
    '🤓',
    '🥳',
    '😴',
    '🤖',
    '👻',
    '💀',
    '👽',
    '🦸',
    '🧙',
    '👨‍👩‍👧',
    '👶',
    '👍',
    '👋',
  ],
  ...[
    '❤️',
    '💙',
    '💚',
    '💛',
    '💜',
    '🖤',
    '⭐',
    '✨',
    '🔥',
    '💧',
    '🌈',
    '☀️',
    '🌙',
    '⚡',
    '❄️',
    '🌍',
  ],
  ...[
    '🐶',
    '🐱',
    '🐼',
    '🦊',
    '🦁',
    '🐸',
    '🐧',
    '🐦',
    '🦋',
    '🐟',
    '🌳',
    '🌵',
    '🌸',
    '🌻',
    '🍀',
    '🍄',
  ],
  ...[
    '🍎',
    '🍓',
    '🍋',
    '🍕',
    '🍔',
    '🍰',
    '🍪',
    '☕',
    '🍵',
    '🍽️',
    '⚽',
    '🏀',
    '🎾',
    '🏆',
    '🎮',
    '🎲',
  ],
  ...[
    '🎵',
    '🎸',
    '🎨',
    '🎬',
    '📷',
    '🎧',
    '📚',
    '📖',
    '📝',
    '📌',
    '📎',
    '📅',
    '📈',
    '💼',
    '🎓',
    '🔬',
  ],
  ...[
    '💰',
    '💳',
    '🛒',
    '🎁',
    '🎉',
    '🎂',
    '🏠',
    '🏢',
    '🏥',
    '🚗',
    '✈️',
    '🚲',
    '🚀',
    '🗺️',
    '🏖️',
    '⛰️',
  ],
  ...[
    '💡',
    '🔧',
    '🔒',
    '🔑',
    '⏰',
    '📦',
    '🗑️',
    '✅',
    '❌',
    '⚠️',
    '❓',
    '💬',
    '📧',
    '📱',
    '💻',
    '🕹️',
  ],
];

const tabs = [
  ['symbol', 'Symbol'],
  ['emoji', 'Emoji'],
  ['picture', 'Picture'],
];

/**
 * What is made now: { title, look, draw, forApp, tab, place, problem }. `draw(look)` returns the
 * icon as it will be, and `look` is null for the first one.
 */
let state = null;

/* ---------- Drawing ---------- */

const swatch = ([name, color]) =>
  `<button type="button" ${on('icon:color', color)} aria-label="${name}" aria-pressed="${state.look.color === color}" style="--color:${color}"></button>`;

const sign = (name) =>
  `<button type="button" ${on('icon:symbol', name)} aria-label="${name}" aria-pressed="${state.look.symbol === name}"><svg class="symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${symbolPath(name)}"/></svg></button>`;

const emoji = (one) =>
  `<button type="button" ${on('icon:emoji', one)} aria-label="${one}" aria-pressed="${state.look.emoji === one}">${one}</button>`;

/** The pictures of a folder, and the folders in it. */
function pictures() {
  const folder = folders[state.place];
  const above = parentOf(state.place);
  const rows = folder.items.filter(({ kind, target }) =>
    kind === 'folder' ? target : kind === 'picture',
  );
  const one = (item) =>
    item.kind === 'folder'
      ? `<button type="button" ${on('icon:folder', item.target)}>${symbol('documents')}<span dir="auto">${esc(item.name)}</span></button>`
      : `<button type="button" ${on('icon:picture', String(item.id))}><img src="${item.path ? esc(fileUrl(item.path)) : thumbnail(item.target)}" alt="" loading="lazy" decoding="async"><span dir="auto">${esc(item.name)}</span></button>`;
  const list = rows.map(one).join('');
  return `<nav><button type="button" ${on('icon:folder', above ?? '')} aria-label="Folder above" ${above ? '' : 'disabled'}>${symbol('back', 2)}</button><span dir="auto" data-ours>${esc(wayTo(state.place).split(' › ').map(t).join(' › '))}</span></nav><div class="look-pictures">${list || '<p>No pictures here</p>'}</div>`;
}

const parts = {
  symbol: () => `<div class="signs">${offered.map(sign).join('')}</div>`,
  emoji: () =>
    `<input name="emoji" autocomplete="off" spellcheck="false" placeholder="Type or paste any emoji" aria-label="Emoji"><div class="signs">${emojis.map(emoji).join('')}</div>`,
  picture: pictures,
};

function draw() {
  const form = $('.icon-dialog');
  if (!form) return;
  const { look, tab, problem } = state;
  patch($('figure', form), state.draw(writeLook(look) || null));
  patch($('.swatches', form), Object.entries(colors).map(swatch).join(''));
  $('.swatches', form).classList.toggle('resting', Boolean(look.picture));
  patch(
    $('.segmented', form),
    tabs
      .map(
        ([id, name]) =>
          `<button type="button" ${on('icon:tab', id)} aria-pressed="${id === tab}">${name}</button>`,
      )
      .join(''),
  );
  patch($('section', form), parts[tab]());
  $('.hint', form).textContent = problem || 'You can also drop or paste a picture here.';
  $('.link-button', form).disabled = !writeLook(look);
}

/* ---------- Pictures ---------- */

const SIDE = 256;

const load = (address) =>
  new Promise((done, fail) => {
    const image = new Image();
    image.onload = () => done(image);
    image.onerror = () => fail(new Error('This picture cannot be read.'));
    image.src = address;
  });

function hasHoles(pen) {
  const { data } = pen.getImageData(0, 0, SIDE, SIDE);
  for (let at = 3; at < data.length; at += 4) if (data[at] < 250) return true;
  return false;
}

/** The part of the side that the tiles of our own icons take. */
const TILE = 0.875;

/**
 * Draws an icon as large as the others. Many have an empty edge around them, and a shadow that does
 * not count.
 */
function fill(pen, picture, w, h) {
  const fit = SIDE / Math.max(w, h);
  const [x, y] = [(SIDE - w * fit) / 2, (SIDE - h * fit) / 2];
  pen.drawImage(picture, x, y, w * fit, h * fit);
  const { data } = pen.getImageData(0, 0, SIDE, SIDE);
  let [left, top, right, bottom] = [SIDE, SIDE, 0, 0];
  for (let at = 0; at < SIDE * SIDE; at++) {
    if (data[at * 4 + 3] < 200) continue;
    const [across, down] = [at % SIDE, Math.floor(at / SIDE)];
    [left, right] = [Math.min(left, across), Math.max(right, across + 1)];
    [top, bottom] = [Math.min(top, down), Math.max(bottom, down + 1)];
  }
  if (right <= left) return;
  const scale = (SIDE * TILE) / Math.max(right - left, bottom - top);
  pen.clearRect(0, 0, SIDE, SIDE);
  pen.drawImage(
    picture,
    SIDE / 2 - ((left + right) / 2 - x) * scale,
    SIDE / 2 - ((top + bottom) / 2 - y) * scale,
    w * fit * scale,
    h * fit * scale,
  );
}

/**
 * Makes a picture as small as an icon. On an app, a photo covers the tile. Anywhere else, and with
 * parts that one can see through, a picture keeps its shape.
 */
async function shrink(address, forApp) {
  const picture = await load(address);
  const [w, h] = [picture.naturalWidth || SIDE, picture.naturalHeight || SIDE];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIDE;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  pen.imageSmoothingQuality = 'high';
  const cover = SIDE / Math.min(w, h);
  const paint = (scale) =>
    pen.drawImage(picture, (SIDE - w * scale) / 2, (SIDE - h * scale) / 2, w * scale, h * scale);
  paint(cover);
  const isPhoto = !hasHoles(pen);
  pen.clearRect(0, 0, SIDE, SIDE);
  if (isPhoto) {
    const shape = new Path2D();
    const fit = (SIDE * 0.9) / Math.max(w, h);
    const [wide, high] = [w * fit, h * fit];
    if (forApp) shape.addPath(new Path2D(SQUIRCLE), new DOMMatrix().scale(SIDE / 64));
    else shape.roundRect((SIDE - wide) / 2, (SIDE - high) / 2, wide, high, SIDE * 0.05);
    pen.clip(shape);
    paint(forApp ? cover * 0.88 : fit);
  } else if (forApp) fill(pen, picture, w, h);
  else paint((SIDE * 0.94) / Math.max(w, h));
  return canvas.toDataURL('image/webp', 0.9);
}

/** `read` answers with the address of a picture. */
async function takePicture(read) {
  const mine = state;
  mine.problem = 'Reading…';
  draw();
  try {
    const picture = await keepPicture(await shrink(await read(), mine.forApp));
    Object.assign(mine, { look: { picture }, problem: '' });
  } catch ({ message }) {
    mine.problem = message;
  }
  if (state === mine) draw();
}

async function addressOf({ path, target }) {
  if (!path) return thumbnail(target);
  const data = await call('files.picture', path);
  if (!/\.icns$/i.test(path))
    return `data:image/${/\.svg$/i.test(path) ? 'svg+xml' : '*'};base64,${data}`;
  const picture = pictureInIcns(bytesOf(data));
  if (!picture) throw new Error('This picture cannot be read.');
  return readBlob(new Blob([picture], { type: 'image/png' }));
}

const readBlob = (blob) =>
  new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result);
    reader.onerror = () => fail(new Error('This picture cannot be read.'));
    reader.readAsDataURL(blob);
  });

/** A picture that comes from the clipboard or from another program. */
function takeFrom(event, data) {
  const file = [...(data?.files ?? [])].find(({ type }) => type.startsWith('image/'));
  if (!file) return;
  event.preventDefault();
  takePicture(() => readBlob(file));
}

/** Makes the look of a file from a picture that was dropped on its icon. */
export const lookOfPicture = async (item, forApp) =>
  writeLook({ picture: await keepPicture(await shrink(await addressOf(item), forApp)) });

/* ---------- The dialog ---------- */

/** Answers with the text of the new look, '' for the first icon, or null when nothing changes. */
export function askLook({ title, look, draw: preview, forApp = false }) {
  const tab = look?.picture ? 'picture' : look?.emoji ? 'emoji' : 'symbol';
  const place = placeAt('Pictures') ?? 'home';
  state = { look: { ...look }, draw: preview, forApp, tab, place, problem: '' };
  const answered = show(
    `<form class="dialog icon-dialog glass thick" data-form="icon" role="dialog" aria-label="${esc(title)}" novalidate><header><figure></figure><div><h2 dir="auto" data-ours>${esc(title)}</h2><div class="swatches" role="group" aria-label="Color"></div></div></header><div class="segmented" role="group" aria-label="Type of icon"></div><section></section><p class="hint"></p><button type="button" class="link-button" ${on('icon:first')}>Use the Original Icon</button><div>${cancel}<button class="primary">Use This Icon</button></div></form>`,
  );
  draw();
  openPlace(place);
  return answered;
}

async function openPlace(place) {
  if (!folders[place]) return;
  state.place = place;
  draw();
  $('.icon-dialog .look-pictures')?.scrollTo(0, 0);
  await refreshFolders(place);
  if (state.place === place) draw();
}

const change = (news) => {
  Object.assign(state, { look: { ...state.look, ...news }, problem: '' });
  draw();
};

export function initIconDialog() {
  registerActions({
    'icon:tab': (tab) => (Object.assign(state, { tab, problem: '' }), draw()),
    /** The same color again takes it away. A picture has none. */
    'icon:color': (color) =>
      change({ color: state.look.color === color ? '' : color, picture: '' }),
    'icon:symbol': (name) =>
      change({ symbol: state.look.symbol === name ? '' : name, emoji: '', picture: '' }),
    'icon:emoji': (one) =>
      change({ emoji: state.look.emoji === one ? '' : one, symbol: '', picture: '' }),
    'icon:first': () => ((state.look = {}), change({})),
    'icon:folder': openPlace,
    'icon:picture': (id) => {
      const item = folders[state.place].items.find((one) => String(one.id) === id);
      if (item) takePicture(() => addressOf(item));
    },
  });
  const isOurs = (event) => event.target.closest?.('.icon-dialog');
  document.addEventListener('input', (event) => {
    if (!isOurs(event) || event.target.name !== 'emoji') return;
    const one = firstEmoji(event.target.value);
    if (one) change({ emoji: one, symbol: '', picture: '' });
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'icon') give(writeLook(state.look));
  });
  document.addEventListener(
    'paste',
    (event) => $('.icon-dialog') && takeFrom(event, event.clipboardData),
  );
  document.addEventListener('dragover', (event) => isOurs(event) && event.preventDefault());
  document.addEventListener(
    'drop',
    (event) => isOurs(event) && takeFrom(event, event.dataTransfer),
  );
}
