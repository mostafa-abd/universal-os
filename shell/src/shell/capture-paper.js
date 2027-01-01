/** Draws the tools for pictures and recordings of the screen, and the menu with their options. */
import { isDark, prefs } from '../core/prefs.js';
import { t } from '../core/language.js';
import { placeName, placeOfKind, usualPlace } from '../data/places.js';
import { box, fontOf, loadFont, makePaper, measureWith, write } from './paper.js';

const HEIGHT = 58;
const SIDE = 44;
const PAD = 9;
export const RADIUS = 20;

/** The frame of an area is made of dashes, that of a screen is whole. */
const shapes = {
  close: 'M7 7l10 10M17 7 7 17',
  screen:
    'M4 5h16a1.5 1.5 0 0 1 1.5 1.500v10A1.5 1.5 0 0 1 20 18H4a1.5 1.5 0 0 1-1.5-1.500v-10A1.5 1.5 0 0 1 4 5z',
  window:
    'M4 5h16a1.5 1.5 0 0 1 1.5 1.500v10A1.5 1.5 0 0 1 20 18H4a1.5 1.5 0 0 1-1.5-1.500v-10A1.5 1.5 0 0 1 4 5zM2.5 9h19M5.2 7h.01M7.4 7h.01',
  area: 'M2.5 8V6.500A1.5 1.5 0 0 1 4 5h1.500M9 5h2M13.5 5h2M18.5 5H20a1.5 1.5 0 0 1 1.5 1.500V8M21.5 11v2M21.5 15.500V16.500A1.5 1.5 0 0 1 20 18h-1.500M15.5 18h-2M11 18H9M5.5 18H4a1.5 1.5 0 0 1-1.5-1.500v-1M2.5 13v-2',
};

/** The five things that can be taken: what it is called and drawn like, and whether it is a film. */
export const modes = {
  screen: { name: 'Capture the whole screen', shape: 'screen' },
  window: { name: 'Capture a window', shape: 'window' },
  area: { name: 'Capture an area', shape: 'area' },
  'record-screen': { name: 'Record the whole screen', shape: 'screen', film: true },
  'record-area': { name: 'Record an area', shape: 'area', film: true },
};

const look = () => {
  const dark = isDark();
  return {
    dark,
    tint: dark ? [30, 30, 33] : [250, 250, 252],
    cover: prefs.reduceGlass ? 1 : 0.74,
    text: dark ? '#f5f5f7' : '#1d1d1f',
    soft: dark ? '#ffffff99' : '#00000085',
    line: dark ? '#ffffff26' : '#0000001f',
    chosen: dark ? '#ffffff2e' : '#0000001c',
  };
};

function drawShape(ink, name, x, y, color, film) {
  ink.save();
  ink.translate(x, y);
  ink.strokeStyle = color;
  ink.lineWidth = name === 'close' ? 2 : 1.7;
  ink.lineCap = ink.lineJoin = 'round';
  ink.stroke(new Path2D(shapes[name]));
  if (film) {
    // A dot in a hole, as on the button of a recorder.
    ink.globalCompositeOperation = 'destination-out';
    ink.beginPath();
    ink.arc(19.5, 16.5, 6.2, 0, 7);
    ink.fill();
    ink.globalCompositeOperation = 'source-over';
    ink.beginPath();
    ink.arc(19.5, 16.5, 4.2, 0, 7);
    ink.fillStyle = '#ff3b30';
    ink.fill();
  }
  ink.restore();
}

