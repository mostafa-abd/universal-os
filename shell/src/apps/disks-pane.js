/** Disks: everything that is built in or plugged in, with its health, and what can be done with it. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { call, installed, onSystem, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { findDisk } from '../data/disks.js';
import { formatBytes } from '../data/home-files.js';
import {
  aboutDisk,
  checkText,
  formatName,
  healthLine,
  isLoose,
  isSame,
  newFormats,
} from '../data/storage.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';
import { withEye } from '../shell/secret-fields.js';
import { renderWindow, windows } from '../shell/windows.js';
import { chooseFile } from './file-dialog.js';
import { choice, openForm, refuse } from './password-dialog.js';
import { button, group, heading, intro, LOOKING, problem, row, value } from './settings-rows.js';
import { askComputer, computer, loadComputer } from './warden.js';

let disks = null;
let error = '';
/** { device, text } while something is done with a disk. */
let work = null;
let timer = 0;
/** For each open question, the disk or the part that it is about, as it was when it was asked. */
const asked = new WeakMap();
let isOpen = () => false;

const draw = () => windows.has('settings') && renderWindow('settings');

async function look() {
  try {
    disks = await call('storage.disks');
    error = '';
  } catch ({ message }) {
    error = message;
  }
  draw();
}

const all = () =>
  (disks ?? []).flatMap((disk) => [disk, ...disk.parts.map((part) => ({ ...part, on: disk }))]);
const find = (device) => all().find((one) => one.device === device);
const nameOf = (one) => one.name || (one.on ? formatName(one.format) : 'Disk');

/* ---------- The pane ---------- */

const colors = ['#0a84ff', '#30b158', '#ff9f0a', '#af52de', '#ff2d55', '#5ac8fa'];
const buttons = (...list) => `<span class="setting-buttons">${list.join('')}</span>`;

function partRow(disk, part, i) {
  const busy = Boolean(work);
  const uses = part.system
    ? 'Used by the system'
    : part.locked
      ? 'Encrypted'
      : formatName(part.format);
  const acts =
    part.system || disk.kind === 'disc'
      ? []
      : [
          part.format ? button('disk:label', part.device, 'Rename…', busy) : '',
          part.format && !part.locked ? button('disk:repair', part.device, 'Check', busy) : '',
          button('disk:erase', part.device, 'Erase…', busy),
        ];
  return row(
    `<b class="storage-dot" style="background:${colors[i % colors.length]}"></b><span dir="auto">${esc(part.name || part.use || t(part.format ? 'No name' : 'Empty part'))}</span>`,
    buttons(`<span class="value">${formatBytes(part.size)}</span>`, ...acts),
    uses,
  );
}

function diskPart(disk) {
  const { device, parts, size } = disk;
  const busy = Boolean(work);
  const pieces = parts.map(
    (part, i) =>
      `<i style="width:${((part.size / size) * 100).toFixed(2)}%;background:${colors[i % colors.length]}"></i>`,
  );
  const running = work?.device === device || parts.some((part) => part.device === work?.device);
  const health = healthLine(disk.health);
  const acts = disk.system
    ? []
    : [
        isLoose(disk) ? button('disk:write', device, 'Write an Image…', busy) : '',
        disk.kind === 'disc' ? '' : button('disk:erase', device, 'Erase All…', busy),
      ];
  return `<div class="group storage"><p><b dir="auto">${esc(disk.name)}</b><span>${aboutDisk(disk)}</span></p><div class="storage-bar">${pieces.join('')}</div></div>${
    running ? `<p class="setting-note" role="status">${esc(work.text)}</p>` : ''
  }${disk.health?.state === 'bad' ? problem(health) : ''}${group(
    ...parts.map((part, i) => partRow(disk, part, i)),
    ...(parts.length ? [] : [value('It is empty', '')]),
    ...(health && disk.health.state !== 'bad' ? [row('Health', '', health)] : []),
    ...(acts.length ? [row('The whole disk', buttons(...acts))] : []),
  )}`;
}

function checkRow() {
  const { check } = computer() ?? {};
  const runs = check?.state === 'running';
  return row(
    'Check the disk of the system',
    button(runs ? 'disk:check-stop' : 'disk:check', '', runs ? 'Stop' : 'Check'),
    esc(checkText(check)),
  );
}

export function disksPane() {
  const head = intro('disks', 'All storage devices, inside the computer and connected to it.');
  if (!system) return head + group(value('Disks', 'Available on a real computer'));
  if (!disks) return head + (error ? problem(error) : group(LOOKING));
  return `${head}${problem(error)}${disks.map(diskPart).join('') || group(value('No disk was found', ''))}${installed ? heading('Check') + group(checkRow()) : ''}<p class="setting-note">A part of a disk cannot be made smaller or larger here. Erase All can divide a disk into up to four parts.</p>`;
}

