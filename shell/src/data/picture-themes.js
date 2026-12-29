/**
 * Picture themes: colors, edges and motion that make a plain display look like a better one. The
 * display keeps its pixels and its refresh rate, and Settings says so. What each theme does is in
 * numbers here, and system/src/picture_look.rs puts them into Brave and Player.
 */

/** In percent, where 100 changes nothing. `warm` is from -100, colder, to 100. */
const themes = {
  natural: { name: 'Natural', contrast: 100, saturation: 100, warm: 0 },
  vivid: { name: 'Vivid', contrast: 108, saturation: 128, warm: 0 },
  film: { name: 'Cinema', contrast: 106, saturation: 108, warm: 22 },
  game: { name: 'Game', contrast: 114, saturation: 120, warm: -14 },
  clear: { name: 'Crystal', contrast: 116, saturation: 106, warm: -8 },
  soft: { name: 'Gentle', contrast: 94, saturation: 94, warm: 14 },
};
export const pictureThemes = Object.entries(themes).map(([id, { name }]) => [id, name]);
export const themeOf = (id) => (Object.hasOwn(themes, id) ? themes[id] : themes.natural);

export const sharpnesses = [
  ['off', 'As it is'],
  ['hd', 'HD'],
  ['4k', '4K'],
];
/** How much the edges stand out, in percent. */
const SHARP = { off: 0, hd: 45, '4k': 90 };

export const motions = [
  ['off', 'As it is'],
  ['smooth', 'Smooth, like 120 Hz'],
  ['fluid', 'Very smooth, like 200 Hz'],
];
const MOTION = { off: 0, smooth: 1, fluid: 2 };

export const places = [
  ['videos', 'Videos only'],
  ['browser', 'Browser only'],
  ['all', 'Whole system'],
];
export const placeDetail = {
  videos: 'Films in Player, and videos on every website in Brave',
  browser: 'Every page and every video in Brave and in web apps',
  all: 'The desktop, all apps, pages and videos',
};

export const themeDefaults = {
  pictureTheme: 'natural',
  pictureSharp: 'off',
  pictureMotion: 'off',
  pictureWhere: 'videos',
};

/** What the theme adds to the table that the graphics use for everything on the display. */
export function tableOfTheme({ pictureTheme, pictureWhere }) {
  if (pictureWhere !== 'all') return { contrast: 0, tint: 0 };
  const { contrast, warm } = themeOf(pictureTheme);
  return { contrast: contrast - 100, tint: warm };
}

/**
 * More contrast alone makes every light gray white, and then the groups of a window have no edges.
 * With this before it, white stays white and light gray stays gray.
 */
const beforeContrast = (contrast) => (contrast > 100 ? (100 + contrast) / (2 * contrast) : 1);

/** The filter for something that the desktop draws itself, or ''. `bright` is beyond 100%. */
export function filterOf({ contrast, saturation, warm = 0, bright = 0 }) {
  const light = Number((beforeContrast(contrast) * (1 + bright / 100)).toFixed(3));
  const parts = [
    light !== 1 && `brightness(${light})`,
    contrast !== 100 && `contrast(${contrast / 100})`,
    saturation !== 100 && `saturate(${saturation / 100})`,
    warm > 0 && `sepia(${warm / 200})`,
  ];
  return parts.filter(Boolean).join(' ');
}

/** What is left to do where the graphics have no table, or none for the strength of colors. */
const colorsFor = ({ pictureTheme, pictureWhere }, hasTable) => {
  const { contrast, saturation, warm } = themeOf(pictureTheme);
  return pictureWhere === 'all' && hasTable
    ? { contrast: 100, saturation, warm: 0 }
    : { contrast, saturation, warm };
};

/** What the desktop does with its own picture. `bright` is what the graphics refused to add. */
export const desktopLook = (prefs, { hasTable, bright = 0 }) =>
  filterOf({
    ...(prefs.pictureWhere === 'all'
      ? colorsFor(prefs, hasTable)
      : { contrast: 100, saturation: 100 }),
    bright,
  });

/**
 * What Brave and Player are told: { page, video, player, sharp }. The colors of `page` are
 * for whole pages, and those of `video` for videos alone. What the graphics already do for the
 * whole display is not done twice.
 */
export function lookFor(prefs, { hasTable, bright = 0 }) {
  const { pictureWhere: where, pictureSharp, pictureMotion } = prefs;
  const colors = colorsFor(prefs, hasTable);
  const isPlain = !filterOf(colors);
  const sharp = SHARP[pictureSharp] ?? 0;
  const inPlayer = where !== 'browser';
  return {
    page: where === 'videos' || isPlain ? null : colors,
    video: where === 'videos' && !isPlain ? colors : null,
    player: inPlayer
      ? { ...colors, bright, sharp, motion: MOTION[pictureMotion] ?? 0 }
      : { contrast: 100, saturation: 100, warm: 0, bright, sharp: 0, motion: 0 },
    sharp,
  };
}
