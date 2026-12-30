/** Says in words what the keeper knows about updates of an installed system. */
import { dateText, timeText } from '../core/region.js';

const running = {
  check: 'Searching for updates…',
  download: 'Downloading the update…',
  install: 'Installing the update. Leave the computer on…',
};

const day = (seconds) => {
  const date = new Date(seconds * 1000);
  return `${dateText(date, { month: 'short', day: 'numeric' })}, ${timeText(date)}`;
};

export const sizeOf = (bytes) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

/** Why updates do not come by themselves for a while. */
const waiting = {
  back: 'You returned to an older version, so updates wait until',
  failed: 'The last update failed on this computer, so updates wait until',
  night: 'The update will be installed',
  later: 'You will be asked again on',
  pause: 'Updates are paused until',
};

const held = {
  battery: 'It waits until the computer is connected to power.',
  metered: 'It waits, because this connection is charged by use.',
};

/** "Version 0.3.0 is ready, 42 MB", or what else would come. */
export function describeFound({ version, count, bytes }) {
  const size = bytes ? `, ${sizeOf(bytes)} to download` : '';
  const what = version
    ? `Universal OS ${version.split('+')[0]}`
    : `${count} ${count === 1 ? 'part' : 'parts'} of the system`;
  return version && count > 1
    ? `${what} and ${count - 1} other ${count === 2 ? 'part' : 'parts'} of the system${size}`
    : `${what}${size}`;
}

/** { text, detail } for the row "Updates of the system". `isSilent`: the keeper did not answer. */
export function describeUpdates(state, isSilent = false) {
  if (isSilent)
    return {
      text: 'Not available',
      detail:
        'The part of the system that installs updates does not respond. Restart the computer. If the last update caused this, the previous version starts automatically.',
    };
  if (!state) return { text: 'Searching…', detail: '' };
  if (state.running) return { text: 'Working', detail: running[state.step] ?? 'Please wait…' };
  const checked = state.checked ? `Last checked ${day(state.checked)}.` : 'Not checked yet.';
  // Only one of the two servers worked, ours or the one of Debian.
  const missed = state.missed ? ` ${state.missed}.` : '';
  if (state.error) return { text: 'Not finished', detail: `${state.error}. ${checked}` };
  if (state.restart)
    return {
      text: 'Restart to finish',
      detail: `The new version will be used after a restart. Until then, you can continue working.${missed}`,
    };
  if (state.old)
    return {
      text: 'Older version',
      detail:
        'An older version was chosen at the start. Updates wait until you restart, or return to it permanently.',
    };
  const found = state.found ? `${describeFound(state.found)}. ` : '';
  if (state.undone && !state.waits) return { text: 'Undone', detail: `${state.undone.text}.` };
  if (state.waits) {
    const text = waiting[state.why] ?? waiting.back;
    return {
      text: state.why === 'night' ? 'Tonight' : 'Paused',
      detail: `${found}${text} ${day(state.waits)}${state.why === 'night' ? ', if the computer is on and connected to power' : ''}. Update Now ends this.`,
    };
  }
  if (state.held)
    return { text: 'Waiting', detail: `${found}${held[state.held] ?? ''} ${checked}` };
  if (state.found) return { text: 'Update ready', detail: `${found}${checked}` };
  if (!state.checked)
    return { text: 'Not checked yet', detail: 'The first check starts soon after the start.' };
  if (missed) return { text: 'Partly up to date', detail: `${missed.trim()} ${checked}` };
  return { text: 'Up to date', detail: checked };
}

const numberOf = (version) => (version ?? '').split('+')[0];

/** One line of the history: { time, text }. */
export function describeEvent({ time, what, count, from, version, text, to, base }) {
  const isNew = version && from !== version;
  const words = {
    update: isNew
      ? `Universal OS ${numberOf(version)} was installed`
      : `${count} ${count === 1 ? 'part' : 'parts'} of the system ${count === 1 ? 'was' : 'were'} updated`,
    failed: text,
    undone: text,
    base: base
      ? `The system was upgraded to Debian ${base}`
      : 'The base of the system was upgraded',
    back: `You returned to the version ${nameOfVersion(to ?? '').replace('Before', 'before')}`,
  };
  return { time: day(time), text: words[what] ?? 'Something changed' };
}

/** "0.2.0" is a released version. A build in between has more: "0.2.0+git202612231010.5c0d2f5". */
export function nameOfSystem(version) {
  const [number, build] = (version || '').split('+');
  if (!number) return 'Version not known';
  const early = number.startsWith('0.') ? ', an early test version' : '';
  return `Version ${number}${build ? ` (${build})` : ''}${early}`;
}

/** "2026-12-23_09-10-05" is the name of a version, and the time when it was put aside. */
export function nameOfVersion(name) {
  const parts = name
    .match(/^(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)/)
    ?.slice(1)
    .map(Number);
  if (!parts) return name;
  const [year, month, date, hour, minute] = parts;
  const time = new Date(year, month - 1, date, hour, minute);
  const day = dateText(time, { year: 'numeric', month: 'short', day: 'numeric' });
  return `Before the update of ${day}, ${timeText(time)}`;
}
