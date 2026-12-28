/** Sharing: folders for Windows and Mac, printers, this screen, and a remote terminal. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, onSystem, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { notify } from '../shell/notifications.js';
import { closeLayer } from '../shell/overlays.js';
import { withEye } from '../shell/secret-fields.js';
import { renderWindow, windows } from '../shell/windows.js';
import { chooseFolder } from './file-dialog.js';
import { choice, openForm, refuse, say, send } from './password-dialog.js';
import {
  button,
  group,
  heading,
  intro,
  LOOKING,
  menuRow,
  row,
  switchRow,
  value,
} from './settings-rows.js';
import {
  askComputer,
  computer,
  getPart,
  loadComputer,
  part,
  partProblem,
  partRow,
  workOn,
} from './warden.js';

let screen = null;
export const screenState = () => screen;

const draw = () => windows.has('settings') && renderWindow('settings');
const WHY = 'Others in your network will be able to reach this computer.';

/* ---------- Folders ---------- */

const folders = () => computer().shares.folders;

function folderRow({ name, page, write }, i) {
  const menu = `<label class="select"><select data-share="${i}" aria-label="What others may do in ${esc(name)}"><option value="read" ${write ? '' : 'selected'}>Read only</option><option value="write" ${write ? 'selected' : ''}>Read and change</option></select>${symbol('select', 2.2)}</label>`;
  return row(
    `<span dir="auto">${esc(name)}</span>`,
    `<span class="setting-buttons">${page == null ? '' : menu}${button('share:remove', String(i), 'Stop Sharing')}</span>`,
    page == null ? 'This folder no longer exists' : esc(page || 'Home'),
  );
}

function folderPart() {
  const { name, shares } = computer();
  const { there, on: isOn } = part('folders');
  const rows = [
    partRow('folders', 'Share folders', 'For Windows, Mac and Linux computers in your network'),
  ];
  if (!there) return group(...rows);
  const how =
    isOn && shares.folders.length
      ? `<p class="setting-note">On Windows, type <b>\\\\${esc(name.plain)}</b> into the address bar of the Explorer. On a Mac, choose Go › Connect to Server and type <b>smb://${esc(name.plain)}.local</b>. The user is <b>${esc(shares.user)}</b>, with the password that you chose for sharing.</p>`
      : '';
  return `${group(...rows, ...shares.folders.map(folderRow))}<div class="setting-end"><span class="setting-buttons">${shares.secret ? button('share:secret', '', 'Change Password…') : ''}${button('share:add', '', 'Add a Folder…')}</span></div>${how}`;
}

/** The warden gets the whole list each time. A folder that is gone leaves it. */
const save = (list, secret = '') =>
  askComputer(
    'The folders were not shared',
    'share',
    {
      folders: list
        .filter(({ page }) => page != null)
        .map(({ name, page, write }) => ({ name, page, write })),
      secret,
    },
    WHY,
  );

