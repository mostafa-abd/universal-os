/**
 * Pictures of windows in place of the small ones that the bridge cuts out of the screen. What moves
 * just then is missing from those, so their edges can look as if something had bitten them off.
 */
import { copyOf } from './real-full.js';

const looks = new Map();

/**
 * Keeps how an app that fills the room looks, from a picture of the whole screen. `area` is its
 * place on that, and `screen` the size of the screen in the same measure.
 */
export function keepLook(id, image, { x = 0, y, width, height }, screen) {
  const scale = image.naturalWidth / screen;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((width * scale) / 2);
  canvas.height = Math.round((height * scale) / 2);
  const from = [x, y, width, height].map((part) => part * scale);
  const pen = canvas.getContext('2d', { alpha: false });
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(image, ...from, 0, 0, canvas.width, canvas.height);
  looks.set(id, canvas);
}

/** Those of windows that are gone, or have another size now, are of no use. */
export function tidyLooks(list) {
  for (const id of looks.keys())
    if (!list.some((win) => win.id === id && win.maximized)) looks.delete(id);
}

/** A copy to put somewhere, or null. */
export function lookOf(id) {
  const look = looks.get(id);
  return look ? copyOf(look, look.width, look.height) : null;
}

/**
 * Fills what is missing with the nearest color of the same row, or of the row above. `points` are
 * red, green, blue and alpha. Says whether anything was missing.
 */
export function fillGaps(points, width, height) {
  const dots = new Uint32Array(points.buffer, points.byteOffset, width * height);
  const isThere = (at) => points[at * 4 + 3] > 200;
  const empty = [];
  let gaps = 0;
  for (let y = 0; y < height; y++) {
    const start = y * width;
    let first = -1;
    let last = -1;
    for (let x = 0; x < width; x++) {
      const at = start + x;
      if (isThere(at)) {
        if (first < 0) first = x;
        last = at;
      } else {
        gaps++;
        if (last >= 0) dots[at] = dots[last];
      }
    }
    if (first < 0) empty.push(y);
    else dots.fill(dots[start + first], start, start + first);
  }
  if (empty.length === height) return false;
  const isFull = (y) => y >= 0 && y < height && !empty.includes(y);
  for (const y of empty) {
    let near = 1;
    while (!isFull(y - near) && !isFull(y + near)) near++;
    const from = (isFull(y - near) ? y - near : y + near) * width;
    dots.copyWithin(y * width, from, from + width);
  }
  return gaps > 0;
}

/** The picture itself, or one without gaps. */
export function mended(image) {
  const canvas = document.createElement('canvas');
  const [width, height] = [image.naturalWidth, image.naturalHeight];
  if (!width || !height) return image;
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  pen.drawImage(image, 0, 0);
  const all = pen.getImageData(0, 0, width, height);
  if (!fillGaps(all.data, width, height)) return image;
  pen.putImageData(all, 0, 0);
  return canvas;
}
