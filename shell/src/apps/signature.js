/** A dialog to write a signature with the mouse, the touchpad or a finger. */
import { registerActions } from '../core/actions.js';
import { $, on } from '../core/dom.js';
import { closeLayer, openLayer } from '../shell/overlays.js';

let lines = [];
let answer = null;

function redraw() {
  const canvas = $('.signature canvas');
  if (!canvas) return;
  const ink = canvas.getContext('2d');
  ink.clearRect(0, 0, canvas.width, canvas.height);
  Object.assign(ink, { lineWidth: 5, lineCap: 'round', lineJoin: 'round', strokeStyle: '#10131a' });
  for (const line of lines) {
    ink.beginPath();
    line.forEach(([x, y], at) => (at ? ink.lineTo(x, y) : ink.moveTo(x, y)));
    if (line.length === 1) ink.lineTo(...line[0]);
    ink.stroke();
  }
  $('.signature .primary').disabled = !lines.length;
}

/** Only the part with lines counts: { lines from 0 to 1, ratio }. */
export function trimmed(all) {
  const dots = all.flat();
  if (!dots.length) return null;
  const [xs, ys] = [0, 1].map((side) => dots.map((dot) => dot[side]));
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const wide = Math.max(1, Math.max(...xs) - left);
  const high = Math.max(1, Math.max(...ys) - top);
  const round = (value) => Math.round(value * 1000) / 1000;
  return {
    lines: all.map((line) =>
      line.map(([x, y]) => [round((x - left) / wide), round((y - top) / high)]),
    ),
    ratio: round(wide / high),
  };
}

/** Answers with the signature, or null. */
export function askSignature() {
  lines = [];
  openLayer(
    `<form class="dialog signature glass thick" role="dialog" aria-label="Your signature"><h2>Your Signature</h2><p>Write it with the mouse, the touchpad or a finger. It stays on this computer.</p><canvas width="880" height="320" aria-label="Write here"></canvas><div><button type="button" ${on('signature:clear')}>Clear</button><button type="button" ${on('layer:close')}>Cancel</button><button type="button" class="primary" disabled ${on('signature:done')}>Done</button></div></form>`,
    { dim: true },
  );
  const canvas = $('.signature canvas');
  const place = ({ clientX, clientY }) => {
    const box = canvas.getBoundingClientRect();
    return [
      ((clientX - box.left) / box.width) * canvas.width,
      ((clientY - box.top) / box.height) * canvas.height,
    ];
  };
  let isDown = false;
  canvas.addEventListener('pointerdown', (event) => {
    isDown = true;
    canvas.setPointerCapture(event.pointerId);
    lines.push([place(event)]);
    // It is as good as typed: a click beside the dialog or the lock does not take it away.
    canvas.dispatchEvent(new Event('input', { bubbles: true }));
    redraw();
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!isDown) return;
    const [x, y] = place(event);
    const [oldX, oldY] = lines.at(-1).at(-1);
    // Points that lie on each other only cost room.
    if (Math.hypot(x - oldX, y - oldY) < 4) return;
    lines.at(-1).push([x, y]);
    redraw();
  });
  const end = () => (isDown = false);
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  return new Promise((resolve) => {
    answer = resolve;
    const watcher = new MutationObserver(() => {
      if (canvas.isConnected) return;
      watcher.disconnect();
      resolve(null);
    });
    watcher.observe($('#layer'), { childList: true });
  });
}

registerActions({
  'signature:clear'() {
    lines = [];
    redraw();
  },
  'signature:done'() {
    answer?.(trimmed(lines));
    closeLayer();
  },
});