/* ---------- Doing something ---------- */

const steps = { write: 'Writing', check: 'Comparing what was written' };

/**
 * Runs one job for what was asked about, and for nothing else that has its name by now. Resolves to
 * its answer, or throws what went wrong.
 */
async function run(one, text, what, values) {
  const { device } = one;
  work = { device, text };
  draw();
  try {
    disks = await call('storage.disks');
    if (!isSame(one, find(device)))
      throw new Error('This is not the same disk any longer. Nothing was changed.');
    return await call('storage.work', what, { disk: device, ...values });
  } finally {
    work = null;
    look();
  }
}

const needsPassword = (one) => !isLoose(one.on ?? one) && computer()?.password;
const passwordField = (one) =>
  needsPassword(one)
    ? withEye(
        '<input id="disk-owner" type="password" placeholder="Your password" aria-label="Your password" autocomplete="off" required maxlength="128">',
      )
    : '';

/** Sends a form of this file: it closes at once when the work takes long, and says how it ended. */
async function finish(form, title, job) {
  const go = $('.primary', form);
  const label = go.textContent;
  Object.assign(go, { disabled: true, textContent: 'Please wait…' });
  try {
    await job();
    closeDialog(form);
    return true;
  } catch ({ message }) {
    const text = message === 'password' ? 'This password is not correct' : message;
    if (!form.isConnected) return (notify('settings', title, text), false);
    Object.assign(go, { disabled: false, textContent: label });
    refuse(form, text);
    return false;
  }
}

function openQuestion(one, name, about) {
  openForm(name, about);
  asked.set($(`#layer > [data-form="${name}"]`), one);
}

function askErase(device) {
  const one = find(device);
  if (!one) return;
  const whole = !one.on;
  const inside = whole && one.parts.map(nameOf).join(', ');
  const options = newFormats.map(([id, name]) => [id, name]);
  openQuestion(one, 'disk-erase', {
    title: whole ? 'Erase this disk?' : 'Erase this part?',
    text: `Everything on “${esc(nameOf(one))}” (${formatBytes(one.size)}${inside ? `: ${esc(inside)}` : ''}) will be deleted permanently. It will not be moved to the Trash.`,
    fields: `<label class="field">New name<input id="erase-name" value="${esc(one.on ? one.name : '')}" autocomplete="off" maxlength="32" placeholder="Disk"></label>${choice('erase-format', 'Format', options, 'exfat')}<small id="erase-about">${newFormats[0][2]}</small>${
      whole
        ? choice(
            'erase-parts',
            'Divide into',
            [
              ['1', 'One part'],
              ['2', 'Two parts'],
              ['3', 'Three parts'],
              ['4', 'Four parts'],
            ],
            '1',
          )
        : ''
    }${withEye(`<input id="erase-secret" type="password" placeholder="Password (optional)" aria-label="Password for the disk" autocomplete="new-password" maxlength="128">`)}<small>With a password, only Linux computers can open it.</small>${passwordField(one)}`,
    go: 'Erase',
  });
}

function askLabel(device) {
  const one = find(device);
  if (!one) return;
  openQuestion(one, 'disk-label', {
    title: 'Name of the disk',
    text: 'Other computers also see this name.',
    fields: `<label class="field">Name<input id="label-name" value="${esc(one.name)}" autocomplete="off" required maxlength="32"></label>${passwordField(one)}`,
    go: 'Rename',
  });
}

async function repair(device) {
  const one = find(device);
  if (!one) return;
  if (needsPassword(one))
    return openQuestion(one, 'disk-repair', {
      title: `Check “${esc(nameOf(one))}”?`,
      text: 'Errors in its list of files are repaired. This can take some minutes.',
      fields: passwordField(one),
      go: 'Check',
    });
  await run(one, 'Checking…', 'repair', {}).then(
    (answer) => told(one, answer),
    ({ message }) => notify('settings', nameOf(one), message),
  );
}

const told = (one, answer) =>
  notify(
    'settings',
    nameOf(one),
    answer === 'repaired' ? 'Errors were found and repaired.' : 'No errors were found.',
  );

/* ---------- A disk image ---------- */

function askWrite(device, file) {
  const one = find(device);
  if (!one || !file) return;
  const name = file.slice(file.lastIndexOf('/') + 1);
  openQuestion(one, 'disk-write', {
    title: 'Write this image?',
    text: `“${esc(name)}” uses the whole of “${esc(nameOf(one))}” (${formatBytes(one.size)}). Everything that is on it now will be deleted permanently.`,
    fields: '',
    go: 'Write',
    data: `data-file="${esc(file)}"`,
  });
}

