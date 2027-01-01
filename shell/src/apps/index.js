import { $ } from '../core/dom.js';
import { isAppLocked } from '../data/app-locks.js';
import { appOf } from '../data/system-apps.js';
import { lockedView } from '../shell/app-lock.js';
import { setAppMenus } from '../shell/menus.js';
import { hasTabs, withTabs } from '../shell/tabs.js';
import { about } from './about.js';
import { activity } from './activity.js';
import { initAndroidApps } from './android-apps.js';
import { archiveForms } from './archive-dialogs.js';
import { archives } from './archives.js';
import { automations } from './automations.js';
import { browser } from './browser.js';
import { calculator } from './calculator.js';
import { calendar, calendarForm } from './calendar.js';
import { importForm } from './calendar-files.js';
import { camera } from './camera.js';
import { clock } from './clock.js';
import { contacts } from './contacts.js';
import { cleaner } from './cleaner.js';
import { dictionary } from './dictionary.js';
import { drawing } from './drawing.js';
import { editor } from './editor.js';
import { files } from './files.js';
import { fonts } from './fonts.js';
import { info } from './info.js';
import { renderInstalledApp } from './installed-app.js';
import { initInstaller } from './installer.js';
import { mail } from './mail.js';
import { maps } from './maps.js';
import { messages } from './messages.js';
import { music } from './music.js';
import { sendForm } from './invitations.js';
import { notes } from './notes.js';
import { oldWindows } from './old-windows.js';
import { past } from './past.js';
import { phone } from './phone.js';
import { officeHome, officeProgram } from './office.js';
import { photos } from './photos.js';
import { player } from './player.js';
import { initQuickLook } from './quick-look.js';
import { editForm, listForm, reminders } from './reminders.js';
import { initRemoval } from './removal.js';
import { report } from './report.js';
import { scannerApp } from './scanner.js';
import { screenshot } from './screenshot.js';
import { settings } from './settings.js';
import { setup } from './setup.js';
import { stickies } from './stickies.js';
import { store } from './store.js';
import { terminal } from './terminal.js';
import { voice } from './voice.js';
import { things } from './things.js';
import { tips } from './tips.js';
import { weather } from './weather.js';
import { initLinuxPrograms } from './linux-programs.js';
import { initPackages, packageForm } from './packages.js';
import { initWindowsPrograms } from './windows-programs.js';

/**
 * Built-in apps. Each has `render(window)`, and may have `init()`, `submit(form)` and `menus()`.
 * The id of the window only matters to an app that can have several.
 */
const apps = {
  about,
  activity,
  archives,
  automations,
  browser,
  calculator,
  calendar,
  camera,
  clock,
  contacts,
  cleaner,
  dictionary,
  drawing,
  editor,
  files,
  fonts,
  info,
  mail,
  maps,
  messages,
  music,
  notes,
  phone,
  office: officeHome,
  'old-windows': oldWindows,
  past,
  pdf: officeProgram('pdf'),
  photos,
  player,
  reminders,
  report,
  scanner: scannerApp,
  screenshot,
  settings,
  setup,
  slides: officeProgram('slides'),
  stickies,
  store,
  tables: officeProgram('tables'),
  terminal,
  things,
  voice,
  tips,
  weather,
  writer: officeProgram('writer'),
};

export function renderApp(id) {
  const app = appOf(id);
  if (isAppLocked(app)) return lockedView(app);
  if (!apps[app]) return renderInstalledApp(app);
  const render = () => apps[app].render(id);
  return hasTabs(id) ? withTabs(id, render) : render();
}

const forms = {
  address: browser,
  ...archiveForms,
  'drawing-color': drawing,
  'drawing-size': drawing,
  event: calendar,
  calendar: calendarForm,
  'calendar-import': importForm,
  'event-send': sendForm,
  reminder: reminders,
  'reminder-edit': editForm,
  'music-rules': music,
  'reminder-list': listForm,
  package: packageForm,
  terminal,
};

export function initApps() {
  setAppMenus((id) => (isAppLocked(id) ? {} : (apps[id]?.menus?.() ?? {})));
  initInstaller();
  initRemoval();
  initWindowsPrograms();
  initLinuxPrograms();
  initPackages();
  initAndroidApps();
  initQuickLook();
  Object.values(apps).forEach((app) => app.init?.());
  document.addEventListener('submit', (event) => {
    event.preventDefault();
    forms[event.target.dataset.form]?.submit(event.target);
  });
  document.addEventListener('click', (event) => {
    if (event.target.closest('.terminal .body')) $('#terminal-input')?.focus();
  });
}
