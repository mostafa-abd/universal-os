/**
 * The resource saver: which apps are told to the computer as seen, hidden or careful. The computer
 * decides who sleeps, see system/src/rest/. It knows apps by the groups of processes that Activity
 * shows too.
 */
import { appOf, groupName } from './activity.js';
import { appName } from './apps.js';
import { findApp } from './catalog.js';
import { formatBytes } from './home-files.js';
import { ANDROID, ANDROID_WINDOW, WINDOWS_WINDOW } from './live-apps.js';
import { isOfficeApp, officeApps, ownerOf } from './office.js';
import { flathubId, isWebApp, isWindowsProgram } from './store-ids.js';

export const LEVELS = [
  ['off', 'Off'],
  ['balanced', 'Balanced'],
  ['strong', 'Strong'],
];
export const levelOf = (level) => (LEVELS.some(([id]) => id === level) ? level : 'balanced');

/** The group of processes behind an app of the dock or a window, or null when nobody knows it. */
export function groupOf(id) {
  if (['browser', 'terminal', 'player'].includes(id) || isOfficeApp(id)) return id;
  if (isWindowsProgram(id)) return `wine:${id.slice(4)}`;
  const app = findApp(id);
  // All web apps are one program with the browser. It names windows of theirs "brave-…".
  if (isWebApp(id) || app?.source === 'web' || String(id).toLowerCase().startsWith('brave-'))
    return 'browser';
  if (id === ANDROID || id === ANDROID_WINDOW || app?.source === 'android') return 'android';
  const flatpak = flathubId(id);
  return flatpak ? `flatpak:${flatpak}` : null;
}

/** The same for an app of the dock. Office is four programs there. */
export const groupsOf = (id) =>
  id === 'office' ? Object.keys(officeApps) : [groupOf(id)].filter(Boolean);

/** Editors mark a text that is not saved: "*letter.txt", "● main.rs", "letter.txt (modified)". */
const UNSAVED = /^\s*[*●•]|[*●•]\s*$|[*●•] [-–—] |[([](modified|unsaved)[)\]]/i;
export const isUnsaved = (title) => UNSAVED.test(title ?? '');

/**
 * What the computer hears about the windows. `isSeen(win)` tells whether one can be seen now, and
 * `front` is the id of the window with the keys.
 */
export function tellWindows(windows, isSeen, front) {
  const known = windows.map((win) => [win, groupOf(win.program ?? win.key)]);
  // It could belong to each of these apps, which then has a window that can be seen.
  const isStrange = known.some(([win, group]) => !group && isSeen(win));
  const isSetup = known.some(([win]) => win.key === WINDOWS_WINDOW);
  return known
    .filter(([, group]) => group)
    .map(([win, group]) => ({
      id: win.id,
      app: group,
      seen: win.id === front ? 'front' : isSeen(win) ? 'seen' : 'hidden',
      careful:
        Boolean(win.part) ||
        isUnsaved(win.title) ||
        (group.startsWith('wine:') && isSetup) ||
        (/^(flatpak|wine):/.test(group) && isStrange),
    }));
}

/**
 * Whether an app of the dock sleeps. `open` are the groups that have a window. Office only sleeps
 * when none of its open programs is awake.
 */
export function isAsleep(id, sleeping, open) {
  const own = groupsOf(id).filter((group) => open.includes(group) || sleeping.includes(group));
  return own.length > 0 && own.every((group) => sleeping.includes(group));
}

/** "GIMP, Terminal and 2 more", with every app once. */
export function namesOf(groups, most = 3) {
  const names = [...new Set(groups.map((group) => appName(ownerOf(appOf(group)))))];
  if (names.length <= most) return names.join(', ');
  return `${names.slice(0, most).join(', ')} and ${names.length - most} more`;
}

/** "3 minutes", for a time that nobody has to know exactly. */
export function lengthText(seconds) {
  const [count, one] =
    seconds < 90
      ? [Math.round(seconds), 'second']
      : seconds < 5400
        ? [Math.round(seconds / 60), 'minute']
        : [Math.round(seconds / 3600), 'hour'];
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

export const WHY = {
  chosen: 'You have set it to never sleep',
  messages: 'It is waiting for messages',
  unsaved: 'It is waiting for an answer, or it has unsaved work',
  copied: 'You copied something in it',
  sound: 'It uses sound, the camera or the microphone',
  busy: 'It is working',
  prints: 'The printer is working',
  connected: 'It is connected to the internet',
  terminal: 'A program is running in it',
  shared: 'It shares its processes with another app',
  system: 'It has a part that belongs to the system',
};

/** What the preview shows instead of a real computer. */
export const sampleRest = {
  level: 'balanced',
  sleeping: [
    { app: 'flatpak:org.gimp.GIMP', seconds: 1260, memory: 148e6 },
    { app: 'terminal', seconds: 420, memory: 6e6 },
  ],
  awake: [{ app: 'browser', why: 'connected' }],
  memory: 154e6,
  seconds: 95,
};

/**
 * What to say after the computer closed an app that took all the memory. The group is empty when
 * nobody knows which one it was.
 */
export function fullNews(group) {
  const app = group ? appOf(group) : null;
  return {
    id: app && ownerOf(app),
    title: group ? `${groupName(group)} was closed` : 'An app was closed',
    text: 'The memory of this computer was full. Anything in that app that was not saved may be lost.',
  };
}

/** What to say while the memory runs out. The group is empty when nobody knows the biggest app. */
export function tightNews(group, bytes) {
  const app = group ? appOf(group) : null;
  return {
    id: app && ownerOf(app),
    title: 'Memory is almost full',
    text: group
      ? `${groupName(group)} uses ${formatBytes(bytes)}. Save your work and quit what you do not need, or the computer may have to close an app.`
      : 'Save your work and quit what you do not need, or the computer may have to close an app.',
  };
}

/**
 * Whether an app was already running when it was opened, `ago` milliseconds before this look at all
 * processes. These have their start in hundredths of a second.
 */
export const ranBefore = ({ at, processes }, groups, ago) =>
  processes.some(({ group, start }) => groups.includes(group) && start * 10 < at - ago);
