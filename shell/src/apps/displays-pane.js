/** Displays: which are on, how large, bright, clear and warm their picture is. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { limited } from '../core/limited.js';
import { defaults, onPrefChange, prefs, setPref } from '../core/prefs.js';
import { call, onSystem, status } from '../core/system.js';
import { testPicture, testScene } from '../art/test-picture.js';
import { looksFor, rateName, ratesFor, scalesFor, sizesFor, withSize } from '../data/displays.js';
import {
  FULL,
  pictureDefaults,
  qualities,
  settingsFor,
  textLooks,
  textOrders,
  usesColors,
} from '../data/picture.js';
import {
  filterOf,
  motions,
  pictureThemes,
  placeDetail,
  places,
  sharpnesses,
  themeOf,
} from '../data/picture-themes.js';
import { attempt } from '../shell/device.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, openLayer } from '../shell/overlays.js';
import { canChangePicture, cannotChangePicture, mostBrightness } from '../shell/picture.js';
import { renderWindow } from '../shell/windows.js';
import {
  button,
  group,
  heading,
  intro,
  menuRow,
  problem,
  row,
  select,
  slider,
  switchRow,
  timeField,
  toggle,
  value,
} from './settings-rows.js';
import { segmented } from './ui.js';

/**
 * { displays: [{ name, title, sizes, best, vrr }], choice: { arrangement, main, looks }, left,
 * cannotWarm }
 */
let view = null;
/** Monitors whose lamp listens to the computer: [{ name, brightness }]. */
let monitors = [];
/** Color profiles in the home folder: [{ name, path }]. */
let profiles = [];
let error = '';
let busy = false;

const draw = () => renderWindow('settings');

async function load() {
  try {
    view = await call('displays.list');
    error = '';
  } catch ({ message }) {
    error = message;
  }
  draw();
}

/** Monitors take a moment to answer, so the pane does not wait for them. */
async function open() {
  await load();
  [monitors, profiles] = await Promise.all([
    call('display.monitors').catch(() => []),
    call('display.profiles').catch(() => []),
  ]);
  draw();
}

/* ---------- The pane ---------- */

const nameOf = ({ name, title }) =>
  view.displays.filter((other) => other.title === title).length > 1 && title !== name
    ? `${title} (${name})`
    : title;

function lookRows({ name, sizes, best, vrr }) {
  const look = view.choice.looks[name];
  if (!look) return [];
  const menu = (field, label, options, now, detail) =>
    menuRow(`data-display="${esc(name)}" data-field="${field}"`, label, options, now, detail);
  const rates = ratesFor(sizes, look);
  return [
    menu(
      'size',
      'Resolution',
      sizesFor(sizes, look).map(([w, h]) => [
        `${w}x${h}`,
        `${w} × ${h}${w === best?.[0] && h === best[1] && sizes.length > 1 ? ' (sharpest)' : ''}`,
      ]),
      `${look.width}x${look.height}`,
    ),
    rates.length > 1
      ? menu(
          'refresh',
          'Refresh rate',
          rates.map((rate) => [rate, rateName(rate)]),
          look.refresh,
        )
      : value('Refresh rate', rateName(look.refresh)),
    menu(
      'scale',
      'Size of text and windows',
      scalesFor(look).map((scale) => [scale, `${scale}%`]),
      look.scale,
    ),
    ...(vrr == null
      ? []
      : [
          switchRow(
            'Variable refresh rate',
            Boolean(look.vrr),
            on('displays:vrr', name),
            'The display waits for each picture of a game or film. This can cause flicker on some displays.',
          ),
        ]),
  ];
}

function arrangementRows() {
  const { displays, choice } = view;
  if (displays.length < 2) return '';
  return group(
    menuRow(
      'data-field="main"',
      'Main display',
      displays.map((display) => [esc(display.name), esc(nameOf(display))]),
      esc(choice.main),
      'Has the menu bar and the dock',
    ),
    menuRow(
      'data-field="arrangement"',
      displays.length > 2 ? 'Other displays' : 'Other display',
      [
        ['right', 'To the right of the main one'],
        ['left', 'To the left of the main one'],
        ['mirror', 'The same picture'],
        ['one', 'Off'],
      ],
      choice.arrangement,
    ),
  );
}

