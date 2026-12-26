/** Settings that the system has to do. Beside device.js, so that everybody can use it. */
import { prefs, setPref } from '../core/prefs.js';
import { call } from '../core/system.js';
import { notify } from './notifications.js';

/**
 * Tells the system what was chosen in some settings. When it refuses, `title` and the reason are
 * said, and the settings show again what it does, and not a choice that has no effect.
 */
export function follow(keys, title, name, args = () => keys.map((key) => prefs[key])) {
  const read = () => Object.fromEntries(keys.map((key) => [key, prefs[key]]));
  const isNow = (state) => keys.every((key) => prefs[key] === state[key]);
  let done = read();
  /** The last one that it was asked for. */
  let asked = done;
  let isGoingBack = false;
  return async (key) => {
    if (!keys.includes(key) || isGoingBack || isNow(asked)) return;
    const wish = read();
    asked = wish;
    try {
      await call(name, ...args());
      done = wish;
    } catch ({ message }) {
      notify('settings', title, message);
      // Something else was chosen in the meantime, and its own answer comes.
      if (!isNow(wish)) return;
      asked = done;
      isGoingBack = true;
      for (const one of keys) if (prefs[one] !== done[one]) setPref(one, done[one]);
      isGoingBack = false;
    }
  };
}
