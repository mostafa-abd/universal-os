/** The pages of the installer about Windows: its partitions, and the files and programs that stay. */
import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { call, system } from '../core/system.js';
import {
  choose,
  describeProgram,
  emptyText,
  fateOf,
  groupsOf,
  hasPackage,
  hasPasswords,
  idOf,
  isKept,
  isMixed,
  largest,
  listOf,
  movingFor,
  nameOf,
  partName,
  programNow,
  sampleInside,
  sampleLook,
  sampleRoom,
  topOf,
  sampleSizes,
  unreadFolder,
  windowsIn,
} from '../data/setup-move.js';
import { sizeOf } from '../data/setup.js';
import { symbol } from '../art/icons.js';
import { ask } from './archive-dialogs.js';
import { button, group, heading, row, switchRow, value } from './settings-rows.js';

const fresh = () => ({
  /** What the installer has found on the disk. Null while it looks. */
  looked: null,
  problem: '',
  /** The number of the partition of Windows that was chosen. */
  windows: 0,
  files: {},
  programs: {},
  /** Folders that are open on the page, with what is in them. */
  open: {},
  sizes: {},
  /** How much room is required and available. Null while it is counted. */
  room: null,
  roomProblem: '',
  /** The largest things, as the page began to show them. */
  large: [],
  /** While Windows gets its place back. */
  busy: false,
});
let move = fresh();
/** An older question that is still being answered does not count any more. */
let round = 0;
let counting = 0;
let draw = () => {};
let disk = () => null;
let refresh = () => {};

const about = () => {
  const { id, size, state, removable } = disk();
  return { disk: id, size, state, removable };
};
const windows = () => windowsIn(move.looked).find(({ number }) => number === move.windows);
const list = () => listOf(move.looked, move.windows);
const drive = () => list().from?.drive ?? 'C';

export function forgetMove() {
  move = fresh();
  round += 1;
  counting += 1;
}

/** Whether the installation can go on with the partition that was chosen. */
export const moveReady = () => Boolean(windows() && !windows().problem && !move.busy);
/** Why it cannot go on yet, in a few words beside the buttons. */
export function moveHint() {
  if (move.busy) return 'Windows is being restored…';
  if (move.problem || windows()?.problem) return 'The reason is explained above.';
  return move.looked ? '' : 'Looking at the partitions…';
}
/** The same for the last question. */
export function roomHint() {
  if (move.roomProblem) return 'The reason is explained above.';
  if (!move.room) return 'Calculating…';
  return move.room.fits ? '' : 'More space is required.';
}
export const moveAnswers = () => ({ windows: move.windows, moving: movingFor(move) });
/** Until this is over, nothing else on the page can be chosen. */
export const isRestoring = () => move.busy;
export const partsNow = () => move.looked?.parts ?? [];

export async function lookAtWindows() {
  forgetMove();
  const mine = round;
  draw();
  try {
    const looked = system ? await call('install.look', about()) : sampleLook;
    if (mine !== round) return;
    move.looked = looked;
    const all = windowsIn(looked);
    move.windows = (all.find(({ problem }) => !problem) ?? all[0])?.number ?? 0;
    if (!all.length) move.problem = 'No Windows was found on this disk.';
  } catch (error) {
    if (mine !== round) return;
    move.problem = error.message;
  }
  draw();
}

/** One folder after the other, because all of them are on the same disk. */
export async function countSizes(paths = topOf(list()).map(({ from }) => from)) {
  const mine = round;
  for (const path of paths) {
    if (move.sizes[path] || !path.toLowerCase().startsWith(`${drive().toLowerCase()}:\\`)) continue;
    const answer = system
      ? await call('install.size', {
          ...about(),
          windows: move.windows,
          path,
          drive: drive(),
        }).catch(() => null)
      : { bytes: sampleSizes[path] ?? 1e9, count: 12, closed: 0 };
    if (mine !== round) return;
    if (answer) move.sizes[path] = answer;
    draw();
  }
}

/* ---------- The room ---------- */

export const roomFits = () => Boolean(move.room?.fits);
/** Not while it is counted. */
export const lacksRoom = () => move.room?.fits === false;

/** Asked again after every choice. Only the last answer counts. */
export async function countRoom(isNew = true) {
  counting += 1;
  const mine = counting;
  Object.assign(move, { room: null, roomProblem: '', ...(isNew ? { large: [] } : {}) });
  draw();
  try {
    const room = system
      ? await call('install.room', { ...about(), windows: move.windows, moving: movingFor(move) })
      : sampleRoom(Object.keys(move.files).filter((path) => !move.files[path]));
    if (mine !== counting) return;
    Object.assign(move, { room, large: largest(room, move.large) });
  } catch (error) {
    if (mine !== counting) return;
    move.roomProblem = error.message;
  }
  draw();
}