const chooseImage = async (device) =>
  askWrite(
    device,
    await chooseFile('Downloads', 'Choose a disk image', /\.(iso|img|raw)$/i, 'Choose'),
  );

/** From Files: first the stick, then the question. */
async function writeFile(file) {
  await look();
  const sticks = (disks ?? []).filter((disk) => isLoose(disk) && !disk.system);
  if (sticks.length === 1) return askWrite(sticks[0].device, file);
  const rows = sticks.map(
    (disk) =>
      `<button class="version" ${on('disk:write-to', `${disk.device} ${file}`)}><b dir="auto">${esc(disk.name)}</b><small>${formatBytes(disk.size)}</small></button>`,
  );
  openLayer(
    `<div class="dialog versions glass thick" role="dialog" aria-label="Write to a USB stick"><span class="way-icon">${symbol('disk')}</span><h2>Write to a USB stick</h2><p>${rows.length ? 'Choose a disk. Everything on it will be deleted.' : 'Connect a USB stick, and try again.'}</p>${rows.join('')}<div><button ${on('layer:close')}>${rows.length ? 'Cancel' : 'OK'}</button></div></div>`,
    { dim: true },
  );
}

/** Writing takes minutes, so the dialog closes and the pane shows how far it is. */
function write(one, file) {
  closeLayer();
  runAction('settings:open', 'disks');
  run(one, 'Writing…', 'write', { file }).then(
    () =>
      notify(
        'settings',
        nameOf(one),
        'The image was written, and every byte was compared. A computer can now start from it.',
      ),
    ({ message }) => notify('settings', 'The image was not written', message),
  );
}

/* ---------- Start ---------- */

function submit(form) {
  const one = asked.get(form);
  const password = $('#disk-owner')?.value ?? '';
  const kind = form.dataset.form;
  if (kind === 'disk-write') return write(one, form.dataset.file);
  if (kind === 'disk-label')
    return finish(form, 'The name was not changed', () =>
      run(one, 'Changing the name…', 'label', { name: $('#label-name').value, password }),
    );
  if (kind === 'disk-repair')
    return finish(form, nameOf(one), async () =>
      told(one, await run(one, 'Checking…', 'repair', { password })),
    );
  if (kind === 'disk-erase')
    finish(form, 'The disk was not erased', () =>
      run(one, 'Erasing…', 'erase', {
        name: $('#erase-name').value,
        format: $('#erase-format').value,
        parts: Number($('#erase-parts')?.value ?? 1),
        secret: $('#erase-secret').value,
        password,
      }),
    ).then((done) => done && notify('settings', nameOf(one), 'It is empty and ready for use.'));
}

/** While the disk of the system is checked, the numbers grow. */
async function follow() {
  clearTimeout(timer);
  const state = await loadComputer();
  if (state?.check?.state === 'running' && windows.has('settings'))
    timer = setTimeout(follow, 4000);
}

export function openDisksPane() {
  if (!system) return;
  look();
  follow();
}

/** `open` tells whether this pane is on the screen. */
export function initDisksPane(open) {
  isOpen = open;
  // A stick that comes or goes. During a job the disks come and go by themselves.
  onSystem('disks', () => isOpen() && !work && look());
  onSystem('disk', ({ step, percent }) => {
    if (!work) return;
    work.text = `${steps[step] ?? 'Working'}… ${percent}%. Do not disconnect it.`;
    draw();
  });
  registerActions({
    'disk:erase': askErase,
    'disk:label': askLabel,
    'disk:repair': repair,
    'disk:write': chooseImage,
    'disk:write-file': writeFile,
    'disk:write-to': (value) => {
      const at = value.indexOf(' ');
      askWrite(value.slice(0, at), value.slice(at + 1));
    },
    'disk:check': () => askComputer('The check did not start', 'check').then(follow),
    'disk:check-stop': () =>
      askComputer('The check continues', 'check', { stop: true }).then(follow),
    /** From the menu of a disk in Files, which knows it by its number. */
    'disks:erase': async (id) => {
      const known = findDisk(id);
      await Promise.all([look(), loadComputer()]);
      const same = (one) =>
        one.on && one.name === known?.name && Math.abs(one.size - known.size) < 1e8;
      const part = all().find(same);
      if (part) askErase(part.on.parts.length === 1 ? part.on.device : part.device);
      else runAction('settings:open', 'disks');
    },
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form?.startsWith('disk-') && target.dataset.form !== 'disk-password')
      submit(target);
  });
  document.addEventListener('change', ({ target }) => {
    if (target.id === 'erase-format')
      $('#erase-about').textContent = newFormats.find(([id]) => id === target.value)[2];
  });
}
