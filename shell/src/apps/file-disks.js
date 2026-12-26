/** The disks that are plugged in: their rows in Files, their icons on the desktop, and ejecting. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, onSystem } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { diskName, setDiskLook, SYSTEM_DISK } from '../data/app-looks.js';
import { isArchive } from '../data/archives.js';
import { diskPath, findDisk, listDisks, setDisks } from '../data/disks.js';
import { noteOpened } from '../data/file-history.js';
import { setDiskPlaces } from '../data/folders.js';
import { item as menuItem, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, openLayer } from '../shell/overlays.js';
import { askName } from './file-ask.js';
import { diskIconRow, diskPicture } from './file-icons.js';
import { openRows } from './file-rows.js';

/** Numbers of the disks that are being ejected. Their button rests that long. */
const leaving = new Set();
/** Images that are being opened, because a second click comes quickly. */
const opening = new Set();
let onChange = () => {};
let onLeave = () => {};

export const placeOfDisk = (id) => `disk-${id}`;
const isReady = ({ state }) => state === 'ready';
const ejecting = ({ server }) => (server ? 'Disconnect' : 'Eject');

/** An open disk is a folder like any other. The others first want a click. */
export const diskTarget = (disk) =>
  isReady(disk) ? ['files:go', placeOfDisk(disk.id)] : ['disks:open', String(disk.id)];

export const diskRows = (current) =>
  listDisks().map((disk) => {
    const [action, value] = diskTarget(disk);
    const icon =
      disk.state === 'locked'
        ? 'lock'
        : disk.server
          ? 'server'
          : disk.disc || disk.image
            ? 'disc'
            : 'disk';
    const side = {
      action: 'disks:eject',
      value: String(disk.id),
      label: `${ejecting(disk)} ${disk.name}`,
      icon: 'eject',
    };
    return {
      action,
      value,
      name: disk.name,
      icon: symbol(icon),
      selected: value === current,
      ...(disk.inside
        ? {}
        : leaving.has(disk.id)
          ? { count: disk.server ? 'Leaving…' : 'Ejecting…' }
          : { side }),
    };
  });

export const diskButton = (disk) =>
  `<button data-disk="${disk.id}" ${on(...diskTarget(disk))}>${diskPicture(disk)}<span>${esc(disk.name)}</span></button>`;

/* ---------- The disk of the system ---------- */

const FIRST_NAME = 'System Disk';
export const systemDiskName = () => diskName(SYSTEM_DISK) || FIRST_NAME;
export const systemDiskButton = () =>
  `<button data-disk="${SYSTEM_DISK}" ${on('files:go', 'home')}>${diskPicture()}<span>${systemDiskName()}</span></button>`;
const systemDiskMenu = () =>
  menuItem('Open', 'files:go', 'home') +
  openRows('home') +
  line +
  menuItem('Rename…', 'disks:rename', SYSTEM_DISK, { icon: 'pen' }) +
  diskIconRow(SYSTEM_DISK);

async function rename(id) {
  const isSystem = id === SYSTEM_DISK;
  const disk = isSystem ? { name: systemDiskName() } : findDisk(id);
  if (!disk) return;
  const isOther = isSystem && disk.name !== FIRST_NAME;
  const name = await askName({
    title: `Rename “${disk.name}”`,
    text: isSystem
      ? 'This name is shown on the desktop.'
      : 'The disk keeps this name, also on other computers. It is closed for a moment, so first close its files.',
    value: disk.name,
    reset: isOther ? 'Use Original Name' : '',
    longest: 32,
  });
  if (name === null || name === disk.name) return;
  if (isSystem) return setDiskLook(SYSTEM_DISK, { name: name === FIRST_NAME ? '' : name });
  onLeave(diskPath(disk.id));
  try {
    await call('disks.rename', disk.id, name);
  } catch ({ message }) {
    notify('files', disk.name, message);
  }
}

export function diskMenu(id) {
  if (id === SYSTEM_DISK) return systemDiskMenu();
  const disk = findDisk(id);
  if (!disk) return null;
  return (
    menuItem('Open', ...diskTarget(disk)) +
    (isReady(disk) ? openRows(placeOfDisk(id)) : '') +
    line +
    menuItem('Rename…', 'disks:rename', String(id), { icon: 'pen', disabled: !disk.canRename }) +
    diskIconRow(id, disk) +
    (disk.disc || disk.image || disk.inside ? '' : menuItem('Erase…', 'disks:erase', String(id))) +
    // A drive inside the computer stays connected.
    (disk.inside
      ? ''
      : menuItem(`${ejecting(disk)} “${esc(disk.name)}”`, 'disks:eject', String(id), {
          icon: 'eject',
          disabled: leaving.has(disk.id),
        }))
  );
}

/* ---------- Opening ---------- */