function freeName(path) {
  const base = path ? path.slice(path.lastIndexOf('/') + 1) : 'Home';
  const plain = base.replace(/[\\/:*?"<>|[\]=;,+%$]/g, ' ').trim() || 'Folder';
  const taken = folders().map(({ name }) => name.toLowerCase());
  let name = plain;
  for (let i = 2; taken.includes(name.toLowerCase()); i++) name = `${plain} ${i}`;
  return name;
}

const askSecret = (path) =>
  openForm('share-secret', {
    title: 'Password for other computers',
    text: 'They ask for it when they open your shared folders. Do not use the one that you sign in with.',
    fields:
      withEye(
        '<input id="share-secret" type="password" placeholder="Password" aria-label="Password" autocomplete="new-password" required minlength="8" maxlength="100">',
      ) +
      withEye(
        '<input id="share-again" type="password" placeholder="Repeat" aria-label="Repeat" autocomplete="new-password" required maxlength="100">',
      ),
    go: 'Save',
    data: path == null ? '' : `data-path="${esc(path)}"`,
  });

/** The first folder also needs a password, and turns sharing on. */
async function addFolder(path) {
  if (!computer().shares.secret) return askSecret(path);
  const list = [...folders(), { name: freeName(path), page: path, write: false }];
  if ((await save(list)) && !part('folders').on)
    await askComputer('Sharing is not on', 'turn', { what: 'folders', on: true }, WHY);
}

/** From the menu of a folder in Files. */
async function shareFolder(path) {
  runAction('settings:open', 'sharing');
  await loadComputer();
  if (folders().some(({ page }) => page === path)) return;
  const { there, download } = part('folders');
  if (there) return addFolder(path);
  openForm('share-get', {
    title: 'Share this folder?',
    text: `Windows, Mac and Linux computers in your network can open it with a password. The part for this is downloaded once: ${download} MB.`,
    fields: '',
    go: 'Download',
    data: `data-path="${esc(path)}"`,
  });
}

async function submitGet({ dataset }) {
  closeLayer();
  if (await getPart('folders')) addFolder(dataset.path);
}

async function submitSecret(form) {
  const secret = $('#share-secret').value;
  if (secret !== $('#share-again').value)
    return refuse(form, 'The two passwords are not the same.');
  const { path } = form.dataset;
  const added = path == null ? [] : [{ name: freeName(path), page: path, write: false }];
  // The next question takes the place of this one.
  if (!(await save([...folders(), ...added], secret))) return;
  if (path != null && !part('folders').on)
    await askComputer('Sharing is not on', 'turn', { what: 'folders', on: true }, WHY);
}

/* ---------- Printers ---------- */

function printerPart() {
  const { there, on: isOn } = part('printing');
  if (!there || !isOn)
    return group(
      row(
        'Share printers',
        button('settings:open', 'printers', 'Printers…'),
        'Add a printer first',
      ),
    );
  const { sharesPrinters, name } = computer();
  const how = sharesPrinters
    ? `<p class="setting-note">Other computers and phones find them when they search for printers. If one does not, it can add <b>http://${esc(name.plain)}.local:631/printers/</b> with the name of the printer after it.</p>`
    : '';
  return `${group(
    switchRow(
      'Share printers',
      sharesPrinters,
      on('share:printers'),
      'Everyone in your network can print on them, without a password',
    ),
  )}${how}`;
}

const sharePrinters = () =>
  askComputer(
    'The printers were not shared',
    'printer-share',
    { on: !computer().sharesPrinters },
    WHY,
  );

/* ---------- The screen ---------- */

function screenPart() {
  const { there } = part('screen');
  const work = workOn('screen');
  const about = 'Use this computer from another one, or show another person your screen';
  if (!there || work) return group(partRow('screen', 'Share this screen', about));
  const isOn = Boolean(screen?.on);
  const rows = [switchRow('Share this screen', isOn, on('remote:switch'), about)];
  if (!isOn) return group(...rows);
  const viewers = screen.viewers;
  rows.push(
    value(
      'Connected now',
      viewers ? `${viewers}${screen.who ? `, last from ${esc(screen.who)}` : ''}` : 'No one',
    ),
    menuRow(
      'data-remote-control',
      'Others can',
      [
        ['yes', 'View and control'],
        ['no', 'View only'],
      ],
      screen.control ? 'yes' : 'no',
    ),
  );
  return `${group(...rows)}<div class="setting-end">${button('remote:ask', '', 'Change Password…')}</div><p class="setting-note">Open <b>${esc(screen.address ?? 'the address of this computer')}</b> with a VNC program such as TigerVNC, with the user <b>${esc(screen.user)}</b> and your password for this. ${screen.older ? 'Older programs may connect without encryption.' : 'Everything is encrypted.'} A sign stays in the menu bar as long as this is on. With several displays the first one is shown.</p>`;
}

const askScreen = () =>
  openForm('remote', {
    title: 'Share this screen',
    text: 'Anyone who knows this password can see your screen from your network. Do not use the one that you sign in with.',
    fields: `${withEye(`<input id="remote-secret" type="password" placeholder="${screen?.secret ? 'New password, or empty to keep the current one' : 'Password'}" aria-label="Password" autocomplete="new-password" ${screen?.secret ? '' : 'required'} minlength="8" maxlength="64">`)}${choice(
      'remote-older',
      'Programs',
      [
        ['no', 'Only programs that encrypt'],
        ['yes', 'Also Screen Sharing on a Mac'],
      ],
      screen?.older ? 'yes' : 'no',
    )}<small>Screen Sharing on a Mac only encrypts the password, not the picture.</small>`,
    go: 'Share',
  });

const wishes = { secret: '', older: null };

async function submitScreen(form) {
  Object.assign(wishes, {
    secret: $('#remote-secret').value,
    older: $('#remote-older').value === 'yes',
  });
  // Opening the door asks for the password of the user in a dialog of its own.
  if (!part('screen').on) {
    const isOpen = await askComputer(
      'The screen is not shared',
      'turn',
      { what: 'screen', on: true },
      WHY,
    );
    if (!isOpen) return;
    return start(wishes);
  }
  if (await send(form, 'Please wait…', () => call('remote.start', { ...wishes }))) loadScreen();
}

const start = (wish) =>
  call('remote.start', wish).then(accept, async ({ message }) => {
    await askComputer('', 'turn', { what: 'screen', on: false });
    say('The screen is not shared', esc(message));
  });

async function stop() {
  await call('remote.stop').then(accept, async ({ message }) => {
    notify('settings', 'The sharing of the screen did not end', message);
    // It says what is true, and the access is closed in any case.
    await loadScreen();
  });
  askComputer('The access is still open', 'turn', { what: 'screen', on: false });
}

function accept(state) {
  screen = state;
  draw();
}
export const loadScreen = () => call('remote.state').then(accept, () => {});

/* ---------- The pane ---------- */

function terminalPart() {
  const { on: isOn } = part('ssh');
  const how = isOn
    ? `<p class="setting-note">In a terminal on the other computer, type <b>ssh ${esc(computer().shares.user)}@${esc(screen?.address ?? computer().name.plain)}</b>. It asks for the password that you sign in with, so that one has to be a good one.</p>`
    : '';
  return `${group(partRow('ssh', 'Remote terminal (SSH)', 'For people who work with commands'))}${how}`;
}

export function sharingPane() {
  const head = intro('sharing', 'What other computers in your network can open here.');
  if (!system) return head + group(value('Sharing', 'Nothing is shared'));
  const all = computer();
  if (!all) return head + group(LOOKING);
  return `${head}${partProblem()}${heading('Folders')}${folderPart()}${heading('Printers')}${printerPart()}${heading('Screen')}${screenPart()}${heading('Terminal')}${terminalPart()}${group(
    row('Name in the network', button('settings:open', 'network', 'Change…'), esc(all.name.shown)),
    row(
      'Phones and nearby devices',
      button('settings:open', 'phone', 'Open…'),
      'Send files and links without these settings',
    ),
  )}<p class="setting-note">All of this is only available to devices in your own network. No one can reach it from the internet.</p>`;
}

export function openSharingPane() {
  if (!system) return;
  loadComputer();
  loadScreen();
}

export function initSharingPane() {
  registerActions({
    'share:add': async () => {
      const path = await chooseFolder('', 'Share');
      if (path) addFolder(path);
    },
    'share:folder': shareFolder,
    'share:remove': (at) => save(folders().filter((_, i) => i !== Number(at))),
    'share:secret': () => askSecret(null),
    'share:printers': sharePrinters,
    'remote:switch': () => (screen?.on ? stop() : askScreen()),
    'remote:ask': askScreen,
    'remote:stop': stop,
  });
  onSystem('remote', accept);
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'share-secret') submitSecret(target);
    if (target.dataset.form === 'share-get') submitGet(target);
    if (target.dataset.form === 'remote') submitScreen(target);
  });
  document.addEventListener('change', ({ target }) => {
    if (target.dataset.share)
      save(
        folders().map((folder, i) =>
          i === Number(target.dataset.share)
            ? { ...folder, write: target.value === 'write' }
            : folder,
        ),
      );
    if ('remoteControl' in target.dataset)
      call('remote.start', { control: target.value === 'yes' }).then(accept, ({ message }) => {
        notify('settings', 'The setting was not changed', message);
        loadScreen();
      });
  });
}