function looks() {
  const { displays, choice } = view;
  const alone = ['mirror', 'one'].includes(choice.arrangement);
  return displays
    .filter(({ name }) => !alone || name === choice.main)
    .map(
      (display) =>
        (displays.length > 1 ? heading(esc(nameOf(display))) : '') + group(...lookRows(display)),
    )
    .join('');
}

const nightRows = () =>
  heading('Night Light') +
  group(
    select(
      'nightLight',
      'Night Light',
      [
        ['off', 'Off'],
        ['evening', 'From 7 PM to 6 AM'],
        ['own', 'At custom times'],
        ['on', 'Always'],
      ],
      'Warmer colors, with less blue',
    ),
    ...(prefs.nightLight === 'own'
      ? [timeField('nightFrom', 'From'), timeField('nightTo', 'To')]
      : []),
    ...(prefs.nightLight === 'off' ? [] : [slider('nightWarmth', 'Warmth', 'Little', 'Much', 10)]),
  );

const REFUSED = 'The graphics of this computer do not support it';

/** A laptop has a panel of its own. Its brightness is the main slider, and monitors have theirs. */
const hasPanel = () => view?.displays.some(({ name }) => /^(eDP|LVDS|DSI)/.test(name));
const monitorRows = () =>
  monitors.length > 1 || (monitors.length && hasPanel())
    ? monitors.map(({ name, brightness }) => {
        const label = esc(name);
        return row(
          label,
          `<div class="slider-setting"><input type="range" max="100" data-monitor="${label}" value="${brightness}" style="--value:${brightness}%" aria-label="Brightness of ${label}"><div><small>Dim</small><small>Bright</small></div></div>`,
        );
      })
    : [];

function brightnessRows() {
  const hasLamp = status()?.brightness != null;
  const most = mostBrightness();
  return (
    group(
      slider(
        'brightness',
        'Brightness',
        'Dim',
        most > FULL ? `${most}%` : 'Bright',
        hasLamp ? 5 : 20,
        most,
        most > FULL ? 'extended' : '',
      ),
      ...monitorRows(),
      toggle(
        'extraBrightness',
        'Extra brightness, up to 200%',
        cannotChangePicture()
          ? 'The graphics of this computer cannot brighten everything, as in a virtual computer. The desktop and Player become brighter, and the windows of other apps stay as they are.'
          : 'Brightens the picture, not the backlight. Very bright parts may lose detail.',
      ),
    ) +
    (hasLamp || !status()
      ? ''
      : `<p class="setting-note">The system cannot control the backlight of this display. ${canChangePicture() ? 'The slider darkens the picture instead.' : 'The slider only darkens the desktop, not the windows of other apps.'}</p>`)
  );
}

/* ---------- Quality ---------- */

const settingsOf = (quality) =>
  Object.entries(settingsFor(quality, { isWeak: defaults.reduceGlass }));
const isInUse = (quality) =>
  !looksFor(quality, view) && settingsOf(quality).every(([key, wanted]) => prefs[key] === wanted);

/** With one refresh rate, two qualities can be the same. Then the one that was chosen counts. */
const qualityNow = () =>
  [prefs.quality, ...qualities.map(([id]) => id)].find((id) => id && isInUse(id));

async function chooseQuality(quality) {
  if (busy || !view) return;
  setPref('quality', quality);
  for (const [key, wanted] of settingsOf(quality)) if (prefs[key] !== wanted) setPref(key, wanted);
  const looks = looksFor(quality, view);
  if (looks) await tryOut({ ...view.choice, looks });
  else draw();
}

const qualityRow = () =>
  group(
    row(
      'Quality',
      segmented('displays:quality', qualities, qualityNow()),
      'Refresh rate and glass',
    ),
  );