const isItemKept = ({ kind, id, from }) => {
  if (kind === 'file') return isKept(from, list(), move.files);
  const program = list().programs.find((one) => one.id === id);
  return Boolean(program) && programNow(program, move.programs).keep;
};

function roomNote({ required, available, fits }) {
  if (fits)
    return '<p class="setting-note">There is enough space for everything that you keep.</p>';
  return `<p class="setting-problem" role="alert">There is not enough space, so the installation cannot start. ${sizeOf(required - available)} more are required. Turn off something below, or go back and keep fewer files and programs.</p>`;
}

/** Below the last question: what is required, what is available, and what takes the most. */
export function roomPart() {
  if (move.roomProblem)
    return `<p class="setting-problem" role="alert">${esc(move.roomProblem)}</p>`;
  const { room } = move;
  const item = (one) => {
    const name = one.kind === 'file' ? nameOf(one.from) : one.name;
    const facts = [sizeOf(one.bytes), one.kind === 'file' ? one.from : ''].filter(Boolean);
    return `<div class="setting"><span><bdi>${esc(name)}</bdi><small>${facts.map((fact) => `<bdi>${esc(fact)}</bdi>`).join(' · ')}</small></span><button class="switch" role="switch" aria-checked="${isItemKept(one)}" aria-label="${esc(name)}" ${on('move:large', idOf(one))}><i></i></button></div>`;
  };
  return (
    heading('Space on the drive of Windows') +
    group(
      value('Required', room ? sizeOf(room.required) : 'Calculating…'),
      value('Available', room ? sizeOf(room.available) : 'Calculating…'),
    ) +
    (room ? roomNote(room) : '') +
    (room?.unread ? damaged : '') +
    (room?.later
      ? `<p class="setting-note">Programs on other drives (${sizeOf(room.later)}) are transferred when there is enough space. Their files remain on those drives.</p>`
      : '') +
    (room?.away ?? [])
      .map(
        ({ name, drive: letter }) =>
          `<p class="setting-note">${esc(`“${name}” has files on drive ${letter}, which was not found. They can be transferred later, when that drive is connected.`)}</p>`,
      )
      .join('') +
    (move.large.length
      ? heading('What requires the most space') + group(...move.large.map(item))
      : '')
  );
}

function switchLarge(key) {
  const one = move.large.find((other) => idOf(other) === key);
  if (!one) return;
  const keep = !isItemKept(one);
  if (one.kind === 'file') move.files = choose(move.files, one.from, keep, list());
  else setProgram(one.id, { keep });
  countRoom(false);
}

/* ---------- The disk ---------- */

/** Every partition with what happens to it, below the choice of the disk. */
export function windowsPart() {
  if (move.busy) return group(value('Windows is being restored…', ''));
  if (move.problem) return `<p class="setting-problem" role="alert">${esc(move.problem)}</p>`;
  if (!move.looked) return group(value('Looking at the partitions…', ''));
  const all = windowsIn(move.looked);
  const chosen = windows();
  const choice = (part) =>
    `<button class="setting setup-disk" ${on('move:windows', part.number)} aria-pressed="${part.number === move.windows}"><span>${esc(partName(part))}<small>${sizeOf(part.size)}</small></span>${part.number === move.windows ? symbol('check', 2.6) : ''}</button>`;
  return (
    (all.length > 1 ? heading('Which Windows is replaced?') + group(...all.map(choice)) : '') +
    heading('What happens to each partition') +
    group(
      ...move.looked.parts.map((part) =>
        row(
          esc(partName(part)),
          `<span class="value">${sizeOf(part.size)}</span>`,
          part.kind === 'windows' && part !== chosen ? 'Remains unchanged' : fateOf(part),
        ),
      ),
    ) +
    (chosen?.problem
      ? `<p class="setting-problem" role="alert">${esc(chosen.problem)}</p>`
      : '<p class="setting-note">The page file and the sleep file of Windows are deleted to gain space. Windows creates them again. Until you remove Windows, you can return to it.</p>') +
    (chosen?.back
      ? group(
          row(
            'An earlier installation has changed this disk',
            button('move:back', '', 'Go Back to Windows…'),
            'Windows receives its full space again',
          ),
        )
      : '')
  );
}

