/** Reads and writes pictures through the bridge, for the editor of Photos and for converting. */
import { call } from '../core/system.js';
import { fileChanged } from './home-files.js';

/** Formats that the browser can write: name, type, and the end of a file. */
export const formats = {
  jpg: ['JPEG', 'image/jpeg'],
  png: ['PNG', 'image/png'],
  webp: ['WebP', 'image/webp'],
  pdf: ['PDF', 'application/pdf'],
};

/** The names of files that `readPicture` can read. */
export const PICTURES = /\.(jpe?g|png|webp|gif|avif|bmp|svg)$/i;

export const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
export const baseOf = (path) => nameOf(path).replace(/(.)\.[^.]*$/, '$1');
/** The format in which a picture can be saved again, or null. */
export function formatOf(path) {
  const end = /\.([a-z]+)$/i.exec(nameOf(path))?.[1].toLowerCase();
  return { jpg: 'jpg', jpeg: 'jpg', png: 'png', webp: 'webp' }[end] ?? null;
}

const types = { svg: 'image/svg+xml', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif' };

export const bytesOf = (text) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));

/** Which version of its file a picture is, so that the save of a newer one is not lost. */
const marks = new WeakMap();
export const markOf = (picture) => marks.get(picture);
export const markNow = (path) => call('pictures.mark', path).catch(() => undefined);

/** The picture, standing upright, ready to be drawn. */
export async function readPicture(path) {
  const mark = await markNow(path);
  const picture = await drawable(path);
  marks.set(picture, mark);
  return picture;
}

async function drawable(path) {
  const end = /\.([a-z]+)$/i.exec(nameOf(path))?.[1].toLowerCase();
  const type = formats[formatOf(path)]?.[1] ?? types[end] ?? '';
  const file = new Blob([bytesOf(await call('files.picture', path))], { type });
  if (end !== 'svg') return createImageBitmap(file);
  // A drawing has no dots of its own.
  const image = new Image();
  image.src = URL.createObjectURL(file);
  await image.decode().finally(() => setTimeout(() => URL.revokeObjectURL(image.src), 5000));
  const scale = Math.max(1, 1600 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width: image.width * scale, height: image.height * scale });
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** A canvas as a file. JPEG knows no holes, so they become white. */
export async function fileOf(canvas, format, quality = 0.92) {
  let source = canvas;
  if (format === 'jpg') {
    source = document.createElement('canvas');
    Object.assign(source, { width: canvas.width, height: canvas.height });
    const ink = source.getContext('2d', { alpha: false });
    ink.fillStyle = '#fff';
    ink.fillRect(0, 0, canvas.width, canvas.height);
    ink.drawImage(canvas, 0, 0);
  }
  const type = formats[format][1];
  const file = source.convertToBlob
    ? await source.convertToBlob({ type, quality }).catch(() => null)
    : await new Promise((done) => source.toBlob(done, type, quality));
  if (!file) throw new Error('This picture is too large to be saved');
  return file;
}

/** As text for the bridge. */
export async function packed(file) {
  const reader = new FileReader();
  await new Promise((done, stop) => {
    Object.assign(reader, { onload: done, onerror: () => stop(reader.error) });
    reader.readAsDataURL(file);
  });
  return reader.result.slice(reader.result.indexOf(',') + 1);
}

/** What the bridge says when the file is not the one of `mark` any more, see pictures.rs. */
export const OTHER_VERSION =
  'Another app has changed this picture since you opened it. Save your version as a new picture';

/** Writes over a picture if it is still the version of `mark`, and answers with the new mark. */
export async function savePicture(path, canvas, mark) {
  const file = await packed(await fileOf(canvas, formatOf(path)));
  const now = await call('pictures.save', path, file, mark);
  fileChanged(path);
  return now;
}

export async function revertPicture(path) {
  await call('pictures.revert', path);
  fileChanged(path);
}

/** Writes a new file into a folder, or beside a file, and returns its path. */
export const addPicture = async (path, name, file) =>
  call('pictures.add', path, name, await packed(file));
