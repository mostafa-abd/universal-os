/** A slideshow over the whole screen. */
import { $, esc } from '../core/dom.js';
import { along } from '../core/language.js';
import { prefs, reducedMotion, setPref } from '../core/prefs.js';
import { fileUrl } from '../data/home-files.js';
import { symbol } from '../art/icons.js';

const SECONDS = [2, 4, 7, 12, 20];
let show = null;

export const showIsOpen = () => Boolean(show);

/** Shows the pictures one after the other, beginning with `at`. `done` hears where it ended. */
export function startShow(paths, at = 0, done = () => {}) {
  if (!paths.length || show) return;
  const element = document.createElement('section');
  element.className = 'slideshow';
  element.tabIndex = -1;
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-label', 'Slideshow');
  const button = (id, icon, name) =>
    `<button data-show="${id}" aria-label="${name}" title="${name}">${symbol(icon, 2)}</button>`;
  element.innerHTML = `<nav>${button('back', 'prev', 'Previous')}${button('play', 'pause', 'Pause')}${button('next', 'next', 'Next')}<button data-show="time" title="Seconds for each picture"></button>${button('end', 'close', 'End')}</nav>`;
  document.body.append(element);
  show = { element, paths, at, done, isPaused: false, timer: 0, quiet: 0, lock: null };
  element.addEventListener('click', (event) => {
    const wanted = event.target.closest('[data-show]')?.dataset.show;
    if (wanted) act(wanted);
  });
  element.addEventListener('pointermove', stir);
  addEventListener('keydown', onKey, true);
  // The screen does not go dark in the middle.
  navigator.wakeLock?.request('screen').then(
    (lock) => (show ? (show.lock = lock) : lock.release()),
    () => {},
  );
  element.focus();
  stir();
  step(0);
}

const keys = {
  ...{ Escape: 'end', ' ': 'play', Enter: 'next' },
  ...{ ArrowDown: 'next', ArrowUp: 'back', PageDown: 'next', PageUp: 'back' },
};
function onKey(event) {
  const wanted = keys[event.key] ?? { 1: 'next', '-1': 'back' }[along(event.key)];
  if (!wanted || event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  event.stopPropagation();
  act(wanted);
}

function act(wanted) {
  if (wanted === 'end') return end();
  if (wanted === 'time') {
    setPref('slideSeconds', SECONDS[(SECONDS.indexOf(prefs.slideSeconds) + 1) % SECONDS.length]);
    return step(0);
  }
  if (wanted === 'play') {
    show.isPaused = !show.isPaused;
    show.element.classList.toggle('paused', show.isPaused);
    stir();
    return wait();
  }
  step(wanted === 'next' ? 1 : -1);
}

/** The buttons and the pointer go away when nothing moves. */
function stir() {
  const { element } = show;
  element.classList.remove('quiet');
  const play = $('[data-show=play]', element);
  play.innerHTML = symbol(show.isPaused ? 'play' : 'pause', 2);
  play.title = show.isPaused ? 'Play' : 'Pause';
  play.setAttribute('aria-label', play.title);
  $('[data-show=time]', element).textContent = `${prefs.slideSeconds} s`;
  clearTimeout(show.quiet);
  show.quiet = setTimeout(() => element.classList.add('quiet'), 2500);
}

function wait() {
  clearTimeout(show.timer);
  if (!show.isPaused && show.paths.length > 1)
    show.timer = setTimeout(() => step(1), prefs.slideSeconds * 1000);
}

async function step(way) {
  const mine = show;
  const { element, paths } = mine;
  mine.at = (mine.at + way + paths.length) % paths.length;
  stir();
  const path = paths[mine.at];
  const image = new Image();
  image.src = fileUrl(path);
  image.alt = esc(path.slice(path.lastIndexOf('/') + 1));
  // The next picture comes when it is ready, so there is no flash between them.
  const isGood = await image.decode().then(
    () => true,
    () => false,
  );
  if (show !== mine || paths[mine.at] !== path) return;
  if (!isGood && paths.length > 1 && way) return step(way);
  const old = $('img:last-of-type', element);
  element.append(image);
  const time = reducedMotion() ? 0 : 900;
  image.animate([{ opacity: 0 }, { opacity: 1 }], time).finished.then(
    () => [...element.querySelectorAll('img')].slice(0, -1).forEach((one) => one.remove()),
    () => {},
  );
  old?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: time, fill: 'forwards' });
  if (time)
    image.animate([{ scale: 1 }, { scale: 1.05 }], {
      duration: prefs.slideSeconds * 1000 + time,
      fill: 'forwards',
    });
  wait();
}

function end() {
  const { element, done, paths, at, timer, quiet, lock } = show;
  clearTimeout(timer);
  clearTimeout(quiet);
  lock?.release();
  removeEventListener('keydown', onKey, true);
  element.remove();
  show = null;
  done(paths[at]);
}
