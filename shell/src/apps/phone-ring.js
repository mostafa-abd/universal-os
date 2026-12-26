/** A phone looks for this computer: it rings until somebody says that it was found. */
import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { symbol } from '../art/icons.js';
import { closeLayer, openLayer } from '../shell/overlays.js';

/** Longer than this, nobody is there who could hear it. */
const LONGEST = 60_000;
let sound = null;

/** Two soft tones, again and again. */
function ring(context, at) {
  for (const [frequency, delay] of [
    [880, 0],
    [1175, 0.22],
  ]) {
    const tone = new OscillatorNode(context, { frequency });
    const volume = new GainNode(context, { gain: 0 });
    volume.gain.setValueAtTime(0, at + delay);
    volume.gain.linearRampToValueAtTime(0.5, at + delay + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.001, at + delay + 0.6);
    tone.connect(volume).connect(context.destination);
    tone.start(at + delay);
    tone.stop(at + delay + 0.65);
  }
}

function stop() {
  if (!sound) return;
  clearInterval(sound.timer);
  clearTimeout(sound.end);
  sound.context.close();
  sound = null;
}

export function startRinging({ name }) {
  stop();
  const context = new AudioContext();
  const play = () => ring(context, context.currentTime + 0.05);
  play();
  sound = { context, timer: setInterval(play, 1400), end: setTimeout(stop, LONGEST) };
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="The device is here"><span class="way-icon">${symbol('ring')}</span><h2>The device is here</h2><p>“${esc(name)}” is searching for this computer.</p><div><button class="primary" ${on('phone:found')}>Found</button></div></div>`,
    { dim: true, above: true },
  );
}

export const initPhoneRing = () =>
  registerActions({
    'phone:found'() {
      stop();
      closeLayer();
    },
  });
