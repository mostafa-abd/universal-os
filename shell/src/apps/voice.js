/** Voice Recorder: records what the microphone hears, plays it, gives it a name and cuts it. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { dateText, timeText } from '../core/region.js';
import { call, system } from '../core/system.js';
import { placeName, placeOfKind } from '../data/places.js';
import {
  clockOf,
  closeStream,
  openStream,
  record,
  rescue,
  sampleAt,
  takesOf,
  urlOf,
} from '../data/takes.js';
import { symbol } from '../art/icons.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { layerIsOpen } from '../shell/overlays.js';
import { getActive, guardClose, openWindow, renderWindow, windows } from '../shell/windows.js';
import { askText } from './ask-text.js';
import { tellRescued } from './camera.js';
import { toolGroup } from './ui.js';

const state = {
  list: [],
  loaded: false,
  /** Why the folder cannot be read. */
  problem: '',
  selected: null,
  /** How the selected one looks: { path, seconds, bars }. */
  wave: null,
  /** The recording that is being made. */
  take: null,
  saving: false,
  /** The part to keep, in seconds: { from, to }. */
  cut: null,
  speed: 1,
};
let sound = null;
/** Path and time → seconds, so that no file is looked at twice. */
const lengths = new Map();
/** The last loud and quiet moments, for the picture while it records. */
let levels = [];
let meter = null;

const draw = () => windows.has('voice') && renderWindow('voice');
const fail = (title) => (error) => notify('voice', title, error.message);
export const plainName = (name) => name.replace(/\.[^.]+$/, '');
/** Without a name of its own it is only a recording. The day and the time stand below it. */
export const shownName = (name) =>
  plainName(name).replace(/^(Recording) \d{4}-\d\d-\d\d at [\d.]+( \d+)?$/, '$1');
const current = () => state.list.find(({ path }) => path === state.selected);
const keyOf = ({ path, modified }) => `${path} ${modified}`;

/* ---------- The list ---------- */

async function refresh() {
  state.problem = '';
  state.list = await takesOf('voice').catch(({ message }) => {
    state.problem = message;
    return [];
  });
  state.loaded = true;
  if (!current()) select(state.list[0]?.path ?? null);
  draw();
  for (const take of state.list) {
    if (lengths.has(keyOf(take))) continue;
    lengths.set(keyOf(take), take.seconds ?? (await lengthOf(take.path)));
    draw();
  }
}

/** The browser reads only the start of the file for this. */
const lengthOf = (path) =>
  new Promise((done) => {
    const probe = new Audio();
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => done(Number.isFinite(probe.duration) ? probe.duration : null);
    probe.onerror = () => done(null);
    probe.src = urlOf(path);
  });

function select(path) {
  stopSound();
  Object.assign(state, { selected: path, wave: null, cut: null });
  if (!path) return;
  waveOf(path).then(
    (wave) => {
      if (state.selected !== path) return;
      state.wave = { path, ...wave };
      draw();
    },
    () => {},
  );
}

/** How loud it is where. The computer reads its files, and the page those that only it has. */
async function waveOf(path) {
  if (system) return call('takes.wave', path);
  const studio = new OfflineAudioContext(1, 1, 8000);
  const { duration, ...data } = await sampleAt(path)
    .blob.arrayBuffer()
    .then((bytes) => studio.decodeAudioData(bytes))
    .then((buffer) => ({ duration: buffer.duration, dots: buffer.getChannelData(0) }));
  return { seconds: duration, bars: barsOf(data.dots, 600) };
}

export function barsOf(dots, count) {
  const size = Math.max(1, dots.length / count);
  return Array.from({ length: Math.min(count, dots.length) }, (_, at) => {
    let most = 0;
    for (let i = Math.floor(at * size); i < (at + 1) * size && i < dots.length; i++)
      most = Math.max(most, Math.abs(dots[i]));
    return Math.round(Math.sqrt(Math.min(1, most)) * 100);
  });
}

/* ---------- Recording ---------- */

async function start() {
  if (state.take || state.saving) return;
  stopSound();
  state.saving = true;
  let stream = null;
  try {
    stream = await openStream('voice', { microphone: true });
    const take = await record('voice', stream);
    Object.assign(state, { take: { ...take, stream }, cut: null });
    take.stopped.then(end);
    listen(stream);
    showTime();
  } catch (error) {
    closeStream('voice', stream);
    notify(
      'voice',
      error.why?.title ?? 'The recording did not start',
      error.why?.text ?? error.message,
    );
  }
  state.saving = false;
  draw();
}

