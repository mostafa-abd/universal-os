/**
 * Sound Check: finds out, one question at a time, why nothing is heard or why others do not hear the
 * user. It looks by itself first, repairs only after a click, and can undo everything.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { call, refreshStatus, screenIsLocked, system } from '../core/system.js';
import { appName } from '../data/apps.js';
import { appsWithRights, ownerOf } from '../data/permissions.js';
import {
  GOOD_VOLUME,
  deviceName,
  keptFrom,
  levelOf,
  nextDevice,
  problemsOf,
  sameDevice,
  samples,
  usedOf,
  voiceWords,
} from '../data/sound-check.js';
import { closeStream, openStream } from '../data/takes.js';
import { byApp, ownerOf as ownerOfStream } from '../shell/mixer.js';
import { renderWindow } from '../shell/windows.js';
import {
  button,
  group,
  heading,
  intro,
  menuRow,
  problem,
  row,
  switchRow,
} from './settings-rows.js';

const APP = 'sound-check';
/** Seconds that the test of the microphone listens. */
const LISTENS = 5;
/** A sound card that changes needs a moment. */
const SETTLES = 900;

const first = () => ({
  /** start, look, problem, hear, clear, talk, apps, end */
  step: 'start',
  /** silent, poor or voice */
  kind: '',
  facts: null,
  apps: [],
  found: [],
  skipped: new Set(),
  /** Devices that nobody heard, and the one from before. */
  tried: [],
  before: null,
  error: '',
  busy: false,
  /** "left" or "right" while the test sound plays. */
  side: '',
  /** What the microphone does: "", "listens", "plays", and what it heard: silent, quiet, good. */
  mic: '',
  heard: '',
  kept: null,
  end: '',
});
let state = first();
/** [{ text, undo }], kept until they are undone or the desktop starts again. */
let changes = [];
let isOpen = () => false;
let audio = null;
/** Stops what the microphone does now. */
let stopMic = null;

const draw = () => renderWindow('settings');
const wait = (time) => new Promise((done) => setTimeout(done, time));
const isSeen = () => isOpen() && !document.hidden && !screenIsLocked();

/* ---------- Looking ---------- */

const sample = samples();
/** The preview changes its sample in the place of a sound card. */
const pretend = {
  'sound-check.look': () => structuredClone(sample),
  'sound-check.level': (of, volume, muted) => Object.assign(sample[of], { volume, muted }),
  'sound.apps': () => [],
  'sound.use'(key) {
    for (const list of [sample.outputs, sample.inputs])
      if (list.some((one) => one.key === key)) for (const one of list) one.used = one.key === key;
  },
};
const ask = async (name, ...args) => (system ? call(name, ...args) : pretend[name]?.(...args));

async function look() {
  const facts = await ask('sound-check.look');
  const streams = facts.answers ? await ask('sound.apps').catch(() => []) : [];
  for (const one of facts.elsewhere ?? []) [, one.app] = ownerOfStream(one);
  // A stream that waits has no sound that could be too quiet.
  const playing = streams.filter((stream) => stream.playing || stream.shell);
  Object.assign(state, { facts, apps: byApp(playing) });
}

/** Looks, and shows the first thing that is wrong, or goes on with the question. */
async function goOn() {
  const mine = state;
  Object.assign(state, { step: 'look', busy: true, error: '' });
  draw();
  try {
    await look();
  } catch ({ message }) {
    state.error = message;
  }
  if (mine !== state) return;
  state.busy = false;
  if (state.error) state.step = 'start';
  else {
    state.found = problemsOf(state.kind, state.facts, state.apps).filter(
      ({ id }) => !state.skipped.has(id),
    );
    if (state.found.length) state.step = 'problem';
    else state.step = state.kind === 'voice' ? 'talk' : 'hear';
  }
  draw();
  if (state.step === 'hear') playSides();
}

/* ---------- Changes ---------- */

const changed = (text, undo) => changes.push({ text, undo });

async function setLevel(of, volume, muted) {
  await ask('sound-check.level', of, volume, muted);
  if (system) refreshStatus();
}

