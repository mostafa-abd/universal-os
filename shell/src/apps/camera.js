/** Camera: photos and films with the camera of the computer. It is on only while the window is seen. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, reducedMotion, setPref } from '../core/prefs.js';
import { call, onSystem, screenIsLocked, system } from '../core/system.js';
import { placeName, placeOfKind } from '../data/places.js';
import {
  clockOf,
  closeStream,
  openStream,
  record,
  rescue,
  sampleAt,
  savePhoto,
  takesOf,
  urlOf,
} from '../data/takes.js';
import { symbol } from '../art/icons.js';
import { click, tick } from '../shell/chimes.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { layerIsOpen } from '../shell/overlays.js';
import { getActive, guardClose, openWindow, renderWindow, windows } from '../shell/windows.js';
import { toolGroup } from './ui.js';

/** Looks for photos: name and what the browser does to the picture. */
export const looks = {
  none: ['Normal', 'none'],
  vivid: ['Vivid', 'saturate(1.6) contrast(1.06)'],
  warm: ['Warm', 'sepia(.28) saturate(1.35) hue-rotate(-8deg)'],
  cool: ['Cool', 'saturate(1.05) hue-rotate(14deg) brightness(1.04)'],
  faded: ['Faded', 'contrast(.82) brightness(1.1) saturate(.72)'],
  sepia: ['Sepia', 'sepia(.88)'],
  mono: ['Gray', 'grayscale(1)'],
  noir: ['Noir', 'grayscale(1) contrast(1.55) brightness(.94)'],
};
const TIMERS = [0, 3, 10];

const state = {
  mode: 'photo',
  look: 'none',
  /** Whether the row with the looks is open. */
  choosing: false,
  stream: null,
  /** Why there is no picture: { title, text }. */
  why: null,
  cameras: [],
  take: null,
  saving: false,
  count: 0,
  last: null,
};
let opening = null;
let watch = 0;
let counting = null;

const draw = () => windows.has('camera') && renderWindow('camera');
const isSeen = () => {
  const win = windows.get('camera');
  return Boolean(win) && !win.minimized && !win.away && !screenIsLocked();
};

/* ---------- The camera itself ---------- */

async function open() {
  if (state.stream || state.why || opening || !isSeen()) return;
  opening = openStream('camera', { camera: true, device: prefs.cameraDevice });
  try {
    state.stream = await opening;
    state.why = null;
    state.stream.getVideoTracks()[0].addEventListener('ended', lost);
    state.cameras = (await navigator.mediaDevices.enumerateDevices()).filter(
      ({ kind }) => kind === 'videoinput',
    );
  } catch ({ why, message }) {
    state.why = why ?? { title: 'The camera cannot be used', text: message };
  }
  opening = null;
  attend();
  if (!isSeen()) rest();
  draw();
}

/** Off, for as long as nobody looks. A film that is being made goes on. */
function rest() {
  if (!state.stream || state.take) return;
  stopCount();
  closeStream('camera', state.stream);
  state.stream = null;
}

/** The window can be hidden in many ways, so it is looked at each second while it is there. */
function look() {
  if (!windows.has('camera')) {
    clearInterval(watch);
    navigator.mediaDevices?.removeEventListener('devicechange', plugged);
    return rest();
  }
  if (!isSeen()) rest();
  else if (!state.stream && !state.why) open();
}

/** The camera was unplugged. */
async function lost() {
  await endFilm();
  rest();
  open();
}

const plugged = () => {
  if (!windows.has('camera') || !state.why) return;
  state.why = null;
  open();
};

/**
 * Looks after the window for as long as it is there, and not longer: whoever waits for new devices
 * makes the browser keep its whole part for sound in memory.
 */
function attend() {
  clearInterval(watch);
  watch = setInterval(look, 1000);
  navigator.mediaDevices?.addEventListener('devicechange', plugged);
}

/* ---------- Photos ---------- */

function stopCount() {
  clearInterval(counting);
  counting = null;
  state.count = 0;
}

function flash() {
  if (reducedMotion()) return;
  $('.camera .lens-flash')?.animate([{ opacity: 0.9 }, { opacity: 0 }], {
    duration: 420,
    easing: 'ease-out',
  });
}

