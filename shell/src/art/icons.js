import { t } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { call } from '../core/system.js';
import { appArt, tiles, word } from './app-art.js';
import { baked, bakedPicture } from './bake.js';
import { glyphs } from './glyphs.js';
import { edge, ground, lightness, mix, picture, restart, SQUIRCLE } from './light.js';
import { symbols } from './symbols.js';
import * as things from './things.js';

export const folderColors = {
  auto: '#46b4f0',
  purple: '#a877e0',
  pink: '#f07db0',
  orange: '#f5a04a',
  green: '#3ccb63',
  graphite: '#93979f',
};
export const folderColor = () => folderColors[prefs.folderColor] ?? folderColors.auto;

/** These show a way along the line, so they turn around in a language from right to left. */
const ALONG = [
  ...['back', 'forward', 'chevron', 'sidebar', 'undo', 'redo', 'list', 'send'],
  ...['reply', 'replyAll', 'passOn', 'compose'],
];

/** A line symbol that takes the color of the text around it. */
export const symbol = (name, weight = 1.8) =>
  `<svg class="symbol${ALONG.includes(name) ? ' along' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${symbols[name]}"/></svg>`;

/* ---------- Styles ---------- */

const DARK = ['#4b4d55', '#17181c'];

/** The theme color, as appearance.js puts it on the page. */
const accent = () => {
  const { style } = globalThis.document?.documentElement ?? {};
  return mix(style?.getPropertyValue('--accent') || '#0a7aff', '#000000', 0);
};

/** The colors of the things on a tile, see app-art.js. */
function palette([top, bottom], isDark) {
  const isLight = lightness(bottom) > 0.78;
  if (isDark)
    return {
      isDark,
      face: isLight ? ['#ffffff', '#cfd4de'] : [mix(top, '#ffffff', 0.12), bottom],
      side: isLight ? '#747a88' : mix(bottom, '#000000', 0.42),
      shade: '#000000',
      ink: '#ffffff',
      paper: ['#ffffff', '#d5dae4'],
      line: '#74777f',
      gloss: 0,
    };
  return {
    isDark,
    face: ['#ffffff', isLight ? '#e6eaf2' : mix('#ffffff', bottom, 0.14)],
    side: isLight ? '#a9b0be' : mix(bottom, '#ffffff', 0.45),
    shade: isLight ? '#1b2440' : mix(bottom, '#000618', 0.62),
    ink: isLight ? '#1d1d1f' : bottom,
    paper: ['#ffffff', '#eaeff8'],
    line: '#c3c7d0',
    gloss: 0.8,
  };
}

/** Turns every color of a drawing into another one: `lights` for light ones, `darks` for the rest. */
const recolor = (drawing, lights, darks) =>
  drawing.replace(/#(?:[0-9a-f]{6}|[0-9a-f]{3})(?=[0-9a-f]{0,2}["';)])/gi, (color) => {
    const light = lightness(color);
    return light < 0.3 ? darks(light / 0.3) : lights((light - 0.3) / 0.7);
  });

/** Icons can also be dark, clear as glass, or all in the theme color. */
const styles = {
  default: (colors, art) => ground(...colors) + art(palette(colors, false)),
  dark: (colors, art) => ground(...DARK, { lit: 0.16, cast: 0.45 }) + art(palette(colors, true)),
  clear: (colors, art) =>
    ground('#eef1f7a8', '#9aa0aca8', { lit: 0.5, cast: 0 }) +
    recolor(
      art(palette(colors, false)),
      (light) => mix('#9aa3b4', '#ffffff', Math.min(1, light * 1.35)),
      (light) => mix('#262931', '#4d525f', light),
    ),
  tinted: (colors, art) => {
    const tint = accent();
    return (
      ground(mix(tint, '#ffffff', 0.32), mix(tint, '#000000', 0.1)) +
      recolor(
        art(palette(colors, false)),
        (light) => mix(mix(tint, '#ffffff', 0.25), '#ffffff', Math.min(1, light * 1.35)),
        (light) => mix(mix(tint, '#000000', 0.8), mix(tint, '#000000', 0.55), light),
      )
    );
  },
};

/* ---------- Tiles ---------- */

/** Gives a flat white sign the look of the other things: a face with light, a side and a shadow. */
export const raised = (glyph) => (c) =>
  `<defs><linearGradient id="@w" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="12" y2="52"><stop stop-color="${c.face[0]}"/><stop offset="1" stop-color="${c.face[1]}"/></linearGradient></defs>` +
  `<g transform="translate(0 2.800)">${glyph.replaceAll('#fff', `${c.shade}38`)}</g>` +
  `<g transform="translate(0 1.200)">${glyph.replaceAll('#fff', c.side)}</g>` +
  glyph.replaceAll('#fff', 'url(#@w)');

const show = (address) => `<img class="icon" src="${address}" alt="" draggable="false">`;
const image = (drawing) => show(baked(drawing));

/** Drawn once and then kept, because the same icons come again with every change on the screen. */
const drawn = new Map();
function keep(key, draw) {
  if (!drawn.has(key)) {
    if (drawn.size > 600) drawn.clear();
    restart();
    drawn.set(key, draw());
  }
  return drawn.get(key);
}

function tile(key, colors, art, fixed) {
  const style = (!fixed && styles[prefs.iconStyle] && prefs.iconStyle) || 'default';
  // The day on it is written in the language of the desktop.
  const day = key === 'calendar' ? `${new Date().toDateString()} ${t('Sun')}` : '';
  const tint = style === 'tinted' ? accent() : '';
  return image(
    keep([style, tint, key, colors, day].join(), () =>
      picture(styles[style](colors, art) + edge()),
    ),
  );
}

