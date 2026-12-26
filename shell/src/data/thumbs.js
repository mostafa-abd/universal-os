/**
 * Small pictures of files. The computer makes them, see system/src/thumbs.rs, and keeps them where
 * other programs look for them too. Only files that can be seen are asked for.
 */
import { esc } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { changedAt, endOf, fileUrl } from './home-files.js';

/** How the picture of a kind of file is framed. */
const frames = {
  film: 'MP4 WEBM MKV MOV M4V OGV AVI WMV FLV MPG MPEG 3GP MTS VOB',
  cover: 'MP3 FLAC M4A OGG OGA OPUS AAC WMA',
  page: 'PDF ODT ODS ODP ODG DOCX XLSX PPTX',
  book: 'EPUB CBZ',
  photo: 'PNG JPG JPEG WEBP AVIF GIF BMP TIF TIFF PSD JXL JP2 TGA ICO HEIC HEIF',
};
const frameOf = Object.fromEntries(
  Object.entries(frames).flatMap(([frame, ends]) => ends.split(' ').map((end) => [end, frame])),
);
/** The browser draws these itself when they are small. */
const DIRECT = new Set(['PNG', 'JPG', 'JPEG', 'WEBP', 'AVIF', 'BMP', 'ICO', 'SVG']);
const SMALL = 300_000;

/** Addresses by file and date. Null means that there is no picture of it. */
const known = new Map();
const MOST_KNOWN = 5000;
let isLarge = false;

/** Icons of this size are drawn next. Large ones need larger pictures. */
export const drawsThumbsAt = (size) => (isLarge = size * (globalThis.devicePixelRatio ?? 1) > 256);

/** A picture that was turned or edited here keeps its date. Other programs give it a new one. */
const dateOf = ({ path, modified }) =>
  [Number(modified), changedAt(path)].filter(Boolean).join('-');
const keyOf = (item, large) => `${item.path}|${dateOf(item)}|${large ? 'l' : 's'}`;
const picture = (item, address) =>
  `<img class="file-thumb of-${frameOf[endOf(item.name)] ?? 'photo'}" src="${esc(address)}" alt="" loading="lazy" decoding="async" draggable="false">`;

const isDirect = (item) => {
  const end = endOf(item.name);
  return item.kind === 'picture' && (end === 'SVG' || (DIRECT.has(end) && item.bytes < SMALL));
};
const canHave = (item) => Boolean(system && item.path && item.bytes && frameOf[endOf(item.name)]);

/** The picture of a file as markup, or null while there is none. */
export function thumbOf(item) {
  if (!item.path) return null;
  if (isDirect(item)) return picture(item, fileUrl(item.path));
  const address = known.get(keyOf(item, isLarge)) ?? known.get(keyOf(item, !isLarge));
  if (address) return picture(item, address);
  // What the computer cannot read may still be a picture that the browser can.
  return item.kind === 'picture' && (!canHave(item) || address === null)
    ? picture(item, fileUrl(item.path))
    : null;
}

/** The address of a large picture for a preview. The promise is null when there is none. */
export async function askThumb(item, large = false) {
  if (!canHave(item)) return null;
  const key = keyOf(item, large);
  if (!known.has(key)) {
    const path = await call('files.thumb', item.path, large).catch(() => null);
    if (known.size > MOST_KNOWN) known.clear();
    // The picture of a file in a folder with a password comes itself, because it is kept nowhere.
    known.set(key, path?.startsWith('data:') ? path : path && `${fileUrl(path)}?${dateOf(item)}`);
  }
  return known.get(key);
}

/** Forgets the pictures of everything in a folder that closes. */
export function forgetThumbs(top) {
  for (const key of known.keys()) if (key.startsWith(`${top}/`)) known.delete(key);
}

/* ---------- Files that can be seen ---------- */

/** Icons that wait for a picture, by the number in their markup. */
const waiting = new Map();
/** The same file keeps its number, so that drawing again changes nothing. */
const numbers = new Map();
let nextId = 1;
let timer = null;
/** The ones that came into sight last are done first. */
const queue = [];
let busy = 0;
let watcher = null;

/** Marks an icon, so that the picture takes its place once it can be seen. */
export function waitForThumb(item, icon) {
  const key = keyOf(item, isLarge);
  if (!canHave(item) || known.get(key) === null) return icon;
  if (!numbers.has(key)) numbers.set(key, nextId++);
  const id = numbers.get(key);
  waiting.set(id, { item, large: isLarge });
  timer ??= setTimeout(watch, 60);
  return icon.replace(/^<\w+/, (tag) => `${tag} data-thumb="${id}"`);
}

function watch() {
  timer = null;
  watcher ??= new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      const at = queue.indexOf(target);
      if (at >= 0) queue.splice(at, 1);
      if (isIntersecting) queue.push(target);
    }
    work();
  });
  const nodes = [...document.querySelectorAll('[data-thumb]')];
  const ids = new Set(nodes.map(({ dataset }) => Number(dataset.thumb)));
  for (const id of waiting.keys()) if (!ids.has(id)) waiting.delete(id);
  nodes.forEach((node) => watcher.observe(node));
}

async function work() {
  while (busy < 2 && queue.length) {
    const node = queue.pop();
    const { thumb } = node.dataset;
    const wanted = waiting.get(Number(thumb));
    if (!wanted || !node.isConnected) continue;
    busy++;
    askThumb(wanted.item, wanted.large).then((address) => {
      busy--;
      waiting.delete(Number(thumb));
      // The same file can be seen in two windows.
      for (const same of document.querySelectorAll(`[data-thumb="${thumb}"]`)) {
        watcher.unobserve(same);
        if (address) same.outerHTML = picture(wanted.item, address);
      }
      work();
    });
  }
}
