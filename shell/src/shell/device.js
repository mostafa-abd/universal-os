/** Keeps the shell and the real computer in step: sound, display, networks, time and look. */
import { $ } from '../core/dom.js';
import { isDark, onPrefChange, prefs } from '../core/prefs.js';
import { limited } from '../core/limited.js';
import { call, onStatus, refreshStatus, status, system } from '../core/system.js';
import { memoryOptions } from '../data/catalog.js';
import { darkTimes, isDarkTime } from '../data/look.js';
import { brightnessFrom, FULL } from '../data/picture.js';
import { noteRadio } from './airplane.js';
import { applyLiveSettings } from './appearance.js';
import { renderControlCenter } from './control-center.js';
import { startInput } from './input.js';
import { renderMenuBar } from './menu-bar.js';
import { notify } from './notifications.js';
import { initPicture, whenPictureKnown } from './picture.js';
import { renderDesktopWidgets } from './widgets.js';
import { renderWindow } from './windows.js';

/** Does something with the computer and shows the reason when it does not work. */
export const attempt = (title, name, ...args) =>
  call(name, ...args).then(
    () => true,
    ({ message }) => (notify('settings', title, message), false),
  );

async function turn(name, title, isOn) {
  const isDone = await attempt(title, `${name}.on`, isOn);
  if (isDone) noteRadio(name, isOn);
  return isDone;
}
export const switchWifi = () => turn('wifi', 'Wi-Fi was not changed', !status()?.network?.wifi);
export const switchBluetooth = () =>
  turn('bluetooth', 'Bluetooth was not changed', !status()?.bluetooth?.on);

/* ---------- About ---------- */

let facts = null;
export const knownFacts = () => facts;

/** Asks for the facts about this computer. Free space changes, so panes ask again. */
export async function loadFacts() {
  facts = await call('about').catch(() => facts);
  return facts;
}

/** The size a computer is sold with: a part of the memory never shows up. */
export const memoryOf = ({ memoryKb }) => Math.max(1, Math.round(memoryKb / 1024 ** 2));

/* ---------- Look ---------- */

let sentLook = null;

/** Tells the apps on the system whether to be dark. */
function sendLook() {
  if (sentLook === isDark()) return;
  sentLook = isDark();
  call('session.dark', sentLook).catch(() => (sentLook = null));
}

/** On the system, "Auto" follows the time of the day, as there is nothing else to follow. */
function followTime() {
  const { dataset } = document.documentElement;
  const look = isDarkTime(darkTimes(prefs)) ? 'dark' : 'light';
  if (dataset.theme !== look) dataset.theme = look;
  sendLook();
}

/* ---------- Sliders ---------- */

const OWN_CHANGE = 1500;
let touched = 0;
const sendVolume = limited((percent) => call('sound.volume', percent));
const sendKeyLight = limited((percent) => call('key-light.set', percent));
const sendBrightness = limited((percent) => call('display.brightness', percent));

function onPref(key, value) {
  if (key === 'theme') sendLook();
  if (key.startsWith('look') || key === 'weatherPlace') followTime();
  if (!['volume', 'brightness', 'keyLight'].includes(key)) return;
  touched = performance.now();
  const { sound, brightness, keyLight } = status() ?? {};
  if (key === 'keyLight' && keyLight != null) sendKeyLight(value);
  if (key === 'volume' && sound) sendVolume(value);
  if (key === 'brightness' && brightness != null) sendBrightness(Math.min(FULL, value));
}

/** The computer has the last word about its sound and display, unless a slider just moved. */
function onChange({ sound, brightness, keyLight }) {
  if (performance.now() - touched > OWN_CHANGE) {
    if (sound) prefs.volume = sound.muted ? 0 : Math.min(100, sound.volume);
    if (keyLight != null) prefs.keyLight = keyLight;
    if (brightness != null) prefs.brightness = brightnessFrom(brightness, prefs.brightness);
  }
  applyLiveSettings();
  renderMenuBar();
  renderDesktopWidgets();
  // A new drawing would take the slider out of the hand.
  if ($('input[type=range]:active')) return;
  renderWindow('settings');
  renderControlCenter();
}

export function initDevice() {
  if (!system) return;
  onStatus(onChange);
  onPrefChange(onPref);
  whenPictureKnown(applyLiveSettings);
  initPicture();
  followTime();
  setInterval(followTime, 60_000);
  loadFacts().then((about) => {
    // The keyboards that were chosen while installing.
    startInput(about?.installed && about.layouts ? about.layouts.split(',') : null);
    if (!about) return;
    // The Store rates its apps for this much memory.
    const memory = memoryOf(about);
    prefs.memory = memoryOptions.findLast((size) => size <= memory) ?? memoryOptions[0];
    renderWindow('settings');
    renderWindow('store');
  });
  if (status()) onChange(status());
  refreshStatus();
}
