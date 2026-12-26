/** Taking notes out as files, and bringing files in as notes. */
import { runAction } from '../core/actions.js';
import { readPage, textOf } from '../core/note-text.js';
import { call, system } from '../core/system.js';
import {
  canRead,
  fileName,
  filesOf,
  fromMarkdown,
  kinds,
  picturePath,
  toPrint,
  withPictures,
} from '../data/note-files.js';
import { placeOfKind } from '../data/places.js';
import {
  createFile,
  folderName,
  folderOf,
  listFolder,
  nameOf,
  openFile,
  startFolders,
  replacing,
} from '../data/text-files.js';
import { item, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { chooseFileOrFolder, chooseFolder, chooseTarget } from './file-dialog.js';
import { keepPicture } from './note-editor.js';

const APP = 'notes';
/** So many files come in at once. */
const MOST = 500;
const startPlace = () => (system ? placeOfKind('documents') : startFolders()[0].path);

/** Two actions use it, one for a note and one for a folder: "kind id". */
export const exportMenu = (action, id, { label = 'Export', disabled = false } = {}) =>
  submenu(
    label,
    Object.entries(kinds)
      .map(([kind, { name }]) => item(`${name}…`, action, `${kind} ${id}`))
      .join(''),
    { disabled },
  );

/* ---------- Out ---------- */

const done = (path, count, closed) =>
  notify(
    APP,
    count === 1 ? 'The note was saved' : `${count} notes were saved`,
    closed ? `${path}. Locked notes that are closed were left out.` : path,
    {
      actions: [['show', 'Show in Files']],
      act: () => runAction('files:show-path', path),
    },
  );

/** `closed` is the number of notes that nobody can read now. */
export async function exportNotes(notes, kind, title, { closed = 0 } = {}) {
  if (!notes.length)
    return notify(
      APP,
      'Nothing to export',
      closed ? 'First open the locked notes.' : 'There are no notes in this folder.',
    );
  const name = fileName(title);
  try {
    const path = await (kind === 'pdf' ? savePdf(notes, name) : saveFiles(notes, kind, name));
    if (path) done(path, notes.length, closed);
  } catch ({ message }) {
    notify(APP, 'The notes were not saved', message);
  }
}

async function savePdf(notes, name) {
  if (!system) throw new Error('A PDF can be made on the computer, but not in this demo.');
  const folder = await chooseFolder(startPlace(), 'Save Here');
  if (folder == null) return null;
  const { path } = await call('print.start', {
    ...{ title: name, name, html: toPrint(notes), printer: '', paper: 'A4', folder },
  });
  return path;
}

/** One note without a picture is one file. Everything else is a folder. */
async function saveFiles(notes, kind, name) {
  const what = filesOf(notes, kind);
  if (notes.length === 1 && !what.pictures.length) {
    const [file] = what.files;
    const target = await chooseTarget(startPlace(), file.name, [
      [file.name.slice(file.name.lastIndexOf('.')), null, ''],
    ]);
    if (!target) return null;
    // The dialog has asked already whether the old file is replaced.
    const make = () => createFile(target.folder, target.name, file.text);
    return (await replacing(target, make)).path;
  }
  if (!system) throw new Error('Several files can be saved on the computer, but not in this demo.');
  const folder = await chooseFolder(startPlace(), 'Save Here');
  return folder == null ? null : call('notes.export', folder, name, what);
}

/* ---------- In ---------- */

const GONE = 'script,style,head,title,template,noscript,iframe,object,svg,select,button';

/** Takes out of a web page what is no text, and the spaces that only its source has. */
function tidy(root) {
  root.querySelectorAll(GONE).forEach((node) => node.remove());
  const walk = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walk.nextNode()) texts.push(walk.currentNode);
  for (const text of texts) {
    if (text.parentElement.closest('pre')) continue;
    text.data = text.data.replace(/[ \t\r\n\f]+/g, ' ');
    if (text.data === ' ' && !text.previousElementSibling?.matches('a,b,i,u,s,em,strong,span,code'))
      text.remove();
  }
  root.querySelectorAll('td, th').forEach((cell) => cell.nextElementSibling && cell.append('  '));
  root
    .querySelectorAll('tr, dt, dd, figure, figcaption, header, footer, main, address')
    .forEach((part) => {
      const block = root.ownerDocument.createElement('div');
      block.append(...part.childNodes);
      part.replaceWith(block);
    });
  // A note has no links behind words, so the address stands beside them.
  root.querySelectorAll('a[href^="http"]').forEach((link) => {
    const address = link.getAttribute('href');
    const label = link.textContent.trim();
    if (label && label !== address) link.append(` (${address})`);
    else if (!label && !link.querySelector('img')) link.append(address);
  });
  root.querySelectorAll('li > input[type="checkbox"]').forEach((box) => {
    box.closest('ul')?.classList.add('checks');
    box.parentElement.classList.toggle('done', box.hasAttribute('checked'));
    box.remove();
  });
  return root;
}

/** The parser runs nothing and loads nothing. */
export function fromHtml(source) {
  const { body } = new DOMParser().parseFromString(source, 'text/html');
  const pictures = [];
  tidy(body);
  body.querySelectorAll('img').forEach((image) => {
    const address = image.getAttribute('src') ?? '';
    // Only numbers here. The names come when the pictures are there.
    image.dataset.picture = pictures.push({ address, alt: image.alt }) - 1;
  });
  const lines = readPage(body);
  for (const { runs } of lines) {
    if (runs.length) runs[0].text = runs[0].text.trimStart();
    if (runs.length) runs.at(-1).text = runs.at(-1).text.trimEnd();
  }
  return { text: textOf(lines).trim(), format: 1, pictures };
}

async function readNote(path) {
  const { text } = await openFile(path);
  if (/\.(txt|text)$/i.test(path)) return { text: text.replace(/\r\n?/g, '\n').trimEnd() };
  const read = /\.x?html?$/i.test(path) ? fromHtml(text) : fromMarkdown(text);
  const names = [];
  for (const { address } of read.pictures) {
    const place = system && picturePath(address, folderOf(path));
    names.push(place ? await keepPicture(place).catch(() => null) : null);
  }
  return withPictures(read, names);
}

/** Asks for a file or a folder, and hands over { notes, folder }. */
export async function importNotes(take) {
  const chosen = await chooseFileOrFolder(
    startPlace(),
    'Import Notes from a File or Folder',
    ({ name }) => canRead(name),
    'Import',
  );
  if (!chosen) return;
  try {
    const paths = chosen.path
      ? [chosen.path]
      : (await listFolder(chosen.folder))
          .filter(({ name }) => canRead(name))
          .map(({ path }) => path);
    if (!paths.length) throw new Error('There are no Markdown, HTML or text files in this folder.');
    if (paths.length > MOST)
      throw new Error(`Up to ${MOST} files can be imported at the same time.`);
    const notes = [];
    const failed = [];
    for (const path of paths) {
      const note = await readNote(path).catch(() => null);
      if (note?.text.trim()) notes.push(note);
      else failed.push(nameOf(path));
    }
    if (!notes.length) throw new Error('There is no text in these files that Notes can read.');
    take({ notes, folder: chosen.path ? '' : (folderName(chosen.folder) ?? 'Notes') });
    if (failed.length) notify(APP, 'Some files were left out', failed.slice(0, 5).join(', '));
  } catch ({ message }) {
    notify(APP, 'The notes could not be imported', message);
  }
}
