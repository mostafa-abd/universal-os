/**
 * Cards above everything: messages, the small picture after a screenshot and the tools for it.
 * On Universal OS a program of the system shows them, because windows of real apps are above the
 * page. In a browser, or when that program cannot run, the page shows the same drawing itself.
 *
 * Places: "center" and "right" at the top, "corner" at the bottom right, "bottom".
 */
import { $, esc } from '../core/dom.js';
import { timings } from '../core/motion.js';
import { reducedMotion } from '../core/prefs.js';
import { call, onSystem, system } from '../core/system.js';
import { dotsOf } from './paper.js';

/** Below the menu bar. */
const TOP = 34;
const GAP = 8;
const MOST = 3;
/** So far the shadow of a card reaches. */
const SHADOW = 40;

/** What is shown now: { place, hear, element } by number. */
const shown = new Map();
const listeners = new Map();
let last = 0;
/** What was on the screen before a card covered it: { path, area } by the name of the file. */
const behind = new Map();
/** A message has gone by then. What was behind it for longer looks different by now. */
const TOO_OLD = 10_000;
/** Says which apps are in front now, or null while something else is there. See real-windows.js. */
let seeApps = () => null;
export const setAppsInFront = (see) => (seeApps = see);
/** Those that were in front when the first card at a side was asked for. */
const askedOver = new Map();

/** One request after the other, or a card could be taken away before it is there. */
let queue = Promise.resolve();
const ask = (...request) => {
  const answer = queue.then(() => call(...request));
  queue = answer.catch(() => {});
  return answer;
};

export const newCard = () => (last += 1);
/** A card that the system draws by itself, such as the small picture after a screenshot. */
export function expectCard(id, place, hear) {
  beforeCard(place);
  shown.set(id, { place, hear });
}
/** Hears news that belong to no card: "area", "key", "chosen" and "given-up". */
export const onCardNews = (event, listener) => listeners.set(event, listener);

/** Cards at the top share one picture of what is behind them. Those at the bottom have none. */
const SIDES = { center: 'top', right: 'top', corner: 'corner' };
const sideOf = ({ place }) => SIDES[place] ?? null;
const isAt = (side) => [...shown.values()].some((card) => sideOf(card) === side);
const pathAt = (side) => [...behind.keys()].find((path) => path.includes(`-${side}.`));

/** Whether a picture of the screen would have cards in it. */
export const cardsAreSeen = () => ['top', 'corner'].some(isAt);

/** The first card at a place gets a new picture. Until it is there, the last one is too old. */
function beforeCard(place) {
  const side = sideOf({ place });
  if (!side || isAt(side)) return;
  behind.delete(pathAt(side));
  askedOver.set(side, seeApps());
}

/** Something else can have come to the front before the copy was made. Then nobody knows what it shows. */
function keepBehind(news) {
  const side = Object.values(SIDES).find((side) => news.path.includes(`-${side}.`));
  const apps = askedOver.get(side) ?? null;
  behind.set(news.path, {
    ...{ path: news.path, area: news.area },
    ...{ apps: apps === seeApps() ? apps : null, time: performance.now() },
  });
}

/**
 * Pictures of what is behind the cards that are at the top or in the corner now: { path, area },
 * and `height`, below which there is no card. Only those that show the same apps, and are new.
 */
export const behindCards = (apps) =>
  ['top', 'corner'].filter(isAt).flatMap((side) => {
    const { time, apps: before, ...picture } = behind.get(pathAt(side)) ?? {};
    if (!before || before !== apps || performance.now() - time > TOO_OLD) return [];
    const cards = [...shown.values()].filter((card) => sideOf(card) === side);
    const heights = cards.map(({ height = Infinity }) => height + GAP);
    const height = side === 'top' ? heights.reduce((sum, next) => sum + next, TOP + SHADOW) : null;
    return [{ ...picture, height: Math.min(height ?? Infinity, picture.area[3]) }];
  });

/**
 * Shows a drawing of notice-paper.js or capture-paper.js. A card with the same number takes the
 * place of the one before. `hear` gets { event: 'click', name } and { event: 'gone', why }.
 */