/** A tile of one color gets lighter towards the light. */
const lit = (color) => [mix(color, '#ffffff', 0.34), mix(color, '#000000', 0.04)];

/** A tile in a color that somebody chose. */
export const colorTile = (key, color, art, fixed) => tile(key, lit(color), art, fixed);

/**
 * Draws an app icon. `colors` are those of the top and the bottom, or a single one. `fixed` keeps
 * them whatever icon style is chosen.
 */
export function appIcon(glyph, colors = tiles[glyph] ?? tiles.settings, fixed = false) {
  const both = typeof colors === 'string' ? lit(colors) : colors;
  return tile(glyph, both, appArt[glyph] ?? raised(glyphs[glyph] ?? glyphs.play), fixed);
}

/** The icon of a built-in app. Its tile belongs to the drawing. */
export const ownIcon = (id, colors) => appIcon(id, tiles[id] ?? colors);

/** For an app without any picture: the first letter of its name on a tile in its color. */
export function letterIcon(name, color) {
  const [letter = '?'] =
    String(name)
      .normalize('NFD')
      .toUpperCase()
      .match(/[\p{L}\p{N}]/u) ?? [];
  const shape = word(letter, 32, 44, 24);
  // Other scripts than Latin come from the fonts of the computer.
  const sign =
    shape ||
    `<text x="32" y="43" text-anchor="middle" font-family="Inter, Noto Sans, sans-serif" font-size="30" font-weight="700">${letter}</text>`;
  return tile(`letter-${letter}`, lit(color), raised(`<g fill="#fff">${sign}</g>`));
}

/** The empty tile below a picture, and the light above it. `color` is one that somebody chose. */
const plate = (color) => {
  const style = color ? 'default' : prefs.iconStyle;
  const colors =
    {
      dark: ['#5a5c65', '#26272c'],
      clear: ['#ffffffb0', '#c9ced8a0'],
      tinted: [mix(accent(), '#ffffff', 0.86), mix(accent(), '#ffffff', 0.66)],
    }[style] ?? (color ? lit(color) : ['#ffffff', '#e9ecf2']);
  return keep(`plate-${style}-${colors}`, () => ({
    below: picture(ground(...colors, { lit: style === 'dark' ? 0.16 : 0.42 })),
    above: picture(
      `<defs><path id="@t" d="${SQUIRCLE}"/><clipPath id="@c"><use href="#@t"/></clipPath></defs>${edge()}`,
    ),
  }));
};

/** The outline of the tile, seen from the corner of the picture on it. */
const INNER = `M17 0H39C46.500 0 50 1.400 52.300 3.700S56 9.500 56 17V39C56 46.500 54.600 50 52.300 52.300S46.500 56 39 56H17C9.500 56 6 54.600 3.700 52.300S0 46.500 0 39V17C0 9.500 1.400 6 3.700 3.700S9.500 0 17 0Z`;

export const safe = (url) => url.replace(/[&"'<>]/g, (letter) => `&#${letter.charCodeAt(0)};`);

/**
 * The icon of an app from outside. It keeps its picture and gets the same tile, edge and light as
 * the others. A `full` picture covers the tile, any other one stands on it. `id` is the app.
 * `chosen` is the color that somebody chose for the tile.
 */
export function imageIcon(url, full = false, id = '', chosen = '') {
  const { below, above } = plate(chosen);
  const style = chosen ? 'default' : prefs.iconStyle;
  const color = style === 'tinted' ? accent() : '';
  const gray = style === 'clear';
  const points = bakedPicture([url, full, style, color, chosen].join(), {
    ...{ url, full, below, above, outline: SQUIRCLE, gray, color, small: Boolean(chosen) },
    read: (file) => call('icons.read', decodeURIComponent(new URL(file).pathname)),
  });
  if (points) return show(points);
  const look = gray || color ? 'filter:grayscale(1);' : '';
  const layer = (address, at, more = '') =>
    `<image href="${address}" x="${at}" y="${at}" width="${64 - 2 * at}" height="${64 - 2 * at}"${more}/>`;
  const art = full
    ? layer(
        safe(url),
        4,
        ` preserveAspectRatio="xMidYMid slice" class="app-picture" style="${look}clip-path:path('${INNER}')"`,
      )
    : layer(safe(url), 10.5, ` class="app-picture" style="${look}"`);
  return `<svg class="icon" viewBox="0 0 64 64" data-app="${safe(id)}" aria-hidden="true">${layer(baked(below), 0)}${art}${layer(baked(above), 0)}</svg>`;
}

/* ---------- Folders, files, disks, the trash ---------- */

export const thing = (key, draw) => image(keep(key, () => picture(draw())));

export const folderIcon = (mark) =>
  thing(`folder-${folderColor()}-${mark}`, () => things.folder(folderColor(), symbols[mark]));
export const fileIcon = (label, color) =>
  thing(`file-${label}-${color}`, () => things.file(String(label), color));
/** The disk of the system is grey. One that is plugged in is orange, and a disc is round. */
export const diskIcon = (kind = 'inside') => thing(`disk-${kind}`, () => things.disk(kind));
/** A frosted bin without a lid. */
export const trashIcon = (full = false) => thing(`trash-${full}`, () => things.trash(full));

export const avatar = (initials, hue = 210) =>
  `<span class="avatar" style="--hue:${hue}" aria-hidden="true">${initials}</span>`;