/** Chooses a device, and tells how it was before. */
async function useDevice(of, device) {
  const list = state.facts[of];
  const [before, cards] = [usedOf(list), state.facts.cards];
  await ask('sound.use', device.key);
  await wait(system ? SETTLES : 0);
  await look();
  const [kind, card] = device.key.split(' ');
  if (kind === 'card') {
    // The sound card has a new output now, which is not always chosen by itself.
    const come = state.facts[of].find(
      (one) => one.node && !list.some((old) => sameDevice(old, one)),
    );
    if (come && !come.used) await ask('sound.use', come.key);
    await wait(SETTLES / 2);
    await look();
  }
  return async () => {
    const old = kind === 'card' && cards.find((one) => String(one.card) === card);
    if (old && old.now !== null) {
      await ask('sound-check.profile', old.card, old.now);
      await wait(SETTLES);
    }
    await look();
    const there = before && state.facts[of].find((one) => sameDevice(before, one));
    if (there && !there.used) await ask('sound.use', there.key);
  };
}

const fixes = {
  async again() {
    await ask('sound-check.again');
  },
  async empty() {
    const of = state.kind === 'voice' ? 'inputs' : 'outputs';
    const next = nextDevice(state.facts[of], state.tried);
    if (!next) return;
    changed(`The sound now uses “${deviceName(next)}”.`, await useDevice(of, next));
  },
  async muted() {
    const of = state.kind === 'voice' ? 'input' : 'output';
    const { volume, muted } = state.facts[of];
    await setLevel(of, volume || GOOD_VOLUME, false);
    changed(of === 'input' ? 'The microphone was turned on.' : 'The sound was turned on.', () =>
      setLevel(of, volume, muted),
    );
  },
  async low() {
    const of = state.kind === 'voice' ? 'input' : 'output';
    const { volume } = state.facts[of];
    await setLevel(of, GOOD_VOLUME, false);
    changed(
      of === 'input'
        ? `The microphone was changed from ${volume}% to ${GOOD_VOLUME}%.`
        : `The volume was changed from ${volume}% to ${GOOD_VOLUME}%.`,
      () => setLevel(of, volume, false),
    );
  },
  async elsewhere({ stream, serial, done }) {
    await ask('sound-check.move', stream, null);
    changed(done, () => ask('sound-check.move', stream, serial));
  },
  async app({ streams, volume, done }) {
    const set = (percent) => Promise.all(streams.map((id) => ask('sound.app', id, percent)));
    await set(100);
    changed(done, () => set(volume));
  },
  async headset({ card: id, now, next, done }) {
    await ask('sound-check.profile', id, next);
    await wait(SETTLES);
    changed(done, () => ask('sound-check.profile', id, now));
  },
};

/** Does something that can fail, while no button works. */
async function during(work) {
  if (state.busy) return false;
  const mine = state;
  Object.assign(state, { busy: true, error: '' });
  draw();
  try {
    await work();
  } catch ({ message }) {
    mine.error = message;
  }
  mine.busy = false;
  draw();
  return mine === state && !mine.error;
}

async function repair() {
  const [found] = state.found;
  const isDone = await during(() => fixes[found.id.split(' ')[0]](found));
  if (!isDone) return;
  // What did not help is not offered again.
  state.skipped.add(found.id);
  goOn();
}

async function undo(at) {
  const change = changes[at];
  if (await during(change.undo)) changes = changes.filter((one) => one !== change);
  draw();
}

async function undoAll() {
  await during(async () => {
    while (changes.length) {
      await changes.at(-1).undo();
      changes.pop();
    }
  });
}

/* ---------- The test sound ---------- */

/** Two soft notes on one side. */
function playNotes(pan) {
  return [523, 659].map((pitch, i) => {
    const start = audio.currentTime + 0.05 + i * 0.22;
    const note = new OscillatorNode(audio, { frequency: pitch });
    const volume = new GainNode(audio, { gain: 0 });
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.6);
    note.connect(volume).connect(new StereoPannerNode(audio, { pan })).connect(audio.destination);
    note.start(start);
    note.stop(start + 0.65);
    return note;
  });
}