export async function showCard(
  id,
  place,
  drawing,
  { hear = () => {}, label = '', ...options } = {},
) {
  const before = shown.get(id);
  const { canvas, width, height, radius, tint, cover, dark, hot } = drawing;
  beforeCard(place);
  const known = { place, hear, height, element: before?.element };
  shown.set(id, known);
  const card = { id, place, width, height, radius, tint, cover, dark, hot, top: TOP, ...options };
  if (!before?.element) {
    const picture = { wide: canvas.width, high: canvas.height, data: dotsOf(canvas) };
    const sent = system && ask('cards.show', { ...card, ...picture, calm: reducedMotion() });
    if (
      await sent?.then(
        () => (known.isSent = true),
        () => false,
      )
    )
      return;
  }
  // It can have been taken away meanwhile.
  if (shown.get(id)?.hear === hear) showHere(card, canvas, label, drawing.names);
}

export function hideCard(id) {
  const card = shown.get(id);
  if (!card) return;
  shown.delete(id);
  if (card.element) leave(card.element);
  else ask('cards.hide', id).catch(() => {});
}

export const hideCards = (place) =>
  [...shown].filter(([, card]) => card.place === place).forEach(([id]) => hideCard(id));

function hear(news) {
  const { event, id } = news;
  if (event === 'behind') return keepBehind(news);
  // That program has ended by itself. Its cards are gone, and the next one starts it again.
  if (event === 'ended') return [...shown].forEach(([id]) => gone(id, 'time'));
  // Nothing is above the windows any more, also if a card has never told that it is gone.
  if (event === 'empty') {
    behind.clear();
    return [...shown].forEach(([id, { isSent }]) => isSent && gone(id, 'time'));
  }
  if (event === 'gone') return gone(id, news.why);
  if (id && shown.has(id)) return shown.get(id).hear(news);
  listeners.get(event)?.(news);
}

function gone(id, why) {
  const card = shown.get(id);
  if (!card || card.element) return;
  shown.delete(id);
  card.hear({ event: 'gone', why });
}

/* ---------- In the page ---------- */

const holder = (place) => {
  const name = place === 'center' || place === 'right' ? 'banners' : `cards-${place}`;
  const found = document.getElementById(name);
  if (found) return found;
  const element = Object.assign(document.createElement('div'), { id: name });
  document.body.append(element);
  return element;
};

const canMove = () => !reducedMotion();
const percent = (part) => `${(part * 100).toFixed(1)}%`;

function showHere(card, canvas, label, names = {}) {
  const { id, place, width, height, radius, tint, cover, dark, hot, at, room, seconds, close } =
    card;
  const known = shown.get(id);
  const isNew = !known.element;
  const element = known.element ?? document.createElement('article');
  known.element = element;
  element.className = `card glass thick ${place}`;
  element.classList.toggle('dark', dark);
  element.dataset.card = id;
  Object.assign(element.style, {
    width: `${width}px`,
    height: `${height}px`,
    borderRadius: `${radius}px`,
    background: `rgb(${tint.join(' ')} / ${percent(cover)})`,
  });
  element.style.setProperty('--card', `rgb(${tint.join(' ')})`);
  if (at) {
    element.style.left = `calc(50% - ${room[0] / 2 - at[0]}px)`;
    element.style.bottom = `${room[1] - at[1] - height}px`;
  }
  element.innerHTML =
    hot
      .map(
        ([x, y, wide, high, round, name]) =>
          `<button data-hot="${esc(name)}" aria-label="${esc(names[name] ?? name)}" style="left:${x}px;top:${y}px;width:${wide}px;height:${high}px;border-radius:${round}px"></button>`,
      )
      .join('') +
    (close ? '<button class="card-close" data-hot=":close" aria-label="Close"></button>' : '');
  element.prepend(canvas);
  if (label) {
    element.setAttribute('role', 'status');
    element.setAttribute('aria-label', label);
  }
  clearTimeout(known.timer);
  const wait = () => {
    clearTimeout(known.timer);
    if (seconds) known.timer = setTimeout(() => end(id, 'time'), seconds * 1000);
  };
  wait();
  if (!isNew) return;
  element.onpointerenter = () => clearTimeout(known.timer);
  element.onpointerleave = wait;
  element.onclick = ({ target }) => {
    const name = target.closest('[data-hot]')?.dataset.hot ?? 'default';
    if (name === ':close') end(id, 'closed');
    else shown.get(id)?.hear({ event: 'click', id, name });
  };
  listenForSwipe(element, id);
  if (place === 'corner') hideOthers(id);
  holder(place).prepend(element);
  stack(place);
  if (canMove()) arrive(element, place);
}

