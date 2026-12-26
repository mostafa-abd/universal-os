/** The dialog for printing, one for all apps of Universal OS. Without a printer it saves a PDF. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import { fileUrl } from '../data/home-files.js';
import { findItem } from '../data/folders.js';
import {
  PDF_PAPERS,
  paperKind,
  paperName,
  paperShape,
  pdfName,
  sortedPapers,
} from '../data/printing.js';
import { placeOfKind } from '../data/places.js';
import { folderName, nameOf, showChange, replacing } from '../data/text-files.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';
import { chooseTarget } from './file-dialog.js';

const plain = { papers: PDF_PAPERS, paper: 'A4', canColor: true, color: true, canBoth: false };
/** What each open dialog is about. Another one can lie above it. */
const jobs = new WeakMap();
/** The one that was asked for last. */
let newest = null;

const formOf = ({ form }) => (form?.isConnected ? form : null);
const isPdf = ({ printer }) => printer === '';

const field = (label, control) =>
  `<label class="print-field"><span>${label}</span>${control}</label>`;
const menu = (name, options, now) =>
  `<span class="select"><select name="${name}">${options.map(([id, label]) => `<option value="${esc(id)}" ${id === now ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>${symbol('select', 2.2)}</span>`;
const check = (name, label, isOn, can = true) =>
  can
    ? `<label class="print-check"><input type="checkbox" name="${name}" ${isOn ? 'checked' : ''}>${label}</label>`
    : '';

/** What the first page looks like, near enough to see that it is the right one. */
function sheet({ source, picture, options, landscape }) {
  const shape = landscape ? 1 / paperShape(options.paper) : paperShape(options.paper);
  let inside = `<span class="print-empty">${symbol('documents', 1.2)}</span>`;
  if (picture) inside = `<img src="${esc(picture)}" alt="First page">`;
  else if (source.html) inside = `<div class="print-text">${source.html}</div>`;
  return `<div class="print-sheet ${source.kind === 'picture' ? 'is-photo' : ''} ${options.color ? '' : 'gray'}" style="--shape:${shape}">${inside}</div>`;
}

function controls(job) {
  const { printers, options, printer, landscape, copies, pages, both, perSheet, count } = job;
  const list = [...printers.map(({ id, name }) => [id, name]), ['', 'Save as PDF']];
  return (
    field('Printer', menu('printer', list, printer)) +
    (isPdf(job)
      ? ''
      : field('Copies', `<input name="copies" type="number" min="1" max="99" value="${copies}">`)) +
    (isPdf(job)
      ? ''
      : field(
          'Pages',
          `<input name="pages" value="${esc(pages)}" placeholder="${count ? `All ${count}` : 'All'}" title="For example 1-3, 5" autocomplete="off" maxlength="60">`,
        )) +
    (isPdf(job) && job.source.kind === 'pdf'
      ? ''
      : field(
          'Paper',
          menu(
            'paper',
            sortedPapers(options.papers).map((id) => [id, paperName(id)]),
            options.paper,
          ),
        )) +
    (job.source.kind === 'pdf'
      ? ''
      : field(
          'Direction',
          menu(
            'landscape',
            [
              ['', 'Upright'],
              ['yes', 'On its side'],
            ],
            landscape ? 'yes' : '',
          ),
        )) +
    (isPdf(job)
      ? ''
      : field(
          'Pages per sheet',
          menu(
            'perSheet',
            ['1', '2', '4', '6', '9', '16'].map((n) => [n, n]),
            perSheet,
          ),
        )) +
    check('both', 'Print on both sides', both, !isPdf(job) && options.canBoth) +
    check('color', 'In color', options.color, !isPdf(job) && options.canColor) +
    (printers.length
      ? ''
      : `<p class="print-note">No printer has been added yet. <button type="button" class="link" ${on('print:add')}>Add a printer…</button></p>`)
  );
}

function draw(job) {
  const go = isPdf(job) ? 'Save' : 'Print';
  const { title } = job.source;
  const form = formOf(job);
  if (form) {
    const { name } = document.activeElement?.form === form ? document.activeElement : {};
    $('.print-controls', form).innerHTML = controls(job);
    const field = name && form.elements[name];
    if (field) field.focus();
    if (field?.type === 'text') field.setSelectionRange(field.value.length, field.value.length);
    $('.print-page', form).innerHTML = sheet(job);
    $('.primary', form).textContent = go;
    return;
  }
  job.form = openLayer(
    `<form class="dialog print-dialog glass thick" data-form="print" role="dialog" aria-label="Print"><div class="print-page" aria-hidden="true">${sheet(job)}</div><div class="print-side"><h2>Print</h2><p role="status">${esc(title)}</p><div class="print-controls">${controls(job)}</div><div class="print-buttons"><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">${go}</button></div></div></form>`,
    { dim: true, many: true },
  );
  jobs.set(job.form, job);
  $('.primary', job.form).focus();
}

/** Keeps what was typed when the dialog is drawn again. */
function read(job) {
  const { elements } = formOf(job);
  const text = (name, before) => elements[name]?.value ?? before;
  Object.assign(job, {
    printer: text('printer', job.printer),
    copies: Math.min(99, Math.max(1, Number(text('copies', job.copies)) || 1)),
    pages: text('pages', job.pages),
    landscape: elements.landscape ? elements.landscape.value === 'yes' : job.landscape,
    perSheet: text('perSheet', job.perSheet),
    both: elements.both?.checked ?? job.both,
  });
  job.options = {
    ...job.options,
    paper: text('paper', job.options.paper),
    color: elements.color?.checked ?? job.options.color,
  };
}