function stopSound() {
  audio?.close();
  audio = null;
  state.side = '';
}

/** Left, then right. */
async function playSides() {
  stopSound();
  const mine = (audio = new AudioContext());
  for (const side of ['left', 'right']) {
    if (audio !== mine || !isSeen()) break;
    state.side = side;
    draw();
    playNotes(side === 'left' ? -1 : 1);
    await wait(1100);
  }
  if (audio !== mine) return;
  stopSound();
  draw();
}

/** Nobody heard it, so another device is next. The first one comes back when none helps. */
async function tryNext() {
  const { outputs } = state.facts;
  const used = usedOf(outputs);
  if (used) state.tried.push(used);
  const next = nextDevice(outputs, state.tried);
  if (next) {
    const isDone = await during(async () => {
      const back = await useDevice('outputs', next);
      state.before ??= back;
    });
    if (isDone) playSides();
    return;
  }
  await goBack();
  finish('silent');
}

async function goBack() {
  const back = state.before;
  state.before = null;
  if (back) await during(back);
}

function heardIt(answer) {
  stopSound();
  if (answer === 'nothing') return tryNext();
  if (state.before) {
    const used = usedOf(state.facts.outputs);
    changed(`The sound now comes from “${used ? deviceName(used) : ''}”.`, state.before);
    state.before = null;
  }
  if (answer === 'side') return finish('side');
  if (state.kind === 'poor') {
    state.step = 'clear';
    return draw();
  }
  return finish('works');
}

/* ---------- The microphone ---------- */

/**
 * Listens for some seconds and plays that back. The recording is only in the memory of this page,
 * and nothing points to it after it was played.
 */
async function testMic() {
  if (stopMic || state.busy) return;
  const mine = state;
  let isStopped = false;
  let end = () => {};
  stopMic = () => {
    isStopped = true;
    end();
  };
  Object.assign(state, { mic: 'opens', heard: '', error: '' });
  draw();
  let stream;
  let context;
  try {
    stream = await openStream(APP, { microphone: true, plain: true });
    context = new AudioContext();
    const parts = [];
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = ({ data }) => parts.push(data);
    const written = new Promise((done) => (recorder.onstop = done));
    if (!isStopped) {
      state.mic = 'listens';
      draw();
      recorder.start();
      const loudest = await listen(context, stream, () => isStopped || !isSeen());
      recorder.stop();
      await written;
      state.heard = voiceWords(loudest);
    }
    // The sign in the menu bar goes out before anything is played.
    await closeStream(APP, stream);
    stream = null;
    if (!isStopped && isSeen() && state.heard !== 'silent') {
      const sound = await context.decodeAudioData(await new Blob(parts).arrayBuffer());
      state.mic = 'plays';
      draw();
      const player = new AudioBufferSourceNode(context, { buffer: sound });
      player.connect(context.destination);
      await new Promise((done) => {
        player.onended = done;
        end = done;
        player.start();
      });
    }
  } catch (error) {
    mine.error = error.why ? `${error.why.title}. ${error.why.text}` : error.message;
  }
  if (stream) closeStream(APP, stream);
  context?.close();
  stopMic = null;
  mine.mic = '';
  if (isStopped) mine.heard = '';
  draw();
}

/** Shows how loud it is, ten times a second, and returns the loudest moment. */
function listen(context, stream, isOver) {
  const meter = new AnalyserNode(context, { fftSize: 2048 });
  const source = new MediaStreamAudioSourceNode(context, { mediaStream: stream });
  source.connect(meter);
  const dots = new Float32Array(meter.fftSize);
  let loudest = 0;
  const end = Date.now() + LISTENS * 1000;
  return new Promise((done) => {
    const timer = setInterval(() => {
      meter.getFloatTimeDomainData(dots);
      const now = dots.reduce((most, dot) => Math.max(most, Math.abs(dot)), 0);
      loudest = Math.max(loudest, now);
      const bar = $('.sound-level');
      bar?.style.setProperty('--level', levelOf(now) / 100);
      if (Date.now() < end && !isOver()) return;
      clearInterval(timer);
      done(loudest);
    }, 100);
  });
}

