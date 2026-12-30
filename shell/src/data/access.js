/** Accessibility, without a page: what the bridge is told, colors for eyes that miss some, voices. */

/** What access.rs takes. */
export const requestFor = (prefs) => ({
  lens: prefs.zoomLens,
  zoom: prefs.zoomStart,
  pointer: prefs.pointerSize,
  colour: prefs.pointerColor,
  text: prefs.textSize,
  bold: prefs.boldText,
  contrast: prefs.moreContrast,
  still: prefs.reduceMotion,
  sticky: prefs.stickyKeys,
  numpad: prefs.numpadPointer,
  mono: prefs.monoSound,
  // The locked screen shows it, too.
  keyboard: prefs.screenKeyboard,
  slow: prefs.slowKeys ? Number(prefs.slowTime) : 0,
  bounce: prefs.bounceKeys ? Number(prefs.bounceTime) : 0,
});

export const pointerColors = [
  ['', 'Black', '#000000'],
  ['#ffffff', 'White', '#ffffff'],
  ['#ff3b30', 'Red', '#ff3b30'],
  ['#ff9f0a', 'Orange', '#ff9f0a'],
  ['#ffd60a', 'Yellow', '#ffd60a'],
  ['#30d158', 'Green', '#30d158'],
  ['#0a84ff', 'Blue', '#0a84ff'],
  ['#bf5af2', 'Purple', '#bf5af2'],
];

/* ---------- Colors ---------- */

export const colorFilters = [
  ['none', 'None'],
  ['gray', 'Grayscale'],
  ['red', 'Red and green, red is weak'],
  ['green', 'Red and green, green is weak'],
  ['blue', 'Blue and yellow'],
];

/** What an eye sees that lacks one kind of cone (Machado, Oliveira and Fernandes, 2009). */
const SEEN = {
  red: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  green: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  blue: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};
/** Where the lost part goes, so that it is seen: into the colors that the eye still tells apart. */
const MOVED = {
  red: [
    [0, 0, 0],
    [0.7, 1, 0],
    [0.7, 0, 1],
  ],
  blue: [
    [1, 0, 0.7],
    [0, 1, 0.7],
    [0, 0, 0],
  ],
};
MOVED.green = MOVED.red;

const PLACES = [0, 1, 2];

/** The matrix of a filter: 3 rows of red, green and blue. Gray stays gray in all of them. */
export function filterMatrix(name) {
  if (name === 'gray') return PLACES.map(() => [0.2126, 0.7152, 0.0722]);
  const seen = SEEN[name];
  if (!seen) return null;
  const same = (row, column) => (row === column ? 1 : 0);
  const lost = PLACES.map((row) => PLACES.map((at) => same(row, at) - seen[row][at]));
  return PLACES.map((row) =>
    PLACES.map(
      (column) =>
        same(row, column) +
        PLACES.reduce((sum, at) => sum + MOVED[name][row][at] * lost[at][column], 0),
    ),
  );
}

/* ---------- Voices ---------- */

export const voices = [
  ['auto', 'English (US)'],
  ['en-gb', 'English (UK)'],
  ['ar', 'Arabic'],
  ['fr', 'French'],
  ['de', 'German'],
  ['es', 'Spanish'],
  ['it', 'Italian'],
  ['nl', 'Dutch'],
  ['pl', 'Polish'],
  ['pt-br', 'Portuguese (Brazil)'],
  ['tr', 'Turkish'],
  ['id', 'Indonesian'],
  ['sv', 'Swedish'],
  ['vi', 'Vietnamese'],
];
export const voiceKinds = [
  ['', 'Clear'],
  ['+m3', 'Deep'],
  ['+f3', 'High'],
  ['+whisper', 'Whisper'],
];
/** Letters that say which language it is, or one that is spoken with them. */
const SCRIPTS = [
  [/[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/, 'ar'],
  [/[\u0590-\u05ff]/, 'he'],
  [/[\u0400-\u04ff]/, 'ru'],
  [/[\u0370-\u03ff]/, 'el'],
  [/[\u3040-\u30ff]/, 'ja'],
  [/[\uac00-\ud7af]/, 'ko'],
  [/[\u4e00-\u9fff]/, 'cmn'],
  [/[\u0900-\u097f]/, 'hi'],
];

/** The voice for a text: that of its letters, or the chosen one for Latin letters. */
export function voiceFor(text, { speechVoice, speechKind }) {
  const count = (letters) => (text.match(new RegExp(letters, 'g')) ?? []).length;
  const latin = count(/[a-z]/i);
  const found = SCRIPTS.map(([letters, voice]) => [count(letters), voice])
    .sort(([a], [b]) => b - a)
    .find(([many]) => many > latin);
  const voice = found?.[1] ?? (speechVoice === 'auto' ? 'en-us' : speechVoice);
  return voice + speechKind;
}

/* ---------- Shaking the pointer ---------- */

const TURNS = 5;
const WITHIN = 700;
/** The way to an icon and back is shorter than that, and nobody shakes a pointer so little. */
const FAR = 90;
/** After such a pause the pointer was somewhere else, such as over a real app. */
const PAUSE = 150;

/** Hears where the pointer is and says when it is shaken: widely to and fro, several times. */
export function shakeWatcher() {
  let [last, way, travelled, turns, before] = [null, 0, 0, [], 0];
  return ({ x, time }) => {
    if (time - before > PAUSE) [last, way, travelled, turns] = [null, 0, 0, []];
    before = time;
    const step = last == null ? 0 : x - last;
    last = x;
    if (!step) return false;
    if (Math.sign(step) === way) {
      travelled += Math.abs(step);
      return false;
    }
    if (travelled >= FAR) turns.push(time);
    way = Math.sign(step);
    travelled = Math.abs(step);
    turns = turns.filter((turn) => time - turn < WITHIN);
    if (turns.length < TURNS) return false;
    turns = [];
    return true;
  };
}