/** Measures how loud it is, about 16 times a second. */
function listen(stream) {
  const studio = new AudioContext();
  const ear = studio.createAnalyser();
  ear.fftSize = 1024;
  studio.createMediaStreamSource(stream).connect(ear);
  const dots = new Float32Array(ear.fftSize);
  levels = [];
  const timer = setInterval(() => {
    if (state.take?.isPaused()) return;
    ear.getFloatTimeDomainData(dots);
    levels.push(barsOf(dots, 1)[0]);
    if (levels.length > 400) levels.shift();
    paintLevels();
  }, 60);
  meter = () => {
    clearInterval(timer);
    studio.close().catch(() => {});
    meter = null;
  };
}

function paintLevels() {
  const canvas = $('#voice-live');
  if (!canvas?.offsetWidth) return;
  const [width, height] = [canvas.offsetWidth, canvas.offsetHeight].map((side) =>
    Math.round(side * devicePixelRatio),
  );
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  const paper = canvas.getContext('2d');
  paper.clearRect(0, 0, width, height);
  paper.strokeStyle = getComputedStyle(canvas).color;
  paper.lineCap = 'round';
  paper.lineWidth = 2.5 * devicePixelRatio;
  const step = 5 * devicePixelRatio;
  paper.beginPath();
  // The newest is in the middle, and the older ones move to the left.
  levels.toReversed().forEach((level, at) => {
    const x = width / 2 - at * step;
    if (x < 0) return;
    const half = Math.max(1, (level / 100) * (height / 2 - 6 * devicePixelRatio));
    paper.moveTo(x, height / 2 - half);
    paper.lineTo(x, height / 2 + half);
  });
  paper.stroke();
}

/** The menu bar shows that something is recorded, also when the window is not seen. */
function showTime() {
  const button = $('#menu-voice');
  button.hidden = !state.take;
  if (!state.take) return;
  const time = clockOf(state.take.seconds());
  $('span', button).textContent = time;
  const label = $('.voice-time');
  if (label) label.textContent = time;
  setTimeout(showTime, 250);
}

async function end() {
  const { take } = state;
  if (!take) return;
  Object.assign(state, { take: null, saving: true });
  meter?.();
  showTime();
  draw();
  try {
    const { path, problem } = await take.end();
    if (problem)
      notify(
        'voice',
        'The recording ended',
        `${problem.message}. The part recorded until then is saved.`,
      );
    else if (!windows.has('voice'))
      notify('voice', 'Recording saved', placeName(path), {
        actions: [['show', 'Show in Files']],
        act: () => runAction('files:show-path', path),
      });
    select(path);
  } catch (error) {
    fail('The recording was not saved')(error);
  }
  closeStream('voice', take.stream);
  state.saving = false;
  await refresh();
}

function pause() {
  const { take } = state;
  if (!take) return;
  if (take.isPaused()) take.resume();
  else take.pause();
  draw();
}

/* ---------- Playing ---------- */

const length = () => state.wave?.seconds ?? lengths.get(keyOf(current() ?? {})) ?? 0;

function stopSound() {
  sound?.pause();
  sound = null;
}

/** How fast it is spoken. The voice does not get higher. */
const speeds = [1, 1.5, 2];
const open = (path) =>
  Object.assign(new Audio(urlOf(path)), {
    defaultPlaybackRate: state.speed,
    playbackRate: state.speed,
  });

function play() {
  if (!current() || state.take) return;
  if (sound && !sound.paused) return sound.pause();
  const path = state.selected;
  if (!sound) {
    sound = open(path);
    sound.onpause = sound.onplay = draw;
    sound.onended = () => {
      sound.currentTime = 0;
      showPlace();
      draw();
    };
    sound.onerror = () =>
      fail('It cannot be played')(new Error('The file may be damaged or deleted.'));
  }
  const { cut } = state;
  if (cut && (sound.currentTime < cut.from || sound.currentTime >= cut.to - 0.05))
    sound.currentTime = cut.from;
  sound.play().then(follow, () => {});
}

/** Moves the line over the picture of the sound while it plays. */
function follow() {
  if (!sound || sound.paused) return;
  if (state.cut && sound.currentTime >= state.cut.to) sound.pause();
  showPlace();
  requestAnimationFrame(follow);
}

