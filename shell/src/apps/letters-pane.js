/** System Settings › Fonts: a font for each language, and one for the Terminal. */
import { registerActions } from '../core/actions.js';
import { symbol } from '../art/icons.js';
import { esc } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { readLook } from '../data/font-look.js';
import { isFontFile, isOwn } from '../data/fonts.js';
import { scripts } from '../data/language-fonts.js';
import { notify } from '../shell/notifications.js';
import { renderWindow } from '../shell/windows.js';
import { chooseFile } from './file-dialog.js';
import { button, group, heading, intro, problem, row, toggle } from './settings-rows.js';

const TERMINAL = 'terminal';
/** null until the computer has answered. */
let list = null;
let trouble = '';
const draw = () => renderWindow('settings');

export async function openLettersPane() {
  if (!system) return;
  try {
    list = await call('fonts.list');
    trouble = '';
  } catch ({ message }) {
    trouble = message;
  }
  draw();
}

const familyOf = (target) =>
  target === TERMINAL
    ? (readLook(prefs.terminalLook).family ?? '')
    : (prefs.languageFonts[target] ?? '');

function choose(target, family) {
  if (target === TERMINAL) {
    const look = { ...prefs.terminalLook, family };
    if (!family) delete look.family;
    return setPref('terminalLook', look);
  }
  const chosen = { ...prefs.languageFonts, [target]: family };
  if (!family) delete chosen[target];
  setPref('languageFonts', chosen);
}

/** Adds a file to the fonts of the computer, and uses it at once where it was asked for. */
async function add(target) {
  const path = await chooseFile('Downloads', 'Choose a font', ({ name }) => isFontFile(name));
  if (!path) return;
  const [{ family }] = await call('fonts.look', path);
  await call('fonts.add', path);
  await openLettersPane();
  choose(target, family);
  draw();
}

function fontRow(target, name, words) {
  const now = familyOf(target);
  const fits = target === TERMINAL ? (font) => font.mono || isOwn(font) : isOwn;
  const families = (list ?? []).filter(fits).map(({ family }) => family);
  // A font that is gone is still named, so that nobody wonders what was chosen.
  if (now && !families.includes(now)) families.unshift(now);
  const options = [['', 'Default'], ...families.map((family) => [esc(family), esc(family)])];
  const menu = `<label class="select"><select data-letters="${target}" aria-label="${name}">${options.map(([id, label]) => `<option value="${id}" ${id === esc(now) ? 'selected' : ''}>${label}</option>`).join('')}</select>${symbol('select', 2.2)}</label>`;
  return row(
    name,
    `<span class="setting-buttons">${menu}${button('letters:add', target, 'Add Font…')}</span>`,
    words,
  );
}

export const lettersPane = () =>
  intro('letters', 'Your own fonts for each language and for the Terminal.') +
  (system
    ? problem(trouble) +
      heading('Languages') +
      group(...Object.entries(scripts).map(([id, { name, words }]) => fontRow(id, name, words))) +
      group(
        toggle(
          'fontsEverywhere',
          'Use them in all apps',
          'Also in browsers and apps from the store',
        ),
      ) +
      '<p class="setting-note">Apps that are open change after they are restarted. Apps and pages that bring their own fonts keep them, and so do documents.</p>' +
      heading('Terminal') +
      group(
        fontRow(TERMINAL, 'Terminal', 'Fonts with letters of the same width look best'),
        row('Size, color and spacing', button('font:open', TERMINAL, 'Fonts…')),
      ) +
      group(row('All fonts of this computer', button('window:open', 'fonts', 'Open Fonts')))
    : group(row('Fonts can only be displayed in the installed system.', '')));

export function initLettersPane() {
  registerActions({
    'letters:add': (target) =>
      add(target).catch(({ message }) =>
        notify('settings', 'The font was not added', esc(message)),
      ),
  });
  document.addEventListener('change', ({ target }) => {
    if (target.dataset.letters) choose(target.dataset.letters, target.value);
  });
}
