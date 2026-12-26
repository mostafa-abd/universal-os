/** Sound: where it comes out and goes in, and how loud. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { limited } from '../core/limited.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { call, refreshStatus, status } from '../core/system.js';
import { attempt } from '../shell/device.js';
import { appSliders, loadMixer, onMixer } from '../shell/mixer.js';
import { renderWindow } from '../shell/windows.js';
import {
  LOOKING,
  button,
  group,
  heading,
  intro,
  menuRow,
  problem,
  row,
  slider,
  switchRow,
  value,
} from './settings-rows.js';

/** Headphones and televisions come and go while this pane is open. */
const LOOK_AGAIN = 3000;

/** { outputs: [{ key, name, plug, used }], inputs, input: { volume, muted } or null } */
let sound = null;
let error = '';
let isOpen = () => false;
let timer;
/** The volume of the input before it was muted. */
let loud = 50;

/** `anew` draws the pane also when nothing changed: a menu on it shows a device that was refused. */
async function load({ anew = false } = {}) {
  const before = JSON.stringify([sound, error]);
  try {
    sound = await call('sound.list');
    error = '';
  } catch ({ message }) {
    error = message;
  }
  // A new drawing would take the slider out of the hand.
  const isSame = !anew && before === JSON.stringify([sound, error]);
  if (isSame || $('input[type=range]:active')) return;
  if (sound?.input) prefs.inputVolume = sound.input.muted ? 0 : Math.min(100, sound.input.volume);
  if (prefs.inputVolume) loud = prefs.inputVolume;
  refreshStatus();
  renderWindow('settings');
}

const menu = (name, devices) =>
  menuRow(
    'data-sound',
    name,
    [
      ...(devices.some(({ used }) => used) ? [] : [['', 'Choose…']]),
      ...devices.map(({ key, name: title, plug }) => [
        esc(key),
        esc([title ?? 'Unknown', plug].filter(Boolean).join(' · ')),
      ]),
    ],
    esc(devices.find(({ used }) => used)?.key ?? ''),
  );

export function soundPane() {
  const head =
    intro('sound', 'Where sound is played and recorded, and how loud it is.') +
    problem(error) +
    group(
      row(
        'Is there a problem?',
        button('settings:open', 'sound-check', 'Sound Check…'),
        'Finds out why you hear nothing, or why others do not hear you',
      ),
    );
  if (!sound) return error ? head : head + group(LOOKING);
  const { outputs, inputs, input } = sound;
  const apps = appSliders();
  return (
    head +
    heading('Output') +
    (outputs.length
      ? group(
          menu('Play through', outputs),
          ...(status()?.sound ? [slider('volume', 'Output volume', 'Quiet', 'Loud')] : []),
          row('Test', button('sound:test', '', 'Play a Sound')),
        )
      : group(value('Output', 'No sound output was found'))) +
    heading('Apps') +
    group(...(apps.length ? apps : [value('Volume of each app', 'Nothing plays now')])) +
    heading('Input') +
    (inputs.length
      ? group(
          menu('Record with', inputs),
          ...(input
            ? [
                slider('inputVolume', 'Input volume', 'Quiet', 'Loud'),
                switchRow('Mute', input.muted, on('sound:mute-input'), 'No app can hear you'),
              ]
            : []),
        )
      : group(value('Input', 'No microphone was found')))
  );
}

/** Two short, soft notes. */
function playTest() {
  const audio = new AudioContext();
  [523, 659].forEach((pitch, i) => {
    const start = audio.currentTime + 0.05 + i * 0.22;
    const note = new OscillatorNode(audio, { frequency: pitch });
    const volume = new GainNode(audio, { gain: 0 });
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.exponentialRampToValueAtTime(0.3, start + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
    note.connect(volume).connect(audio.destination);
    note.start(start);
    note.stop(start + 0.55);
    if (i) note.onended = () => audio.close();
  });
}

async function choose(key) {
  if (key) await attempt('The sound was not changed', 'sound.use', key);
  // Another profile of the sound card needs a moment.
  setTimeout(load, 600, { anew: true });
}

const sendInput = limited(async (percent) => {
  const isDone = await attempt('The input volume was not changed', 'sound.input', percent);
  setTimeout(load, 200, { anew: !isDone });
});

export function openSoundPane() {
  clearTimeout(timer);
  if (!isOpen()) return;
  const again = () => (timer = setTimeout(openSoundPane, LOOK_AGAIN));
  if (document.hidden) again();
  else Promise.all([load(), loadMixer({ onlyApps: true })]).then(again);
}

/** `open` tells whether this pane is on the screen. */
export function initSoundPane(open) {
  isOpen = open;
  onMixer(() => isOpen() && renderWindow('settings'));
  registerActions({
    'sound:test': playTest,
    'sound:mute-input': () => setPref('inputVolume', sound?.input?.muted ? loud : 0),
  });
  onPrefChange((key, percent) => {
    if (key !== 'inputVolume') return;
    if (percent) loud = percent;
    sendInput(percent);
  });
  document.addEventListener('change', ({ target }) => {
    if (target.matches('select[data-sound]')) choose(target.value);
  });
}
