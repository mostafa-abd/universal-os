/** A small card for a moment that shows how loud or how bright it is, after one of the keys for it. */
import { isDark, prefs } from '../core/prefs.js';
import { limited } from '../core/limited.js';
import { screenIsLocked } from '../core/system.js';
import { newCard, showCard } from './cards.js';
import { lookOf } from './notice-rules.js';
import { box, drawSymbol, loadFont, makePaper, write } from './paper.js';

const [WIDTH, HEIGHT, ICON, PAD] = [264, 46, 20, 15];
const SECONDS = 1.6;
/** One number for all of them, so the next card takes the place of the one before. */
let id = 0;

async function draw({ symbol, value }) {
  await loadFont();
  const look = lookOf(prefs, isDark());
  const [text, faint] = look.dark ? ['#f5f5f7', '#ffffff33'] : ['#1d1d1f', '#00000024'];
  const paper = makePaper(WIDTH, HEIGHT);
  const { ink } = paper;
  drawSymbol(ink, symbol, PAD, (HEIGHT - ICON) / 2, ICON, value ? text : `${text}80`, 2);
  const [left, high, number] = [PAD + ICON + 12, 6, 42];
  const wide = WIDTH - left - PAD - number;
  const line = [left, (HEIGHT - high) / 2, wide, high];
  box(ink, line, high / 2, faint);
  const part = Math.min(1, value / 100);
  if (part) box(ink, [line[0], line[1], Math.max(high, wide * part), high], high / 2, text);
  write(ink, `${value}%`, [WIDTH - PAD - number, HEIGHT / 2 + 0.5, number], {
    size: 12.5,
    weight: 600,
    color: text,
    align: 'end',
  });
  return { ...paper, ...look, radius: HEIGHT / 2, hot: [], names: {} };
}

/** `symbol` is one of the line symbols, `value` is in percent and `label` is for screen readers. */
export const showLevel = limited(async (level) => {
  if (screenIsLocked()) return;
  id ||= newCard();
  await showCard(id, 'right', await draw(level), { seconds: SECONDS, label: level.label });
}, 40);