/** The apps that are kept from the microphone, by a choice of the user. */
async function loadKept() {
  const mine = state;
  state.step = 'apps';
  draw();
  const kept = [];
  for (const id of system ? appsWithRights() : []) {
    const owner = ownerOf(id);
    if (owner[0] === 'android') continue;
    const rights = await call('rights.of', ...owner).catch(() => null);
    const right = rights && keptFrom(owner[0], rights);
    if (right) kept.push({ id, owner, right, isOn: false });
  }
  mine.kept = kept;
  draw();
}

const letIn = (at) =>
  during(async () => {
    const app = state.kept[at];
    const [right, yes, no] = app.right;
    const set = (isOn) => async () => {
      await call('rights.set', ...app.owner, right, isOn ? yes : no);
      app.isOn = isOn;
    };
    await set(!app.isOn)();
    if (app.isOn) changed(`${appName(app.id)} may now use the microphone.`, set(false));
  });

/* ---------- The pane ---------- */

function finish(end) {
  Object.assign(state, { step: 'end', end });
  draw();
}

const choice = (action, value, label, isMain) =>
  `<button class="text-button ${isMain ? 'primary' : ''}" ${on(action, value)} ${state.busy ? 'disabled' : ''}>${label}</button>`;
const card = (title, text, ...parts) =>
  `<div class="group sound-step" data-key="${state.step}"><h2 role="status">${title}</h2>${text ? `<p>${text}</p>` : ''}${parts.join('')}</div>`;
const choices = (...list) => `<div class="sound-choices">${list.join('')}</div>`;

const startStep = () =>
  card(
    'What is wrong?',
    '',
    choices(
      choice('sound-check:kind', 'silent', 'I Hear Nothing'),
      choice('sound-check:kind', 'poor', 'Too Quiet or Interrupted'),
      choice('sound-check:kind', 'voice', 'Others Cannot Hear Me'),
    ),
  );

function problemStep() {
  const [{ text, detail, fix, place }] = state.found;
  return card(
    esc(text),
    detail ?? '',
    choices(
      place
        ? button('settings:open', place[0], place[1])
        : choice('sound-check:repair', '', state.busy ? 'Please wait…' : fix, true),
      place
        ? choice('sound-check:look', '', 'Search Again')
        : choice('sound-check:skip', '', 'Skip'),
    ),
  );
}

function hearStep() {
  const { side, facts, busy } = state;
  const used = usedOf(facts.outputs);
  const mark = (name, label) => `<i class="${side === name ? 'on' : ''}">${label}</i>`;
  return card(
    'Do you hear two notes, first on the left, then on the right?',
    used ? `The notes come from “${esc(deviceName(used))}”.` : '',
    `<div class="sound-sides" dir="ltr" aria-hidden="true">${mark('left', 'Left Side')}${mark('right', 'Right Side')}</div>`,
    choices(
      choice('sound-check:heard', 'both', 'Yes, Both', true),
      choice('sound-check:heard', 'side', 'Only One Side'),
      choice('sound-check:heard', 'nothing', busy ? 'Please wait…' : 'Nothing'),
      choice('sound-check:play', '', 'Play Again'),
    ),
  );
}

const volumeRow = (of) => {
  const level = state.facts[of];
  return level
    ? row(
        'Volume',
        `<input type="range" min="0" max="100" data-sound-check="${of}" value="${level.volume}" style="--value:${level.volume}%" aria-label="Volume">`,
      )
    : '';
};

const clearStep = () =>
  card(
    'Is it loud and clear now?',
    'Change the volume and play the notes again.',
    volumeRow('output'),
    choices(
      choice('sound-check:clear', 'yes', 'Yes', true),
      choice('sound-check:clear', 'quiet', 'Still Too Quiet'),
      choice('sound-check:clear', 'broken', 'The Sound Is Interrupted'),
      choice('sound-check:play', '', 'Play Again'),
    ),
  );