async function shoot() {
  const video = $('#lens-view');
  if (!state.stream || !video?.videoWidth) return;
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [video.videoWidth, video.videoHeight];
  const paper = canvas.getContext('2d');
  paper.filter = looks[state.look][1];
  if (prefs.cameraFlip) {
    paper.translate(canvas.width, 0);
    paper.scale(-1, 1);
  }
  paper.drawImage(video, 0, 0);
  if (prefs.captureClick) click();
  flash();
  try {
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
    const path = await savePhoto(blob);
    state.last = { path, kind: 'photos' };
  } catch ({ message }) {
    notify('camera', 'The photo was not saved', message);
  }
  draw();
}

/** Counts down when the timer is on. Pressing again stops the counting. */
function photo() {
  if (counting) {
    stopCount();
    return draw();
  }
  if (!state.stream) return;
  if (!prefs.cameraTimer) return shoot();
  state.count = prefs.cameraTimer;
  if (prefs.captureClick) tick();
  counting = setInterval(() => {
    state.count--;
    if (state.count > 0) {
      if (prefs.captureClick) tick();
      return draw();
    }
    stopCount();
    shoot();
  }, 1000);
  draw();
}

/* ---------- Films ---------- */

async function startFilm() {
  if (!state.stream || state.take || state.saving) return;
  state.saving = true;
  let sound = null;
  try {
    sound = await openStream('camera-sound', { microphone: true });
  } catch {
    // A film without sound is better than none. The window says so.
  }
  try {
    const tracks = [...state.stream.getVideoTracks(), ...(sound?.getAudioTracks() ?? [])];
    const take = await record('films', new MediaStream(tracks));
    state.take = { ...take, sound };
    take.stopped.then(endFilm);
    showTime();
  } catch ({ message }) {
    closeStream('camera-sound', sound);
    notify('camera', 'The film did not start', message);
  }
  state.saving = false;
  draw();
}

function showTime() {
  const { take } = state;
  if (!take) return;
  const label = $('.lens-time span');
  if (label) label.textContent = clockOf(take.seconds());
  setTimeout(showTime, 500);
}

async function endFilm() {
  const { take } = state;
  if (!take) return;
  Object.assign(state, { take: null, saving: true });
  draw();
  try {
    const { path, problem } = await take.end();
    state.last = { path, kind: 'films' };
    const text = problem ? `${problem.message}. The part filmed until then is saved.` : '';
    if (problem || !windows.has('camera'))
      tellSaved(problem ? 'The film ended' : 'Film saved', text);
  } catch ({ message }) {
    notify('camera', 'The film was not saved', message);
  }
  closeStream('camera-sound', take.sound);
  state.saving = false;
  draw();
  if (!isSeen()) rest();
}

function tellSaved(title, text) {
  const { path } = state.last;
  notify('camera', title, text || placeName(path), {
    actions: [['show', 'Show in Files']],
    act: () => runAction('files:show-path', path),
  });
}

/* ---------- The window ---------- */

const lensNote = ({ title, text }) =>
  `<div class="lens-note">${symbol('camera', 1.4)}<h2>${esc(title)}</h2><p>${esc(text)}</p><button class="text-button" ${on('camera:again')}>Try Again</button></div>`;

function lastButton() {
  const { last } = state;
  if (!last) return '<span class="lens-last"></span>';
  const url = esc(urlOf(last.path));
  const picture =
    last.kind === 'photos'
      ? `<img src="${url}" alt="">`
      : `<video src="${url}#t=0.1" muted preload="metadata"></video><i>${symbol('play')}</i>`;
  return `<button class="lens-last" ${on('camera:last')} aria-label="Open the latest one" title="Open the latest one">${picture}</button>`;
}

const lookRow = () =>
  `<div class="lens-looks" data-scroll="looks">${Object.entries(looks)
    .map(
      ([id, [name, filter]]) =>
        `<button ${on('camera:look', id)} aria-pressed="${id === state.look}"><video data-lens autoplay muted playsinline style="filter:${filter}"></video><span>${name}</span></button>`,
    )
    .join('')}</div>`;

