/** Settings > General: new versions of apps, which an installed system fetches by itself. */
import { esc } from '../core/dom.js';
import { onPrefChange, prefs } from '../core/prefs.js';
import { dateText, timeText } from '../core/region.js';
import { call, installed, onSystem } from '../core/system.js';
import { follow } from '../shell/follow.js';
import { renderWindow } from '../shell/windows.js';
import { group, toggle } from './settings-rows.js';

const DAY = 24 * 60 * 60 * 1000;

/** What the bridge knows: when it worked last, in seconds, and what went wrong since then. */
let known = null;

const dayOf = (time) => new Date(time).setHours(0, 0, 0, 0);

export function describeAppUpdates({ last, problem } = {}, now = Date.now()) {
  if (problem) return `The last attempt failed: ${problem.split('\n')[0]}`;
  if (!last) return 'Once a day, while the computer is on';
  const time = last * 1000;
  const days = Math.round((dayOf(now) - dayOf(time)) / DAY);
  const date = new Date(time);
  const clock = timeText(date);
  const day =
    days === 0
      ? 'today'
      : days === 1
        ? 'yesterday'
        : `on ${dateText(date, { month: 'long', day: 'numeric' })}`;
  return `Last updated ${day} at ${clock}`;
}

export const appUpdatesPart = () =>
  installed
    ? group(
        toggle('autoUpdates', 'Update apps automatically', esc(describeAppUpdates(known ?? {}))),
      ) +
      '<p class="setting-note">Not over a connection that is charged by use, such as a phone, and not with a low battery. An app that is open gets its new version at its next start.</p>'
    : '';

export async function openAppUpdates() {
  if (!installed) return;
  known = await call('apps.updated').catch(() => known);
  renderWindow('settings');
}

export function initAppUpdates() {
  if (!installed) return;
  onPrefChange(follow(['autoUpdates'], 'The setting was not changed', 'apps.automatic'));
  onSystem('updated', (state) => {
    known = state;
    renderWindow('settings');
  });
  call('apps.automatic', prefs.autoUpdates).catch(() => {});
}
