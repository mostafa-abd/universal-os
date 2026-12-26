/**
 * What a person draws on a picture. The picture itself stays as it is: each mark is a step that
 * can be taken back, and a smaller cut of the picture is a step too. All places are in dots of
 * the picture: { tool, color, unit, points: [[x, y], …], text }, and `area` for "crop". The `look`
 * of a text is one of data/font-look.js.
 */
import { inkFont, spaceOf } from '../data/font-look.js';

export const colors = ['#ff3b30', '#ff9f0a', '#ffd60a', '#30d158', '#0a84ff', '#ffffff', '#000000'];

/** A rectangle [x, y, width, height] between two corners, inside of another one. */
export function between([x1, y1], [x2, y2], [left, top, width, height]) {
  const [a, b] = [x1, x2].map((x) => Math.round(Math.min(left + width, Math.max(left, x))));
  const [c, d] = [y1, y2].map((y) => Math.round(Math.min(top + height, Math.max(top, y))));
  return [Math.min(a, b), Math.min(c, d), Math.abs(a - b), Math.abs(c - d)];
}

export class Steps {
  done = [];
  undone = [];
  saved = null;

  add(step) {
    this.done.push(step);
    this.undone = [];
  }
  undo() {
    if (this.done.length) this.undone.push(this.done.pop());
  }
  redo() {
    if (this.undone.length) this.done.push(this.undone.pop());
  }
  /** What is seen of a picture with these sides. */
  cut(width, height) {
    return this.done.findLast(({ tool }) => tool === 'crop')?.area ?? [0, 0, width, height];
  }
  get isChanged() {
    return this.last !== this.saved;
  }
  /** The last step of what a file has now. More can have been drawn while it was written. */
  get last() {
    return this.done.at(-1) ?? null;
  }
  keep(last = this.last) {
    this.saved = last;
  }
}

/* ---------- Drawing ---------- */

/** The points of an arrow: a line that gets wider, and a head. */
export function arrowShape([x1, y1], [x2, y2], unit) {
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [dx, dy] = [(x2 - x1) / length, (y2 - y1) / length];
  const head = Math.min(length * 0.5, 16 * unit);
  const at = (along, across) => [x1 + dx * along - dy * across, y1 + dy * along + dx * across];
  const neck = length - head * 0.86;
  return [
    at(0, unit * 0.7),
    at(neck, unit * 2.1),
    at(length - head, head * 0.52),
    at(length, 0),
    at(length - head, -head * 0.52),
    at(neck, -unit * 2.1),
    at(0, -unit * 0.7),
  ];
}

function trace(ink, points) {
  ink.beginPath();
  points.forEach(([x, y], at) => (at ? ink.lineTo(x, y) : ink.moveTo(x, y)));
}

/** A line through the middles between the points has no corners. */
function smooth(ink, points) {
  ink.beginPath();
  ink.moveTo(...points[0]);
  for (let at = 1; at < points.length - 1; at++) {
    const [[x, y], [nextX, nextY]] = [points[at], points[at + 1]];
    ink.quadraticCurveTo(x, y, (x + nextX) / 2, (y + nextY) / 2);
  }
  ink.lineTo(...points.at(-1));
}

/** The squares are large, so nobody can read again what was below. */
function hide(ink, [x, y, width, height], unit) {
  if (width < 2 || height < 2) return;
  const size = Math.max(10 * unit, Math.min(width, height) / 7);
  const [wide, high] = [width, height].map((side) => Math.max(1, Math.round(side / size)));
  const small = Object.assign(document.createElement('canvas'), { width: wide, height: high });
  const inside = small.getContext('2d');
  inside.imageSmoothingQuality = 'high';
  inside.drawImage(ink.canvas, x, y, width, height, 0, 0, wide, high);
  ink.save();
  ink.imageSmoothingEnabled = false;
  ink.drawImage(small, x, y, width, height);
  ink.restore();
}

export const textSize = (unit) => 22 * unit;

export function drawStep(ink, step, bounds) {
  const { tool, color, unit, points } = step;
  if (tool === 'crop') return;
  const [first, last] = [points[0], points.at(-1)];
  if (tool === 'blur') return hide(ink, between(first, last, bounds), unit);
  ink.save();
  ink.fillStyle = ink.strokeStyle = color;
  ink.lineWidth = 4 * unit;
  ink.lineCap = ink.lineJoin = 'round';
  // It has to be seen on a ground of the same color too.
  ink.shadowColor = '#0006';
  ink.shadowBlur = 3 * unit;
  if (tool === 'arrow') {
    trace(ink, arrowShape(first, last, unit));
    ink.closePath();
    ink.fill();
  } else if (tool === 'box') {
    const [x, y, width, height] = between(first, last, bounds);
    ink.beginPath();
    ink.roundRect(x, y, width, height, Math.min(6 * unit, width / 2, height / 2));
    ink.stroke();
  } else if (tool === 'oval') {
    const [x, y, width, height] = between(first, last, bounds);
    ink.beginPath();
    ink.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, 7);
    ink.stroke();
  } else if (tool === 'line') {
    trace(ink, [first, last]);
    ink.stroke();
  } else if (tool === 'sign') {
    // The lines of a signature go from 0 to 1, and fill the space between the two points.
    const [x, y] = first;
    ink.shadowBlur = 0;
    ink.lineWidth = Math.max(1, (last[0] - x) / 90);
    for (const one of step.lines) {
      const dots = one.map(([a, b]) => [x + a * (last[0] - x), y + b * (last[1] - y)]);
      smooth(ink, dots.length > 1 ? dots : [dots[0], dots[0]]);
      ink.stroke();
    }
  } else if (tool === 'pen') {
    smooth(ink, points.length > 1 ? points : [first, first]);
    ink.stroke();
  } else if (tool === 'text') {
    const size = textSize(unit);
    ink.font = inkFont(step.look, size, step.font, 600);
    ink.letterSpacing = spaceOf(step.look, size);
    ink.textBaseline = 'top';
    ink.direction = step.isTurned ? 'rtl' : 'ltr';
    ink.textAlign = step.isTurned ? 'right' : 'left';
    step.text
      .split('\n')
      .forEach((line, at) => ink.fillText(line, first[0], first[1] + at * size * 1.25));
  }
  ink.restore();
}