/* ---------- Picture theme ---------- */

/** Each theme shows what it does with the same picture. */
const themeCard = ([id, name]) =>
  `<button ${on('displays:theme', id)} aria-pressed="${prefs.pictureTheme === id}"><span style="filter:${filterOf(themeOf(id)) || 'none'}">${testScene()}</span>${name}</button>`;

const themeRows = () =>
  heading('Picture Theme') +
  `<div class="group picture-themes">${pictureThemes.map(themeCard).join('')}</div>` +
  group(
    select('pictureWhere', 'Use it for', places, placeDetail[prefs.pictureWhere]),
    select(
      'pictureSharp',
      'Sharpness of videos',
      sharpnesses,
      'Clearer edges, so that a video looks closer to HD or 4K',
    ),
    ...(prefs.pictureWhere === 'browser'
      ? []
      : [
          select(
            'pictureMotion',
            'Motion of videos',
            motions,
            'For films in Player. It mixes the pictures of a film, so that motion looks more fluid.',
          ),
        ]),
  ) +
  `<p class="setting-note">The display keeps its own resolution and refresh rate. A theme makes the picture look clearer, richer and more fluid, and needs a little more power. Brave uses the change after it is opened again.${prefs.pictureWhere === 'all' ? (cannotChangePicture() ? ' The graphics of this computer cannot change the windows of other apps.' : ' Other apps get the contrast and the warmth, not the stronger colors.') : ''}</p>`;

/* ---------- Picture and text ---------- */

function profileRow() {
  const known = profiles.some(({ path }) => path === prefs.screenProfile);
  const own = prefs.screenProfile && !known ? [{ name: 'In use', path: prefs.screenProfile }] : [];
  const options = [{ name: 'None', path: '' }, ...own, ...profiles];
  const detail =
    options.length > 1
      ? 'The calibration in it is used for everything on the display'
      : 'Place the file that was made by measuring this display (.icc) in Downloads';
  return menuRow(
    'data-profile',
    'Color profile',
    options.map(({ name, path }) => [esc(path), esc(name)]),
    esc(prefs.screenProfile),
    detail,
  );
}

const pictureRows = () =>
  heading('Picture') +
  (cannotChangePicture()
    ? group(value('Contrast and colors', REFUSED))
    : group(
        slider('screenContrast', 'Contrast', 'Soft', 'Strong', 50, 150),
        slider('screenMiddle', 'Middle tones (gamma)', 'Darker', 'Brighter', 50, 150),
        slider('screenTint', 'Color warmth', 'Colder', 'Warmer', -100, 100),
        profileRow(),
      ));

const textRows = () =>
  heading('Text') +
  group(
    select(
      'textLook',
      'Sharpness of text',
      textLooks,
      'Applies to apps when they are opened again, and to the desktop after the next start',
    ),
    ...(usesColors(prefs.textLook)
      ? [
          select(
            'textOrder',
            'Order of the colors',
            textOrders,
            'If letters have colored edges, try another order',
          ),
        ]
      : []),
  );

const isChanged = () =>
  Object.entries(pictureDefaults).some(([key, plain]) => prefs[key] !== plain);

const testRows = () =>
  heading('Test picture') +
  `<div class="group test"><button ${on('displays:test')} aria-label="Show the test picture on the whole screen">${testPicture()}</button><p>On a good picture, all eight dark and all eight bright patches can be told apart, letters have no colored edges, and the stripes are black and white, not gray.</p></div>` +
  `<div class="setting-end setting-buttons">${button('displays:test', '', 'Show on the Whole Screen')}${button('displays:restore', '', 'Restore', !isChanged())}</div>`;

export function displaysPane() {
  return (
    intro('displays', 'Size, brightness and quality of what you look at.') +
    brightnessRows() +
    problem(error) +
    (view ? qualityRow() + arrangementRows() + looks() : '') +
    themeRows() +
    pictureRows() +
    textRows() +
    nightRows() +
    testRows()
  );
}

