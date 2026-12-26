/**
 * The screen saver. The bridge says when nobody has used the computer for long enough, and when
 * somebody does again. Everything it shows is light: a page that rests, one slow movement that the
 * compositor of the browser does alone, or a tiny picture that is drawn a few times in a second.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $ } from '../core/dom.js';
import { isFresh } from '../core/fresh.js';
import { prefs, reducedMotion } from '../core/prefs.js';
import { call, installed, onSystem, system } from '../core/system.js';
import { fileUrl, findHome } from '../data/home-files.js';
import { wallpaperThumb } from './appearance.js';
import { closeForWindow, closePopovers } from './overlays.js';

export const savers = {
  clock: { name: 'Clock' },
  wallpaper: { name: 'Wallpaper' },
  lights: { name: 'Lights' },
  photos: { name: 'Photos' },
  black: { name: 'Black' },
};

const PHOTO_TIME = 9000;
const FRAME = 80;
let screen = null;
let timers = [];
let begun = 0;

function drawTime() {
  const now = new Date();
  $('time', screen).textContent = now
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .replace(/ [AP]M/, '');
  $('p', screen).textContent = now.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

/** Another place every minute, so that no point of the screen shows the same for hours. */
function moveClock() {
  const clock = $('.clock', screen);
  const at = () => 20 + Math.random() * 60;
  clock.style.left = `${at()}%`;
  clock.style.top = `${at()}%`;
}

/** Soft lights that wander. The canvas is tiny and the browser makes it large. */
function startLights() {
  const canvas = $('canvas', screen);
  [canvas.width, canvas.height] = [64, 36];
  const context = canvas.getContext('2d', { alpha: false });
  const colors = ['#2b5cff', '#8a3ffc', '#00a3a3', '#ff5f8f', '#ff9d3f'];
  const draw = () => {
    const time = (Date.now() - begun) / 1000;
    context.globalCompositeOperation = 'source-over';
    context.fillStyle = '#04050c';
    context.fillRect(0, 0, 64, 36);
    context.globalCompositeOperation = 'lighter';
    colors.forEach((color, i) => {
      const x = 32 + 26 * Math.sin(time * (0.05 + i * 0.011) + i * 1.7);
      const y = 18 + 14 * Math.cos(time * (0.041 + i * 0.013) + i * 2.3);
      const light = context.createRadialGradient(x, y, 0, x, y, 20);
      light.addColorStop(0, `${color}99`);
      light.addColorStop(1, `${color}00`);
      context.fillStyle = light;
      context.fillRect(0, 0, 64, 36);
    });
  };
  draw();
  if (!reducedMotion()) timers.push(setInterval(draw, FRAME));
}

/** Pictures of the user, one after the other. Without any it is the wallpaper. */
async function startPhotos() {
  const here = screen;
  const found = system
    ? await Promise.all([call('files.collect', 'Pictures', 'picture'), findHome()]).then(
        ([list]) => list.map(({ path }) => path),
        () => [],
      )
    : [];
  if (screen !== here) return;
  if (!found.length) return showWallpaper();
  const show = async () => {
    const image = new Image();
    image.src = fileUrl(found[Math.floor(Math.random() * found.length)]);
    const isGood = await image.decode().then(
      () => true,
      () => false,
    );
    if (screen !== here || !isGood) return;
    const [old] = $('.pictures', here).children;
    $('.pictures', here).append(image);
    if (old) setTimeout(() => old.remove(), 1600);
  };
  show();
  timers.push(setInterval(show, PHOTO_TIME));
}

function showWallpaper() {
  const copy = document.createElement('canvas');
  const from = $('#wallpaper');
  [copy.width, copy.height] = [from.width, from.height];
  copy.getContext('2d', { alpha: false }).drawImage(from, 0, 0);
  copy.className = 'drifts';
  $('.pictures', screen).append(copy);
}

const starts = {
  clock: () => {},
  black: () => {},
  wallpaper: showWallpaper,
  lights: startLights,
  photos: startPhotos,
};

export function startSaver(kind = prefs.saver) {
  if (screen || document.body.classList.contains('locked') || !$('#power').hidden) return;
  closePopovers();
  closeForWindow();
  begun = Date.now();
  const known = savers[kind] ? kind : 'clock';
  const hasClock = known === 'clock' || (prefs.saverClock && known !== 'black');
  screen = document.createElement('section');
  screen.id = 'saver';
  screen.dataset.kind = known;
  screen.setAttribute('aria-label', 'Screen saver');
  screen.innerHTML = `${known === 'lights' ? '<canvas></canvas>' : ''}<div class="pictures"></div>${hasClock ? '<div class="clock"><time></time><p></p></div>' : ''}`;
  document.body.append(screen);
  document.body.classList.add('saving');
  starts[known]();
  if (!hasClock) return;
  drawTime();
  timers.push(setInterval(drawTime, 5000));
  if (known !== 'clock') return;
  moveClock();
  timers.push(setInterval(moveClock, 60_000));
}

export function stopSaver() {
  if (!screen) return;
  timers.forEach(clearInterval);
  timers = [];
  screen.remove();
  screen = null;
  document.body.classList.remove('saving');
  if (prefs.saverLocks && installed && !isFresh(begun, 5000)) runAction('lock');
}

/** The first look at a small copy, for System Settings. */
export const saverArt = (kind) => {
  const back = {
    clock: '#000',
    black: '#000',
    wallpaper: wallpaperThumb(),
    lights:
      'radial-gradient(circle at 25% 35%, #2b5cffcc, transparent 55%), radial-gradient(circle at 75% 60%, #8a3ffccc, transparent 55%), radial-gradient(circle at 55% 95%, #ff5f8faa, transparent 50%), #04050c',
    photos: 'linear-gradient(135deg, #ffd9a8, #f58fa8 45%, #6b4fd0)',
  }[kind];
  return `<span class="saver-art" style='background:${back};background-size:cover'>${kind === 'clock' ? '9:41' : ''}</span>`;
};

export function initSaver() {
  registerActions({
    // A moment, or the press that starts it would end it.
    'saver:start': (kind) => setTimeout(startSaver, 250, kind || undefined),
  });
  onSystem('saver', (on) => (on ? startSaver() : stopSaver()));
  let place = null;
  const end = (event) => {
    if (!screen) return (place = null);
    if (event.type === 'pointermove') {
      place ??= [event.clientX, event.clientY];
      if (Math.hypot(event.clientX - place[0], event.clientY - place[1]) < 8) return;
    }
    place = null;
    event.preventDefault();
    event.stopPropagation();
    stopSaver();
  };
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel'])
    addEventListener(type, end, { capture: true, passive: false });
}
