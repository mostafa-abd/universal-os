/** Keeps the picture as the user wants it: brighter than the lamp, warmer at night, clearer. */
import { limited } from '../core/limited.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { call, onStatus, onSystem, status, system } from '../core/system.js';
import {
  brightnessAfter,
  extraOf,
  FULL,
  mostBrightness as most,
  pictureDefaults,
  toneOf,
  warmthAt,
} from '../data/picture.js';
import { desktopLook, lookFor } from '../data/picture-themes.js';
import { follow } from './follow.js';

/** Null until the graphics have said whether they can change the picture. */
let can = null;
const listeners = [];
/** `listener` hears when it is known whether the graphics can change the picture. */
export const whenPictureKnown = (listener) => listeners.push(listener);
export const canChangePicture = () => system && can === true;
export const cannotChangePicture = () => can === false;
/** Without the table, the desktop and Player get brighter by themselves. */
export const mostBrightness = () => most(prefs, system && can !== null);

/** What the graphics do not do: { hasTable, bright }. */
const left = () => ({ hasTable: canChangePicture(), bright: can === false ? extraOf(prefs) : 0 });
/** The filter for everything that the desktop draws, or ''. */
export const pictureFilter = () => desktopLook(prefs, left());

const send = limited((tone) => call('display.tone', tone));
let sent = '';

let told = '';
const sendLook = limited((look) => call('picture.look', look));

function updateLook() {
  if (!system || can === null) return;
  const look = lookFor(prefs, left());
  const next = JSON.stringify(look);
  if (next === told) return;
  told = next;
  sendLook(look);
}

function update() {
  updateLook();
  // Nothing is asked of graphics that said no, or before the lamp is known.
  if (!canChangePicture() || !status()) return;
  const tone = toneOf(prefs, {
    warmth: warmthAt(prefs, new Date()),
    hasLamp: status().brightness != null,
  });
  const next = JSON.stringify(tone);
  if (next === sent) return;
  sent = next;
  send(tone);
}

function onDisplays(view) {
  if (!view) return;
  const before = can;
  can = !view.cannotWarm;
  if (can !== before) {
    sent = '';
    listeners.forEach((listener) => listener());
  }
  update();
}

/** For the keys of the keyboard. */
export function stepBrightness(step) {
  const now =
    prefs.brightness > FULL ? prefs.brightness : (status()?.brightness ?? prefs.brightness);
  setPref('brightness', brightnessAfter(now, step, mostBrightness()));
}

export function initPicture() {
  onSystem('displays', onDisplays);
  call('displays.list').then(onDisplays, () => {});
  onStatus(update);
  const sendText = follow(['textLook', 'textOrder'], 'The setting was not changed', 'display.text');
  onPrefChange((key) => {
    // Other times begin anew.
    if (['nightLight', 'nightFrom', 'nightTo'].includes(key) && prefs.nightTurned)
      setPref('nightTurned', 0);
    if (key === 'extraBrightness' && !prefs.extraBrightness && prefs.brightness > FULL)
      setPref('brightness', FULL);
    if (key === 'brightness' || key.startsWith('night') || key in pictureDefaults) update();
    if (key === 'invertColors') update();
    sendText(key);
  });
  setInterval(update, 60_000);
}