const cameraList = () =>
  state.cameras.length > 1
    ? `<label class="select"><select data-camera aria-label="Camera" ${state.take ? 'disabled' : ''}>${state.cameras.map(({ deviceId, label }, at) => `<option value="${esc(deviceId)}" ${deviceId === currentCamera() ? 'selected' : ''}>${esc(label || `Camera ${at + 1}`)}</option>`).join('')}</select>${symbol('select', 2.2)}</label>`
    : '';
const currentCamera = () => state.stream?.getVideoTracks()[0]?.getSettings().deviceId;

function render() {
  const { mode, take, saving, why, count, look: chosen, choosing } = state;
  const isFilm = mode === 'film';
  const label = isFilm
    ? take
      ? 'Stop'
      : 'Start filming'
    : counting
      ? 'Stop the timer'
      : 'Take photo';
  const modes = [
    ['photo', 'Photo', 'camera'],
    ['film', 'Film', 'videoCamera'],
  ].map(
    ([id, name, icon]) =>
      `<button ${on('camera:mode', id)} aria-pressed="${id === mode}" ${take || saving ? 'disabled' : ''}>${symbol(icon, 1.9)}<span>${name}</span></button>`,
  );
  const timer = prefs.cameraTimer ? `${prefs.cameraTimer} s` : '';
  const filter = isFilm ? 'none' : looks[chosen][1];
  const body = why
    ? lensNote(why)
    : `<div class="cam-view ${prefs.cameraMirror ? 'mirror' : ''}"><video id="lens-view" data-lens autoplay muted playsinline style="filter:${filter}"></video><div class="lens-flash"></div><div class="lens-count">${count ? `<strong data-key="${count}">${count}</strong>` : ''}</div>${take && !take.sound ? '<p class="lens-hint">No microphone was found. This film has no sound.</p>' : ''}</div>`;
  return {
    className: 'camera',
    title: 'Camera',
    heading: `<div class="title"><b>Camera</b></div>${take ? `<div class="lens-time"><i></i><span>${clockOf(take.seconds())}</span></div>` : saving ? '<div class="lens-time quiet">Saving…</div>' : ''}`,
    tools: cameraList(),
    body: body + (choosing && !isFilm && !why ? lookRow() : ''),
    footer: `<div class="lens-tools"><div class="lens-modes" role="group" aria-label="Capture type">${modes.join('')}</div><button class="lens-shutter ${isFilm ? 'film' : ''} ${take ? 'on' : ''}" ${on('camera:shoot')} aria-label="${label}" title="${label}" ${!state.stream || saving ? 'disabled' : ''}><i></i></button><div class="lens-side">${isFilm ? '' : `<button class="lens-timer" ${on('camera:timer')} aria-label="Timer: ${timer || 'off'}" title="Timer: ${timer || 'off'}" aria-pressed="${Boolean(timer)}">${symbol('clock', 1.9)}${timer ? `<span>${timer}</span>` : ''}</button>`}${toolGroup(
      [
        ...(isFilm
          ? []
          : [
              {
                action: 'camera:looks',
                label: 'Effects',
                icon: 'contrast',
                pressed: choosing || chosen !== 'none',
              },
            ]),
        { action: 'camera:mirror', label: 'Mirror', icon: 'swap', pressed: prefs.cameraMirror },
      ],
    )}${lastButton()}</div></div>`,
    ready(element) {
      for (const video of element.querySelectorAll('[data-lens]'))
        if (video.srcObject !== state.stream) video.srcObject = state.stream;
      open();
    },
  };
}

const showFolder = (kind) =>
  item(
    `Show ${kind === 'photos' ? 'Photos' : 'Films'} in Files`,
    'files:open-path',
    placeOfKind(kind),
  );

const shootName = () => {
  if (state.mode === 'photo') return 'Take Photo';
  return state.take ? 'Stop Filming' : 'Start Filming';
};

