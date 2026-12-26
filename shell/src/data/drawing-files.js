/**
 * The files of Drawing, and the drawing that is not saved yet: the computer keeps that one for the
 * case of a crash, see system/src/drawing.rs. In the prototype pictures are only there until the
 * page closes.
 */
import { call, system } from '../core/system.js';
import { folders } from './folders.js';
import { fileChanged } from './home-files.js';
import {
  addPicture,
  baseOf,
  bytesOf,
  fileOf,
  formatOf,
  packed,
  readPicture,
  savePicture,
} from './picture-files.js';
import { pathIn, showChange, replacing } from './text-files.js';

/** Path → file, for the prototype. */
const samples = new Map();

/** A picture with `width` and `height` that can be drawn. */
export async function openPicture(path) {
  if (system) return readPicture(path);
  const file = samples.get(path);
  if (!file) throw new Error('This sample does not contain a picture');
  return createImageBitmap(file);
}

/** Writes over a picture, see `savePicture`. Its first version is kept, see pictures.rs. */
export async function overwritePicture(path, canvas, mark) {
  if (system) return savePicture(path, canvas, mark);
  samples.set(path, await fileOf(canvas, formatOf(path)));
}

/** Makes a new picture and answers with its path. */
export async function createPicture(target, canvas) {
  const file = await fileOf(canvas, formatOf(target.name));
  return replacing(target, () => create(target, file));
}

async function create({ folder, name, path }, file) {
  if (!system) {
    samples.set(path, file);
    const about = { id: `drawing-${Date.now()}`, name, kind: 'picture', scene: 'bloom' };
    folders[folder].items.push({ ...about, created: new Date(), size: '1 MB' });
    return pathIn(folder, name);
  }
  const made = await addPicture(folder, baseOf(name), file);
  fileChanged(made);
  showChange(folder);
  return made;
}

/* ---------- What was not saved yet ---------- */

export const keepDrawing = (number, list, files) => call('drawing.keep', number, list, files);
export const forgetDrawing = (number) => call('drawing.forget', number);
export const keptDrawings = async () => (system ? call('drawing.kept') : []);
export const keptLayer = async (number, file) =>
  createImageBitmap(
    new Blob([bytesOf(await call('drawing.read', number, file))], { type: 'image/png' }),
  );
/** A layer as the bridge takes it. */
export const packLayer = async (canvas) => packed(await fileOf(canvas, 'png'));
