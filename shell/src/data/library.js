/** All pictures or all music in a folder of the user, however deep, for Photos and Music. */
import { call, system } from '../core/system.js';
import { findHome } from './home-files.js';

/** `onChange` runs when files were added, changed or removed. */
export function library(place, kind, onChange) {
  const state = { items: [], loaded: false, error: null };
  let asked = false;
  let mark = '';

  let running = null;
  let next = null;

  /**
   * One at a time: with very many pictures each one takes seconds and much memory. Whoever asks
   * meanwhile gets the one after it, because something can have changed since that one began.
   */
  function refresh() {
    asked = true;
    const again = () => {
      next = null;
      return refresh();
    };
    if (running) return (next ??= running.then(again, again));
    running = read().finally(() => (running = null));
    return running;
  }

  async function read() {
    try {
      const [found] = await Promise.all([call('files.collect', place, kind), findHome()]);
      const now = JSON.stringify(found);
      if (state.loaded && now === mark) return;
      mark = now;
      Object.assign(state, { items: found, loaded: true, error: null });
    } catch (error) {
      Object.assign(state, { loaded: true, error: error.message });
    }
    onChange();
  }

  return {
    state,
    refresh,
    /** Reads the files when the app is drawn for the first time, not at the start of the system. */
    need: () => asked || refresh(),
    /** Reads them again when the shell gets the focus back, while somebody looks at them. */
    follow: (isOpen) => system && addEventListener('focus', () => asked && isOpen() && refresh()),
  };
}