const menus = () => ({
  File:
    item(shootName(), 'camera:shoot', '', { keys: 'Space', disabled: !state.stream }) +
    line +
    showFolder('photos') +
    showFolder('films') +
    item('Change the Folders…', 'settings:open', 'places'),
  View:
    item('Photo', 'camera:mode', 'photo', { keys: '⌘1', checked: state.mode === 'photo' }) +
    item('Film', 'camera:mode', 'film', { keys: '⌘2', checked: state.mode === 'film' }) +
    line +
    item('Show Me as in a Mirror', 'camera:mirror', '', { checked: prefs.cameraMirror }) +
    item('Save Photos as in a Mirror', 'camera:flip', '', { checked: prefs.cameraFlip }) +
    submenu(
      'Timer',
      TIMERS.map((time) =>
        item(time ? `${time} Seconds` : 'Off', 'camera:timer', String(time), {
          checked: prefs.cameraTimer === time,
        }),
      ).join(''),
    ) +
    submenu(
      'Effects',
      Object.entries(looks)
        .map(([id, [name]]) => item(name, 'camera:look', id, { checked: id === state.look }))
        .join(''),
    ),
});

async function openLast() {
  const { path, kind } = state.last;
  if (sampleAt(path)) return window.open(urlOf(path), '_blank', 'noopener');
  if (kind === 'photos') return runAction('photos:open', path);
  call('files.open', path).catch(({ message }) => notify('camera', 'It cannot be opened', message));
}

async function findLast() {
  const some = (kind) => takesOf(kind).catch(() => []);
  const [photos, films, saved] = await Promise.all([some('photos'), some('films'), rescue()]);
  const newest = [
    ...photos.slice(0, 1).map((take) => ({ ...take, kind: 'photos' })),
    ...films.slice(0, 1).map((take) => ({ ...take, kind: 'films' })),
  ].sort((a, b) => b.created - a.created)[0];
  if (!state.last && newest) state.last = { path: newest.path, kind: newest.kind };
  if (saved.length) tellRescued(saved);
  draw();
}

export function tellRescued(paths) {
  notify(
    'camera',
    'A recording was saved',
    `The recording was interrupted: ${placeName(paths[0])}`,
    {
      actions: [['show', 'Show in Files']],
      act: () => runAction('files:show-path', paths[0]),
    },
  );
}

let isNew = true;

export const camera = {
  render() {
    if (isNew) {
      isNew = false;
      findLast();
    }
    return render();
  },
  menus,
  init() {
    registerActions({
      'camera:open': () => openWindow('camera'),
      'camera:shoot': () => {
        if (state.mode === 'photo') photo();
        else if (state.take) endFilm();
        else startFilm();
      },
      'camera:mode': (mode) => {
        if (state.take || state.saving) return;
        stopCount();
        Object.assign(state, { mode, choosing: false });
        draw();
      },
      'camera:timer': (time) => {
        const next = TIMERS[(TIMERS.indexOf(prefs.cameraTimer) + 1) % TIMERS.length];
        setPref('cameraTimer', time === '' ? next : Number(time));
        draw();
      },
      'camera:mirror': () => {
        setPref('cameraMirror', !prefs.cameraMirror);
        draw();
      },
      'camera:flip': () => setPref('cameraFlip', !prefs.cameraFlip),
      'camera:looks': () => {
        state.choosing = !state.choosing;
        draw();
      },
      'camera:look': (id) => {
        state.look = id;
        draw();
      },
      'camera:again': () => {
        state.why = null;
        draw();
      },
      'camera:last': openLast,
    });
    // Closing the window ends a film and keeps it.
    guardClose('camera', () => {
      stopCount();
      if (state.take) endFilm();
      else rest();
      Object.assign(state, { why: null, choosing: false });
      isNew = true;
      return false;
    });
    addContextMenu('.lens-last[data-action]', () =>
      state.last && !sampleAt(state.last.path)
        ? item('Open', 'camera:last') + item('Show in Files', 'files:show-path', state.last.path)
        : '',
    );
    document.addEventListener('change', ({ target }) => {
      if (!('camera' in target.dataset)) return;
      setPref('cameraDevice', target.value);
      rest();
      open();
    });
    document.addEventListener('keydown', (event) => {
      if (getActive() !== 'camera' || layerIsOpen() || event.defaultPrevented) return;
      if (event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
      if (event.target.closest('select')) return;
      if (event.key === ' ') runAction('camera:shoot');
      else if (event.key === 'Escape' && counting) photo();
      else return;
      event.preventDefault();
    });
    if (system)
      onSystem('locked', (locked) => {
        if (!windows.has('camera')) return;
        if (locked) endFilm().then(rest);
        else open();
      });
  },
};