const hideOthers = (id) =>
  [...shown]
    .filter(([other, card]) => other !== id && card.place === 'corner' && card.element)
    .forEach(([other]) => end(other, 'new'));

function end(id, why) {
  const card = shown.get(id);
  if (!card?.element) return;
  shown.delete(id);
  leave(card.element);
  card.hear({ event: 'gone', why });
}

/** Cards at the top lie below each other. */
function stack(place) {
  if (place !== 'center' && place !== 'right') return;
  const cards = [...$('#banners').children].filter((card) => !card.dataset.leaving);
  let y = TOP;
  cards.forEach((card, at) => {
    card.style.top = `${y}px`;
    y += card.offsetHeight + GAP;
    if (at >= MOST) end(Number(card.dataset.card), 'time');
  });
}

/** A message grows out of the menu bar. The others come from the side they are at. */
function arrive(element, place) {
  if (place === 'center') {
    const { offsetWidth, offsetHeight } = element;
    const side = (offsetWidth - 112) / 2;
    const small = `inset(-30px ${side}px ${offsetHeight + 10}px round 10px)`;
    element.animate(
      [
        { clipPath: small, transform: 'translateY(-24px) scale(.86)' },
        { clipPath: 'inset(-40px round 26px)', transform: 'none' },
      ],
      timings.bouncy,
    );
    element.firstChild.animate([{ opacity: 0 }, { opacity: 0, offset: 0.25 }, { opacity: 1 }], 360);
    return;
  }
  const from = place === 'bottom' ? 'translateY(14px)' : 'translateX(calc(100% + 30px))';
  element.animate([{ transform: from, opacity: place === 'bottom' ? 0 : 1 }, {}], timings.glide);
}

function leave(element) {
  element.dataset.leaving = 'yes';
  const done = () => element.remove();
  if (element.parentElement?.id === 'banners') stack('center');
  if (!canMove()) return done();
  const to = element.classList.contains('center')
    ? 'translateY(-40px) scale(.8)'
    : element.classList.contains('bottom')
      ? 'translateY(14px)'
      : 'translateX(calc(100% + 30px))';
  element
    .animate([{ opacity: 1 }, { opacity: 0, transform: to }], { duration: 220, easing: 'ease-in' })
    .finished.then(done, done);
}

/** Pushed away with the pointer. The program of the system does the same. */
function listenForSwipe(element, id) {
  let start = null;
  element.addEventListener('pointerdown', (event) => (start = event));
  element.addEventListener('pointermove', (event) => {
    if (!start || element.classList.contains('bottom')) return;
    const [x, y] = [event.clientX - start.clientX, Math.min(0, event.clientY - start.clientY)];
    if (Math.hypot(x, y) < 6) return;
    if (!element.hasPointerCapture(event.pointerId)) element.setPointerCapture(event.pointerId);
    element.style.translate = `${x}px ${y}px`;
    element.dataset.moved = 'yes';
    if (Math.abs(x) > 90 || y < -34) {
      start = null;
      end(id, 'closed');
    }
  });
  const drop = () => {
    start = null;
    element.style.translate = '';
  };
  element.addEventListener('pointerup', drop);
  element.addEventListener('pointercancel', drop);
  // What was pushed was not clicked.
  element.addEventListener(
    'click',
    (event) => {
      if (element.dataset.moved) event.stopImmediatePropagation();
      delete element.dataset.moved;
    },
    true,
  );
}

export const initCards = () => onSystem('card', hear);