const heardWords = {
  silent:
    'The microphone did not receive any sound. Try another one, or check whether it has a switch.',
  quiet: 'Your voice was heard, but very quietly. Increase the volume, or move closer.',
  good: 'Your voice was heard clearly.',
};

function talkStep() {
  const { mic, heard, facts, busy } = state;
  const devices = facts.inputs.map((one) => [esc(one.key), esc(deviceName(one))]);
  const now = {
    opens: 'Please wait…',
    listens: 'Please speak now…',
    plays: 'This is what others hear…',
  }[mic];
  return card(
    'Test your microphone',
    now ??
      heardWords[heard] ??
      `It listens for ${LISTENS} seconds and then plays the recording. Nothing is saved.`,
    `<div class="sound-level ${mic === 'listens' ? 'on' : ''}" role="img" aria-label="How loud it is"><i></i></div>`,
    menuRow(
      'data-sound-check="inputs"',
      'Microphone',
      devices,
      esc(usedOf(facts.inputs)?.key ?? ''),
    ),
    volumeRow('input'),
    choices(
      mic
        ? choice('sound-check:stop', '', 'Stop')
        : choice('sound-check:test', '', heard ? 'Test Again' : 'Start the Test', !heard),
      ...(heard && !mic && !busy
        ? [
            choice('sound-check:apps', '', 'I Heard Myself', heard === 'good'),
            choice('sound-check:deaf', '', 'I Did Not Hear Myself'),
          ]
        : []),
    ),
  );
}

function appsStep() {
  const { kept } = state;
  const rows = (kept ?? []).map(({ id, isOn }, at) =>
    switchRow(esc(appName(id)), isOn, on('sound-check:let', at), 'May use the microphone'),
  );
  return card(
    'The microphone works',
    !kept
      ? 'Checking which apps may use it…'
      : rows.length
        ? 'These apps are blocked from using it in Privacy. Turn on the ones that need it.'
        : 'No app is blocked from using it here. If an app still does not hear you, choose the microphone in the settings of that app, and check whether you are muted there.',
    ...rows,
    kept ? choices(choice('sound-check:done', '', 'Done', true)) : '',
  );
}

/** What is left when nothing here helps. */
const ends = {
  works: [
    'The sound works',
    'If only one app is silent, look for a volume of its own in that app.',
  ],
  voice: ['The microphone works', ''],
  clear: ['The sound works', ''],
  silent: [
    'No device was heard',
    'Check whether the cable is fully inserted, and whether the speakers have power and a volume control of their own. Then try another socket.',
  ],
  side: [
    'One side is silent',
    'Often the plug is not fully inserted, or a cable is damaged. Accessibility can play both sides on each speaker.',
  ],
  quiet: [
    'Try this too',
    'Many speakers and headphones have a volume control of their own. Apps have one as well: while an app plays, it is in Settings › Sound.',
  ],
  broken: [
    'Try this too',
    'With Bluetooth, move closer and keep other devices away. With a cable, try another socket. Close programs that use much of the processor. Restarting the sound sometimes helps.',
  ],
  deaf: [
    'No microphone was heard',
    'Check whether there is a switch on the microphone or on the side of the computer, and whether the plug is fully inserted.',
  ],
};
const endPlaces = {
  side: ['access', 'Accessibility…'],
  silent: ['drivers', 'Drivers…'],
  deaf: ['drivers', 'Drivers…'],
};

function endStep() {
  const { end } = state;
  const [title, text] = ends[end];
  return card(
    title,
    text,
    choices(
      ...(endPlaces[end] ? [button('settings:open', ...endPlaces[end])] : []),
      ...(['silent', 'broken', 'deaf'].includes(end)
        ? [choice('sound-check:again', '', state.busy ? 'Please wait…' : 'Restart the Sound')]
        : []),
      choice('sound-check:start', '', 'Start Over'),
    ),
  );
}

