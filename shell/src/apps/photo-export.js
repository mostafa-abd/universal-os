/** "Save As…": pictures in another format or size, or all of them together as one PDF. */
import { runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { pdfOf } from '../core/picture-pdf.js';
import { fileChanged } from '../data/home-files.js';
import {
  addPicture,
  baseOf,
  fileOf,
  formatOf,
  formats,
  nameOf,
  readPicture,
} from '../data/picture-files.js';
import { folderOf, renameFile, showChange, throwAway } from '../data/text-files.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, openLayer } from '../shell/overlays.js';
import { chooseFolder, chooseTarget } from './file-dialog.js';

/** The longest side in dots, or 0 for the size it has. */
const sizes = [
  ['0', 'Unchanged'],
  ['2560', 'Large (2560)'],
  ['1600', 'Medium (1600)'],
  ['800', 'Small (800)'],
  ['own', 'Custom size…'],
];
const MOST = 12_000;

/** The sides after the longest one got this length. 0 changes nothing. */
export function sidesFor(width, height, longest) {
  const scale = longest ? longest / Math.max(width, height) : 1;
  return [width, height].map((side) => Math.max(1, Math.round(side * scale)));
}

/** The pictures of each open dialog: { paths, sides }. Another one can lie above it. */
const wanted = new WeakMap();
let last = { format: 'jpg', size: '0', quality: 90 };

const options = (list, chosen) =>
  list
    .map(
      ([id, name]) => `<option value="${id}" ${id === chosen ? 'selected' : ''}>${name}</option>`,
    )
    .join('');

const select = (name, list, chosen) =>
  `<span class="select"><select name="${name}">${options(list, chosen)}</select>${symbol('select', 2.2)}</span>`;

/** Asks how and where, and saves the new files. */
export async function askExport(paths) {
  if (!paths.length) return;
  const what = paths.length > 1 ? `${paths.length} Pictures` : nameOf(paths[0]);
  const list = Object.entries(formats).map(([id, [name]]) => [id, name]);
  const form = openLayer(
    `<form class="dialog event-dialog export-dialog glass thick" data-form="export-pictures" role="dialog" aria-label="Save As"><h2 dir="auto" data-ours>Save ${esc(what)} As</h2><label>Format${select('format', list, last.format)}</label><label>Size${select('size', sizes, last.size)}</label><label data-own hidden>Longest side<input type="number" name="own" min="16" max="${MOST}" value="1200"></label><label data-quality>Quality<input type="range" name="quality" min="30" max="100" value="${last.quality}" style="--value:${((last.quality - 30) / 70) * 100}%"></label><p role="status"></p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Continue</button></div></form>`,
    { dim: true, many: true },
  );
  const mine = { paths, sides: null };
  wanted.set(form, mine);
  describe(form);
  if (paths.length > 1) return;
  const image = await readPicture(paths[0]).catch(() => null);
  mine.sides = image && [image.width, image.height];
  image?.close?.();
  if (form.isConnected) describe(form);
}

function chosen(form) {
  const { format, size, own, quality } = form;
  const longest = size.value === 'own' ? own.valueAsNumber : Number(size.value);
  return {
    format: format.value,
    longest: Number.isFinite(longest) ? Math.min(MOST, longest) : 0,
    quality: quality.valueAsNumber / 100,
  };
}

/** Shows only the questions that count, and what the result will be. */
function describe(form) {
  const { format, longest } = chosen(form);
  $('[data-own]', form).hidden = form.size.value !== 'own';
  $('[data-quality]', form).hidden = format === 'png';
  const { sides, paths } = wanted.get(form);
  const size = sides ? `${sidesFor(...sides, longest).join(' × ')} dots. ` : '';
  const together = format === 'pdf' && paths.length > 1 ? 'One file with one page for each. ' : '';
  $('[role=status]', form).textContent =
    `${size}${together}The old ${paths.length > 1 ? 'files stay' : 'file stays'}.`;
}

async function convertOne(path, { format, longest, quality }) {
  const image = await readPicture(path);
  const canvas = document.createElement('canvas');
  const [width, height] = sidesFor(image.width, image.height, longest);
  Object.assign(canvas, { width, height });
  const ink = canvas.getContext('2d');
  ink.imageSmoothingQuality = 'high';
  ink.drawImage(image, 0, 0, width, height);
  image.close?.();
  return { file: await fileOf(canvas, format, quality), width, height };
}

/**
 * `place` is { folder, name, replaces }. Several pictures keep their names, so it has none for them.
 * The old file goes to the Trash when the new one is on the disk, because it can be the same picture
 * and the disk can be full.
 */
export async function convert(paths, wish, { folder, name, replaces }) {
  const saved = [];
  let problem = '';
  const add = async (path, file) => {
    const made = await addPicture(folder, name ?? baseOf(path), file);
    if (!replaces) return made;
    try {
      await throwAway(replaces);
      const place = await renameFile(made, nameOf(replaces));
      fileChanged(place);
      return place;
    } catch ({ message }) {
      problem = message;
      return made;
    }
  };
  const pages = [];
  for (const path of paths) {
    try {
      const isPage = wish.format === 'pdf';
      const { file, width, height } = await convertOne(
        path,
        isPage ? { ...wish, format: 'jpg' } : wish,
      );
      if (isPage) pages.push({ bytes: new Uint8Array(await file.arrayBuffer()), width, height });
      else saved.push(await add(path, file));
    } catch ({ message }) {
      problem = `${nameOf(path)}: ${message}`;
    }
  }
  if (pages.length)
    await add(paths[0], new Blob([pdfOf(pages)])).then(
      (path) => saved.push(path),
      ({ message }) => (problem = message),
    );
  if (saved.length)
    notify(
      'photos',
      saved.length > 1 ? `${saved.length} pictures were saved` : 'Saved',
      nameOf(saved[0]),
      {
        actions: [['show', 'Show in Files']],
        act: () => runAction('files:show-path', saved[0]),
      },
    );
  if (problem) notify('photos', 'Not everything was saved', problem);
  showChange(folder);
  runAction('photos:refresh');
}

/** One new file gets a place and a name, several get a place. */
async function save(paths, wish) {
  const start = folderOf(paths[0]);
  if (paths.length > 1 && wish.format !== 'pdf') {
    const folder = await chooseFolder(start, 'Save Here');
    return folder === null ? undefined : convert(paths, wish, { folder });
  }
  const end = `.${wish.format}`;
  const base = baseOf(paths[0]);
  const name = (formatOf(paths[0]) === wish.format ? t(`Copy of ${base}`) : base) + end;
  const kinds = [[end, null, formats[wish.format][0]]];
  const target = await chooseTarget(start, name, kinds, { isExact: true });
  if (!target) return;
  await convert(paths, wish, {
    folder: target.folder,
    name: target.name.slice(0, -end.length),
    replaces: target.replaces && target.path,
  });
}

export function initExport() {
  document.addEventListener('input', ({ target }) => {
    const form = target.closest?.('.export-dialog');
    if (wanted.has(form)) describe(form);
  });
  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!wanted.has(form)) return;
    event.preventDefault();
    const wish = chosen(form);
    last = { format: wish.format, size: form.size.value, quality: wish.quality * 100 };
    const { paths } = wanted.get(form);
    closeDialog(form);
    save(paths, wish);
  });
}
