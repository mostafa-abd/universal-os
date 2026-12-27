/** Resource Saver: whether hidden apps may sleep, how much, and which ones never do. */
import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { appOf } from '../data/activity.js';
import { appName } from '../data/apps.js';
import { formatBytes } from '../data/home-files.js';
import { ownerOf } from '../data/office.js';
import { groupsOf, lengthText, LEVELS, levelOf, WHY } from '../data/rest.js';
import { openApps } from '../shell/real-windows.js';
import { onRest, restState } from '../shell/rest.js';
import { renderWindow } from '../shell/windows.js';
import { group, heading, intro, LOOKING, menuRow, row, switchRow, value } from './settings-rows.js';

let state = null;

const isOn = () => levelOf(prefs.appRest) !== 'off';
const nameOf = (group) => esc(appName(ownerOf(appOf(group))));

const ABOUT = {
  off: 'Hidden apps continue as if they were visible',
  balanced: 'An app that is not visible sleeps after 3 minutes, and sooner when memory runs low',
  strong: 'It sleeps after less than a minute, and frees more memory',
};

function now() {
  if (!state) return group(LOOKING);
  const { sleeping, awake, memory } = state;
  if (!sleeping.length && !awake.length) return group(value('No app is hidden at the moment', ''));
  return group(
    row('Memory saved', `<span class="value">${formatBytes(memory)}</span>`),
    ...sleeping.map(({ app, seconds, memory }) =>
      row(
        nameOf(app),
        `<span class="value">${formatBytes(memory)}</span>`,
        `Asleep for ${lengthText(seconds)}`,
      ),
    ),
    ...awake.map(({ app, why }) =>
      row(
        nameOf(app),
        '<span class="value">Awake</span>',
        WHY[why] ?? 'It sleeps when it has not been visible for some time',
      ),
    ),
  );
}

/** Apps that could sleep, by their names. */
function candidates() {
  const all = ['browser', 'terminal', 'player', 'office', ...openApps(), ...prefs.installed];
  return [...new Set([...all, ...prefs.appRestNever])]
    .filter((id) => groupsOf(id).length)
    .sort((a, b) => appName(a).localeCompare(appName(b), 'en'));
}

function exceptions() {
  const never = prefs.appRestNever;
  const others = candidates().filter((id) => !never.includes(id));
  return group(
    ...never.map((id) => switchRow(esc(appName(id)), true, on('rest:never', id))),
    menuRow(
      'data-rest-never',
      never.length ? 'Another app' : 'Add an app',
      [['', 'Choose…'], ...others.map((id) => [esc(id), esc(appName(id))])],
      '',
      'It then works in the background without limits',
    ),
  );
}

export function restPane() {
  const level = levelOf(prefs.appRest);
  const head = intro(
    'rest',
    'Apps that are not visible sleep, so the app in front has more memory and speed. They wake immediately when you need them.',
  );
  return `${head}${group(
    switchRow('Allow hidden apps to sleep', isOn(), on('rest:toggle')),
    menuRow('data-pref="appRest"', 'How much', LEVELS, level, ABOUT[level]),
  )}<p class="setting-note">Apps with sound, calls, downloads, messages or unsaved text stay awake.</p>${isOn() ? `${heading('Right now')}${now()}${heading('Never sleep')}${exceptions()}` : ''}`;
}

export async function openRestPane() {
  state = await restState().catch(() => state);
  renderWindow('settings');
}

/** `isOpen` says whether the pane can be seen. */
export function initRestPane(isOpen) {
  const flip = (id) => {
    const never = prefs.appRestNever;
    setPref(
      'appRestNever',
      never.includes(id) ? never.filter((other) => other !== id) : [...never, id],
    );
    openRestPane();
  };
  registerActions({
    'rest:toggle': () => {
      setPref('appRest', isOn() ? 'off' : 'balanced');
      openRestPane();
    },
    'rest:never': flip,
  });
  document.addEventListener('change', ({ target }) => {
    if ('restNever' in target.dataset && target.value) flip(target.value);
    if (target.dataset.pref === 'appRest') openRestPane();
  });
  onRest(() => isOpen() && openRestPane());
}