function showPlace() {
  const wave = $('.voice-wave');
  if (!wave || !length()) return;
  const now = sound?.currentTime ?? 0;
  wave.style.setProperty('--at', `${Math.min(100, (now / length()) * 100)}%`);
  $('.voice-now').textContent = clockOf(now);
}

function seek(time) {
  if (!current()) return;
  if (!sound) {
    sound = open(state.selected);
    sound.onpause = sound.onplay = draw;
  }
  sound.currentTime = Math.min(Math.max(0, time), Math.max(0, length() - 0.05));
  showPlace();
}

/* ---------- Names, cutting, the Trash ---------- */

async function rename() {
  const take = current();
  if (!take || !system) return;
  const value = plainName(take.name);
  const name = await askText({ title: 'Rename Recording', label: 'Name', value, done: 'Rename' });
  if (name === value) return;
  const end = take.name.slice(plainName(take.name).length);
  try {
    const now = await call('files.rename', take.path, name + end);
    const next = `${take.path.slice(0, take.path.lastIndexOf('/'))}/${now}`;
    await refresh();
    select(next);
    draw();
  } catch (error) {
    fail('The recording was not renamed')(error);
  }
}

async function cutNow(asCopy) {
  const { cut, selected } = state;
  // It takes a while. A second press would cut the part that is left once more.
  if (!cut || state.saving) return;
  stopSound();
  state.saving = true;
  draw();
  try {
    const path = await call('takes.trim', selected, cut.from, cut.to, asCopy);
    state.cut = null;
    await refresh();
    select(path);
    draw();
    if (!asCopy) notify('voice', 'The recording was cut', 'The original was moved to the Trash.');
  } catch (error) {
    fail('The recording was not cut')(error);
  }
  state.saving = false;
  draw();
}

async function throwAway() {
  const take = current();
  if (!take || !system) return;
  const at = state.list.indexOf(take);
  stopSound();
  try {
    await call('files.trash', take.path);
    const next = state.list[at + 1] ?? state.list[at - 1];
    select(next?.path ?? null);
    await refresh();
  } catch (error) {
    fail('The recording was not deleted')(error);
  }
}

/** Handles and the line follow the pointer. */
function dragWave(event) {
  const wave = event.target.closest('.voice-wave');
  if (!wave || event.button || !length()) return;
  event.preventDefault();
  const grip = event.target.closest('[data-grip]')?.dataset.grip;
  const move = ({ clientX }) => {
    const { left, width } = wave.getBoundingClientRect();
    const time = Math.min(1, Math.max(0, (clientX - left) / width)) * length();
    if (grip) moveGrip(grip, time);
    else seek(time);
  };
  move(event);
  addEventListener('pointermove', move);
  addEventListener('pointerup', () => removeEventListener('pointermove', move), { once: true });
}

function moveGrip(grip, time) {
  const { cut } = state;
  const gap = Math.min(0.5, length() / 4);
  if (grip === 'from') cut.from = Math.max(0, Math.min(time, cut.to - gap));
  else cut.to = Math.min(length(), Math.max(time, cut.from + gap));
  draw();
}

/* ---------- The window ---------- */

const dateOf = (time) =>
  `${dateText(new Date(time), { month: 'short', day: 'numeric' })}, ${timeText(new Date(time))}`;

const rowOf = (take) => {
  const seconds = lengths.get(keyOf(take));
  return `<button class="voice-row" data-key="${esc(take.path)}" ${on('voice:pick', take.path)} ${take.path === state.selected && !state.take ? 'aria-current="page"' : ''}><b>${esc(shownName(take.name))}</b><small><span>${dateOf(take.created)}</span><span>${seconds == null ? '' : clockOf(seconds)}</span></small></button>`;
};

/** Each bar is one stroke. The numbers go from 0 to 100, and the picture is stretched to its place. */
const pathOf = (bars) =>
  bars
    .map(
      (bar, at) => `M${at + 0.5} ${50 - Math.max(0.8, bar / 2.1)}V${50 + Math.max(0.8, bar / 2.1)}`,
    )
    .join('');

/** Fewer bars than the computer found, so that each can be seen. */
export function fewer(bars, count) {
  if (bars.length <= count) return bars;
  return Array.from({ length: count }, (_, at) =>
    Math.max(
      ...bars.slice(
        Math.floor((at * bars.length) / count),
        Math.max(
          Math.floor((at * bars.length) / count) + 1,
          Math.floor(((at + 1) * bars.length) / count),
        ),
      ),
    ),
  );
}

