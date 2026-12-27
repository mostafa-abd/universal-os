/**
 * After the start from the medium, the installation has the whole screen: no desktop, no dock and no
 * menu bar. Nothing opens over it, and the keys that belong to the desktop do nothing.
 */
const NAME = 'installing';

export const isAlone = () => document.body.classList.contains(NAME);
export const setAlone = (alone) => document.body.classList.toggle(NAME, alone);

/** Keys of the computer itself work everywhere. */
const ALWAYS = ['louder', 'quieter', 'mute', 'brighter', 'darker', 'power'];
export const isKeptFromDesktop = (key) => isAlone() && !ALWAYS.includes(key);
