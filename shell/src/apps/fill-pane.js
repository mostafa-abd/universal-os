/** Settings › Desktop & Dock: the apps that get the whole screen when their window fills it. */
import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { appName } from '../data/apps.js';
import { isBrowser } from '../data/browsers.js';
import { openApps } from '../shell/real-windows.js';
import { mayFill } from '../shell/room.js';
import { renderWindow } from '../shell/windows.js';
import { group, heading, menuRow, switchRow } from './settings-rows.js';

const byName = (a, b) => appName(a).localeCompare(appName(b), 'en');

export function fillRows() {
  const all = [...new Set(['browser', ...openApps(), ...prefs.installed, ...prefs.fillApps])];
  const isListed = (id) => isBrowser(id) || prefs.fillApps.includes(id);
  const listed = all.filter(isListed).sort(byName);
  const others = all.filter((id) => !isListed(id)).sort(byName);
  return (
    heading('The whole screen for an app') +
    group(
      ...listed.map((id) => switchRow(esc(appName(id)), mayFill(id), on('fill:flip', id))),
      menuRow(
        'data-fill-app',
        'Another app',
        [['', 'Choose…'], ...others.map((id) => [esc(id), esc(appName(id))])],
        '',
      ),
    ) +
    `<p class="setting-note">While the window of such an app fills the screen, the menu bar and the dock are hidden. They appear when the pointer touches the edge of the screen.</p>`
  );
}

const without = (list, id) => list.filter((other) => other !== id);

function flip(id) {
  if (mayFill(id)) {
    if (isBrowser(id)) setPref('fillNever', [...prefs.fillNever, id]);
    else setPref('fillApps', without(prefs.fillApps, id));
  } else {
    setPref('fillNever', without(prefs.fillNever, id));
    if (!isBrowser(id)) setPref('fillApps', [...without(prefs.fillApps, id), id]);
  }
  renderWindow('settings');
}

export function initFillPane() {
  registerActions({ 'fill:flip': flip });
  document.addEventListener('change', ({ target }) => {
    if ('fillApp' in target.dataset && target.value) flip(target.value);
  });
}
