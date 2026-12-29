/** Draws a message the way it is shown, for real apps and for the shell alike. */
import { isRightToLeft, shorten, toLines } from '../core/lines.js';
import { t } from '../core/language.js';
import { isDark, prefs } from '../core/prefs.js';
import { lookOf } from './notice-rules.js';
import {
  box,
  drawSymbol,
  loadFont,
  loadIcon,
  makePaper,
  measureWith,
  readDots,
  write,
} from './paper.js';

export const sizes = {
  small: { width: 300, pad: 11, icon: 30, title: 12.5, text: 12.5, line: 16, lines: 1, radius: 18 },
  medium: { width: 356, pad: 13, icon: 38, title: 13, text: 13, line: 17, lines: 2, radius: 22 },
  large: { width: 430, pad: 16, icon: 48, title: 15, text: 14.5, line: 20, lines: 4, radius: 26 },
};
const BUTTON = 28;
const MOST_BUTTONS = 3;

/** The icon of the app, or the picture of who wrote with a small icon of the app on it. */
async function drawIcon(ink, notice, x, y, size) {
  const load = (picture) => loadIcon(notice.app, picture, size);
  if (!notice.dots) {
    const icon = await load(notice.isKnown ? null : notice.picture).catch(() => load(null));
    return ink.drawImage(icon, x, y, size, size);
  }
  const picture = readDots(notice.dots);
  const side = Math.min(picture.width, picture.height);
  ink.save();
  ink.beginPath();
  ink.roundRect(x, y, size, size, size * 0.26);
  ink.clip();
  ink.imageSmoothingQuality = 'high';
  ink.drawImage(
    picture,
    (picture.width - side) / 2,
    (picture.height - side) / 2,
    side,
    side,
    x,
    y,
    size,
    size,
  );
  ink.restore();
  if (!notice.isKnown) return;
  const small = size * 0.44;
  ink.drawImage(await load(null), x + size - small + 3, y + size - small + 3, small, small);
}

/** Returns the drawing with the parts that can be clicked: [x, y, width, height, radius, name]. */
export async function drawNotice(notice, settings = prefs) {
  await loadFont();
  const size = sizes[settings.noticeSize] ?? sizes.medium;
  const look = lookOf(settings, isDark());
  const [text, soft, faint] = look.dark
    ? ['#f5f5f7', '#ffffffb8', '#ffffff24']
    : ['#1d1d1f', '#000000a6', '#0000001a'];

  const left = size.pad + size.icon + 11;
  const room = size.width - left - size.pad;
  const [titles, texts] = [measureWith(size.title, 600), measureWith(size.text)];
  const side = notice.isKnown
    ? t('now')
    : shorten(notice.appName || 'now', room * 0.4, measureWith(11));
  const sideWidth = size === sizes.small ? 0 : Math.ceil(measureWith(11)(side)) + 8;
  const content = notice.isSample ? t(notice.text) : (notice.text ?? '');
  const lines = toLines(content, room, size.lines, texts);
  const buttons = notice.actions.filter(([name]) => name !== 'default').slice(0, MOST_BUTTONS);

  const words = size.line * (1 + lines.length);
  const inner = Math.max(size.icon, words);
  const height = Math.round(2 * size.pad + inner + (buttons.length ? BUTTON + 10 : 0));
  const paper = makePaper(size.width, height);
  const { ink } = paper;

  await drawIcon(ink, notice, size.pad, size.pad + (inner - size.icon) / 2, size.icon);
  let y = size.pad + (inner - words) / 2 + size.line / 2;
  const heading = notice.isSample ? t(notice.title) : notice.title;
  const title = shorten(heading || notice.appName || 'Message', room - sideWidth, titles);
  // An Arabic word at the end of the row stands at its left.
  const from = isRightToLeft(side) ? left + sideWidth : left;
  write(ink, title, [from, y, room - sideWidth], { size: size.title, weight: 600, color: text });
  if (sideWidth) write(ink, side, [left, y, room], { size: 11, color: soft, align: 'end' });
  for (const line of lines) {
    y += size.line;
    write(ink, line, [left, y, room], { size: size.text, color: text });
  }

  const gap = 7;
  const wide = (size.width - 2 * size.pad - gap * (buttons.length - 1)) / buttons.length;
  const hot = buttons.map(([name, label], at) => {
    const place = [size.pad + at * (wide + gap), height - size.pad - BUTTON, wide, BUTTON];
    box(ink, place, BUTTON / 2, faint);
    const short = shorten(label, wide - 20, measureWith(12.5, 600));
    write(ink, short, [place[0], place[1] + BUTTON / 2 + 0.5, wide], {
      size: 12.5,
      weight: 600,
      color: text,
      align: 'center',
    });
    return [...place, BUTTON / 2, name];
  });
  return { ...paper, ...look, radius: size.radius, hot, names: Object.fromEntries(buttons) };
}

/** The word in a pill, for a moment of waiting: "3", with a cross to give up. */
export async function drawCount(count) {
  await loadFont();
  const paper = makePaper(128, 56);
  const look = lookOf({ ...prefs, noticeLook: 'dark', noticeClear: 35 }, true);
  write(paper.ink, String(count), [14, 28.5, 50], {
    size: 28,
    weight: 600,
    color: '#fff',
    align: 'center',
  });
  box(paper.ink, [78, 11, 34, 34], 17, '#ffffff2e');
  drawSymbol(paper.ink, 'close', 88.5, 21.5, 13, '#fff', 2.6);
  return {
    ...paper,
    ...look,
    radius: 28,
    hot: [[78, 11, 34, 34, 17, 'close']],
    names: { close: 'Cancel' },
  };
}
