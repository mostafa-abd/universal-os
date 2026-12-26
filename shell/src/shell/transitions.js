import { $, $$ } from '../core/dom.js';
import { turnNow } from '../core/language.js';
import { timings } from '../core/motion.js';
import { reducedMotion } from '../core/prefs.js';

/** The raised piece under the selected option. It slides, and swells like a drop on the way. */
export function placeThumbs(root) {
  turnNow();
  for (const group of $$('.segmented, .tool-group', root)) {
    // A hidden window has no sizes. It is done when the window shows again.
    if (!group.offsetWidth) continue;
    const picked = $('[aria-pressed="true"]', group);
    let thumb = $('.thumb', group);
    group.classList.toggle('has-thumb', Boolean(picked));
    if (!picked) {
      thumb?.remove();
      continue;
    }
    const isNew = !thumb;
    if (isNew) {
      thumb = document.createElement('i');
      thumb.className = 'thumb';
      thumb.dataset.extra = 'thumb';
      group.append(thumb);
    }
    const from = { translate: thumb.style.translate, width: thumb.style.width };
    const to = { translate: `${picked.offsetLeft}px`, width: `${picked.offsetWidth}px` };
    if (from.translate === to.translate && from.width === to.width) continue;
    Object.assign(thumb.style, to);
    if (isNew || reducedMotion()) continue;
    thumb.animate([from, to], timings.glide);
    thumb.animate([{ scale: '1' }, { scale: '1.14 1.24', offset: 0.35 }, { scale: '1' }], {
      duration: 420,
      easing: 'ease-in-out',
    });
  }
}

/** A still copy of the old page, for the moment in which it leaves. */
export function keepOldPage(body) {
  if (reducedMotion() || !body.offsetWidth) return null;
  const old = body.cloneNode(true);
  old.querySelectorAll('[id]:not(svg *)').forEach((node) => node.removeAttribute('id'));
  old.removeAttribute('data-scroll');
  old.removeAttribute('data-part');
  old.inert = true;
  old.dataset.extra = 'page';
  old.classList.add('old-page');
  Object.assign(old.style, {
    left: `${body.offsetLeft}px`,
    top: `${body.offsetTop}px`,
    width: `${body.offsetWidth}px`,
    height: `${body.offsetHeight}px`,
  });
  return { old, scrollTop: body.scrollTop };
}

/** `direction` is 1 or -1 when pages lie next to each other, and 0 when they do not. */
export function turnPage(body, { old, scrollTop }, direction) {
  $$('.old-page', body.parentElement).forEach((node) => node.remove());
  body.after(old);
  old.scrollTop = scrollTop;
  body.getAnimations().forEach((animation) => animation.cancel());
  const side = 100 * direction;
  const leave = direction
    ? [{ transform: 'none' }, { transform: `translateX(${-side}%)` }]
    : [{ opacity: 1 }, { opacity: 0 }];
  const enter = direction
    ? [{ transform: `translateX(${side}%)` }, { transform: 'none' }]
    : [
        { opacity: 0, transform: 'translateY(10px) scale(0.992)' },
        { opacity: 1, transform: 'none' },
      ];
  body.animate(enter, direction ? timings.space : timings.glide);
  old
    .animate(leave, direction ? timings.space : { duration: 130, easing: 'ease-out' })
    .finished.catch(() => {})
    .then(() => old.remove());
}

/* ---------- Windows that change their size ---------- */

/** The transform that makes something laid out as `box` look as if it filled `rect`. */
const fit = (box, rect) =>
  `translate(${rect.left + rect.width / 2 - box.left - box.width / 2}px, ${rect.top + rect.height / 2 - box.top - box.height / 2}px) scale(${rect.width / box.width}, ${rect.height / box.height})`;

const layoutOf = (element) => ({
  left: element.offsetLeft,
  top: element.offsetTop,
  width: element.offsetWidth,
  height: element.offsetHeight,
});

const morphs = new Map();
let holds = 0;

/** Shows still glass in the dock while something large moves behind it. Returns the way back. */
export function holdGlass() {
  document.body.classList.toggle('has-morph', ++holds > 0);
  let held = true;
  return () => {
    if (held) document.body.classList.toggle('has-morph', --holds > 0);
    held = false;
  };
}

/**
 * Moves a window to the place that `change` gives it. The window gets its new layout once and
 * is then only scaled, because a new width in every frame would lay out and paint the whole
 * window each time. If there is a `picture` of its old look, that fades out on top.
 * While this runs, `.morphing` keeps the wide shadow out of the way.
 */
export function morph(element, picture, change) {
  const from = element.getBoundingClientRect();
  if (reducedMotion() || !from.width) return change();
  const before = layoutOf(element);
  change();
  const after = layoutOf(element);
  morphs.get(element)?.();
  if (['left', 'top', 'width', 'height'].every((side) => after[side] === from[side])) return;

  const { space } = timings;
  const release = holdGlass();
  const animations = [
    element.animate([{ transform: fit(after, from) }, { transform: 'none' }], space),
  ];
  if (picture) {
    picture.className = 'old-look';
    for (const side in before) picture.style[side] = `${before[side]}px`;
    picture.style.zIndex = element.style.zIndex;
    element.after(picture);
    animations.push(
      picture.animate([{ transform: fit(before, from) }, { transform: fit(before, after) }], space),
      picture.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 170, fill: 'forwards' }),
    );
  }
  const finish = () => {
    morphs.delete(element);
    animations.forEach((animation) => animation.cancel());
    picture?.remove();
    element.classList.remove('morphing');
    release();
  };
  morphs.set(element, finish);
  element.classList.add('morphing');
  setTimeout(() => morphs.get(element) === finish && finish(), space.duration + 20);
}
