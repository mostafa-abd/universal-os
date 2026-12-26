/** Power & Lock: when the display turns off, when the screen locks, the power button, the lid. */
import { runAction } from '../core/actions.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { call, installed, system } from '../core/system.js';
import { idleTimes } from '../data/energy.js';
import { attempt } from '../shell/device.js';
import { onKeyFromSystem } from '../shell/real-windows.js';
import { renderWindow } from '../shell/windows.js';
import { lockNoteRow } from './look-pane.js';
import { button, group, heading, intro, row, select } from './settings-rows.js';

/** The prototype shows everything. */
let connected = { lid: !system, battery: !system };

const minutes = [2, 5, 10, 20, 30].map((count) => [count, `${count} minutes`]);

function lockRow() {
  const name = 'Ask for the password';
  const text = (state, detail) => row(name, `<span class="value">${state}</span>`, detail);
  if (system && !installed)
    return text('No password', 'Available when the system is installed on a disk');
  if (!Number(prefs.screenOff))
    return text('Never', 'The screen locks automatically only after the display turned off');
  return select(
    'lockAfter',
    name,
    [['0', 'Immediately'], ...minutes, ['never', 'Never']],
    'After the display turned off',
  );
}

const never = ['0', 'Never'];
const times = [['half', 'Half the time on power'], ...minutes, never];
const sleeps = [...minutes.slice(1), [60, '1 hour'], [120, '2 hours'], never];

export const powerPane = () =>
  intro('power', 'What happens when the computer is not in use, and what the buttons do.') +
  heading('Display') +
  group(
    select(
      'screenOff',
      connected.battery ? 'Turn off after, on power' : 'Turn the display off after',
      [...minutes, never],
    ),
    ...(connected.battery ? [select('screenOffBattery', 'Turn off after, on battery', times)] : []),
    lockRow(),
    row('Picture on the lock', button('settings:open', 'wallpaper', 'Change…')),
    lockNoteRow(),
  ) +
  heading('Sleep') +
  group(
    select('sleepAfter', connected.battery ? 'Sleep after, on power' : 'Sleep after', sleeps),
    ...(connected.battery ? [select('sleepBattery', 'Sleep after, on battery', sleeps)] : []),
  ) +
  '<p class="setting-note">Videos keep the display on, and music keeps the computer awake. Hibernation, where the computer is fully off and still keeps what was open, is not available here.</p>' +
  group(
    select('powerButton', 'Power button', [
      ['off', 'Shuts down'],
      ['ask', 'Asks before it shuts down'],
      ['sleep', 'Sleep'],
    ]),
    ...(connected.lid
      ? [
          select('lidClose', 'When the lid closes', [
            ['sleep', 'Sleep'],
            ['stay', 'Stay on'],
          ]),
        ]
      : []),
  ) +
  group(
    row(
      'Energy and speed',
      button('settings:open', 'battery', 'Open…'),
      'A mode for long battery life, or for the fastest work',
    ),
    row(
      'Schedule for turning on and off',
      button('settings:open', 'startup', 'Open…'),
      'Turn on, sleep or shut down at a set time',
    ),
  );

const buttons = () => [prefs.powerButton, prefs.lidClose];

const TIMES = [
  ...['screenOff', 'screenOffBattery', 'lockAfter', 'sleepAfter', 'sleepBattery'],
  ...['keepAwake', 'saverAfter'],
];

/**
 * Tells the system what was chosen in some settings. When it refuses, they show again what it
 * does, and not a choice that has no effect.
 */
function follow(keys, title, name, args) {
  const read = () => Object.fromEntries(keys.map((key) => [key, prefs[key]]));
  let done = read();
  let isGoingBack = false;
  return async (key) => {
    if (!keys.includes(key) || isGoingBack) return;
    const wish = read();
    if (await attempt(title, name, ...args())) return (done = wish);
    // Something else was chosen in the meantime, and its own answer comes.
    if (keys.some((one) => prefs[one] !== wish[one])) return;
    isGoingBack = true;
    for (const one of keys) if (prefs[one] !== done[one]) setPref(one, done[one]);
    isGoingBack = false;
  };
}

export async function openPowerPane() {
  connected = await call('buttons.list').catch(() => connected);
  renderWindow('settings');
}

export function initPowerPane() {
  const sendTimes = follow(TIMES, 'The time was not changed', 'idle.set', () => idleTimes(prefs));
  const sendButtons = follow(
    ['powerButton', 'lidClose'],
    'The setting of the button was not changed',
    'buttons.set',
    buttons,
  );
  onPrefChange((key) => {
    sendTimes(key);
    sendButtons(key);
  });
  onKeyFromSystem('power', () => runAction('power:ask-off'));
  call('idle.set', ...idleTimes(prefs)).catch(() => {});
  call('buttons.set', ...buttons()).catch(() => {});
}
