/** Privacy & Security in System Settings: what has a password, private traces, and new passwords. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { folderIcon, symbol } from '../art/icons.js';
import {
  agains,
  appLocks,
  canLockApp,
  hasAppLock,
  isAppLocked,
  onAppLocksChange,
  protectionOf,
} from '../data/app-locks.js';
import { appName, iconFor } from '../data/apps.js';
import { refreshFolders } from '../data/folders.js';
import { makePassword, strengthOf } from '../data/passwords.js';
import { shellId } from '../data/store-ids.js';
import { systemApps } from '../data/system-apps.js';
import { canLock, onVaultsChange, stays, vaults } from '../data/vaults.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { renderWindow } from '../shell/windows.js';
import { chooseFolder } from './file-dialog.js';
import { hiddenPart } from './hiding.js';
import { withLock } from './previews.js';
import { button, group, heading, menuRow, row } from './settings-rows.js';

/** Works without the internet and keeps everything in one encrypted file of the user. */
const MANAGER = 'linux-org.keepassxc.KeePassXC';
const VAULT = 'Personal Vault';

const buttons = (...list) => `<span class="setting-buttons">${list.join('')}</span>`;
const titled = (picture, name) =>
  `<span class="lock-name">${picture}<b dir="auto">${esc(name)}</b></span>`;
