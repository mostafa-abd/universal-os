/** Speaks up when the battery gets empty, saves energy then, and remembers how it was today. */
import { runAction } from '../core/actions.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, onStatus, system } from '../core/system.js';
import { LAST, noteCharge, warningOf } from '../data/energy.js';
import { notify } from './notifications.js';

const KEY = 'universal-os-battery';
let before = null;
let log = [];
try {
  log = JSON.parse(localStorage.getItem(KEY)) ?? [];
} catch {
  // Nothing was kept yet.
}

export const chargeLog = () => log;

const setMode = (mode) => call('computer.ask', 'energy', { mode });

/** Once for each time without the plug. Whoever chooses another mode after that keeps it. */
let hasSaved = false;

/** Saves energy below 20 percent, and goes back to what was before when the plug is in again. */
function save({ charge, state }) {
  if (state !== 'Discharging') hasSaved = false;
  if (state === 'Discharging' && charge <= 20) {
    if (!prefs.saverAlone || prefs.saverBefore || hasSaved) return;
    hasSaved = true;
    call('computer.state')
      .then(({ energy }) => {
        if (!energy.can || energy.mode === 'saver') return;
        setPref('saverBefore', energy.mode);
        return setMode('saver');
      })
      .catch(() => {});
  } else if (state !== 'Discharging' && prefs.saverBefore) {
    const mode = prefs.saverBefore;
    setPref('saverBefore', null);
    setMode(mode).catch(() => {});
  }
}

function warn(step, charge) {
  if (step === 'last') {
    if (prefs.batteryLast === 'nothing')
      return notify(
        'settings',
        'The battery is empty',
        'The computer will turn off at any moment.',
      );
    notify(
      'settings',
      'The battery is empty',
      `The computer ${prefs.batteryLast === 'off' ? 'shuts down' : 'goes to sleep'} in 30 seconds. Connect it to power to continue.`,
    );
    return setTimeout(() => {
      if (before?.state === 'Discharging' && before.charge <= LAST)
        runAction(prefs.batteryLast === 'off' ? 'power:off' : 'power:sleep');
    }, 30_000);
  }
  notify(
    'settings',
    step === 5 ? 'Save your work now' : 'The battery is almost empty',
    `${charge}% left. ${step === 20 ? 'Connect the computer to power soon.' : 'Connect the computer to power.'}`,
  );
}

export function initBatteryWatch() {
  if (!system) return;
  onStatus(({ battery }) => {
    if (battery?.charge == null) return;
    const step = warningOf(before, battery);
    before = battery;
    if (step) warn(step, battery.charge);
    save(battery);
    const next = noteCharge(log, battery, Date.now());
    if (next === log) return;
    log = next;
    try {
      localStorage.setItem(KEY, JSON.stringify(log));
    } catch {
      // Without room on the disk the chart is empty after the next start.
    }
  });
}