async function goBack() {
  const question = { ...about(), confirmed: true };
  const yes = await ask(
    'Go back to Windows?',
    'The old partitions are restored, and the computer starts Windows again. All files of Windows are kept. Everything that was created or changed in Universal OS on this disk is deleted.',
    [
      ['', 'Cancel'],
      ['back', 'Go Back to Windows'],
    ],
    '',
    'setup',
  );
  if (yes !== 'back') return;
  move.busy = true;
  draw();
  let problem = '';
  try {
    if (system) await call('install.back', question);
  } catch (error) {
    problem = error.message;
  }
  await refresh();
  // The list of the disks was read again, and this has to stay on the page.
  move.problem = problem || 'Windows was restored. You can restart the computer now.';
  draw();
}

/* ---------- Files ---------- */

const isLoading = (path) => move.open[path] === 'loading';

function fileRow(path, isFolder, depth) {
  const keep = isKept(path, list(), move.files);
  const size = move.sizes[path];
  const facts = [
    size ? sizeOf(size.bytes) : '',
    isMixed(path, list(), move.files) ? 'Only a part of it is kept' : '',
    size?.closed ? `${size.closed} files can only be opened by Windows` : '',
  ].filter(Boolean);
  const open = isFolder
    ? `<button class="text-button" ${on('move:open', path)} aria-expanded="${Boolean(move.open[path])}" aria-label="${esc(nameOf(path))}">${move.open[path] ? 'Close' : 'Open'}</button>`
    : '';
  const own = `<div class="setting setup-path" style="--depth:${depth}"><span><bdi>${esc(nameOf(path))}</bdi>${facts.length ? `<small>${facts.map(esc).join(' · ')}</small>` : ''}</span>${open}<button class="switch" role="switch" aria-checked="${keep}" aria-label="${esc(nameOf(path))}" ${on('move:file', path)}><i></i></button></div>`;
  const inside = move.open[path];
  if (!inside) return [own];
  if (isLoading(path)) return [own, value('Opening the folder…', '')];
  return [
    own,
    ...inside.items.flatMap((item) => fileRow(item.from, item.folder, depth + 1)),
    inside.more ? value(`${inside.more} more items follow the choice of the folder`, '') : '',
    inside.items.length ? '' : value(emptyText(inside), ''),
  ];
}

const closedFiles = () => Object.values(move.sizes).reduce((sum, { closed }) => sum + closed, 0);

/** An error of the disk is not an empty folder, so it is said wherever something is counted. */
const damaged =
  '<p class="setting-problem" role="alert">Some files or folders could not be read, so they are not included in these sizes. The disk may be damaged. Start Windows, let it check this drive, and then start this installer again.</p>';
const isDamaged = () =>
  Boolean(windows()?.unread?.length) ||
  [...Object.values(move.sizes), ...Object.values(move.open)].some(({ unread }) => unread);
const unreadNames = () =>
  windows()?.unread?.length
    ? group(...windows().unread.map((path) => value('Cannot be read', `<bdi>${esc(path)}</bdi>`)))
    : '';

/** Everything that is kept, as far as its size is known. */
function keptBytes() {
  const kept = topOf(list()).filter(
    ({ from }) => isKept(from, list(), move.files) || isMixed(from, list(), move.files),
  );
  const size = sizeOf(kept.reduce((sum, { from }) => sum + (move.sizes[from]?.bytes ?? 0), 0));
  // The sizes are those of whole folders. The last page counts exactly.
  return kept.some(({ from }) => isMixed(from, list(), move.files)) ? `At most ${size}` : size;
}

