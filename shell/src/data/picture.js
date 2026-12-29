/** How the picture of the displays is changed: numbers for the one table that the graphics use. */
import { isBetween, nextChange } from './look.js';
import { tableOfTheme, themeDefaults } from './picture-themes.js';

/** What "Restore" puts back, and nothing else. */
export const pictureDefaults = {
  extraBrightness: false,
  screenContrast: 100,
  screenMiddle: 100,
  screenTint: 0,
  screenProfile: '',
  textLook: 'balanced',
  textOrder: 'rgb',
  ...themeDefaults,
};

export const FULL = 100;
const MOST = 200;

/** The slider ends here. Beyond 100 the lamp cannot go, only the picture. */
export const mostBrightness = ({ extraBrightness }, canChange) =>
  extraBrightness && canChange ? MOST : FULL;

/** How far beyond the lamp the picture goes, in percent. */
export const extraOf = ({ extraBrightness, brightness }) =>
  extraBrightness ? Math.min(100, Math.max(0, brightness - FULL)) : 0;

const between = (least, most, number) => Math.max(least, Math.min(most, number));

/** `warmth` is what Night Light wants now. Without a lamp to reach, the picture gets darker. */
export function toneOf(prefs, { warmth, hasLamp }) {
  const theme = tableOfTheme(prefs);
  return {
    extra: extraOf(prefs),
    warmth,
    tint: between(-100, 100, prefs.screenTint + theme.tint),
    contrast: between(50, 150, prefs.screenContrast + theme.contrast),
    middle: prefs.screenMiddle,
    dim: hasLamp ? 0 : Math.round(Math.max(0, FULL - prefs.brightness) * 0.7),
    invert: Boolean(prefs.invertColors),
  };
}

/** The keys stop once at 100%, so nobody gets beyond it by accident. */
export function brightnessAfter(now, step, most) {
  const next = Math.max(0, Math.min(most, now + step));
  return (now < FULL && next > FULL) || (now > FULL && next < FULL) ? FULL : next;
}

/** What the slider shows after the lamp said how bright it is. */
export const brightnessFrom = (lamp, shown) => (shown > FULL && lamp >= FULL - 1 ? shown : lamp);

/** From when to when Night Light is on, or null when it does not follow the clock. */
export const nightTimes = ({ nightLight, nightFrom, nightTo }) =>
  ({ evening: ['19:00', '06:00'], own: [nightFrom, nightTo] })[nightLight] ?? null;

/** `nightTurned` is until when it is the other way round, after a click in Control Center. */
export function isWarm(prefs, now) {
  const times = nightTimes(prefs);
  if (!times) return prefs.nightLight === 'on';
  return isBetween(...times, now) !== now.getTime() < prefs.nightTurned;
}
export const warmthAt = (prefs, now) => (isWarm(prefs, now) ? prefs.nightWarmth : 0);

/** What one click changes. With times, they count again from the next one on. */
export function turnNight(prefs, now) {
  const times = nightTimes(prefs);
  if (!times) return { nightLight: prefs.nightLight === 'on' ? 'off' : 'on' };
  return { nightTurned: now.getTime() < prefs.nightTurned ? 0 : nextChange(...times, now) };
}

/** When it changes next: { isOn, at }, where `at` is minutes of the day, or null. */
export function nightState(prefs, now) {
  const times = nightTimes(prefs);
  if (!times) return { isOn: prefs.nightLight === 'on', at: null };
  const next = new Date(nextChange(...times, now));
  return { isOn: isWarm(prefs, now), at: next.getHours() * 60 + next.getMinutes() };
}

export const textLooks = [
  ['soft', 'Soft'],
  ['balanced', 'Balanced'],
  ['sharp', 'Sharp'],
  ['crisp', 'Very sharp'],
];
/** Only these use red, green and blue for themselves, so only they need the order. */
export const usesColors = (look) => look === 'sharp' || look === 'crisp';
export const textOrders = [
  ['rgb', 'Red, green, blue'],
  ['bgr', 'Blue, green, red'],
  ['vrgb', 'Red above blue'],
  ['vbgr', 'Blue above red'],
];

export const qualities = [
  ['best', 'Best Quality'],
  ['balanced', 'Balanced'],
  ['save', 'Save Power'],
];
/** What a quality means for the desktop. A weak computer keeps its plain surfaces. */
export const settingsFor = (quality, { isWeak }) =>
  quality === 'save'
    ? { reduceGlass: true, extraBrightness: false }
    : { reduceGlass: quality === 'balanced' && isWeak };
