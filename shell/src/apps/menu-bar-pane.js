/** System Settings › Menu Bar: what is at the top of the screen, and the monitor. */
import { on } from '../core/dom.js';
import { prefs } from '../core/prefs.js';
import { kinds, orderOf, problemOf, styles } from '../data/monitor.js';
import { symbol } from '../art/icons.js';
import { askSources, monitorCost, monitorSources } from '../shell/monitor.js';
import { group, heading, intro, row, select, toggle } from './settings-rows.js';

function kindRow(kind, at, all) {
  const { name } = kinds[kind];
  const problem = problemOf(kind, monitorSources());
  const arrow = (step, word, disabled) =>
    `<button class="monitor-move ${word}" ${on('monitor:move', `${kind}=${step}`)} aria-label="Move ${name} ${word}" ${disabled ? 'disabled' : ''}>${symbol('chevron', 2.2)}</button>`;
  const isOn = !problem && prefs.monitorShows.includes(kind);
  return row(
    name,
    `<span class="monitor-tools">${arrow(-1, 'up', at === 0)}${arrow(1, 'down', at === all.length - 1)}<button class="switch" role="switch" aria-checked="${isOn}" aria-label="${name}" ${on('monitor:show', kind)} ${problem ? 'disabled' : ''}><i></i></button></span>`,
    problem,
  );
}

function monitorRows() {
  askSources();
  if (!prefs.monitor) return '';
  const cost = monitorCost();
  return (
    group(
      select('monitorStyle', 'Show', styles),
      select('monitorEvery', 'Refresh', [
        [1, 'Every second'],
        [2, 'Every 2 seconds'],
        [5, 'Every 5 seconds'],
      ]),
    ) +
    heading('In this order') +
    group(...orderOf(prefs.monitorOrder).map(kindRow)) +
    (cost == null
      ? ''
      : `<p class="setting-note">Reading these values uses ${cost < 0.01 ? 'less than 0.01' : cost.toFixed(2)}% of one processor core.</p>`)
  );
}

export const menuBarPane = () =>
  intro('menu-bar', 'Choose what appears at the top of the screen.') +
  group(
    toggle('menuWifi', 'Wi-Fi'),
    toggle('menuBattery', 'Battery'),
    toggle('menuSound', 'Sound'),
    toggle('menuInput', 'Input source', 'If there is more than one keyboard'),
    toggle('barHide', 'Hide and show the menu bar automatically'),
  ) +
  heading('Menus') +
  group(
    toggle(
      'menuHover',
      'Open menus when the pointer rests on them',
      'A click on the title keeps the menu open',
    ),
  ) +
  heading('Monitor') +
  group(
    toggle(
      'monitor',
      'Monitor in the menu bar',
      'How busy the computer is. Click it to see the last minutes and the apps that use the most.',
    ),
  ) +
  monitorRows();
