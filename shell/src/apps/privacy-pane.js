/** Privacy & Security: what protects the computer at a glance, and the ways to change it. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs } from '../core/prefs.js';
import { call, installed, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { listsText, lookUpPage, overview, summary } from '../data/safety.js';
import { knownAccount, loadAccount } from '../shell/account.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';
import { nowUsed } from '../shell/uses-signs.js';
import { renderWindow } from '../shell/windows.js';
import { chooseAnything, chooseFile } from './file-dialog.js';
import { loadScreen, screenState } from './sharing-pane.js';
import { locksPart } from './privacy-locks.js';
import { button, group, heading, intro, LOOKING, row } from './settings-rows.js';
import { computer, getPart, loadComputer, part, partProblem, partRow } from './warden.js';

let safety = null;
/** What the scanner does now: { name } while it looks. */
let scan = null;

const draw = () => renderWindow('settings');
/** For the demo in a browser. */
const sample = {
  installed: true,
  account: { encrypted: true },
  computer: { firewall: { mode: 'on', ports: [] }, extras: { parts: [] } },
  safety: { secureBoot: true, confined: true, location: false },
};

const marks = { good: ['check', 'Good'], warn: ['info', 'Attention'], plain: ['info', 'Note'] };
const mark = (state) =>
  `<i class="safe-mark is-${state}" role="img" aria-label="${marks[state][1]}">${symbol(marks[state][0], 2.6)}</i>`;

const line = ({ name, state, text, action, value, label }) =>
  `<div class="setting safe-row">${mark(state)}<span>${name}<small>${esc(text)}</small></span>${action ? button(action, value, label) : ''}</div>`;

export function privacyPane() {
  const head = intro('privacy', 'What protects this computer, and what apps may do.');
  const rows = overview(
    system
      ? {
          installed,
          account: knownAccount(),
          computer: computer(),
          safety,
          prefs,
          screen: screenState(),
        }
      : { ...sample, prefs },
  );
  const [state, text] = summary(rows);
  const used = nowUsed();
  return `${head}<div class="group safe-top">${mark(state)}<b>${text}</b></div>${group(...(rows.length ? rows.map(line) : [LOOKING]))}${heading('Apps')}${group(
    row(
      'App permissions',
      button('settings:open', 'permissions', 'Open…'),
      'Internet, camera, microphone and more, for each app',
    ),
    row(
      'Files',
      button('settings:open', 'app-files', 'Open…'),
      'Which folders each app may access and change',
    ),
    row('Photos', button('settings:open', 'app-photos', 'Open…'), 'Which apps may access Pictures'),
    row(
      'Camera and microphone now',
      `<span class="value short">${used ? 'In use' : 'Not in use'}</span>`,
      esc(used || 'An icon appears in the menu bar as soon as an app uses one of them'),
    ),
    locationRow(),
  )}${locksPart()}${system ? filesPart() : '<p class="setting-note">This is a demo. On a real computer, it shows the actual status.</p>'}`;
}

function locationRow() {
  const there = (system ? safety : sample.safety)?.location;
  if (there === undefined) return row('Location', '<span class="value short">Searching…</span>');
  return there
    ? row(
        'Location',
        '<span class="value short">Possible</span>',
        'A program that tells apps where you are was added to this computer',
      )
    : row(
        'Location',
        '<span class="value short">Off</span>',
        'There is no program on this computer that tells apps where you are',
      );
}

const filesPart = () =>
  `${heading('Files')}${group(
    row(
      'Check a file',
      button('safety:choose', '', 'Choose…'),
      'Asks VirusTotal whether scanners recognize this file as malicious. Only its fingerprint is sent',
    ),
    partRow('scanner', 'Scanner for malicious files', 'ClamAV. It only runs when you start it', {
      onlyGet: true,
    }),
    part('scanner').there &&
      row(
        'Scan a file or folder',
        scan ? '<span class="value">Searching…</span>' : button('scan:choose', '', 'Choose…'),
        scan ? esc(scan.name) : `${listsText(safety?.lists)}It requires 1.5 GB of free memory`,
      ),
  )}${partProblem()}`;

/* ---------- Looking up a file ---------- */

function askLookUp(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Check this file?"><span class="way-icon">${symbol('info')}</span><h2>Check “<span dir="auto">${esc(name)}</span>”?</h2><p>VirusTotal opens in Brave and shows the results of about 70 scanners. Only the fingerprint of the file is sent, not the file and not its name. An unknown file is not necessarily safe.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('safety:look-up', path)}>Look Up</button></div></div>`,
    { dim: true },
  );
}

async function lookUp(path) {
  closeLayer();
  try {
    await call('web.open', lookUpPage(await call('safety.fingerprint', path)));
  } catch ({ message }) {
    notify('settings', 'The file could not be checked', message);
  }
}

/* ---------- Looking through files here ---------- */

const DAY = 24;

/** The lists of bad files change every day. Without a network the old ones have to do. */
async function freshLists() {
  if (safety?.lists != null && safety.lists < DAY) return;
  await getPart('scanner');
  safety = await call('safety.state').catch(() => safety);
}

async function look(path) {
  if (scan) return;
  scan = { name: path ? path.slice(path.lastIndexOf('/') + 1) : 'Home' };
  draw();
  try {
    await freshLists();
    showFound(await call('safety.scan', path));
  } catch ({ message }) {
    notify('settings', 'The scan was not completed', message);
  }
  scan = null;
  draw();
}

function showFound({ files, found }) {
  if (!found.length)
    return notify(
      'settings',
      'No malicious files were found',
      `${files} ${files === 1 ? 'file' : 'files'} checked.`,
    );
  const rows = found
    .map(
      ({ file, page, name }) =>
        `<div class="pick-row"><span><b dir="auto">${esc(file.slice(file.lastIndexOf('/') + 1))}</b><small>${esc(name)}</small></span>${page == null ? '' : button('scan:trash', page, 'Move to Trash')}</div>`,
    )
    .join('');
  openLayer(
    `<div class="dialog file-picker found-bad glass thick" role="alertdialog" aria-label="Malicious files"><header><h2>${found.length === 1 ? 'One malicious file' : `${found.length} malicious files`}</h2></header><section>${rows}</section><p>Do not open them. A scanner can also be wrong about a file.</p><div><button class="primary" ${on('layer:close')}>Done</button></div></div>`,
    { dim: true },
  );
}

async function trash(path, button) {
  try {
    await call('files.trash', path);
    const dialog = button.closest('.found-bad');
    button.closest('.pick-row').remove();
    if (!$('.pick-row', dialog)) closeDialog(dialog);
  } catch ({ message }) {
    button.disabled = true;
    notify('settings', 'It could not be moved', message);
  }
}

export async function openPrivacyPane() {
  if (!system) return;
  loadComputer();
  loadScreen();
  loadAccount().then(draw);
  safety = await call('safety.state').catch(() => null);
  draw();
}

export const initPrivacyPane = () =>
  registerActions({
    'safety:choose': async () => {
      const path = await chooseFile('Downloads', 'Choose a file', null, 'Next');
      if (path) askLookUp(path);
    },
    'safety:ask': askLookUp,
    'safety:look-up': lookUp,
    'scan:choose': async () => {
      const path = await chooseAnything('', 'Check');
      if (path !== null) look(path);
    },
    'scan:trash': trash,
  });
