/** System Settings › App Icons: pictures of the user for the icons of apps. */
import { registerActions } from '../core/actions.js';
import { esc } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { appName, iconFor, plainName } from '../data/apps.js';
import { ownLook, setAppLook, setAppLooks } from '../data/app-looks.js';
import { isIconFile, matchIcons } from '../data/icon-library.js';
import { allApps } from '../data/launcher.js';
import { notify } from '../shell/notifications.js';
import { renderWindow } from '../shell/windows.js';
import { chooseFile, chooseFolder } from './file-dialog.js';
import { lookOfPicture } from './icon-dialog.js';
import { button, group, heading, intro, row } from './settings-rows.js';

/** So many folders inside of the chosen one are looked into. */
const MOST_FOLDERS = 40;
let work = '';
const draw = () => renderWindow('settings');
const say = (text) => {
  work = text;
  draw();
};

const apps = () => [...new Set(['apps', ...allApps()])];

async function filesIn(folder) {
  const list = await call('files.list', folder);
  const at = (name) => (folder ? `${folder}/${name}` : name);
  const inside = list.filter(({ kind }) => kind === 'folder').slice(0, MOST_FOLDERS);
  const deeper = await Promise.all(
    inside.map(({ name }) =>
      call('files.list', at(name)).then(
        (all) => all.map((file) => ({ name: file.name, path: `${at(name)}/${file.name}` })),
        () => [],
      ),
    ),
  );
  return [...list.map(({ name }) => ({ name, path: at(name) })), ...deeper.flat()].filter(
    ({ name }) => isIconFile(name),
  );
}

async function takeLibrary() {
  const folder = await chooseFolder(prefs.iconLibrary || 'Downloads', 'Use These Icons');
  if (folder == null) return;
  say('Reading the icons…');
  const files = await filesIn(folder);
  const found = matchIcons(
    apps().map((id) => [id, plainName(id)]),
    files,
  );
  const news = {};
  for (const [id, path] of found)
    await lookOfPicture({ path }, true).then(
      (look) => (news[id] = { look }),
      // One picture that cannot be read does not keep the others away.
      () => {},
    );
  setPref('iconLibrary', folder);
  setAppLooks(news);
  const count = Object.keys(news).length;
  notify(
    'settings',
    count ? 'The icons were changed' : 'No icon was changed',
    count
      ? `Apps with a new icon: ${count}. Choose the others in the list.`
      : 'No picture in this folder has the name of an app. Choose them in the list.',
  );
}

async function chooseOne(id) {
  const path = await chooseFile(prefs.iconLibrary || 'Pictures', 'Choose an icon', ({ name }) =>
    isIconFile(name),
  );
  if (path) setAppLook(id, { look: await lookOfPicture({ path }, true) });
}

const appRow = (id) =>
  row(
    `<span class="icon-choice">${iconFor(id)}<b>${appName(id)}</b></span>`,
    `<span class="setting-buttons">${ownLook(id) ? button('icons:first', id, 'Original') : ''}${button('icons:choose', id, 'Choose…', !system)}</span>`,
  );

export const iconsPane = () =>
  intro('icons', 'Your own pictures for the icons of apps. They stay on this computer.') +
  group(
    row(
      'Icon library',
      button('icons:library', '', 'Choose Folder…', !system || Boolean(work)),
      esc(work || prefs.iconLibrary) || 'A folder with pictures that are named like the apps',
    ),
    row('All apps', button('icons:first-all', '', 'Use the Original Icons', !apps().some(ownLook))),
  ) +
  '<p class="setting-note">PNG, SVG, WebP, ICO and ICNS can be used.</p>' +
  heading('Apps') +
  group(...apps().map(appRow));

export function initIconsPane() {
  const fail = ({ message }) => notify('settings', 'The icon was not changed', esc(message));
  registerActions({
    'icons:library': () =>
      takeLibrary()
        .catch(fail)
        .finally(() => say('')),
    'icons:choose': (id) => chooseOne(id).catch(fail),
    'icons:first': (id) => setAppLook(id, { look: '' }),
    'icons:first-all': () =>
      setAppLooks(Object.fromEntries(Object.keys(prefs.appLooks).map((id) => [id, { look: '' }]))),
  });
}
