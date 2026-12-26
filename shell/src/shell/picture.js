/** Keeps the picture as the user wants it: brighter than the lamp, warmer at night, clearer. */
import { limited } from '../core/limited.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { call, onStatus, onSystem, status, system } from '../core/system.js';
import {
  brightnessAfter,
  FULL,
  mostBrightness as most,
  pictureDefaults,
  toneOf,
  warmthAt,
} from '../data/picture.js';
import { follow } from './follow.js';

/** Null until the graphics have said whether they can change the picture. */
let can = null;
let onKnown = () => {};
export const canChangePicture = () => system && can === true;
export const cannotChangePicture = () => can === false;
export const mostBrightness = () => most(prefs, canChangePicture());

const send = limited((tone) => call('display.tone', tone));
let sent = '';

function update() {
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
    onKnown();
  }
  update();
}

/** For the keys of the keyboard. */
export function stepBrightness(step) {
  const now =
    prefs.brightness > FULL ? prefs.brightness : (status()?.brightness ?? prefs.brightness);
  setPref('brightness', brightnessAfter(now, step, mostBrightness()));
}

/** `listener` hears when it is known whether the picture can be changed. */
export function initPicture(listener) {
  onKnown = listener;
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