export const movePages = {
  files: () => ({
    title: 'Files That You Keep',
    text: 'Everything is kept unless you turn it off. After the first start, these files are moved to your home folder.',
    html:
      groupsOf(list())
        .map(
          ([title, files]) =>
            heading(esc(title)) + group(...files.flatMap(({ from }) => fileRow(from, true, 0))),
        )
        .join('') +
      group(value('Kept in total', keptBytes())) +
      (isDamaged() ? damaged + unreadNames() : '') +
      (closedFiles()
        ? '<p class="setting-note">Some files are stored only on the internet, for example in OneDrive, or in a form that only Windows can open. Start Windows, download them there, and then start this installer again. Otherwise they are not moved.</p>'
        : '') +
      '<p class="setting-note">The contents of the Recycle Bin of Windows are not kept. To keep a file from it, start Windows, restore the file there, and then start this installer again.</p>' +
      '<p class="setting-note">What you turn off remains in Windows for now, and is deleted when you remove Windows at the end.</p>',
    next: 'Continue',
  }),

  programs: () => {
    const { programs, bare: isBare, nobody: isNobody } = list();
    const prepared = hasPackage(move.looked, move.windows);
    return {
      title: 'Programs That You Keep',
      text: 'For each program, choose whether it is kept, and whether its data is kept.',
      html:
        (prepared
          ? ''
          : unusedPackage() ||
            '<p class="setting-note">Windows has locked the sign-ins of some programs, such as Google Chrome. There you sign in once. If you want to keep these sign-ins too, run “Move to Universal OS” in Windows first. This is optional.</p>') +
        (isBare
          ? '<p class="setting-problem" role="alert">The list of programs in Windows could not be read, so only their names are known, and their data is not transferred. Start Windows, shut it down completely, and then start this installer again.</p>'
          : isNobody && !prepared
            ? '<p class="setting-problem" role="alert">The settings of your account in Windows could not be read. Programs that only you use, and the data of all programs, may be missing in this list. Start Windows, shut it down completely, and then start this installer again.</p>'
            : '') +
        (programs.length > 1
          ? `<div class="setting-end">${button('move:all', 'no', 'Keep None')}${button('move:all', 'yes', 'Keep All')}</div>`
          : '') +
        (programs.length
          ? programs.map(programRows).join('')
          : group(value('No program was found', ''))),
      next: 'Continue',
    };
  },
};

/** A folder of the program in Windows is there, but it cannot be used. */
function unusedPackage() {
  const { foreign, damaged: isBroken, package: other } = move.looked ?? {};
  if (isBroken)
    return '<p class="setting-problem" role="alert">The folder “Universal OS Move” was found, but it is damaged, so it is not used. Start Windows, run “Move to Universal OS” again, and then start this installer again. Without it, sign-ins cannot be moved.</p>';
  if (foreign || other)
    return '<p class="setting-problem" role="alert">The folder “Universal OS Move” was found, but it belongs to another Windows, so it is not used. Connect the drive with the correct folder, or start this Windows and run “Move to Universal OS” there. Then start this installer again. Without it, sign-ins cannot be moved.</p>';
  return '';
}

function programRows(program) {
  const { keep, data } = programNow(program, move.programs);
  const name = esc(program.name);
  return group(
    switchRow(name, keep, on('move:program', program.id), esc(describeProgram(program))),
    keep
      ? switchRow(
          'Keep its data',
          data,
          on('move:data', program.id),
          'Settings and everything that you saved in it',
        )
      : '',
    data && hasPasswords(program)
      ? '<p class="setup-locked">Passwords saved in this browser open only in Windows. If they are not synchronised with your account, start Windows and export them there before the installation.</p>'
      : '',
  );
}

async function openFolder(path) {
  if (move.open[path]) {
    delete move.open[path];
    return draw();
  }
  const mine = round;
  move.open[path] = 'loading';
  draw();
  const question = { ...about(), windows: move.windows, path, drive: drive() };
  const inside = system
    ? await call('install.inside', question).catch(() => unreadFolder)
    : sampleInside(path);
  if (mine !== round || !isLoading(path)) return;
  move.open[path] = inside;
  draw();
}

function setProgram(id, change) {
  const program = list().programs.find((one) => one.id === id);
  if (!program) return;
  move.programs[id] = { ...programNow(program, move.programs), ...change };
  draw();
}

/** `change` draws the window, `chosen` gives the disk, and `again` reads the disks again. */
export function initMove(change, chosen, again) {
  [draw, disk, refresh] = [change, chosen, again];
  registerActions({
    'move:windows': (number) => {
      if (Number(number) === move.windows) return;
      // Folders of the other one can have the same names, and are still being counted.
      round += 1;
      Object.assign(move, {
        windows: Number(number),
        files: {},
        programs: {},
        open: {},
        sizes: {},
      });
      draw();
    },
    'move:back': goBack,
    'move:open': openFolder,
    'move:file': (path) => {
      move.files = choose(move.files, path, !isKept(path, list(), move.files), list());
      draw();
    },
    'move:large': switchLarge,
    'move:program': (id) => {
      const program = list().programs.find((one) => one.id === id);
      if (program) setProgram(id, { keep: !programNow(program, move.programs).keep });
    },
    'move:data': (id) => {
      const program = list().programs.find((one) => one.id === id);
      if (program) setProgram(id, { data: !programNow(program, move.programs).data });
    },
    'move:all': (answer) => {
      for (const { id } of list().programs)
        move.programs[id] = { keep: answer === 'yes', data: answer === 'yes' };
      draw();
    },
  });
}
