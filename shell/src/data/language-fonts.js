/**
 * Fonts that the user chose for a language. The letters of a language are what a font is for, so
 * it draws only those, and a text in two languages takes each word from its own font.
 */
import { cssWeight, ownFiles } from './fonts.js';

const LATIN = 'U+0-24F,U+259,U+1E00-1EFF,U+2000-206F,U+20A0-20CF,U+2100-214F';
export const scripts = {
  arabic: {
    name: 'Arabic',
    words: 'Also Persian and Urdu',
    range: 'U+600-6FF,U+750-77F,U+870-8FF,U+FB50-FDFF,U+FE70-FEFC',
  },
  latin: { name: 'English', words: 'Also French, German, Turkish and others', range: LATIN },
  cyrillic: { name: 'Russian', words: 'Also Ukrainian and others', range: 'U+400-52F' },
  greek: { name: 'Greek', words: '', range: 'U+370-3FF,U+1F00-1FFF' },
  hebrew: { name: 'Hebrew', words: '', range: 'U+590-5FF,U+FB1D-FB4F' },
  hindi: { name: 'Hindi', words: '', range: 'U+900-97F,U+A8E0-A8FF' },
  thai: { name: 'Thai', words: '', range: 'U+E00-E7F' },
  chinese: {
    name: 'Chinese and Japanese',
    words: '',
    range: 'U+2E80-30FF,U+31F0-4DBF,U+4E00-9FFF,U+F900-FAFF,U+FF00-FFEF',
  },
  korean: { name: 'Korean', words: '', range: 'U+1100-11FF,U+3130-318F,U+AC00-D7AF' },
};

const nameFor = (script) => `own-${script}`;

/** The start of the list of fonts that the page uses, or '' without any. */
export const familiesOf = (chosen) =>
  Object.keys(scripts)
    .filter((script) => chosen[script])
    .map((script) => `${nameFor(script)}, `)
    .join('');

/**
 * What the page has to read for a font: [{ file, name, weight, style, range }]. One file can hold
 * all thicknesses, and then it is there once for all of them.
 */
export function facesOf(script, font) {
  return ownFiles(font).flatMap((file) => {
    const inside = font.styles.filter(({ own }) => own === file);
    const isItalic = inside.every(({ slant }) => slant > 0);
    const upright = isItalic ? inside : inside.filter(({ slant }) => !(slant > 0));
    const weights = upright.map(({ weight }) => cssWeight(weight));
    const [least, most] = [Math.min(...weights), Math.max(...weights)];
    return {
      file,
      name: nameFor(script),
      weight: least === most ? String(least) : `${least} ${most}`,
      style: isItalic ? 'italic' : 'normal',
      range: scripts[script].range,
    };
  });
}

/** For all apps: the font for English letters, or '', and those for the other languages, each once. */
export function forAllApps({ latin = '', ...others }) {
  const rest = Object.keys(scripts).map((script) => others[script]);
  return [latin, [...new Set(rest)].filter((family) => family && family !== latin)];
}

/** The choices without a font, such as one that was removed. */
export const without = (chosen, family) =>
  Object.fromEntries(Object.entries(chosen).filter(([, own]) => own !== family));