function restore() {
  if (prefs.screenProfile) call('display.profile', '').catch(() => {});
  for (const [key, plain] of Object.entries(pictureDefaults))
    if (prefs[key] !== plain) setPref(key, plain);
}

async function chooseProfile(path) {
  if (await attempt('The color profile was not used', 'display.profile', path))
    setPref('screenProfile', path);
  else draw();
}

const sendMonitor = limited(async ({ name, percent }) => {
  if (await attempt('The display was not changed', 'display.monitor', name, percent)) return;
  monitors = await call('display.monitors').catch(() => monitors);
  draw();
});
function moveMonitor(input) {
  const { monitor: name } = input.dataset;
  const percent = Number(input.value);
  input.style.setProperty('--value', `${percent}%`);
  monitors.find((monitor) => monitor.name === name).brightness = percent;
  sendMonitor({ name, percent });
}

/* ---------- Trying a new picture ---------- */

let clock;

/** The bridge counts too, and goes back also when nobody can see this question. */
function askToKeep(seconds) {
  const end = performance.now() + seconds * 1000;
  openLayer(
    `<div class="dialog glass thick" id="keep-display" role="alertdialog" aria-label="Keep this picture?"><h2>Keep this picture?</h2><p></p><div><button ${on('displays:back')}>Go Back</button><button class="primary" ${on('displays:keep')}>Keep</button></div></div>`,
    { dim: true },
  );
  const count = () => {
    const text = $('#keep-display p');
    const left = Math.max(0, Math.round((end - performance.now()) / 1000));
    if (!text) return clearInterval(clock);
    text.textContent = `The previous setting returns in ${left} seconds.`;
  };
  clearInterval(clock);
  clock = setInterval(count, 1000);
  count();
}

function onView(next) {
  view = next;
  if (view?.left != null) askToKeep(view.left);
  else closeDialog($('#keep-display'));
  draw();
}

async function tryOut(choice) {
  busy = true;
  await attempt('The display was not changed', 'displays.try', choice);
  busy = false;
  load();
}

function change({ dataset, value: chosen }) {
  if (busy || !view) return;
  const { field, display } = dataset;
  const choice = structuredClone(view.choice);
  if (display) {
    const look = choice.looks[display];
    const { sizes } = view.displays.find(({ name }) => name === display);
    choice.looks[display] =
      field === 'size' ? withSize(look, sizes, chosen) : { ...look, [field]: Number(chosen) };
  } else choice[field] = chosen;
  return tryOut(choice);
}

export const openDisplaysPane = open;

export function initDisplaysPane() {
  registerActions({
    'displays:keep': () =>
      call('displays.keep').catch(({ message }) => {
        closeDialog($('#keep-display'));
        notify('settings', 'The display was not changed', message);
      }),
    'displays:back': () => call('displays.back').catch(() => {}),
    'displays:quality': chooseQuality,
    'displays:vrr': (name) => {
      if (busy || !view) return;
      const choice = structuredClone(view.choice);
      choice.looks[name].vrr = !choice.looks[name].vrr;
      return tryOut(choice);
    },
    'displays:test': () =>
      openLayer(
        `<button class="test-screen" ${on('layer:close')} aria-label="Close the test picture">${testPicture()}</button>`,
      ),
    'displays:restore': restore,
    'displays:theme': (id) => setPref('pictureTheme', id),
  });
  onSystem('displays', onView);
  document.addEventListener('change', ({ target }) => {
    // The steps of an automation have fields too.
    if (target.matches('.settings select[data-field]')) change(target);
    if (target.matches('select[data-profile]')) chooseProfile(target.value);
  });
  document.addEventListener('input', ({ target }) => {
    if (target.dataset.monitor) moveMonitor(target);
  });
  // A new drawing would take the slider out of the hand.
  onPrefChange((key) => {
    const go = $('[data-action="displays:restore"]');
    if (go && key in pictureDefaults) go.disabled = !isChanged();
  });
}
