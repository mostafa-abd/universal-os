/**
 * Gives the shell its `host`: the only way to reach the computer. Runs before the page itself,
 * and only in the page of the shell.
 */
(() => {
  const send = globalThis.uosSend;
  delete globalThis.uosSend;
  if (window !== top || !location.href.startsWith(PAGE)) return;

  const waiting = new Map();
  const listeners = new Map();
  // The bridge outlives a page that is loaded again. What the old page asked for can still be on its
  // way, such as the end of a long copy, so the numbers do not begin at one.
  let last = Date.now();

  const call = (name, ...args) =>
    new Promise((resolve, reject) => {
      waiting.set(++last, { resolve, reject });
      send(JSON.stringify([last, name, args]));
    });

  const receive = (kind, key, value) => {
    if (kind === 'event') return listeners.get(key)?.forEach((listener) => listener(value));
    const { resolve, reject } = waiting.get(key) ?? {};
    waiting.delete(key);
    if (kind === 'answer') resolve?.(value);
    else reject?.(new Error(value));
  };
  Object.defineProperty(globalThis, 'uosReceive', { value: receive });

  const on = (name, listener) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(listener);
  };
  // What saved.rs has read, for core/saved.js. It is needed once.
  let saved = SAVED;
  const takeSaved = () => {
    const all = saved;
    saved = null;
    return all;
  };
  const host = {
    system: true,
    takeSaved,
    call,
    on,
    powerOff: () => call('power.off'),
    paste: () => call('paste'),
  };
  Object.defineProperty(globalThis, 'host', { value: Object.freeze(host) });
})();