const select = (attribute, label, options, now) =>
  `<label class="select"><select ${attribute} aria-label="${label}">${options.map(([id, name]) => `<option value="${esc(id)}" ${id === now ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>${symbol('select', 2.2)}</label>`;

/* ---------- Folders ---------- */

function folderRow({ path, name, state, stay }) {
  const place = path.includes('/') ? path.split('/').slice(0, -1).join(' › ') : 'Home';
  return row(
    titled(withLock(folderIcon(), state), name),
    buttons(
      select(
        `data-vault-stay="${esc(path)}"`,
        `When “${esc(name)}” closes automatically`,
        stays,
        String(stay),
      ),
      state === 'open'
        ? button('vault:close', esc(path), 'Lock Now')
        : button('vault:open', esc(path), 'Unlock…'),
    ),
    esc(place),
  );
}

function folderPart() {
  const { folders, here, problem } = vaults();
  if (problem) return `<p class="setting-problem" role="alert">${esc(problem)}</p>`;
  if (!here)
    return group(
      row('Locked folders', '', 'The program that encrypts them is not on this computer'),
    );
  const hasOwn = folders.some(({ path }) => path === VAULT);
  return group(
    ...folders.map(folderRow),
    row(
      'Lock a folder',
      button('locks:folder', '', 'Choose…'),
      'You can also right-click a folder in Files',
    ),
    hasOwn
      ? ''
      : row(
          VAULT,
          button('locks:vault', '', 'Create…'),
          'A new folder with a password, for your private files',
        ),
  );
}

/* ---------- Apps ---------- */

const appRow = (id) =>
  row(
    titled(iconFor(id), appName(id)),
    buttons(
      isAppLocked(id)
        ? button('app-lock:open', id, 'Unlock…')
        : button('app-lock:now', id, 'Lock Now'),
      button('app-lock:remove', id, 'Remove…'),
    ),
    protectionOf(id),
  );

/** Every app of this computer that can get a password, by its name. */
function freeApps() {
  const own = Object.keys(systemApps).filter((id) => !systemApps[id].hidden);
  return [...new Set([...own, ...prefs.installed])]
    .filter((id) => canLockApp(id) && !hasAppLock(id))
    .map((id) => [id, appName(id)])
    .sort((a, b) => a[1].localeCompare(b[1]));
}

function appPart() {
  const { set, again, apps } = appLocks();
  return group(
    ...apps.map(({ id }) => appRow(shellId(id))),
    row(
      'Lock an app',
      select('data-lock-app', 'App to lock', [['', 'Choose…'], ...freeApps()], ''),
      'It asks for a password, however it is opened. Its notifications hide their content',
    ),
    ...(set
      ? [
          menuRow('data-app-again', 'Ask for the password', agains, again),
          row(
            'Password for locked apps',
            buttons(
              button('app-lock:change', '', 'Change…'),
              button('app-lock:new-key', '', 'New Recovery Key…'),
            ),
          ),
        ]
      : []),
  );
}

/* ---------- Traces and passwords ---------- */

const tracePart = () =>
  group(
    row(
      'Recent items',
      button('locks:clear', '', 'Clear'),
      'The lists of files and songs that you opened, and small pictures of files. The files stay',
    ),
  );

const passwordPart = () =>
  group(
    row('Create a strong password', button('locks:make', '', 'Make…'), 'For a website or an app'),
    row(
      'Keep your passwords',
      button('store:find', MANAGER, 'View in Store'),
      'KeePassXC keeps them in one encrypted file on this computer',
    ),
  );

const NOTE =
  'A locked folder is encrypted: no one can read it without the password, also on another computer. While it is open, every app of yours can read it. A password for an app keeps others at this computer out of it, but someone with good knowledge of Linux can bypass it. Only encrypted data is protected from them as well. Files that you deleted before stay on an SSD for a while. If you encrypt the disk during the installation, they are also protected.';

export const locksPart = () =>
  heading('Locked folders') +
  folderPart() +
  heading('Locked apps') +
  appPart() +
  `<p class="setting-note">${NOTE}</p>` +
  hiddenPart() +
  heading('Traces') +
  tracePart() +
  heading('Passwords') +
  passwordPart();

/* ---------- What the buttons do ---------- */

async function lockFolder() {
  const path = await chooseFolder('', 'Lock This Folder');
  if (path == null) return;
  if (!canLock(path)) {
    const text =
      'Apps save files in this folder all the time. Create a folder in it and lock that one.';
    return notify('settings', path || 'Your home folder', text);
  }
  runAction('vault:lock', path);
}

async function makeVault() {
  if (!system) return runAction('vault:lock', VAULT);
  try {
    const items = await call('files.list', '');
    if (!items.some(({ name }) => name === VAULT)) await call('files.folder', '', VAULT);
    await refreshFolders('home');
  } catch ({ message }) {
    return notify('settings', VAULT, message);
  }
  runAction('vault:lock', VAULT);
}

async function clearTraces() {
  runAction('menu:forget', '');
  runAction('files:forget', '');
  runAction('files:forget-folders', '');
  try {
    if (system) await call('recent.clear');
    notify('settings', 'Recent items', 'The lists are empty. No file was deleted.');
  } catch ({ message }) {
    notify('settings', 'Recent items', message);
  }
}

let made = '';
function showPassword() {
  made = makePassword();
  openLayer(
    `<div class="dialog made-password glass thick" role="dialog" aria-label="A strong password"><h2>A strong password</h2><p>No one can guess it. It is not stored, so save it before you close this window.</p><output>${esc(made)}</output><p>${strengthOf(made).label}</p><div class="many"><button class="primary" ${on('locks:copy')}>Copy</button><button ${on('locks:make')}>Another One</button><button ${on('layer:close')}>Close</button></div></div>`,
    { dim: true },
  );
}

async function copyPassword() {
  const done = await navigator.clipboard.writeText(made).then(
    () => true,
    () => false,
  );
  made = '';
  closeLayer();
  if (!done) notify('settings', 'It was not copied', 'Select the password and copy it manually.');
}

export function initLocksPart() {
  registerActions({
    'locks:folder': lockFolder,
    'locks:vault': makeVault,
    'locks:clear': clearTraces,
    'locks:make': showPassword,
    'locks:copy': copyPassword,
  });
  document.addEventListener('change', ({ target }) => {
    if (target.dataset.vaultStay)
      runAction('vault:stay', `${target.value}=${target.dataset.vaultStay}`);
    if (!target.matches('[data-lock-app]') || !target.value) return;
    const id = target.value;
    target.value = '';
    runAction('app-lock:add', id);
  });
  const draw = () => $('[data-window="settings"]') && renderWindow('settings');
  onVaultsChange(draw);
  onAppLocksChange(draw);
}