export async function drawTools(mode, menuIsOpen) {
  await loadFont();
  const colors = look();
  const wide = measureWith(13.5, 600);
  const go = t(modes[mode].film ? 'Record' : 'Capture');
  // The button does not jump when its word changes.
  const goWidth = Math.ceil(Math.max(wide(t('Record')), wide(t('Capture')))) + 32;
  const HINT = t('Click a window');
  const optionsWidth = Math.ceil(measureWith(13.5, 400)(t('Options'))) + 38;
  const width = PAD * 2 + SIDE * 6 + 8 * 5 + optionsWidth + goWidth + 3 * 13;
  const paper = makePaper(width, HEIGHT);
  const { ink } = paper;
  const hot = [];
  /** What the places are called for people who hear the screen. */
  const names = {};
  const middle = HEIGHT / 2;
  let x = PAD;

  const line = () => {
    box(ink, [x + 6, 15, 1, HEIGHT - 30], 0, colors.line);
    x += 13;
  };
  const tool = (name, shape, label, { film, chosen } = {}) => {
    names[name] = label;
    const place = [x, middle - 20, SIDE, 40];
    if (chosen) box(ink, place, 12, colors.chosen);
    drawShape(ink, shape, x + (SIDE - 24) / 2, middle - 11.5, colors.text, film);
    hot.push([...place, 12, name]);
    x += SIDE + 4;
  };

  tool('close', 'close', 'Close');
  line();
  for (const [id, { name, shape, film }] of Object.entries(modes)) {
    if (id === 'record-screen') line();
    tool(`mode:${id}`, shape, name, { film, chosen: id === mode });
  }
  line();
  const options = [x, middle - 16, optionsWidth, 32];
  if (menuIsOpen) box(ink, options, 11, colors.chosen);
  write(ink, t('Options'), [x + 11, middle + 0.5, 100], { size: 13.5, color: colors.text });
  ink.strokeStyle = colors.soft;
  ink.lineWidth = 1.8;
  ink.lineCap = ink.lineJoin = 'round';
  ink.stroke(new Path2D(`M${x + optionsWidth - 20} ${middle - 1.5}l4 4 4-4`));
  hot.push([...options, 11, 'options']);
  names.options = 'Options';
  x += optionsWidth + 8;
  // A window is taken by clicking it, so there is nothing to press here.
  if (mode === 'window') {
    write(ink, HINT, [x - 6, middle + 0.5, goWidth + 8], {
      size: 12,
      color: colors.soft,
      align: 'center',
    });
    return { ...paper, ...colors, radius: RADIUS, hot, names };
  }
  const button = [x, middle - 17, goWidth, 34];
  box(ink, button, 12, modes[mode].film ? '#ff3b30' : accent());
  write(ink, go, [x, middle + 0.5, goWidth], {
    size: 13.5,
    weight: 600,
    color: '#fff',
    align: 'center',
  });
  hot.push([...button, 12, 'go']);
  names.go = modes[mode].film ? 'Record' : 'Capture';
  return { ...paper, ...colors, radius: RADIUS, hot, names };
}

const accent = () =>
  getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#0a7aff';

/* ---------- Options ---------- */

/** The folders to choose from, and the one that was chosen in Settings. */
function placeRows(film) {
  const kind = film ? 'recordings' : 'screenshots';
  const now = placeOfKind(kind);
  const isFolder = film || prefs.captureTo !== 'clipboard';
  const paths = [...new Set([usualPlace(kind), 'Desktop', 'Documents', now])];
  return [
    ...paths.map((path) => [placeName(path), `saveTo:${path}`, isFolder && path === now]),
    ...(film ? [] : [['Clipboard', 'captureTo:clipboard', !isFolder]]),
    ['Another Folder…', 'saveTo:other', false],
  ];
}
const timers = [
  [0, 'None'],
  [5, '5 seconds'],
  [10, '10 seconds'],
];

/** The rows of the menu. A recording cannot be pasted, so it needs a folder. */
export const optionRows = (film) => [
  ['Save to'],
  ...placeRows(film),
  ['Timer'],
  ...timers.map(([time, name]) => [
    name,
    `captureTimer:${time}`,
    Number(prefs.captureTimer) === time,
  ]),
  ...(film
    ? [
        ['Sound'],
        ['Sound of the computer', 'captureSound', prefs.captureSound],
        ['Microphone', 'captureMicrophone', prefs.captureMicrophone],
      ]
    : []),
  ['Options'],
  ['Show a small picture afterwards', 'captureSmall', prefs.captureSmall],
  ...(film ? [] : [['Show the pointer', 'capturePointer', prefs.capturePointer]]),
  ...(film || prefs.captureTo === 'clipboard'
    ? []
    : [['Also copy pictures', 'captureCopy', prefs.captureCopy]]),
];

export async function drawOptions(film) {
  await loadFont();
  const colors = look();
  const rows = optionRows(film);
  const [ROW, HEAD, WIDTH] = [26, 28, 268];
  const height = rows.reduce((sum, [, name]) => sum + (name ? ROW : HEAD), 12);
  const paper = makePaper(WIDTH, height);
  const { ink } = paper;
  const hot = [];
  /** What the places are called for people who hear the screen. */
  const names = {};
  let y = 6;
  for (const [label, name, chosen] of rows) {
    if (!name) {
      if (y > 6) box(ink, [16, y + 3, WIDTH - 32, 1], 0, colors.line);
      write(ink, t(label), [16, y + 18, 200], { size: 11.5, weight: 600, color: colors.soft });
      y += HEAD;
      continue;
    }
    if (chosen) {
      ink.font = fontOf(13, 600);
      ink.strokeStyle = colors.text;
      ink.lineWidth = 2;
      ink.lineCap = ink.lineJoin = 'round';
      ink.stroke(new Path2D(`M17 ${y + 13.5}l3.5 3.5 6.5-8`));
    }
    write(ink, t(label), [36, y + ROW / 2 + 0.5, WIDTH - 50], { size: 13.5, color: colors.text });
    hot.push([6, y, WIDTH - 12, ROW, 9, name]);
    names[name] = label;
    y += ROW;
  }
  return { ...paper, ...colors, radius: 16, hot, names };
}
