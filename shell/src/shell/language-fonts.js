/** Gives the page and all apps the fonts that were chosen for languages, see data/language-fonts.js. */
import { onPrefChange, prefs } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { facesOf, familiesOf, forAllApps, scripts } from '../data/language-fonts.js';
import { notify } from './notifications.js';

let shown = [];
let turn = 0;

async function readFaces() {
  const chosen = Object.entries(prefs.languageFonts).filter(([script]) => scripts[script]);
  if (!chosen.length) return [];
  const list = await call('fonts.list');
  const wanted = chosen.flatMap(([script, family]) => {
    const font = list.find((one) => one.family === family);
    return font ? facesOf(script, font) : [];
  });
  const read = wanted.map(async ({ file, name, weight, style, range }) => {
    const data = await call('fonts.own', file);
    const face = new FontFace(name, `url(data:font/ttf;base64,${data})`, {
      ...{ weight, style, unicodeRange: range },
    });
    return face.load();
  });
  // A file that cannot be read leaves its letters to the next font.
  const all = await Promise.allSettled(read);
  return all.filter(({ value }) => value).map(({ value }) => value);
}

/** The old letters stay until the new ones are there. */
export async function showLanguageFonts() {
  const mine = ++turn;
  const faces = await readFaces().catch(() => null);
  if (mine !== turn || !faces) return;
  shown.forEach((face) => document.fonts.delete(face));
  faces.forEach((face) => document.fonts.add(face));
  shown = faces;
  const names = faces.length ? familiesOf(prefs.languageFonts) : '';
  const { style } = document.documentElement;
  if (names) style.setProperty('--own-fonts', names);
  else style.removeProperty('--own-fonts');
}

const sendToApps = () =>
  call('fonts.everywhere', ...forAllApps(prefs.fontsEverywhere ? prefs.languageFonts : {}));

export function initLanguageFonts() {
  if (!system) return;
  // An app can be new since the last time.
  sendToApps().catch(() => {});
  if (Object.keys(prefs.languageFonts).length) showLanguageFonts();
  onPrefChange((key) => {
    if (key === 'languageFonts') showLanguageFonts();
    if (key === 'languageFonts' || key === 'fontsEverywhere')
      sendToApps().catch(({ message }) =>
        notify('settings', 'Other apps keep their fonts', message),
      );
  });
}