const say = (title, text, more = '') =>
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="${esc(title)}"><span class="way-icon">${symbol('disk')}</span><h2>${esc(title)}</h2><p>${esc(text)}</p><div>${more || ''}<button class="primary" ${on('layer:close')}>OK</button></div></div>`,
    { dim: true },
  );

function askPassword({ id, name }) {
  openLayer(
    `<form class="dialog password-dialog glass thick" data-form="disk-password" data-disk="${id}" role="dialog" aria-label="Password for the disk"><span class="way-icon">${symbol('lock')}</span><h2>Unlock “${esc(name)}”</h2><p>This disk is encrypted. Enter its password to open it.</p><input id="disk-password" type="password" aria-label="Password" autocomplete="off" spellcheck="false" required maxlength="512"><label><input type="checkbox" id="disk-show"> Show password</label><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Unlock</button></div></form>`,
    { dim: true },
  );
  $('#disk-password').focus();
}

async function unlock(form) {
  const field = $('#disk-password', form);
  const go = $('.primary', form);
  Object.assign(go, { disabled: true, textContent: 'Unlocking…' });
  try {
    const id = await call('disks.unlock', Number(form.dataset.disk), field.value);
    if (!form.isConnected) return;
    closeDialog(form);
    await load();
    show(id);
  } catch ({ message }) {
    if (!form.isConnected) return;
    Object.assign(go, { disabled: false, textContent: 'Unlock' });
    $('p', form).textContent = message;
    field.select();
  }
}

/** Shows what is on a disk, or says why that is not possible. */
function show(id) {
  const disk = findDisk(id);
  if (!disk) return;
  if (isReady(disk)) runAction('files:go', placeOfDisk(id));
  else if (disk.note) say(disk.name, disk.note);
}

async function open(id) {
  const disk = findDisk(id);
  if (!disk) return;
  if (disk.state === 'locked') return askPassword(disk);
  if (disk.state === 'broken') return show(id);
  if (disk.state === 'closed') {
    try {
      await call('disks.open', disk.id);
    } catch ({ message }) {
      return say(disk.name, message);
    }
    await load();
  }
  show(id);
}

/** Files that hold a whole disk. */
export const isImage = (name) => /\.(iso|img)$/i.test(name);

/** Shows an image as a disk until it is ejected. The file itself is never changed. */
async function openImage(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (opening.has(path)) return;
  opening.add(path);
  const slow = setTimeout(() => notify('files', name, 'Opening the disk in this file.'), 2500);
  try {
    const id = await call('disks.image', path);
    noteOpened(path);
    await load();
    await open(id);
  } catch ({ message }) {
    say(
      `“${name}” cannot be opened as a disk`,
      message,
      isArchive(name) && `<button ${on('archives:open', path)}>Open as Archive</button>`,
    );
  } finally {
    clearTimeout(slow);
    opening.delete(path);
  }
}

/* ---------- Ejecting ---------- */

async function eject(id) {
  const disk = findDisk(id);
  if (!disk || leaving.has(disk.id)) return;
  leaving.add(disk.id);
  // Pictures, songs and films of this disk that are open would keep it busy.
  onLeave(diskPath(disk.id));
  onChange();
  // A large file can still be on its way to a slow stick.
  const slow = setTimeout(
    () =>
      notify(
        'files',
        disk.name,
        disk.server
          ? 'Files are still being sent to the server.'
          : disk.image
            ? 'The disk is still being closed.'
            : 'The disk is still being written. Do not disconnect it until this is finished.',
      ),
    2500,
  );
  try {
    const { disc } = await call('disks.eject', disk.id);
    // Leaving a server or an image needs no word: its row disappears.
    if (!disk.server && !disk.image)
      notify(
        'files',
        disk.name,
        disc ? 'You can remove the disc now.' : 'You can disconnect it now.',
      );
  } catch ({ message }) {
    notify('files', disk.name, message);
  }
  clearTimeout(slow);
  leaving.delete(disk.id);
  onChange();
}

/* ---------- News ---------- */

function accept({ disks, lost = [] }) {
  const before = listDisks();
  setDisks(disks);
  for (const { id } of before)
    if (!disks.some((disk) => disk.id === id && isReady(disk))) onLeave(diskPath(id));
  setDiskPlaces(disks.filter(isReady));
  const form = $('[data-form="disk-password"]');
  // While it unlocks, the answer closes the dialog and shows the disk.
  const isUnlocking = $('.primary', form ?? document)?.disabled;
  if (form && !isUnlocking && findDisk(form.dataset.disk)?.state !== 'locked') closeDialog(form);
  for (const disk of disks)
    if (disk.readOnly && disk.note && !before.some(({ id, note }) => id === disk.id && note))
      notify('files', disk.name, disk.note);
  for (const name of lost)
    notify(
      'files',
      name,
      'This disk was disconnected without being ejected, so files on it can be damaged. Eject it first the next time.',
    );
  onChange();
}

const load = () => call('disks.list').then(accept, () => {});
/** Opens a disk or server that was just connected. */
export const showDisk = (id) => load().then(() => show(id));

/** `changed()` draws the rows again, and `leave(path)` closes what is open from a disk. */
export function initDisks({ changed, leave }) {
  onChange = changed;
  onLeave = leave;
  registerActions({
    'disks:open': open,
    'disks:image': openImage,
    'disks:eject': eject,
    'disks:rename': rename,
  });
  document.addEventListener('submit', (event) => {
    if (event.target.dataset.form !== 'disk-password') return;
    event.preventDefault();
    unlock(event.target);
  });
  document.addEventListener('change', ({ target: box }) => {
    if (box.id === 'disk-show') $('#disk-password').type = box.checked ? 'text' : 'password';
  });
  onSystem('disks', accept);
  load();
}
