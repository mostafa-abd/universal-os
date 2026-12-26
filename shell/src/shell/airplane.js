/** Airplane mode: one switch for all radios, and its sign in the menu bar. See data/airplane.js. */
import { registerActions } from '../core/actions.js';
import { $ } from '../core/dom.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { call, onStatus, refreshStatus, status, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { byHand, hasRadios, land, radiosOn, strays, takeOff } from '../data/airplane.js';
import { notify } from './notifications.js';

/** So long after the start a radio that comes on by itself is turned off again. */
const START = 60_000;
let isBusy = false;

/** The preview has two radios, which are only settings. */
const now = () =>
  system
    ? (status() ?? {})
    : {
        network: { adapter: true, wifi: prefs.wifi },
        bluetooth: { adapter: true, on: prefs.bluetooth },
      };

export const isFlying = () => prefs.airplane !== null;
export const canFly = () => isFlying() || hasRadios(now());

async function change(radios) {
  if (!Object.keys(radios).length) return true;
  if (!system) {
    for (const [name, isOn] of Object.entries(radios)) setPref(name, isOn);
    return true;
  }
  try {
    await call('radios.set', radios);
    return true;
  } catch ({ message }) {
    notify('settings', 'Not every radio was changed', message);
    return false;
  }
}

async function toggle() {
  if (isBusy || !canFly() || (system && !status())) return;
  isBusy = true;
  const on = radiosOn(now());
  if (isFlying()) {
    const flight = prefs.airplane;
    setPref('airplane', null);
    await change(land(flight, on));
  } else {
    const { flight, change: off } = takeOff(on);
    // Written first: whatever happens next, it is known what was on.
    setPref('airplane', flight);
    if (!(await change(off)) && system) {
      await refreshStatus();
      // Nothing was turned off, so this is no flight.
      if (on.every((name) => radiosOn(now()).includes(name))) setPref('airplane', null);
    }
  }
  isBusy = false;
}

/** Wi-Fi or Bluetooth was turned on or off by its own switch. */
export const noteRadio = (name, isOn) =>
  isFlying() && setPref('airplane', byHand(prefs.airplane, name, isOn));

function drawSign() {
  const sign = $('#menu-airplane');
  sign.hidden = !isFlying();
  if (!sign.firstElementChild) sign.innerHTML = symbol('airplane', 2.2);
}

export function initAirplane() {
  registerActions({ 'airplane:toggle': toggle });
  onPrefChange((key) => key === 'airplane' && drawSign());
  drawSign();
  if (!system || !isFlying()) return;
  const end = performance.now() + START;
  onStatus((state) => {
    if (isBusy || !isFlying() || performance.now() > end) return;
    const back = strays(prefs.airplane, radiosOn(state));
    if (!Object.keys(back).length) return;
    isBusy = true;
    change(back).then(() => (isBusy = false));
  });
}
