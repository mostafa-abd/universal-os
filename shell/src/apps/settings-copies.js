/** Settings > Backup: older copies of settings and notes, and all settings as one file. */
import { registerActions } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { partsNow, saveNow, takeOver } from '../core/prefs.js';
import { call } from '../core/system.js';
import { nameOf, momentOf } from '../data/past.js';
import {
  isSettingsFile,
  nameForSettings,
  partNames,
  readSettingsFile,
  writeSettingsFile,
} from '../data/settings-file.js';
import { placeOfKind } from '../data/places.js';
import { createFile, openFile, replacing } from '../data/text-files.js';
import { setOwnWallpaper } from '../art/wallpapers.js';
import { notify } from '../shell/notifications.js';
import { ask as askWith } from './archive-dialogs.js';
import { chooseFile, chooseTarget } from './file-dialog.js';
import { button, group, heading, row } from './settings-rows.js';

/** [{ part, time }], how the parts were on days before. */
let copies = [];
let isOpen = false;
let draw = () => {};
const ask = (title, text, buttons) => askWith(title, text, buttons, '', 'settings');

export async function loadCopies() {
  copies = await call('saved.list').catch(() => copies);
}

export function copiesPart() {
  const list = [...copies].sort((one, other) => other.time - one.time);
  return (
    heading('Settings') +
    group(
      row(
        'All settings in one file',
        `<span class="setting-buttons">${button('copies:open', '', 'Open…')}${button('copies:save', '', 'Save…')}</span>`,
        'To keep the current state, or to transfer it to another computer. Passwords are not included',
      ),
      ...(list.length
        ? [
            row(
              'Earlier versions of settings, notes and events',
              button('copies:show', '', isOpen ? 'Hide' : 'Show'),
              'A copy of each is kept on the days when it changes',
            ),
          ]
        : []),
      ...(isOpen
        ? list.map(({ part, time }) =>
            row(
              partNames[part],
              button('copies:back', `${part} ${time}`, 'Restore…'),
              esc(momentOf(time)),
            ),
          )
        : []),
    )
  );
}

async function save() {
  const target = await chooseTarget(placeOfKind('documents'), nameForSettings());
  if (!target) return;
  try {
    const picture = await call('saved.wallpaper').catch(() => null);
    const text = writeSettingsFile(partsNow(), picture && `data:image/jpeg;base64,${picture}`);
    const { path } = await replacing(target, () => createFile(target.folder, target.name, text));
    notify('settings', 'All settings are in one file', `“${nameOf(path)}”`);
  } catch ({ message }) {
    notify('settings', 'The settings were not saved', message);
  }
}

async function open() {
  const path = await chooseFile('Documents', 'Open settings', ({ name }) => isSettingsFile(name));
  if (!path) return;
  try {
    const { parts, wallpaper } = readSettingsFile((await openFile(path)).text);
    const choice = await ask(
      `Use “${nameOf(path)}”?`,
      'The current settings are kept as an older copy. Notes, reminders and events can also be included, and replace the current ones.',
      [
        ['', 'Cancel'],
        ['all', 'Settings, Notes and Events'],
        ['settings', 'Only Settings'],
      ],
    );
    if (!choice) return;
    if (wallpaper) await setOwnWallpaper(wallpaper);
    // The list of apps belongs to the computer where they are installed.
    const { settings, notes, reminders, calendar, music, automations } = parts;
    await takeOver(
      choice === 'all'
        ? { settings, notes, reminders, calendar, music, automations }
        : { settings },
    );
  } catch ({ message }) {
    notify('settings', 'The settings were not used', message);
  }
}

async function back(value) {
  const [part, time] = value.split(' ');
  const sure = await ask(
    `Restore ${partNames[part].toLowerCase()} from ${momentOf(Number(time))}?`,
    'The current state is kept as an older copy.',
    [
      ['', 'Cancel'],
      ['yes', 'Restore'],
    ],
  );
  if (!sure) return;
  try {
    await takeOver({ [part]: await call('saved.open', part, Number(time)) });
  } catch ({ message }) {
    notify('settings', 'The item was not restored', message);
  }
}

export function initSettingsCopies(redraw) {
  draw = redraw;
  registerActions({
    'copies:save': () => saveNow()?.then(save) ?? save(),
    'copies:open': open,
    'copies:show': () => {
      isOpen = !isOpen;
      draw();
    },
    'copies:back': back,
  });
}
