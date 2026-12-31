import { listenForActions } from './core/actions.js';
import { holdUntil, initLanguage } from './core/language.js';
import { publishTimings } from './core/motion.js';
import { onPrefChange, prefs, setPref } from './core/prefs.js';
import { call, system } from './core/system.js';
import { ownPrefs } from './data/own-prefs.js';
import { resetSnapshots } from './core/snapshot.js';
import { initApps, renderApp } from './apps/index.js';
import { whenSetupIsOpen } from './apps/setup.js';
import { initFilesForApps } from './apps/files-for-apps.js';
import { announceEvents } from './apps/calendar.js';
import { dropKind } from './apps/file-drag.js';
import { addApp, onFilesChange } from './apps/files.js';
import { onMusicChange } from './data/now-playing.js';
import { initOpeners } from './apps/openers.js';
import { initAirplane } from './shell/airplane.js';
import { initAppLock } from './shell/app-lock.js';
import { folderAt, initAppDrag } from './shell/app-drag.js';
import { startAlarms } from './shell/alarm-service.js';
import { initAppSwitcher } from './shell/app-switcher.js';
import { initAssist } from './shell/assist.js';
import { initCalm } from './shell/calm.js';
import {
  applyAppearance,
  applyLiveSettings,
  startOwnWallpaper,
  watchSystemTheme,
} from './shell/appearance.js';
import { prepareThumbnails } from './art/wallpapers.js';
import { initBarPanel } from './shell/bar-panel.js';
import { initDockMore } from './shell/dock-more.js';
import { initDockPeek } from './shell/dock-peek.js';
import { initHiddenDock } from './shell/hidden-dock.js';
import { initBarRoom } from './shell/bar-room.js';
import { initCapture } from './shell/capture.js';
import { initCards } from './shell/cards.js';
import { initContextMenus } from './shell/context-menu.js';
import { initControlCenter, renderControlCenter } from './shell/control-center.js';
import { initDesktop, renderDesktop, renderDesktopIcons } from './shell/desktop.js';
import { initStickies } from './shell/stickies.js';
import { initDock, renderDock, setLauncher, setOutside } from './shell/dock.js';
import { initFamily } from './shell/family.js';
import { initFirstStart } from './shell/first-start.js';
import { initForceQuit } from './shell/force-quit.js';
import { initHelpers } from './shell/helpers.js';
import { initHotCorners } from './shell/hot-corners.js';
import { initInput } from './shell/input.js';
import { initKeyCapture } from './shell/key-capture.js';
import { initLockScreen, lock } from './shell/lock-screen.js';
import { initLockWords, sendLockWords } from './shell/lock-words.js';
import { initMenuBar, renderMenuBar, updateClock } from './shell/menu-bar.js';
import { addRecent } from './shell/menus.js';
import { initMissionControl } from './shell/mission-control.js';
import { initMonitor } from './shell/monitor.js';
import { initQuickLists } from './shell/quick-lists.js';
import { initNoWindow } from './shell/no-window.js';
import { initStaysOpen } from './shell/stays-open.js';
import { initNotifications, notify } from './shell/notifications.js';
import { closeLayer, closePopovers, initOverlays } from './shell/overlays.js';
import { initPower } from './shell/power.js';
import { initRealMenus } from './shell/real-menus.js';
import { initOfficeWindow } from './shell/office-window.js';
import { initRest } from './shell/rest.js';
import { frontApp, initRealWindows, onRealWindows } from './shell/real-windows.js';
import { initShowDesktop } from './shell/show-desktop.js';
import { initScrollKeys } from './shell/scroll-keys.js';
import { initShortcuts } from './shell/shortcuts.js';
import { initStageManager } from './shell/stage-manager.js';
import { initSpotlight, openLauncher } from './shell/spotlight.js';
import { startReminders } from './shell/reminder-service.js';
import { initComputer } from './shell/computer.js';
import { initReset } from './shell/reset.js';
import { initScreenSharing } from './shell/screen-sharing.js';
import { initSwipe } from './shell/swipe.js';
import { initFontPanel } from './shell/font-panel.js';
import { initMarkLetters } from './apps/mark-letters.js';
import { initSecretFields } from './shell/secret-fields.js';
import { initServices } from './shell/services.js';
import { initShare } from './apps/share.js';
import { initWays } from './shell/ways.js';
import { initTabs } from './shell/tabs.js';
import { initLanguageFonts } from './shell/language-fonts.js';
import { initTerminalSettings } from './shell/terminal-settings.js';
import { initTroubleNews } from './shell/trouble-news.js';
import { initUpdateNews } from './shell/update-news.js';
import { initUsage } from './shell/usage.js';
import { initWidgets } from './shell/widgets.js';
import { initWindowPictures } from './shell/window-pictures.js';
import {
  initWindows,
  onWindowsChange,
  placeAllWindows,
  renderAllWindows,
  renderWindow,
  setAppRenderer,
} from './shell/windows.js';

