/**
 * Turns the style sheets around for languages that are written from right to left. The styles say
 * "left" and "right" as usual, and nobody has to think of it: what stands on one side goes to the
 * other one. Doing it twice brings back the beginning.
 */

/** What scripts put at a place on the screen, and what looks the same in every language. */
export const STAYS =
  /#(file-ghost|dock|tooltip|widgets|widget-gallery|desktop-icons|overview|stage|genie|stack|switcher|selection|tile-preview|banners|cards|quick-look|power|spaces-bar|scene|saver|screen-tool|apps-behind|apps-low|apps-low-behind)|\.(card|space|thumb|window-copy|shot|edge|clock-widget|cinema|capture|laptop|theme-art|tiles|wordmark|keys-picture|test-screen|draw-stage|draw-ring|draw-pad|draw-hue|edit-frame|map-tiles|map-pin|voice-wave|voice-grip|sticky > i)(?![\w])/;

const SIDES = [
  ['left', 'right'],
  ['margin-left', 'margin-right'],
  ['padding-left', 'padding-right'],
  // With a variable in it, a line is only whole. Otherwise it has three values of its own.
  ['border-left', 'border-right'],
  ...['width', 'style', 'color'].map((part) => [`border-left-${part}`, `border-right-${part}`]),
  ['border-top-left-radius', 'border-top-right-radius'],
  ['border-bottom-left-radius', 'border-bottom-right-radius'],
];
const WORDS = { left: 'right', right: 'left' };

/** Splits at spaces, but not inside of brackets. */
export function partsOf(value) {
  const parts = [''];
  let depth = 0;
  for (const letter of value.trim()) {
    if (letter === '(') depth += 1;
    if (letter === ')') depth -= 1;
    if (/\s/.test(letter) && !depth) {
      if (parts.at(-1)) parts.push('');
    } else parts[parts.length - 1] += letter;
  }
  return parts;
}

export function negative(value) {
  if (/^0(px|%)?$/.test(value)) return value;
  if (/^-[\d.]/.test(value)) return value.slice(1);
  if (/^[\d.]/.test(value)) return `-${value}`;
  const twice = value.match(/^calc\(-1 \* \((.*)\)\)$/);
  return twice ? twice[1] : `calc(-1 * (${value}))`;
}

/** Four values go around from the top. The second and the last one change their places. */
export function turnedBox(value) {
  const parts = partsOf(value);
  if (parts.length === 4) [parts[1], parts[3]] = [parts[3], parts[1]];
  return parts.join(' ');
}

export function turnedMove(value) {
  const at = value.search(/translate(X|3d)?\(/);
  if (at < 0) return value;
  const start = value.indexOf('(', at) + 1;
  let depth = 1;
  let end = start;
  while (depth && end < value.length) {
    const letter = value[end];
    if (letter === '(') depth += 1;
    if (letter === ')') depth -= 1;
    if (letter === ',' && depth === 1) break;
    if (depth) end += 1;
  }
  return value.slice(0, start) + negative(value.slice(start, end).trim()) + value.slice(end);
}

export function turnedOrigin(value) {
  const [x, ...rest] = partsOf(value);
  const twice = x.match(/^calc\(100% - (.*)\)$/);
  const other = /^[\d.]+%$/.test(x)
    ? `${100 - parseFloat(x)}%`
    : (twice?.[1] ?? `calc(100% - ${x})`);
  return [WORDS[x] ?? (x === 'center' ? x : other), ...rest].join(' ');
}

const turnedShade = (value) =>
  value.replace(/\bto (left|right)\b/g, (_, side) => `to ${WORDS[side]}`);

const BY_NAME = {
  float: (value) => WORDS[value] ?? value,
  'text-align': (value) => WORDS[value] ?? value,
  translate: (value) => {
    const [x, ...rest] = partsOf(value);
    return x === 'none' ? x : [negative(x), ...rest].join(' ');
  },
  transform: turnedMove,
  'transform-origin': turnedOrigin,
  background: turnedShade,
  'background-image': turnedShade,
  // These are only whole when a variable is in them, otherwise each side has its own value.
  margin: turnedBox,
  padding: turnedBox,
  inset: turnedBox,
};

function turnStyle(style) {
  const news = [];
  const read = (name) => [style.getPropertyValue(name), style.getPropertyPriority(name)];
  for (const [left, right] of SIDES) {
    const [one, other] = [read(left), read(right)];
    if (one[0] !== other[0]) news.push([left, ...other], [right, ...one]);
  }
  for (const [name, turn] of Object.entries(BY_NAME)) {
    const [value, priority] = read(name);
    const isWhole = !['margin', 'padding', 'inset'].includes(name) || value.includes('var(');
    if (value && isWhole && turn(value) !== value) news.push([name, turn(value), priority]);
  }
  for (const [name, value, priority] of news)
    if (value) style.setProperty(name, value, priority);
    else style.removeProperty(name);
}

function turnRules(rules, stays = false) {
  for (const rule of rules) {
    // The steps of a movement do not say what they move. Most of them come from above or below.
    if (rule instanceof CSSKeyframesRule || rule instanceof CSSFontFaceRule) continue;
    const isFixed = stays || STAYS.test(rule.selectorText ?? '');
    if (rule.style && !isFixed) turnStyle(rule.style);
    const inside = rule.cssRules ?? rule.styleSheet?.cssRules;
    if (inside) turnRules(inside, isFixed);
  }
}

export function turnStyles() {
  for (const sheet of document.styleSheets) turnRules(sheet.cssRules);
}
