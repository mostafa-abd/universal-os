/**
 * The computer under the shell. On Universal OS itself, a small program next to the browser
 * (system/ in the repository) does what the page asks. In a browser or in the test app there is
 * no such program: `system` is null there, and the shell shows its samples.
 */
const { host } = globalThis;

export const system = host?.system ? host : null;

/** What the start script knows before the first question. See image/, libexec/universal-os/shell. */
const address = new URLSearchParams(globalThis.location?.search);
/** True on a system that was installed on a disk. Only there is a password. */
export const installed = Boolean(system) && address.get('installed') === 'yes';
/**
 * True when the compositor itself moves the windows of apps that open, close, go into the Dock and
 * come out of it: system/motion/motion.c. Then the page moves no picture of them over the apps.
 */
export const compositorMoves = Boolean(system) && address.get('motion') === 'compositor';
/** True while the system hides everything behind the question for the password. */
let locked = installed && address.get('locked') === 'yes';
export const screenIsLocked = () => locked;

/**
 * Asks the computer, for example `call('files.list', 'Documents')`. Failures have a reason to show,
 * and some have `details` too: the words of the program that failed, which start on a new line.
 */
export const call = (name, ...args) =>
  system
    ? system.call(name, ...args).catch((error) => {
        const [reason, ...details] = String(error.message).split('\n');
        throw details.length
          ? Object.assign(new Error(reason), { details: details.join('\n') })
          : error;
      })
    : Promise.reject(new Error('Not on Universal OS'));

/** Listens to 'status', 'windows', 'disks', 'wine', 'android', 'mail', 'phone', 'link', 'install', 'progress', 'locked', 'word' or 'key'. */
export const onSystem = (event, listener) => system?.on(event, listener);

/**
 * What the menu bar and Control Center show, or null before the first answer:
 * battery { charge, state } or null, brightness in percent or null, sound { volume, muted } or
 * null, network { wired, adapter, wifi, name }, bluetooth { adapter, on }.
 */
let current = null;
const listeners = [];

export const status = () => current;
export const onStatus = (listener) => listeners.push(listener);

function setStatus(next) {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  listeners.forEach((listener) => listener(next));
}

export const refreshStatus = () => call('status').then(setStatus, () => {});

if (system) {
  system.on('status', setStatus);
  system.on('locked', (now) => (locked = now));
  // Somebody can unlock before this page listens.
  if (locked)
    call('account.state').then(
      (account) => (locked &&= account.locked),
      () => {},
    );
  refreshStatus();
}