/** Settings that only move a slider. They must not rebuild the page while dragging. */
const liveSettings = new Set([
  'glass',
  'sidebarGlass',
  'windowTint',
  'accentHue',
  'accentShade',
  'brightness',
  'keyLight',
  'volume',
  'inputVolume',
  'nightWarmth',
  'screenContrast',
  'screenMiddle',
  'screenTint',
  'mouseSpeed',
  'mouseScroll',
  'touchpadSpeed',
  'touchpadScroll',
  'keyDelay',
  'keyRate',
  'textSize',
  'zoomStart',
  'pointerSize',
  'speechRate',
  'speechPitch',
  'calmLevel',
  'dockSize',
  'noticeClear',
]);
/** Settings that belong to one app, which redraws itself. */
const silentSettings = new Set([
  'notes',
  'noteLinks',
  'mapView',
  'editorWrap',
  'editorSize',
  'editorLook',
  'fontFavourites',
  'desktopPlaces',
  'desktopSort',
  'desktopSnap',
  'desktopIconSize',
  'desktopDisks',
  'captureMode',
  'captureArea',
  'noticeSeen',
  'filesView',
  'filesLooks',
  'filesLook',
  'filesPath',
  'filesStatus',
  'filesPreview',
  'filesStart',
  'recentFolders',
  'savedSearches',
  'sidebarFavourites',
  'sidebarHides',
  'sidebarFolded',
  'windowPlaces',
  'recentSigns',
  'controls',
  'keepAwake',
  'focus',
  'focusMode',
  'focusUntil',
  'focusModes',
  'focusSkipped',
  'focusAuto',
  'skinTone',
  'wallpaperLast',
  'replacements',
  'ownWords',
  'lastApps',
  'lastTabs',
  'markLook',
]);

const parts = [
  resetSnapshots,
  applyAppearance,
  renderDesktop,
  renderDock,
  renderMenuBar,
  placeAllWindows,
  renderAllWindows,
  updateClock,
];

function refresh() {
  for (const draw of parts)
    try {
      draw();
    } catch (error) {
      // One part that cannot be drawn must not take the whole desktop with it.
      reportError(error);
    }
}

/** After another language came. */
function refreshAll() {
  refresh();
  sendLockWords();
}

function onSettingChange(key) {
  if (silentSettings.has(key)) return;
  if (ownPrefs[key]) return renderWindow(ownPrefs[key]);
  if (!liveSettings.has(key)) return refresh();
  applyLiveSettings();
  if (key === 'dockSize') renderDock();
}

function listenForSettings() {
  document.addEventListener('input', ({ target }) => {
    const { pref } = target.dataset;
    if (!pref || target.type !== 'range') return;
    target.style.setProperty(
      '--value',
      `${((target.value - target.min) / (target.max - target.min)) * 100}%`,
    );
    setPref(pref, Number(target.value));
  });
  document.addEventListener('change', ({ target }) => {
    const { pref } = target.dataset;
    if (pref && target.tagName === 'SELECT')
      setPref(pref, pref === 'memory' ? Number(target.value) : target.value);
    // While the slider moves only the page has the new color. Tinted icons follow at its end.
    if (pref?.startsWith('accent') && prefs.iconStyle === 'tinted') refresh();
  });
}

/** An icon of the dock goes into a folder. On the desktop itself that needs a key as for a copy. */
function dockTarget(event) {
  const found = folderAt(event);
  const isPlain = found?.place === 'desktop' && !found.node && dropKind(event) === 'move';
  return isPlain ? null : found;
}

publishTimings(document.documentElement.style);
initLanguage(refreshAll, ({ message }) => notify('settings', 'Still in English', message));
setAppRenderer(renderApp);
setLauncher(openLauncher);
setOutside({ folderAt: dockTarget, addApp: (...args) => addApp(...args) });
initWindows();
initOverlays();
initBarPanel();
initDockPeek();
initHiddenDock();
initDockMore();
initDock();
initMenuBar();
initControlCenter();
initMonitor();
initQuickLists();
initAirplane();
initCards();
initNotifications();
initSpotlight();
initMissionControl();
initStageManager();
initShowDesktop();
initDesktop();
initStickies();
initWidgets();
initHotCorners();
initInput();
initSecretFields();
initAppSwitcher();
initTabs();
initSwipe();
initWays();
initServices();
initShare();
initMarkLetters();
initFontPanel();
initTerminalSettings();
initLanguageFonts();
initForceQuit();
initLockScreen();
initLockWords();
initApps();
initContextMenus();
initShortcuts();
initScrollKeys();
initKeyCapture();
initAppDrag({ addApp: (...args) => addApp(...args) });
initOpeners();
initWindowPictures();
initRealWindows();
initNoWindow();
initStaysOpen();
initRest();
initAppLock();
initOfficeWindow();
initCapture();
initRealMenus();
initScreenSharing();
initFilesForApps();
startAlarms();
startReminders();
initAssist();
initCalm();
holdUntil(initFirstStart());
initFamily();
initUsage();
initReset();
initUpdateNews();
initTroubleNews();
initComputer();
initHelpers();
initBarRoom();
onRealWindows(() => {
  addRecent(frontApp());
  renderDock();
  renderMenuBar();
});

listenForActions();
listenForSettings();
onPrefChange(onSettingChange);
onMusicChange(renderControlCenter);
onFilesChange(() => {
  renderDesktopIcons();
  renderDock();
});
watchSystemTheme(refresh);
onWindowsChange(() => {
  renderDock();
  renderMenuBar();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  closePopovers();
  closeLayer();
});

let lastDay = new Date().getDate();
setInterval(() => {
  updateClock();
  announceEvents();
  if (new Date().getDate() !== lastDay) {
    lastDay = new Date().getDate();
    renderDesktop();
    renderDock();
  }
}, 5000);

refresh();
startOwnWallpaper();
updateClock();
(globalThis.requestIdleCallback ?? setTimeout)(prepareThumbnails, { timeout: 4000 });
document.body.classList.add('ready');
const atMost = (time) => new Promise((resolve) => setTimeout(resolve, time));
/** Until the next picture is on the screen. A page that nobody can see gets no pictures, so not forever. */
const drawn = () =>
  Promise.race([
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    atMost(1500),
  ]);

/** The system holds a curtain in front of the desktop until all of it is there, also its letters. */
async function openCurtain() {
  await whenSetupIsOpen;
  await drawn();
  await Promise.race([document.fonts.ready, atMost(3000)]);
  await drawn();
  await call('page.shown');
}
if (system) openCurtain().catch(() => {});
initPower(lock);
