/**
 * Opening a package for Debian (.deb): it is installed, after a question that asks for the password.
 * Its app is then one like all others, and the Store removes it.
 */
import { symbol } from '../art/icons.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { dateText } from '../core/region.js';
import { call } from '../core/system.js';
import { forgetArrivals } from '../data/arrivals.js';
import { formatBytes } from '../data/home-files.js';
import { syncApps } from '../data/real-apps.js';
import { shellId } from '../data/store-ids.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer } from '../shell/overlays.js';
import { renderWindow } from '../shell/windows.js';
import { dialog, fail } from './installer.js';
import { openForm, secret, send } from './password-dialog.js';
import { askAboutPackage } from './unknown-programs.js';

/** A large file is read for some seconds. After this time a dialog says so. */
const PATIENCE = 600;
const cancel = `<button ${on('layer:close')}>Cancel</button>`;
const hide = `<button class="primary" ${on('layer:close')}>Hide</button>`;
const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);

/** The file that the question on the screen is about. */
let asked = null;
/** The name of what is being installed or removed. The system does one after the other. */
let current = null;
let reads = false;

const busy = () =>
  notify('store', `${current} is not finished yet`, 'Try again when it is complete.');

/** What the file says about itself. Answers with the dialog that was shown meanwhile, too. */
async function look(path) {
  let shown = null;
  const timer = setTimeout(() => {
    shown = dialog('', esc(nameOf(path)), 'Reading the file…', cancel);
  }, PATIENCE);
  reads = true;
  try {
    return { file: await call('packages.look', path), shown: () => shown };
  } finally {
    clearTimeout(timer);
    reads = false;
  }
}

async function open(path) {
  if (reads) return;
  if (current) return busy();
  let found;
  try {
    found = await look(path);
  } catch (error) {
    return fail('', `${esc(nameOf(path))} was not installed`, error);
  }
  const { file, shown } = found;
  // Somebody has closed it in the meantime.
  if (shown() && !shown().isConnected) return;
  if (file.known) return askKnown(file);
  if (file.store) return askStore(file.store);
  if (file.problem) return fail('', `${esc(file.package)} cannot be installed`, file.problem);
  await ask(path, file, shown());
}

async function ask(path, file, instead) {
  const { package: name, version, here, about, from, since, maker } = file;
  const day = dateText(new Date(since ?? Date.now()), {
    ...{ day: 'numeric', month: 'long', year: 'numeric' },
  });
  const what = here
    ? `<span>Version ${esc(here)} is installed, and the file has version ${esc(version)}.</span>`
    : `<span dir="auto" translate="no">${esc([about, version].filter(Boolean).join(' · '))}</span>`;
  asked = { path, sum: file.sum, name };
  openForm('package', {
    title: here ? `Replace ${esc(name)}?` : `Install ${esc(name)}?`,
    text: `${what}</p><p>${askAboutPackage(path, { from, day, maker })}</p><p>It gets no updates by itself. To update it, open a newer file.`,
    fields: secret('package-password', 'Password'),
    go: here ? 'Replace' : 'Install',
    instead,
  });
}

async function submit(form) {
  if (!asked) return;
  if (current) return busy();
  const { path, sum, name } = asked;
  const password = $('input', form).value;
  const isTaken = await send(form, 'Checking…', () => call('packages.begin', path, sum, password));
  if (isTaken) await install(name, () => call('packages.finish', name));
}

/** `work` answers with the apps that came of it: [{ id, name }]. */
async function install(name, work) {
  asked = null;
  current = name;
  const shown = dialog(
    '',
    `Installing ${esc(name)}`,
    'This can take a few minutes. You can go on with your work.',
    hide,
  );
  try {
    const [first, ...others] = (await work()) ?? [];
    // It is installed, also when the list of the apps does not come.
    await syncApps().catch(() => {});
    closeDialog(shown);
    if (first) {
      const names = others.length ? `${first.name} and ${others.length} more` : first.name;
      notify(shellId(first.id) || 'store', names, 'Installed. You can find it in Apps.');
    } else
      notify('store', name, 'Installed. It has no window. The Store lists it under Installed.');
  } catch (error) {
    closeDialog(shown);
    fail('', `${esc(name)} was not installed`, error);
  } finally {
    done();
  }
}

function done() {
  current = null;
  forgetArrivals('sizes');
  renderWindow('store');
}

/* ---------- Better ways ---------- */

/** Its maker has a server of their own, which the system knows. */
function askKnown({ known: { id, name }, here }) {
  if (here)
    return dialog(
      '',
      `${name} is already installed`,
      'You can open it from Apps. Its updates come with those of the system.',
      `<button class="primary" ${on('layer:close')}>OK</button>`,
    );
  dialog(
    '',
    `Install ${name}?`,
    'The newest version comes from the server of its developer, and its updates come with those of the system. The file is not needed.',
    `${cancel}<button class="primary" ${on('packages:known', `${id} ${name}`)}>Install</button>`,
  );
}

function installKnown(wanted) {
  const at = wanted.indexOf(' ');
  const [id, name] = [wanted.slice(0, at), wanted.slice(at + 1)];
  closeLayer();
  if (current) return busy();
  return install(name, async () => {
    await call('packages.known', id);
    return [{ id: '', name }];
  });
}

const askStore = ({ app, name }) =>
  dialog(
    '',
    `Get ${name} from the Store?`,
    'This file only works with parts that Universal OS does not have. The version in the Store brings all of them, and its updates too.',
    `${cancel}<button class="primary" ${on('packages:store', shellId(`linux-${app}`))}>Get</button>`,
  );

/* ---------- Packages without an app, in the Store ---------- */

/** `others` is what the bridge says about them: [{ package, version, size }]. */
export const packageRows = (others = []) =>
  others.map(({ package: name, version, size }) => {
    const note = ['Installed from a file', version, size ? formatBytes(size) : ''];
    const press = current === name ? 'disabled' : on('packages:remove-ask', name);
    const button = `<button class="get" ${press} aria-label="Remove ${esc(name)}">Remove</button>`;
    return `<article class="store-row"><span class="way-icon">${symbol('archive')}</span><div><b translate="no">${esc(name)}</b><small class="rating">${note.filter(Boolean).map(esc).join(' · ')}</small></div>${button}</article>`;
  });

const askRemove = (name) =>
  dialog(
    '',
    `Remove ${esc(name)}?`,
    'It has no window. Programs that you use in Terminal, or a device, may need it. This cannot be undone.',
    `${cancel}<button class="primary" ${on('packages:remove', name)}>Remove</button>`,
  );

async function remove(name) {
  closeLayer();
  if (current) return busy();
  current = name;
  renderWindow('store');
  try {
    await call('packages.remove', name);
    notify('store', `${name} was removed`, '');
  } catch (error) {
    fail('', `${esc(name)} was not removed`, error);
  } finally {
    done();
  }
}

export const packageForm = { submit };

export const initPackages = () =>
  registerActions({
    'packages:open': open,
    'packages:known': installKnown,
    'packages:store': (id) => {
      closeLayer();
      return runAction('install', id);
    },
    'packages:remove-ask': askRemove,
    'packages:remove': remove,
  });