function waveView() {
  const { wave, cut } = state;
  const bars = fewer(wave?.bars ?? [], 130);
  const drawing = `<svg viewBox="0 0 ${Math.max(1, bars.length)} 100" preserveAspectRatio="none" aria-hidden="true"><path d="${pathOf(bars)}"/></svg>`;
  const share = (time) => `${(time / (length() || 1)) * 100}%`;
  const grip = (id, label, time) =>
    `<button class="voice-grip" data-grip="${id}" style="left:${share(time)}" role="slider" aria-label="${label}" aria-valuenow="${Math.round(time)}" aria-valuetext="${clockOf(time)}"></button>`;
  const part = cut
    ? `<div class="voice-part" style="left:${share(cut.from)};right:calc(100% - ${share(cut.to)})"></div>${grip('from', 'Start', cut.from)}${grip('to', 'End', cut.to)}`
    : '';
  const now = sound?.currentTime ?? 0;
  return `<div class="voice-wave ${cut ? 'cutting' : ''}" style="--at:${share(now)}">${drawing}<div class="voice-done">${drawing}</div>${part}<i></i></div><div class="voice-times"><span class="voice-now">${clockOf(now)}</span><span>${clockOf(length())}</span></div>`;
}

const round = (action, value, label, icon, className = '') =>
  `<button class="voice-round ${className}" ${on(action, value)} aria-label="${label}" title="${label}">${icon}</button>`;

function recordingView() {
  const paused = state.take.isPaused();
  return `<div class="voice-stage"><h2>${paused ? 'Paused' : 'Recording…'}</h2><strong class="voice-time">${clockOf(state.take.seconds())}</strong><canvas id="voice-live"></canvas><div class="voice-play">${round('voice:pause', '', paused ? 'Go On' : 'Pause', symbol(paused ? 'mic' : 'pause', 2))}<button class="text-button primary" ${on('voice:record')}>Done</button></div></div>`;
}

function takeView(take) {
  const isPlaying = Boolean(sound && !sound.paused);
  const play = `<div class="voice-play">${round('voice:skip', '-15', 'Back 15 seconds', '<b>−15</b>')}${round('voice:play', '', isPlaying ? 'Pause' : 'Play', symbol(isPlaying ? 'pause' : 'play', 2), 'big')}${round('voice:skip', '15', 'Forward 15 seconds', '<b>+15</b>')}<button class="voice-speed" ${on('voice:speed')} aria-label="Speed: ${state.speed} times" title="Speed">${state.speed}×</button></div>`;
  const cut = state.cut
    ? `<div class="voice-cut"><p>Drag the yellow handles. Only the part between them is kept.</p><span><button class="text-button" ${on('voice:cut', 'off')}>Cancel</button><button class="text-button" ${on('voice:cut', 'copy')}>Save as New Recording</button><button class="text-button primary" ${on('voice:cut', 'now')}>Trim</button></span></div>`
    : '';
  return `<div class="voice-stage"><h2 ${system ? 'data-rename' : ''} title="${esc(take.name)}">${esc(shownName(take.name))}</h2><small>${dateOf(take.created)}</small>${waveView()}${play}${cut}</div>`;
}

function emptyView() {
  if (!state.loaded) return '';
  const [title, text] = state.problem
    ? ['The recordings cannot be shown', state.problem]
    : [
        'No Recordings Yet',
        `Press the red button and speak. Recordings are saved in ${placeName(placeOfKind('voice'))}.`,
      ];
  return `<div class="empty-library">${symbol('mic', 1.4)}<h2>${title}</h2><p>${esc(text)}</p></div>`;
}

function render() {
  const take = current();
  const { take: live, saving, list, cut } = state;
  const tools = [
    { action: 'voice:rename', label: 'Rename', icon: 'pen', disabled: !system },
    {
      action: 'voice:cut',
      value: 'on',
      label: 'Trim',
      icon: 'crop',
      pressed: Boolean(cut),
      disabled: !system || !length(),
    },
    { action: 'voice:trash', label: 'Delete', icon: 'trash', disabled: !system },
  ];
  const label = live ? 'Stop recording' : 'Record';
  return {
    className: 'voice',
    title: 'Voice Recorder',
    heading: '',
    page: live ? 'live' : (state.selected ?? 'none'),
    sidebar: `<nav data-scroll="sidebar" class="voice-list">${list.map(rowOf).join('') || (state.problem ? '' : '<p class="empty">Nothing recorded yet</p>')}</nav><div class="voice-foot"><button class="voice-record ${live ? 'on' : ''}" ${on('voice:record')} aria-label="${label}" title="${label}" ${saving ? 'disabled' : ''}><i></i></button><small>${saving && !live ? 'Saving…' : live ? 'Stop' : 'Record'}</small></div>`,
    tools: take && !live ? toolGroup(tools) : '',
    body: live ? recordingView() : take ? takeView(take) : emptyView(),
  };
}