const steps = {
  start: startStep,
  look: () => card('Searching…', 'This changes nothing.'),
  problem: problemStep,
  hear: hearStep,
  clear: clearStep,
  talk: talkStep,
  apps: appsStep,
  end: endStep,
};

function changesPart() {
  if (!changes.length) return '';
  const rows = changes.map(({ text }, at) =>
    row(esc(text), button('sound-check:undo', at, 'Undo', state.busy)),
  );
  return `${heading('What was changed')}${group(...rows)}${changes.length > 1 ? `<div class="setting-end">${button('sound-check:undo-all', '', 'Undo All', state.busy)}</div>` : ''}`;
}

export const soundCheckPane = () =>
  intro(APP, 'Finds out why you hear nothing, or why others do not hear you.') +
  steps[state.step]() +
  problem(state.error) +
  (state.step === 'start' || state.step === 'end'
    ? ''
    : `<div class="setting-end">${button('sound-check:start', '', 'Start Over')}</div>`) +
  changesPart();

/* ---------- Start ---------- */

function begin(kind = '') {
  stopMic?.();
  stopSound();
  const { before } = state;
  state = first();
  if (before) during(before);
  state.kind = kind;
  if (kind) goOn();
  else draw();
}

/** Somebody who comes back finds the question where it was, but not the end of an old one. */
export function openSoundCheck() {
  if (state.step === 'end') begin();
}

async function chooseMic(key) {
  const device = state.facts.inputs.find((one) => one.key === key);
  if (!device || device.used) return;
  stopMic?.();
  await during(async () => {
    const back = await useDevice('inputs', device);
    changed(`The microphone is now “${deviceName(device)}”.`, back);
    state.heard = '';
  });
}

/** One microphone after the other, and then what people can look at themselves. */
function notHeard() {
  const used = usedOf(state.facts.inputs);
  if (used) state.tried.push(used);
  const next = nextDevice(state.facts.inputs, state.tried);
  if (next) return chooseMic(next.key);
  return finish('deaf');
}

async function moveLevel(of, field) {
  // Somebody can begin again before the sound answers. The change is still one to undo then.
  const { facts } = state;
  const before = facts[of];
  const volume = Number(field.value);
  await during(() => setLevel(of, volume, false));
  facts[of] = { volume, muted: false };
  const text =
    of === 'input' ? 'The volume of the microphone was changed.' : 'The volume was changed.';
  // The first one knows how it was.
  if (!changes.some((one) => one.text === text))
    changed(text, () => setLevel(of, before.volume, before.muted));
  draw();
}

/** `open` tells whether this pane is on the screen. */
export function initSoundCheck(open) {
  isOpen = open;
  registerActions({
    'sound-check:start': () => begin(),
    'sound-check:kind': begin,
    'sound-check:look': goOn,
    'sound-check:repair': repair,
    'sound-check:skip'() {
      state.skipped.add(state.found[0].id);
      goOn();
    },
    'sound-check:play': playSides,
    'sound-check:heard': heardIt,
    'sound-check:clear'(answer) {
      stopSound();
      finish(answer === 'yes' ? 'clear' : answer);
    },
    'sound-check:test': testMic,
    'sound-check:stop': () => stopMic?.(),
    'sound-check:apps': loadKept,
    'sound-check:deaf': notHeard,
    'sound-check:let': (at) => letIn(Number(at)),
    'sound-check:done': () => finish('voice'),
    'sound-check:again': async () => {
      if (await during(fixes.again)) goOn();
    },
    'sound-check:undo': (at) => undo(Number(at)),
    'sound-check:undo-all': undoAll,
  });
  document.addEventListener('input', ({ target }) => {
    if (target.dataset.soundCheck && target.type === 'range')
      target.style.setProperty('--value', `${target.value}%`);
  });
  document.addEventListener('change', ({ target }) => {
    const { soundCheck: of } = target.dataset;
    if (of === 'inputs') chooseMic(target.value);
    else if (of) moveLevel(of, target);
  });
}
