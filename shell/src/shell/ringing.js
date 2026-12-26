/** Alarms and timers that ring: their sound, and a card above all windows to stop them. */
import { prefs } from '../core/prefs.js';
import { call, onSystem, screenIsLocked, status, system } from '../core/system.js';
import { hideCard, newCard, showCard } from './cards.js';
import { drawNotice } from './notice-paper.js';

/** So long something rings when nobody comes. */
const PATIENCE = 5 * 60_000;

/** Pitch, start and length of each tone, and after how many seconds it begins again. */
const melodies = {
  dawn: {
    name: 'Dawn',
    every: 3.6,
    wave: 'sine',
    notes: rise([523.25, 659.25, 783.99, 1046.5, 783.99], 0.3, 1.5),
  },
  bell: {
    name: 'Bell',
    every: 2.2,
    wave: 'bell',
    notes: [
      [880, 0, 1.4],
      [659.25, 0.55, 1.6],
    ],
  },
  drops: {
    name: 'Drops',
    every: 2.8,
    wave: 'sine',
    notes: rise([1318.5, 1174.7, 987.77, 1318.5, 1567.98, 1174.7], 0.17, 0.5),
  },
  steps: {
    name: 'Steps',
    every: 2.4,
    wave: 'triangle',
    notes: rise([392, 440, 523.25, 587.33], 0.22, 0.4),
  },
  pulse: {
    name: 'Pulse',
    every: 1.3,
    wave: 'square',
    notes: rise([1046.5, 1046.5, 1046.5, 1046.5], 0.13, 0.08),
  },
};
function rise(tones, step, length) {
  return tones.map((pitch, at) => [pitch, at * step, length]);
}
export const ringSounds = Object.entries(melodies).map(([id, { name }]) => [id, name]);

let studio = null;
let timer = null;

function stopSound() {
  clearInterval(timer);
  timer = null;
  studio?.close().catch(() => {});
  studio = null;
}

function strike(out, wave, [pitch, start, length]) {
  // A bell has more tones than the one that is heard first.
  const parts =
    wave === 'bell'
      ? [
          [1, 1],
          [2.76, 0.3],
          [5.4, 0.1],
        ]
      : [[1, 1]];
  for (const [part, share] of parts) {
    const [tone, level] = [studio.createOscillator(), studio.createGain()];
    tone.type = wave === 'bell' ? 'sine' : wave;
    tone.frequency.value = pitch * part;
    const at = studio.currentTime + 0.05 + start;
    const loud = share * (wave === 'square' ? 0.25 : 0.6);
    level.gain.setValueAtTime(0, at);
    level.gain.linearRampToValueAtTime(loud, at + 0.012);
    level.gain.exponentialRampToValueAtTime(0.0001, at + length);
    tone.connect(level).connect(out);
    tone.start(at);
    tone.stop(at + length + 0.02);
  }
}

/** Plays a melody again and again, louder from time to time. `times` is for a short try. */
function play(id, times = Infinity) {
  stopSound();
  const { every, wave, notes } = melodies[id] ?? melodies.dawn;
  studio = new AudioContext();
  const out = studio.createGain();
  out.gain.setValueAtTime(times < 9 ? 0.4 : 0.15, studio.currentTime);
  if (times > 9) out.gain.linearRampToValueAtTime(0.7, studio.currentTime + 25);
  out.connect(studio.destination);
  let count = 0;
  const round = () => {
    if (count++ >= times) return stopSound();
    notes.forEach((note) => strike(out, wave, note));
  };
  round();
  timer = setInterval(round, every * 1000);
}

/** Lets the user hear a sound before choosing it. While something rings, that goes on. */
export const tryRing = (id) => !rings.length && play(id, 1);

/* ---------- What rings now ---------- */

/** The first one can be heard: { key, title, text, sound, actions, act, later }. */
const rings = [];
/** The volume of before, when it was too low to hear an alarm. */
let volume = null;

function beHeard() {
  const sound = status()?.sound;
  if (!system || !sound || (!sound.muted && sound.volume >= 30)) return;
  volume = sound.muted ? 0 : sound.volume;
  call('sound.volume', 45).catch(() => {});
}

function showNext() {
  const [ring] = rings;
  if (!ring) {
    stopSound();
    if (volume !== null) call('sound.volume', volume).catch(() => {});
    volume = null;
    if (system) call('clock.ring', false).catch(() => {});
    return;
  }
  play(ring.sound);
  ring.card = newCard();
  ring.end = setTimeout(() => finish(ring, 'nobody'), PATIENCE);
  drawCard(ring);
}

async function drawCard(ring) {
  const { card, title, text, actions } = ring;
  const notice = { app: 'clock', isKnown: true, title, text, actions };
  const drawing = await drawNotice(notice);
  if (rings[0] !== ring) return;
  await showCard(card, prefs.noticePlace, drawing, {
    seconds: null,
    close: true,
    label: `${title}. ${text}`,
    hear: ({ event, name, why }) => {
      if (event === 'click') finish(ring, name === 'default' ? 'stop' : name);
      else if (why === 'closed') finish(ring, 'stop');
    },
  });
}

function finish(ring, how) {
  const at = rings.indexOf(ring);
  if (at < 0) return;
  clearTimeout(ring.end);
  if (ring.card) hideCard(ring.card);
  rings.splice(at, 1);
  ring.act(how);
  if (at === 0) showNext();
}

/**
 * `act` hears the button that was used, "stop", or "nobody" when nobody came. `later` is what it
 * hears when it was silenced on the locked screen. `key` is for `endRing`.
 */
export function startRing(ring) {
  rings.push(ring);
  if (rings.length > 1) return;
  if (system) call('clock.ring', true).catch(() => {});
  beHeard();
  showNext();
}

/** What rings with this key was stopped in another place than its card. */
export const endRing = (key) =>
  rings.filter((ring) => ring.key === key).forEach((ring) => finish(ring, 'stop'));

export function initRinging() {
  // Nothing of the desktop can be used on a locked screen. Escape and the keys for the volume can.
  onSystem('key', (name) => {
    const [ring] = rings;
    if (!ring || !screenIsLocked()) return;
    if (!['alarm-later', 'louder', 'quieter', 'mute'].includes(name)) return;
    finish(ring, ring.later ?? 'stop');
  });
  onSystem('locked', (locked) => {
    const [ring] = rings;
    if (locked || !ring) return;
    hideCard(ring.card);
    drawCard(ring);
  });
}
