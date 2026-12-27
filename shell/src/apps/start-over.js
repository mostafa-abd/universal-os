/** Settings > Backup: "Reset this computer". The keeper does it at the next start, before the desktop. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc } from '../core/dom.js';
import { saveNow } from '../core/prefs.js';
import { dateText } from '../core/region.js';
import { call } from '../core/system.js';
import { knownAccount } from '../shell/account.js';
import { attempt } from '../shell/device.js';
import { ask } from './archive-dialogs.js';
import { openForm, secret, send } from './password-dialog.js';
import { button, group, heading, row } from './settings-rows.js';

/**
 * { waits: what comes at the next start, undo: until when a reset can be taken back, in seconds,
 *   failed: why the last one stopped }
 */
let state = {};
const dayName = (seconds) => dateText(new Date(seconds * 1000), { month: 'long', day: 'numeric' });
let refresh = () => {};
/** Whether the user manages this computer. */
const canChange = () => knownAccount()?.admin !== false;

/** What each of them does, before the password. */
const kinds = {
  settings: {
    title: 'Reset, and keep the files?',
    text: 'After a restart, the desktop is as new. Your files and what you made stay, such as notes, events, contacts, playlists, photo albums, alarms, unsent messages and saved places. Settings, hidden files, other accounts, passwords in the browser, apps and their data are set aside, and you can restore them for 30 days. Enter your password.',
    go: 'Reset',
  },
  everything: {
    title: 'Remove everything?',
    text: 'After a restart, the files, earlier versions, settings, apps and accounts of everyone on this computer will be deleted, and so will its networks, paired devices and printers. No one can restore them without a backup. The system, the names and the passwords stay. Enter your password.',
    go: 'Remove Everything',
  },
  undo: {
    title: 'Restore the settings and apps?',
    text: 'After a restart, settings, hidden files, accounts and apps are as they were before the reset. Everything that was set up or installed since then will be removed. Your files and what you made, such as notes, events and photo albums, stay as they are now. Enter your password.',
    go: 'Bring Back',
  },
  forget: {
    title: 'Delete the previous settings and apps?',
    text: 'This frees their space on the disk, and the reset can no longer be undone. Your current settings and apps stay. Enter your password.',
    go: 'Delete',
  },
};

export async function loadStartOver() {
  state = await call('reset.state').catch(() => ({}));
}

export function startOverPart() {
  const { waits, undo, failed } = state ?? {};
  if (waits)
    return (
      heading('Start again') +
      group(
        row(
          {
            undo: 'Settings and apps will be restored at the next start',
            // A reset that stopped still has notes, and they go home first.
            forget: 'The previous settings and apps will be deleted at the next start',
          }[waits] ?? 'This computer will be reset at the next start',
          `<span class="setting-buttons">${button('start-over:stop', '', ['undo', 'forget'].includes(waits) ? 'Cancel' : 'Do Not Reset')}${button('power:ask-restart', '', 'Restart…')}</span>`,
          'Only if that is within an hour',
        ),
      )
    );
  return (
    heading('Start again') +
    group(
      ...(failed ? [row('The last reset was not finished', '', esc(failed))] : []),
      row(
        canChange() ? 'Reset this computer' : 'Reset my account',
        button('start-over:ask', '', 'Reset…'),
        canChange()
          ? 'With or without your files. For a problem that cannot be solved in another way, or before you give the computer to another person'
          : 'Only your own settings and apps, and your files stay. For a problem that cannot be solved in another way',
      ),
      ...(undo
        ? [
            row(
              'Settings and apps from before the reset',
              `<span class="setting-buttons">${button('start-over:choose', 'forget', 'Delete…')}${button('start-over:choose', 'undo', 'Restore…')}</span>`,
              `They are kept until ${esc(dayName(undo))}`,
            ),
          ]
        : []),
    )
  );
}

async function askWhat() {
  const what = await ask(
    canChange() ? 'Reset this computer?' : 'Reset your account?',
    canChange()
      ? 'The system starts as if it were new. If you want to continue using it, keep your files. If another person will receive it, remove everything.'
      : 'Your account starts as if it were new, and your files stay. Other people on this computer are not affected.',
    [
      ['', 'Cancel'],
      ...(canChange() ? [['everything', 'Remove Everything…']] : []),
      ['settings', 'Keep My Files…'],
    ],
    '',
    'settings',
  );
  if (what) choose(what);
}

function choose(what) {
  const { title, text, go } = kinds[what];
  const older =
    what === 'settings' && state?.undo
      ? 'The items set aside by the previous reset will then be deleted. '
      : '';
  openForm('start-over', {
    title,
    text: text.replace('Enter your', `${older}Enter your`),
    fields: secret('start-over-password', 'Password'),
    go,
    data: `data-what="${what}"`,
  });
}

async function submit(form) {
  const password = $('input', form).value;
  const { what } = form.dataset;
  await saveNow();
  if (await send(form, 'Please wait…', () => call('reset.ask', what, password))) {
    refresh();
    if (what !== 'forget') runAction('power:ask-restart');
  }
}

async function stop() {
  await attempt('The reset was not canceled', 'reset.ask', '', '');
  refresh();
}

/** `load` loads the pane again. */
export function initStartOver(load) {
  refresh = load;
  registerActions({
    'start-over:ask': askWhat,
    'start-over:choose': choose,
    'start-over:stop': stop,
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'start-over') submit(target);
  });
}