async function usePrinter(now, id) {
  now.printer = id;
  now.options = plain;
  const found = id ? await call('print.options', id).catch(() => null) : null;
  // Another printer was chosen before this one answered.
  if (now.printer !== id) return;
  if (formOf(now)) read(now);
  const { paper } = now.options;
  if (found?.papers.length)
    now.options =
      paper !== plain.paper && found.papers.includes(paper) ? { ...found, paper } : found;
  if (id) now.both = Boolean(found?.both);
  if (formOf(now)) draw(now);
}

/** Pages of a PDF are drawn by the programs that come with printing. */
async function lookAtPdf(now) {
  const found = await call('print.preview', { path: now.source.path }).catch(() => null);
  if (!found || !formOf(now)) return;
  Object.assign(now, { picture: found.picture, count: found.pages });
  read(now);
  draw(now);
}

/**
 * `source` has a title and either the path of a file with its kind, or html that is safe already.
 * `app` is who says what became of it.
 */
export async function openPrint(source) {
  if (!system)
    return notify(source.app, 'Print', 'Printing works on Universal OS, not in a browser.');
  const now = {
    source,
    printers: [],
    printer: '',
    options: plain,
    copies: 1,
    pages: '',
    landscape: false,
    both: false,
    perSheet: '1',
    picture: source.kind === 'picture' ? fileUrl(source.path) : '',
  };
  newest = now;
  const { printers } = await call('print.state').catch(() => ({ printers: [] }));
  if (newest !== now) return;
  now.printers = printers;
  now.printer = (printers.find(({ first }) => first) ?? printers[0])?.id ?? '';
  draw(now);
  await usePrinter(now, now.printer);
  if (source.kind === 'pdf') lookAtPdf(now);
}

/** Asks where the PDF goes. The dialog for printing comes back when that is cancelled. */
async function savePdf(now, wish) {
  const { app } = now.source;
  const kinds = [['.pdf', null, 'PDF']];
  const target = await chooseTarget(placeOfKind('documents'), wish.name, kinds, { isExact: true });
  if (!target) return draw(now);
  const { folder, name, path } = target;
  try {
    // The file itself was chosen, and it is this PDF already.
    const made =
      path === now.source.path
        ? { path }
        : await replacing(target, () => call('print.start', { ...wish, folder, name }));
    showChange(folder);
    notify(app, 'Saved as PDF', `${nameOf(made.path)} is in ${folderName(folder) || 'Home'}`, {
      act: () => runAction('files:open-path', made.path),
    });
  } catch ({ message }) {
    notify(app, 'The PDF was not saved', message);
  }
}

async function print(job) {
  read(job);
  const { source, printer, options, copies, pages, landscape, both, perSheet } = job;
  const wish = {
    title: source.title,
    name: pdfName(source.title),
    path: source.path,
    html: source.path ? undefined : source.html,
    printer,
    paper: options.paper,
    landscape,
    copies,
    pages,
    both: options.canBoth ? both : null,
    color: options.canColor ? options.color : null,
    sheet: Number(perSheet),
  };
  if (!printer) return savePdf(job, wish);
  const shown = formOf(job);
  const button = $('.primary', shown);
  const status = $('[role="status"]', shown);
  const label = button.textContent;
  Object.assign(button, { disabled: true, textContent: 'Sending…' });
  try {
    await call('print.start', wish);
    closeDialog(shown);
  } catch ({ message }) {
    if (!shown.isConnected) return notify(source.app, 'Not printed', message);
    status.textContent = message;
    status.classList.add('bad');
    Object.assign(button, { disabled: false, textContent: label });
  }
}

/** Prints a file from Files, the desktop or Photos. */
export function printFile(app, item) {
  const kind = paperKind(item);
  if (!item?.path || !kind)
    return notify(app, 'Print', 'Open this file, and print it from its own app.');
  return openPrint({ app, kind, title: item.name, path: item.path });
}

/** Text of our own apps. `mono` keeps columns in line, as code has them. */
export const printText = (app, title, text, mono = false) =>
  openPrint({
    app,
    kind: 'html',
    title,
    html: `<pre dir="auto" style="margin:0;white-space:pre-wrap;font:${mono ? "9.5pt/1.5 'JetBrains Mono','DejaVu Sans Mono',monospace" : 'inherit'}">${esc(text)}</pre>`,
  });

export function initPrintDialog() {
  registerActions({
    'print:file': (ref) => printFile('files', findItem(ref)),
    'print:add': () => {
      closeLayer();
      runAction('settings:open', 'printers');
    },
  });
  document.addEventListener('change', ({ target }) => {
    const job = jobs.get(target.form);
    if (!job) return;
    read(job);
    if (target.name === 'printer') usePrinter(job, target.value);
    else if (['paper', 'landscape', 'color'].includes(target.name))
      $('.print-page', target.form).innerHTML = sheet(job);
  });
  document.addEventListener('submit', ({ target }) => {
    if (jobs.has(target)) print(jobs.get(target));
  });
}
