/**
 * Takes everything back from a backup, on this computer or on a new one: files at once, settings and
 * what apps have saved at the next start, and then the apps of the Store.
 */
import { symbol } from '../art/icons.js';
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call } from '../core/system.js';
import { goodDisks, nameOfBackup } from '../data/backup.js';
import { listDisks } from '../data/disks.js';
import { momentOf } from '../data/past.js';
import { notify } from '../shell/notifications.js';
import { openLayer } from '../shell/overlays.js';
import { withEye } from '../shell/secret-fields.js';
import { openForm, send } from './password-dialog.js';
import { button, group, heading, row } from './settings-rows.js';

/** Calls the pane when something has changed. */
let refresh = () => {};
/** The backups on all disks: [{ disk, folder, user, computer, locked, last }]. */
let all = [];
/** The one that is open, with its password. */
let chosen = null;
/** How many apps are done, while they are installed: { done, of }. */
let installing = null;

export function bringPart({ on: isOn, there, running, waits, apps = [] }) {
  const canBring = !running && (!isOn || there || goodDisks(listDisks()).length > 0);
  const rows = [
    row(
      'Restore everything',
      button('bring:ask', '', 'Restore…', !canBring),
      'All files, or also settings, accounts and app data. From this computer or from another one',
    ),
  ];
  if (waits)
    rows.unshift(
      row(
        'Settings and data are ready',
        `<button class="text-button primary" ${on('power:ask-restart')}>Restart…</button>`,
        'They take effect at the next start',
      ),
    );
  if (apps.length)
    rows.push(
      row(
        installing
          ? `Installing apps: ${installing.done} of ${installing.of}`
          : `${apps.length} app${apps.length === 1 ? '' : 's'} from the backup ${apps.length === 1 ? 'is' : 'are'} not available here`,
        installing
          ? ''
          : `<span class="setting-buttons">${button('bring:no-apps', '', 'Not Now')}${button('bring:apps', '', 'Install')}</span>`,
        esc(apps.join(', ')),
      ),
    );
  return heading('Restore') + group(...rows);
}

async function findAll() {
  const lists = await Promise.all(
    goodDisks(listDisks()).map(({ id }) =>
      call('backup.found', String(id)).then(
        (list) => list.map((one) => ({ ...one, disk: String(id) })),
        () => [],
      ),
    ),
  );
  return lists.flat().sort((one, other) => (other.last ?? 0) - (one.last ?? 0));
}

async function askWhich() {
  all = await findAll();
  if (!all.length)
    return notify(
      'settings',
      'No backup was found',
      'Connect the disk with the backup, and try again.',
    );
  const options = all.map((one, at) => `<option value="${at}">${esc(nameOfBackup(one))}</option>`);
  openForm('bring-open', {
    title: 'Which backup do you want to use?',
    text: 'The password is only required if the backup has one.',
    fields: `<label class="select"><select name="which" aria-label="Backup">${options.join('')}</select>${symbol('select', 2.2)}</label>${withEye(`<input name="password" type="password" placeholder="Password" aria-label="Password" autocomplete="off" spellcheck="false" maxlength="128">`)}`,
    go: 'Open',
  });
}

async function open(form) {
  const backup = all[form.elements.which.value];
  const password = form.elements.password.value;
  let times = [];
  const done = await send(form, 'Opening…', async () => {
    times = await call('backup.times', backup.disk, backup.folder, password);
    if (!times.length) throw new Error('This backup is empty.');
  });
  if (!done) return;
  chosen = { ...backup, password };
  askWhat(times);
}

function askWhat(times) {
  const options = times.map((time) => `<option value="${time}">${esc(momentOf(time))}</option>`);
  const box = (name, text) =>
    `<label><input type="checkbox" name="${name}" checked> ${text}</label>`;
  openLayer(
    `<form class="dialog password-dialog glass thick" data-form="bring-back" role="dialog" aria-label="Restore everything"><h2>Restore everything</h2><p role="status">Files with the same name are replaced by those in the backup. All other files stay, and Earlier Versions keeps their current state.</p><label class="select"><select name="time" aria-label="From when">${options.join('')}</select>${symbol('select', 2.2)}</label>${box('files', 'My files')}${box('settings', 'Settings, accounts and app data')}<div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Restore</button></div></form>`,
    { dim: true },
  );
  $('.password-dialog select').focus();
}

/** The dialog closes at once, and the pane shows how it goes on. */
async function bring(form) {
  const { time, files, settings } = form.elements;
  const what = [files.checked, settings.checked];
  if (!what.some(Boolean)) return;
  const { disk, folder, password } = chosen;
  chosen = null;
  const work = call('backup.bring', disk, folder, password, Number(time.value), ...what);
  form.dataset.form = '';
  $('[data-action="layer:close"]', form).click();
  await work.then(
    () =>
      notify(
        'settings',
        'Everything has been restored',
        what[1]
          ? 'Restart the computer to apply the settings and apps.'
          : 'Your files have been restored.',
      ),
    ({ message }) => notify('settings', 'Not everything was restored', message),
  );
  refresh();
}

async function installApps() {
  const { apps } = await call('backup.state');
  const failed = [];
  for (const [at, id] of apps.entries()) {
    installing = { done: at, of: apps.length };
    refresh();
    await call('apps.install', id).catch(() => failed.push(id));
  }
  installing = null;
  if (failed.length)
    notify('settings', 'Some apps were not installed', `${failed.join(', ')}. Try again later.`);
  else await forget();
  refresh();
}

const forget = () => call('backup.appsDone').catch(() => {});

export function initBringBack(changed) {
  refresh = changed;
  registerActions({
    'bring:ask': askWhich,
    'bring:apps': installApps,
    'bring:no-apps': () => forget().then(refresh),
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'bring-open') open(target);
    if (target.dataset.form === 'bring-back') bring(target);
  });
}