const menus = () => {
  const has = Boolean(current()) && !state.take;
  return {
    File:
      item(state.take ? 'Stop Recording' : 'New Recording', 'voice:record', '', {
        keys: '⌘N',
        icon: 'mic',
      }) +
      (state.take ? item(state.take.isPaused() ? 'Go On' : 'Pause', 'voice:pause') : '') +
      line +
      item('Rename…', 'voice:rename', '', { icon: 'pen', disabled: !has || !system }) +
      item('Trim', 'voice:cut', 'on', { icon: 'crop', disabled: !has || !system }) +
      item('Move to Trash', 'voice:trash', '', {
        keys: '⌘⌫',
        icon: 'trash',
        disabled: !has || !system,
      }) +
      line +
      item('Show in Files', 'files:show-path', state.selected ?? '', {
        disabled: !has || !system,
      }) +
      item('Change the Folder…', 'settings:open', 'places'),
  };
};

export const voice = {
  render() {
    if (!state.loaded && !state.asked) {
      state.asked = true;
      rescue().then((saved) => {
        if (saved.length) tellRescued(saved);
        refresh();
      });
    }
    return render();
  },
  menus,
  init() {
    registerActions({
      'voice:show': () => openWindow('voice'),
      'voice:open': (path) => {
        openWindow('voice');
        refresh().then(() => {
          if (state.list.some((take) => take.path === path)) select(path);
          draw();
        });
      },
      'voice:record': () => (state.take ? end() : start()),
      'voice:pause': pause,
      'voice:pick': (path) => {
        if (state.take) return;
        if (path !== state.selected) select(path);
        draw();
      },
      'voice:play': play,
      'voice:skip': (step) => {
        seek((sound?.currentTime ?? 0) + Number(step));
        draw();
      },
      'voice:speed': () => {
        state.speed = speeds[(speeds.indexOf(state.speed) + 1) % speeds.length];
        if (sound) sound.playbackRate = state.speed;
        draw();
      },
      'voice:rename': rename,
      'voice:trash': throwAway,
      'voice:cut': (what) => {
        if (what === 'now' || what === 'copy') return cutNow(what === 'copy');
        state.cut = what === 'on' && !state.cut && length() ? { from: 0, to: length() } : null;
        draw();
      },
    });
    // Closing the window ends the recording and keeps it. A hidden window goes on.
    guardClose('voice', () => {
      stopSound();
      if (state.take) end();
      Object.assign(state, { loaded: false, asked: false, cut: null });
      return false;
    });
    addContextMenu('.voice-row', ({ dataset }) => {
      if (!system || state.take) return '';
      runAction('voice:pick', dataset.value);
      return (
        item('Play', 'voice:play', '', { icon: 'play' }) +
        item('Rename…', 'voice:rename', '', { icon: 'pen' }) +
        item('Trim', 'voice:cut', 'on', { icon: 'crop' }) +
        item('Show in Files', 'files:show-path', dataset.value) +
        line +
        item('Move to Trash', 'voice:trash', '', { icon: 'trash' })
      );
    });
    document.addEventListener('pointerdown', dragWave);
    document.addEventListener('dblclick', ({ target }) => {
      if (target.closest('.voice [data-rename], .voice-row')) rename();
    });
    document.addEventListener('keydown', (event) => {
      if (getActive() !== 'voice' || layerIsOpen() || event.defaultPrevented) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const grip = event.target.dataset?.grip;
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (grip && step && state.cut) moveGrip(grip, state.cut[grip] + step * 0.1);
      else if (event.key === ' ') {
        if (state.take) pause();
        else play();
      } else if (step && !state.take) seek((sound?.currentTime ?? 0) + step * 5);
      else if (event.key === 'F2') rename();
      else if (event.key === 'Delete' && current() && !state.take) throwAway();
      else return;
      event.preventDefault();
    });
    if (system) addEventListener('focus', () => windows.has('voice') && !state.take && refresh());
  },
};
